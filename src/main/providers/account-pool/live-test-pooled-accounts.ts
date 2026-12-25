/**
 * Live-test copy only: stand-in pooled Claude accounts a live check can own, with no sign-in behind them.
 *
 * A copy has no signed-in pool account, so a check about how the pool routes a first message, or how the spare-usage rules
 * treat a pooled account inside its last 36 hours, had no account to look at: the binding check read "not signed in", the
 * usage probe found no credentials and any figure was overwritten by the next probe. This module makes the smallest owned
 * thing that fixes that, and nothing wider:
 *
 * - It creates at most {@link MAX_LIVE_TEST_POOLED_ACCOUNTS} ordinary non-legacy Claude profiles through the real store, and
 *   only while the live-test Claude stand-in is installed in the copy. Their ID marks them as stand-ins, for which the real
 *   CLI is never run (`live-test-stand-in-accounts.ts`).
 * - It acts on the accounts it made alone, listed in its record in the copy's profile (`live-test-stand-in-record.ts`): a
 *   real account, the original sign-in or any other profile is refused, never touched. That includes an account carrying the
 *   stand-in mark that another route saved, since a whole-list settings write can save any ID.
 * - For one of its accounts it holds a usage reading (the quota service's account pin) and keeps it fresh. Everything else
 *   in the pool (routing order, the ownership acknowledgement, enabling, the spare-usage switch) is the pool's own
 *   controls, unchanged.
 *
 * The pin is in memory, so stopping the copy ends it; the accounts are saved like any other, so they can be given figures
 * again or removed after a restart.
 */
import type { LiveTestClaudeUsage } from '@contracts/schemas/quota';
import type { ProviderAccountProfile } from '../../../shared/types/provider-account.types';
import { harnessLiveTestDataPath, resolveLiveTestClaudeStandIn } from '../../app/live-test-context';
import { liveTestClaudeSnapshot } from '../../core/system/provider-quota/live-test-claude-snapshot';
import { getProviderQuotaService, type ProviderQuotaService } from '../../core/system/provider-quota-service';
import { getLogger } from '../../logging/logger';
import { isLiveTestStandInAccountId, LIVE_TEST_STAND_IN_ID_STEM } from './live-test-stand-in-accounts';
import { liveTestStandInRecordIn, type LiveTestStandInRecord } from './live-test-stand-in-record';
import { getProviderAccountBindingService } from './provider-account-binding-service';
import {
  getProviderAccountStore,
  onProviderAccountsChanged,
  ProviderAccountRuleError,
  type ProviderAccountStore,
} from './provider-account-store';

const logger = getLogger('LiveTestPooledAccounts');

export const MAX_LIVE_TEST_POOLED_ACCOUNTS = 3;
/** A held reading is re-stamped this often, well inside the 15 minutes the spare-usage rules call fresh. */
export const LIVE_TEST_RESTAMP_INTERVAL_MS = 5 * 60 * 1000;

/** A plain sentence the caller can show; never a path or a secret. */
export class LiveTestPooledAccountRefusal extends Error {}

/** The store's rule refusals are plain sentences; anything else (a failed settings write) is not and passes through. */
function refuseStoreRule<T>(action: () => T): T {
  try {
    return action();
  } catch (error) {
    if (error instanceof ProviderAccountRuleError) throw new LiveTestPooledAccountRefusal(error.message);
    throw error;
  }
}

export const NO_STAND_IN_REASON = 'The Claude stand-in is not installed in this copy, so no stand-in account can be made or given figures. Install it first (live-test-overrides/claude).';
export const NOT_OWNED_REASON = 'That account was not made by this control, so it is left alone.';

export interface LiveTestPooledAccountSummary {
  profileId: string;
  label: string;
  enabled: boolean;
  pinned: boolean;
  windows: { id: string; label: string; used: number; limit: number; resetsAt: number | null }[];
}

export interface LiveTestPooledAccountsStatus {
  standIn: boolean;
  /** Why a stand-in that is present was not accepted (not a plain file of this user's, for example). */
  standInProblem?: string;
  accounts: LiveTestPooledAccountSummary[];
}

export interface LiveTestPooledAccountsDeps {
  store: Pick<ProviderAccountStore, 'createProfile' | 'getProfile' | 'listProfiles' | 'removeProfile'>;
  /** The IDs of the accounts this control made; only it writes them. */
  record: LiveTestStandInRecord;
  quota: Pick<ProviderQuotaService, 'pinLiveTestSnapshot' | 'forgetLiveTestAccount' | 'isLiveTestPinned' | 'getSnapshot' | 'getAll'>;
  /** The stand-in `claude` file, or null when none is installed (or this is not a live-test copy). */
  standIn: () => string | null;
  /** Profile ids that a running session is using, for the store's in-use refusal. */
  profilesInUse: () => readonly string[];
  /** Forget a cached sign-in check after an account is removed. */
  invalidateBinding: (profileId: string) => void;
  now?: () => number;
  setInterval?: (handler: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearInterval?: (timer: ReturnType<typeof setInterval>) => void;
}

function toSummary(
  profile: ProviderAccountProfile,
  quota: LiveTestPooledAccountsDeps['quota'],
): LiveTestPooledAccountSummary {
  const snapshot = quota.getSnapshot('claude', profile.id);
  return {
    profileId: profile.id,
    label: profile.label,
    enabled: profile.enabled,
    pinned: quota.isLiveTestPinned('claude', profile.id),
    windows: (snapshot?.windows ?? []).map(({ id, label, used, limit, resetsAt }) => ({ id, label, used, limit, resetsAt })),
  };
}

export class LiveTestPooledAccounts {
  /** The re-stamp timer of each account that has figures. */
  private readonly held = new Map<string, ReturnType<typeof setInterval>>();
  private readonly stopWatchingAccounts: () => void;
  /** The record's IDs, read once and then kept in step with every write. */
  private ownedIds: Set<string> | null = null;

  constructor(private readonly deps: LiveTestPooledAccountsDeps) {
    // However a stand-in leaves the pool (this control, the pool's own, a settings write), its figures go with it.
    this.stopWatchingAccounts = onProviderAccountsChanged(() => this.forgetRemoved());
  }

  private now(): number { return this.deps.now?.() ?? Date.now(); }

  private owned(): Set<string> {
    this.ownedIds ??= new Set(this.deps.record.load());
    return this.ownedIds;
  }

  private ownedProfiles(): ProviderAccountProfile[] {
    const owned = this.owned();
    return this.deps.store.listProfiles('claude').filter((profile) => owned.has(profile.id));
  }

  /** An account that left the pool leaves the record, so the same ID saved again by another route is not taken as its own. */
  private pruneRecord(): void {
    const owned = this.owned();
    const gone = [...owned].filter((id) => !this.deps.store.getProfile('claude', id));
    if (gone.length === 0) return;
    for (const id of gone) owned.delete(id);
    this.deps.record.save([...owned]);
  }

  private assertStandIn(): void {
    if (!this.deps.standIn()) throw new LiveTestPooledAccountRefusal(NO_STAND_IN_REASON);
  }

  private stopHolding(profileId: string): void {
    const timer = this.held.get(profileId);
    if (!timer) return;
    (this.deps.clearInterval ?? clearInterval)(timer);
    this.held.delete(profileId);
  }

  private forgetRemoved(): void {
    for (const { accountProfileId: id } of this.deps.quota.getAll().accountSnapshots ?? []) {
      if (!id || !isLiveTestStandInAccountId(id) || this.deps.store.getProfile('claude', id)) continue;
      this.stopHolding(id);
      this.deps.quota.forgetLiveTestAccount('claude', id);
    }
    this.pruneRecord();
  }

  private ownedProfile(profileId: string): ProviderAccountProfile {
    const profile = this.owned().has(profileId) ? this.deps.store.getProfile('claude', profileId) : null;
    if (!profile) throw new LiveTestPooledAccountRefusal(NOT_OWNED_REASON);
    return profile;
  }

  create(label: string): LiveTestPooledAccountSummary {
    this.assertStandIn();
    if (this.ownedProfiles().length >= MAX_LIVE_TEST_POOLED_ACCOUNTS) {
      throw new LiveTestPooledAccountRefusal(`At most ${MAX_LIVE_TEST_POOLED_ACCOUNTS} stand-in accounts at a time. Remove one first.`);
    }
    const owned = this.owned();
    const profile = refuseStoreRule(() => this.deps.store.createProfile(
      { provider: 'claude', label, automationPolicy: 'allow-routed' }, LIVE_TEST_STAND_IN_ID_STEM));
    try {
      this.deps.record.save([...owned, profile.id]);
    } catch (error) {
      // Not recorded, so out of this control's reach: take it back out rather than leave it in the pool.
      try {
        this.deps.store.removeProfile('claude', profile.id);
      } catch (removeError) {
        logger.warn('Could not take back a stand-in account whose record write failed', {
          profileId: profile.id, error: removeError instanceof Error ? removeError.message : String(removeError),
        });
      }
      throw error;
    }
    owned.add(profile.id);
    logger.info('Made a live-test stand-in pooled account', { profileId: profile.id });
    return toSummary(profile, this.deps.quota);
  }

  setUsage(profileId: string, usage: LiveTestClaudeUsage): LiveTestPooledAccountSummary {
    const profile = this.ownedProfile(profileId);
    this.assertStandIn();
    // The builder only checks the figures (a reset outside the next 8 days, two figures for one allowance): each throw is a refusal.
    let snapshot: ReturnType<typeof liveTestClaudeSnapshot>;
    try {
      snapshot = liveTestClaudeSnapshot(usage, this.now());
    } catch (error) {
      throw new LiveTestPooledAccountRefusal(error instanceof Error ? error.message : String(error));
    }
    this.deps.quota.pinLiveTestSnapshot('claude', snapshot, profileId);
    this.stopHolding(profileId);
    const timer = (this.deps.setInterval ?? setInterval)(() => {
      // The same figures, read "now": a held reading must not go stale while a check watches the account.
      this.deps.quota.pinLiveTestSnapshot('claude', { ...snapshot, takenAt: this.now() }, profileId);
    }, LIVE_TEST_RESTAMP_INTERVAL_MS);
    if (typeof timer.unref === 'function') timer.unref();
    this.held.set(profileId, timer);
    return toSummary(profile, this.deps.quota);
  }

  /** Never fails over the stand-in: it also answers a change that has already been saved. */
  status(): LiveTestPooledAccountsStatus {
    const accounts = this.ownedProfiles().map((profile) => toSummary(profile, this.deps.quota));
    try {
      return { standIn: this.deps.standIn() !== null, accounts };
    } catch (error) {
      return { standIn: false, standInProblem: error instanceof Error ? error.message : String(error), accounts };
    }
  }

  remove(profileId: string): void {
    this.ownedProfile(profileId);
    // The store refuses an account a running session is using, and the last enabled account.
    refuseStoreRule(() => this.deps.store.removeProfile('claude', profileId, this.deps.profilesInUse()));
    this.deps.invalidateBinding(profileId);
    logger.info('Removed a live-test stand-in pooled account', { profileId });
    // Normally already done by the pool's change notice. The account is gone either way, so a failed write is not a failure.
    try {
      this.pruneRecord();
    } catch (error) {
      logger.warn('Could not take a removed stand-in account off the record', {
        profileId, error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Ends every timer and stops watching the pool; the figures stay until the copy stops. */
  dispose(): void {
    this.stopWatchingAccounts();
    for (const id of [...this.held.keys()]) this.stopHolding(id);
  }
}

let instance: LiveTestPooledAccounts | null = null;

/** The copy's stand-in accounts. Only the live-test handler asks, and it is registered in a live-test copy alone. */
export function getLiveTestPooledAccounts(deps: { profilesInUse: () => readonly string[] } = { profilesInUse: () => [] }): LiveTestPooledAccounts {
  const dataPath = harnessLiveTestDataPath();
  if (!dataPath) throw new Error('Stand-in accounts exist only in a live-test copy.');
  instance ??= new LiveTestPooledAccounts({
    store: getProviderAccountStore(),
    record: liveTestStandInRecordIn(dataPath),
    quota: getProviderQuotaService(),
    standIn: resolveLiveTestClaudeStandIn,
    profilesInUse: deps.profilesInUse,
    invalidateBinding: (profileId) => getProviderAccountBindingService().invalidate('claude', profileId),
  });
  return instance;
}

export function _resetLiveTestPooledAccountsForTesting(): void {
  instance?.dispose();
  instance = null;
}
