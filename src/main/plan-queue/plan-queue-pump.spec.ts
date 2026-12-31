import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG, PlanQueueItemDtoSchema, type PlanQueueItemState } from '@contracts/schemas/plan-queue';
import { ChecklistTurns } from './plan-queue-checklist-turns';
import { pumpPlanQueue } from './plan-queue-pump';
import { requeueResumed } from './plan-queue-resume-base';
import { newPlanQueueItem, PLAN_CHANGED_HOLD_PREFIX } from './plan-queue-state';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';
import { PlanQueueStore } from './plan-queue-store';
import { createSqliteWasmDatabase, initSqliteWasm } from '../db/sqlite-wasm-driver';
import { runLoopMigrations } from '../orchestration/loop-schema';
import { getWorkAdmission, WorkAdmission } from '../work-admission/work-admission';
import { PlanQueueSlotWaits } from './plan-queue-timings';
import { itemStages } from './plan-queue-item-stage';
import { planQueueStageLine } from '../../shared/utils/plan-queue-stage-text';

// Work admission reads the real load average on the light levels; keep this Mac's load out of the result.
const machine = vi.hoisted(() => ({ load: 0 }));
vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>();
  const loadavg = () => [machine.load, machine.load, machine.load];
  return { ...actual, default: { ...actual, loadavg }, loadavg };
});
// Folders whose whole checklist can only go to a test Mac, as Lantern HQ's does.
const { macProjects } = vi.hoisted(() => ({ macProjects: new Set<string>() }));
vi.mock('./plan-queue-gate-receipts', async (importOriginal) => ({
  ...await importOriginal<typeof import('./plan-queue-gate-receipts')>(), hasProjectChecklist: (root: string) => macProjects.has(root),
}));
// Reasons a work source gives, by run or job id. None unless a test sets one.
const { sourceReasons, itemHolds } = vi.hoisted(() => ({ sourceReasons: new Map<string, string>(), itemHolds: new Set<string>() }));
vi.mock('./plan-queue-work-sources', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./plan-queue-work-sources')>();
  return { ...actual, workSourceForRun: (run: PlanQueueRun) => ({ ...actual.workSourceForRun(run),
    reasonToHold: () => sourceReasons.get(run.id) ?? null,
    itemHold: (item: PlanQueueItem) => itemHolds.has(item.id) ? { note: 'Waiting for an answer', setAside: false } : null }) };
});
afterEach(() => { machine.load = 0; sourceReasons.clear(); itemHolds.clear(); });
beforeAll(() => initSqliteWasm());
afterEach(() => WorkAdmission._resetForTesting());
function busyHere(id: string): ChecklistTurns { const turns = new ChecklistTurns(); turns.take(id, { kind: 'default' }); return turns; }
describe('Plan Queue admission wiring', () => {
  it('keeps workers, checks and triage waiting during Hold and starts them on Release', async () => {
    const root = mkdtempSync(join(tmpdir(), 'queue-admission-'));
    try {
      const document = join(root, 'work_plan.md'); writeFileSync(document, '# Work');
      const run: PlanQueueRun = { id: 'run', parentInstanceId: 'chat', parentHistoryThreadId: null,
        kind: 'plans', workspaceCwd: root, status: 'running', config: DEFAULT_PLAN_QUEUE_CONFIG.plans,
        relaxation: null, workerProvider: null, workerModel: null, startedAt: 1, endedAt: null };
      const worker = newPlanQueueItem('worker', 'run', document, 1, { state: 'queued' });
      const check = newPlanQueueItem('check', 'run', document, 2, { state: 'awaiting-slot' });
      const items = [worker, check];
      const starts: string[] = [];
      const host: Parameters<typeof pumpPlanQueue>[0] = {
        store: { listActiveRuns: () => [run], listAutomaticLandingsInEndedRuns: () => [], listItems: () => items, listItemsWithKeptFolders: () => [], waits: { blocked: () => undefined, explain: () => false, started: () => undefined, prune: () => undefined, paused: () => undefined, waitingSince: () => undefined, inLineSince: (item: { updatedAt: number }) => item.updatedAt } } as unknown as PlanQueueStore,
        flow: { startItem: async item => { starts.push(item.id); }, startVerification: async item => { starts.push(item.id); }, isWaitingForUsage: () => false, isClaimed: () => false, recheckLandingWait: async () => undefined, keptFolders: { retryDue: () => undefined }, breaker: { canStart: () => true, started: () => undefined } as never, discardedRefs: { sweepDue: () => undefined }, recoveryCopies: { sweepDue: () => undefined }, landingRetries: { retryDue: async () => undefined }, checklistTurns: new ChecklistTurns(), finishLandingCleanup: async () => undefined },
        triage: { isStopping: () => false, maybeStart: () => { starts.push('triage'); } },
        getRun: () => run, getItem: id => items.find(item => item.id === id)!,
        transition: (item, state, patch) => Object.assign(item, patch, { state }),
        notifyParent: () => undefined, resolveRunParent: () => 'chat',
        loadAverage: () => [0, 0, 0], queueFolderLimit: () => 0, followParent: value => value,
        isShuttingDown: () => false, isControlling: () => false,
        finishRun: () => { throw new Error('The active run must not finish'); },
        logItemError: (_item, error) => { throw error; }, announceRun: () => undefined,
      };
      getWorkAdmission().setGlobalPhase('holding');
      await pumpPlanQueue(host);
      expect(starts).toEqual([]);
      expect(items.map(item => item.state)).toEqual(['queued', 'awaiting-slot']);
      getWorkAdmission().setGlobalPhase('none');
      await pumpPlanQueue(host);
      expect(starts).toEqual(['triage', 'worker', 'check']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  describe('one checklist at a time on this Mac', () => {
    const roots: string[] = [];
    afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
    function pumpOf(runs: PlanQueueRun[], items: ReturnType<typeof newPlanQueueItem>[], turns = new ChecklistTurns()) {
      const starts: string[] = [];
      const host = {
        store: { listActiveRuns: () => runs, listAutomaticLandingsInEndedRuns: () => [], listItems: (id: string) => items.filter(item => item.runId === id), listItemsWithKeptFolders: () => [],
          listFoldersWithDiscardedItems: () => [], waits: { blocked: () => undefined, explain: () => false, started: () => undefined, prune: () => undefined, paused: () => undefined, waitingSince: () => undefined, inLineSince: (item: { updatedAt: number }) => item.updatedAt } },
        flow: { startItem: async () => undefined, isWaitingForUsage: () => false, isClaimed: () => false, keptFolders: { retryDue: () => undefined },
          breaker: { canStart: () => true, started: () => undefined } as never, discardedRefs: { sweepDue: () => undefined }, recoveryCopies: { sweepDue: () => undefined }, landingRetries: { retryDue: async () => undefined }, checklistTurns: turns,
          startVerification: async (item: { id: string; runId: string }) => {
            starts.push(item.id);
            if (runs.find(run => run.id === item.runId)!.config.verifierGates.length) turns.take(item.id, { kind: 'default' });
          } },
        triage: null, getRun: (id: string) => runs.find(run => run.id === id)!, getItem: (id: string) => items.find(item => item.id === id)!,
        transition: (item: object, state: string, patch: object) => Object.assign(item, patch, { state }),
        notifyParent: () => undefined, resolveRunParent: () => 'chat', loadAverage: () => [0, 0, 0], queueFolderLimit: () => 0, followParent: (value: PlanQueueRun) => value,
        isShuttingDown: () => false, isControlling: () => false, finishRun: () => undefined,
        logItemError: (_item: unknown, error: unknown) => { throw error; }, announceRun: () => undefined,
      } as unknown as Parameters<typeof pumpPlanQueue>[0];
      return { host, starts };
    }
    function runIn(id: string, gates: string[], startedAt: number) {
      const root = mkdtempSync(join(tmpdir(), `queue-turn-${id}-`)); roots.push(root);
      const document = join(root, 'work_plan.md'); writeFileSync(document, '# Work');
      const run: PlanQueueRun = { id, parentInstanceId: 'chat', parentHistoryThreadId: null, kind: 'plans', workspaceCwd: root, status: 'running',
        config: { ...DEFAULT_PLAN_QUEUE_CONFIG.plans, verifierGates: gates }, relaxation: null, workerProvider: null, workerModel: null, startedAt, endedAt: null };
      return { run, document };
    }

    it('starts one across all folders, and the next only when the turn is free', async () => {
      const a = runIn('a', ['check'], 1);
      const b = runIn('b', ['check'], 2);
      const items = [newPlanQueueItem('first', 'a', a.document, 1, { state: 'awaiting-slot' }), newPlanQueueItem('second', 'b', b.document, 2, { state: 'awaiting-slot' })];
      const turns = new ChecklistTurns();
      const { host, starts } = pumpOf([a.run, b.run], items, turns);
      await pumpPlanQueue(host);
      expect(starts).toEqual(['first']);
      items[0].state = 'verifying';
      await pumpPlanQueue(host);
      expect(starts).toEqual(['first']);
      turns.end('first', turns.start('first'));
      await pumpPlanQueue(host);
      expect(starts).toEqual(['first', 'second']);
    });

    it('gives the turn to the job that has waited longest, not to the oldest run', async () => {
      const older = runIn('older', ['check'], 1);
      const newer = runIn('newer', ['check'], 2);
      const items = [newPlanQueueItem('fresh', 'older', older.document, 1, { state: 'awaiting-slot', updatedAt: 900 }),
        newPlanQueueItem('patient', 'newer', newer.document, 2, { state: 'awaiting-slot', updatedAt: 100 })];
      const { host, starts } = pumpOf([older.run, newer.run], items);
      await pumpPlanQueue(host);
      expect(starts).toEqual(['patient']);
    });

    it('gives the turn to a repair before a job that has waited longer, and then goes by the wait', async () => {
      const ordinary = runIn('ordinary', ['check'], 1);
      const repair = runIn('repair', ['check'], 2);
      repair.run.config.capabilityRepairId = 'repair-1';
      const items = [newPlanQueueItem('patient', 'ordinary', ordinary.document, 1, { state: 'awaiting-slot', updatedAt: 100 }),
        newPlanQueueItem('fresh repair', 'repair', repair.document, 2, { state: 'awaiting-slot', updatedAt: 900 }),
        newPlanQueueItem('older repair', 'repair', repair.document, 3, { state: 'awaiting-slot', updatedAt: 500 })];
      const turns = new ChecklistTurns();
      const { host, starts } = pumpOf([ordinary.run, repair.run], items, turns);
      for (const id of ['older repair', 'fresh repair', 'patient']) {
        await pumpPlanQueue(host);
        expect(starts.at(-1)).toBe(id);
        items.find(item => item.id === id)!.state = 'landed';
        turns.end(id, turns.start(id));
      }
    });

    it('starts a checklist that can only use a test Mac before a repair and a longer wait, which can use the PC', async () => {
      const harness = runIn('harness', ['check'], 1);
      const repair = runIn('repair', ['check'], 2);
      repair.run.config.capabilityRepairId = 'repair-1';
      const lantern = runIn('lantern', ['check'], 3);
      macProjects.add(lantern.run.workspaceCwd);
      const items = [newPlanQueueItem('patient', 'harness', harness.document, 1, { state: 'awaiting-slot', updatedAt: 100 }),
        newPlanQueueItem('repair', 'repair', repair.document, 2, { state: 'awaiting-slot', updatedAt: 200 }),
        newPlanQueueItem('needs a Mac', 'lantern', lantern.document, 3, { state: 'awaiting-slot', updatedAt: 900 })];
      const { host, starts } = pumpOf([harness.run, repair.run, lantern.run], items);
      const free = { mac: 1, pc: 1 };
      const sent: string[] = [];
      // The Mac is first in the saved order, so Harness's would take it.
      Object.assign(host, { remote: { places: () => undefined, strictPlacement: () => false, learnProject: async () => undefined,
        checkPlacement: (item: { id: string }, _run: unknown, _commands: unknown, turns?: unknown) => {
          const nodeName = (item.id === 'needs a Mac' ? ['mac'] as const : ['mac', 'pc'] as const).find(name => free[name]);
          if (!nodeName) return { kind: 'wait', reason: 'Waiting for other checks to finish.', full: true };
          if (turns instanceof ChecklistTurns) { free[nodeName] -= 1; sent.push(`${item.id} on ${nodeName}`); }
          return { kind: 'there', nodeName };
        } } });
      await pumpPlanQueue(host);
      expect(starts).toEqual(['needs a Mac', 'repair']);
      expect(sent).toEqual(['needs a Mac on mac', 'repair on pc']);
    });

    it('goes by how long a job has really waited, because routine saves move its last-updated time', async () => {
      const a = runIn('a', ['check'], 1);
      const items = [newPlanQueueItem('bumped', 'a', a.document, 1, { state: 'awaiting-slot', updatedAt: 900 }),
        newPlanQueueItem('later', 'a', a.document, 2, { state: 'awaiting-slot', updatedAt: 500 })];
      const { host, starts } = pumpOf([a.run], items);
      Object.assign(host.store.waits, { inLineSince: (item: { id: string; updatedAt: number }) => item.id === 'bumped' ? 100 : item.updatedAt });
      await pumpPlanQueue(host);
      expect(starts).toEqual(['bumped']);
    });

    it('leaves a run alone when a Pause or Cancel began while the pass was running', async () => {
      const a = runIn('a', ['check'], 1);
      const items = [newPlanQueueItem('one', 'a', a.document, 1, { state: 'awaiting-slot' })];
      const { host, starts } = pumpOf([a.run], items);
      let asked = 0;
      host.isControlling = () => { asked += 1; return asked > 1; };
      await pumpPlanQueue(host);
      expect(starts).toEqual([]);
    });

    it('lets a run with no checklist start while a turn is held', async () => {
      const gated = runIn('gated', ['check'], 1);
      const plain = runIn('plain', [], 2);
      const items = [newPlanQueueItem('waits', 'gated', gated.document, 1, { state: 'awaiting-slot' }), newPlanQueueItem('free', 'plain', plain.document, 2, { state: 'awaiting-slot' })];
      const { host, starts } = pumpOf([gated.run, plain.run], items, busyHere('someone-else'));
      await pumpPlanQueue(host);
      expect(starts).toEqual(['free']);
    });

    it('starts nothing on a held run, including triage, until a trial is due, and then only one', async () => {
      const a = runIn('a', [], 1);
      a.run.holdReason = 'No new work is starting';
      const items = [newPlanQueueItem('queued-1', 'a', a.document, 1, { state: 'queued' }), newPlanQueueItem('queued-2', 'a', a.document, 2, { state: 'queued' }),
        newPlanQueueItem('check-1', 'a', a.document, 3, { state: 'awaiting-slot' })];
      const { host, starts } = pumpOf([a.run], items);
      let trials = 0;
      const started = vi.fn();
      Object.assign(host.flow, { startItem: async (item: { id: string }) => { starts.push(item.id); },
        breaker: { canStart: () => trials > 0, started: () => { trials -= 1; started(); } } });
      await pumpPlanQueue(host);
      expect(starts).toEqual([]);
      trials = 1;
      await pumpPlanQueue(host);
      expect(starts).toHaveLength(1);
      expect(started).toHaveBeenCalledTimes(1);
    });

    it('starts no triage on a held run until a trial is due, because triage is how the October outage spread', async () => {
      const a = runIn('a', [], 1);
      a.run.holdReason = 'No new work is starting';
      const items = [newPlanQueueItem('undecided', 'a', a.document, 1, { state: 'discovered' })];
      const { host } = pumpOf([a.run], items);
      const maybeStart = vi.fn();
      let due = false;
      Object.assign(host, { triage: { isStopping: () => false, maybeStart } });
      Object.assign(host.flow, { breaker: { canStart: () => due, started: () => undefined } });
      await pumpPlanQueue(host);
      expect(maybeStart).not.toHaveBeenCalled();
      due = true;
      await pumpPlanQueue(host);
      expect(maybeStart).toHaveBeenCalledTimes(1);
    });

    it('applies at the highest workload too', async () => {
      getWorkAdmission().setWorkloadLevel(5);
      const a = runIn('a', ['check'], 1);
      const items = [newPlanQueueItem('one', 'a', a.document, 1, { state: 'awaiting-slot' }), newPlanQueueItem('two', 'a', a.document, 2, { state: 'awaiting-slot' })];
      const { host, starts } = pumpOf([a.run], items);
      await pumpPlanQueue(host);
      expect(starts).toEqual(['one']);
    });
  });

  describe('work folders across runs', () => {
    const roots: string[] = [];
    afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
    type Row = PlanQueueItemState | `held ${PlanQueueItemState}`;
    // `landing waiting` is a landing that waits for uncommitted edits in the main folder.
    function setUp(limit: number, layout: Record<string, (Row | 'landing waiting')[]>, options: { paused?: string[]; endedLandings?: number; waits?: PlanQueueSlotWaits } = {}) {
      const runs: PlanQueueRun[] = Object.keys(layout).map((id, index) => {
        const root = mkdtempSync(join(tmpdir(), `queue-folders-${id}-`)); roots.push(root);
        return { id, parentInstanceId: 'chat', parentHistoryThreadId: null, kind: 'plans', workspaceCwd: root, status: options.paused?.includes(id) ? 'paused' : 'running',
          config: { ...DEFAULT_PLAN_QUEUE_CONFIG.plans, workerSlots: 8 }, relaxation: null, workerProvider: null, workerModel: null, startedAt: index, endedAt: null };
      });
      const items = runs.flatMap(run => layout[run.id].map((row, n) => {
        const document = join(run.workspaceCwd, `${n}_plan.md`); writeFileSync(document, '# Work');
        const state = row.replace('held ', '').replace(' waiting', '') as PlanQueueItemState;
        // A paused run holds its jobs: as queued rows, or as awaiting-slot once their work was done.
        return newPlanQueueItem(`${run.id}-${n}`, run.id, document, n,
          { state, heldAt: row.startsWith('held ') ? 1 : null, landingWaitPaths: row === 'landing waiting' ? ['src/a.ts'] : [] });
      }));
      const starts: string[] = [];
      const waits = new Map<string, string>();
      const host = {
        store: { listActiveRuns: () => runs, listAutomaticLandingsInEndedRuns: () => Array.from({ length: options.endedLandings ?? 0 }), listItems: (id: string) => items.filter(item => item.runId === id),
          listItemsWithKeptFolders: () => [], listFoldersWithDiscardedItems: () => [],
          upsertItem: (saved: PlanQueueItem) => { Object.assign(items.find(row => row.id === saved.id)!, saved); },
          waits: options.waits ?? { blocked: () => undefined, explain: (id: string, why: string) => { waits.set(id, why); return false; }, started: () => undefined, prune: () => undefined, paused: () => undefined, waitingSince: () => undefined, inLineSince: (item: { updatedAt: number }) => item.updatedAt } },
        // As in the real flow, a held job keeps `heldAt` until its session spawns, minutes after it starts.
        flow: { startItem: async (item: { id: string }) => { starts.push(item.id); Object.assign(items.find(row => row.id === item.id)!, { state: 'preparing' }); },
          startVerification: async (item: { id: string }) => { starts.push(`check ${item.id}`); Object.assign(items.find(row => row.id === item.id)!, { state: 'verifying' }); },
          isWaitingForUsage: () => false, isClaimed: () => false,
          recheckLandingWait: async () => undefined, keptFolders: { retryDue: () => undefined }, breaker: { canStart: () => true, started: () => undefined },
          discardedRefs: { sweepDue: () => undefined }, recoveryCopies: { sweepDue: () => undefined }, landingRetries: { retryDue: async () => undefined }, checklistTurns: new ChecklistTurns(), finishLandingCleanup: async () => undefined },
        triage: null, getRun: (id: string) => runs.find(run => run.id === id)!, getItem: (id: string) => items.find(item => item.id === id)!,
        transition: (item: object, state: string, patch: object) => Object.assign(item, patch, { state }),
        notifyParent: () => undefined, resolveRunParent: () => 'chat', loadAverage: () => [0, 0, 0], queueFolderLimit: () => limit,
        followParent: (value: PlanQueueRun) => value, isShuttingDown: () => false, isControlling: () => false, finishRun: () => undefined,
        logItemError: (_item: unknown, error: unknown) => { throw error; }, announceRun: () => undefined,
      } as unknown as Parameters<typeof pumpPlanQueue>[0];
      return { host, starts, items, waits, runs };
    }

    it('sweeps old recovery copies from the folders of queued documents, but not while shutting down', async () => {
      const { host } = setUp(4, { a: ['queued'] });
      const swept: string[][] = [];
      Object.assign(host.store, { listDocumentFolders: () => ['/repo/docs/plans'] });
      Object.assign(host.flow, { recoveryCopies: { sweepDue: (folders: () => readonly string[]) => { swept.push([...folders()]); } } });
      await pumpPlanQueue(host);
      expect(swept).toEqual([['/repo/docs/plans']]);
      Object.assign(host, { isShuttingDown: () => true });
      await pumpPlanQueue(host);
      expect(swept).toHaveLength(1);
    });

    it('keeps two runs together within the limit, and a job that cannot start waits for a free folder', async () => {
      const { host, starts } = setUp(4, { a: ['working', 'verifying', 'queued', 'queued'], b: ['landing', 'queued', 'queued'] });
      await pumpPlanQueue(host);
      expect(starts).toEqual(['a-2']);
      await pumpPlanQueue(host);
      expect(starts).toEqual(['a-2']);
    });

    it('gives a free folder to a repair, or to what a repair needs first, before older ordinary work', async () => {
      const { host, starts, runs } = setUp(2, { ordinary: ['working', 'queued'], repair: ['queued'] });
      runs[1].config.capabilityRepairId = 'repair-1';
      await pumpPlanQueue(host);
      expect(starts).toEqual(['repair-0']);
      const needed = setUp(2, { ordinary: ['working', 'queued'], prerequisite: ['queued'] });
      needed.runs[1].config.correctsRepairId = 'repair-1';
      await pumpPlanQueue(needed.host);
      expect(needed.starts).toEqual(['prerequisite-0']);
    });

    it('tells a queued job why it waits, with the folders in use, and the note follows the count', async () => {
      const { host, starts, items } = setUp(3, { a: ['working', 'working', 'queued', 'queued'] });
      await pumpPlanQueue(host);
      expect(starts).toEqual(['a-2']);
      expect(items.map(item => item.detail)).toEqual([null, null, null, 'Waiting for a free work folder (3 in use)']);
      items[0].state = 'landed';
      await pumpPlanQueue(host);
      expect(starts).toEqual(['a-2', 'a-3']);
    });

    it.each([
      ['a free work folder', 'Waiting for a free work folder (1 in use)', 1, undefined],
      ['a computer', 'Waiting for a computer: the test Mac is away.', 2, 'Waiting for a computer: the test Mac is away.'],
    ])('shows a resumed job waiting for %s, not who resumed it', async (_blocker, note, folders, computerWait) => {
      const { host, starts, items } = setUp(folders, { a: ['working', 'parked'] });
      if (computerWait) Object.assign(host.flow, { computerPlacement: () => ({ kind: 'wait', reason: computerWait }) });
      requeueResumed(host, items[1], 'James', { parkReason: null });
      await pumpPlanQueue(host);
      expect(starts).toEqual([]);
      expect(items[1]).toMatchObject({ state: 'queued', detail: note });
    });

    it('keeps a queued job\'s own detail when it waits for a folder', async () => {
      const { host, items } = setUp(1, { a: ['working', 'queued'] });
      items[1].detail = 'Needs the new settings';
      await pumpPlanQueue(host);
      expect(items[1].detail).toBe('Needs the new settings');
    });

    it('keeps the run-hold reason when a folder is also full, and drops a folder note once the run is held', async () => {
      const { host, items } = setUp(1, { a: ['working', 'queued'] });
      const breaker = host.flow.breaker as unknown as { canStart: () => boolean };
      breaker.canStart = () => false;
      items[1].detail = 'Waiting for the run to come off hold';
      await pumpPlanQueue(host);
      expect(items[1].detail).toBe('Waiting for the run to come off hold');
      // A folder note written earlier is stale once the run is held and a folder is free.
      items[0].state = 'landed';
      items[1].detail = 'Waiting for a free work folder (1 in use)';
      await pumpPlanQueue(host);
      expect(items[1].detail).toBeNull();
    });

    it('does not count folders kept by set-aside jobs or by a paused run, including paused jobs whose work was done', async () => {
      const { host, starts } = setUp(2, { a: ['parked', 'parked', 'parked', 'queued'], b: ['parked', 'queued'],
        held: ['held queued', 'held awaiting-slot', 'held awaiting-slot'] }, { paused: ['held'] });
      await pumpPlanQueue(host);
      expect(starts).toEqual(['a-3', 'b-1']);
    });

    it('starts a held job\'s checks only when a folder is free, and counts it from then on', async () => {
      const { host, starts, items, waits } = setUp(2, { a: ['working', 'held awaiting-slot', 'working'] });
      await pumpPlanQueue(host);
      expect(starts).toEqual([]);
      expect(waits.get('a-1')).toBe('no-free-folder');
      items[0].state = 'landed';
      await pumpPlanQueue(host);
      expect(starts).toEqual(['check a-1']);
      await pumpPlanQueue(host);
      expect(starts).toEqual(['check a-1']);
    });

    it('gives the last free folder to a held job\'s checks, not to queued work, in any run', async () => {
      const { host, starts, items } = setUp(3, { a: ['working', 'queued', 'queued', 'queued'], b: ['held awaiting-slot'] });
      await pumpPlanQueue(host);
      expect(starts).toEqual(['a-1', 'check b-0']);
      items[0].state = 'landed';
      await pumpPlanQueue(host);
      expect(starts).toEqual(['a-1', 'check b-0', 'a-2']);
    });

    /** Both test computers set up, with nobody free to review. */
    const remote = (answers: object) => ({ places: () => ({ local: new Set(), reviews: new Set() }), strictPlacement: () => true, isConnectionRepair: () => false,
      mayReview: () => false, mayStartReview: () => false, checkPlacement: () => ({ kind: 'there' }), refreshProject: async () => undefined, learnProject: async () => undefined, ...answers });

    it('stops adding ordinary folders across runs until a checklist can start, even with no folder cap', async () => {
      const { host, starts, items } = setUp(0, { a: ['queued', 'queued', 'queued'], b: ['awaiting-slot'] });
      items[1].worktreePath = '/work/a';
      let ready = false;
      Object.assign(host, { remote: remote({ isConnectionRepair: (item: PlanQueueItem) => item.id === 'a-2',
        checkPlacement: () => ready ? { kind: 'there' } : { kind: 'wait', reason: 'Waiting for the computer settings to be readable.' } }) });
      await pumpPlanQueue(host);
      expect(starts).toEqual(['a-2', 'a-1']);
      expect(items[0].detail).toContain('checks');
      ready = true;
      await pumpPlanQueue(host);
      expect(starts).toEqual(['a-2', 'a-1', 'check b-0', 'a-0']);
    });

    it('shows a changed check destination problem once and leaves the saved note alone', async () => {
      const waits = new PlanQueueSlotWaits({ recordEvent: vi.fn(), readyForChecksAt: () => null } as never);
      const { host, items } = setUp(4, { a: ['awaiting-slot'] }, { waits });
      const announce = vi.fn();
      let reason = 'Waiting for the computer settings to be readable.';
      Object.assign(host, { remote: remote({ checkPlacement: () => ({ kind: 'wait', reason }) }), announceRun: announce });
      items[0].detail = 'Work saved.';
      const line = () => {
        const stage = itemStages({ stageMarks: () => new Map() }, items, 0, waits).get(items[0].id);
        return planQueueStageLine(PlanQueueItemDtoSchema.parse({ ...items[0], stage }), Date.now());
      };
      await pumpPlanQueue(host);
      await pumpPlanQueue(host);
      expect(line()?.text).toContain(reason);
      expect(announce).toHaveBeenCalledTimes(1);
      reason = 'Waiting for the original job and its computer restrictions.';
      await pumpPlanQueue(host);
      expect(line()?.text).toContain(reason);
      expect(announce).toHaveBeenCalledTimes(2);
      expect(items[0].detail).toBe('Work saved.');
    });

    it('waits for a reviewer before adding folders but allows new work while other checks run', async () => {
      const { host, starts, items, runs } = setUp(5, { a: ['queued'], b: ['awaiting-slot'], c: ['working'] });
      runs[1].config = { ...runs[1].config, verifierGates: [] };
      Object.assign(host, { remote: remote({}) });
      await pumpPlanQueue(host);
      expect(starts).toEqual([]);
      items[2].state = 'verifying';
      await pumpPlanQueue(host);
      expect(starts).toEqual(['a-0']);
    });

    it('keeps no folder for checks this Mac is too busy for at a light workload level', async () => {
      const { host, starts } = setUp(1, { a: ['queued'], b: ['held awaiting-slot'] });
      getWorkAdmission().setWorkloadLevel(1);
      machine.load = 29; // under the run's own limit of 30, over what the lightest level allows
      host.loadAverage = () => [29, 29, 29];
      host.flow.computerPlacement = () => ({ kind: 'there' }) as never;
      await pumpPlanQueue(host);
      expect(starts).toEqual(['a-0']);
    });

    it.each([['there', ['check b-0']], ['here', []]] as const)('at a light workload level, a busy Mac holds back only checks that run on it (%s)', async (kind, expected) => {
      const { host, starts } = setUp(2, { b: ['awaiting-slot'] });
      getWorkAdmission().setWorkloadLevel(1);
      machine.load = 29; // under the run's own limit of 30, over what the lightest level allows
      host.loadAverage = () => [29, 29, 29];
      // The room for a job is asked first, and then the computer is chosen with the real turns.
      Object.assign(host, { remote: remote({ strictPlacement: () => false, places: () => undefined,
        checkPlacement: (_item: unknown, _run: unknown, _commands: unknown, turns?: unknown) => turns instanceof ChecklistTurns ? { kind, nodeName: 'pc' } : { kind: 'there', nodeName: 'pc' } }) });
      await pumpPlanQueue(host);
      expect(starts).toEqual(expected);
    });

    it.each([['there', [true]], ['default', [false]]] as const)('at a light workload level, a busy Mac lets a paused job join only a check that runs elsewhere (%s)', async (kind, expected) => {
      const { host, items } = setUp(3, { b: ['awaiting-slot', 'held awaiting-slot'] });
      items[1].detail = 'Paused';
      getWorkAdmission().setWorkloadLevel(2); // the lightest level has room for one job only
      const joined: boolean[] = [];
      Object.assign(host, { remote: remote({ strictPlacement: () => false, places: () => undefined, checkPlacement: () => ({ kind, nodeName: 'pc' }) }) });
      host.flow.startVerification = async (item, resume) => {
        Object.assign(item, { state: 'verifying' });
        // The Mac gets busy once the check has its turn, so only the paused job's own admission can refuse it.
        machine.load = 999;
        if (item.id === 'b-0') joined.push(resume!(items[1]));
      };
      await pumpPlanQueue(host);
      expect(joined).toEqual(expected);
    });

    it('keeps no folder for checks that must run here while triage could not be stopped in another run', async () => {
      const { host, starts } = setUp(1, { stuck: ['landed'], a: ['queued'], b: ['held awaiting-slot'] });
      const stuck = (id: string) => id === 'stuck';
      Object.assign(host, { triage: { isStopping: stuck, hasActiveWork: stuck, maybeStart: () => undefined },
        remote: remote({ mayReview: () => true, checkPlacement: () => ({ kind: 'here' }) }) });
      await pumpPlanQueue(host);
      expect(starts).toEqual(['a-0']);
    });

    it('gives the last folder to queued work while a held job whose checks could not start waits to retry', async () => {
      const { host, starts, items } = setUp(1, { a: ['queued'], b: ['held awaiting-slot'] });
      await pumpPlanQueue(host);
      Object.assign(items[1], { state: 'awaiting-slot' }); // back at once, still held
      host.flow.isWaitingForUsage = id => id === 'b-0';
      await pumpPlanQueue(host);
      expect(starts).toEqual(['check b-0', 'a-0']);
    });

    it('still starts a queued job that has its own folder while the last one is kept', async () => {
      const { host, starts, items } = setUp(2, { a: ['queued'], b: ['held awaiting-slot'] });
      items[0].worktreePath = '/work/a';
      host.flow.checklistTurns.take('another-job', { kind: 'default' });
      await pumpPlanQueue(host);
      expect(starts).toEqual(['a-0']);
    });

    it('keeps the last folder at a light workload level while another job\'s checks run', async () => {
      const { host, starts } = setUp(2, { a: ['verifying', 'queued'], b: ['held awaiting-slot'] });
      getWorkAdmission().setWorkloadLevel(2);
      host.flow.computerPlacement = () => ({ kind: 'there' }) as never;
      await pumpPlanQueue(host);
      expect(starts).toEqual([]);
    });

    it('keeps the last folder for a held job that waits only for its turn, and counts it as in use', async () => {
      const { host, starts, items } = setUp(2, { a: ['working', 'queued'], b: ['held awaiting-slot'] });
      host.flow.checklistTurns.take('another-job', { kind: 'default' });
      await pumpPlanQueue(host);
      expect(starts).toEqual([]);
      expect(items[1].detail).toBe('Waiting for a free work folder (2 in use)');
      host.flow.checklistTurns.end('another-job', host.flow.checklistTurns.start('another-job'));
      await pumpPlanQueue(host);
      expect(starts).toEqual(['check b-0']);
    });

    it.each<[string, (setup: ReturnType<typeof setUp>) => void]>([
      ['its run is paused', ({ runs }) => { runs[1].status = 'paused'; }],
      ['its run is on hold', ({ host, runs }) => { host.flow.breaker.canStart = run => run.id !== runs[1].id; }],
      ['it waits for usage', ({ host, items }) => { host.flow.isWaitingForUsage = id => id === items[3].id; }],
      ['another job\'s checks cover it', ({ host, items }) => { host.flow.isClaimed = id => id === items[3].id; }],
      ['its run\'s source holds it', ({ runs }) => { sourceReasons.set(runs[1].id, 'The tracker is signed out.'); }],
      ['a question holds it', ({ items }) => { itemHolds.add(items[3].id); }],
      ['James is changing its run', ({ host, runs }) => { host.isControlling = id => id === runs[1].id; }],
      ['its run still has a clean-up to finish', ({ items, runs }) => {
        items.push(newPlanQueueItem('b-9', runs[1].id, join(runs[1].workspaceCwd, '9_plan.md'), 9, { state: 'landed', workerInstanceId: 'worker' })); }],
      ['this Mac is too busy for them', ({ host }) => { host.loadAverage = () => [999, 999, 999]; host.flow.computerPlacement = () => ({ kind: 'there' }) as never; }],
      ['triage is stopping in its run', ({ host, runs }) => { Object.assign(host, { triage: { isStopping: (id: string) => id === runs[1].id, maybeStart: () => undefined } }); }],
      ['no computer can take them', ({ host }) => { Object.assign(host, { remote: remote({ mayReview: () => true, checkPlacement: () => ({ kind: 'wait' }) }) }); }],
      ['no reviewer can take them', ({ host }) => { Object.assign(host, { remote: remote({}) }); host.flow.hasSavedChecks = () => true; }],
      ['it waits for James', ({ items }) => { items[3].detail = `${PLAN_CHANGED_HOLD_PREFIX}ct-test-mac`; }],
    ])('keeps no folder for a held job\'s checks while %s', async (_reason, arrange) => {
      const setup = setUp(2, { a: ['working', 'queued', 'queued'], b: ['held awaiting-slot'] });
      arrange(setup);
      await pumpPlanQueue(setup.host);
      expect(setup.starts).toEqual(['a-1']);
    });

    it('counts a held job from the moment its checks start, so a later run in the same pass waits', async () => {
      const { host, starts, runs } = setUp(2, { a: ['working', 'held awaiting-slot'], b: ['queued'] });
      // Without a checklist its checks start in the run's own turn, before run b's workers (checklists go last).
      runs[0].config = { ...runs[0].config, verifierGates: [] };
      await pumpPlanQueue(host);
      expect(starts).toEqual(['check a-1']);
      await pumpPlanQueue(host); // still held while its checks run, and still counted
      expect(starts).toEqual(['check a-1']);
    });

    it('counts a held job that starts work again while it keeps its hold mark', async () => {
      const { host, starts } = setUp(2, { a: ['working', 'held queued'], b: ['queued'] });
      await pumpPlanQueue(host);
      expect(starts).toEqual(['a-1']);
      await pumpPlanQueue(host);
      expect(starts).toEqual(['a-1']);
    });

    it('does not count a landing waiting for edits in a paused run, but does in a running one', async () => {
      const paused = setUp(2, { held: ['landing waiting', 'landing waiting'], a: ['queued', 'queued'] }, { paused: ['held'] });
      await pumpPlanQueue(paused.host);
      expect(paused.starts).toEqual(['a-0', 'a-1']);
      const running = setUp(2, { busy: ['landing waiting', 'landing waiting'], a: ['queued'] });
      await pumpPlanQueue(running.host);
      expect(running.starts).toEqual([]);
    });

    it('times a wait after a pause from the release, not from before the pause', async () => {
      let now = 1_000;
      const slotWaits = new PlanQueueSlotWaits({ recordEvent: () => undefined } as never, () => now);
      const { host, runs } = setUp(1, { a: ['working', 'held awaiting-slot'] }, { waits: slotWaits });
      runs[0].config = { ...runs[0].config, verifierGates: [] };
      await pumpPlanQueue(host);
      expect([slotWaits.whyWaiting('a-1'), slotWaits.waitingSince('a-1')]).toEqual(['no-free-folder', 1_000]);
      now = 2_000; runs[0].status = 'paused';
      await pumpPlanQueue(host);
      expect([slotWaits.whyWaiting('a-1'), slotWaits.waitingSince('a-1')]).toEqual(['run-on-hold', undefined]);
      now = 90_000; runs[0].status = 'running';
      await pumpPlanQueue(host);
      expect([slotWaits.whyWaiting('a-1'), slotWaits.waitingSince('a-1')]).toEqual(['no-free-folder', 90_000]);
    });

    it('restarts the wait clock in a paused run even while a finished job\'s clean-up is still pending', async () => {
      let now = 1_000;
      const slotWaits = new PlanQueueSlotWaits({ recordEvent: () => undefined } as never, () => now);
      const { host, items } = setUp(1, { held: ['landed', 'held awaiting-slot'] }, { paused: ['held'], waits: slotWaits });
      items[0].workerInstanceId = 'worker'; // a landed job whose session is not yet cleaned away
      slotWaits.blocked('held-1');
      now = 2_000;
      await pumpPlanQueue(host);
      expect(slotWaits.waitingSince('held-1')).toBeUndefined();
    });

    it('counts landings Harness retries by itself in runs that have ended', async () => {
      const { host, starts } = setUp(2, { a: ['working', 'queued'] }, { endedLandings: 1 });
      await pumpPlanQueue(host);
      expect(starts).toEqual([]);
    });

    it('sets no limit when the setting is 0', async () => {
      const { host, starts } = setUp(0, { a: ['working', 'working', 'queued'], b: ['working', 'queued'] }, { endedLandings: 3 });
      await pumpPlanQueue(host);
      expect(starts).toEqual(['a-2', 'b-1']);
    });
  });

  it('shares checks between runs in one project folder but never across folders', async () => {
    const roots = [mkdtempSync(join(tmpdir(), 'queue-folder-a-')), mkdtempSync(join(tmpdir(), 'queue-folder-b-'))];
    try {
      const config = { ...DEFAULT_PLAN_QUEUE_CONFIG.plans, verificationSlots: 1 };
      const runOf = (id: string, workspaceCwd: string): PlanQueueRun => ({ id, parentInstanceId: 'chat', parentHistoryThreadId: null,
        kind: 'plans', workspaceCwd, status: 'running', config, relaxation: null, workerProvider: null, workerModel: null, startedAt: 1, endedAt: null });
      const runs = [runOf('a1', roots[0]), runOf('a2', roots[0]), runOf('b', roots[1])];
      const items = runs.flatMap((run, index) => [1, 2].map((n) => {
        const document = join(run.workspaceCwd, `${run.id}-${n}_plan.md`); writeFileSync(document, '# Work');
        return newPlanQueueItem(`${run.id}-${n}`, run.id, document, index * 2 + n, { state: 'awaiting-slot' });
      }));
      const checks: string[] = [];
      const host: Parameters<typeof pumpPlanQueue>[0] = {
        store: { listActiveRuns: () => runs, listAutomaticLandingsInEndedRuns: () => [], listItems: (runId: string) => items.filter(item => item.runId === runId), listItemsWithKeptFolders: () => [], waits: { blocked: () => undefined, explain: () => false, started: () => undefined, prune: () => undefined, paused: () => undefined, waitingSince: () => undefined, inLineSince: (item: { updatedAt: number }) => item.updatedAt } } as unknown as PlanQueueStore,
        flow: { startItem: async () => undefined, startVerification: async item => { checks.push(item.id); }, isWaitingForUsage: () => false, isClaimed: () => false, recheckLandingWait: async () => undefined, keptFolders: { retryDue: () => undefined }, breaker: { canStart: () => true, started: () => undefined } as never, discardedRefs: { sweepDue: () => undefined }, recoveryCopies: { sweepDue: () => undefined }, landingRetries: { retryDue: async () => undefined }, checklistTurns: new ChecklistTurns(), finishLandingCleanup: async () => undefined },
        triage: null,
        getRun: id => runs.find(run => run.id === id)!, getItem: id => items.find(item => item.id === id)!,
        transition: (item, state, patch) => Object.assign(item, patch, { state }),
        notifyParent: () => undefined, resolveRunParent: () => 'chat',
        loadAverage: () => [0, 0, 0], queueFolderLimit: () => 0, followParent: value => value,
        isShuttingDown: () => false, isControlling: () => false,
        finishRun: () => { throw new Error('An active run must not finish'); },
        logItemError: (_item, error) => { throw error; }, announceRun: () => undefined,
      };
      await pumpPlanQueue(host);
      // Folder A's one check goes to its first run; folder B still gets its own.
      expect(checks).toEqual(['a1-1', 'b-1']);
      // On Lightest the machine-wide limit of one check still spans every folder.
      for (const item of items) Object.assign(item, { state: 'awaiting-slot' });
      checks.length = 0;
      getWorkAdmission().setWorkloadLevel(1);
      await pumpPlanQueue(host);
      expect(checks).toEqual(['a1-1']);
    } finally { for (const root of roots) rmSync(root, { recursive: true, force: true }); }
  });

  it('records how long a ready item waited for a slot, and how soon after one freed it started', async () => {
    const root = mkdtempSync(join(tmpdir(), 'queue-slot-wait-'));
    const db = createSqliteWasmDatabase(':memory:'); runLoopMigrations(db);
    try {
      let clock = 1_000_000;
      const store = new PlanQueueStore(db, () => clock);
      const run: PlanQueueRun = { id: 'run', parentInstanceId: 'chat', parentHistoryThreadId: null, kind: 'plans', workspaceCwd: root, status: 'running',
        config: { ...DEFAULT_PLAN_QUEUE_CONFIG.plans, workerSlots: 1 }, relaxation: null, workerProvider: null, workerModel: null, startedAt: 1, endedAt: null };
      store.upsertRun(run);
      const documents = ['busy', 'next'].map(name => { const path = join(root, `${name}_plan.md`); writeFileSync(path, '# Work'); return path; });
      store.upsertItem(newPlanQueueItem('busy', 'run', documents[0], 1, { state: 'working' }));
      store.upsertItem(newPlanQueueItem('next', 'run', documents[1], 2, { state: 'queued' }));
      const starts: string[] = [];
      const host: Parameters<typeof pumpPlanQueue>[0] = {
        store,
        flow: { startItem: async item => { starts.push(item.id); store.upsertItem({ ...item, state: 'preparing' }); }, startVerification: async () => undefined,
          isWaitingForUsage: () => false, isClaimed: () => false, recheckLandingWait: async () => undefined, keptFolders: { retryDue: () => undefined }, breaker: { canStart: () => true, started: () => undefined } as never, discardedRefs: { sweepDue: () => undefined }, recoveryCopies: { sweepDue: () => undefined }, landingRetries: { retryDue: async () => undefined }, checklistTurns: new ChecklistTurns(), finishLandingCleanup: async () => undefined },
        triage: null, getRun: () => run, getItem: id => store.getItem(id)!,
        transition: (item, state, patch) => store.getItem(item.id) ?? Object.assign(item, patch, { state }),
        notifyParent: () => undefined, resolveRunParent: () => 'chat',
        loadAverage: () => [0, 0, 0], queueFolderLimit: () => 0, followParent: value => value,
        isShuttingDown: () => false, isControlling: () => false,
        finishRun: () => { throw new Error('The active run must not finish'); },
        logItemError: (_item, error) => { throw error; }, announceRun: () => undefined,
      };
      await pumpPlanQueue(host);
      expect(starts).toEqual([]);
      clock += 120_000; await pumpPlanQueue(host); // still blocked: the clock must not restart
      clock += 30_000; store.upsertItem({ ...store.getItem('busy')!, state: 'landed' }); // the slot frees
      clock += 10_000; await pumpPlanQueue(host);
      expect(starts).toEqual(['next']);
      const rows = db.prepare('SELECT item_id, detail_head FROM plan_queue_item_events WHERE reason = ?').all<{ item_id: string; detail_head: string }>('slot-wait');
      expect(rows.map(row => [row.item_id, JSON.parse(row.detail_head)])).toEqual([['next', { kind: 'worker', waitedMs: 160_000, freeToStartMs: 10_000 }]]);
    } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
  });
});
