/**
 * Fakes for the spare-usage service tests: a clock, usage readings, accounts, a queue read from Linear, Linear's tickets and
 * statuses, the Plan Queue's spare-time start and stop, sessions and the admission gates, over a real in-memory claim and
 * outbox table and the real outbox sender. Nothing here touches Electron, Linear or a real automation database.
 *
 * Linear is one place: a ticket's status lives in `linear.status`, so a move the sender makes is what the next queue read and
 * the next live read of the ticket see, and a person's move is `linear.status.set(...)`.
 */
import { DEFAULT_PLAN_QUEUE_CONFIG, type PlanQueueAccountRules, type PlanQueueLinearTeam } from '@contracts/schemas/plan-queue';
import type { Automation, AutomationRun } from '../../shared/types/automation.types';
import type { ProviderAccountProfile } from '../../shared/types/provider-account.types';
import type { ProviderQuotaSnapshot, ProviderQuotaWindow } from '../../shared/types/provider-quota.types';
import type { OpenTicketAskKind } from '../plan-queue/plan-queue-linear-ticket-store';
import type { SpareTimeRunInput } from '../plan-queue/plan-queue-spare-time-run';
import { ticketText } from '../plan-queue/plan-queue-ticket-round.test-helpers';
import type { LiveTicket, LiveTicketRead } from '../plan-queue/plan-queue-ticket-guard';
import type { PlanQueueItem, PlanQueueRun } from '../plan-queue/plan-queue.types';
import type { SqliteDriver } from '../db/sqlite-driver';
import { claimedComment } from './spare-time-comments';
import type { SpareTimeClaim, SpareTimeClaimStore } from './spare-time-claim-store';
import { SpareTimeOutboxSender } from './spare-time-outbox-sender';
import type { SpareTimeOutboxStore } from './spare-time-outbox-store';
import { FakeLinear, READY, STARTED, newLoopDb, newStores, ownTeam, LANDED, HAND_BACK } from './spare-time-outbox.test-helpers';
import type { SpareQueue, SpareQueueRow, SpareQueueTeam } from './spare-time-queue';
import { SpareUsageService } from './spare-usage-service';
import type { SpareTicketRecord, SpareUsageDependencies, SpareUsageSession } from './spare-usage-service-types';
import { accountKey } from './spare-usage-memory';

export { HAND_BACK, LANDED, READY, STARTED };
export const MIN = 60_000;
export const HOUR = 3_600_000;
/** "Now" when a test starts. */
export const T0 = Date.UTC(2026, 11, 8, 12, 0, 0);
export const FOLDER = '/work/project';

export function windowOf(id: string, usedPercent: number, resetsAt: number | null): ProviderQuotaWindow {
  return { kind: 'rolling-window', id, label: id, unit: 'percent', used: usedPercent, limit: 100, remaining: 100 - usedPercent, resetsAt };
}

export interface ReadingOptions {
  /** Percent of the week used. */
  used?: number;
  hoursToReset?: number;
  fiveHour?: number | null;
  takenAt?: number;
  source?: ProviderQuotaSnapshot['source'];
  ok?: boolean;
  /** A model-specific weekly window's percent used. */
  modelWeekly?: number;
  /** Whose model-specific weekly window it is: `<provider>.weekly-<name>`. */
  modelWeeklyName?: string;
}

/** A usage reading for one account (`accountId` null: the original sign-in's, which carries no account id). */
export function reading(provider: 'claude' | 'codex', accountId: string | null, options: ReadingOptions = {}): ProviderQuotaSnapshot {
  const { used = 10, hoursToReset = 20, fiveHour = 5, takenAt = T0, source = 'admin-api', ok = true, modelWeekly, modelWeeklyName = 'opus' } = options;
  const resetsAt = T0 + hoursToReset * HOUR;
  const windows = [windowOf(`${provider}.weekly`, used, resetsAt)];
  if (fiveHour !== null) windows.push(windowOf(`${provider}.5h`, fiveHour, T0 + 3 * HOUR));
  if (modelWeekly !== undefined) windows.push(windowOf(`${provider}.weekly-${modelWeeklyName}`, modelWeekly, resetsAt));
  return { provider, takenAt, source, ok, windows, ...(accountId ? { accountProfileId: accountId } : {}) };
}

export function profile(provider: 'claude' | 'codex', id: string, over: Partial<ProviderAccountProfile> = {}): ProviderAccountProfile {
  return {
    id, provider, label: `${provider} ${id}`, expectedIdentity: null, expectedAccountKey: null, planLabel: null, priority: 0,
    enabled: true, automationPolicy: 'allow-routed', isLegacy: id === 'legacy', useSpareUsage: true, createdAt: 0, updatedAt: 0, ...over,
  };
}

/** James's own team, ready status and all, that lets the given providers see its tickets. */
export function team(providers: string[] = ['claude', 'codex']): PlanQueueLinearTeam {
  return ownTeam({ providers: providers as PlanQueueLinearTeam['providers'] });
}

export interface TicketSpec {
  title: string;
  /** Anything that differs is a change to the ticket's text. */
  hash: string;
  teamId: string;
  projectId: string | null;
  /** 1 urgent to 4 low, 0 none. */
  priority: number;
  /** The folder its project is linked to; null: no linked folder. */
  folder: string | null;
  description: string;
}

export interface ApproveOptions extends Partial<TicketSpec> {
  /** Where the ticket is in Linear; the ready status unless a test says otherwise. */
  statusId?: string;
}

export class Harness {
  now = T0;
  readonly db: SqliteDriver;
  readonly claims: SpareTimeClaimStore;
  readonly outbox: SpareTimeOutboxStore;
  claimsAvailable = true;

  // usage
  readonly snapshots = new Map<string, ProviderQuotaSnapshot>();
  readonly quotaListeners = new Set<(snapshot: ProviderQuotaSnapshot) => void>();
  readonly refreshes: { provider: string; accountProfileId: string }[] = [];
  refreshImpl: () => Promise<unknown> = async () => null;

  // accounts and settings
  profiles: ProviderAccountProfile[] = [profile('claude', 'legacy')];
  paidCredits = false;
  /** The model a new session of each provider starts on (James's saved default). */
  workerModels: Record<string, string | undefined> = { claude: 'opus' };
  rules: PlanQueueAccountRules = { never: [], last: [] };
  teams: PlanQueueLinearTeam[] = [team()];

  // Linear: the queue, the tickets and their statuses
  readonly linear = new FakeLinear();
  readonly tickets = new Map<string, TicketSpec>();
  readonly queueReads: { refresh: boolean }[] = [];
  /** `read`, a held Linear, or a read that throws. */
  queueMode: 'read' | 'held' | 'throw' = 'read';
  heldReason = 'Linear is not connected.';
  /** How old a cached read is when it is not forced. Zero would mean every read is a fresh one. */
  cachedAgeMs = 10 * MIN;
  teamReady = true;
  teamReasons: string[] = [];
  /** When set, the queue shows exactly these rows whatever Linear says now (a read that is already out of date). */
  queueRows: SpareQueueRow[] | null = null;
  readonly ticketReads: string[] = [];
  readonly gone = new Set<string>();
  readonly ticketReadFails = new Set<string>();
  /** Tickets whose live read carries no status. */
  readonly statusUnknown = new Set<string>();
  readonly readFailureNotes: number[] = [];

  // the Plan Queue
  readonly started: SpareTimeRunInput[] = [];
  startRefusal: string | null = null;
  readonly stops: { runId: string; reason: string; claimStateAtStop: string | undefined }[] = [];
  readonly runs = new Map<string, PlanQueueRun>();
  readonly items = new Map<string, PlanQueueItem>();
  readonly records = new Map<string, SpareTicketRecord>();
  changeHandler: ((itemId: string, kind: OpenTicketAskKind) => void) | null = null;
  readonly planQueueListeners = new Set<() => void>();
  stopFails = false;
  private nextRun = 1;

  // leftover automations tied to an account
  readonly tied: Automation[] = [];
  readonly automationRuns = new Map<string, AutomationRun[]>();
  readonly removedAutomations: string[] = [];
  readonly stoppedAutomationRuns: { runId: string; reason: string }[] = [];
  removeFails = false;

  // sessions and gates
  readonly sessions = new Map<string, SpareUsageSession>();
  readonly stoppedSessions: string[] = [];
  readonly inputListeners = new Set<(event: { instanceId: string; autoContinuation: boolean }) => void>();
  readonly createdListeners = new Set<(instanceId: string) => void>();
  readonly stateListeners = new Set<(instanceId: string) => void>();
  readonly firstMessage = new Set<string>();
  readonly machineSessions = new Set<string>();
  admissionClosed: string | null = null;

  readonly sender: SpareTimeOutboxSender;
  deps: SpareUsageDependencies;
  service: SpareUsageService;

  constructor() {
    this.db = newLoopDb();
    ({ claims: this.claims, outbox: this.outbox } = newStores(this.db));
    this.sender = new SpareTimeOutboxSender({ store: this.outbox, ...this.linear.deps, readTeams: () => this.teams, now: () => this.now });
    this.deps = this.buildDependencies();
    this.service = new SpareUsageService(this.deps);
  }

  close(): void {
    this.service.shutdown();
    this.db.close();
  }

  /** Harness restarts: a new service over the same database, the same Linear and the same Plan Queue. */
  restart(): SpareUsageService {
    this.service.shutdown();
    this.service = new SpareUsageService(this.deps);
    return this.service;
  }

  // ── set-up helpers ─────────────────────────────────────────────────────────

  setReading(snapshot: ProviderQuotaSnapshot): void {
    this.snapshots.set(accountKey(snapshot.provider, snapshot.accountProfileId ?? 'legacy'), snapshot);
  }

  /** A reading arrives: stored, then announced as the usage service announces it. */
  emitReading(snapshot: ProviderQuotaSnapshot): void {
    this.setReading(snapshot);
    for (const listener of Array.from(this.quotaListeners)) listener(snapshot);
  }

  /** A fresh reading inside the window with room, for the original Claude sign-in. */
  roomyClaude(over: ReadingOptions = {}): void {
    this.emitReading(reading('claude', null, { used: 10, hoursToReset: 20, takenAt: this.now - 1 * MIN, ...over }));
  }

  /** The 30 minutes after Harness opens are over, so James's own use is the only thing that holds a start. */
  async open(): Promise<void> {
    await this.service.start();
    this.now += 31 * MIN;
  }

  advance(ms: number): void { this.now += ms; }

  /** A person moves tickets to the ready status in Linear: `ORC-<n>` in the linked project, in the order given. */
  approve(...numbers: number[]): void {
    for (const n of numbers) this.approveTicket(n);
  }

  approveTicket(n: number, over: ApproveOptions = {}): void {
    const { statusId = READY, ...spec } = over;
    this.tickets.set(`ORC-${n}`, {
      title: `Ticket ${n}`, hash: `hash-${n}`, teamId: 't-orc', projectId: 'p-1', priority: 3, folder: FOLDER, description: `Description ${n}`, ...spec,
    });
    this.linear.status.set(`ORC-${n}`, statusId);
  }

  /** The ticket's text is edited in Linear. */
  edit(n: number): void {
    const ticket = this.tickets.get(`ORC-${n}`)!;
    this.tickets.set(`ORC-${n}`, { ...ticket, hash: `${ticket.hash}-edited` });
  }

  /** One approved ticket, taken on the original Claude sign-in: the service is open, the account has room, one pass has run. */
  async startOneRun(): Promise<{ claimId: string; runId: string }> {
    this.approve(1);
    await this.open();
    this.roomyClaude();
    await this.service.pass();
    const claim = this.claimOf(1);
    if (claim.state !== 'running') throw new Error('The ticket was not taken.');
    return { claimId: claim.id, runId: claim.runId };
  }

  /** The claim a ticket has, whatever state it is in. */
  claimOf(n: number): SpareTimeClaim {
    return this.claims.latestForTicket(`lin-ORC-${n}`)!;
  }

  /** The whole outbox of a ticket as `op:state` strings, in order, for a short assertion. */
  rowsOf(n: number): string[] {
    return this.outbox.listForTicket(`lin-ORC-${n}`).map((row) => `${row.op}:${row.state}`);
  }

  /** A run ends. `landed` gives its item a commit and a report; the rest park it. */
  endRun(runId: string, how: 'landed' | 'parked', parkReason: PlanQueueItem['parkReason'] = 'round-limit'): void {
    const run = this.runs.get(runId)!;
    const item = [...this.items.values()].find((entry) => entry.runId === runId)!;
    this.items.set(item.id, how === 'landed'
      ? { ...item, state: 'landed', landedCommit: 'abc1234def', branchName: 'queue/orc-1-abc', workerReport: {
        summary: 'Added the export button.', asBuilt: 'Notes.', checksRun: [], followUps: [], deferredChecks: [
          { title: 'Click Export in the rebuilt app', steps: 'Open it.', expectedResult: 'A file downloads.', whyDeferred: 'Needs a restart.' }] } }
      : { ...item, state: 'parked', parkReason });
    this.runs.set(runId, { ...run, status: how === 'landed' ? 'completed' : 'running' });
    for (const listener of Array.from(this.planQueueListeners)) listener();
  }

  addSession(id: string, over: Partial<SpareUsageSession> = {}): SpareUsageSession {
    const session = { id, provider: 'claude', status: 'idle', accountProfileId: undefined, accountRouteOrigin: undefined, metadata: {}, parentId: null, ...over } as SpareUsageSession;
    this.sessions.set(id, session);
    return session;
  }

  /** A session changes status, as the manager announces it; `accountProfileId` is the account the pool has chosen by then. */
  changeState(id: string, status: SpareUsageSession['status'], accountProfileId?: string): void {
    const session = this.sessions.get(id)!;
    session.status = status;
    if (accountProfileId) session.accountProfileId = accountProfileId;
    for (const listener of Array.from(this.stateListeners)) listener(id);
  }

  // ── Linear as the queue and the service see it ─────────────────────────────

  /** The rows the queue shows right now, to pin (`queueRows`) so a later change in Linear is one the queue read has not seen. */
  snapshotRows(): SpareQueueRow[] { return this.queueRowsNow(); }

  /** The identifiers the queue lists right now. */
  queueRowsListed(): string[] { return this.queueRowsNow().map((row) => row.ticket.identifier); }

  private queueRowsNow(): SpareQueueRow[] {
    const entries = [...this.tickets.entries()].filter(([identifier]) => (this.linear.status.get(identifier) ?? READY) === READY);
    const rank = (priority: number) => (priority === 0 ? 5 : priority);
    const ordered = entries.sort(([a, x], [b, y]) => rank(x.priority) - rank(y.priority) || Number(a.slice(4)) - Number(b.slice(4)));
    let position = 0;
    const queued = ordered.filter(([, spec]) => spec.folder !== null);
    const noFolder = ordered.filter(([, spec]) => spec.folder === null);
    const row = ([identifier, spec]: [string, TicketSpec], verdict: SpareQueueRow['verdict']): SpareQueueRow => ({
      ticket: { identifier, linearId: `lin-${identifier}`, team: { id: spec.teamId, key: 'ORC' }, project: spec.projectId ? { id: spec.projectId, name: 'Website' } : null,
        priority: spec.priority, title: spec.title, folder: spec.folder, readySince: null },
      verdict,
    });
    return [
      ...queued.map((entry) => row(entry, { queued: true, position: (position += 1) })),
      ...noFolder.map((entry) => row(entry, { queued: false, code: 'no-folder', reason: 'This ticket\'s Linear project is not linked to a folder on the Plan Queue page.' })),
    ];
  }

  private readQueue(options: { refresh?: boolean } = {}): Promise<SpareQueue> {
    this.queueReads.push({ refresh: options.refresh === true });
    if (this.queueMode === 'throw') return Promise.reject(new Error('Linear could not be reached.'));
    if (this.queueMode === 'held') return Promise.resolve({ status: 'held', reason: this.heldReason });
    const teams: SpareQueueTeam[] = [{ teamId: 't-orc', teamKey: 'ORC', teamName: 'orchestrat0r', ready: this.teamReady, reasons: this.teamReady ? [] : this.teamReasons }];
    const rows = this.teamReady || this.queueRows ? (this.queueRows ?? this.queueRowsNow()) : [];
    return Promise.resolve({ status: 'read', rows, teams, readAt: this.now, ageMs: options.refresh ? 0 : this.cachedAgeMs });
  }

  private readTicket(identifier: string): Promise<LiveTicketRead> {
    this.ticketReads.push(identifier);
    if (this.linear.down || this.ticketReadFails.has(identifier)) return Promise.reject(new Error('Linear could not be reached.'));
    const spec = this.tickets.get(identifier);
    if (!spec || this.gone.has(identifier)) return Promise.resolve({ kind: 'gone' });
    const ticket: LiveTicket = {
      title: spec.title, address: `https://linear.example.test/issue/${identifier}`, text: ticketText(spec.description), hash: spec.hash, teamId: spec.teamId,
      projectId: spec.projectId, statusId: this.statusUnknown.has(identifier) ? null : this.linear.status.get(identifier) ?? READY, priority: spec.priority,
    };
    return Promise.resolve({ kind: 'ticket', ticket });
  }

  // ── the Plan Queue ─────────────────────────────────────────────────────────

  /** What `createSpareTimeRun` does for the service: a run, one job, the held text, and (in one transaction) the claim and its writes. */
  private startRun(input: SpareTimeRunInput): Promise<void> {
    if (this.startRefusal) return Promise.reject(new Error(this.startRefusal));
    const n = this.nextRun++;
    const runId = `run-${n}`;
    const itemId = `item-${n}`;
    this.claims.claimTicket({
      linearId: input.linearId, identifier: input.identifier, teamId: input.ticket.teamId, projectId: input.ticket.projectId!, priority: input.ticket.priority,
      provider: input.provider, accountProfileId: input.accountProfileId, runId, itemId, at: this.now,
    }, {
      readyStatusId: READY, startedStatusId: STARTED,
      comment: (ref) => claimedComment({ ref, accountLabel: input.claim.accountLabel }),
      fallbackComment: (ref) => claimedComment({ ref, accountLabel: input.claim.accountLabel, notMoved: true }),
    });
    this.started.push(input);
    this.runs.set(runId, {
      id: runId, parentInstanceId: 'spare-time', parentHistoryThreadId: null, kind: 'tickets', workspaceCwd: input.folder, status: 'running',
      config: DEFAULT_PLAN_QUEUE_CONFIG.tickets, relaxation: null, workerProvider: input.provider, workerModel: null, startedAt: this.now, endedAt: null,
    });
    this.items.set(itemId, {
      id: itemId, runId, sourceRef: `linear:${input.linearId}`, state: 'working', round: 0, erroredRounds: 0, landingRefusals: 0, baseConflicts: 0,
      branchName: `queue/${input.identifier.toLowerCase()}-abc`, worktreePath: null, baseCommit: null, checkpointCommit: null, verifiedMainCommit: null,
      landedCommit: null, workerInstanceId: null, verifierInstanceId: null, question: null, answer: null, parkReason: null, detail: null, verdict: null,
      createdAt: this.now, updatedAt: this.now,
    });
    this.records.set(itemId, { approvedHash: input.ticket.hash, approvedTitle: input.ticket.title, teamId: input.ticket.teamId, projectId: input.ticket.projectId! });
    return Promise.resolve();
  }

  private stopRun(runId: string, reason: string): Promise<void> {
    // The claim's state at the moment the run is stopped: the hand-back must already be recorded.
    this.stops.push({ runId, reason, claimStateAtStop: [...this.claims.list()].find((claim) => claim.runId === runId)?.state });
    if (this.stopFails) return Promise.reject(new Error('The run could not be stopped.'));
    const item = [...this.items.values()].find((entry) => entry.runId === runId);
    if (item) this.items.set(item.id, { ...item, state: 'parked', parkReason: 'cancelled' });
    return Promise.resolve();
  }

  // ── the fakes ──────────────────────────────────────────────────────────────

  private buildDependencies(): SpareUsageDependencies {
    return {
      now: () => this.now,
      claims: () => (this.claimsAvailable ? this.claims : null),
      queue: { read: (options) => this.readQueue(options) },
      linear: {
        readTicket: (identifier) => this.readTicket(identifier),
        noteReadFailure: () => { this.readFailureNotes.push(this.now); },
      },
      outbox: {
        sendDue: () => this.sender.sendDue(),
        openWrites: (linearId) => this.outbox.listForTicket(linearId)
          .filter((row) => row.state === 'pending' || row.state === 'sending').map((row) => ({ claimId: row.claimId, op: row.op })),
        gaveUpWrites: (linearId) => this.outbox.listForTicket(linearId)
          .filter((row) => row.state === 'dropped' && row.result === 'gave-up').map((row) => ({ claimId: row.claimId, op: row.op })),
      },
      planQueue: {
        startRun: (input) => this.startRun(input),
        stopRun: (runId, reason) => this.stopRun(runId, reason),
        getRun: (runId) => this.runs.get(runId),
        getItem: (itemId) => this.items.get(itemId),
        ticketRecord: (itemId) => this.records.get(itemId),
        onChanged: (listener) => { this.planQueueListeners.add(listener); return () => { this.planQueueListeners.delete(listener); }; },
        setChangeHandler: (handler) => { this.changeHandler = handler; },
      },
      quota: {
        snapshot: (provider, accountProfileId) => this.snapshots.get(accountKey(provider, accountProfileId)) ?? null,
        refresh: (provider, accountProfileId) => { this.refreshes.push({ provider, accountProfileId }); return this.refreshImpl(); },
        onUpdated: (listener) => { this.quotaListeners.add(listener); return () => { this.quotaListeners.delete(listener); }; },
      },
      accounts: () => this.profiles,
      settings: {
        paidCreditsAllowed: () => this.paidCredits,
        workerModel: (provider) => this.workerModels[provider],
        accountRules: () => this.rules,
        teams: () => this.teams,
        providerAllowed: (entry, provider) => entry?.providers.includes(provider as never) === true,
      },
      automations: {
        listTied: async () => [...this.tied],
        remove: async (id) => {
          if (this.removeFails) throw new Error('delete failed');
          this.removedAutomations.push(id);
          const at = this.tied.findIndex((automation) => automation.id === id);
          if (at >= 0) this.tied.splice(at, 1);
        },
        runsOf: (automationId) => this.automationRuns.get(automationId) ?? [],
        stopRun: (runId, reason) => { this.stoppedAutomationRuns.push({ runId, reason }); return true; },
      },
      instances: {
        get: (id) => this.sessions.get(id),
        all: () => [...this.sessions.values()],
        hasFirstMessage: (id) => this.firstMessage.has(id),
        stop: async (id) => { this.stoppedSessions.push(id); this.sessions.delete(id); },
        isMachineSession: (id) => this.machineSessions.has(id),
        onInputStarted: (listener) => { this.inputListeners.add(listener); return () => { this.inputListeners.delete(listener); }; },
        onCreated: (listener) => { this.createdListeners.add(listener); return () => { this.createdListeners.delete(listener); }; },
        onStateChanged: (listener) => { this.stateListeners.add(listener); return () => { this.stateListeners.delete(listener); }; },
      },
      admission: () => (this.admissionClosed ? { allowed: false, reason: this.admissionClosed } : { allowed: true }),
    };
  }
}
