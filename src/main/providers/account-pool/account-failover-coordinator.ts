/**
 * AccountFailoverCoordinator — moves a conversation to another account of the
 * same provider when its account hits a usage limit (spec §8.2).
 *
 * Sits in the provider-limit funnel between the ledger record (for the
 * exhausted profile) and `park()`. Two halves:
 *
 *  - `plan()` is SYNCHRONOUS and cheap (settings + ledger + cached quota): it
 *    decides whether a switch should be attempted at all, so the funnel can
 *    answer the adapter's turn without awaiting. It never picks the target.
 *  - `perform()` is async: under a per-provider lock it re-reads the ledger,
 *    verifies bindings, re-checks the signed-in candidates' usage with the
 *    provider (bounded; the cached numbers can be 15 minutes old), selects the
 *    target (checking again, one at a time, sign-ins whose check ran out of
 *    time), applies a `DesiredRuntime` with
 *    `accountHandoffKind: 'failover'` through the runtime reconciler, and
 *    re-sends the throttled turn once. With no candidate it hands back to the
 *    caller's park.
 *
 * A target must have usage left. Purchased credits count by default; callers
 * preventing overage charges can require included usage instead.
 *
 * Guardrails: failover mode, the ownership acknowledgement, a per-turn switch
 * cap (also bounded by profile count - 1), the switch cooldown, one decision
 * per provider at a time, and a short storm ramp on a freshly chosen target.
 */

import type {
  AccountBindingState,
  AccountHandoffKind,
  AccountInvocationOrigin,
  PooledProvider,
  ProviderAccountProfile,
} from '../../../shared/types/provider-account.types';
import { BINDING_CHECK_TIMEOUT, LEGACY_ACCOUNT_PROFILE_ID, isLogicalMiMoModel, isPooledProvider, pooledProviderLabel } from '../../../shared/types/provider-account.types';
import type { DesiredRuntime, Instance } from '../../../shared/types/instance.types';
import { isModelSwitchAllowedStatus } from '../../../shared/types/instance-status-policy';
import { getLogger } from '../../logging/logger';
import { emitProviderAccountEvent } from './provider-account-events';
import {
  selectAccount,
  type AccountQuotaEvidence,
  type ConsideredAccount,
} from './provider-account-selector';
import type { ProviderAccountStore } from './provider-account-store';
import type { ProviderAccountBindingService } from './provider-account-binding-service';
import { recheckTimedOutSignIns } from './provider-account-timed-out-recheck';

const logger = getLogger('AccountFailoverCoordinator');

const STORM_WINDOW_MS = 30_000;
const STORM_STEP_MS = 250;
const STORM_MAX_DELAY_MS = 5_000;
/** Under the provider lock: the session settled before the lock, so this only covers a send racing the switch. */
const IDLE_WAIT_MS = 5_000;
/**
 * Before the provider lock: how long a switch waits for the session to finish
 * whatever is running. A limited account rejects every turn within seconds,
 * but a restart can deliver several queued turns back to back, keeping the
 * session busy far longer than one rejection. Waiting here does not hold up
 * other sessions' switches.
 */
export const SETTLE_WAIT_MS = 60_000;
const IDLE_POLL_MS = 50;
/** Upper bound on the pre-switch usage re-check; past it the cached evidence decides. */
export const FRESH_QUOTA_TIMEOUT_MS = 12_000;
/** Turns re-sent by switches, remembered per instance so a duplicate report of one adds no note. */
const DELIVERED_PROMPT_MEMORY = 16;
/** A report matches a re-sent turn only this soon after it; identical text later is a new turn. */
const DELIVERED_PROMPT_MATCH_MS = 60_000;

export interface AccountFailoverParams {
  instanceId: string;
  provider: PooledProvider;
  model: string | null;
  /** The profile that was just rejected (`legacy` for an unstamped session). */
  exhaustedProfileId: string;
  resumeAt: number | null;
  /** The throttled turn (provider text, possibly a Harness-authored envelope) to re-send after the switch. */
  resumePrompt: string | null;
  reason: string;
  /** Whether a target may run only on purchased credits. Defaults to true. */
  allowCredits?: boolean;
  handoffKind?: Extract<AccountHandoffKind, 'failover' | 'preemptive'>;
  /** What took the account out of service. Defaults to a usage limit; only the wording differs. */
  trigger?: 'usage-limit' | 'signed-out';
}

/** Effective MiMo allowance or five-hour usage at which a live session approaches its limit. */
function preemptiveThreshold(policy: { preemptive: { thresholdPct: number } }): number {
  return policy.preemptive.thresholdPct;
}

export type AccountFailoverPlan =
  | { kind: 'switch' }
  | { kind: 'offer'; toProfileId: string }
  | { kind: 'none'; reason: 'no-pool' | 'mode-off' | 'cap-reached' | 'cooldown' | 'no-candidate' };

export type AccountFailoverOutcome =
  | { outcome: 'switched'; toProfileId: string; continuity: 'native-resume' | 'replay' }
  | { outcome: 'offered'; toProfileId: string }
  /**
   * The instance had already left the exhausted profile. `turnNotSent` is true
   * when the reported turn is not one a switch re-sent: it is deliberately not
   * sent automatically (it could race the running turn or repeat a cancelled
   * one), and the caller tells the user to send it again.
   */
  | { outcome: 'already-moved'; toProfileId: string; turnNotSent: boolean }
  | {
      outcome: 'not-switched';
      /**
       * `sign-in-unchecked`: no account could be confirmed, but one whose sign-in check ran out of time (a busy
       * computer) could take the session if it is signed in.
       */
      reason: 'no-pool' | 'mode-off' | 'cap-reached' | 'cooldown' | 'no-candidate' | 'sign-in-unchecked' | 'busy' | 'apply-failed' | 'cancelled';
      considered: ConsideredAccount[];
    };

export interface AccountFailoverDeps {
  store: () => ProviderAccountStore;
  bindings: () => ProviderAccountBindingService;
  getParkedProfileIds: (provider: PooledProvider, model: string | null) => string[];
  /** When each parked profile's newest limit was recorded; lets newer usage evidence lift a stale park. */
  getParkedSince?: (provider: PooledProvider, model: string | null) => ReadonlyMap<string, number>;
  getQuotaEvidence: (provider: PooledProvider, profileId: string) => AccountQuotaEvidence | null;
  /** Ask the provider for a profile's current usage, bypassing probe throttling. Failures are ignored. */
  refreshQuotaEvidence?: (provider: PooledProvider, profileId: string) => Promise<void>;
  getInstance: (instanceId: string) => Instance | undefined;
  applyRuntimeChange: (instanceId: string, desired: DesiredRuntime) => Promise<Instance>;
  resendInput: (instanceId: string, prompt: string) => void | Promise<void>;
  /** Visible notice if the asynchronous replay fails; the account remains switched. */
  reportResendFailure?: (instanceId: string) => void;
  notify: (input: { kind: string; instanceId: string; title: string; body: string }) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

interface TurnSwitchState {
  prompt: string | null;
  count: number;
  lastSwitchAt: number;
}

export class AccountFailoverCoordinator {
  private readonly locks = new Map<PooledProvider, Promise<void>>();
  private readonly activeOperations = new Map<string, Set<AbortController>>();
  private readonly turnState = new Map<string, TurnSwitchState>();
  /** Recent target selections per `provider:profileId`, for the storm ramp. */
  private readonly recentTargets = new Map<string, number[]>();
  private readonly lastUsedAt = new Map<string, number>();
  private readonly deliveredPrompts = new Map<string, Array<{ prompt: string; at: number }>>();

  constructor(private readonly deps: AccountFailoverDeps) {}

  /** A different input starts a new turn's switch allowance; the cooldown still applies. */
  observeInput(instanceId: string, prompt: string | null): void {
    const turn = this.turnState.get(instanceId);
    if (turn && turn.prompt !== prompt) this.turnState.set(instanceId, { ...turn, prompt, count: 0 });
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private sleep(ms: number): Promise<void> {
    return this.deps.sleep?.(ms) ?? new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Pre-emptive live-session switch at a turn boundary (spec §8.4, off by
   * default): the session's account is at or above the pool threshold on its
   * effective MiMo allowance or five-hour window and another account is under it. Only in automatic,
   * acknowledged pools; never offered.
   */
  shouldSwitchPreemptively(params: AccountFailoverParams): boolean {
    try {
      const store = this.deps.store();
      const policy = store.getPoolPolicy(params.provider);
      if (!policy.preemptive.liveSessionsAtTurnBoundary) return false;
      if (policy.failoverMode !== 'automatic' || policy.acknowledgedOwnershipAt === null) return false;
      const evidence = this.deps.getQuotaEvidence(params.provider, params.exhaustedProfileId);
      const utilisation = evidence?.allowancePct ?? evidence?.fiveHourPct;
      if (typeof utilisation !== 'number' || utilisation < preemptiveThreshold(policy)) return false;
      const plan = this.plan({ ...params, handoffKind: 'preemptive' });
      return plan.kind === 'switch';
    } catch {
      return false;
    }
  }

  /** Synchronous gate: should a switch be attempted for this rejection? */
  plan(params: AccountFailoverParams): AccountFailoverPlan {
    if (params.provider === 'opencode' && !isLogicalMiMoModel(params.model)) return { kind: 'none', reason: 'no-pool' };
    let profiles: ProviderAccountProfile[];
    let policy;
    try {
      const store = this.deps.store();
      profiles = store.listProfiles(params.provider);
      policy = store.getPoolPolicy(params.provider);
    } catch {
      return { kind: 'none', reason: 'no-pool' };
    }
    if (!profiles.some((profile) => !profile.isLegacy)) return { kind: 'none', reason: 'no-pool' };
    if (policy.failoverMode === 'off') return { kind: 'none', reason: 'mode-off' };

    const turn = this.turnState.get(params.instanceId);
    const sameTurn = turn !== undefined && turn.prompt === params.resumePrompt;
    const cap = Math.min(policy.maxSwitchesPerTurn, Math.max(0, profiles.length - 1));
    if (sameTurn && turn.count >= cap) return { kind: 'none', reason: 'cap-reached' };
    if (cap === 0) return { kind: 'none', reason: 'cap-reached' };
    if (turn && this.now() - turn.lastSwitchAt < policy.switchCooldownMs) {
      return { kind: 'none', reason: 'cooldown' };
    }

    // Cheap eligibility with cached bindings; perform() re-verifies under the lock.
    const selection = this.select(params, profiles, { useCachedBindings: true });
    if (selection.profileId === null) return { kind: 'none', reason: 'no-candidate' };
    // Mode `ask` also needs the acknowledgement to be meaningful; before it the
    // pool behaves as `ask` regardless of the stored mode (decision D8).
    if (policy.failoverMode === 'ask' || policy.acknowledgedOwnershipAt === null) {
      return { kind: 'offer', toProfileId: selection.profileId };
    }
    return { kind: 'switch' };
  }

  /**
   * Full failover: lock, re-select with verified bindings, apply the handoff,
   * re-send the turn. Callers handle unexpected binding or usage errors.
   */
  async perform(params: AccountFailoverParams): Promise<AccountFailoverOutcome> {
    const controller = new AbortController();
    const operations = this.activeOperations.get(params.instanceId) ?? new Set<AbortController>();
    operations.add(controller);
    this.activeOperations.set(params.instanceId, operations);
    try {
      return await this.performActive(params, controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return { outcome: 'not-switched', reason: 'cancelled', considered: [] };
      throw error;
    } finally {
      operations.delete(controller);
      if (operations.size === 0 && this.activeOperations.get(params.instanceId) === operations) {
        this.activeOperations.delete(params.instanceId);
      }
    }
  }

  private async performActive(params: AccountFailoverParams, signal: AbortSignal): Promise<AccountFailoverOutcome> {
    if (params.provider === 'opencode' && !isLogicalMiMoModel(params.model)) {
      return { outcome: 'not-switched', reason: 'no-pool', considered: [] };
    }
    // Checked before any guardrail: a late report for a profile this instance
    // already left must not be answered with `cooldown`/`cap-reached`, which
    // the caller would turn into a park on the old profile's reset time.
    if (this.isMovedOff(params)) {
      // Through the lock, so a switch still finishing (and its own re-send) lands first.
      return this.withProviderLock(params.provider, () => this.performLocked(params, signal));
    }
    const plan = this.plan(params);
    if (plan.kind === 'none') {
      if (plan.reason === 'no-candidate') this.emitExhausted(params);
      return { outcome: 'not-switched', reason: plan.reason, considered: [] };
    }
    if (plan.kind === 'offer') {
      this.offer(params, plan.toProfileId);
      return { outcome: 'offered', toProfileId: plan.toProfileId };
    }
    // A pre-emptive switch holds a turn the user just sent: it keeps the short wait.
    const settleMs = params.handoffKind === 'preemptive' ? IDLE_WAIT_MS : SETTLE_WAIT_MS;
    if (!(await this.waitForSwitchableInstance(params.instanceId, signal, settleMs))) {
      return { outcome: 'not-switched', reason: signal.aborted ? 'cancelled' : 'busy', considered: [] };
    }
    return this.withProviderLock(params.provider, () => this.performLocked(params, signal));
  }

  /** Tell the user another account is available (mode `ask`). */
  offer(params: AccountFailoverParams, toProfileId: string): void {
    const store = this.deps.store();
    const from = store.getProfile(params.provider, params.exhaustedProfileId);
    const to = store.getProfile(params.provider, toProfileId);
    const label = pooledProviderLabel(params.provider);
    emitProviderAccountEvent({
      event: 'account_failover_offered',
      provider: params.provider,
      profileId: toProfileId,
      fromProfileId: params.exhaustedProfileId,
      ...(params.resumeAt ? { resumeAt: params.resumeAt } : {}),
      instanceId: params.instanceId,
    });
    this.safeNotify({
      kind: 'account-failover-offer',
      instanceId: params.instanceId,
      title: params.trigger === 'signed-out' ? `${from?.label ?? label} is signed out` : `${from?.label ?? label} hit its usage limit`,
      body: `${to?.label ?? 'Another account'} is available. Switch this session's account from the session header to continue now.`,
    });
  }

  private async performLocked(params: AccountFailoverParams, signal: AbortSignal): Promise<AccountFailoverOutcome> {
    if (signal.aborted) return { outcome: 'not-switched', reason: 'cancelled', considered: [] };
    const store = this.deps.store();
    const profiles = store.listProfiles(params.provider);
    // Another failure for this instance may have moved it off the exhausted
    // profile while we waited for the lock: one switch per exhaustion. This runs
    // before the re-plan, whose cooldown would otherwise report `not-switched`.
    const moved = this.alreadyMovedOutcome(params);
    if (moved) return moved;
    // Re-plan under the lock: the target may be parked now, or the pool policy changed.
    const replan = this.plan(params);
    if (replan.kind === 'none') return { outcome: 'not-switched', reason: replan.reason, considered: [] };
    if (replan.kind === 'offer') {
      this.offer(params, replan.toProfileId);
      return { outcome: 'offered', toProfileId: replan.toProfileId };
    }

    // Controller bindings apply only to local execution. Remote candidates are
    // verified by the worker while applying the runtime change, before spawn.
    const remote = this.isRemoteExecution(params.instanceId);
    const bindingStates = new Map<string, AccountBindingState>();
    const timedOut = new Set<string>();
    if (!remote) {
      await Promise.all(profiles.filter((profile) => profile.enabled && profile.id !== params.exhaustedProfileId)
        .map(async (profile) => {
          const status = await this.deps.bindings().checkBinding(profile);
          bindingStates.set(profile.id, status.state);
          if (status.errorCode === BINDING_CHECK_TIMEOUT) timedOut.add(profile.id);
        }));
    }
    if (signal.aborted) return { outcome: 'not-switched', reason: 'cancelled', considered: [] };
    const cachedQuota = await this.refreshCandidateQuota(params, profiles, bindingStates, remote);
    if (signal.aborted) return { outcome: 'not-switched', reason: 'cancelled', considered: [] };
    const selectWith = (bindings: Map<string, AccountBindingState>) => this.select(params, profiles, { bindingStates: bindings, cachedQuota });
    const lastIds = this.deps.getInstance(params.instanceId)?.accountPreferences?.last ?? [];
    const selection = await recheckTimedOutSignIns({
      choice: selectWith(bindingStates), profiles, bindings: bindingStates, timedOut, select: selectWith,
      describe: (choice) => ({
        chosenId: choice.profileId,
        rank: choice.profileId === null ? 3 : lastIds.includes(choice.profileId) ? 1 : 0,
      }),
      recheck: async (profile) => {
        const status = await this.deps.bindings().checkBinding(profile, undefined, { retryTimeout: true });
        // Fresh usage too, as for the accounts that answered first time.
        if (status.state === 'authenticated') await this.refreshCandidateQuota(params, [profile], new Map([[profile.id, status.state]]), remote);
        return status;
      },
    });
    if (signal.aborted) return { outcome: 'not-switched', reason: 'cancelled', considered: selection.considered };
    if (selection.profileId === null) {
      const hopeful = new Map(bindingStates);
      for (const id of timedOut) hopeful.set(id, 'authenticated');
      if (timedOut.size > 0 && selectWith(hopeful).profileId !== null) {
        return { outcome: 'not-switched', reason: 'sign-in-unchecked', considered: selection.considered };
      }
      this.emitExhausted(params);
      return { outcome: 'not-switched', reason: 'no-candidate', considered: selection.considered };
    }
    const toProfileId = selection.profileId;

    if (!(await this.waitForSwitchableInstance(params.instanceId, signal, IDLE_WAIT_MS))) {
      return { outcome: 'not-switched', reason: signal.aborted ? 'cancelled' : 'busy', considered: selection.considered };
    }

    await this.stormRamp(params.provider, toProfileId);
    if (signal.aborted) return { outcome: 'not-switched', reason: 'cancelled', considered: selection.considered };

    const from = store.getProfile(params.provider, params.exhaustedProfileId);
    const to = store.getProfile(params.provider, toProfileId);
    const resetText = params.resumeAt ? `; resets ${new Date(params.resumeAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '';
    const handoffKind = params.handoffKind ?? 'failover';
    const handoffReason = handoffKind === 'preemptive'
      ? 'approaching usage limit'
      : params.trigger === 'signed-out' ? 'signed out' : `usage limit${resetText}`;
    const instance = this.deps.getInstance(params.instanceId);
    if (!instance) return { outcome: 'not-switched', reason: 'apply-failed', considered: selection.considered };

    try {
      await this.deps.applyRuntimeChange(params.instanceId, {
        provider: instance.provider,
        accountProfileId: toProfileId,
        accountHandoffKind: handoffKind,
        accountHandoffReason: handoffReason,
      });
    } catch (error) {
      if (signal.aborted) return { outcome: 'not-switched', reason: 'cancelled', considered: selection.considered };
      logger.warn('Account failover could not be applied', {
        instanceId: params.instanceId,
        provider: params.provider,
        toProfileId,
        error: error instanceof Error ? error.message : String(error),
      });
      return { outcome: 'not-switched', reason: 'apply-failed', considered: selection.considered };
    }

    if (signal.aborted) return { outcome: 'not-switched', reason: 'cancelled', considered: selection.considered };
    const turn = this.turnState.get(params.instanceId);
    const sameTurn = turn !== undefined && turn.prompt === params.resumePrompt;
    this.turnState.set(params.instanceId, {
      prompt: params.resumePrompt,
      count: sameTurn ? turn.count + 1 : 1,
      lastSwitchAt: this.now(),
    });
    this.lastUsedAt.set(`${params.provider}:${toProfileId}`, this.now());

    const updated = this.deps.getInstance(params.instanceId);
    const continuity = updated?.recoveryMethod === 'native' ? 'native-resume' : 'replay';
    emitProviderAccountEvent({
      event: 'account_failover_performed',
      provider: params.provider,
      profileId: toProfileId,
      fromProfileId: params.exhaustedProfileId,
      handoffKind,
      ...(params.resumeAt ? { resumeAt: params.resumeAt } : {}),
      instanceId: params.instanceId,
    });
    this.safeNotify({
      kind: 'account-switched',
      instanceId: params.instanceId,
      title: 'Account switched',
      body: `${from?.label ?? params.exhaustedProfileId} → ${to?.label ?? toProfileId} (${handoffReason}).`,
    });

    if (signal.aborted) return { outcome: 'not-switched', reason: 'cancelled', considered: selection.considered };
    if (params.resumePrompt) {
      this.rememberDelivered(params.instanceId, params.resumePrompt);
      try {
        // sendInput can await a whole provider turn: observe failures without
        // retaining the provider lock or automatically repeating uncertain work.
        void Promise.resolve(this.deps.resendInput(params.instanceId, params.resumePrompt))
          .catch(() => this.reportResendFailure(params.instanceId));
      } catch {
        this.reportResendFailure(params.instanceId);
      }
    }
    return { outcome: 'switched', toProfileId, continuity };
  }

  /**
   * Fresh usage for the signed-in candidates, so a switch never lands on an
   * account that ran out since the last poll. Returns the evidence held
   * before the re-check: a failed probe replaces the stored snapshot with an
   * error, and that must not erase what was already known.
   */
  private async refreshCandidateQuota(
    params: AccountFailoverParams,
    profiles: ProviderAccountProfile[],
    bindingStates: ReadonlyMap<string, AccountBindingState>,
    remote: boolean,
  ): Promise<Map<string, AccountQuotaEvidence>> {
    const cachedQuota = this.readQuota(params.provider, profiles);
    const refresh = this.deps.refreshQuotaEvidence;
    if (!refresh) return cachedQuota;
    const candidates = profiles.filter((profile) => profile.enabled
      && profile.id !== params.exhaustedProfileId
      && (remote || bindingStates.get(profile.id) === 'authenticated'));
    if (candidates.length === 0) return cachedQuota;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, FRESH_QUOTA_TIMEOUT_MS);
      timer.unref?.();
    });
    const refreshes = Promise.all(candidates.map((profile) =>
      refresh(params.provider, profile.id).catch(() => undefined)));
    try {
      await Promise.race([refreshes, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
    return cachedQuota;
  }

  private readQuota(provider: PooledProvider, profiles: ProviderAccountProfile[]): Map<string, AccountQuotaEvidence> {
    const quotaByProfile = new Map<string, AccountQuotaEvidence>();
    for (const profile of profiles) {
      try {
        const evidence = this.deps.getQuotaEvidence(provider, profile.id);
        if (evidence) quotaByProfile.set(profile.id, evidence);
      } catch {
        // Quota evidence is advisory.
      }
    }
    return quotaByProfile;
  }

  private isMovedOff(params: AccountFailoverParams): boolean {
    const current = this.deps.getInstance(params.instanceId);
    return current !== undefined && (current.accountProfileId ?? LEGACY_ACCOUNT_PROFILE_ID) !== params.exhaustedProfileId;
  }

  private isRemoteExecution(instanceId: string): boolean {
    return this.deps.getInstance(instanceId)?.executionLocation?.type === 'remote';
  }

  /** `already-moved` when the instance no longer runs on the exhausted profile; never sends anything. */
  private alreadyMovedOutcome(params: AccountFailoverParams): AccountFailoverOutcome | null {
    if (!this.isMovedOff(params)) return null;
    const toProfileId = this.deps.getInstance(params.instanceId)?.accountProfileId ?? LEGACY_ACCOUNT_PROFILE_ID;
    const prompt = params.resumePrompt;
    const now = this.now();
    const turnNotSent = Boolean(prompt) && !this.deliveredPrompts.get(params.instanceId)
      ?.some((entry) => entry.prompt === prompt && now - entry.at < DELIVERED_PROMPT_MATCH_MS);
    return { outcome: 'already-moved', toProfileId, turnNotSent };
  }

  private rememberDelivered(instanceId: string, prompt: string): void {
    const delivered = this.deliveredPrompts.get(instanceId) ?? [];
    delivered.push({ prompt, at: this.now() });
    this.deliveredPrompts.set(instanceId, delivered.slice(-DELIVERED_PROMPT_MEMORY));
  }

  private emitExhausted(params: AccountFailoverParams): void {
    emitProviderAccountEvent({
      event: 'account_pool_exhausted',
      provider: params.provider,
      fromProfileId: params.exhaustedProfileId,
      ...(params.resumeAt ? { resumeAt: params.resumeAt } : {}),
      instanceId: params.instanceId,
    });
  }

  private select(
    params: AccountFailoverParams,
    profiles: ProviderAccountProfile[],
    options: {
      useCachedBindings?: boolean;
      bindingStates?: Map<string, AccountBindingState>;
      /** Evidence to fall back on for a profile whose stored snapshot no longer yields any (a failed re-check). */
      cachedQuota?: ReadonlyMap<string, AccountQuotaEvidence>;
    },
  ): ReturnType<typeof selectAccount> {
    const bindingStates = options.bindingStates ?? new Map<string, AccountBindingState>();
    const remote = this.isRemoteExecution(params.instanceId);
    if (options.useCachedBindings && !remote) {
      for (const profile of profiles) {
        // Unknown (not yet checked, or a check that ran out of time) counts as signed in here; perform() verifies.
        const cached = this.deps.bindings().getCached(params.provider, profile.id);
        bindingStates.set(profile.id, !cached || cached.errorCode === BINDING_CHECK_TIMEOUT ? 'authenticated' : cached.state);
      }
    }
    let parked: string[] = [];
    try {
      parked = this.deps.getParkedProfileIds(params.provider, params.model);
    } catch {
      parked = [];
    }
    let parkedSince: ReadonlyMap<string, number> | undefined;
    try {
      parkedSince = this.deps.getParkedSince?.(params.provider, params.model);
    } catch {
      parkedSince = undefined;
    }
    const quotaByProfile = this.readQuota(params.provider, profiles);
    for (const [profileId, evidence] of options.cachedQuota ?? []) {
      if (!quotaByProfile.has(profileId)) quotaByProfile.set(profileId, evidence);
    }
    const lastUsedAt = new Map<string, number>();
    for (const [key, at] of this.lastUsedAt) {
      if (key.startsWith(`${params.provider}:`)) lastUsedAt.set(key.slice(params.provider.length + 1), at);
    }
    const origin: AccountInvocationOrigin = 'failover';
    let thresholdPct: number | null = null;
    if (params.handoffKind === 'preemptive') {
      try {
        thresholdPct = preemptiveThreshold(this.deps.store().getPoolPolicy(params.provider));
      } catch {
        thresholdPct = null;
      }
    }
    // A session fenced to certain accounts (Plan Queue) never moves outside them,
    // and never onto an account on its never-use list. Read live, so a rule
    // added mid-run applies to the next switch.
    const instance = this.deps.getInstance(params.instanceId);
    const fence = instance?.allowedAccountProfileIds;
    const outsideFence = fence?.length ? profiles.filter((profile) => !fence.includes(profile.id)).map((profile) => profile.id) : [];
    const avoided = instance?.accountPreferences?.avoid ?? [];
    const lastIds = new Set(instance?.accountPreferences?.last ?? []);
    const input = {
      origin,
      exclude: [params.exhaustedProfileId, ...outsideFence, ...avoided],
      parkedProfileIds: parked,
      parkedSince,
      allowCredits: params.allowCredits ?? true,
      bindings: bindingStates,
      ignoreBindings: remote,
      quotaByProfile,
      lastUsedAt,
      // A pre-emptive move only makes sense onto an account that is itself under the threshold.
      thresholdPct,
    };
    const preferred = profiles.filter((profile) => !lastIds.has(profile.id));
    const selection = selectAccount({ ...input, profiles: preferred });
    if (selection.profileId !== null || params.handoffKind === 'preemptive') return selection;
    // Use-last accounts only when nothing else can take the turn; a pre-emptive
    // move never lands on one (it is a move away from a limit, not a last resort).
    const lastTier = profiles.filter((profile) => lastIds.has(profile.id));
    if (lastTier.length === 0) return selection;
    const last = selectAccount({ ...input, profiles: lastTier, thresholdPct: null });
    return { ...last, considered: [...selection.considered, ...last.considered] };
  }

  private async waitForSwitchableInstance(instanceId: string, signal: AbortSignal, waitMs: number): Promise<boolean> {
    const deadline = this.now() + waitMs;
    for (;;) {
      if (signal.aborted) return false;
      const instance = this.deps.getInstance(instanceId);
      if (!instance || instance.status === 'terminated' || instance.status === 'failed') return false;
      if (isModelSwitchAllowedStatus(instance.status)) return true;
      if (this.now() >= deadline) return false;
      await this.sleep(IDLE_POLL_MS);
    }
  }

  private async stormRamp(provider: PooledProvider, profileId: string): Promise<void> {
    const key = `${provider}:${profileId}`;
    const now = this.now();
    const recent = (this.recentTargets.get(key) ?? []).filter((at) => now - at < STORM_WINDOW_MS);
    const delay = Math.min(STORM_MAX_DELAY_MS, recent.length * STORM_STEP_MS);
    recent.push(now);
    this.recentTargets.set(key, recent);
    if (delay > 0) await this.sleep(delay);
  }

  private async withProviderLock<T>(provider: PooledProvider, run: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(provider) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => current);
    this.locks.set(provider, chained);
    await previous;
    try {
      return await run();
    } finally {
      release();
      if (this.locks.get(provider) === chained) this.locks.delete(provider);
    }
  }

  private reportResendFailure(instanceId: string): void {
    try { this.deps.reportResendFailure?.(instanceId); } catch { /* Notice is best-effort. */ }
    this.safeNotify({
      kind: 'account-resend-failed', instanceId, title: 'Account switched; continuation failed',
      body: 'The interrupted message could not be confirmed. Check the conversation before sending it again.',
    });
  }

  private safeNotify(input: Parameters<AccountFailoverDeps['notify']>[0]): void {
    try {
      this.deps.notify(input);
    } catch {
      // Notifications are best-effort.
    }
  }

  /** Drop per-instance switch bookkeeping (instance teardown). */
  release(instanceId: string): void {
    for (const operation of this.activeOperations.get(instanceId) ?? []) operation.abort();
    this.activeOperations.delete(instanceId);
    this.turnState.delete(instanceId);
    this.deliveredPrompts.delete(instanceId);
  }
}

/** The profile an instance currently runs on, for a pooled provider. */
export function currentAccountProfileId(instance: Pick<Instance, 'provider' | 'accountProfileId'> & Partial<Pick<Instance, 'currentModel'>>): string | null {
  if (!isPooledProvider(instance.provider) || (instance.provider === 'opencode' && !isLogicalMiMoModel(instance.currentModel))) return null;
  return instance.accountProfileId ?? LEGACY_ACCOUNT_PROFILE_ID;
}

let instance: AccountFailoverCoordinator | null = null;

export function configureAccountFailoverCoordinator(deps: AccountFailoverDeps): AccountFailoverCoordinator {
  instance = new AccountFailoverCoordinator(deps);
  return instance;
}

export function getAccountFailoverCoordinator(): AccountFailoverCoordinator | null {
  return instance;
}

export function _resetAccountFailoverCoordinatorForTesting(): void {
  instance = null;
}
