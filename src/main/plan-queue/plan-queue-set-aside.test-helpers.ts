/** A migrated queue database, a clock the test moves and stand-in sessions, for the Set aside follow-up's own specs. */
import Database from 'better-sqlite3';
import { DEFAULT_PLAN_QUEUE_CONFIG, type PlanQueueCapabilityGap } from '@contracts/schemas/plan-queue';
import type { InstanceStatus, InterruptOrigin } from '@contracts/types/instance-events';
import { SET_ASIDE_FOLDER_METADATA } from '../../shared/utils/plan-queue-set-aside-agent';
import type { SqliteDriver } from '../db/sqlite-driver';
import { runLoopMigrations } from '../orchestration/loop-schema';
import type { CapabilityRepair } from './plan-queue-capability-store';
import { PlanQueueSetAsideFollowUp, type SetAsideFollowUpDeps } from './plan-queue-set-aside-follow-up';
import { PlanQueueSetAsideScope } from './plan-queue-set-aside-scope';
import { newPlanQueueItem } from './plan-queue-state';
import { PlanQueueStore } from './plan-queue-store';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';

export const MINUTE = 60_000;
export const PASS_VERDICT = { verdict: 'PASS', findings: [], gatesRun: [], needJames: [], notChecked: [], documentComplete: true } as unknown as PlanQueueItem['verdict'];

export interface WorldSession { id: string; status: InstanceStatus; metadata?: Record<string, unknown>; historyThreadId?: string; createdAt: number; readyPromise?: Promise<void>; waitReason?: unknown }

export class SetAsideWorld {
  readonly db: SqliteDriver;
  readonly store: PlanQueueStore;
  now = 1_000_000;
  dispatching = true;
  /** How often the follow-up asked for another scheduler pass. */
  pumps = 0;
  readonly sessions = new Map<string, WorldSession>();
  readonly sent: { to: string; text: string }[] = [];
  readonly launched: { folder: string; jobs: string[]; note: string; id: string }[] = [];
  readonly authorised: { jobs: string[]; agent: string }[] = [];
  readonly withdrawn: string[][] = [];
  readonly resumed: string[] = [];
  readonly interrupted: string[] = [];
  /** Sessions in a turn that a person's typed message started, and when they typed it. */
  readonly personTurn = new Map<string, number>();
  /** Sessions with no turn to end yet, so an interrupt does nothing. */
  readonly refusesInterrupt = new Set<string>();
  readonly background = new Set<string>();
  /** Runs instead of the usual start, for a start that fails or hangs. */
  onLaunch: ((folder: string) => Promise<void>) | null = null;
  onSend: (() => Promise<void>) | null = null;
  onAuthorise: (() => Promise<void>) | null = null;
  onResumeRepair: (() => Promise<void>) | null = null;
  /** A sent message's turn begins only when the test says so, as on another computer. */
  turnsBeginLate = false;
  /** Settles when a launched session has been sent its first prompt. */
  ready: Promise<void> | undefined;
  followUp!: PlanQueueSetAsideFollowUp;
  scope!: PlanQueueSetAsideScope;
  private sequence = 0;

  constructor(db?: SqliteDriver) {
    this.db = db ?? new Database(':memory:') as unknown as SqliteDriver;
    this.db.exec('PRAGMA foreign_keys = ON');
    runLoopMigrations(this.db);
    this.store = new PlanQueueStore(this.db, () => this.now);
    this.boot();
  }

  /** What a restart of Harness leaves: the database and `kept` sessions, with nothing held in memory. */
  boot(kept: readonly string[] = [...this.sessions.keys()]): void {
    for (const id of [...this.sessions.keys()]) if (!kept.includes(id)) this.sessions.delete(id);
    const folderOf = (id: string): string | undefined => this.sessions.get(id)?.metadata?.[SET_ASIDE_FOLDER_METADATA] as string | undefined;
    const busy = (id: string): boolean => !['idle', 'ready', 'hibernated', 'superseded', 'failed', 'error', 'terminated'].includes(this.sessions.get(id)?.status ?? 'terminated');
    const deps: SetAsideFollowUpDeps = {
      store: this.store,
      agents: {
        folderOf, handing: () => undefined, mayHandle: (id, items) => folderOf(id) !== undefined || !items.some((item) => item.sourceKind === 'linear'),
        working: (folder) => [...this.sessions.keys()].find((id) => folderOf(id) === folder && busy(id)) ?? null,
        launch: async (folder, items, note = '') => {
          await this.onLaunch?.(folder);
          const id = this.addSession(folder, 'busy', this.ready ? { readyPromise: this.ready } : {}).id;
          this.launched.push({ folder, jobs: items.map((item) => item.id), note, id });
          return id;
        },
      },
      instances: {
        getInstance: (id: string) => this.sessions.get(id),
        getAllInstances: () => [...this.sessions.values()],
        sendInput: async (to: string, text: string) => {
          await this.onSend?.();
          this.sent.push({ to, text });
          if (!this.turnsBeginLate) this.status(to, 'busy');
        },
        interruptInstance: (id: string) => { this.interrupted.push(id); return !this.refusesInterrupt.has(id); },
      } as unknown as SetAsideFollowUpDeps['instances'],
      hasBackgroundWork: (id) => this.background.has(id),
      checkPersonTurn: (id) => this.personTurn.has(id) ? { ok: true, messageId: 'typed', typedAt: this.personTurn.get(id)! } : { ok: false, reason: 'latest-input-not-person' },
      authoriseRepairs: async (jobs, agent) => { await this.onAuthorise?.(); this.authorised.push({ jobs, agent }); },
      withdrawRepairAuthority: (jobs) => { this.withdrawn.push(jobs); },
      resumeRepair: async (itemId, allowed) => {
        if (!allowed()) return;
        await this.onResumeRepair?.();
        this.resumed.push(itemId);
        this.move(itemId, 'queued');
        // As `noteCapabilityControl` does when any repair's own job is resumed.
        this.store.capabilities.save({ ...this.store.capabilities.forRepairItem(itemId)!, state: 'running', furtherPrerequisite: undefined, prerequisite: undefined });
      },
      releaseRepair: (repair) => { this.store.capabilities.save({ ...this.store.capabilities.get(repair.id)!, heldForOwner: undefined, state: 'verifying-origin' }); },
      mayDispatch: () => this.dispatching,
      requestPump: () => { this.pumps += 1; }, wake: () => undefined, now: () => this.now,
    };
    this.followUp = new PlanQueueSetAsideFollowUp(deps);
    this.scope = new PlanQueueSetAsideScope({ store: this.store, followUp: this.followUp, folderOf, checkPersonTurn: deps.checkPersonTurn, now: () => this.now });
    this.followUp.recover();
  }

  addSession(folder: string, status: InstanceStatus, extra: Partial<WorldSession> = {}): WorldSession {
    this.sequence += 1;
    const id = `agent-${this.sequence}`;
    const session: WorldSession = { id, status, metadata: { [SET_ASIDE_FOLDER_METADATA]: folder }, historyThreadId: `thread-${id}`, createdAt: this.now, ...extra };
    this.sessions.set(session.id, session);
    return session;
  }

  status(id: string, status: InstanceStatus): void {
    this.sessions.get(id)!.status = status;
    this.followUp.noteInstance(id, status);
  }

  /** Someone or something ends the session's turn; the origin of a person's Stop unless told otherwise. */
  interrupt(id: string, origin: InterruptOrigin = 'renderer-ipc', status: InstanceStatus = 'interrupting'): void {
    this.followUp.noteInterrupt(id, origin);
    this.status(id, status);
  }

  run(id: string, folder: string, patch: Partial<PlanQueueRun> = {}): string {
    this.store.upsertRun({ id, parentInstanceId: 'parent', parentHistoryThreadId: null, kind: 'plans', workspaceCwd: folder, status: 'running',
      config: { ...DEFAULT_PLAN_QUEUE_CONFIG.plans, baseBranch: 'main' }, relaxation: null, workerProvider: null, workerModel: null, startedAt: this.now, endedAt: null, ...patch });
    this.followUp.noteRun(id);
    return id;
  }

  /** James cancels the run; its set-aside jobs stay where they are. */
  cancelRun(id: string): void {
    this.now += 1;
    this.store.upsertRun({ ...this.store.getRun(id)!, status: 'cancelled', endedAt: this.now });
    this.followUp.noteRun(id);
  }

  /** A job of the run, already set aside unless told otherwise. */
  job(id: string, runId: string, patch: Partial<PlanQueueItem> = {}): string {
    this.now += 1;
    const folder = this.store.getRun(runId)!.workspaceCwd;
    const item = newPlanQueueItem(id, runId, `${folder}/docs/plans/${id}_plan.md`, this.now, { state: 'parked', parkReason: 'round-limit', detail: 'Its checks failed.', ...patch });
    this.store.upsertItem(item);
    this.followUp.noteRun(runId);
    return id;
  }

  /** The job changes state as the queue would save it, with the note to the follow-up. */
  move(id: string, state: PlanQueueItem['state'], patch: Partial<PlanQueueItem> = {}): void {
    this.now += 1;
    const item = this.store.getItem(id)!;
    this.store.upsertItem({ ...item, state, updatedAt: this.now, ...(state === 'parked' ? {} : { parkReason: null }), ...patch });
    this.followUp.noteRun(item.runId);
  }

  discard(id: string, by = 'James'): void {
    this.store.upsertItem({ ...this.store.getItem(id)!, discardedAt: this.now, discardedBy: by });
    this.followUp.noteRun(this.store.getItem(id)!.runId);
  }

  /** A repair these jobs' checks wait on, with its own job when `job` names one. */
  repair(key: string, origins: readonly string[], patch: Partial<Omit<CapabilityRepair, 'gap'>> & { job?: string; gap?: Partial<PlanQueueCapabilityGap> } = {}): string {
    const { job, gap: change, ...rest } = patch;
    const gap: PlanQueueCapabilityGap = { capabilityKey: key, check: `Check ${key}`, requiredAction: `Build ${key}`, platform: 'macos', provider: 'codex', classification: 'capability',
      attempts: [{ operation: 'Looked for it', observedAt: 1, result: 'It is missing.' }], alternative: 'None is allowed.', expectedResult: 'The check runs.', implementation: 'Add it with tests.', ...change };
    let id = '';
    for (const itemId of origins) {
      const run = this.store.getRun(this.store.getItem(itemId)!.runId)!;
      id = this.store.capabilities.attach({ repository: run.workspaceCwd, sourceRunId: run.id, itemId, gap, config: run.config, accountRules: { never: [], last: [] },
        planDirectory: `${run.workspaceCwd}/docs/plans`, reportedBy: { instanceId: 'worker', role: 'worker', round: 0, at: this.now } }).id;
    }
    const saved = this.store.capabilities.get(id)!;
    this.store.capabilities.save({ ...saved, state: 'planned', ...(job ? { state: 'running' as const, repairItemId: job, repairRunId: this.store.getItem(job)!.runId } : {}), ...rest });
    return id;
  }

  /** One scheduler pass, with everything it started settled. */
  async pass(minutes = 0): Promise<void> {
    this.now += minutes * MINUTE;
    this.followUp.reconcile(this.now);
    await this.settle();
  }

  async settle(): Promise<void> { for (let i = 0; i < 25; i += 1) await Promise.resolve(); }

  progress(folder: string) {
    const found = this.followUp.list().find((project) => project.ok ? project.progress.workspaceCwd === folder : project.workspaceCwd === folder);
    if (!found?.ok) throw new Error(`No progress for ${folder}`);
    return found.progress;
  }

  row(folder: string, itemId: string) { return this.progress(folder).jobs.find((job) => job.itemId === itemId)!; }
}
