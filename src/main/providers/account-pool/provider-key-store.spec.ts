import { describe, expect, it, vi } from 'vitest';
import { ProviderKeyStore, providerKeyItemName, type ProviderKeyVaultPort } from './provider-key-store';

const KEY = `github_pat_${'A'.repeat(40)}`;
const SAVED = Date.UTC(2026, 11, 2);

function vault(items = new Map<string, { secret: string; fields: Record<string, string> }>()) {
  const port: ProviderKeyVaultPort = {
    save: vi.fn(async (name, _user, secret, fields) => { items.set(name, { secret, fields: { ...fields } }); }),
    read: vi.fn(async (name) => items.get(name) ?? null),
  };
  return { port, items };
}

describe('ProviderKeyStore', () => {
  it('names the item by tool and account and refuses an unsafe account id', () => {
    expect(providerKeyItemName('copilot', 'work-1a2b')).toBe('aio/provider-key/copilot/work-1a2b');
    expect(providerKeyItemName('cursor', 'default')).toBe('aio/provider-key/cursor/default');
    expect(() => providerKeyItemName('copilot', '../escape')).toThrow('invalid_account_id');
  });

  it('saves the key with its account, date and checked login, and only the secret field carries the key', async () => {
    const { port, items } = vault();
    await new ProviderKeyStore(() => port).save({ tool: 'copilot', accountId: 'work-1a2b', account: 'Work', key: KEY, savedAt: SAVED, login: 'octo-user' });
    const item = items.get('aio/provider-key/copilot/work-1a2b')!;
    expect(item.secret).toBe(KEY);
    expect(item.fields).toMatchObject({ account: 'Work', saved: '2026-12-02T00:00:00.000Z', savedAt: String(SAVED), login: 'octo-user' });
    expect(JSON.stringify(item.fields)).not.toContain(KEY);
  });

  it('refuses to store anything the tool would not accept', async () => {
    const { port } = vault();
    const store = new ProviderKeyStore(() => port);
    await expect(store.save({ tool: 'copilot', accountId: 'work-1a2b', account: 'x', key: `ghp_${'D'.repeat(36)}`, savedAt: SAVED })).rejects.toThrow('provider_key_malformed');
    expect(port.save).not.toHaveBeenCalled();
  });

  it('reads back what it saved, and nothing for an account with no key', async () => {
    const { port } = vault();
    const store = new ProviderKeyStore(() => port);
    await store.save({ tool: 'cursor', accountId: 'default', account: 'Cursor', key: 'k'.repeat(30), savedAt: SAVED });
    expect(await store.read('cursor', 'default')).toEqual({ key: 'k'.repeat(30), savedAt: SAVED });
    expect(await store.read('copilot', 'work-1a2b')).toBeNull();
  });

  it('treats a stored value that is not a usable key, or has no save date, as no key', async () => {
    const { port, items } = vault();
    items.set('aio/provider-key/copilot/a-1', { secret: `ghp_${'D'.repeat(36)}`, fields: { savedAt: String(SAVED) } });
    items.set('aio/provider-key/copilot/b-1', { secret: KEY, fields: {} });
    const store = new ProviderKeyStore(() => port);
    expect(await store.read('copilot', 'a-1')).toBeNull();
    expect(await store.read('copilot', 'b-1')).toBeNull();
  });
});
