import type { InstanceProvider, InstanceWaitReason } from '../../shared/types/instance.types';
import type { ProviderId, ProviderQuotaSnapshot } from '../../shared/types/provider-quota.types';
import { isAssumedProviderLimit, isUsageOverageLimit, type ProviderLimitLedger } from '../core/system/provider-limit-ledger';
import { getLogger } from '../logging/logger';
import { getWorkAdmission } from '../work-admission/work-admission';
import { globalPauseHoldsAutomaticInput } from '../global-pause/global-pause-service';
import { COPILOT_RATE_LIMIT_SOURCE } from '../cli/copilot-limit-messages';
import { textDiagnostic } from '../logging/source-diagnostics';
import type {
  AccountFailoverCoordinator,
  AccountFailoverParams,
  AccountFailoverPlan,
} from '../providers/account-pool/account-failover-coordinator';
import { accountFailoverNote, type AccountFailoverNote } from './account-failover-notes';
import { isPooledProvider } from '../../shared/types/provider-account.types';
import { clearLimitLiftedSinceRecorded, snapshotShowsLimitLifted } from './provider-limit-lift';
import { instanceProviderLimitScope } from './instance-provider-limit-scope';
import { announceUsageLimit } from './instance-usage-limit-announcement';
import { explainNoAccountSwitch, type NoSwitchDecision } from './instance-provider-limit-no-switch';
import { deriveProviderLimitResumeFromSnapshot, resolveUsageLimitStop, type UsageLimitStopParams } from './instance-usage-limit-stop';
import {
  buildProviderLimitContinuationTurn,
  scheduleInstanceProviderLimitResume,
  type InstanceProviderLimitResumeRequest,
} from './instance-provider-limit-resume-scheduler';

const logger = getLogger('InstanceProviderLimitHandler');
/**
 * Suppress a duplicate resume of the same instance within this window. The
 * durable automation and the in-process timer both fire ~5s after the reset;
 * `cancel()` normally disarms the sibling, but a fire that races the cancel is
 * caught here so we never re-send the same turn twice.
 */
const RESUME_DEDUPE_MS = 60_000;

/**
 * How often a parked session re-probes the provider's live quota for an early
 * lift. The recorded resumeAt is only what the provider said at failure time;
 * the limit can clear sooner (a reset credit applied, extra quota purchased),
 * and without a re-probe the park silently overstays. Exported for tests.
 */
export const EARLY_RESUME_PROBE_MS = 3 * 60_000;

/**
 * Account pools: a limit with no reset time from any source still benches the
 * exhausted profile so failover skips it, clamped to an hour (research §3.2).
 */
export const ASSUMED_ACCOUNT_LIMIT_MS = 60 * 60_000;

export type ProviderLimitTurnOutcome = 'parked' | 'already-parked' | 'skipped' | 'switching-account';

/** One provider-limit park, re-emitted as `instance:provider-limit-parked`. `assumedReset`: `resumeAt` is a guessed hold, not a reset. */
export interface ProviderLimitParkedEvent { instanceId: string; provider: ProviderId; resumeAt: number; autoResume: boolean; assumedReset: boolean }

export interface InstanceProviderLimitHandlerDeps {
  /** Feature gate — regular-session auto-resume is opt-in (default OFF). */
  isEnabled: () => boolean;
  /** Set/clear the quota-park waitReason so the renderer shows the countdown. */
  setWaitReason: (instanceId: string, waitReason: InstanceWaitReason | null) => void;
  /** Re-send the throttled user turn to the instance. */
  resendInput: (instanceId: string, prompt: string) => void;
  /** Live provider quota snapshot, used to derive the reset time. */
  getQuotaSnapshot: (provider: ProviderId, accountProfileId?: string | null) => ProviderQuotaSnapshot | null;
  /**
   * Fire-and-forget quota snapshot refresh, invoked when a park attempt finds
   * no reset hint from ANY source (structured error, text parse, telemetry,
   * or the cached snapshot). Never awaited from the park path — it only primes
   * the snapshot so the *next* limit error on this provider has a fresh window
   * to derive a reset time from.
   */
  refreshQuotaSnapshot?: (provider: ProviderId) => void;
  /**
   * On-demand live quota probe used by the parked early-resume checker.
   * Resolves the fresh snapshot, or null on failure. Wired to
   * ProviderQuotaService.refresh().
   */
  probeQuotaSnapshot?: (provider: ProviderId, accountProfileId?: string | null) => Promise<ProviderQuotaSnapshot | null>;
  /**
   * Durable cross-instance provider-limit cache. Injectable for focused tests.
   * With `getParkedSince`, a recorded limit that newer usage evidence
   * contradicts (credits bought, reset credit applied) stops holding sends.
   */
  providerLimitLedger?: Pick<ProviderLimitLedger, 'record' | 'getActive' | 'clearActive'>
    & Partial<Pick<ProviderLimitLedger, 'getParkedSince'>>;
  /**
   * Account-pool failover (spec §8.2). Consulted after the ledger row is recorded for
   * the exhausted profile and before `park()`: a switch leaves no park state.
   */
  accountFailover?: Pick<AccountFailoverCoordinator, 'plan' | 'perform' | 'offer' | 'shouldSwitchPreemptively' | 'release'>
    & Partial<Pick<AccountFailoverCoordinator, 'observeInput' | 'explainNoCandidate'>>;
  /** Transcript note when an attempted account switch could not happen. */
  emitSystemMessage?: (instanceId: string, content: string, metadata: Record<string, unknown>) => void;
  /** Working directory for the instance (needed by the durable automation). */
  getWorkspaceCwd: (instanceId: string) => string | undefined;
  /**
   * Provider + resolved model for the instance, used to scope the ledger
   * user-override clear on resume/cancel. Null when the instance is gone.
   */
  getProviderModel?: (instanceId: string) => {
    provider: InstanceProvider;
    model: string | null;
    /** Account-pool profile (legacy included) for Claude/Codex; null otherwise. */
    accountProfileId?: string | null;
  } | null;
  /**
   * Whether the instance is currently live and can accept a re-sent turn. Used
   * post-restart: when false, the durable automation falls through to its own
   * thread-revive + prompt dispatch instead of a direct (doomed) re-send.
   */
  isResumable?: (instanceId: string) => boolean;
  /**
   * Stable app-level thread/session identity for the instance being parked,
   * captured before any restart/termination can drop it. Threaded into the
   * durable resume automation's destination so a fire that finds the original
   * instance gone (restart, or the user manually resumed the same thread as a
   * *different* instance id in the meantime) can still recognize an
   * already-live sibling by historyThreadId/sessionId instead of blindly
   * reviving a second, duplicate process for the same underlying session.
   */
  getThreadIdentifiers?: (instanceId: string) => { historyThreadId?: string; sessionId?: string } | null;
  /**
   * WS7 Phase B (offered switch): invoked once per successful park with the
   * park facts. The wiring decides whether to offer a provider switch
   * (fallback list configured + resume far enough away) and notifies.
   * Best-effort; never blocks the park.
   */
  onParked?: (params: ProviderLimitParkedEvent) => void;
  /**
   * Schedule the durable + in-process resume. Injectable for tests; defaults to
   * {@link scheduleInstanceProviderLimitResume} in production.
   */
  scheduleResume?: (params: {
    request: InstanceProviderLimitResumeRequest;
    resumeInstance: (instanceId: string, opts?: { resumePromptFallback?: string }) => void;
  }) => () => void;
  /** Delete this session's durable resumes, including any left by a park from before a restart. */
  cancelDurableResumes?: (instanceId: string) => void;
}

export interface MaybeParkParams {
  instanceId: string;
  provider: InstanceProvider;
  /** The resolved provider model when known; null/undefined means account scope. */
  model?: string | null;
  /** Reset time parsed from the provider error/notice, if any (epoch ms). */
  resetAtHint: number | null;
  /** The monthly quota snapshot cannot observe this Copilot rate limit. */
  quotaBlind?: boolean;
  reason: string;
  /** Provider text to re-send on resume (Harness turns keep their LT-657 envelope); null when unknown. */
  resumePrompt: string | null;
  /**
   * Account-pool profile the turn ran on (`legacy` for an unstamped
   * Claude/Codex session); null/undefined for providers without pools.
   */
  accountProfileId?: string | null;
  /** Safety stops forbid continuing on purchased credits, including after a park. */
  allowCredits?: boolean;
}

export type MaybeParkKnownParams = Omit<MaybeParkParams, 'resetAtHint'>;

interface ParkEntry {
  cancel: () => void;
  resumePrompt: string | null;
  /** Stops the periodic early-resume quota probe for this park. */
  stopEarlyResumeProbe: () => void;
  /**
   * A park that only holds (no scheduled resume, no durable automation) — its
   * cancel is pure timer cleanup and must run even when teardown preserves
   * durable resumes.
   */
  holdOnly?: boolean;
}

/**
 * Auto-resume for *regular* (non-loop) interactive instances after a provider
 * rate/session-limit — the plain-chat analogue of {@link
 * ../orchestration/loop-provider-limit-handler.LoopProviderLimitHandler}.
 *
 * On a throttled turn the instance is parked with a `quota-park` waitReason and
 * a durable one-time resume is scheduled (mirrors the loop path); when the
 * window resets the throttled turn is re-sent. Automatic reset resends require
 * `instanceProviderLimitResumeEnabled`. Account switching follows the pool
 * policy; safety holds stop paid overage even when automatic reset resends are off.
 */
export class InstanceProviderLimitHandler {
  private deps: InstanceProviderLimitHandlerDeps | null = null;
  private readonly parked = new Map<string, ParkEntry>();
  private readonly lastResumeAt = new Map<string, number>();
  private readonly switching = new Map<string, { token: symbol; exhaustedProfileId: string; resumePrompt: string | null; settled: Promise<boolean> }>();
  /** Instances whose next send must not attempt another pre-emptive switch. */
  private readonly skipPreemptiveOnce = new Set<string>();

  configure(deps: InstanceProviderLimitHandlerDeps): void {
    this.deps = deps;
  }

  /**
   * Park + schedule a resume when a regular-session turn stops on a provider
   * limit. Returns `'skipped'` (a no-op that leaves normal error handling
   * intact) when the feature is off, the provider is unresolved, or no reset
   * time can be derived. Returns `'already-parked'` — instead of re-parking —
   * when the instance is already parked, so a caller receiving a second
   * throttled turn (e.g. from a send path that bypasses the renderer's
   * quota-park gate) can acknowledge it without duplicating the park message
   * or touching status.
   */
  maybePark(params: MaybeParkParams): ProviderLimitTurnOutcome {
    const deps = this.deps;
    if (!deps) return 'skipped';
    if (this.isSwitchingAccount(params.instanceId, params.accountProfileId)) return 'switching-account';
    if (this.parked.has(params.instanceId)) return 'already-parked';

    const providerId = toProviderId(params.provider);
    if (!providerId) return 'skipped';

    const now = Date.now();
    const scope = instanceProviderLimitScope(providerId, params.model, params.accountProfileId);
    const accountProfileId = scope.accountProfileId;
    const resetAtHint = typeof params.resetAtHint === 'number' && params.resetAtHint > now
      ? params.resetAtHint
      : null;
    const knownLimit = deps.providerLimitLedger?.getActive({
      provider: providerId,
      model: scope.model,
      accountProfileId,
      ...scope.ledgerOptions,
      now,
    }) ?? null;
    const effectiveParams = knownLimit && isUsageOverageLimit(knownLimit.source) ? { ...params, allowCredits: false } : params;
    const snapshotResumeAt = deriveProviderLimitResumeFromSnapshot(
      scope.quotaApplies && !params.quotaBlind ? deps.getQuotaSnapshot(providerId, accountProfileId) : null,
    );
    const detectedResumeAt = resetAtHint ?? snapshotResumeAt;
    const resumeAt = detectedResumeAt ?? knownLimit?.resumeAt ?? null;

    const failoverParams = this.failoverParams(effectiveParams, accountProfileId, resumeAt);
    const failoverPlan = failoverParams ? deps.accountFailover?.plan(failoverParams) : undefined;
    const pooled = failoverPlan !== undefined && !(failoverPlan.kind === 'none' && failoverPlan.reason === 'no-pool');

    let assumedResumeAt: number | null = null;
    if (scope.recordable && detectedResumeAt !== null) {
      deps.providerLimitLedger?.record({
        provider: providerId,
        model: scope.recordModel,
        accountProfileId,
        detectedAt: now,
        resumeAt: detectedResumeAt,
        source: effectiveParams.allowCredits === false ? 'usage-overage'
          : params.quotaBlind ? COPILOT_RATE_LIMIT_SOURCE : resetAtHint !== null ? 'provider-limit-signal' : 'quota-snapshot',
        instanceId: params.instanceId,
      });
    } else if (scope.recordable && pooled && knownLimit === null) {
      assumedResumeAt = now + ASSUMED_ACCOUNT_LIMIT_MS;
      deps.providerLimitLedger?.record({
        provider: providerId,
        model: scope.recordModel,
        accountProfileId,
        detectedAt: now,
        resumeAt: assumedResumeAt,
        source: 'provider-limit-assumed',
        instanceId: params.instanceId,
      });
    }

    // With no reset time from any source, a pooled limit still parks until the
    // hour the ledger benches the account for (re-probed meanwhile), so a turn
    // that could not switch always has something to resume it.
    const parkAt = resumeAt ?? assumedResumeAt;
    // An hour guessed for an unknown reset is a holding time, never a reset the user may be told about.
    const holdOptions = { forceHold: effectiveParams.allowCredits === false, assumedReset: detectedResumeAt === null && (knownLimit === null || isAssumedProviderLimit(knownLimit.source)) };
    if (failoverParams && failoverPlan?.kind === 'switch') {
      this.startAccountFailover(failoverParams, effectiveParams, providerId, parkAt, holdOptions);
      return 'switching-account';
    }
    if (failoverParams && failoverPlan?.kind === 'offer') {
      const parked = parkAt === null ? 'skipped' : this.park(effectiveParams, providerId, parkAt, holdOptions);
      deps.accountFailover?.offer(failoverParams, failoverPlan.toProfileId);
      return parked;
    }

    if (parkAt === null) {
      // Every hint source came up empty — prime the snapshot for next time
      // instead of leaving this provider's quota view stale until the next
      // scheduled poll.
      if (scope.quotaApplies) deps.refreshQuotaSnapshot?.(providerId);
      return 'skipped';
    }

    return this.park(effectiveParams, providerId, parkAt, { ...holdOptions, noSwitch: { failoverParams, plan: failoverPlan } });
  }

  /** Stop paid overage first, then honour the pool policy using included usage only. */
  maybeParkOnUsageLimit(params: UsageLimitStopParams): ProviderLimitTurnOutcome {
    const deps = this.deps;
    if (!deps) return 'skipped';
    if (this.isSwitchingAccount(params.instanceId)) return 'switching-account';
    if (this.parked.has(params.instanceId)) return 'already-parked';
    const stop = resolveUsageLimitStop(deps, params, ASSUMED_ACCOUNT_LIMIT_MS);
    if (!stop) return 'skipped';
    // resolveUsageLimitStop guesses an hour when no source knows the reset; that guess is not a time to tell the user.
    const holdOptions = { forceHold: true, assumedReset: stop.assumedReset };
    const failoverParams = this.failoverParams(stop.params, stop.params.accountProfileId ?? null, stop.resumeAt);
    const continuation = failoverParams ? {
      ...failoverParams,
      resumePrompt: params.resumePrompt || buildProviderLimitContinuationTurn('account-switch'),
    } : null;
    let plan: AccountFailoverPlan | undefined;
    try {
      plan = continuation ? deps.accountFailover?.plan(continuation) : undefined;
    } catch (error) {
      logger.warn('Could not plan usage-limit account switch; holding the session', {
        instanceId: params.instanceId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (continuation && plan?.kind === 'switch') {
      this.startAccountFailover(continuation, stop.params, stop.providerId, stop.resumeAt, holdOptions);
      announceUsageLimit(deps.emitSystemMessage, { instanceId: params.instanceId, provider: stop.providerId, accountProfileId: stop.params.accountProfileId, reason: params.reason,
        ...(holdOptions.assumedReset ? {} : { resetAt: stop.resumeAt }), handling: { kind: 'switching', metadata: { accountFailover: true } } });
      return 'switching-account';
    }
    const parked = this.park(stop.params, stop.providerId, stop.resumeAt, { ...holdOptions, noSwitch: { failoverParams: continuation, plan } });
    if (continuation && plan?.kind === 'offer') deps.accountFailover?.offer(continuation, plan.toProfileId);
    return parked;
  }

  /**
   * Consult the durable ledger before dispatching a new regular-session turn.
   * Unlike {@link maybePark}, a miss is intentionally silent: preflight runs
   * for every send, so it must not start a quota probe or write another row.
   */
  maybeParkKnown(params: MaybeParkKnownParams, opts?: { preemptive?: boolean; email?: 'look' | 'send' }): ProviderLimitTurnOutcome | 'held' {
    const deps = this.deps;
    if (!deps) return 'skipped';
    if (this.isSwitchingAccount(params.instanceId, params.accountProfileId)) {
      if (this.switching.get(params.instanceId)?.resumePrompt !== params.resumePrompt) {
        this.emitFailoverNote(params.instanceId, {
          content: 'This message was not sent because the session is moving to another account. Send it again after the switch.',
          metadata: { accountFailover: true, accountFailoverOutcome: 'turn-not-sent' },
        });
      }
      return 'switching-account';
    }
    if (this.parked.has(params.instanceId)) return 'already-parked';
    // An automated turn is not a new user turn: it must not reset the per-turn switch cap.
    if (opts?.preemptive !== false) deps.accountFailover?.observeInput?.(params.instanceId, params.resumePrompt);

    const providerId = toProviderId(params.provider);
    if (!providerId) return 'skipped';
    const scope = instanceProviderLimitScope(providerId, params.model, params.accountProfileId);
    const accountProfileId = scope.accountProfileId;
    const knownLimit = deps.providerLimitLedger?.getActive({
      provider: providerId,
      model: scope.model,
      accountProfileId,
      ...scope.ledgerOptions,
      now: Date.now(),
    }) ?? null;
    // A pre-emptive switch is a user-turn-boundary decision, never an automated turn's.
    const noLimit = (next: MaybeParkKnownParams): ProviderLimitTurnOutcome => opts?.preemptive === false
      ? 'skipped' : this.maybeSwitchPreemptively(next, providerId, accountProfileId);
    if (!knownLimit) return noLimit(params);
    const effectiveParams = isUsageOverageLimit(knownLimit.source) ? { ...params, allowCredits: false } : params;
    const quotaBlind = params.quotaBlind || (providerId === 'copilot' && knownLimit.source === COPILOT_RATE_LIMIT_SOURCE);
    if (scope.quotaApplies && !quotaBlind && this.clearLimitLiftedSinceRecorded(effectiveParams, providerId, accountProfileId)) {
      return noLimit(effectiveParams);
    }

    // This session's account is known-limited but another account of the pool
    // may not be: switch before sending instead of holding the turn.
    const failoverParams = this.failoverParams(effectiveParams, accountProfileId, knownLimit.resumeAt);
    const plan = failoverParams ? deps.accountFailover?.plan(failoverParams) : undefined;
    // An email waits for the limit without a park: the session had finished, so a resume would have nothing to continue.
    if (opts?.email && (plan?.kind !== 'switch' || opts.email === 'look')) return plan?.kind === 'switch' ? 'skipped' : 'held';
    const holdOptions = { forceHold: true, assumedReset: isAssumedProviderLimit(knownLimit.source) };
    if (failoverParams && plan?.kind === 'switch') {
      this.startAccountFailover(failoverParams, effectiveParams, providerId, knownLimit.resumeAt, holdOptions);
      return 'switching-account';
    }
    // forceHold: this is the pre-send gate — a known active limit must hold the
    // turn even when the auto-resume feature is off (the hold is not the spend;
    // the unattended re-send is). Without it a restart mid-window dropped the
    // in-memory park and dispatched straight through a still-refused window.
    const parked = this.park({ ...effectiveParams, quotaBlind }, providerId, knownLimit.resumeAt, { ...holdOptions, noSwitch: { failoverParams, plan } });
    if (failoverParams && plan?.kind === 'offer') deps.accountFailover?.offer(failoverParams, plan.toProfileId);
    return parked;
  }

  /**
   * Whether an automated turn that skips the send preflight (orchestration
   * responses) must wait: the session is moving account or parked, or its
   * account has a known limit. A known limit starts the preflight's own
   * switch-or-hold with nothing to re-send, so the switch's respawn or the
   * park's resume releases what was held. `email`: it hands over an arrived email, which never parks; `look` changes nothing.
   */
  holdAutomatedTurn(instanceId: string, email?: 'look' | 'send'): boolean {
    if (!this.deps) return false;
    if (this.parked.has(instanceId) || this.isSwitchingAccount(instanceId)) return true;
    const info = this.deps.getProviderModel?.(instanceId);
    if (!info) return false;
    return this.maybeParkKnown({
      instanceId,
      provider: info.provider,
      model: info.model,
      reason: 'Known active provider limit; holding automated turns until the session can continue',
      resumePrompt: null,
      accountProfileId: info.accountProfileId ?? null,
    }, { preemptive: false, email }) !== 'skipped';
  }

  /** A recorded limit newer quota evidence contradicts stops holding the send (see provider-limit-lift.ts). */
  private clearLimitLiftedSinceRecorded(params: MaybeParkKnownParams, provider: ProviderId, accountProfileId: string | null): boolean {
    const deps = this.deps;
    if (!deps?.providerLimitLedger) return false;
    try {
      const lifted = clearLimitLiftedSinceRecorded({
        ledger: deps.providerLimitLedger,
        snapshot: deps.getQuotaSnapshot(provider, accountProfileId),
        provider,
        model: params.model ?? null,
        accountProfileId,
        allowCredits: params.allowCredits,
      });
      if (!lifted) return false;
      logger.info('Provider reports usage available since the recorded limit; cleared the stale gate and sending', {
        instanceId: params.instanceId, provider, accountProfileId, ...lifted,
      });
      return true;
    } catch (error) {
      logger.debug('Could not check a recorded limit against usage evidence', {
        instanceId: params.instanceId,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /** Spec §8.4: move a live session at a turn boundary before its account runs out. */
  private maybeSwitchPreemptively(
    params: MaybeParkKnownParams,
    providerId: ProviderId,
    accountProfileId: string | null,
  ): ProviderLimitTurnOutcome {
    if (this.skipPreemptiveOnce.delete(params.instanceId)) return 'skipped';
    const failoverParams = this.failoverParams(params, accountProfileId, null);
    const coordinator = this.deps?.accountFailover;
    if (!failoverParams || !coordinator) return 'skipped';
    const preemptive = { ...failoverParams, handoffKind: 'preemptive' as const, reason: 'approaching usage limit' };
    if (!coordinator.shouldSwitchPreemptively(preemptive)) return 'skipped';
    // Unlike a rejection there is nothing to park on if the switch cannot run:
    // the turn is simply sent on the current account afterwards.
    const sendOnCurrentAccount = (): void => {
      if (!params.resumePrompt) return;
      this.skipPreemptiveOnce.add(params.instanceId);
      this.deps?.resendInput(params.instanceId, params.resumePrompt);
    };
    void coordinator.perform(preemptive).then((outcome) => {
      if ((outcome.outcome === 'not-switched' && outcome.reason !== 'cancelled') || outcome.outcome === 'offered') sendOnCurrentAccount();
      if (outcome.outcome === 'already-moved') this.emitFailoverNote(params.instanceId, accountFailoverNote(outcome, false));
    }).catch(sendOnCurrentAccount);
    logger.info('Switching a live session to another account before it reaches its limit', {
      instanceId: params.instanceId,
      provider: providerId,
      fromAccountProfileId: accountProfileId,
    });
    return 'switching-account';
  }

  private failoverParams(
    params: MaybeParkKnownParams,
    accountProfileId: string | null,
    resumeAt: number | null,
  ): AccountFailoverParams | null {
    if (!accountProfileId || !isPooledProvider(params.provider)) return null;
    return {
      instanceId: params.instanceId,
      provider: params.provider,
      model: params.model ?? null,
      exhaustedProfileId: accountProfileId,
      resumeAt,
      resumePrompt: params.resumePrompt,
      reason: params.reason,
      ...(params.allowCredits === false ? { allowCredits: false } : {}),
    };
  }

  /**
   * Run the async switch. When it cannot happen, fall back to exactly what the
   * funnel would have done without pools: park until the reset when possible,
   * and otherwise tell the user in the transcript.
   */
  private startAccountFailover(
    failoverParams: AccountFailoverParams,
    params: MaybeParkKnownParams,
    providerId: ProviderId,
    resumeAt: number | null,
    opts?: { forceHold?: boolean; assumedReset?: boolean },
  ): void {
    const coordinator = this.deps?.accountFailover;
    if (!coordinator || this.isSwitchingAccount(params.instanceId, failoverParams.exhaustedProfileId)) return;
    const token = Symbol();
    // The failover note that follows explains this hold, so the park itself stays quiet.
    const parkAfterFailure = (): boolean => resumeAt !== null && !this.parked.has(params.instanceId)
      && this.park(params, providerId, resumeAt, { ...opts, quiet: true }) === 'parked';
    const noteAfterFailure = (outcome: Parameters<typeof accountFailoverNote>[0], parked: boolean): void => {
      const autoResuming = parked && this.deps?.isEnabled() === true
        && Boolean(this.deps?.getWorkspaceCwd(params.instanceId));
      this.emitFailoverNote(params.instanceId, accountFailoverNote(outcome, autoResuming));
    };
    // Recorded below, before the first step reads it in a later microtask. Resolves true only when a turn is running on
    // the new account: this one re-sent there, or (already moved) one the earlier move sent.
    const settled = Promise.resolve().then(() => this.switching.get(params.instanceId)?.token === token
      ? coordinator.perform(failoverParams) : null)
      .then((outcome) => {
        if (!outcome || this.switching.get(params.instanceId)?.token !== token) return false;
        logger.info('Account failover finished', {
          instanceId: params.instanceId,
          provider: providerId,
          fromProfileId: failoverParams.exhaustedProfileId,
          outcome: outcome.outcome,
          ...(outcome.outcome === 'not-switched'
            ? { reason: outcome.reason, considered: outcome.considered.map((entry) => `${entry.profileId}:${entry.vetoReason}`) }
            : { toProfileId: outcome.toProfileId }),
        });
        const waits = outcome.outcome === 'not-switched' || outcome.outcome === 'offered';
        noteAfterFailure(outcome, waits && parkAfterFailure());
        return failoverParams.resumePrompt !== null
          && (outcome.outcome === 'switched' || (outcome.outcome === 'already-moved' && !outcome.turnNotSent));
      })
      .catch((error: unknown) => {
        if (this.switching.get(params.instanceId)?.token !== token) return false;
        logger.warn('Account failover failed unexpectedly', {
          instanceId: params.instanceId,
          error: error instanceof Error ? error.message : String(error),
        });
        noteAfterFailure({
          outcome: 'not-switched', reason: 'apply-failed', considered: [],
        }, parkAfterFailure());
        return false;
      })
      .finally(() => {
        if (this.switching.get(params.instanceId)?.token === token) this.switching.delete(params.instanceId);
      });
    this.switching.set(params.instanceId, { token, exhaustedProfileId: failoverParams.exhaustedProfileId, resumePrompt: failoverParams.resumePrompt, settled });
  }

  /** The coordinator re-sends on the new account before perform() resolves. */
  private isSwitchingAccount(instanceId: string, accountProfileId?: string | null): boolean {
    const pending = this.switching.get(instanceId);
    if (!pending) return false;
    const current = accountProfileId ?? this.deps?.getProviderModel?.(instanceId)?.accountProfileId;
    return current == null || current === pending.exhaustedProfileId;
  }

  private emitFailoverNote(instanceId: string, note: AccountFailoverNote | null): void {
    if (note) this.deps?.emitSystemMessage?.(instanceId, note.content, note.metadata);
  }

  private park(
    params: MaybeParkKnownParams,
    providerId: ProviderId,
    resumeAt: number,
    opts?: { forceHold?: boolean; assumedReset?: boolean; quiet?: boolean; noSwitch?: NoSwitchDecision },
  ): ProviderLimitTurnOutcome {
    const deps = this.deps;
    if (!deps) return 'skipped';
    // `isEnabled()` gates the *spend* half of the feature (unattended
    // auto-resume re-sends a turn). The hold itself is additionally allowed
    // unconditionally via `forceHold` (the usage-overage stop): stopping a
    // silent money burn must not depend on an opt-in whose documented risk is
    // unattended re-sending, never the holding.
    const autoResume = deps.isEnabled();
    if (!autoResume && !opts?.forceHold) return 'skipped';

    // The working directory only feeds the durable resume automation, so a
    // hold-only park works without one. Skipping entirely here would let a
    // forceHold stop (the usage-overage stop, the pre-send gate) fall through
    // and dispatch into a refused window — so a missing workspace degrades a
    // forceHold park to hold-only instead of skipping it.
    const workspaceCwd = deps.getWorkspaceCwd(params.instanceId);
    const autoResuming = autoResume && Boolean(workspaceCwd);
    if (autoResume && !workspaceCwd && !opts?.forceHold) {
      logger.debug('Cannot park instance on provider limit: no working directory', {
        instanceId: params.instanceId,
      });
      return 'skipped';
    }

    // A fresh park re-opens the instance to a later resume.
    this.lastResumeAt.delete(params.instanceId);

    deps.setWaitReason(params.instanceId, { kind: 'quota-park', provider: providerId, resumeAt, ...(opts?.assumedReset ? { assumedReset: true as const } : {}) });

    const identifiers = deps.getThreadIdentifiers?.(params.instanceId) ?? null;

    if (autoResuming && workspaceCwd) {
      const schedule = deps.scheduleResume ?? scheduleInstanceProviderLimitResume;
      const cancel = schedule({
        request: {
          instanceId: params.instanceId,
          workspaceCwd,
          provider: params.provider,
          resumeAt,
          reason: params.reason,
          ...(params.quotaBlind ? { quotaBlind: true } : {}),
          resumePrompt: params.resumePrompt,
          historyThreadId: identifiers?.historyThreadId,
          sessionId: identifiers?.sessionId,
        },
        resumeInstance: (id, resumeOpts) => this.resumeNow(id, resumeOpts),
      });

      this.parked.set(params.instanceId, {
        cancel,
        resumePrompt: params.resumePrompt,
        stopEarlyResumeProbe: params.quotaBlind ? () => undefined : this.startEarlyResumeProbe(params, providerId, resumeAt, params.accountProfileId ?? null, opts?.assumedReset === true),
      });
    } else {
      // Hold-only park (auto-resume off): no unattended re-send and no
      // early-lift resume probe — both would spend while the user is away.
      // Release at the window reset so the session cannot stay wedged behind
      // the renderer's quota-park gate after the limit actually lifted; until
      // then sends are held and the user's Resume click still works.
      const heldPrompt = params.resumePrompt;
      const timer = setTimeout(() => {
        logger.info('Releasing hold-only provider-limit park at window reset', {
          instanceId: params.instanceId,
          provider: providerId,
          resumeAt,
        });
        // A held turn is deliberately NOT re-sent here (that would be the
        // unattended spend this mode exists to prevent) — say so, instead of
        // letting the message vanish silently when the banner clears. The
        // Resume affordance goes away with the banner at this exact moment, so
        // the notice must only offer re-sending.
        try {
          deps.emitSystemMessage?.(
            params.instanceId,
            heldPrompt
              ? 'The provider limit has lifted — this session is no longer held. Your earlier message was not sent; re-send it to continue.'
              : 'The provider limit has lifted — this session is no longer held.',
            { providerLimitParked: true, holdReleased: true },
          );
        } catch {
          // best-effort — the release must never depend on a transcript write
        }
        this.cancel(params.instanceId);
      }, Math.max(0, resumeAt - Date.now()) + 5_000);
      if (typeof timer.unref === 'function') timer.unref();
      this.parked.set(params.instanceId, {
        cancel: () => clearTimeout(timer),
        resumePrompt: params.resumePrompt,
        stopEarlyResumeProbe: () => undefined,
        holdOnly: true,
      });
    }
    // forceHold parks swallow a turn that never ran (the pre-send gate, or the usage-overage stop), so with
    // no failure in the transcript to explain the silence they say what happened to the message. A park
    // raised by a failed turn only reports what it did, to the caller writing the one note about that turn.
    if (!opts?.quiet) {
      try {
        announceUsageLimit(opts?.forceHold ? deps.emitSystemMessage : undefined, {
          instanceId: params.instanceId, provider: providerId, accountProfileId: params.accountProfileId, reason: params.reason,
          ...(opts?.assumedReset ? {} : { resetAt: resumeAt }),
          handling: { kind: 'parked', autoResume: autoResuming, heldMessage: Boolean(params.resumePrompt), metadata: { providerLimitParked: true }, noOtherAccount: explainNoAccountSwitch(deps.accountFailover, opts?.noSwitch).noOtherAccount },
        });
      } catch {
        // best-effort — the hold must never depend on a transcript write
      }
    }
    logger.info(autoResuming
      ? 'Parked regular session on provider limit; will auto-resume at window reset'
      : 'Holding regular session on provider limit until window reset (auto-resume off)', {
      instanceId: params.instanceId,
      provider: providerId,
      resumeAt,
      reason: typeof params.reason === 'string' ? textDiagnostic(params.reason) : undefined,
    });
    // WS7 Phase B: let the wiring offer a provider switch for long parks.
    try {
      deps.onParked?.({ instanceId: params.instanceId, provider: providerId, resumeAt, autoResume: autoResuming, assumedReset: opts?.assumedReset === true });
    } catch {
      // best-effort — the offer must never affect the park itself
    }
    return 'parked';
  }

  /**
   * Resume a parked instance now: clear the park, clear the waitReason, and
   * re-send the throttled turn. Idempotent — a double-fire (timer vs.
   * automation) within {@link RESUME_DEDUPE_MS} is ignored. `resumePromptFallback`
   * covers the post-restart case where the in-memory park entry is gone but the
   * durable automation carried the prompt. A live park that captured no turn
   * gets {@link buildProviderLimitContinuationTurn}; with neither, nothing is
   * sent, so a stale Resume click stays a no-op.
   */
  resumeNow(instanceId: string, opts?: { resumePromptFallback?: string }): boolean {
    const deps = this.deps;
    if (!deps) return false;

    const now = Date.now();
    const recent = this.lastResumeAt.get(instanceId);
    if (recent !== undefined && now - recent < RESUME_DEDUPE_MS) {
      return false;
    }
    this.lastResumeAt.set(instanceId, now);

    const entry = this.parked.get(instanceId);
    this.parked.delete(instanceId);
    if (entry) {
      entry.cancel();
      entry.stopEarlyResumeProbe();
    }

    // Drop the durable known-limit gate BEFORE re-sending: the re-sent turn
    // travels the normal send path, whose preflight (maybeParkKnown) would
    // otherwise instantly re-park it off the same — possibly stale — ledger
    // row, making "Resume now" a silent no-op until the recorded reset time.
    this.clearKnownLimitGate(instanceId);

    deps.setWaitReason(instanceId, null);

    const prompt = entry?.resumePrompt ?? opts?.resumePromptFallback ?? null;
    if (prompt !== null && prompt.length > 0) {
      deps.resendInput(instanceId, prompt);
      logger.info('Resumed regular session after provider quota reset', { instanceId });
    } else if (entry) {
      // A live park that captured no turn was raised on a turn dispatched
      // outside sendInput() (the create-time initial prompt), so there is
      // nothing to replay — continue rather than resume into silence.
      deps.resendInput(instanceId, buildProviderLimitContinuationTurn());
      logger.info('Resumed regular session with a continuation turn; none captured', { instanceId });
    } else {
      // Stale action, e.g. a Resume click landing after the park cleared.
      logger.info('Cleared provider-limit park with no message to re-send', { instanceId });
    }
    return true;
  }

  /**
   * Resume path for the durable automation firing (possibly in a fresh process
   * after a restart). Returns:
   * - `'resent'` — handled here (an in-memory park existed, or the instance is
   *   live and the fallback turn was re-sent, or a recent resume already ran).
   *   The automation should terminalize as succeeded.
   * - `'fell-through'` — the instance is not live and there was no park entry,
   *   so nothing was re-sent. The automation should fall through to its normal
   *   thread-revive + prompt dispatch to continue the work.
   */
  resumeFromAutomation(instanceId: string, fallbackPrompt?: string): 'resent' | 'fell-through' {
    const deps = this.deps;
    if (!deps) return 'fell-through';

    const now = Date.now();
    const recent = this.lastResumeAt.get(instanceId);
    if (recent !== undefined && now - recent < RESUME_DEDUPE_MS) {
      return 'resent'; // already resumed this window (e.g. the in-process timer beat us)
    }

    const entry = this.parked.get(instanceId);
    if (entry) {
      // Live, in-session park — re-send directly.
      this.resumeNow(instanceId, fallbackPrompt ? { resumePromptFallback: fallbackPrompt } : undefined);
      return 'resent';
    }

    // No in-memory park (fresh process). Only re-send directly if the instance
    // is live; otherwise let the automation revive the thread and dispatch.
    if (deps.isResumable?.(instanceId)) {
      this.lastResumeAt.set(instanceId, now);
      this.clearKnownLimitGate(instanceId);
      deps.setWaitReason(instanceId, null);
      // The automation only fires for a park that was still armed, so an absent
      // prompt means the park captured none — continue, never do nothing.
      deps.resendInput(instanceId, fallbackPrompt || buildProviderLimitContinuationTurn());
      return 'resent';
    }
    return 'fell-through';
  }

  /** User dismissed the park. Clear the schedule + waitReason, do not re-send. */
  cancel(instanceId: string): boolean {
    const entry = this.parked.get(instanceId);
    this.parked.delete(instanceId);
    if (entry) {
      entry.cancel();
      entry.stopEarlyResumeProbe();
    }
    // Block a racing timer/automation from re-sending after an explicit cancel.
    this.lastResumeAt.set(instanceId, Date.now());
    // A dismissal is also a user override: without this, the user's next
    // typed message would be re-held by the send-path preflight against the
    // same (possibly stale) ledger row and the park would come straight back.
    this.clearKnownLimitGate(instanceId);
    this.deps?.setWaitReason(instanceId, null);
    return !!entry;
  }

  /**
   * The session now runs on another provider or account, so the limit it was
   * parked on no longer applies to it. Ends the park and sends any held turn on
   * the new runtime; a queued message drains once the waitReason clears.
   *
   * Unlike {@link cancel} and {@link resumeNow} this leaves the ledger alone:
   * the old account is still limited for every other session, and
   * `getProviderModel` already names the new runtime. Durable resumes go even
   * without a live park; otherwise this is a no-op when not parked, so a loop's
   * own quota-park waitReason is left in place.
   */
  endParkAfterRuntimeMove(instanceId: string): void {
    this.deps?.cancelDurableResumes?.(instanceId);
    const entry = this.parked.get(instanceId);
    if (!entry) return;
    this.parked.delete(instanceId);
    entry.cancel();
    entry.stopEarlyResumeProbe();
    // Block a racing timer/automation from re-sending the same turn.
    this.lastResumeAt.set(instanceId, Date.now());
    this.deps?.setWaitReason(instanceId, null);
    if (entry.resumePrompt) this.deps?.resendInput(instanceId, entry.resumePrompt);
    logger.info('Ended provider-limit park; the session moved to another provider or account', { instanceId });
  }

  /**
   * Instance-teardown hook. Drops all in-memory park state for the instance
   * (early-resume probe interval, parked entry, resume-dedupe marker) so a
   * terminated instance never leaves zombie timers or Map entries behind.
   *
   * By default also cancels the scheduled resume (in-process timer + durable
   * automation) — a deliberately terminated session must not be revived later
   * by its quota-reset automation. Pass `preserveDurableResume` on app-shutdown
   * bulk termination: the durable automation is the only thing that resumes a
   * parked session after a restart, so shutdown must leave it standing.
   *
   * Unlike {@link cancel}, never touches the waitReason (the instance is being
   * deleted) and never clears the ledger's known-limit gate (the provider is
   * still limited for every other instance).
   */
  release(instanceId: string, opts?: { preserveDurableResume?: boolean }): void {
    const entry = this.parked.get(instanceId);
    this.parked.delete(instanceId);
    this.lastResumeAt.delete(instanceId);
    this.skipPreemptiveOnce.delete(instanceId);
    this.switching.delete(instanceId);
    this.deps?.accountFailover?.release(instanceId);
    if (!entry) return;
    entry.stopEarlyResumeProbe();
    // A hold-only park has no durable resume to preserve; its cancel is just
    // the release timer, which teardown must still clear.
    if (!opts?.preserveDurableResume || entry.holdOnly) {
      entry.cancel();
    }
    logger.info('Released provider-limit park state on instance termination', {
      instanceId,
      durableResumePreserved: !!opts?.preserveDurableResume,
    });
  }

  /**
   * User-override of the durable known-limit gate for this instance's
   * provider/model. A recorded resumeAt can go stale mid-window (the user
   * applies a reset credit or buys more quota), and the ledger has no way to
   * observe that — an explicit resume/cancel is the signal to trust the user
   * and actually attempt the next turn. If the provider is still limited, the
   * failed turn re-parks with a fresh reset hint, so a wrong override costs
   * one rejected request.
   */
  private clearKnownLimitGate(instanceId: string): void {
    const deps = this.deps;
    const ledger = deps?.providerLimitLedger;
    if (!deps || !ledger || !deps.getProviderModel) return;

    const info = deps.getProviderModel(instanceId);
    if (!info) return;
    const providerId = toProviderId(info.provider);
    if (!providerId) return;

    const scope = instanceProviderLimitScope(providerId, info.model, info.accountProfileId);
    if (!scope.recordable) return;
    const cleared = ledger.clearActive({
      provider: providerId,
      model: scope.model,
      accountProfileId: scope.accountProfileId,
      ...scope.ledgerOptions,
    });
    if (cleared > 0) {
      logger.info('Cleared active provider-limit gate (user override)', {
        instanceId,
        provider: providerId,
        model: info.model,
        cleared,
      });
    }
  }

  isParked(instanceId: string): boolean {
    return this.parked.has(instanceId);
  }

  /** True once the session moved account with its turn sent there (the send is not awaited), else false; null with no move under way. */
  accountMoveSettled(instanceId: string): Promise<boolean> | null { return this.switching.get(instanceId)?.settled ?? null; }

  /** Parked with a scheduled resume, not a hold that only releases at the reset. */
  willAutoResume(instanceId: string): boolean {
    const entry = this.parked.get(instanceId);
    return Boolean(entry && !entry.holdOnly);
  }

  hasHeldTurn(instanceId: string): boolean {
    return Boolean(this.parked.get(instanceId)?.resumePrompt);
  }

  /**
   * While parked, periodically check for an early lift: either a pool sibling
   * account has since become available (a fresh turn on another instance can
   * flip the pool's default route while this one keeps waiting on its own
   * window), or a fresh quota snapshot shows this instance's own limit has
   * lifted — the recorded resumeAt then acts only as a fallback ceiling. The
   * sibling check goes first and is cheap (cached bindings), so a pooled
   * account that already recovered switches this park immediately instead of
   * waiting out its own multi-hour window. Skips the probe once the scheduled
   * resume is imminent, never overlaps requests, and treats probe failures as
   * "still limited" (retry next tick). The interval is unref'd and stopped by
   * resumeNow/cancel via the park entry.
   */
  private startEarlyResumeProbe(
    params: MaybeParkKnownParams,
    providerId: ProviderId,
    resumeAt: number,
    accountProfileId: string | null,
    assumedReset: boolean,
  ): () => void {
    const deps = this.deps;
    const probe = deps?.probeQuotaSnapshot;
    if (!deps || !probe || !instanceProviderLimitScope(providerId, params.model).quotaApplies) return () => undefined;
    const instanceId = params.instanceId;
    let inFlight = false;
    let disposed = false;
    const admission = getWorkAdmission();
    const probeOnce = (): void => {
      if (disposed || !this.parked.has(instanceId) || inFlight) return;
      if (!admission.check('timed-wakeup').allowed || globalPauseHoldsAutomaticInput(instanceId)) return;
      if (resumeAt - Date.now() < 60_000) return; // scheduled resume is about to fire anyway
      inFlight = true;

      const failoverParams = this.failoverParams(params, accountProfileId, resumeAt);
      if (failoverParams && params.allowCredits === false && !failoverParams.resumePrompt) {
        failoverParams.resumePrompt = buildProviderLimitContinuationTurn('account-switch');
      }
      const plan = failoverParams ? deps.accountFailover?.plan(failoverParams) : undefined;
      if (failoverParams && plan?.kind === 'switch') {
        const entry = this.parked.get(instanceId);
        this.parked.delete(instanceId);
        entry?.cancel();
        deps.setWaitReason(instanceId, null);
        disposed = true;
        admission.off('admission-changed', probeOnce);
        clearInterval(timer); // this probe is superseded by startAccountFailover's own re-park (if needed)
        logger.info('Sibling pool account became available while parked; switching instead of waiting for the own window reset', {
          instanceId,
          provider: providerId,
        });
        this.startAccountFailover(failoverParams, params, providerId, resumeAt, { forceHold: params.allowCredits === false, assumedReset });
        inFlight = false;
        return;
      }

      void probe(providerId, accountProfileId)
        .then((snapshot) => {
          // An interactive session may continue on purchased credits: the user bought them to keep going.
          if (disposed || !this.parked.has(instanceId) || !snapshotShowsLimitLifted(snapshot, { acceptCredits: params.allowCredits !== false, model: params.model })) return;
          logger.info('Provider limit lifted early per fresh quota probe; resuming parked session now', {
            instanceId,
            provider: providerId,
            recordedResumeAt: resumeAt,
          });
          this.resumeNow(instanceId);
        })
        .catch(() => {
          // Probe failure proves nothing — keep the park and retry next tick.
        })
        .finally(() => {
          inFlight = false;
        });
    };
    const timer = setInterval(probeOnce, EARLY_RESUME_PROBE_MS);
    admission.on('admission-changed', probeOnce);
    timer.unref?.();
    return () => {
      disposed = true;
      admission.off('admission-changed', probeOnce);
      clearInterval(timer);
    };
  }

  /** Test seam — drop all in-memory park state. */
  _resetForTesting(): void {
    for (const entry of this.parked.values()) {
      try {
        entry.cancel();
        entry.stopEarlyResumeProbe();
      } catch {
        // ignore
      }
    }
    this.parked.clear();
    this.lastResumeAt.clear();
    this.skipPreemptiveOnce.clear();
    this.switching.clear();
    this.deps = null;
  }
}

function toProviderId(provider: InstanceProvider): ProviderId | null {
  // `InstanceProvider` adds 'auto' (unresolved) on top of ProviderId; a running
  // instance always has a concrete provider, but guard anyway.
  return provider === 'auto' ? null : provider;
}

let singleton: InstanceProviderLimitHandler | null = null;

export function getInstanceProviderLimitHandler(): InstanceProviderLimitHandler {
  if (!singleton) singleton = new InstanceProviderLimitHandler();
  return singleton;
}

export function _resetInstanceProviderLimitHandlerForTesting(): void {
  singleton?._resetForTesting();
  singleton = null;
}
