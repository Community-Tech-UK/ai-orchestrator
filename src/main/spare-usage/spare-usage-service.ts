/**
 * The spare-usage service: near an account's weekly reset it takes the most urgent approved Linear ticket and starts a Plan
 * Queue run for it on that account, and stops that run again before the account runs out. It owns no engine. The decision
 * is the pure function in `spare-usage-decision.ts`; the ticket order is `spare-time-queue.ts`; the run, its checks and its
 * landing belong to the Plan Queue; what Linear is told is the outbox's (`spare-time-outbox-sender.ts`). This file gathers
 * the facts, asks, and keeps the claims honest.
 *
 * - It thinks on a usage reading that moves the "really read" time forward, on James's own use of an account, when a Plan
 *   Queue run changes, and every five minutes. One pass at a time: a pass that is running makes the next wait.
 * - A pass settles the claims whose run ended, stops the claims on an account the decision says to stop, looks at each
 *   running ticket in Linear (an edit, or a person moving it, stops the run), starts at most one run for each account that
 *   may start, and sends the Linear writes that are due. Linear being unreachable never holds a run: a read that fails
 *   skips that part of the pass.
 * - A claim is taken only after a fresh read of the queue and a live read of the ticket: still in the ready status (a status
 *   Linear did not name is not "still ready"), the same team, a team that is ready now, a linked project and a brief the
 *   prompt can hold.
 * - Ticket text appears in no log line, status field or reason here.
 */
import { EventEmitter } from 'node:events';
import { getLogger } from '../logging/logger';
import type { ProviderAccountProfile } from '../../shared/types/provider-account.types';
import type { ProviderQuotaSnapshot } from '../../shared/types/provider-quota.types';
import type { Automation } from '../../shared/types/automation.types';
import { isUnattendedSession } from '../observation/unattended-session';
import { accountRuleTier } from '../plan-queue/plan-queue-account-rules';
import { buildTicketBrief, isBriefOverLimit } from '../plan-queue/plan-queue-ticket-brief';
import type { SpareTimeClaim, SpareTimeClaimStore } from './spare-time-claim-store';
import { settleSpareClaims } from './spare-time-outcome';
import type { SpareQueue, SpareQueueRow } from './spare-time-queue';
import { readSpareUsageWindows, accountHasUsageToFallBackOn, decideSpareUsage, type SpareUsageInput, type SpareUsageStop } from './spare-usage-decision';
import { FRESH_READING_MS, OTHER_ACCOUNT_FRESH_READING_MS, SPARE_USAGE_HOUR_MS, SPARE_USAGE_WINDOW_HOURS } from './spare-usage-constants';
import { LEGACY_ACCOUNT_ID, SpareUsageMemory, accountKey } from './spare-usage-memory';
import { TICKET_CHANGED_REASON, checkRunningTickets, claimDependencies, handBackAndStop } from './spare-usage-running';
import type { SpareAccountStatus, SpareUsageDependencies, StopTicketResult } from './spare-usage-service-types';

const logger = getLogger('SpareUsage');

/** Events that ask for a pass are gathered for this long first, so a burst makes one. */
export const PASS_DEBOUNCE_MS = 1_000;
/** The timer that keeps a quiet system thinking. */
export const PASS_INTERVAL_MS = 5 * 60 * 1000;

const BUSY_STATUSES: ReadonlySet<string> = new Set(['busy', 'processing', 'thinking_deeply']);
/** A new session that ends up in one of these never ran on an account. */
const NEVER_RAN_STATUSES: ReadonlySet<string> = new Set(['error', 'failed', 'terminated', 'cancelled', 'superseded']);
const WEEK_MS = 7 * 24 * SPARE_USAGE_HOUR_MS;

export const STOP_REASONS: Record<SpareUsageStop, string> = {
  'five-hour': 'Stopped: the 5-hour window is nearly full',
  week: 'Stopped: the week is nearly used up',
  'paid-credits': 'Stopped: paid extra credits were switched on',
};
export const STOPPED_BY_YOU = 'Stopped by you';
export const LINEAR_UNREADABLE = 'Linear could not be read just now, so no ticket was started.';
export const NO_STORE_NOTE = 'Harness cannot save its spare time claims right now, so nothing is started. Restart it to try again.';
export const START_FAILED_REASON = 'Harness could not start the run.';
export const TIED_JOB_RETIRED_REASON = 'Stopped: spare time no longer runs jobs this way.';
export const TICKET_GONE_SKIP = 'This ticket is no longer in Linear.';
export const TICKET_NOT_READY_SKIP = 'This ticket is no longer in the ready status.';
export const TICKET_STATUS_UNKNOWN_SKIP = 'Linear did not say which status this ticket is in, so Harness did not take it.';
export const TICKET_OTHER_TEAM_SKIP = 'This ticket moved to another team.';
export const TICKET_TEAM_NOT_READY_SKIP = 'This ticket\'s team is not ready.';
export const TICKET_PROJECT_CHANGED_SKIP = 'This ticket\'s project changed.';
export const BRIEF_TOO_LONG_SKIP = 'This ticket is too long to send. Shorten it in Linear.';
/** The most tickets tried for one account in one pass: each costs a live read. */
export const MAX_TICKETS_TRIED_PER_ACCOUNT = 5;
/** A refusal's sentence is Harness's own; this only keeps an unexpected long one from filling the page. */
const SKIP_REASON_MAX_CHARS = 300;

interface Evaluation {
  provider: string;
  accountProfileId: string;
  profile: ProviderAccountProfile | null;
  input: SpareUsageInput;
}

function profileKey(profile: Pick<ProviderAccountProfile, 'provider' | 'id'>): string {
  return accountKey(profile.provider, profile.id);
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown';
}

export class SpareUsageService extends EventEmitter {
  private readonly memory = new SpareUsageMemory();
  private readonly unsubscribers: (() => void)[] = [];
  /** Tied automations whose delete failed; each is tried again at the start of the next pass. */
  private readonly toDelete = new Set<string>();
  private started = false;
  private ready: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setInterval> | undefined;
  private passTimer: ReturnType<typeof setTimeout> | undefined;
  private current: Promise<void> = Promise.resolve();
  private queued: Promise<void> | null = null;
  private held: string | null = null;
  private linearProblem: string | null = null;
  private noClaimStore = false;
  private readonly noApproved = new Set<string>();
  /** Why a queued ticket was passed over at its last live look, until the queue is read again. */
  private readonly skipReasons = new Map<string, { reason: string; at: number }>();
  /** When each running claim's ticket was last read in Linear. */
  private readonly lastChecked = new Map<string, number>();
  /** The queue as freshly read in the pass that is running; one forced read serves every account of a pass. */
  private freshQueue: { queue: SpareQueue | null } | null = null;
  private lastSignature = '';
  /** New sessions created with a first message whose account is not chosen yet: the pool picks it while they start up. */
  private readonly awaitingAccount = new Set<string>();

  constructor(private readonly deps: SpareUsageDependencies) { super(); }

  /** Starts listening and thinking. Safe to call twice. */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    // Harness has just opened: James may have been using any account, so none starts a run for 30 minutes.
    const now = this.deps.now();
    for (const profile of this.deps.accounts()) this.memory.stampUse(profile.provider, profile.id, now);
    this.deps.planQueue.setChangeHandler((itemId) => this.onTicketChange(itemId));
    this.unsubscribers.push(
      this.deps.quota.onUpdated((snapshot) => { if (this.memory.noteReading(snapshot)) this.requestPass(); }),
      this.deps.instances.onInputStarted(({ instanceId, autoContinuation }) => { if (!autoContinuation) this.noteUseBy(instanceId); }),
      this.deps.instances.onCreated((instanceId) => { if (this.deps.instances.hasFirstMessage(instanceId)) this.awaitingAccount.add(instanceId); }),
      this.deps.instances.onStateChanged((instanceId) => this.noteFirstMessageUse(instanceId)),
      this.deps.planQueue.onChanged(() => this.requestPass()),
    );
    this.timer = setInterval(() => this.requestPass(), PASS_INTERVAL_MS);
    this.timer.unref();
    this.ready = this.sweepAtStartup().catch((error: unknown) => {
      logger.warn('The spare time start-up sweep failed; the first pass carries on', { errorName: errorName(error) });
    });
    await this.ready;
    logger.info('Spare usage service started');
    this.requestPass();
  }

  /** Stops listening and thinking. A run already going is left to the Plan Queue and its own limits. */
  shutdown(): void {
    if (this.started) logger.info('Spare usage service stopped');
    this.started = false;
    this.deps.planQueue.setChangeHandler(null);
    for (const unsubscribe of this.unsubscribers.splice(0)) unsubscribe();
    this.awaitingAccount.clear();
    if (this.timer) clearInterval(this.timer);
    if (this.passTimer) clearTimeout(this.passTimer);
    this.timer = undefined;
    this.passTimer = undefined;
  }

  /** Asks for a pass soon. Many asks in a second make one. */
  requestPass(): void {
    if (!this.started || this.passTimer) return;
    this.passTimer = setTimeout(() => {
      this.passTimer = undefined;
      void this.pass();
    }, PASS_DEBOUNCE_MS);
    this.passTimer.unref();
  }

  /** One pass, after any pass already running. A pass already waiting to start is shared, never doubled. */
  pass(): Promise<void> {
    if (this.queued) return this.queued;
    const run = this.current.then(() => {
      this.queued = null;
      return this.runPass();
    }).catch((error: unknown) => {
      logger.error('A spare time pass failed', error instanceof Error ? error : undefined);
    });
    this.queued = run;
    this.current = run;
    return run;
  }

  /** `stopTicket`: James stops a running ticket from the Spare time list. Its ticket is handed back with "Stopped by you". */
  async stopTicket(linearId: string): Promise<StopTicketResult> {
    const claims = this.deps.claims();
    if (!claims) return { kind: 'refused', reason: NO_STORE_NOTE };
    const claim = claims.latestForTicket(linearId);
    if (claim?.state !== 'running') return { kind: 'refused', reason: 'This ticket is not running.' };
    const handedBack = await handBackAndStop(this.deps, claims, claim.id, 'stopped-by-you', STOPPED_BY_YOU);
    if (handedBack) this.emit('changed');
    this.requestPass();
    return handedBack ? { kind: 'stopping' } : { kind: 'refused', reason: 'This job has already ended.' };
  }

  /** The Plan Queue found a running ticket changed, gone or without its text: hand it back and stop the run. */
  private onTicketChange(itemId: string): void {
    const claims = this.deps.claims();
    const claim = claims?.forItem(itemId);
    if (!claims || claim?.state !== 'running') return;
    handBackAndStop(this.deps, claims, claim.id, 'changed', TICKET_CHANGED_REASON).then((handedBack) => {
      if (handedBack) this.emit('changed');
      this.requestPass();
    }).catch((error: unknown) => {
      logger.warn('A changed spare time ticket could not be handed back', { errorName: errorName(error) });
    });
  }

  /** Why a ticket in the queue was passed over at its last live look, if the queue has not been read since. */
  skipReasonFor(linearId: string, queueReadAt: number | null): string | null {
    const skipped = this.skipReasons.get(linearId);
    return skipped && (queueReadAt === null || skipped.at >= queueReadAt) ? skipped.reason : null;
  }

  /** Each account with a weekly limit, as the pages show it. Reads only; asks for no reading. */
  accountStatuses(): SpareAccountStatus[] {
    const claims = this.deps.claims();
    const now = this.deps.now();
    const all = claims ? claims.list() : [];
    const running = this.runningCounts(all.filter((claim) => claim.state === 'running'));
    const busy = this.busyAccounts();
    const statuses: SpareAccountStatus[] = [];
    for (const profile of this.deps.accounts()) {
      const evaluation = this.evaluate(profile.provider, profile.id, profile, now, busy, running);
      if (!profile.useSpareUsage && evaluation.input.windows === null) continue;
      const decision = decideSpareUsage(evaluation.input, now);
      const weekStart = evaluation.input.windows ? evaluation.input.windows.weeklyResetsAt - WEEK_MS : null;
      const key = profileKey(profile);
      statuses.push({
        provider: profile.provider,
        accountProfileId: profile.id,
        label: profile.label,
        decision,
        held: decision.mayStart && this.held ? { reason: this.held } : null,
        noApprovedTickets: decision.mayStart && this.noApproved.has(key),
        linearProblem: profile.useSpareUsage ? this.linearProblem : null,
        noTicketStore: this.noClaimStore || claims === null,
        runningJobs: running.get(key) ?? 0,
        finishedThisWeek: weekStart === null ? 0 : all.filter((claim) => claim.state === 'landed' && claim.provider === profile.provider
          && claim.accountProfileId === profile.id && claim.finishedAt !== null && claim.finishedAt >= weekStart).length,
      });
    }
    return statuses;
  }

  // ─── what James does ───────────────────────────────────────────────────────

  /** A session of James's is on this account: not an automatic send, and not unattended work or a helper of it. */
  private noteUseBy(instanceId: string): void {
    const session = this.deps.instances.get(instanceId);
    if (!session || this.isUnattended(instanceId)) return;
    this.memory.stampUse(session.provider, session.accountProfileId ?? LEGACY_ACCOUNT_ID, this.deps.now());
    this.requestPass();
  }

  /**
   * The first message of a new session is James's use of the account the session ended up on, not of the one it was created
   * with: the pool chooses the account while the session starts, after it is created. So the use is recorded once the
   * session has left 'initializing', and a session that never got going records none.
   */
  private noteFirstMessageUse(instanceId: string): void {
    if (!this.awaitingAccount.has(instanceId)) return;
    const session = this.deps.instances.get(instanceId);
    if (session && session.status === 'initializing') return;
    this.awaitingAccount.delete(instanceId);
    if (session && !NEVER_RAN_STATUSES.has(session.status)) this.noteUseBy(instanceId);
  }

  private isUnattended(instanceId: string): boolean {
    return isUnattendedSession(instanceId, {}, {
      getInstance: (id) => this.deps.instances.get(id),
      isMachineSession: (id) => this.deps.instances.isMachineSession(id),
    });
  }

  /**
   * Accounts with one of James's own sessions busy on them right now. A busy session counts as use "now", and the use is
   * remembered, so the 30 quiet minutes start when his turn ends, not when it began.
   */
  private busyAccounts(): Set<string> {
    const busy = new Set<string>();
    for (const session of this.deps.instances.all()) {
      if (!BUSY_STATUSES.has(session.status) || this.isUnattended(session.id)) continue;
      const accountProfileId = session.accountProfileId ?? LEGACY_ACCOUNT_ID;
      this.memory.stampUse(session.provider, accountProfileId, this.deps.now());
      busy.add(accountKey(session.provider, accountProfileId));
    }
    return busy;
  }

  // ─── the facts about one account ───────────────────────────────────────────

  private runningCounts(claims: readonly SpareTimeClaim[]): Map<string, number> {
    const counts = new Map<string, number>();
    for (const claim of claims) {
      if (claim.state !== 'running') continue;
      const key = accountKey(claim.provider, claim.accountProfileId);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }

  /**
   * The account's reading and its weekly figure's real read time. The stored reading is noted too, so a reading that was
   * stored before the service started (or whose event was missed) counts by its own `takenAt`, under the same rules as an event.
   */
  private reading(provider: string, accountProfileId: string): { snapshot: ProviderQuotaSnapshot | null; readAt: number | null } {
    const snapshot = this.deps.quota.snapshot(provider, accountProfileId);
    if (snapshot) this.memory.noteReading(snapshot);
    return { snapshot, readAt: this.memory.weeklyReadAt(provider, accountProfileId) };
  }

  private evaluate(
    provider: string,
    accountProfileId: string,
    profile: ProviderAccountProfile | null,
    now: number,
    busy: ReadonlySet<string>,
    running: ReadonlyMap<string, number>,
  ): Evaluation {
    const { snapshot, readAt } = this.reading(provider, accountProfileId);
    const key = accountKey(provider, accountProfileId);
    const neverUse = accountRuleTier(this.deps.settings.accountRules(), provider, accountProfileId) === 'never';
    const input: SpareUsageInput = {
      switchedOn: profile?.useSpareUsage === true,
      allowedForAutomaticWork: profile !== null && profile.enabled && profile.automationPolicy === 'allow-routed' && !neverUse,
      paidCreditsAllowed: this.deps.settings.paidCreditsAllowed(),
      windows: readSpareUsageWindows(snapshot, this.deps.settings.workerModel(provider)),
      weeklyReadAt: readAt,
      lastUsedByUserAt: busy.has(key) ? now : this.memory.lastUse(provider, accountProfileId),
      runningJobs: running.get(key) ?? 0,
      otherAccountHasUsage: profile !== null && this.otherAccountHasUsage(profile, now),
    };
    return { provider, accountProfileId, profile, input };
  }

  private otherAccountHasUsage(profile: ProviderAccountProfile, now: number): boolean {
    return this.deps.accounts().some((other) => other.provider === profile.provider && other.id !== profile.id && other.enabled && !other.liveTestFixture
      && accountHasUsageToFallBackOn(readSpareUsageWindows(this.reading(other.provider, other.id).snapshot, this.deps.settings.workerModel(other.provider)),
        this.memory.weeklyReadAt(other.provider, other.id), now));
  }

  // ─── a pass ────────────────────────────────────────────────────────────────

  private async runPass(): Promise<void> {
    await this.ready;
    const claims = this.deps.claims();
    this.noClaimStore = claims === null;
    if (!claims) {
      this.emitIfStatusChanged();
      return;
    }
    await this.retryDeletes();
    // A session whose change of status was missed is settled here, before any account is judged.
    for (const instanceId of Array.from(this.awaitingAccount)) this.noteFirstMessageUse(instanceId);
    if (settleSpareClaims(claimDependencies(this.deps, claims)).length > 0) this.emit('changed');

    const now = this.deps.now();
    const running = this.runningCounts(claims.running());
    const busy = this.busyAccounts();
    const accounts = new Map<string, Evaluation>();
    for (const profile of this.deps.accounts()) {
      const key = profileKey(profile);
      if (profile.useSpareUsage || running.has(key)) accounts.set(key, this.evaluate(profile.provider, profile.id, profile, now, busy, running));
    }
    // A claim whose account has since been removed still has to be stopped when a limit is reached.
    for (const claim of claims.running()) {
      const key = accountKey(claim.provider, claim.accountProfileId);
      if (!accounts.has(key)) accounts.set(key, this.evaluate(claim.provider, claim.accountProfileId, null, now, busy, running));
    }

    for (const evaluation of accounts.values()) this.askForReadings(evaluation, now);
    await this.stopRunsAtTheirLines(claims, accounts, now);
    if (await checkRunningTickets(this.deps, claims, this.lastChecked)) this.emit('changed');
    await this.startRuns(claims, accounts);
    await this.deps.outbox.sendDue().catch((error: unknown) => {
      logger.warn('The Linear writes could not be sent; they are tried again next pass', { errorName: errorName(error) });
    });
    this.emitIfStatusChanged();
  }

  /** A forced reading, at most once per account in five minutes, for a stale weekly figure of an account or of one it compares with. */
  private askForReadings(evaluation: Evaluation, now: number): void {
    const { profile, input, provider, accountProfileId } = evaluation;
    if (!profile?.useSpareUsage || !input.allowedForAutomaticWork || input.paidCreditsAllowed) return;
    const windows = input.windows;
    // An account far from its reset needs no forced reading: the ordinary polling keeps its figure.
    const insideWindow = windows !== null && windows.weeklyResetsAt - now <= SPARE_USAGE_WINDOW_HOURS * SPARE_USAGE_HOUR_MS;
    if (windows !== null && !insideWindow) return;
    if (input.weeklyReadAt === null || now - input.weeklyReadAt > FRESH_READING_MS) this.askForReading(provider, accountProfileId, now);
    if (!insideWindow) return;
    for (const other of this.deps.accounts()) {
      if (other.provider !== provider || other.id === accountProfileId || !other.enabled) continue;
      const readAt = this.memory.weeklyReadAt(other.provider, other.id);
      if (readAt === null || now - readAt > OTHER_ACCOUNT_FRESH_READING_MS) this.askForReading(other.provider, other.id, now);
    }
  }

  private askForReading(provider: string, accountProfileId: string, now: number): void {
    if (!this.memory.forcedReadingDue(provider, accountProfileId, now)) return;
    this.memory.noteForcedReadingAsked(provider, accountProfileId, now);
    this.deps.quota.refresh(provider, accountProfileId).catch((error: unknown) => {
      logger.warn('A forced usage reading failed', { provider, errorName: errorName(error) });
    });
  }

  private async stopRunsAtTheirLines(claims: SpareTimeClaimStore, accounts: ReadonlyMap<string, Evaluation>, now: number): Promise<void> {
    for (const claim of claims.running()) {
      const stop = decideSpareUsage(accounts.get(accountKey(claim.provider, claim.accountProfileId))!.input, now).stop;
      if (stop && await handBackAndStop(this.deps, claims, claim.id, 'stop-line', STOP_REASONS[stop])) this.emit('changed');
    }
  }

  /** At most one run for each account that may start. A refusal or a ticket passed over is a skip with its reason: nothing is written. */
  private async startRuns(claims: SpareTimeClaimStore, accounts: ReadonlyMap<string, Evaluation>): Promise<void> {
    this.held = null;
    this.noApproved.clear();
    this.freshQueue = null;
    for (const [key, evaluation] of accounts) {
      const profile = evaluation.profile;
      if (!profile?.useSpareUsage) continue;
      const decision = decideSpareUsage(evaluation.input, this.deps.now());
      if (!decision.mayStart || decision.stop !== null) continue;
      const gate = this.deps.admission();
      if (!gate.allowed) {
        this.held = gate.reason;
        return;
      }
      if (await this.startOnAccount(claims, key, profile) === 'stop-all') return;
    }
  }

  /** The queue, or null with `linearProblem` set when Linear cannot be read or its work is held. */
  private async readQueue(refresh: boolean): Promise<SpareQueue | null> {
    let queue: SpareQueue;
    try {
      queue = await this.deps.queue.read(refresh ? { refresh: true } : {});
    } catch (error) {
      this.deps.linear.noteReadFailure();
      this.linearProblem = LINEAR_UNREADABLE;
      logger.warn('The spare time queue could not be read in Linear', { errorName: errorName(error) });
      return null;
    }
    if (queue.status === 'held') {
      this.linearProblem = queue.reason;
      return null;
    }
    this.linearProblem = null;
    return queue;
  }

  /** The queued tickets this account may take: not already held by a claim or an unsent write, and a team that lets its provider see them. */
  private candidates(claims: SpareTimeClaimStore, queue: SpareQueue & { status: 'read' }, profile: ProviderAccountProfile): SpareQueueRow[] {
    const held = new Set(claims.running().map((claim) => claim.linearId));
    const teams = this.deps.settings.teams();
    return queue.rows.filter((row) => row.verdict.queued
      && !held.has(row.ticket.linearId)
      && this.deps.outbox.openWrites(row.ticket.linearId).length === 0
      && this.deps.settings.providerAllowed(teams.find((team) => team.teamId === row.ticket.team.id), profile.provider));
  }

  private async startOnAccount(claims: SpareTimeClaimStore, key: string, profile: ProviderAccountProfile): Promise<'started' | 'skip' | 'stop-all'> {
    const cached = await this.readQueue(false);
    if (!cached || cached.status !== 'read') return 'stop-all';
    if (this.candidates(claims, cached, profile).length === 0) {
      this.noApproved.add(key);
      return 'skip';
    }
    // A claim is taken from a read made now, not from one up to 15 minutes old.
    this.freshQueue ??= { queue: cached.ageMs === 0 ? cached : await this.readQueue(true) };
    const fresh = this.freshQueue.queue;
    if (!fresh || fresh.status !== 'read') return 'stop-all';
    const rows = this.candidates(claims, fresh, profile).slice(0, MAX_TICKETS_TRIED_PER_ACCOUNT);
    if (rows.length === 0) {
      this.noApproved.add(key);
      return 'skip';
    }
    for (const row of rows) {
      const outcome = await this.tryTicket(row, fresh, profile);
      if (outcome !== 'skip') return outcome;
    }
    return 'skip';
  }

  private skip(linearId: string, reason: string): 'skip' {
    this.skipReasons.set(linearId, { reason: reason.slice(0, SKIP_REASON_MAX_CHARS), at: this.deps.now() });
    this.emit('changed');
    return 'skip';
  }

  /**
   * The last look at one ticket, then the run. The ticket is read live: it must still be in the ready status (a status Linear
   * did not name is not "still ready"), in the same team, in a team that is ready now, in a linked project, with a brief the
   * prompt can hold. Only then does the Plan Queue make the run, and with it the claim and its writes.
   */
  private async tryTicket(row: SpareQueueRow, queue: SpareQueue & { status: 'read' }, profile: ProviderAccountProfile): Promise<'started' | 'skip' | 'stop-all'> {
    const { ticket } = row;
    let read;
    try {
      read = await this.deps.linear.readTicket(ticket.identifier);
    } catch (error) {
      this.deps.linear.noteReadFailure();
      this.linearProblem = LINEAR_UNREADABLE;
      logger.warn('A spare time ticket could not be read in Linear', { errorName: errorName(error) });
      return 'stop-all';
    }
    this.linearProblem = null;
    if (read.kind === 'gone') return this.skip(ticket.linearId, TICKET_GONE_SKIP);
    const live = read.ticket;
    const readyStatusId = this.deps.settings.teams().find((team) => team.teamId === ticket.team.id)?.readyStatus?.id;
    if (live.statusId === null) return this.skip(ticket.linearId, TICKET_STATUS_UNKNOWN_SKIP);
    if (readyStatusId === undefined || live.statusId !== readyStatusId) return this.skip(ticket.linearId, TICKET_NOT_READY_SKIP);
    if (live.teamId !== ticket.team.id) return this.skip(ticket.linearId, TICKET_OTHER_TEAM_SKIP);
    const team = queue.teams.find((entry) => entry.teamId === ticket.team.id);
    if (!team?.ready) return this.skip(ticket.linearId, [TICKET_TEAM_NOT_READY_SKIP, ...(team?.reasons ?? [])].join(' '));
    if (live.projectId === null || live.projectId !== ticket.project?.id || ticket.folder === null) return this.skip(ticket.linearId, TICKET_PROJECT_CHANGED_SKIP);
    if (isBriefOverLimit(buildTicketBrief({ identifier: ticket.identifier, title: live.title, text: live.text }))) return this.skip(ticket.linearId, BRIEF_TOO_LONG_SKIP);

    try {
      await this.deps.planQueue.startRun({
        identifier: ticket.identifier,
        linearId: ticket.linearId,
        ticket: live,
        folder: ticket.folder,
        provider: profile.provider,
        accountProfileId: profile.id,
        claim: { accountLabel: profile.label },
      });
    } catch (error) {
      logger.warn('A spare time run was refused or could not be started', { errorName: errorName(error) });
      return this.skip(ticket.linearId, error instanceof Error && error.message ? error.message : START_FAILED_REASON);
    }
    this.skipReasons.delete(ticket.linearId);
    // The ticket was read a moment ago: the first look at the running ticket is one interval from now, not at the next pass.
    const claim = this.deps.claims()?.latestForTicket(ticket.linearId);
    if (claim) this.lastChecked.set(claim.id, this.deps.now());
    this.emit('changed');
    return 'started';
  }

  // ─── start-up and clean-up ─────────────────────────────────────────────────

  /**
   * Before the first pass: stage 1 ran spare jobs as automations tied to one account. Nothing makes one now, so each one
   * that is left over has its runs stopped, its session ended and the automation deleted. A claim that is `running` after a
   * restart is left alone: the Plan Queue recovers its run, and the first pass settles it when the run ends.
   */
  private async sweepAtStartup(): Promise<void> {
    for (const automation of await this.deps.automations.listTied()) await this.retireTiedAutomation(automation);
  }

  private async retireTiedAutomation(automation: Automation): Promise<void> {
    for (const run of this.deps.automations.runsOf(automation.id)) {
      if (run.status === 'pending' || run.status === 'running') this.deps.automations.stopRun(run.id, TIED_JOB_RETIRED_REASON);
      if (run.instanceId && this.deps.instances.get(run.instanceId)) await this.deps.instances.stop(run.instanceId).catch(() => undefined);
    }
    await this.removeAutomation(automation.id);
  }

  private async removeAutomation(automationId: string): Promise<void> {
    try {
      await this.deps.automations.remove(automationId);
      this.toDelete.delete(automationId);
    } catch (error) {
      this.toDelete.add(automationId);
      logger.warn('A leftover spare time automation could not be deleted; it is tried again next pass', { errorName: errorName(error) });
    }
  }

  private async retryDeletes(): Promise<void> {
    for (const automationId of Array.from(this.toDelete)) await this.removeAutomation(automationId);
  }

  private emitIfStatusChanged(): void {
    const signature = JSON.stringify([this.accountStatuses(), this.noClaimStore]);
    if (signature === this.lastSignature) return;
    this.lastSignature = signature;
    this.emit('changed');
  }
}
