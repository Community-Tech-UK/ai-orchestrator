/**
 * Claude Route A: one one-year subscription token per account, used on every computer.
 *
 * `claude setup-token` prints a token that never renews, so two computers holding it cannot revoke each other the way
 * two holders of one renewing login do (see `claude-hardened-login.ts`). Harness mints it once, keeps it in Bitwarden
 * and hands it to a session as `CLAUDE_CODE_OAUTH_TOKEN` for that session only. This file holds the rules every part
 * of that route shares: what a token looks like, when it ends and when it is replaced. Nothing here touches a secret
 * except to test its shape, and nothing returns one.
 */

import type { ClaudeOneYearTokenRecord } from '../../../shared/types/provider-account.types';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Expiry is the mint date plus one year, unless the provider reports a different one (it has not so far). */
export const CLAUDE_TOKEN_LIFETIME_MS = 365 * DAY_MS;
/** A token is replaced this long before it ends, so a failed re-mint still leaves time to retry and to tell James. */
export const CLAUDE_TOKEN_REMINT_LEAD_MS = 30 * DAY_MS;
/** The environment variable Claude Code reads a long-lived subscription token from. */
export const CLAUDE_OAUTH_TOKEN_ENV = 'CLAUDE_CODE_OAUTH_TOKEN';

/** `claude setup-token` prints `sk-ant-oat01-…`. Anything else is not stored or handed to a session. */
const TOKEN_PATTERN = /^sk-ant-oat01-[A-Za-z0-9_-]{20,400}$/;

export function isClaudeOneYearToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN_PATTERN.test(value);
}

/** The first token in a block of text, or null. For the capture of the mint command's output only. */
export function findClaudeOneYearToken(text: string): string | null {
  const match = /sk-ant-oat01-[A-Za-z0-9_-]{20,400}/.exec(text);
  return match ? match[0] : null;
}

export function claudeTokenExpiresAt(mintedAt: number): number {
  return mintedAt + CLAUDE_TOKEN_LIFETIME_MS;
}

/** True once the token is inside its replacement window (or already over). */
export function claudeTokenDueForRemint(record: Pick<ClaudeOneYearTokenRecord, 'expiresAt'>, now: number): boolean {
  return record.expiresAt - now <= CLAUDE_TOKEN_REMINT_LEAD_MS;
}

export function claudeTokenExpired(record: Pick<ClaudeOneYearTokenRecord, 'expiresAt'>, now: number): boolean {
  return record.expiresAt <= now;
}
