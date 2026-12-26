import { describe, expect, it } from 'vitest';
import {
  CredentialVault,
  CredentialVaultError,
  generateStrongPassword,
  isStaleSessionFailure,
  secretVerificationDigest,
  verifyFilledSecret,
  type BwCommandResult,
  type BwRunner,
  type VaultOriginBinding,
  type VaultOriginBindingStore,
} from './browser-credential-vault';

const AGENT_FOLDER_ID = 'folder-agent';
const ORGANIZATION = { organizationId: 'org-placeholder', collectionId: 'collection-placeholder' };

/**
 * A fake `bw` CLI. Records commands, serves a scripted folder list and an item
 * store, and lets a test place items in arbitrary folders to exercise the jail.
 */
class FakeBw implements BwRunner {
  readonly commands: string[][] = [];
  readonly inputs: (string | undefined)[] = [];
  private readonly items = new Map<string, { folderId: string | null; username: string; password: string; organizationId?: string | null }>();
  private readonly fieldsById = new Map<string, { name: string; value: string }[]>();
  private folderExists = true;
  private nextId = 1;
  /** Models a local copy older than the server's until `bw sync` runs. */
  private localCopyStale: boolean;
  /** Models a create that lands outside the organisation it asked for. */
  ignoreOrganization = false;

  constructor(opts: { folderExists?: boolean; localCopyStale?: boolean } = {}) {
    this.folderExists = opts.folderExists ?? true;
    this.localCopyStale = opts.localCopyStale ?? false;
  }

  /** Directly seed an item (used to plant an out-of-folder / personal item). */
  seedItem(id: string, folderId: string | null, username: string, password: string): void {
    this.items.set(id, { folderId, username, password });
  }

  /** Seed named Bitwarden custom fields on an item (generic-secret tests). */
  seedFields(id: string, fields: { name: string; value: string }[]): void {
    this.fieldsById.set(id, fields);
  }

  async run(args: string[], opts?: { input?: string }): Promise<BwCommandResult> {
    this.commands.push(args);
    this.inputs.push(opts?.input);
    const ok = (stdout: string): BwCommandResult => ({ stdout, stderr: '', code: 0 });

    if (args[0] === 'list' && args[1] === 'folders') {
      return ok(JSON.stringify(this.folderExists ? [{ id: AGENT_FOLDER_ID, name: 'AIO-Agent' }] : []));
    }
    if (args[0] === 'create' && args[1] === 'folder') {
      return ok(JSON.stringify({ id: AGENT_FOLDER_ID, name: 'AIO-Agent' }));
    }
    if (args[0] === 'create' && args[1] === 'item') {
      const decoded = JSON.parse(Buffer.from(opts?.input ?? '', 'base64').toString('utf-8'));
      const id = `item-${this.nextId++}`;
      // Bitwarden keeps the item in the personal vault (organizationId null)
      // unless the body names an organisation.
      const organizationId = this.ignoreOrganization ? null : decoded.organizationId ?? null;
      this.items.set(id, {
        folderId: decoded.folderId,
        username: decoded.login.username,
        password: decoded.login.password,
        organizationId,
      });
      return ok(JSON.stringify({ id, folderId: decoded.folderId, organizationId, login: decoded.login }));
    }
    if (args[0] === 'edit' && args[1] === 'item') {
      const existing = this.items.get(args[2] as string);
      if (!existing) {
        return { stdout: '', stderr: 'Not found.', code: 1 };
      }
      if (this.localCopyStale) {
        // The real server rejects a body whose revision is older than its own.
        return { stdout: '', stderr: 'The cipher you are updating is out of date. Please save your changes and sync before trying again.', code: 1 };
      }
      const decoded = JSON.parse(Buffer.from(opts?.input ?? '', 'base64').toString('utf-8'));
      // `bw edit item <id> <json>` REPLACES the item, it does not patch it.
      // This fake previously rebuilt the item from its own prior state
      // (`{ ...existing, folderId }`), so any assertion that the password
      // survived a move passed no matter what the caller actually transmitted.
      // A 2026-08-19 completion gate narrowed the real encoder to
      // `{ folderId }` and 885/885 tests still passed. Model the real replace
      // semantics so the body that is sent is what gets stored.
      this.items.set(args[2] as string, {
        folderId: decoded.folderId ?? null,
        username: decoded.login?.username ?? '',
        password: decoded.login?.password ?? '',
      });
      // Custom fields live in a separate map here, so they must be replaced
      // from the payload too — otherwise a body that drops `fields` still
      // leaves them readable and the fake lies a second time. Pass 6 closed
      // login/password; pass 7 found `fields` was still `edit`-immune, which
      // matters because getGenericSecretForFill() reads bank/IBAN/tax values
      // from exactly these fields on folder-jailed items.
      this.fieldsById.set(
        args[2] as string,
        Array.isArray(decoded.fields)
          ? (decoded.fields as { name?: string; value?: string }[]).map((field) => ({
            name: field.name ?? '',
            value: field.value ?? '',
          }))
          : [],
      );
      return ok(JSON.stringify({ id: args[2], folderId: decoded.folderId, login: decoded.login }));
    }
    if (args[0] === 'sync') {
      this.localCopyStale = false;
      return ok('Syncing complete.');
    }
    if (args[0] === 'get' && args[1] === 'item') {
      const item = this.items.get(args[2] as string);
      if (!item) {
        return { stdout: '', stderr: 'Not found.', code: 1 };
      }
      return ok(
        JSON.stringify({
          id: args[2],
          folderId: item.folderId,
          login: { username: item.username, password: item.password },
          fields: (this.fieldsById.get(args[2] as string) ?? []).map((field) => ({
            name: field.name,
            value: field.value,
            type: 0,
          })),
        }),
      );
    }
    if (args[0] === 'get' && args[1] === 'totp') {
      return ok('123456');
    }
    return { stdout: '', stderr: `unhandled: ${args.join(' ')}`, code: 1 };
  }
}

class MemoryBindings implements VaultOriginBindingStore {
  private readonly map = new Map<string, VaultOriginBinding>();
  put(binding: VaultOriginBinding): void {
    this.map.set(binding.vaultItemRef, binding);
  }
  get(ref: string): VaultOriginBinding | undefined {
    return this.map.get(ref);
  }
}

function makeVault(bw: FakeBw, opts: { locked?: boolean; organization?: typeof ORGANIZATION } = {}) {
  const bindings = new MemoryBindings();
  const vault = new CredentialVault({
    runner: bw,
    bindings,
    getOrganization: () => opts.organization ?? ORGANIZATION,
    getSession: () => (opts.locked ? undefined : 'session-token'),
    generatePassword: () => 'Test-Password-123!',
    now: () => 1_000,
  });
  return { vault, bindings };
}

describe('CredentialVault.createAgentCredential', () => {
  it('stores a login in the agent folder and returns a ref + username, never the password', async () => {
    const bw = new FakeBw();
    const { vault, bindings } = makeVault(bw);

    const result = await vault.createAgentCredential({
      origin: 'https://portal.example.gov.uk',
      username: 'james@communitytech.co.uk',
    });

    expect(result.username).toBe('james@communitytech.co.uk');
    expect(result.vaultItemRef).toMatch(/^item-/);
    // No password field anywhere in the returned object.
    expect(JSON.stringify(result)).not.toContain('Test-Password-123!');
    // Origin binding was recorded and a sync was issued.
    expect(bindings.get(result.vaultItemRef)?.origin).toBe('https://portal.example.gov.uk');
    expect(bw.commands.some((c) => c[0] === 'sync')).toBe(true);
  });

  it('stores explicit non-secret item metadata while preserving the normalized origin binding', async () => {
    const bw = new FakeBw();
    const { vault, bindings } = makeVault(bw);

    const result = await vault.createAgentCredential({
      origin: 'https://www.instagram.com',
      itemTitle: 'Instagram — 12 Steps',
      loginUri: 'https://www.instagram.com/',
      username: '12steps.life',
    });

    const createCommand = bw.commands.find((args) => args[0] === 'create' && args[1] === 'item');
    const item = JSON.parse(Buffer.from(bw.inputs[bw.commands.indexOf(createCommand!)] ?? '', 'base64').toString('utf-8'));
    expect(createCommand).toEqual(['create', 'item']);
    expect(item).toMatchObject({
      name: 'Instagram — 12 Steps',
      login: {
        username: '12steps.life',
        uris: [{ uri: 'https://www.instagram.com/', match: null }],
      },
    });
    expect(bindings.get(result.vaultItemRef)?.origin).toBe('https://www.instagram.com');
    expect(JSON.stringify(result)).not.toContain('Test-Password-123!');
  });

  it('never includes a secret-bearing Bitwarden payload in a command failure', async () => {
    const bw = new FakeBw();
    const originalRun = bw.run.bind(bw);
    bw.run = async (args: string[], opts?: { input?: string }) => {
      if (args[0] === 'create' && args[1] === 'item') {
        bw.commands.push(args);
        bw.inputs.push(opts?.input);
        return { stdout: '', stderr: `request rejected: ${opts?.input}`, code: 1 };
      }
      return originalRun(args, opts);
    };
    const { vault } = makeVault(bw);

    const error = await vault.createAgentCredential({
      origin: 'https://www.instagram.com',
      username: '12steps.life',
    }).catch((caught: unknown) => caught);
    const createCommand = bw.commands.find((args) => args[0] === 'create' && args[1] === 'item');

    expect(error).toBeInstanceOf(CredentialVaultError);
    const encoded = bw.inputs[bw.commands.indexOf(createCommand!)];
    expect(encoded).toBeTypeOf('string');
    expect(createCommand).toEqual(['create', 'item']);
    expect((error as Error).message).not.toContain('Test-Password-123!');
    expect((error as Error).message).not.toContain(encoded!);
  });

  it('reuses the existing agent folder rather than recreating it', async () => {
    const bw = new FakeBw({ folderExists: true });
    const { vault } = makeVault(bw);
    await vault.createAgentCredential({ origin: 'https://a.example', username: 'u' });
    expect(bw.commands.some((c) => c[0] === 'create' && c[1] === 'folder')).toBe(false);
  });

  it('creates the agent folder when it does not yet exist', async () => {
    const bw = new FakeBw({ folderExists: false });
    const { vault } = makeVault(bw);
    await vault.createAgentCredential({ origin: 'https://a.example', username: 'u' });
    expect(bw.commands.some((c) => c[0] === 'create' && c[1] === 'folder')).toBe(true);
  });

  it('saves the new login in the configured organisation and collection, never the personal vault', async () => {
    const bw = new FakeBw();
    const { vault } = makeVault(bw);
    await vault.createAgentCredential({ origin: 'https://a.example', username: 'u' });
    const createCommand = bw.commands.find((args) => args[0] === 'create' && args[1] === 'item');
    const item = JSON.parse(Buffer.from(bw.inputs[bw.commands.indexOf(createCommand!)] ?? '', 'base64').toString('utf-8'));
    expect(item).toMatchObject({ organizationId: 'org-placeholder', collectionIds: ['collection-placeholder'], folderId: AGENT_FOLDER_ID });
  });

  it.each([
    ['no organisation', { organizationId: '', collectionId: 'collection-placeholder' }],
    ['no collection', { organizationId: 'org-placeholder', collectionId: '  ' }],
  ])('refuses with %s set, before running bw', async (_label, organization) => {
    const bw = new FakeBw();
    const { vault, bindings } = makeVault(bw, { organization });
    await expect(vault.createAgentCredential({ origin: 'https://a.example', username: 'u' }))
      .rejects.toMatchObject({ code: 'vault_organization_not_configured' });
    expect(bw.commands).toHaveLength(0);
    expect(bindings.get('item-1')).toBeUndefined();
  });

  it('refuses and binds nothing when the item is not saved in the organisation', async () => {
    const bw = new FakeBw();
    bw.ignoreOrganization = true;
    const { vault, bindings } = makeVault(bw);
    await expect(vault.createAgentCredential({ origin: 'https://a.example', username: 'u' }))
      .rejects.toMatchObject({ code: 'vault_organization_mismatch' });
    expect(bindings.get('item-1')).toBeUndefined();
  });
});

describe('CredentialVault.enrolExistingCredential', () => {
  it('refuses re-enrolment onto another origin before moving the item', async () => {
    const bw = new FakeBw();
    bw.seedItem('item-bound', 'folder-personal', 'TEST_ONLY_USERNAME', 'TEST_ONLY_PASSWORD');
    const { vault, bindings } = makeVault(bw);
    bindings.put({ vaultItemRef: 'item-bound', origin: 'https://first.example', username: 'TEST_ONLY_USERNAME', createdAt: 1 });
    await expect(vault.enrolExistingCredential({ item: 'item-bound', origin: 'https://other.example', moveIntoFolder: true }))
      .rejects.toMatchObject({ code: 'origin_mismatch' });
    expect(bw.commands.some((args) => args[0] === 'edit')).toBe(false);
    expect(bindings.get('item-bound')?.origin).toBe('https://first.example');
  });

  it('binds an item already inside the agent folder and never returns the password', async () => {
    const bw = new FakeBw();
    bw.seedItem('item-existing', AGENT_FOLDER_ID, 'james@communitytech.co.uk', 'Real-Password-1!');
    const { vault, bindings } = makeVault(bw);

    const result = await vault.enrolExistingCredential({
      item: 'item-existing',
      origin: 'https://auth.reportmi.gca.gov.uk',
    });

    expect(result).toEqual({
      vaultItemRef: 'item-existing',
      username: 'james@communitytech.co.uk',
      movedIntoFolder: false,
    });
    expect(JSON.stringify(result)).not.toContain('Real-Password-1!');
    expect(bindings.get('item-existing')?.origin).toBe('https://auth.reportmi.gca.gov.uk');
    // Already in the folder: no edit should have been issued.
    expect(bw.commands.some((c) => c[0] === 'edit')).toBe(false);
  });

  it('refuses an out-of-folder item unless the move is explicitly requested', async () => {
    const bw = new FakeBw();
    bw.seedItem('item-personal', 'folder-personal', 'james@communitytech.co.uk', 'Real-Password-1!');
    const { vault, bindings } = makeVault(bw);

    await expect(
      vault.enrolExistingCredential({ item: 'item-personal', origin: 'https://a.example' }),
    ).rejects.toMatchObject({ code: 'item_outside_agent_folder' });
    // Nothing was bound, so a later fill still refuses.
    expect(bindings.get('item-personal')).toBeUndefined();
  });

  // Pass 6 closed login/password preservation across a move; pass 7 showed the
  // same encoder could still drop custom `fields` with 885/885 green. That
  // matters because getGenericSecretForFill() reads bank account numbers, sort
  // codes, IBANs and tax ids from exactly these fields on folder-jailed items —
  // the shape used by the procurement authorizations this plan exists to serve.
  // Narrowing the encoder would strip them from a real Bitwarden item mid-move.
  it('preserves custom fields when moving an item into the jail', async () => {
    const bw = new FakeBw();
    bw.seedItem('supplier-personal', 'folder-personal', 'supplier@example.invalid', 'Real-Password-2!');
    bw.seedFields('supplier-personal', [
      { name: 'IBAN', value: 'GB00EXAMPLE00000000' },
      { name: 'Account Number', value: '12345678' },
    ]);
    const { vault, bindings } = makeVault(bw);

    const result = await vault.enrolExistingCredential({
      item: 'supplier-personal',
      origin: 'https://in-tendhost.co.uk',
      moveIntoFolder: true,
    });

    expect(result.movedIntoFolder).toBe(true);

    // Assert on the bytes actually transmitted — `bw edit item` replaces the
    // whole item, so the custom fields must ride along in the body.
    const editCommand = bw.commands.find((c) => c[0] === 'edit' && c[1] === 'item');
    expect(editCommand).toBeDefined();
    const sentBody = JSON.parse(
      Buffer.from(bw.inputs[bw.commands.indexOf(editCommand!)]!, 'base64').toString('utf-8'),
    );
    expect(sentBody.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'IBAN', value: 'GB00EXAMPLE00000000' }),
        expect.objectContaining({ name: 'Account Number', value: '12345678' }),
      ]),
    );

    // And end-to-end: a generic-secret fill still resolves after the move.
    bindings.put({
      vaultItemRef: 'supplier-personal',
      origin: 'https://in-tendhost.co.uk',
      username: 'supplier@example.invalid',
      createdAt: 1,
    });
    await expect(
      vault.getGenericSecretForFill({
        vaultItemRef: 'supplier-personal',
        origin: 'https://in-tendhost.co.uk',
        kind: 'iban',
      }),
    ).resolves.toBe('GB00EXAMPLE00000000');
  });

  it('moves an out-of-folder item into the jail when asked, then binds it', async () => {
    const bw = new FakeBw();
    bw.seedItem('item-personal', 'folder-personal', 'james@communitytech.co.uk', 'Real-Password-1!');
    const { vault, bindings } = makeVault(bw);

    const result = await vault.enrolExistingCredential({
      item: 'item-personal',
      origin: 'https://auth.reportmi.gca.gov.uk',
      moveIntoFolder: true,
    });

    expect(result.movedIntoFolder).toBe(true);
    expect(bindings.get('item-personal')?.username).toBe('james@communitytech.co.uk');
    const editCommand = bw.commands.find((c) => c[0] === 'edit' && c[1] === 'item');
    expect(editCommand).toBeDefined();
    // Assert directly on what was transmitted, not only on what the fake
    // remembers: `bw edit item` replaces the whole item, so the encoded body
    // must carry the login through unchanged and differ from the original
    // only by `folderId`.
    const sentBody = JSON.parse(
      Buffer.from(bw.inputs[bw.commands.indexOf(editCommand!)]!, 'base64').toString('utf-8'),
    );
    expect(sentBody.login).toMatchObject({
      username: 'james@communitytech.co.uk',
      password: 'Real-Password-1!',
    });
    // The move must preserve the password: a later fill still resolves it.
    await expect(
      vault.getSecretForFill({
        vaultItemRef: 'item-personal',
        origin: 'https://auth.reportmi.gca.gov.uk',
        kind: 'password',
      }),
    ).resolves.toBe('Real-Password-1!');
  });

  it('syncs before moving, so an item changed elsewhere can still be moved', async () => {
    const bw = new FakeBw({ localCopyStale: true });
    bw.seedItem('item-changed-elsewhere', 'folder-personal', 'u@example.com', 'Real-Password-1!');
    const { vault, bindings } = makeVault(bw);

    const result = await vault.enrolExistingCredential({
      item: 'item-changed-elsewhere',
      origin: 'https://portal.example.gov.uk',
      moveIntoFolder: true,
    });

    expect(result.movedIntoFolder).toBe(true);
    expect(bindings.get('item-changed-elsewhere')?.origin).toBe('https://portal.example.gov.uk');
    const verbs = bw.commands.map((c) => c[0]);
    expect(verbs.indexOf('sync')).toBeLessThan(verbs.indexOf('edit'));
    // The body sent must be read after the sync, not before it.
    expect(verbs.lastIndexOf('get', verbs.indexOf('edit'))).toBeGreaterThan(verbs.indexOf('sync'));
  });

  it('makes a previously unfillable hand-registered login fillable', async () => {
    const bw = new FakeBw();
    bw.seedItem('item-existing', AGENT_FOLDER_ID, 'u@example.com', 'Real-Password-1!');
    const { vault } = makeVault(bw);

    // Before enrolment the binding is missing, which is the bug this closes.
    await expect(
      vault.getSecretForFill({
        vaultItemRef: 'item-existing',
        origin: 'https://portal.example.gov.uk',
        kind: 'password',
      }),
    ).rejects.toMatchObject({ code: 'origin_binding_missing' });

    await vault.enrolExistingCredential({
      item: 'item-existing',
      origin: 'https://portal.example.gov.uk',
    });

    await expect(
      vault.getSecretForFill({
        vaultItemRef: 'item-existing',
        origin: 'https://portal.example.gov.uk',
        kind: 'password',
      }),
    ).resolves.toBe('Real-Password-1!');
  });

  it('still refuses a fill on an origin other than the one enrolled', async () => {
    const bw = new FakeBw();
    bw.seedItem('item-existing', AGENT_FOLDER_ID, 'u@example.com', 'Real-Password-1!');
    const { vault } = makeVault(bw);
    await vault.enrolExistingCredential({
      item: 'item-existing',
      origin: 'https://portal.example.gov.uk',
    });

    await expect(
      vault.getSecretForFill({
        vaultItemRef: 'item-existing',
        origin: 'https://evil.example',
        kind: 'password',
      }),
    ).rejects.toMatchObject({ code: 'origin_mismatch' });
  });

  it('refuses an item with no password rather than binding an empty secret', async () => {
    const bw = new FakeBw();
    bw.seedItem('item-empty', AGENT_FOLDER_ID, 'u@example.com', '');
    const { vault, bindings } = makeVault(bw);

    await expect(
      vault.enrolExistingCredential({ item: 'item-empty', origin: 'https://a.example' }),
    ).rejects.toMatchObject({ code: 'secret_field_empty' });
    expect(bindings.get('item-empty')).toBeUndefined();
  });

  it('refuses when the vault is locked', async () => {
    const bw = new FakeBw();
    bw.seedItem('item-existing', AGENT_FOLDER_ID, 'u@example.com', 'Real-Password-1!');
    const { vault } = makeVault(bw, { locked: true });

    await expect(
      vault.enrolExistingCredential({ item: 'item-existing', origin: 'https://a.example' }),
    ).rejects.toMatchObject({ code: 'vault_locked' });
  });
});

describe('CredentialVault.getSecretForFill (security invariants)', () => {
  it('returns the password for a correctly-bound, in-folder item', async () => {
    const bw = new FakeBw();
    const { vault } = makeVault(bw);
    const { vaultItemRef } = await vault.createAgentCredential({
      origin: 'https://portal.example.gov.uk',
      username: 'u',
    });

    const secret = await vault.getSecretForFill({
      vaultItemRef,
      origin: 'https://portal.example.gov.uk',
      kind: 'password',
    });
    expect(secret).toBe('Test-Password-123!');
  });

  it('refuses an item that is not inside the agent folder (the jail)', async () => {
    const bw = new FakeBw();
    const { vault, bindings } = makeVault(bw);
    // Plant a personal item in a different folder, and forge a matching binding.
    bw.seedItem('personal-1', 'folder-personal', 'james', 'PERSONAL-SECRET');
    bindings.put({
      vaultItemRef: 'personal-1',
      origin: 'https://accounts.google.com',
      username: 'james',
      createdAt: 1,
    });

    await expect(
      vault.getSecretForFill({
        vaultItemRef: 'personal-1',
        origin: 'https://accounts.google.com',
        kind: 'password',
      }),
    ).rejects.toMatchObject({ code: 'item_outside_agent_folder' });
  });

  it('refuses when the live origin does not match the item binding (anti-phishing)', async () => {
    const bw = new FakeBw();
    const { vault } = makeVault(bw);
    const { vaultItemRef } = await vault.createAgentCredential({
      origin: 'https://portal.example.gov.uk',
      username: 'u',
    });

    await expect(
      vault.getSecretForFill({
        vaultItemRef,
        origin: 'https://evil.example',
        kind: 'password',
      }),
    ).rejects.toMatchObject({ code: 'origin_mismatch' });
  });

  it('refuses when there is no origin binding at all', async () => {
    const bw = new FakeBw();
    const { vault } = makeVault(bw);
    bw.seedItem('orphan', AGENT_FOLDER_ID, 'u', 'x');

    await expect(
      vault.getSecretForFill({ vaultItemRef: 'orphan', origin: 'https://a.example', kind: 'password' }),
    ).rejects.toMatchObject({ code: 'origin_binding_missing' });
  });

  it('throws vault_locked when there is no session, without invoking bw', async () => {
    const bw = new FakeBw();
    const { vault } = makeVault(bw, { locked: true });
    await expect(
      vault.createAgentCredential({ origin: 'https://a.example', username: 'u' }),
    ).rejects.toMatchObject({ code: 'vault_locked' });
    expect(bw.commands).toHaveLength(0);
  });

  it('never leaks the secret into a bw command failure message', async () => {
    const failing: BwRunner = {
      run: async () => ({ stdout: '', stderr: 'network error', code: 1 }),
    };
    const vault = new CredentialVault({
      runner: failing,
      bindings: new MemoryBindings(),
      getOrganization: () => ORGANIZATION,
      getSession: () => 'session',
      generatePassword: () => 'SUPER-SECRET-PW',
    });
    const error = await vault
      .createAgentCredential({ origin: 'https://a.example', username: 'u' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CredentialVaultError);
    expect((error as Error).message).not.toContain('SUPER-SECRET-PW');
  });
});

describe('CredentialVault.getGenericSecretForFill (bank / generic secrets)', () => {
  function seedBoundItemWithFields(
    bw: FakeBw,
    bindings: MemoryBindings,
    fields: { name: string; value: string }[],
  ): string {
    const ref = 'supplier-1';
    bw.seedItem(ref, AGENT_FOLDER_ID, 'supplier', 'unused-pw');
    bw.seedFields(ref, fields);
    bindings.put({
      vaultItemRef: ref,
      origin: 'https://portal.example.gov.uk',
      username: 'supplier',
      createdAt: 1,
    });
    return ref;
  }

  it('resolves a bank account number from a named custom field, case/format-insensitively', async () => {
    const bw = new FakeBw();
    const { vault, bindings } = makeVault(bw);
    const ref = seedBoundItemWithFields(bw, bindings, [
      { name: 'Account Number', value: '12345678' },
      { name: 'Sort Code', value: '01-02-03' },
      { name: 'IBAN', value: 'GB33BUKB20201555555555' },
    ]);

    expect(
      await vault.getGenericSecretForFill({ vaultItemRef: ref, origin: 'https://portal.example.gov.uk', kind: 'bank_account_number' }),
    ).toBe('12345678');
    expect(
      await vault.getGenericSecretForFill({ vaultItemRef: ref, origin: 'https://portal.example.gov.uk', kind: 'bank_sort_code' }),
    ).toBe('01-02-03');
    expect(
      await vault.getGenericSecretForFill({ vaultItemRef: ref, origin: 'https://portal.example.gov.uk', kind: 'iban' }),
    ).toBe('GB33BUKB20201555555555');
  });

  it('resolves an arbitrary named field by its exact (normalized) name', async () => {
    const bw = new FakeBw();
    const { vault, bindings } = makeVault(bw);
    const ref = seedBoundItemWithFields(bw, bindings, [{ name: 'Charity Number', value: 'CH-9981' }]);

    const read = (fieldName: string) => vault.getGenericSecretForFill({
      vaultItemRef: ref, origin: 'https://portal.example.gov.uk', kind: 'arbitrary_named_vault_field', fieldName,
    });
    expect(await read('Charity Number')).toBe('CH-9981');
    await expect(read('charity number')).rejects.toMatchObject({ code: 'custom_field_not_found' });
  });

  it('enforces the SAME folder-jail and origin-binding guarantees as login secrets', async () => {
    const bw = new FakeBw();
    const { vault, bindings } = makeVault(bw);
    const ref = seedBoundItemWithFields(bw, bindings, [{ name: 'IBAN', value: 'GB00SECRET' }]);

    // Wrong origin → anti-phishing refusal.
    await expect(
      vault.getGenericSecretForFill({ vaultItemRef: ref, origin: 'https://evil.example', kind: 'iban' }),
    ).rejects.toMatchObject({ code: 'origin_mismatch' });

    // Out-of-folder personal item → jail refusal.
    bw.seedItem('personal-iban', 'folder-personal', 'james', 'x');
    bw.seedFields('personal-iban', [{ name: 'IBAN', value: 'GB00PERSONAL' }]);
    bindings.put({ vaultItemRef: 'personal-iban', origin: 'https://portal.example.gov.uk', username: 'james', createdAt: 1 });
    await expect(
      vault.getGenericSecretForFill({ vaultItemRef: 'personal-iban', origin: 'https://portal.example.gov.uk', kind: 'iban' }),
    ).rejects.toMatchObject({ code: 'item_outside_agent_folder' });
  });

  it('throws custom_field_not_found (never a value) when the field is absent', async () => {
    const bw = new FakeBw();
    const { vault, bindings } = makeVault(bw);
    const ref = seedBoundItemWithFields(bw, bindings, [{ name: 'Account Number', value: '12345678' }]);

    const error = await vault
      .getGenericSecretForFill({ vaultItemRef: ref, origin: 'https://portal.example.gov.uk', kind: 'policy_number' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CredentialVaultError);
    expect((error as CredentialVaultError).code).toBe('custom_field_not_found');
    expect((error as Error).message).not.toContain('12345678');
  });
});

describe('worker-side secret verification (no value leaves the worker)', () => {
  it('verifies a correct read-back and rejects a wrong or empty one', () => {
    expect(verifyFilledSecret('12345678', '12345678')).toBe(true);
    expect(verifyFilledSecret('12345678', '1234')).toBe(false);
    expect(verifyFilledSecret('12345678', undefined)).toBe(false);
    expect(verifyFilledSecret('12345678', '')).toBe(false);
  });

  it('is a stable non-reversible digest (same input → same hash, different input → different)', () => {
    expect(secretVerificationDigest('abc')).toBe(secretVerificationDigest('abc'));
    expect(secretVerificationDigest('abc')).not.toBe(secretVerificationDigest('abd'));
    // The digest does not contain the plaintext.
    expect(secretVerificationDigest('super-secret')).not.toContain('super-secret');
  });
});

describe('generateStrongPassword', () => {
  it('produces a long password with all character classes and no ambiguous chars', () => {
    for (let i = 0; i < 50; i++) {
      const pw = generateStrongPassword();
      expect(pw.length).toBe(20);
      expect(pw).toMatch(/[A-Z]/);
      expect(pw).toMatch(/[a-z]/);
      expect(pw).toMatch(/[0-9]/);
      expect(pw).toMatch(/[!@#$%^&*()\-_=+[\]]/);
      // Ambiguous chars excluded from the charsets.
      expect(pw).not.toMatch(/[O0Il1]/);
    }
  });

  it('does not produce the same password twice in a row', () => {
    expect(generateStrongPassword()).not.toBe(generateStrongPassword());
  });
});

describe('stale session recovery', () => {
  // The failure this exists for: Bitwarden keeps ONE active CLI session. A long
  // sleep, or any other process on the machine running `bw unlock`, rotates the
  // key. The app goes on holding a token that no longer works, reports itself
  // unlocked because `locked` just means "I hold a string", and every fill fails
  // with bw_command_failed until a human clicks Unlock.
  function makeVault(overrides: {
    responses: BwCommandResult[];
    reauthenticate?: (staleSession: string) => Promise<{
      unlocked: boolean;
      reason?: 'empty_password' | 'bw_unlock_failed' | 'empty_session';
    }>;
  }) {
    const calls: string[][] = [];
    const queue = [...overrides.responses];
    const vault = new CredentialVault({
      runner: {
        run: async (args) => {
          calls.push(args);
          return queue.shift() ?? { stdout: '', stderr: '', code: 0 };
        },
      },
      getOrganization: () => ORGANIZATION,
      bindings: {
        put: () => undefined,
        get: () => ({
          vaultItemRef: 'item-1',
          origin: 'https://portal.example.gov.uk',
          username: 'u',
          createdAt: 1,
        }),
      } as never,
      getSession: () => 'session-token',
      ...(overrides.reauthenticate ? { reauthenticate: overrides.reauthenticate } : {}),
    });
    return { vault, calls };
  }

  const STALE: BwCommandResult = { stdout: '', stderr: 'You are not logged in.', code: 1 };
  const OK_FOLDERS: BwCommandResult = {
    stdout: JSON.stringify([{ id: 'folder-1', name: 'AIO-Agent' }]),
    stderr: '',
    code: 0,
  };

  const OK_ITEM: BwCommandResult = {
    stdout: JSON.stringify({
      id: 'item-1',
      folderId: 'folder-1',
      login: { username: 'u', password: 'the-secret' },
    }),
    stderr: '',
    code: 0,
  };

  it('re-unlocks once and retries, so the fill succeeds instead of failing', async () => {
    let reauthCalls = 0;
    // First call is rejected as a stale session; after the re-unlock the same
    // command is retried and the flow completes normally.
    const { vault, calls } = makeVault({
      responses: [STALE, OK_FOLDERS, OK_ITEM],
      reauthenticate: async () => {
        reauthCalls += 1;
        return { unlocked: true };
      },
    });

    await expect(vault.getSecretForFill({
      vaultItemRef: 'item-1',
      origin: 'https://portal.example.gov.uk',
      kind: 'password',
    })).resolves.toBe('the-secret');

    expect(reauthCalls).toBe(1);
    // The rejected command was retried, not skipped.
    expect(calls[0]).toEqual(calls[1]);
  });

  it('does not retry a genuine failure, which would repeat a mutation', async () => {
    let reauthCalls = 0;
    const notFound: BwCommandResult = { stdout: '', stderr: 'Not found.', code: 1 };
    const { vault } = makeVault({
      responses: [notFound],
      reauthenticate: async () => {
        reauthCalls += 1;
        return { unlocked: true };
      },
    });

    await expect(vault.getSecretForFill({
      vaultItemRef: 'item-1',
      origin: 'https://portal.example.gov.uk',
      kind: 'password',
    })).rejects.toThrow();
    expect(reauthCalls).toBe(0);
  });

  it('surfaces a redacted reason and gives up when the re-unlock itself fails', async () => {
    let reauthCalls = 0;
    const secretBearingFailure: BwCommandResult = {
      stdout: '',
      stderr: 'Vault is locked. encoded-item=TEST-ONLY-SECRET-BODY',
      code: 1,
    };
    const { vault } = makeVault({
      responses: [secretBearingFailure, STALE, STALE],
      reauthenticate: async () => {
        reauthCalls += 1;
        return { unlocked: false, reason: 'empty_password' };
      },
    });

    const error = await vault.getSecretForFill({
      vaultItemRef: 'item-1',
      origin: 'https://portal.example.gov.uk',
      kind: 'password',
    }).catch((caught: unknown) => caught);

    expect(error).toMatchObject({ code: 'vault_relock_failed:empty_password' });
    expect((error as Error).message).toContain('vault_relock_failed:empty_password');
    expect((error as Error).message).not.toContain('TEST-ONLY-SECRET-BODY');
    expect(reauthCalls).toBe(1);
  });

  it('normalizes a rejected re-unlock without exposing the rejection message', async () => {
    const secretBearingMessage = 'UNREDACTED-REAUTH-DETAIL';
    const { vault } = makeVault({
      responses: [STALE],
      reauthenticate: async () => {
        throw new Error(secretBearingMessage);
      },
    });

    const error = await vault.getSecretForFill({
      vaultItemRef: 'item-1',
      origin: 'https://portal.example.gov.uk',
      kind: 'password',
    }).catch((caught: unknown) => caught);

    expect(error).toMatchObject({ code: 'vault_relock_failed:bw_unlock_failed' });
    expect((error as Error).message).toContain('vault_relock_failed:bw_unlock_failed');
    expect((error as Error).message).not.toContain(secretBearingMessage);
  });

  it('recovers from the prompt/readline failure even when the buggy CLI reports exit zero', async () => {
    let reauthCalls = 0;
    const promptCrash: BwCommandResult = {
      stdout: '',
      stderr: '? Master password: [input is hidden]\nError [ERR_USE_AFTER_CLOSE]: readline was closed',
      code: 0,
    };
    const { vault, calls } = makeVault({
      responses: [promptCrash, OK_FOLDERS, OK_ITEM],
      reauthenticate: async () => {
        reauthCalls += 1;
        return { unlocked: true };
      },
    });

    await expect(vault.getSecretForFill({
      vaultItemRef: 'item-1',
      origin: 'https://portal.example.gov.uk',
      kind: 'password',
    })).resolves.toBe('the-secret');

    expect(reauthCalls).toBe(1);
    expect(calls[0]).toEqual(calls[1]);
  });

  it('recovers when the code-zero prompt/readline failure is emitted on stdout', async () => {
    let reauthCalls = 0;
    const promptCrash: BwCommandResult = {
      stdout: '? Master password: [input is hidden]\nError [ERR_USE_AFTER_CLOSE]: readline was closed',
      stderr: '',
      code: 0,
    };
    const { vault, calls } = makeVault({
      responses: [promptCrash, OK_FOLDERS, OK_ITEM],
      reauthenticate: async () => {
        reauthCalls += 1;
        return { unlocked: true };
      },
    });

    await expect(vault.getSecretForFill({
      vaultItemRef: 'item-1',
      origin: 'https://portal.example.gov.uk',
      kind: 'password',
    })).resolves.toBe('the-secret');

    expect(reauthCalls).toBe(1);
    expect(calls[0]).toEqual(calls[1]);
  });

  it('fails a code-zero stale stdout safely when no reauthentication hook is configured', async () => {
    const promptCrash: BwCommandResult = {
      stdout: '? Master password: [input is hidden]\nError [ERR_USE_AFTER_CLOSE]: readline was closed',
      stderr: '',
      code: 0,
    };
    const { vault, calls } = makeVault({ responses: [promptCrash] });

    await expect(vault.createAgentCredential({
      origin: 'https://portal.example.gov.uk',
      username: 'u',
    })).rejects.toMatchObject({ code: 'bw_command_failed' });

    expect(calls).toEqual([
      ['list', 'folders', '--search', 'AIO-Agent'],
    ]);
  });

  it.each([
    ['non-JSON output', 'not-json'],
    ['an invalid folder record', '[{}]'],
  ])('rejects %s before attempting a mutation', async (_description, stdout) => {
    const { vault, calls } = makeVault({
      responses: [{ stdout, stderr: '', code: 0 }],
    });

    await expect(vault.createAgentCredential({
      origin: 'https://portal.example.gov.uk',
      username: 'u',
    })).rejects.toMatchObject({ code: 'folder_unavailable' });

    expect(calls).toEqual([
      ['list', 'folders', '--search', 'AIO-Agent'],
    ]);
  });

  it('never reauthenticates more than once when the retried command is still stale', async () => {
    let reauthCalls = 0;
    const { vault } = makeVault({
      responses: [STALE, STALE],
      reauthenticate: async () => {
        reauthCalls += 1;
        return { unlocked: true };
      },
    });

    await expect(vault.getSecretForFill({
      vaultItemRef: 'item-1',
      origin: 'https://portal.example.gov.uk',
      kind: 'password',
    })).rejects.toMatchObject({ code: 'vault_relock_failed:bw_unlock_failed' });
    expect(reauthCalls).toBe(1);
  });

  it('reports command failure when the retried CLI prompt again exits zero', async () => {
    let reauthCalls = 0;
    const promptCrash: BwCommandResult = {
      stdout: '',
      stderr: '? Master password: [input is hidden]\nError [ERR_USE_AFTER_CLOSE]: readline was closed',
      code: 0,
    };
    const { vault } = makeVault({
      responses: [promptCrash, promptCrash],
      reauthenticate: async () => {
        reauthCalls += 1;
        return { unlocked: true };
      },
    });

    await expect(vault.getSecretForFill({
      vaultItemRef: 'item-1',
      origin: 'https://portal.example.gov.uk',
      kind: 'password',
    })).rejects.toMatchObject({ code: 'vault_relock_failed:bw_unlock_failed' });
    expect(reauthCalls).toBe(1);
  });
});

describe('isStaleSessionFailure', () => {
  it('recognises the CLI messages that mean our session is dead', () => {
    for (const stderr of [
      'You are not logged in.',
      'Vault is locked.',
      'Session key is invalid.',
      'Invalid session',
      'Error: mac failed.',
      '? Master password: [input is hidden]\nError [ERR_USE_AFTER_CLOSE]: readline was closed',
    ]) {
      expect(isStaleSessionFailure({ stdout: '', stderr, code: 1 }), stderr).toBe(true);
    }
  });

  it('does not treat an ordinary failure as a session problem', () => {
    for (const stderr of ['Not found.', 'More than one result was found.', '']) {
      expect(isStaleSessionFailure({ stdout: '', stderr, code: 1 }), stderr).toBe(false);
    }
  });

  it('recognises a prompt/readline crash emitted on stdout without scanning valid JSON bodies', () => {
    const promptCrash = '? Master password: [input is hidden]\nError [ERR_USE_AFTER_CLOSE]';
    expect(isStaleSessionFailure({ stdout: promptCrash, stderr: '', code: 0 })).toBe(true);
    expect(isStaleSessionFailure({
      stdout: JSON.stringify({ notes: promptCrash }),
      stderr: '',
      code: 0,
    })).toBe(false);
  });
});
