/**
 * What the spare-usage service remembers, in memory only, for each provider and account:
 * - when the weekly figure was last really read (the `takenAt` of the last reading that is not a header re-stamp),
 * - when it last asked for a forced reading,
 * - when James last used the account.
 *
 * An account is its provider and its id together: the id `legacy` exists once per provider.
 */
import type { ProviderQuotaSnapshot } from '../../shared/types/provider-quota.types';
import { FORCED_READING_INTERVAL_MS } from './spare-usage-constants';

/** The id the original sign-in has. A reading with no `accountProfileId` belongs to it. */
export const LEGACY_ACCOUNT_ID = 'legacy';

export function accountKey(provider: string, accountProfileId: string): string {
  return `${provider}:${accountProfileId}`;
}

export class SpareUsageMemory {
  private readonly readAt = new Map<string, number>();
  private readonly forcedAt = new Map<string, number>();
  private readonly usedAt = new Map<string, number>();

  /**
   * Notes one usage reading. Only a reading that was not made from rate-limit headers, did not fail, and carries a later
   * `takenAt` than the last one moves the "really read" time, and only then does it return true. It is always the
   * reading's own `takenAt`, never the moment the event arrived: a failed probe after a good one comes back with the old
   * figures and the old `takenAt`, and a header reading re-stamps the whole reading as new.
   */
  noteReading(snapshot: ProviderQuotaSnapshot): boolean {
    if (snapshot.source === 'header' || !snapshot.ok) return false;
    const key = accountKey(snapshot.provider, snapshot.accountProfileId ?? LEGACY_ACCOUNT_ID);
    const before = this.readAt.get(key);
    if (before !== undefined && snapshot.takenAt <= before) return false;
    this.readAt.set(key, snapshot.takenAt);
    return true;
  }

  weeklyReadAt(provider: string, accountProfileId: string): number | null {
    return this.readAt.get(accountKey(provider, accountProfileId)) ?? null;
  }

  /** A forced reading may be asked for now: none was asked for in the last five minutes. */
  forcedReadingDue(provider: string, accountProfileId: string, now: number): boolean {
    const last = this.forcedAt.get(accountKey(provider, accountProfileId));
    return last === undefined || now - last >= FORCED_READING_INTERVAL_MS || now < last;
  }

  noteForcedReadingAsked(provider: string, accountProfileId: string, now: number): void {
    this.forcedAt.set(accountKey(provider, accountProfileId), now);
  }

  /** James used the account at `at`. A later stamp replaces an earlier one; an earlier one never replaces a later. */
  stampUse(provider: string, accountProfileId: string, at: number): void {
    const key = accountKey(provider, accountProfileId);
    const before = this.usedAt.get(key);
    if (before === undefined || at > before) this.usedAt.set(key, at);
  }

  lastUse(provider: string, accountProfileId: string): number | null {
    return this.usedAt.get(accountKey(provider, accountProfileId)) ?? null;
  }
}
