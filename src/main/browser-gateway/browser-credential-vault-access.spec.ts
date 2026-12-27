import { describe, expect, it } from 'vitest';
import { CredentialVault, type BwRunner, type VaultOriginBinding } from './browser-credential-vault';

function setup(options: { folderExists?: boolean; names?: string[]; locked?: boolean; stale?: boolean; savedElsewhere?: boolean; syncFails?: boolean; uris?: unknown[]; login?: Record<string, unknown> } = {}) {
  const commands: string[][] = [];
  // savedElsewhere: the login exists on the server but not yet in the CLI's local copy.
  let localCopyCurrent = !options.savedElsewhere;
  const bindings = new Map<string, VaultOriginBinding>();
  const runner: BwRunner = {
    run: async (args) => {
      commands.push(args);
      if (args[0] === 'sync') {
        if (options.syncFails) return { stdout: '', stderr: 'fetch failed', code: 1 };
        localCopyCurrent = true;
        return { stdout: 'Syncing complete.', stderr: '', code: 0 };
      }
      if (args[0] !== 'list' && !localCopyCurrent) return { stdout: '', stderr: 'Not found.', code: 1 };
      const items = (options.names ?? ['Saved test login']).map((name, index) => ({
        id: `item-${index}`, name, folderId: 'personal-folder',
        login: { username: 'TEST_ONLY_USERNAME', password: 'TEST_ONLY_PASSWORD', ...(options.uris ? { uris: options.uris } : {}), ...options.login },
      }));
      let body: unknown;
      if (args[0] === 'list' && args[1] === 'folders') {
        body = options.folderExists === false ? [] : [{ id: 'agent-folder', name: 'AIO-Agent' }];
      } else if (args[0] === 'list' && args[1] === 'items') {
        body = items;
      } else {
        body = items.find((item) => item.id === args[2]) ?? items[0];
      }
      return { stdout: JSON.stringify(body), stderr: '', code: 0 };
    },
  };
  const vault = new CredentialVault({
    runner, bindings: { get: (id) => bindings.get(id), put: (binding) => bindings.set(binding.vaultItemRef, binding) },
    getSession: () => options.locked ? undefined : 'TEST_ONLY_SESSION',
  });
  return { vault, commands, bindings };
}

describe('saved login consent preview', () => {
  it('returns only exact non-secret metadata without moving an item or creating a folder', async () => {
    const { vault, commands, bindings } = setup({ folderExists: false });
    bindings.set('item-0', { vaultItemRef: 'item-0', origin: 'https://test.example', username: 'TEST_ONLY_USERNAME', createdAt: 10 });
    const preview = await vault.inspectExistingCredential({ item: 'Saved test login', origin: 'https://test.example' });
    expect(preview).toEqual({
      vaultItemRef: 'item-0', title: 'Saved test login', folderName: 'AIO-Agent', requiresMoveIntoFolder: true,
      existingBinding: { origin: 'https://test.example', createdAt: 10 }, savedOrigins: [],
    });
    expect(JSON.stringify(preview)).not.toContain('TEST_ONLY_USERNAME');
    expect(JSON.stringify(preview)).not.toContain('TEST_ONLY_PASSWORD');
    expect(commands.every((args) => ['sync', 'get', 'list'].includes(args[0]!))).toBe(true);
  });

  it('lists only the exact http(s) origins of the item\'s own saved URLs', async () => {
    const { vault } = setup({ uris: [
      { uri: 'https://test.example/login?next=1' }, { uri: 'https://test.example/' }, { uri: 'http://dev.test.example:8080/x' },
      { uri: 'test.example' }, { uri: 'androidapp://example' }, { uri: null }, {},
    ] });
    const preview = await vault.inspectExistingCredential({ item: 'item-0', origin: 'https://test.example' });
    expect(preview.savedOrigins).toEqual(['https://test.example', 'http://dev.test.example:8080']);
  });

  it('refreshes the local vault copy so a login saved elsewhere can be approved', async () => {
    const { vault, commands } = setup({ savedElsewhere: true });
    const preview = await vault.inspectExistingCredential({ item: 'item-0', origin: 'https://test.example' });
    expect(preview.vaultItemRef).toBe('item-0');
    expect(commands[0]).toEqual(['sync']);
  });

  it('enrols a login saved elsewhere through the direct enrol routes too', async () => {
    const { vault, bindings } = setup({ savedElsewhere: true, folderExists: true });
    await expect(vault.enrolExistingCredential({ item: 'item-0', origin: 'https://test.example', moveIntoFolder: true }))
      .resolves.toMatchObject({ vaultItemRef: 'item-0', movedIntoFolder: true });
    expect(bindings.get('item-0')?.origin).toBe('https://test.example');
  });

  it('does not hide a failed vault re-unlock behind the cached copy', async () => {
    const commands: string[][] = [];
    const vault = new CredentialVault({
      runner: { run: async (args) => { commands.push(args); return { stdout: '', stderr: 'Vault is locked.', code: 1 }; } },
      bindings: { get: () => undefined, put: () => undefined },
      getSession: () => 'TEST_ONLY_SESSION',
      reauthenticate: async () => ({ unlocked: false, reason: 'bw_unlock_failed' }),
    });
    await expect(vault.inspectExistingCredential({ item: 'item-0', origin: 'https://test.example' }))
      .rejects.toMatchObject({ code: 'vault_relock_failed:bw_unlock_failed' });
    expect(commands).toEqual([['sync']]);
  });

  it('falls back to the cached copy when the vault server cannot be reached', async () => {
    const { vault } = setup({ syncFails: true });
    await expect(vault.inspectExistingCredential({ item: 'item-0', origin: 'https://test.example' }))
      .resolves.toMatchObject({ vaultItemRef: 'item-0' });
  });

  it('refuses names shared by several vault items', async () => {
    const { vault } = setup({ names: ['Saved test login', 'Saved test login'] });
    await expect(vault.inspectExistingCredential({ item: 'Saved test login', origin: 'https://test.example' }))
      .rejects.toMatchObject({ code: 'item_ambiguous' });
  });

  it('refuses partial title matches even when Bitwarden returns one item', async () => {
    const { vault } = setup();
    await expect(vault.inspectExistingCredential({ item: 'Saved', origin: 'https://test.example' }))
      .rejects.toMatchObject({ code: 'item_not_found' });
  });

  it('refuses a preview on another website', async () => {
    const { vault, bindings } = setup();
    bindings.set('item-0', { vaultItemRef: 'item-0', origin: 'https://original.example', username: 'TEST_ONLY_USERNAME', createdAt: 10 });
    await expect(vault.inspectExistingCredential({ item: 'item-0', origin: 'https://other.example' }))
      .rejects.toMatchObject({ code: 'origin_mismatch' });
  });

  it('refuses inspection while locked without contacting Bitwarden', async () => {
    const { vault, commands } = setup({ locked: true });
    await expect(vault.inspectExistingCredential({ item: 'item-0', origin: 'https://test.example' }))
      .rejects.toMatchObject({ code: 'vault_locked' });
    expect(commands).toEqual([]);
  });

  it('pins enrolment to the exact item approved by the human', async () => {
    const { vault, commands } = setup();
    await expect(vault.enrolExistingCredential({
      item: 'item-0', expectedVaultItemRef: 'different-item', origin: 'https://test.example', moveIntoFolder: true,
    })).rejects.toMatchObject({ code: 'item_changed' });
    expect(commands.every((args) => ['sync', 'get', 'list'].includes(args[0]!))).toBe(true);
  });

  it('drops a secret read completing after an explicit lock, even if unlocked again', async () => {
    let generation = 0;
    let finish: (value: { stdout: string; stderr: string; code: number }) => void = () => undefined;
    const vault = new CredentialVault({
      runner: { run: () => new Promise((resolve) => { finish = resolve; }) },
      bindings: { get: () => undefined, put: () => undefined },
      getSession: () => 'TEST_ONLY_SESSION', getSessionGeneration: () => generation,
    });
    const pending = vault.inspectExistingCredential({ item: 'item-0', origin: 'https://test.example' });
    generation += 1;
    finish({ stdout: JSON.stringify({ id: 'item-0', folderId: 'agent-folder', login: { password: 'TEST_ONLY_PASSWORD' } }), stderr: '', code: 0 });
    await expect(pending).rejects.toMatchObject({ code: 'vault_locked' });
  });
});

describe('a saved login needs only the details it was asked for', () => {
  const origin = 'https://test.example';
  const codeOnly = { password: null, totp: 'TEST_ONLY_TOTP_PLACEHOLDER' };

  it('previews, moves and links a login that has a code but no password', async () => {
    const { vault, commands, bindings } = setup({ login: codeOnly });
    await expect(vault.inspectExistingCredential({ item: 'item-0', origin, purposes: ['totp'] }))
      .resolves.toMatchObject({ requiresMoveIntoFolder: true });
    const result = await vault.enrolExistingCredential({ item: 'item-0', origin, moveIntoFolder: true, purposes: ['totp'] });
    expect(result).toEqual({ vaultItemRef: 'item-0', username: 'TEST_ONLY_USERNAME', movedIntoFolder: true });
    expect(commands.some((args) => args[0] === 'edit')).toBe(true);
    expect(bindings.get('item-0')?.origin).toBe(origin);
  });

  it.each([
    ['a code with no username', { username: null, ...codeOnly }, ['totp']],
    ['the username and a code', codeOnly, ['login', 'totp']],
    ['the username and an emailed code', { password: null }, ['email_code', 'login']],
    ['an emailed code alone', { username: null, password: null }, ['email_code']],
    ['a direct link of a code-only login', codeOnly, undefined],
  ] as const)('accepts %s', async (_name, login, purposes) => {
    const { vault, bindings } = setup({ login });
    await vault.enrolExistingCredential({ item: 'item-0', origin, moveIntoFolder: true, purposes });
    expect(bindings.get('item-0')?.origin).toBe(origin);
  });

  it.each([
    ['a password sign-in with no password', codeOnly, ['login'], 'secret_field_empty'],
    ['a sign-in with no username', { username: null, ...codeOnly }, ['login', 'totp'], 'secret_field_empty'],
    ['a code that was never set up', {}, ['totp'], 'authenticator_code_not_set_up'],
    ['an empty code', { totp: '' }, ['login', 'totp'], 'authenticator_code_not_set_up'],
    ['a direct link with neither', { password: null }, undefined, 'secret_field_empty'],
  ] as const)('refuses %s when asked and when approved, changing nothing', async (_name, login, purposes, code) => {
    const { vault, commands, bindings } = setup({ login });
    await expect(vault.inspectExistingCredential({ item: 'item-0', origin, purposes })).rejects.toMatchObject({ code });
    await expect(vault.enrolExistingCredential({ item: 'item-0', origin, moveIntoFolder: true, purposes })).rejects.toMatchObject({ code });
    expect(commands.some((args) => args[0] === 'edit')).toBe(false);
    expect(bindings.size).toBe(0);
  });
});
