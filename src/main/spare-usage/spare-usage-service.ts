/**
 * The spare-usage service: near an account's weekly reset it starts confirmed "Spare time" tickets as small research
 * jobs on that account, and stops them again before the account runs out. It owns no engine. The decision is the pure
 * function in `spare-usage-decision.ts`; the running work belongs to the automation runner, with its limits, "Pause
 * everything" and the workload check. This file gathers the facts, asks, and keeps the ticket table honest.
 *
 * - It thinks on a usage reading that moves the "really read" time forward, on James's own use of an account, when an
 *   automation run ends, and every five minutes. One pass at a time: a pass that is running makes the next wait.
 * - It reads Linear only through `SpareTimeConfirmService.checkBeforeStart`, and only when an account may start a job
 *   and a confirmed ticket is waiting for it.
 * - Ticket text appears in no log line, status field or reason here.
 */
import { EventEmitter } from 'node:events';
import { getLogger } from '../logging/logger';
import type { ProviderAccountProfile } from '../../shared/types/provider-account.types';
import { isUnattendedSession } from '../observation/unattended-session';
import { accountRuleTier } from '../plan-queue/plan-queue-account-rules';
import { readSpareUsageWindows, accountHasUsageToFallBackOn, decideSpareUsage, type SpareUsageInput, type SpareUsageStop } from './spare-usage-decision';
import { buildSpareTimeAutomation } from './spare-time-job';
import { ticketMayRunOnProvider } from './spare-time-reader';
import type { SpareTimeTicket, SpareTimeTicketStore, SpareTimeTicketSummary } from './spare-time-ticket-store';
import { FRESH_READING_MS, OTHER_ACCOUNT_FRESH_READING_MS, SPARE_USAGE_HOUR_MS, SPARE_USAGE_WINDOW_HOURS } from './spare-usage-constants';
import { LEGACY_ACCOUNT_ID, SpareUsageMemory, accountKey } from './spare-usage-memory';
import type { SpareAccountStatus, SpareUsageDependencies, StopTicketResult } from './spare-usage-service-types';
import { findRunOf, settleRunningRows } from './spare-usage-settle';
import type { ProviderQuotaSnapshot } from '../../shared/types/provider-quota.types';
import type { Automation, AutomationRun } from '../../shared/types/automation.types';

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
export const LINEAR_UNREADABLE = 'Linear could not be read just now, so no job was started.';
export const NO_STORE_NOTE = 'Harness cannot save Spare time tickets right now, so no job is started. Restart it to try again.';
export const START_FAILED_REASON = 'Harness could not start the job.';
export const HELD_WHILE_QUEUED = 'Harness is busy with other work, so the job waits.';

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
  private readonly unsubscribers: Array<() => void> = [];
  /** Automations whose delete failed; each is tried again at the start of the next pass. */
  private readonly toDelete = new Set<string>();
  private started = false;
  private ready: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setInterval> | undefined;
  private passTimer: ReturnType<typeof setTimeout> | undefined;
  private current: Promise<void> = Promise.resolve();
  private queued: Promise<void> | null = null;
  private held: string | null = null;
  private linearProblem: string | null = null;
  private noTicketStore = false;
  private readonly noConfirmed = new Set<string>();
  private lastSignature = '';
  /** New sessions created with a first message whose account is not chosen yet: the pool picks it while they start up. */
  private readonly awaitingAccount = new Set<string>();

  constructor(private readonly deps: SpareUsageDependencies) { super(); }

  /** Starts listening and thinking. Safe to call twice. */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    // Harness has just opened: James may have been using any account, so none starts a job for 30 minutes.
    const now = this.deps.now();
    for (const profile of this.deps.accounts()) this.memory.stampUse(profile.provider, profile.id, now);
    this.unsubscribers.push(
      this.deps.quota.onUpdated((snapshot) => { if (this.memory.noteReading(snapshot)) this.requestPass(); }),
      this.deps.instances.onInputStarted(({ instanceId, autoContinuation }) => { if (!autoContinuation) this.noteUseBy(instanceId); }),
      this.deps.instances.onCreated((instanceId) => { if (this.deps.instances.hasFirstMessage(instanceId)) this.awaitingAccount.add(instanceId); }),
      this.deps.instances.onStateChanged((instanceId) => this.noteFirstMessageUse(instanceId)),
      this.deps.automations.onRunTerminal(() => this.requestPass()),
    );
    this.timer = setInterval(() => this.requestPass(), PASS_INTERVAL_MS);
    this.timer.unref();
    this.ready = this.sweepAtStartup().catch((error: unknown) => {
      logger.warn('The spare time start-up sweep failed; the first pass settles what it can', { errorName: errorName(error) });
    });
    await this.ready;
    logger.info('Spare usage service started');
    this.requestPass();
  }

  /** Stops listening and thinking. A job already running is left to the runner and its limits. */
  shutdown(): void {
    if (this.started) logger.info('Spare usage service stopped');
    this.started = false;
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

  /** `stopTicket`: James stops a running job from the Spare time list. The next pass records it as an attempt. */
  stopTicket(linearId: string): StopTicketResult {
    const store = this.deps.store();
    if (!store) return { kind: 'refused', reason: NO_STORE_NOTE };
    const row = store.get(linearId);
    if (!row || row.state !== 'running') return { kind: 'refused', reason: 'This ticket is not running.' };
    const run = findRunOf(this.deps.automations, row);
    const stopped = run !== null && run.status === 'running' && this.deps.automations.stopRun(run.id, STOPPED_BY_YOU);
    this.requestPass();
    return stopped ? { kind: 'stopping' } : { kind: 'refused', reason: 'This job has already ended.' };
  }

  /** Each account with a weekly limit, as the pages show it. Reads only; asks for no reading. */
  accountStatuses(): SpareAccountStatus[] {
    const store = this.deps.store();
    const now = this.deps.now();
    const rows = store ? store.list() : [];
    const running = this.runningCounts(rows.filter((row) => row.state === 'running'));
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
        noConfirmedTickets: decision.mayStart && this.noConfirmed.has(key),
        linearProblem: profile.useSpareUsage ? this.linearProblem : null,
        noTicketStore: this.noTicketStore || store === null,
        runningJobs: running.get(key) ?? 0,
        finishedThisWeek: weekStart === null ? 0 : rows.filter((row) => row.state === 'done' && row.provider === profile.provider
          && row.accountProfileId === profile.id && row.finishedAt !== null && row.finishedAt >= weekStart).length,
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

  private runningCounts(rows: readonly SpareTimeTicketSummary[]): Map<string, number> {
    const counts = new Map<string, number>();
    for (const row of rows) {
      if (row.state !== 'running' || !row.provider || !row.accountProfileId) continue;
      const key = accountKey(row.provider, row.accountProfileId);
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
      windows: readSpareUsageWindows(snapshot),
      weeklyReadAt: readAt,
      lastUsedByUserAt: busy.has(key) ? now : this.memory.lastUse(provider, accountProfileId),
      runningJobs: running.get(key) ?? 0,
      otherAccountHasUsage: profile !== null && this.otherAccountHasUsage(profile, now),
    };
    return { provider, accountProfileId, profile, input };
  }

  private otherAccountHasUsage(profile: ProviderAccountProfile, now: number): boolean {
    return this.deps.accounts().some((other) => other.provider === profile.provider && other.id !== profile.id && other.enabled
      && accountHasUsageToFallBackOn(readSpareUsageWindows(this.reading(other.provider, other.id).snapshot), this.memory.weeklyReadAt(other.provider, other.id), now));
  }

  // ─── a pass ────────────────────────────────────────────────────────────────

  private async runPass(): Promise<void> {
    await this.ready;
    const store = this.deps.store();
    this.noTicketStore = store === null;
    if (!store) {
      this.emitIfStatusChanged();
      return;
    }
    await this.retryDeletes();
    // A session whose change of status was missed is settled here, before any account is judged.
    for (const instanceId of Array.from(this.awaitingAccount)) this.noteFirstMessageUse(instanceId);
    await settleRunningRows({
      store,
      automations: this.deps.automations,
      instances: this.deps.instances,
      readAnswer: (run) => this.deps.readAnswer(run),
      now: () => this.deps.now(),
      removeAutomation: (id) => this.removeAutomation(id),
      changed: () => this.emit('changed'),
    });

    const now = this.deps.now();
    const running = this.runningCounts(store.runningRows());
    const busy = this.busyAccounts();
    const accounts = new Map<string, Evaluation>();
    for (const profile of this.deps.accounts()) {
      const key = profileKey(profile);
      if (profile.useSpareUsage || running.has(key)) accounts.set(key, this.evaluate(profile.provider, profile.id, profile, now, busy, running));
    }
    // A job whose account has since been removed still has to be stopped when a limit is reached.
    for (const row of store.runningRows()) {
      if (!row.provider || !row.accountProfileId) continue;
      const key = accountKey(row.provider, row.accountProfileId);
      if (!accounts.has(key)) accounts.set(key, this.evaluate(row.provider, row.accountProfileId, null, now, busy, running));
    }

    for (const evaluation of accounts.values()) this.askForReadings(evaluation, now);
    this.stopRunningJobs(store, accounts, now);
    await this.startJobs(store, accounts);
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

  private stopRunningJobs(store: SpareTimeTicketStore, accounts: ReadonlyMap<string, Evaluation>, now: number): void {
    for (const row of store.runningRows()) {
      if (!row.provider || !row.accountProfileId) continue;
      const stop = decideSpareUsage(accounts.get(accountKey(row.provider, row.accountProfileId))!.input, now).stop;
      if (!stop) continue;
      const run = findRunOf(this.deps.automations, row);
      if (run && run.status === 'running') this.deps.automations.stopRun(run.id, STOP_REASONS[stop]);
    }
  }

  private async startJobs(store: SpareTimeTicketStore, accounts: ReadonlyMap<string, Evaluation>): Promise<void> {
    this.held = null;
    this.noConfirmed.clear();
    for (const [key, evaluation] of accounts) {
      const profile = evaluation.profile;
      if (!profile?.useSpareUsage) continue;
      let input = evaluation.input;
      const tried = new Set<string>();
      for (let decision = decideSpareUsage(input, this.deps.now()); decision.mayStart && decision.stop === null; decision = decideSpareUsage(input, this.deps.now())) {
        const gate = this.deps.admission();
        if (!gate.allowed) {
          this.held = gate.reason;
          return;
        }
        const teams = this.deps.settings.teams();
        const ticket = store.nextConfirmed((candidate) => !tried.has(candidate.linearId)
          && ticketMayRunOnProvider(teams.find((team) => team.teamId === candidate.teamId), profile.provider));
        if (!ticket) {
          this.noConfirmed.add(key);
          break;
        }
        tried.add(ticket.linearId);
        const outcome = await this.startOne(store, ticket, profile);
        if (outcome === 'stop-all') return;
        if (outcome === 'started') input = { ...input, runningJobs: input.runningJobs + 1 };
      }
    }
  }

  /** The last look at one ticket, then the job: automation, row, fire. 'stop-all' ends starting for this pass. */
  private async startOne(store: SpareTimeTicketStore, ticket: SpareTimeTicket, profile: ProviderAccountProfile): Promise<'started' | 'skip' | 'stop-all'> {
    let check;
    try {
      check = await this.deps.confirm.checkBeforeStart(ticket, profile.provider);
    } catch (error) {
      this.linearProblem = LINEAR_UNREADABLE;
      logger.warn('A spare time ticket could not be checked in Linear', { errorName: errorName(error) });
      return 'stop-all';
    }
    if (check.kind === 'unavailable') {
      this.linearProblem = check.reason;
      return 'stop-all';
    }
    this.linearProblem = null;
    if (check.kind !== 'ok') {
      this.emit('changed');
      return 'skip';
    }

    // The check waited on Linear. If James confirmed the ticket again meanwhile, this is no longer the text he approved.
    const current = store.get(ticket.linearId);
    if (!current || current.state !== 'confirmed' || current.approvedHash !== ticket.approvedHash) return 'skip';

    let automation: Automation;
    try {
      const folder = await this.deps.resolveFolder(ticket);
      automation = await this.deps.automations.create(
        buildSpareTimeAutomation(ticket, { provider: profile.provider, accountProfileId: profile.id }, folder));
    } catch (error) {
      logger.warn('A spare time job could not be set up', { errorName: errorName(error) });
      return 'skip';
    }
    // The row is written before the job is fired, so a crash between the two leaves a row the start-up sweep understands.
    const startedAt = this.deps.now();
    if (!store.markRunning(ticket.linearId, { automationId: automation.id, provider: profile.provider, accountProfileId: profile.id, startedAt })) {
      await this.removeAutomation(automation.id);
      return 'skip';
    }
    this.emit('changed');
    return this.fireJob(store, ticket, automation);
  }

  private async fireJob(store: SpareTimeTicketStore, ticket: SpareTimeTicket, automation: Automation): Promise<'started' | 'skip' | 'stop-all'> {
    const adopt = (run: AutomationRun): 'started' => {
      store.recordRun(ticket.linearId, { runId: run.id, ...(run.instanceId ? { instanceId: run.instanceId } : {}) }, this.deps.now());
      return 'started';
    };
    let outcome;
    try {
      outcome = await this.deps.automations.fire(automation.id, { trigger: 'providerRuntime', maxAttempts: 1, deliveryMode: 'silent' });
    } catch (error) {
      logger.warn('A spare time job failed to fire', { errorName: errorName(error) });
      // A run that did get going is left to be settled; deleting its automation would leave its session with no limits.
      const run = findRunOf(this.deps.automations, { runId: null, automationId: automation.id });
      if (run) return adopt(run);
      store.recordStoppedAttempt(ticket.linearId, START_FAILED_REASON, this.deps.now());
      await this.removeAutomation(automation.id);
      this.emit('changed');
      return 'stop-all';
    }
    if (outcome.status === 'started') return adopt(outcome.run);
    this.deps.automations.cancelPending(automation.id);
    await this.removeAutomation(automation.id);
    if (outcome.status === 'queued') {
      store.putBack(ticket.linearId, this.deps.now());
      this.held = HELD_WHILE_QUEUED;
    } else {
      store.recordStoppedAttempt(ticket.linearId, (outcome.reason || START_FAILED_REASON).slice(0, 300), this.deps.now());
    }
    this.emit('changed');
    return 'stop-all';
  }

  // ─── start-up and clean-up ─────────────────────────────────────────────────

  /**
   * Before the first pass: settle the jobs that were running when Harness last closed (a row whose automation never got a
   * run goes back, a run that ended is recorded once), then delete every tied automation that no row names. The ticket
   * table and the automation table are separate databases with no shared transaction, which is why the row is written
   * before the fire and why this sweep exists.
   */
  private async sweepAtStartup(): Promise<void> {
    const store = this.deps.store();
    if (!store) return;
    await settleRunningRows({
      store,
      automations: this.deps.automations,
      instances: this.deps.instances,
      readAnswer: (run) => this.deps.readAnswer(run),
      now: () => this.deps.now(),
      removeAutomation: (id) => this.removeAutomation(id),
      changed: () => this.emit('changed'),
    });
    const named = new Set(store.automationIdsInUse());
    for (const automation of await this.deps.automations.listTied()) {
      if (!named.has(automation.id)) await this.removeAutomation(automation.id);
    }
  }

  private async removeAutomation(automationId: string): Promise<void> {
    try {
      await this.deps.automations.remove(automationId);
      this.toDelete.delete(automationId);
    } catch (error) {
      this.toDelete.add(automationId);
      logger.warn('A spare time automation could not be deleted; it is tried again next pass', { errorName: errorName(error) });
    }
  }

  private async retryDeletes(): Promise<void> {
    for (const automationId of Array.from(this.toDelete)) await this.removeAutomation(automationId);
  }

  private emitIfStatusChanged(): void {
    const signature = JSON.stringify([this.accountStatuses(), this.noTicketStore]);
    if (signature === this.lastSignature) return;
    this.lastSignature = signature;
    this.emit('changed');
  }
}
