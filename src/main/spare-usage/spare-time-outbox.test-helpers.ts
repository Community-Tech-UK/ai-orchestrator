/** Shared fixtures for the spare-time claim, outbox and sender tests: a database, team rules and a fake Linear. */
import Database from 'better-sqlite3';
import type { PlanQueueLinearTeam } from '@contracts/schemas/plan-queue';
import type { SqliteDriver } from '../db/sqlite-driver';
import { runLoopMigrations } from '../orchestration/loop-schema';
import { claimedComment, landedComment, setAsideComment } from './spare-time-comments';
import { SpareTimeClaimStore, type ClaimWrites, type NewSpareTimeClaim } from './spare-time-claim-store';
import type { SpareTimeOutboxSenderDependencies, SpareTimeTicketStatusRead } from './spare-time-outbox-sender';
import { SpareTimeOutboxStore } from './spare-time-outbox-store';

export const READY = 'st-ready';
export const STARTED = 'st-started';
export const LANDED = 'st-landed';
export const HAND_BACK = 'st-todo';
export const DONE = 'st-done';
export const SOMEWHERE_ELSE = 'st-backlog';

export function ownTeam(overrides: Partial<PlanQueueLinearTeam> = {}): PlanQueueLinearTeam {
  return {
    teamId: 't-orc', teamKey: 'ORC', teamName: 'orchestrat0r', ownership: 'own',
    startedStatus: { id: STARTED, name: 'In Progress', kind: 'started' },
    handBackStatus: { id: HAND_BACK, name: 'Todo', kind: 'unstarted' },
    landedStatus: { id: LANDED, name: 'Ready for QA/Test', kind: 'started' },
    doneStatus: { id: DONE, name: 'Done', kind: 'completed' },
    providers: [],
    readyStatus: { id: READY, name: 'Ready for Harness', kind: 'unstarted' },
    ...overrides,
  };
}

/** A client team has no done status and no ready status. */
export function clientTeam(): PlanQueueLinearTeam {
  const { readyStatus: _ready, ...own } = ownTeam({ teamId: 't-com', teamKey: 'COM', teamName: 'Community Tech' });
  return { ...own, ownership: 'client', doneStatus: null };
}

export function newLoopDb(): SqliteDriver {
  const db = new Database(':memory:') as unknown as SqliteDriver;
  runLoopMigrations(db);
  return db;
}

export function newStores(db: SqliteDriver): { outbox: SpareTimeOutboxStore; claims: SpareTimeClaimStore } {
  const outbox = new SpareTimeOutboxStore(db);
  return { outbox, claims: new SpareTimeClaimStore(db, outbox) };
}

export function claimInput(identifier: string, overrides: Partial<NewSpareTimeClaim> = {}): NewSpareTimeClaim {
  return {
    linearId: `lin-${identifier}`, identifier, teamId: 't-orc', projectId: 'p-1', priority: 2, provider: 'claude',
    accountProfileId: 'acct-1', runId: `run-${identifier}`, itemId: `item-${identifier}`, at: 1_000, ...overrides,
  };
}

export const claimWrites: ClaimWrites = {
  readyStatusId: READY,
  startedStatusId: STARTED,
  comment: (ref) => claimedComment({ ref, accountLabel: 'Claude (work)' }),
  fallbackComment: (ref) => claimedComment({ ref, accountLabel: 'Claude (work)', notMoved: true }),
};

export const landedWrites = {
  landedStatusId: LANDED,
  comment: (ref: string) => landedComment({ ref, projectRoot: '/work/p', summary: 'Added it.', commit: 'abc1234', branch: 'main', deferredChecks: [] }),
  fallbackComment: (ref: string) => landedComment({ ref, projectRoot: '/work/p', summary: 'Added it.', commit: 'abc1234', branch: 'main', deferredChecks: [], notMoved: true }),
};

export const handBackWrites = {
  handBackStatusId: HAND_BACK,
  comment: (ref: string) => setAsideComment({ ref, projectRoot: '/work/p', reason: 'The run was stopped.' }),
  fallbackComment: (ref: string) => setAsideComment({ ref, projectRoot: '/work/p', reason: 'The run was stopped.', notMoved: true }),
};

/** A clock the tests move by hand. */
export class TestClock {
  constructor(public ms = 1_000_000) {}
  now = (): number => this.ms;
  advance(ms: number): void { this.ms += ms; }
}

/**
 * Linear as the sender sees it. A write is applied to `status` and `comments`, and `applied` lists what actually changed, so
 * a test can tell "tried" from "done". `down` makes every call throw; `downFor` does it for some tickets only;
 * `applyThenThrow` makes the next write of that kind take effect and then throw, as a write whose answer cannot be parsed.
 */
export class FakeLinear {
  readonly status = new Map<string, string>();
  readonly comments = new Map<string, string[]>();
  readonly gone = new Set<string>();
  readonly downFor = new Set<string>();
  readonly applyThenThrow = new Set<'move' | 'comment'>();
  readonly applied: string[] = [];
  readonly calls: string[] = [];
  /** The state of the outbox row at the moment a write was made: what a crash at that point would have left. */
  readonly rowStateDuringWrite: string[] = [];
  down = false;
  /** Set by a test that wants to look at the outbox row while a write is being made. */
  watch: (() => string) | null = null;

  private guard(call: string, identifier: string): void {
    this.calls.push(`${call} ${identifier}`);
    if (this.down || this.downFor.has(identifier)) throw new Error('Linear could not be reached.');
  }

  readonly deps: Pick<SpareTimeOutboxSenderDependencies, 'readTicketStatus' | 'moveTicket' | 'postComment' | 'listComments'> = {
    readTicketStatus: async (identifier): Promise<SpareTimeTicketStatusRead> => {
      this.guard('read', identifier);
      if (this.gone.has(identifier)) return { kind: 'gone' };
      return { kind: 'status', statusId: this.status.get(identifier) ?? SOMEWHERE_ELSE };
    },
    moveTicket: async (identifier, statusId) => {
      this.guard('move', identifier);
      if (this.watch) this.rowStateDuringWrite.push(this.watch());
      this.status.set(identifier, statusId);
      this.applied.push(`move ${identifier} ${statusId}`);
      if (this.applyThenThrow.delete('move')) throw new Error('The answer could not be read.');
    },
    postComment: async (identifier, body) => {
      this.guard('comment', identifier);
      if (this.watch) this.rowStateDuringWrite.push(this.watch());
      this.comments.set(identifier, [...(this.comments.get(identifier) ?? []), body]);
      this.applied.push(`comment ${identifier}`);
      if (this.applyThenThrow.delete('comment')) throw new Error('The answer could not be read.');
    },
    listComments: async (identifier) => {
      this.guard('list', identifier);
      return (this.comments.get(identifier) ?? []).map((body) => ({ body }));
    },
  };

  count(prefix: string): number {
    return this.calls.filter((call) => call.startsWith(prefix)).length;
  }
}
