import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG } from '@contracts/schemas/plan-queue';
import { _resetLiveTestQuestionFoldersForTesting, isLiveTestQuestionFolder, isLiveTestRemoteStandInFolder } from '../cli/adapters/live-test-question-fixtures';
import { createPlanQueueToolDefinitions, type PlanQueueToolOperations } from '../mcp/plan-queue-tools';
import {
  CHILD_CALLER_LIMIT,
  CHILD_CALLER_MARK,
  ChildCallSchema,
  ChildCallerCreateSchema,
  LivetestChildCallers,
  type ChildCallerDeps,
} from './plan-queue-livetest-child-call';
import { LIVETEST_CHILD_OWNER_KEY, LivetestChildService } from './plan-queue-livetest-child';
import type { PlanQueueInstanceRecord } from './plan-queue-host';
import type { PlanQueueRun } from './plan-queue.types';

vi.mock('../app/live-test-context', () => ({ isHarnessLiveTest: () => true }));

const FIXTURE = '00000000-0000-4000-8000-000000000001';
const PLANS_FIXTURE = '00000000-0000-4000-8000-000000000002';
const START = { provider: 'codex', task: 'Say hello.' };
/** The worker computers joined to the test copy: the only ones a stand-in may be placed on. */
const CONNECTED_NODES = new Set(['pc-worker']);
type RunLike = Pick<PlanQueueRun, 'kind' | 'status' | 'config'>;

let dataPath: string | null;
let instances: Map<string, PlanQueueInstanceRecord>;
let runs: Map<string, RunLike>;
let created: number;
let createFails: boolean;
let createChildFails: boolean;
/** Makes the stand-in's placement ignore the computer it was asked for, as a broken placement would. */
let ignoreNode: boolean;
let terminated: string[];
let callers: LivetestChildCallers;

const platform = vi.spyOn(process, 'platform', 'get');

function build(): LivetestChildCallers {
  const host = {
    instances: {
      getInstance: (id: string) => instances.get(id),
      getAllInstances: () => [...instances.values()],
      createInstance: vi.fn(async (config: { metadata?: Record<string, unknown>; workingDirectory: string; hardened?: boolean }) => {
        if (createChildFails) throw new Error('No child could start');
        const id = `child-${++created}`;
        instances.set(id, { id, status: 'initializing', outputBuffer: [], provider: 'codex', hardened: config.hardened, metadata: config.metadata, workingDirectory: config.workingDirectory });
        return { id };
      }),
      sendInput: vi.fn(async (): Promise<void> => undefined),
      terminateInstance: vi.fn(async (id: string) => { terminated.push(id); const found = instances.get(id); if (found) found.status = 'terminated'; }),
    },
    isProviderExcluded: () => false,
    resolveWorker: () => ({ error: 'No worker computers in this test.' }),
    getRun: (id: string) => runs.get(id) ?? null,
  };
  const children = new LivetestChildService(host);
  const ops = {
    isQueueInstance: (id: string) => typeof instances.get(id)?.metadata?.['planQueueRole'] === 'string',
    livetestChildStart: (caller, args) => children.start(caller, args),
    livetestChildRead: (caller, args) => children.read(caller, args.child_id, args.last_n),
    livetestChildMessage: (caller, args) => children.message(caller, args.child_id, args.message),
    livetestChildRemove: (caller, args) => children.remove(caller, args.child_id),
  } as PlanQueueToolOperations;
  const deps: ChildCallerDeps = {
    dataPath: () => dataPath,
    instances: {
      getInstance: host.instances.getInstance,
      getAllInstances: host.instances.getAllInstances,
      terminateInstance: host.instances.terminateInstance,
      createInstance: async (config) => {
        if (createFails) throw new Error('No stand-in could start');
        const id = `caller-${++created}`;
        const placed = config.forceNodeId !== undefined && !ignoreNode;
        // The app places a session in the background: a computer it will not use makes the session's ready promise fail.
        const refused = placed && !CONNECTED_NODES.has(config.forceNodeId!);
        instances.set(id, {
          id, status: refused ? 'failed' : 'idle', outputBuffer: [], provider: config.provider, metadata: config.metadata,
          workingDirectory: config.workingDirectory,
          executionLocation: placed && !refused ? { type: 'remote', nodeId: config.forceNodeId } : { type: 'local' },
        });
        return { id, readyPromise: refused ? Promise.reject(new Error(`Forced worker node "${config.forceNodeId}" is unavailable (not found)`)) : Promise.resolve() };
      },
    },
    fixtures: () => [
      { fixtureId: FIXTURE, runId: 'run-live', kind: 'livetests' },
      { fixtureId: PLANS_FIXTURE, runId: 'run-plans', kind: 'plans' },
      { fixtureId: '00000000-0000-4000-8000-000000000003', runId: null, kind: 'plans' },
    ],
    toolsFor: instanceId => createPlanQueueToolDefinitions({ instanceId, planQueueTools: ops }),
    removeChildrenOf: id => children.removeOwnedBy(id),
  };
  return new LivetestChildCallers(deps);
}

const call = (callerInstanceId: string, tool: 'start' | 'read' | 'message' | 'remove', args: Record<string, unknown> = {}) =>
  callers.call({ callerInstanceId, tool, args });

beforeEach(() => {
  platform.mockReturnValue('darwin');
  _resetLiveTestQuestionFoldersForTesting();
  dataPath = realpathSync(mkdtempSync('/tmp/aio-lt-child-call-spec-'));
  instances = new Map();
  created = 0;
  createFails = false;
  createChildFails = false;
  ignoreNode = false;
  terminated = [];
  runs = new Map<string, RunLike>([
    ['run-live', { kind: 'livetests', status: 'running', config: DEFAULT_PLAN_QUEUE_CONFIG.livetests }],
    ['run-plans', { kind: 'plans', status: 'running', config: DEFAULT_PLAN_QUEUE_CONFIG.plans }],
  ]);
  callers = build();
});

afterEach(() => {
  platform.mockReset();
  _resetLiveTestQuestionFoldersForTesting();
  if (dataPath) rmSync(dataPath, { recursive: true, force: true });
});

describe('outside a live-test copy', () => {
  it('refuses to make, use or remove a caller', async () => {
    dataPath = null;
    await expect(callers.create({ fixtureId: FIXTURE, role: 'worker' })).rejects.toThrow(/live-test copy/);
    await expect(call('x', 'read', { child_id: 'y' })).rejects.toThrow(/live-test copy/);
    await expect(callers.remove('x')).rejects.toThrow(/live-test copy/);
    expect(instances.size).toBe(0);
  });
});

describe('making a caller', () => {
  it('marks a stand-in with the queue role, the fixture run and the owner mark, in a folder inside the profile', async () => {
    const made = await callers.create({ fixtureId: FIXTURE, role: 'verifier' });
    expect(made).toMatchObject({ role: 'verifier', fixtureId: FIXTURE, runId: 'run-live', runKind: 'livetests' });
    const record = instances.get(made.callerInstanceId)!;
    expect(record.metadata).toEqual({ planQueueRole: 'verifier', planQueueRunId: 'run-live', [CHILD_CALLER_MARK]: FIXTURE });
    expect(record.workingDirectory!.startsWith(join(dataPath!, 'child-callers', 'caller-'))).toBe(true);
    expect(existsSync(record.workingDirectory!)).toBe(true);
  });

  it('refuses a fixture this copy did not make, and one whose run never started', async () => {
    await expect(callers.create({ fixtureId: '00000000-0000-4000-8000-0000000000ff', role: 'worker' })).rejects.toThrow('made no test queue run');
    await expect(callers.create({ fixtureId: '00000000-0000-4000-8000-000000000003', role: 'worker' })).rejects.toThrow('never started');
    expect(instances.size).toBe(0);
  });

  it(`allows only ${CHILD_CALLER_LIMIT} at once, and frees a place when one is removed`, async () => {
    const made = [];
    for (let index = 0; index < CHILD_CALLER_LIMIT; index += 1) made.push(await callers.create({ fixtureId: FIXTURE, role: 'worker' }));
    await expect(callers.create({ fixtureId: FIXTURE, role: 'worker' })).rejects.toThrow(`already has ${CHILD_CALLER_LIMIT}`);
    await callers.remove(made[0]!.callerInstanceId);
    await expect(callers.create({ fixtureId: FIXTURE, role: 'worker' })).resolves.toBeTruthy();
  });

  it('leaves no folder behind when the stand-in cannot start', async () => {
    createFails = true;
    await expect(callers.create({ fixtureId: FIXTURE, role: 'worker' })).rejects.toThrow('No stand-in could start');
    expect(readdirSync(join(dataPath!, 'child-callers'))).toEqual([]);
  });

  it('validates the payloads strictly', () => {
    expect(ChildCallerCreateSchema.safeParse({ fixtureId: FIXTURE, role: 'parent' }).success).toBe(false);
    expect(ChildCallerCreateSchema.safeParse({ fixtureId: FIXTURE, role: 'worker', extra: 1 }).success).toBe(false);
    expect(ChildCallerCreateSchema.safeParse({ fixtureId: FIXTURE, role: 'worker', nodeId: 'pc-worker' }).success).toBe(true);
    expect(ChildCallerCreateSchema.safeParse({ fixtureId: FIXTURE, role: 'worker', nodeId: '  ' }).success).toBe(false);
    expect(ChildCallerCreateSchema.safeParse({ fixtureId: FIXTURE, role: 'worker', nodeId: 'n'.repeat(201) }).success).toBe(false);
    expect(ChildCallerCreateSchema.safeParse({ fixtureId: FIXTURE, role: 'worker', nodeId: 5 }).success).toBe(false);
    expect(ChildCallSchema.safeParse({ callerInstanceId: 'c', tool: 'start_all' }).success).toBe(false);
    expect(ChildCallSchema.safeParse({ callerInstanceId: 'c', tool: 'read', args: {}, secret: 'x' }).success).toBe(false);
    expect(ChildCallSchema.parse({ callerInstanceId: 'c', tool: 'read' }).args).toEqual({});
  });
});

describe('who can be a caller', () => {
  it('refuses a session this module did not make, even one carrying the queue marks', async () => {
    instances.set('prod', { id: 'prod', status: 'idle', outputBuffer: [], metadata: {} });
    instances.set('real-worker', { id: 'real-worker', status: 'idle', outputBuffer: [], provider: 'claude', metadata: { planQueueRole: 'worker', planQueueRunId: 'run-live' } });
    for (const id of ['prod', 'real-worker', 'nobody']) {
      await expect(call(id, 'start', START)).rejects.toThrow('not made as a live-test child caller');
      await expect(callers.remove(id)).rejects.toThrow('not made as a live-test child caller');
    }
    expect(terminated).toEqual([]);
    expect([...instances.keys()]).toEqual(['prod', 'real-worker']);
  });
});

describe('a caller whose run is on another computer', () => {
  const NODE = 'pc-worker';

  it('is placed on the named worker computer, in a folder only a remote stand-in may have', async () => {
    const made = await callers.create({ fixtureId: FIXTURE, role: 'worker', nodeId: NODE });
    expect(made).toMatchObject({ role: 'worker', fixtureId: FIXTURE, runId: 'run-live', nodeId: NODE });
    const record = instances.get(made.callerInstanceId)!;
    expect(record.executionLocation).toEqual({ type: 'remote', nodeId: NODE });
    expect(record.metadata).toEqual({ planQueueRole: 'worker', planQueueRunId: 'run-live', [CHILD_CALLER_MARK]: FIXTURE });
    expect(isLiveTestRemoteStandInFolder(record.workingDirectory)).toBe(true);
  });

  it('keeps a caller on this computer an ordinary stand-in: no node, no remote folder', async () => {
    const made = await callers.create({ fixtureId: FIXTURE, role: 'worker' });
    expect(made).not.toHaveProperty('nodeId');
    expect(isLiveTestRemoteStandInFolder(instances.get(made.callerInstanceId)!.workingDirectory)).toBe(false);
  });

  for (const role of ['worker', 'verifier'] as const) {
    it(`gets the plain remote refusal as a ${role} and no hardened child is made`, async () => {
      const remote = (await callers.create({ fixtureId: FIXTURE, role, nodeId: NODE })).callerInstanceId;
      await expect(call(remote, 'start', START)).rejects.toThrow(
        /Refused: Cannot start a hardened test child: Hardened mode is not supported for remote instances/);
      expect([...instances.keys()].filter(id => id.startsWith('child-'))).toEqual([]);
      expect(created).toBe(1);
    });
  }

  it('is refused for a computer that is not joined to this copy, and leaves nothing behind', async () => {
    await expect(callers.create({ fixtureId: FIXTURE, role: 'worker', nodeId: 'her-real-laptop' })).rejects.toThrow('Forced worker node "her-real-laptop" is unavailable');
    const failed = [...instances.values()].filter(record => record.id.startsWith('caller-'));
    expect(terminated).toEqual(failed.map(record => record.id));
    expect(readdirSync(join(dataPath!, 'child-callers'))).toEqual([]);
    expect(isLiveTestQuestionFolder(failed[0]!.workingDirectory)).toBe(false);
    expect(isLiveTestRemoteStandInFolder(failed[0]!.workingDirectory)).toBe(false);
  });

  it('is not handed out as remote when the placement did not land on the named computer', async () => {
    ignoreNode = true;
    await expect(callers.create({ fixtureId: FIXTURE, role: 'worker', nodeId: NODE })).rejects.toThrow('was not placed on worker computer pc-worker (it is local)');
    expect(terminated).toEqual(['caller-1']);
    expect(readdirSync(join(dataPath!, 'child-callers'))).toEqual([]);
    expect(isLiveTestRemoteStandInFolder(instances.get('caller-1')!.workingDirectory)).toBe(false);
  });

  it('is removed with its folder and its remote mark, and frees its place', async () => {
    const made = await callers.create({ fixtureId: FIXTURE, role: 'worker', nodeId: NODE });
    const folder = instances.get(made.callerInstanceId)!.workingDirectory!;
    await callers.remove(made.callerInstanceId);
    expect(instances.get(made.callerInstanceId)!.status).toBe('terminated');
    expect(existsSync(folder)).toBe(false);
    expect(isLiveTestRemoteStandInFolder(folder)).toBe(false);
    expect(isLiveTestQuestionFolder(folder)).toBe(false);
  });

  it('is still removed after its computer went away and the app ended the session', async () => {
    const made = await callers.create({ fixtureId: FIXTURE, role: 'worker', nodeId: NODE });
    const record = instances.get(made.callerInstanceId)!;
    record.status = 'failed';
    await callers.remove(made.callerInstanceId);
    expect(terminated).toEqual([]);
    expect(existsSync(record.workingDirectory!)).toBe(false);
    expect(isLiveTestRemoteStandInFolder(record.workingDirectory)).toBe(false);
  });

  it('counts toward the same limit as a caller on this computer', async () => {
    for (let index = 0; index < CHILD_CALLER_LIMIT - 1; index += 1) await callers.create({ fixtureId: FIXTURE, role: 'worker' });
    await callers.create({ fixtureId: FIXTURE, role: 'worker', nodeId: NODE });
    await expect(callers.create({ fixtureId: FIXTURE, role: 'worker', nodeId: NODE })).rejects.toThrow(`already has ${CHILD_CALLER_LIMIT}`);
  });

  it('is refused outside a live-test copy', async () => {
    dataPath = null;
    await expect(callers.create({ fixtureId: FIXTURE, role: 'worker', nodeId: NODE })).rejects.toThrow(/live-test copy/);
    expect(instances.size).toBe(0);
  });
});

describe('the real tools, called as a caller', () => {
  it('starts, reads, messages and removes a hardened child in a live-check run', async () => {
    const worker = (await callers.create({ fixtureId: FIXTURE, role: 'worker' })).callerInstanceId;
    const started = await call(worker, 'start', START) as { childId: string; hardened: boolean };
    expect(started).toMatchObject({ hardened: true, provider: 'codex' });
    expect(instances.get(started.childId)!.metadata?.[LIVETEST_CHILD_OWNER_KEY]).toBe(worker);
    expect(await call(worker, 'read', { child_id: started.childId })).toMatchObject({ childId: started.childId, hardened: true });
    expect(await call(worker, 'message', { child_id: started.childId, message: 'again' })).toMatchObject({ queued: true });
    expect(await call(worker, 'remove', { child_id: started.childId })).toMatchObject({ removed: true });
    expect(instances.get(started.childId)!.status).toBe('terminated');
  });

  it('gives the child its own plain folder inside the caller folder, not the caller\'s OpenCode-only question folder', async () => {
    const worker = (await callers.create({ fixtureId: FIXTURE, role: 'worker' })).callerInstanceId;
    const callerFolder = instances.get(worker)!.workingDirectory!;
    const started = await call(worker, 'start', START) as { childId: string; workingDirectory: string };
    const childFolder = instances.get(started.childId)!.workingDirectory!;
    expect(isLiveTestQuestionFolder(callerFolder)).toBe(true);
    expect(isLiveTestQuestionFolder(childFolder)).toBe(false);
    expect(childFolder.startsWith(join(callerFolder, 'child-'))).toBe(true);
    expect(started.workingDirectory).toBe(childFolder);
    expect(existsSync(childFolder)).toBe(true);
    await callers.remove(worker);
    expect(existsSync(childFolder)).toBe(false);
  });

  it('leaves no child folder behind when the child cannot start', async () => {
    const worker = (await callers.create({ fixtureId: FIXTURE, role: 'worker' })).callerInstanceId;
    const callerFolder = instances.get(worker)!.workingDirectory!;
    createChildFails = true;
    await expect(call(worker, 'start', START)).rejects.toThrow('No child could start');
    expect(readdirSync(callerFolder)).toEqual([]);
  });

  it('refuses an ordinary plans run with the tool\'s plain reason and creates no child', async () => {
    const worker = (await callers.create({ fixtureId: PLANS_FIXTURE, role: 'worker' })).callerInstanceId;
    await expect(call(worker, 'start', START)).rejects.toThrow(/Refused: Hardened test children are for a running live-test run or capability repair only/);
    expect([...instances.keys()].filter(id => id.startsWith('child-'))).toEqual([]);
  });

  it('refuses a triage session and creates no child', async () => {
    const triage = (await callers.create({ fixtureId: FIXTURE, role: 'triage' })).callerInstanceId;
    await expect(call(triage, 'start', START)).rejects.toThrow(/Refused: Only a Plan Queue live-test worker or checker/);
    expect([...instances.keys()].filter(id => id.startsWith('child-'))).toEqual([]);
  });

  it('refuses a run that is no longer running', async () => {
    const worker = (await callers.create({ fixtureId: FIXTURE, role: 'worker' })).callerInstanceId;
    runs.set('run-live', { kind: 'livetests', status: 'cancelled', config: DEFAULT_PLAN_QUEUE_CONFIG.livetests });
    await expect(call(worker, 'start', START)).rejects.toThrow(/running live-test run or capability repair/);
  });

  it('leaves another caller\'s child untouched when a message or removal names it', async () => {
    const owner = (await callers.create({ fixtureId: FIXTURE, role: 'worker' })).callerInstanceId;
    const other = (await callers.create({ fixtureId: FIXTURE, role: 'verifier' })).callerInstanceId;
    const { childId } = await call(owner, 'start', START) as { childId: string };
    await expect(call(other, 'message', { child_id: childId, message: 'hello' })).rejects.toThrow(/No live-test child with that id was started by this session/);
    await expect(call(other, 'remove', { child_id: childId })).rejects.toThrow(/No live-test child with that id was started by this session/);
    await expect(call(other, 'read', { child_id: childId })).rejects.toThrow(/No live-test child with that id/);
    expect(instances.get(childId)!.status).toBe('initializing');
    expect(terminated).toEqual([]);
  });

  it('rejects an argument the real tool does not know', async () => {
    const worker = (await callers.create({ fixtureId: FIXTURE, role: 'worker' })).callerInstanceId;
    await expect(call(worker, 'start', { ...START, yolo: true })).rejects.toThrow(/Refused/);
  });
});

describe('cleanup, stale ownership and recovery', () => {
  it('removing a caller ends its children and deletes its folder', async () => {
    const worker = await callers.create({ fixtureId: FIXTURE, role: 'worker' });
    const { childId } = await call(worker.callerInstanceId, 'start', START) as { childId: string };
    const folder = instances.get(worker.callerInstanceId)!.workingDirectory!;
    await callers.remove(worker.callerInstanceId);
    expect(instances.get(childId)!.status).toBe('terminated');
    expect(instances.get(worker.callerInstanceId)!.status).toBe('terminated');
    expect(existsSync(folder)).toBe(false);
  });

  it('removes a caller that was already closed some other way, and still deletes its folder', async () => {
    const worker = await callers.create({ fixtureId: FIXTURE, role: 'worker' });
    const record = instances.get(worker.callerInstanceId)!;
    record.status = 'terminated';
    await callers.remove(worker.callerInstanceId);
    expect(terminated).toEqual([]);
    expect(existsSync(record.workingDirectory!)).toBe(false);
  });

  it('the next start removes a child whose owner ended without removing it (an app restart)', async () => {
    const first = (await callers.create({ fixtureId: FIXTURE, role: 'worker' })).callerInstanceId;
    const { childId } = await call(first, 'start', START) as { childId: string };
    instances.get(first)!.status = 'terminated';
    const second = (await callers.create({ fixtureId: FIXTURE, role: 'worker' })).callerInstanceId;
    expect(instances.get(childId)!.status).toBe('initializing');
    await call(second, 'start', START);
    expect(instances.get(childId)!.status).toBe('terminated');
  });

  it('never deletes a folder that is not a plain folder inside the caller folder', async () => {
    const worker = await callers.create({ fixtureId: FIXTURE, role: 'worker' });
    const outside = realpathSync(mkdtempSync('/tmp/aio-lt-child-call-outside-'));
    try {
      writeFileSync(join(outside, 'keep.txt'), 'keep');
      const record = instances.get(worker.callerInstanceId)!;
      const real = record.workingDirectory!;
      rmSync(real, { recursive: true, force: true });
      symlinkSync(outside, real);
      await expect(callers.remove(worker.callerInstanceId)).rejects.toThrow('left alone');
      expect(existsSync(join(outside, 'keep.txt'))).toBe(true);
      record.workingDirectory = outside;
      record.status = 'idle';
      await expect(callers.remove(worker.callerInstanceId)).rejects.toThrow('left alone');
      expect(existsSync(join(outside, 'keep.txt'))).toBe(true);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
