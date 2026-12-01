import { describe, expect, it } from 'vitest';
import { ProviderSecretError, ProviderSecretItems } from './browser-credential-vault-provider-secret';

const ORG = { organizationId: 'org-1', collectionId: 'col-1' };
const NAME = 'aio/claude-token/max-a-1a2b';
const SECRET = 'sk-ant-oat01-placeholderplaceholderplaceholder';

interface Item { id: string; name: string; folderId: string; organizationId: string | null; login: { username: string; password: string }; fields: { name: string; value: string }[]; type?: number }

function fakeBw(initial: Item[] = [], org: string | null = 'org-1') {
  const items = [...initial];
  const calls: { args: string[]; body?: Record<string, unknown> }[] = [];
  const bw = async (args: string[], input?: string): Promise<string> => {
    const body = input ? JSON.parse(Buffer.from(input, 'base64').toString('utf-8')) as Record<string, unknown> : undefined;
    calls.push({ args, ...(body ? { body } : {}) });
    if (args[0] === 'list') {
      const search = args[args.indexOf('--search') + 1];
      return JSON.stringify(items.filter((item) => item.name.includes(search!)));
    }
    if (args[0] === 'create' || args[0] === 'edit') {
      const written = { ...body, id: args[0] === 'edit' ? args[2]! : 'new-id', organizationId: org } as unknown as Item;
      const index = items.findIndex((item) => item.id === written.id);
      if (index >= 0) items[index] = written; else items.push(written);
      return JSON.stringify(written);
    }
    return '';
  };
  return { bw, items, calls };
}

function build(bw: (args: string[], input?: string) => Promise<string>, organization: typeof ORG | undefined = ORG) {
  return new ProviderSecretItems({ bw, resolveFolderId: async () => 'folder-1', getOrganization: () => organization });
}

describe('ProviderSecretItems', () => {
  it('creates a login in the organisation and collection, in the jailed folder, with its fields', async () => {
    const { bw, calls } = fakeBw();
    await build(bw).save(NAME, 'max-a-1a2b', SECRET, { account: 'Max A', minted: '2026-12-01' });
    const create = calls.find((call) => call.args[0] === 'create')!;
    expect(create.body).toMatchObject({
      type: 1, name: NAME, folderId: 'folder-1', organizationId: 'org-1', collectionIds: ['col-1'],
      login: { username: 'max-a-1a2b', password: SECRET, uris: [] },
      fields: [{ name: 'account', value: 'Max A', type: 0 }, { name: 'minted', value: '2026-12-01', type: 0 }],
    });
    expect(calls.map((call) => call.args[0])).toContain('sync');
  });

  it('replaces the secret of an existing item instead of adding a second one', async () => {
    const existing: Item = { id: 'item-9', name: NAME, folderId: 'folder-1', organizationId: 'org-1', login: { username: 'max-a-1a2b', password: 'old' }, fields: [], type: 1 };
    const { bw, items, calls } = fakeBw([existing]);
    await build(bw).save(NAME, 'max-a-1a2b', SECRET, { account: 'Max A' });
    expect(calls.some((call) => call.args[0] === 'create')).toBe(false);
    expect(calls.find((call) => call.args[0] === 'edit')!.args).toEqual(['edit', 'item', 'item-9']);
    expect(items).toHaveLength(1);
    expect(items[0]!.login.password).toBe(SECRET);
  });

  it('refuses to save when no organisation is set, and never reaches the vault', async () => {
    const { bw, calls } = fakeBw();
    await expect(build(bw, { organizationId: '', collectionId: '' }).save(NAME, 'u', SECRET, {})).rejects.toMatchObject({ code: 'vault_organization_not_configured' });
    expect(calls).toHaveLength(0);
  });

  it('does not trust an item that the vault put outside the organisation', async () => {
    const { bw } = fakeBw([], null);
    await expect(build(bw).save(NAME, 'u', SECRET, {})).rejects.toMatchObject({ code: 'vault_organization_mismatch' });
  });

  it('reads the secret and fields back, and finds nothing for an unknown name', async () => {
    const item: Item = { id: 'item-9', name: NAME, folderId: 'folder-1', organizationId: 'org-1', login: { username: 'u', password: SECRET }, fields: [{ name: 'minted', value: '2026-12-01' }] };
    const { bw } = fakeBw([item]);
    expect(await build(bw).read(NAME)).toEqual({ secret: SECRET, fields: { minted: '2026-12-01' } });
    expect(await build(bw).read('aio/claude-token/other-1')).toBeNull();
  });

  it('ignores a look-alike in the personal vault or another folder', async () => {
    const personal: Item = { id: 'p', name: NAME, folderId: 'folder-1', organizationId: null, login: { username: 'u', password: 'personal' }, fields: [] };
    const elsewhere: Item = { id: 'e', name: NAME, folderId: 'other', organizationId: 'org-1', login: { username: 'u', password: 'elsewhere' }, fields: [] };
    const { bw } = fakeBw([personal, elsewhere]);
    expect(await build(bw).read(NAME)).toBeNull();
  });

  it('refuses two matching items rather than guessing', async () => {
    const a: Item = { id: 'a', name: NAME, folderId: 'folder-1', organizationId: 'org-1', login: { username: 'u', password: SECRET }, fields: [] };
    const { bw } = fakeBw([a, { ...a, id: 'b' }]);
    await expect(build(bw).read(NAME)).rejects.toMatchObject({ code: 'provider_secret_ambiguous' });
  });

  it('only accepts names in its own namespace, so it cannot read a browser login', async () => {
    const { bw, calls } = fakeBw();
    await expect(build(bw).read('some website login')).rejects.toBeInstanceOf(ProviderSecretError);
    expect(calls).toHaveLength(0);
  });
});
