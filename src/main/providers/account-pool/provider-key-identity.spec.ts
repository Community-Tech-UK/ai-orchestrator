import { describe, expect, it, vi } from 'vitest';
import { probeGithubLogin, type GithubFetch } from './provider-key-identity';

const KEY = `github_pat_${'A'.repeat(40)}`;
const reply = (status: number, body: unknown = {}): GithubFetch => vi.fn(async () => ({ status, json: async () => body }));

describe('probeGithubLogin', () => {
  it('asks api.github.com who the key belongs to, sending the key only as the bearer header', async () => {
    const fetchImpl = reply(200, { login: 'octo-user', id: 1 });
    expect(await probeGithubLogin(KEY, fetchImpl)).toEqual({ outcome: 'login', login: 'octo-user' });
    const [url, init] = (fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0] as [string, { headers: Record<string, string> }];
    expect(url).toBe('https://api.github.com/user');
    expect(init.headers['Authorization']).toBe(`Bearer ${KEY}`);
    expect(url).not.toContain(KEY);
  });

  it('reports a refused key, an unreachable GitHub and an unreadable answer without a login', async () => {
    expect(await probeGithubLogin(KEY, reply(401))).toEqual({ outcome: 'rejected' });
    expect(await probeGithubLogin(KEY, reply(403))).toEqual({ outcome: 'rejected' });
    expect(await probeGithubLogin(KEY, reply(500))).toEqual({ outcome: 'unreachable' });
    expect(await probeGithubLogin(KEY, reply(200, { login: 'has spaces and /slashes' }))).toEqual({ outcome: 'unreachable' });
    expect(await probeGithubLogin(KEY, vi.fn(async () => { throw new Error(`network ${KEY}`); }))).toEqual({ outcome: 'unreachable' });
  });
});
