import { describe, expect, it, vi } from 'vitest';
import { PROVIDER_KEY_GUIDES } from '../../../shared/types/provider-key.types';
import { ProviderKeyService, type ProviderKeyAccount } from './provider-key-service';
import type { GithubLoginResult } from './provider-key-identity';

const KEY = `github_pat_${'A'.repeat(40)}`;
const NOW = 1_800_000_000_000;
const WORK: ProviderKeyAccount = { label: 'Work', expectedLogin: 'octo-user', host: 'github.com' };

function setup(over: { account?: ProviderKeyAccount | null; login?: GithubLoginResult; saveError?: unknown; stored?: { key: string; savedAt: number } | null; shown?: boolean } = {}) {
  const now = NOW;
  let held = over.stored ?? null;
  const store = {
    save: vi.fn(async (item: { key: string; savedAt: number }) => { if (over.saveError) throw over.saveError; held = { key: item.key, savedAt: item.savedAt }; }),
    read: vi.fn(async () => held),
  };
  const notify = vi.fn(() => over.shown ?? true);
  const resolveNotice = vi.fn();
  const probeGithubLogin = vi.fn(async () => over.login ?? { outcome: 'login' as const, login: 'Octo-User' });
  const service = new ProviderKeyService({
    store, probeGithubLogin, notify, resolveNotice, now: () => now,
    getAccount: (tool, accountId) => over.account !== undefined ? over.account
      : tool === 'cursor' && accountId === 'default' ? { label: 'Cursor', expectedLogin: null, host: 'cursor.com' }
        : tool === 'copilot' && accountId === 'work-1a2b' ? WORK : null,
  });
  return { service, store, notify, resolveNotice, probeGithubLogin, replaceStored: (next: { key: string; savedAt: number } | null) => { held = next; } };
}

describe('ProviderKeyService.save', () => {
  it('checks a Copilot key against the account GitHub says it belongs to, then saves it with that login', async () => {
    const { service, store, probeGithubLogin } = setup();
    expect(await service.save('copilot', 'work-1a2b', `  ${KEY}\n`)).toEqual({ ok: true, savedAt: NOW });
    expect(probeGithubLogin).toHaveBeenCalledWith(KEY);
    expect(store.save).toHaveBeenCalledWith({ tool: 'copilot', accountId: 'work-1a2b', account: 'Work', key: KEY, savedAt: NOW, login: 'Octo-User' });
  });

  it('refuses a key for a different GitHub account, one GitHub rejects, and one it could not check', async () => {
    const other = await setup({ login: { outcome: 'login', login: 'someone-else' } }).service.save('copilot', 'work-1a2b', KEY);
    expect(other).toMatchObject({ ok: false, problem: 'wrong_github_account' });
    expect(await setup({ login: { outcome: 'rejected' } }).service.save('copilot', 'work-1a2b', KEY)).toMatchObject({ ok: false, problem: 'github_rejected_key' });
    const unreachable = setup({ login: { outcome: 'unreachable' } });
    expect(await unreachable.service.save('copilot', 'work-1a2b', KEY)).toMatchObject({ ok: false, problem: 'github_unreachable' });
    expect(unreachable.store.save).not.toHaveBeenCalled();
  });

  it('accepts the first key for an account whose login has not been verified yet', async () => {
    const first = setup({ account: { ...WORK, expectedLogin: null } });
    expect(await first.service.save('copilot', 'work-1a2b', KEY)).toMatchObject({ ok: true });
  });

  it('refuses a classic token before asking GitHub anything, and never puts the key in a message', async () => {
    const { service, probeGithubLogin } = setup();
    const classic = `ghp_${'D'.repeat(36)}`;
    const result = await service.save('copilot', 'work-1a2b', classic);
    expect(result).toMatchObject({ ok: false, problem: 'classic_github_token' });
    expect(JSON.stringify(result)).not.toContain(classic);
    expect(probeGithubLogin).not.toHaveBeenCalled();
  });

  it('saves a Cursor key as pasted, with no GitHub check', async () => {
    const { service, probeGithubLogin, store } = setup();
    expect(await service.save('cursor', 'default', 'k'.repeat(30))).toMatchObject({ ok: true });
    expect(probeGithubLogin).not.toHaveBeenCalled();
    expect(store.save).toHaveBeenCalledWith(expect.not.objectContaining({ login: expect.anything() }));
  });

  it('refuses an account Harness does not know, and a Copilot account on another host', async () => {
    expect(await setup().service.save('copilot', 'nobody-1a2b', KEY)).toMatchObject({ ok: false, problem: 'unknown_account' });
    expect(await setup().service.save('cursor', 'other', 'k'.repeat(30))).toMatchObject({ ok: false, problem: 'unknown_account' });
    expect(await setup({ account: { ...WORK, host: 'ghe.example.test' } }).service.save('copilot', 'work-1a2b', KEY)).toMatchObject({ ok: false, problem: 'unknown_account' });
  });

  it('maps a vault failure to a fixed reason and never repeats the vault\'s own text', async () => {
    const locked = Object.assign(new Error(`bw said: ${KEY}`), { code: 'vault_locked' });
    const result = await setup({ saveError: locked }).service.save('copilot', 'work-1a2b', KEY);
    expect(result).toMatchObject({ ok: false, problem: 'vault_locked' });
    expect(JSON.stringify(result)).not.toContain(KEY);
    expect(await setup({ saveError: new Error('anything') }).service.save('copilot', 'work-1a2b', KEY)).toMatchObject({ ok: false, problem: 'save_failed' });
  });
});

describe('ProviderKeyService reading', () => {
  it('reports whether a key is saved and when, and reads the vault every time so a removed or replaced key is never handed on', async () => {
    const { service, store, replaceStored } = setup({ stored: { key: KEY, savedAt: NOW - 1000 } });
    expect(await service.status('copilot', 'work-1a2b')).toEqual({ tool: 'copilot', accountId: 'work-1a2b', present: true, savedAt: NOW - 1000 });
    expect(await service.keyFor('copilot', 'work-1a2b')).toBe(KEY);
    expect(store.read).toHaveBeenCalledTimes(2);
    const replacement = `github_pat_${'B'.repeat(40)}`;
    replaceStored({ key: replacement, savedAt: NOW });
    expect(await service.keyFor('copilot', 'work-1a2b')).toBe(replacement);
    replaceStored(null);
    expect(await service.keyFor('copilot', 'work-1a2b')).toBeNull();
  });

  it('asks the vault for an account with no key each time, and never throws for a session', async () => {
    const { service, store } = setup({ stored: null });
    expect(await service.keyFor('cursor', 'default')).toBeNull();
    expect(await service.keyFor('cursor', 'default')).toBeNull();
    expect(store.read).toHaveBeenCalledTimes(2);

    const broken = setup();
    broken.store.read.mockRejectedValue(Object.assign(new Error('x'), { code: 'vault_locked' }));
    expect(await broken.service.keyFor('cursor', 'default')).toBeNull();
    expect((await broken.service.status('copilot', 'work-1a2b')).present).toBe(false);
  });

  it('uses a newly saved key straight away', async () => {
    const { service } = setup({ stored: null });
    expect(await service.keyFor('copilot', 'work-1a2b')).toBeNull();
    await service.save('copilot', 'work-1a2b', KEY);
    expect(await service.keyFor('copilot', 'work-1a2b')).toBe(KEY);
  });
});

describe('ProviderKeyService.noteMissing', () => {
  it('tells James once per account which key to create and where, and clears the message when a key is saved', async () => {
    const { service, notify, resolveNotice } = setup();
    service.noteMissing('copilot', 'work-1a2b');
    service.noteMissing('copilot', 'work-1a2b');
    expect(notify).toHaveBeenCalledTimes(1);
    const notice = (notify.mock.calls[0] as unknown[])[0] as { body: string; fingerprintFields: unknown; resolveKey: string };
    expect(notice.body).toContain(PROVIDER_KEY_GUIDES.copilot.createAt);
    expect(notice.body).toContain('Work');
    expect(notice.fingerprintFields).toEqual({ tool: 'copilot', accountId: 'work-1a2b', cause: 'key-missing' });
    await service.save('copilot', 'work-1a2b', KEY);
    expect(resolveNotice).toHaveBeenCalledWith(notice.resolveKey);
  });

  it('says nothing for an account it does not know, and tries again when the notice was held back', () => {
    expect(setup({ account: null }).service.noteMissing('copilot', 'x')).toBeUndefined();
    const held = setup({ account: null });
    held.service.noteMissing('copilot', 'x');
    expect(held.notify).not.toHaveBeenCalled();
    const quiet = setup({ shown: false });
    quiet.service.noteMissing('copilot', 'work-1a2b');
    quiet.service.noteMissing('copilot', 'work-1a2b');
    expect(quiet.notify).toHaveBeenCalledTimes(2);
  });
});
