import { describe, expect, it } from 'vitest';
import {
  CLAUDE_TOKEN_LIFETIME_MS, CLAUDE_TOKEN_REMINT_LEAD_MS, claudeTokenDueForRemint, claudeTokenExpired, claudeTokenExpiresAt,
  findClaudeOneYearToken, isClaudeOneYearToken,
} from './claude-one-year-token';
import { redactAllSecrets } from '../../security/secret-redaction';

const TOKEN = 'sk-ant-oat01-placeholderplaceholderplaceholder';

describe('claude one-year token rules', () => {
  it('recognises only the setup-token shape', () => {
    expect(isClaudeOneYearToken(TOKEN)).toBe(true);
    expect(isClaudeOneYearToken('sk-ant-api03-placeholderplaceholderplaceholder')).toBe(false);
    expect(isClaudeOneYearToken(`${TOKEN}\n`)).toBe(false);
    expect(isClaudeOneYearToken(undefined)).toBe(false);
  });

  it('finds a token inside a block of terminal text', () => {
    expect(findClaudeOneYearToken(`Your OAuth token (valid for 1 year):\n\n${TOKEN}\n\nStore this token securely.`)).toBe(TOKEN);
    expect(findClaudeOneYearToken('no token here')).toBeNull();
  });

  it('ends a year after the mint and is due 30 days before that', () => {
    const minted = Date.UTC(2026, 11, 1);
    const expiresAt = claudeTokenExpiresAt(minted);
    expect(expiresAt - minted).toBe(CLAUDE_TOKEN_LIFETIME_MS);
    expect(claudeTokenDueForRemint({ expiresAt }, expiresAt - CLAUDE_TOKEN_REMINT_LEAD_MS - 1)).toBe(false);
    expect(claudeTokenDueForRemint({ expiresAt }, expiresAt - CLAUDE_TOKEN_REMINT_LEAD_MS)).toBe(true);
    expect(claudeTokenExpired({ expiresAt }, expiresAt - 1)).toBe(false);
    expect(claudeTokenExpired({ expiresAt }, expiresAt)).toBe(true);
  });

  it('is redacted wherever secrets are scrubbed', () => {
    expect(redactAllSecrets(`token ${TOKEN}`)).not.toContain(TOKEN);
  });
});
