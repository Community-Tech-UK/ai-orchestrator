import { describe, expect, it } from 'vitest';
import type { ProviderKeyProblem } from '../../../shared/types/provider-key.types';
import { checkProviderKey, describeMissingProviderKey, describeProviderKeyProblem, providerKeyEnv } from './provider-key-rules';

const FINE_GRAINED = `github_pat_${'A'.repeat(40)}`;
const OAUTH = `gho_${'B'.repeat(36)}`;
const APP_USER = `ghu_${'C'.repeat(36)}`;
const CLASSIC = `ghp_${'D'.repeat(36)}`;

describe('Copilot key rules', () => {
  it.each([FINE_GRAINED, OAUTH, APP_USER])('accepts a token the Copilot CLI reads', (key) => {
    expect(checkProviderKey('copilot', key)).toEqual({ ok: true });
  });

  it('refuses a classic ghp_ token, which the Copilot CLI silently ignores, with its own reason', () => {
    expect(checkProviderKey('copilot', CLASSIC)).toEqual({ ok: false, problem: 'classic_github_token' });
    expect(describeProviderKeyProblem('copilot', 'classic_github_token')).toMatch(/classic.*Copilot Requests/);
  });

  it('refuses an empty paste, something that is not a GitHub token and a cut-off token', () => {
    expect(checkProviderKey('copilot', '')).toEqual({ ok: false, problem: 'empty' });
    expect(checkProviderKey('copilot', 'sk-something-else-entirely-1234567890')).toEqual({ ok: false, problem: 'not_a_github_token' });
    expect(checkProviderKey('copilot', 'github_pat_short')).toEqual({ ok: false, problem: 'malformed' });
    expect(checkProviderKey('copilot', `${FINE_GRAINED} extra`)).toEqual({ ok: false, problem: 'malformed' });
  });
});

describe('Cursor key rules', () => {
  it('accepts one run of printable characters and refuses whitespace, control characters and short pastes', () => {
    expect(checkProviderKey('cursor', 'key_' + 'x'.repeat(30))).toEqual({ ok: true });
    expect(checkProviderKey('cursor', 'two words ' + 'x'.repeat(30))).toEqual({ ok: false, problem: 'malformed' });
    expect(checkProviderKey('cursor', 'short')).toEqual({ ok: false, problem: 'malformed' });
    expect(checkProviderKey('cursor', '')).toEqual({ ok: false, problem: 'empty' });
  });
});

describe('what a session receives', () => {
  it('sets the one variable each tool reads', () => {
    expect(providerKeyEnv('copilot', FINE_GRAINED)).toEqual({ COPILOT_GITHUB_TOKEN: FINE_GRAINED });
    expect(providerKeyEnv('cursor', 'k')).toEqual({ CURSOR_API_KEY: 'k' });
  });
});

describe('plain wording', () => {
  const problems: ProviderKeyProblem[] = ['empty', 'classic_github_token', 'not_a_github_token', 'malformed', 'unknown_account', 'wrong_github_account',
    'github_rejected_key', 'github_unreachable', 'vault_locked', 'vault_organization_not_configured', 'vault_organization_mismatch', 'save_failed'];

  it.each(problems)('has a sentence for %s that never carries a key', (problem) => {
    for (const tool of ['copilot', 'cursor'] as const) {
      const text = describeProviderKeyProblem(tool, problem);
      expect(text.length).toBeGreaterThan(10);
      expect(text).not.toMatch(/github_pat_[A-Za-z0-9]{10}/);
    }
  });

  it('names exactly which key to create and where, for each tool', () => {
    const copilot = describeMissingProviderKey('copilot', 'Work');
    expect(copilot).toContain('fine-grained personal access token');
    expect(copilot).toContain('https://github.com/settings/personal-access-tokens/new');
    expect(copilot).toContain('Work');
    expect(describeMissingProviderKey('cursor', 'Cursor')).toContain('user API key');
  });
});
