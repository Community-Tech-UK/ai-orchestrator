/**
 * Fakes for the spare-usage service tests: a clock, usage readings, accounts, the automation runner and store, sessions,
 * the pre-start check and the two admission gates, over a real in-memory ticket table. Nothing here touches Electron,
 * Linear or a real automation database.
 */
import Database from 'better-sqlite3';
import type { PlanQueueAccountRules, PlanQueueLinearTeam } from '@contracts/schemas/plan-queue';
import type { Automation, AutomationFireOutcome, AutomationRun, CreateAutomationInput } from '../../shared/types/automation.types';
import type { ProviderAccountProfile } from '../../shared/types/provider-account.types';
import type { ProviderQuotaSnapshot, ProviderQuotaWindow } from '../../shared/types/provider-quota.types';
import type { StartCheckResult } from './spare-time-confirm';
import type { SqliteDriver } from '../db/sqlite-driver';
import { runLoopMigrations } from '../orchestration/loop-schema';
import { SpareTimeTicketStore, type ConfirmedSpareTimeTicket } from './spare-time-ticket-store';
import { SpareUsageService } from './spare-usage-service';
import type { SpareUsageDependencies, SpareUsageSession } from './spare-usage-service-types';
import { accountKey } from './spare-usage-memory';

export const MIN = 60_000;
export const HOUR = 3_600_000;
/** "Now" when a test starts. */
export const T0 = Date.UTC(2026, 11, 8, 12, 0, 0);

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
}

/** A usage reading for one account (`accountId` null: the original sign-in's, which carries no account id). */
export function reading(provider: 'claude' | 'codex', accountId: string | null, options: ReadingOptions = {}): ProviderQuotaSnapshot {
  const { used = 10, hoursToReset = 20, fiveHour = 5, takenAt = T0, source = 'admin-api', ok = true, modelWeekly } = options;
  const reset = T0 + hoursToReset * HOUR;
  const windows = [windowOf(`${provider}.weekly`, used, reset)];
  if (fiveHour !== null) windows.push(windowOf(`${provider}.5h`, fiveHour, T0 + 3 * HOUR));
  if (modelWeekly !== undefined) windows.push(windowOf(`${provider}.weekly-opus`, modelWeekly, reset));
  return { provider, takenAt, source, ok, windows, ...(accountId ? { accountProfileId: accountId } : {}) };
}

export function profile(provider: 'claude' | 'codex', id: string, over: Partial<ProviderAccountProfile> = {}): ProviderAccountProfile {
  return {
    id, provider, label: `${provider} ${id}`, expectedIdentity: null, expectedAccountKey: null, planLabel: null, priority: 0,
    enabled: true, automationPolicy: 'allow-routed', isLegacy: id === 'legacy', useSpareUsage: true, createdAt: 0, updatedAt: 0, ...over,
  };
}

export function team(teamId: string, providers: string[], ownership: 'own' | 'client' = 'own'): PlanQueueLinearTeam {
  return { teamId, ownership, providers } as unknown as PlanQueueLinearTeam;
}

export function confirmedTicket(n: number, over: Partial<ConfirmedSpareTimeTicket> = {}): ConfirmedSpareTimeTicket {
  return {
    linearId: `lin-${n}`, identifier: `ORC-${n}`, address: `https://linear.app/x/issue/ORC-${n}`, teamId: 'team-own', projectId: null,
    priority: 0, title: `Ticket ${n}`, brief: `Brief ${n}`, hash: `hash-${n}`, at: T0 - 1000, ...over,
  };
}

export class Harness {
  now = T0;
  readonly db: SqliteDriver;
  readonly store: SpareTimeTicketStore;
  storeAvailable = true;

  // usage
  readonly snapshots = new Map<string, ProviderQuotaSnapshot>();
  readonly quotaListeners = new Set<(snapshot: ProviderQuotaSnapshot) => void>();
  readonly refreshes: Array<{ provider: string; accountProfileId: string }> = [];
  refreshImpl: () => Promise<unknown> = async () => null;

  // accounts and settings
  profiles: ProviderAccountProfile[] = [profile('claude', 'legacy')];
  paidCredits = false;
  rules: PlanQueueAccountRules = { never: [], last: [] };
  teams: PlanQueueLinearTeam[] = [team('team-own', ['claude', 'codex'])];

  // automations
  readonly automationsById = new Map<string, Automation>();
  readonly runs = new Map<string, AutomationRun>();
  readonly created: CreateAutomationInput[] = [];
  readonly removed: string[] = [];
  readonly fired: Array<{ automationId: string; options: unknown; rowState: string | null; rowRunId: string | null }> = [];
  readonly stopped: Array<{ runId: string; reason: string }> = [];
  readonly terminalListeners = new Set<() => void>();
  fireOutcome: 'started' | 'queued' | 'skipped' | 'throw' = 'started';
  removeFails = false;
  answers = new Map<string, string | null>();
  private nextId = 1;

  // sessions and checks
  readonly sessions = new Map<string, SpareUsageSession>();
  readonly stoppedSessions: string[] = [];
  readonly inputListeners = new Set<(event: { instanceId: string; autoContinuation: boolean }) => void>();
  readonly createdListeners = new Set<(instanceId: string) => void>();
  readonly stateListeners = new Set<(instanceId: string) => void>();
  readonly firstMessage = new Set<string>();
  readonly machineSessions = new Set<string>();
  checkResults = new Map<string, StartCheckResult | 'throw'>();
  readonly checked: Array<{ linearId: string; provider: string }> = [];
  admissionClosed: string | null = null;
  readonly foldersResolved: string[] = [];

  readonly deps: SpareUsageDependencies;
  readonly service: SpareUsageService;

  constructor() {
    this.db = new Database(':memory:') as unknown as SqliteDriver;
    runLoopMigrations(this.db);
    this.store = new SpareTimeTicketStore(this.db);
    this.deps = this.buildDependencies();
    this.service = new SpareUsageService(this.deps);
  }

  close(): void {
    this.service.shutdown();
    this.db.close();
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

  /** Confirms `count` tickets 1..count (none running). */
  confirm(...numbers: number[]): void {
    for (const n of numbers) this.store.confirm(confirmedTicket(n));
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

  /** The run of an automation, as the runner would hold it. */
  runOf(automationId: string): AutomationRun {
    return [...this.runs.values()].find((run) => run.automationId === automationId)!;
  }

  /** Ends a run the way the runner does, then announces it. */
  endRun(runId: string, status: AutomationRun['status'], error: string | null = null, extra: Partial<AutomationRun> = {}): void {
    const run = this.runs.get(runId)!;
    this.runs.set(runId, { ...run, status, error, finishedAt: this.now, ...extra });
    for (const listener of Array.from(this.terminalListeners)) listener();
  }

  /** Gives a started run its session, as the runner does a moment after the fire. */
  giveSession(runId: string, instanceId: string): void {
    const run = this.runs.get(runId)!;
    this.runs.set(runId, { ...run, instanceId });
  }

  // ── the fakes ──────────────────────────────────────────────────────────────

  private buildDependencies(): SpareUsageDependencies {
    return {
      now: () => this.now,
      store: () => (this.storeAvailable ? this.store : null),
      confirm: {
        checkBeforeStart: async (row, provider) => {
          this.checked.push({ linearId: row.linearId, provider });
          const result = this.checkResults.get(row.linearId) ?? { kind: 'ok' };
          if (result === 'throw') throw new Error('Linear read failed');
          return result;
        },
      },
      quota: {
        snapshot: (provider, accountProfileId) => this.snapshots.get(accountKey(provider, accountProfileId)) ?? null,
        refresh: (provider, accountProfileId) => { this.refreshes.push({ provider, accountProfileId }); return this.refreshImpl(); },
        onUpdated: (listener) => { this.quotaListeners.add(listener); return () => { this.quotaListeners.delete(listener); }; },
      },
      accounts: () => this.profiles,
      settings: { paidCreditsAllowed: () => this.paidCredits, accountRules: () => this.rules, teams: () => this.teams },
      automations: {
        create: async (input) => {
          this.created.push(input);
          const automation = { id: `auto-${this.nextId++}`, name: input.name, action: input.action, enabled: true, active: true } as unknown as Automation;
          this.automationsById.set(automation.id, automation);
          return automation;
        },
        get: async (id) => this.automationsById.get(id) ?? null,
        remove: async (id) => {
          if (this.removeFails) throw new Error('delete failed');
          this.removed.push(id);
          this.automationsById.delete(id);
          for (const run of Array.from(this.runs.values())) if (run.automationId === id) this.runs.delete(run.id);
        },
        listTied: async () => [...this.automationsById.values()].filter((automation) => Boolean(automation.action.accountProfileId)),
        runsOf: (automationId) => [...this.runs.values()].filter((run) => run.automationId === automationId),
        getRun: (runId) => this.runs.get(runId) ?? null,
        cancelPending: () => undefined,
        fire: async (automationId, options): Promise<AutomationFireOutcome> => {
          const row = this.store.runningRows().find((entry) => entry.automationId === automationId);
          this.fired.push({ automationId, options, rowState: row?.state ?? null, rowRunId: row?.runId ?? null });
          if (this.fireOutcome === 'throw') throw new Error('fire failed');
          if (this.fireOutcome === 'queued') return { status: 'queued', run: { id: 'run-queued' } as AutomationRun };
          if (this.fireOutcome === 'skipped') return { status: 'skipped', reason: 'This job is run by Harness' };
          const run = { id: `run-${this.nextId++}`, automationId, status: 'running', startedAt: this.now, createdAt: this.now, instanceId: null, error: null,
            outputSummary: null, outputFullRef: null, finishedAt: null } as unknown as AutomationRun;
          this.runs.set(run.id, run);
          return { status: 'started', run };
        },
        stopRun: (runId, reason) => {
          const run = this.runs.get(runId);
          if (!run || run.status !== 'running') return false;
          this.stopped.push({ runId, reason });
          this.endRun(runId, 'failed', reason);
          return true;
        },
        onRunTerminal: (listener) => { this.terminalListeners.add(listener); return () => { this.terminalListeners.delete(listener); }; },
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
      resolveFolder: async (ticket) => { this.foldersResolved.push(ticket.linearId); return `/tmp/spare/${ticket.identifier}`; },
      readAnswer: async (run) => this.answers.get(run.id) ?? null,
    };
  }
}
