/**
 * Which GitHub account a Copilot key belongs to. Asked of GitHub once, when the key is pasted in, so a key for the wrong
 * account is refused before it is saved and no session can run as someone else. The key is sent only as GitHub's own
 * bearer header, over HTTPS, to api.github.com; the reply's login name is the only thing read from it.
 */

const GITHUB_USER_URL = 'https://api.github.com/user';
const TIMEOUT_MS = 10_000;

export type GithubLoginResult =
  | { outcome: 'login'; login: string }
  | { outcome: 'rejected' }
  | { outcome: 'unreachable' };

export type GithubFetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ status: number; json(): Promise<unknown> }>;

export async function probeGithubLogin(key: string, fetchImpl: GithubFetch = (url, init) => fetch(url, init)): Promise<GithubLoginResult> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    const response = await fetchImpl(GITHUB_USER_URL, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'harness' },
      signal: abort.signal,
    });
    if (response.status === 401 || response.status === 403) return { outcome: 'rejected' };
    if (response.status !== 200) return { outcome: 'unreachable' };
    const body = await response.json() as { login?: unknown } | null;
    return typeof body?.login === 'string' && /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(body.login)
      ? { outcome: 'login', login: body.login } : { outcome: 'unreachable' };
  } catch {
    return { outcome: 'unreachable' };
  } finally {
    clearTimeout(timer);
  }
}
