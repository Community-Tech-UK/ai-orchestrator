import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG } from '@contracts/schemas/plan-queue';
import { _resetLiveTestQuestionFoldersForTesting, isLiveTestQuestionFolder } from '../cli/adapters/live-test-question-fixtures';
import { LIVETEST_CHILD_OWNER_KEY, LivetestChildService } from './plan-queue-livetest-child';
import {
  ChildOrphanSchema,
  LivetestChildOrphans,
  ORPHAN_FIXTURE_MARK,
  ORPHAN_LIMIT,
  type ChildOrphanDeps,
} from './plan-queue-livetest-child-orphan';
import type { PlanQueueInstanceRecord } from './plan-queue-host';
import type { PlanQueueRun } from './plan-queue.types';

vi.mock('../app/live-test-context', () => ({ isHarnessLiveTest: () => true }));

type RunLike = Pick<PlanQueueRun, 'kind' | 'status' | 'config'>;
const platform = vi.spyOn(process, 'platform', 'get');

let dataPath: string | null;
let instances: Map<string, PlanQueueInstanceRecord>;
let created: number;
let createFails: boolean;
let terminated: string[];
let orphans: LivetestChildOrphans;
const outsiders: string[] = [];

function deps(): ChildOrphanDeps {
  return {
    dataPath: () => dataPath,
    instances: {
      getInstance: id => instances.get(id),
      getAllInstances: () => [...instances.values()],
      terminateInstance: vi.fn(async (id: string) => { terminated.push(id); const found = instances.get(id); if (found) found.status = 'terminated'; }),
      createInstance: async (config) => {
        if (createFails) throw new Error('No stand-in could start');
        const id = `orphan-${++created}`;
        instances.set(id, { id, status: 'idle', outputBuffer: [], provider: config.provider, metadata: config.metadata, workingDirectory: config.workingDirectory, executionLocation: { type: 'local' } });
        return { id };
      },
    },
  };
}

const callersFolder = (): string => join(dataPath!, 'child-callers');
const recordFile = (): string => join(callersFolder(), 'orphans.json');
const folders = (): string[] => (existsSync(callersFolder()) ? readdirSync(callersFolder()).filter(name => name.startsWith('orphan-')) : []);
const live = (): PlanQueueInstanceRecord[] => [...instances.values()].filter(instance => instance.status !== 'terminated');

/** A restart of the copy: every session ends, the in-memory claims go, and a new process builds the control again. */
function restart(): void {
  for (const instance of instances.values()) instance.status = 'terminated';
  _resetLiveTestQuestionFoldersForTesting();
  orphans = new LivetestChildOrphans(deps());
}

beforeEach(() => {
  platform.mockReturnValue('darwin');
  _resetLiveTestQuestionFoldersForTesting();
  dataPath = realpathSync(mkdtempSync('/tmp/aio-lt-child-orphan-spec-'));
  instances = new Map();
  created = 0;
  createFails = false;
  terminated = [];
  orphans = new LivetestChildOrphans(deps());
});

afterEach(() => {
  platform.mockReset();
  _resetLiveTestQuestionFoldersForTesting();
  if (dataPath) rmSync(dataPath, { recursive: true, force: true });
  for (const folder of outsiders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe('outside a live-test copy', () => {
  it('refuses every action and makes nothing', async () => {
    dataPath = null;
    for (const action of ['make', 'restore', 'status', 'clear'] as const) {
      await expect(orphans.run(action)).rejects.toThrow(/live-test copy/);
    }
    expect(instances.size).toBe(0);
  });
});

describe('payload', () => {
  it('takes only a known action and nothing else', () => {
    expect(ChildOrphanSchema.safeParse({ action: 'make' }).success).toBe(true);
    expect(ChildOrphanSchema.safeParse({ action: 'delete' }).success).toBe(false);
    expect(ChildOrphanSchema.safeParse({ action: 'make', ownerId: 'x' }).success).toBe(false);
  });
});

describe('make', () => {
  it('makes a marked stand-in whose owner names no session, and records only its identity', async () => {
    const result = await orphans.run('make');
    const child = [...instances.values()][0]!;
    expect(child.metadata?.[ORPHAN_FIXTURE_MARK]).toBe(true);
    expect(child.metadata?.['spendPurpose']).toBe('plan-queue');
    expect(child.metadata?.[LIVETEST_CHILD_OWNER_KEY]).toMatch(/^retired-owner-[a-f0-9-]{36}$/);
    expect(instances.has(String(child.metadata?.[LIVETEST_CHILD_OWNER_KEY]))).toBe(false);
    expect(isLiveTestQuestionFolder(child.workingDirectory)).toBe(true);
    expect(child.provider).toBe('opencode');
    expect(result).toMatchObject({ action: 'make', records: 1, children: [{ childId: child.id, status: 'idle', ownerPresent: false }] });
    const stored = JSON.parse(readFileSync(recordFile(), 'utf8')) as unknown[];
    expect(stored).toEqual([{ ownerId: child.metadata?.[LIVETEST_CHILD_OWNER_KEY], folder: expect.stringMatching(/^orphan-/) }]);
    expect(statSync(recordFile()).mode & 0o777).toBe(0o600);
    expect(folders()).toHaveLength(1);
  });

  it(`allows ${ORPHAN_LIMIT} at once and refuses another`, async () => {
    await orphans.run('make');
    await orphans.run('make');
    await expect(orphans.run('make')).rejects.toThrow(/already has 2 restart orphans/);
    expect(instances.size).toBe(2);
    expect(folders()).toHaveLength(2);
  });

  it('leaves no folder, claim or record when the stand-in cannot start', async () => {
    createFails = true;
    await expect(orphans.run('make')).rejects.toThrow('No stand-in could start');
    expect(folders()).toEqual([]);
    expect(existsSync(recordFile())).toBe(false);
    createFails = false;
    await expect(orphans.run('make')).resolves.toMatchObject({ records: 1 });
  });
});

describe('across a restart', () => {
  it('has the identity but no live child after the restart, and restore makes it again for the same owner', async () => {
    await orphans.run('make');
    const before = [...instances.values()][0]!;
    const owner = before.metadata?.[LIVETEST_CHILD_OWNER_KEY];
    restart();
    expect(live()).toEqual([]);
    expect(await orphans.run('status')).toMatchObject({ records: 1, children: [{ childId: before.id, status: 'terminated' }] });

    const restored = await orphans.run('restore');
    expect(restored.restored).toBe(1);
    const after = live();
    expect(after).toHaveLength(1);
    expect(after[0]!.id).not.toBe(before.id);
    expect(after[0]!.metadata?.[LIVETEST_CHILD_OWNER_KEY]).toBe(owner);
    expect(isLiveTestQuestionFolder(after[0]!.workingDirectory)).toBe(true);
    expect(await orphans.run('restore')).toMatchObject({ restored: 0 });
    expect(live()).toHaveLength(1);
  });

  it('restores nothing when nothing was made', async () => {
    expect(await orphans.run('restore')).toMatchObject({ restored: 0, records: 0, children: [] });
  });

  it('does not touch the copy in a restart where the identity file is gone', async () => {
    await orphans.run('make');
    restart();
    rmSync(recordFile());
    expect(await orphans.run('restore')).toMatchObject({ restored: 0 });
    expect(live()).toEqual([]);
  });
});

describe('records that were tampered with', () => {
  const tamper = (content: string): void => { mkdirSync(callersFolder(), { recursive: true }); writeFileSync(recordFile(), content); };

  it('refuses a record naming a live session as owner', async () => {
    tamper(JSON.stringify([{ ownerId: 'retired-owner-00000000-0000-4000-8000-000000000001', folder: 'orphan-abcdef' }]));
    instances.set('retired-owner-00000000-0000-4000-8000-000000000001', { id: 'retired-owner-00000000-0000-4000-8000-000000000001', status: 'idle', outputBuffer: [] });
    await expect(orphans.run('restore')).rejects.toThrow(/live session/);
    expect(live().map(instance => instance.id)).toEqual(['retired-owner-00000000-0000-4000-8000-000000000001']);
  });

  it.each([
    ['an owner that is not a retired id', [{ ownerId: 'prod-session', folder: 'orphan-abcdef' }]],
    ['a folder that climbs out', [{ ownerId: 'retired-owner-00000000-0000-4000-8000-000000000001', folder: '../outside' }]],
    ['an extra field', [{ ownerId: 'retired-owner-00000000-0000-4000-8000-000000000001', folder: 'orphan-abcdef', cmd: 'rm' }]],
    ['too many records', Array.from({ length: 3 }, (_, index) => ({ ownerId: `retired-owner-00000000-0000-4000-8000-00000000000${index}`, folder: `orphan-abcde${index}` }))],
  ])('refuses %s and makes nothing', async (_name, records) => {
    tamper(JSON.stringify(records));
    await expect(orphans.run('restore')).rejects.toThrow(/malformed/);
    await expect(orphans.run('make')).rejects.toThrow(/malformed/);
    expect(instances.size).toBe(0);
  });

  it('refuses unreadable JSON, and status still answers', async () => {
    tamper('{nope');
    await expect(orphans.run('restore')).rejects.toThrow(/not valid JSON/);
    expect(await orphans.run('status')).toMatchObject({ records: null, children: [] });
  });

  it('refuses to make a child in a folder that is a link', async () => {
    const outside = realpathSync(mkdtempSync('/tmp/aio-lt-child-orphan-outside-'));
    outsiders.push(outside);
    mkdirSync(callersFolder(), { recursive: true });
    symlinkSync(outside, join(callersFolder(), 'orphan-abcdef'));
    tamper(JSON.stringify([{ ownerId: 'retired-owner-00000000-0000-4000-8000-000000000001', folder: 'orphan-abcdef' }]));
    await expect(orphans.run('restore')).rejects.toThrow(/not a plain folder/);
    expect(instances.size).toBe(0);
  });
});

describe('clear', () => {
  it('ends only what this control made and deletes only its own folders and record', async () => {
    await orphans.run('make');
    const mine = [...instances.values()][0]!;
    // Real sessions that merely look similar: a caller, an ordinary child, and a child with the owner mark but not the fixture mark.
    instances.set('caller', { id: 'caller', status: 'idle', outputBuffer: [], metadata: { planQueueRole: 'worker' } });
    instances.set('real-child', { id: 'real-child', status: 'idle', outputBuffer: [], metadata: { [LIVETEST_CHILD_OWNER_KEY]: 'caller' } });
    instances.set('lookalike', { id: 'lookalike', status: 'idle', outputBuffer: [], metadata: { [LIVETEST_CHILD_OWNER_KEY]: 'gone' } });
    const unrelated = join(callersFolder(), 'caller-keep');
    mkdirSync(unrelated);

    const result = await orphans.run('clear');
    expect(result).toMatchObject({ cleared: 1, records: 0 });
    expect(terminated).toEqual([mine.id]);
    expect(live().map(instance => instance.id).sort()).toEqual(['caller', 'lookalike', 'real-child']);
    expect(folders()).toEqual([]);
    expect(existsSync(recordFile())).toBe(false);
    expect(existsSync(unrelated)).toBe(true);
    expect(isLiveTestQuestionFolder(mine.workingDirectory)).toBe(false);
  });

  it('clears a malformed record too', async () => {
    mkdirSync(join(callersFolder(), 'orphan-abcdef'), { recursive: true });
    writeFileSync(recordFile(), '{nope');
    await orphans.run('clear');
    expect(folders()).toEqual([]);
    expect(existsSync(recordFile())).toBe(false);
  });

  it('never deletes through a link', async () => {
    const outside = realpathSync(mkdtempSync('/tmp/aio-lt-child-orphan-outside-'));
    outsiders.push(outside);
    writeFileSync(join(outside, 'keep.txt'), 'keep');
    mkdirSync(callersFolder(), { recursive: true });
    symlinkSync(outside, join(callersFolder(), 'orphan-abcdef'));
    await expect(orphans.run('clear')).rejects.toThrow('left alone');
    expect(existsSync(join(outside, 'keep.txt'))).toBe(true);
    expect(lstatSync(join(callersFolder(), 'orphan-abcdef')).isSymbolicLink()).toBe(true);
  });
});

describe('the next child start', () => {
  const runs = new Map<string, RunLike>([['run-live', { kind: 'livetests', status: 'running', config: DEFAULT_PLAN_QUEUE_CONFIG.livetests }]]);
  let workdir: string;
  let service: LivetestChildService;

  function liveCaller(id: string): void {
    instances.set(id, {
      id, status: 'idle', outputBuffer: [], provider: 'opencode', workingDirectory: workdir, executionLocation: { type: 'local' },
      metadata: { planQueueRole: 'worker', planQueueRunId: 'run-live' },
    });
  }

  beforeEach(() => {
    workdir = realpathSync(mkdtempSync('/tmp/aio-lt-child-orphan-work-'));
    outsiders.push(workdir);
    const base = deps();
    service = new LivetestChildService({
      instances: {
        ...base.instances,
        // The real manager deletes a session it ends, so it is gone from the list rather than left `terminated`.
        terminateInstance: vi.fn(async (id: string) => { terminated.push(id); instances.delete(id); }),
        sendInput: vi.fn(async (): Promise<void> => undefined),
        createInstance: vi.fn(async (config: { metadata?: Record<string, unknown>; workingDirectory: string }) => {
          const id = `child-${++created}`;
          instances.set(id, { id, status: 'idle', outputBuffer: [], provider: 'codex', hardened: true, metadata: config.metadata, workingDirectory: config.workingDirectory });
          return { id };
        }),
      },
      isProviderExcluded: () => false,
      resolveWorker: () => ({ error: 'No worker computers in this test.' }),
      getRun: id => runs.get(id) ?? null,
    });
  });

  it('ends the orphan, even after a restart, and leaves a valid caller and its child alone', async () => {
    liveCaller('caller-valid');
    const valid = await service.start('caller-valid', { provider: 'codex', task: 'Say hello.' });
    await orphans.run('make');
    restart();
    // The restart ended everything; a new valid caller and child exist alongside the restored orphan.
    liveCaller('caller-after');
    const validAfter = await service.start('caller-after', { provider: 'codex', task: 'Say hello.' });
    await orphans.run('restore');
    const orphan = live().find(instance => instance.metadata?.[ORPHAN_FIXTURE_MARK] === true)!;
    expect(orphan).toBeDefined();
    expect(valid.childId).not.toBe(validAfter.childId);

    liveCaller('caller-next');
    await service.start('caller-next', { provider: 'codex', task: 'Say hello again.' });

    expect(instances.has(orphan.id)).toBe(false);
    expect(terminated).toEqual([orphan.id]);
    expect(instances.get(validAfter.childId)!.status).toBe('idle');
    expect(instances.get('caller-after')!.status).toBe('idle');
    expect(instances.get('caller-next')!.status).toBe('idle');
    expect(await orphans.run('status')).toMatchObject({ children: expect.arrayContaining([expect.objectContaining({ childId: orphan.id, status: 'removed', ownerPresent: false })]) });
  });

  it('ends the orphan even when the start itself is refused', async () => {
    await orphans.run('make');
    const orphan = [...instances.values()][0]!;
    liveCaller('caller-valid');
    await expect(service.start('caller-valid', { provider: 'not-a-provider', task: 'x' })).rejects.toThrow(/Cannot start a hardened test child/);
    expect(instances.has(orphan.id)).toBe(false);
    expect(await orphans.run('status')).toMatchObject({ children: [{ childId: orphan.id, status: 'removed', ownerPresent: false }] });
    expect(instances.get('caller-valid')!.status).toBe('idle');
  });

  it('is not reached by a session that is not a live-test worker or checker', async () => {
    await orphans.run('make');
    const orphan = [...instances.values()][0]!;
    instances.set('user', { id: 'user', status: 'idle', outputBuffer: [], metadata: {} });
    await expect(service.start('user', { provider: 'codex', task: 'x' })).rejects.toThrow(/Only a Plan Queue live-test worker or checker/);
    expect(orphan.status).toBe('idle');
  });
});
