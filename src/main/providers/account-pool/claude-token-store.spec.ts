import { describe, expect, it, vi } from 'vitest';
import { ClaudeTokenStore, claudeTokenItemName, type ClaudeTokenVaultPort } from './claude-token-store';
import { CLAUDE_TOKEN_LIFETIME_MS } from './claude-one-year-token';

const TOKEN = 'sk-ant-oat01-placeholderplaceholderplaceholder';
const MINTED = Date.UTC(2026, 11, 1);

function vault(items = new Map<string, { secret: string; fields: Record<string, string> }>()) {
  const port: ClaudeTokenVaultPort = {
    save: vi.fn(async (name, _user, secret, fields) => { items.set(name, { secret, fields: { ...fields } }); }),
    read: vi.fn(async (name) => items.get(name) ?? null),
  };
  return { port, items };
}

describe('ClaudeTokenStore', () => {
  it('names the item by account and refuses an unsafe account id', () => {
    expect(claudeTokenItemName('max-a-1a2b')).toBe('aio/claude-token/max-a-1a2b');
    expect(() => claudeTokenItemName('../escape')).toThrow('invalid_profile_id');
  });

  it('saves the token with its account and mint date, and ends it one year later', async () => {
    const { port, items } = vault();
    const saved = await new ClaudeTokenStore(() => port).save({ profileId: 'max-a-1a2b', account: 'Max A (a@example.test)', token: TOKEN, mintedAt: MINTED });
    expect(saved).toEqual({ mintedAt: MINTED, expiresAt: MINTED + CLAUDE_TOKEN_LIFETIME_MS });
    const item = items.get('aio/claude-token/max-a-1a2b')!;
    expect(item.secret).toBe(TOKEN);
    expect(item.fields).toMatchObject({ account: 'Max A (a@example.test)', minted: '2026-12-01T00:00:00.000Z', expires: '2027-12-01T00:00:00.000Z' });
    // Only the secret field carries the token.
    expect(JSON.stringify(item.fields)).not.toContain(TOKEN);
  });

  it('refuses to store anything that is not a one-year token', async () => {
    const { port } = vault();
    await expect(new ClaudeTokenStore(() => port).save({ profileId: 'max-a-1a2b', account: 'x', token: 'not-a-token', mintedAt: MINTED }))
      .rejects.toThrow('claude_token_malformed');
    expect(port.save).not.toHaveBeenCalled();
  });

  it('reads back what it saved', async () => {
    const { port } = vault();
    const store = new ClaudeTokenStore(() => port);
    await store.save({ profileId: 'max-a-1a2b', account: 'x', token: TOKEN, mintedAt: MINTED });
    expect(await store.read('max-a-1a2b')).toEqual({ token: TOKEN, mintedAt: MINTED, expiresAt: MINTED + CLAUDE_TOKEN_LIFETIME_MS });
    expect(await store.read('other-1a2b')).toBeNull();
  });

  it('treats a stored value that is not a token, or has no mint date, as no token', async () => {
    const { port, items } = vault();
    items.set('aio/claude-token/a-1', { secret: 'something else', fields: { mintedAt: String(MINTED) } });
    items.set('aio/claude-token/b-1', { secret: TOKEN, fields: {} });
    const store = new ClaudeTokenStore(() => port);
    expect(await store.read('a-1')).toBeNull();
    expect(await store.read('b-1')).toBeNull();
  });
});
