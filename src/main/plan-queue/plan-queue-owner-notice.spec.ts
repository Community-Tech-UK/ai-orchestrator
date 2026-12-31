/**
 * A run's sessions get no browser or desktop control while its parent session carries the Linear mark. The queue says
 * so, and a move to an ordinary session gives the sessions started afterwards both back.
 */
import { describe, expect, it, vi } from 'vitest';
import type { PlanQueueRunDto } from '@contracts/schemas/plan-queue';
import type { AgentProfile } from '../../shared/types/agent.types';
import type { Instance } from '../../shared/types/instance.types';
import { SET_ASIDE_FOLDER_METADATA } from '../../shared/utils/plan-queue-set-aside-agent';
import { buildInstanceRecord } from '../instance/lifecycle/instance-create-builder';
import { mcpServersSkippedForRole } from '../instance/lifecycle/mcp-role-policy';
import { withOwnerToolNotice } from './plan-queue-messages';
import { createPlanQueueToolOperations } from './plan-queue-tool-operations';
import {
  coordinator, fake, planDoc, never, repo, store, triageAllReady,
  type FakeInstance,
} from './plan-queue-coordinator.test-helpers';

vi.mock('./plan-queue-gate-receipts', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withScriptedGates(await original()));
vi.mock('./plan-queue-landing', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withLandingHooks(await original()));
vi.mock('../workspace/git/worktree-integration', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withPromotionHook(await original()));
vi.mock('../core/config/settings-manager', () => ({ getSettingsManager: () => ({ getAll: () => ({}), get: () => undefined }) }));

const AGENT: AgentProfile = {
  id: 'build', name: 'Build', description: 'Build mode', mode: 'build', color: '#10b981', icon: 'hammer',
  permissions: { read: 'allow', write: 'allow', bash: 'allow', web: 'allow', task: 'allow' }, builtin: true,
};

/** The servers the app would leave out of this queue session, built from its real create config under its real parent. */
function serversSkippedFor(session: FakeInstance): string[] {
  const record = buildInstanceRecord(session.config, AGENT, {
    defaultYoloMode: false, getParent: (id) => fake.getInstance(id) as unknown as Instance | undefined,
  });
  return [...mcpServersSkippedForRole(record)].sort();
}

const workers = (): FakeInstance[] => fake.created.filter((session) => session.role === 'worker');

async function nextWorker(after: number): Promise<FakeInstance> {
  await vi.waitFor(() => expect(workers().length).toBeGreaterThan(after), { timeout: 15_000, interval: 25 });
  return workers()[after];
}

describe('Plan Queue parent session that withholds the browser', { timeout: 60_000 }, () => {
  it('says so while a Set aside session owns a plain run, and a move to an ordinary session ends it', async () => {
    planDoc('2026-01-01-owner-notice');
    const first = fake.addParent();
    fake.scripts.triage = never;
    fake.scripts.worker = never;
    const { run } = await coordinator.startRun({ parentInstanceId: first.id, kind: 'plans' });
    await coordinator._whenSettledForTesting();
    expect(coordinator.getRunDto(run.id)).not.toHaveProperty('ownerWithholdsBrowser');

    const setAside = fake.addParent();
    setAside.metadata = { [SET_ASIDE_FOLDER_METADATA]: repo };
    await coordinator.control({ action: 'pause', runId: run.id });
    await coordinator.control({ action: 'handover', runId: run.id, targetInstanceId: setAside.id });
    expect(store.getRun(run.id)?.config.linearRunSession).toBeUndefined();
    expect(coordinator.getRunDto(run.id)?.ownerWithholdsBrowser).toBe(true);
    expect(coordinator.listRunDtos().find((listed) => listed.id === run.id)?.ownerWithholdsBrowser).toBe(true);
    expect(createPlanQueueToolOperations(() => coordinator).status(setAside.id, run.id))
      .toMatchObject({ ownerNotice: expect.stringContaining('James can move the run to an ordinary session') });

    fake.scripts.triage = triageAllReady;
    await coordinator.control({ action: 'resume', runId: run.id });
    const held = await nextWorker(0);
    expect(held.config.parentId).toBe(setAside.id);
    expect(serversSkippedFor(held)).toEqual(['browser', 'desktop']);

    await coordinator.control({ action: 'pause', runId: run.id });
    const ordinary = fake.addParent();
    const before = workers().length;
    await coordinator.control({ action: 'handover', runId: run.id, targetInstanceId: ordinary.id });
    expect(coordinator.getRunDto(run.id)).not.toHaveProperty('ownerWithholdsBrowser');
    expect(createPlanQueueToolOperations(() => coordinator).status(ordinary.id, run.id)).not.toHaveProperty('ownerNotice');

    await coordinator.control({ action: 'resume', runId: run.id });
    const freed = await nextWorker(before);
    expect(freed.config.parentId).toBe(ordinary.id);
    expect(serversSkippedFor(freed)).toEqual([]);
  });
});

describe('withOwnerToolNotice', () => {
  const marked = { linearRunSession: true };
  const parked = { state: 'parked', discardedAt: null };
  const run = (changes: Record<string, unknown> = {}): PlanQueueRunDto => ({
    id: 'run', parentInstanceId: 'owner', kind: 'livetests', status: 'running', config: {}, items: [], ...changes,
  } as unknown as PlanQueueRunDto);
  const noticed = (dto: PlanQueueRunDto, metadata: Record<string, unknown> | undefined, live = true): boolean =>
    withOwnerToolNotice(dto, {
      getInstance: (id) => live && id === 'owner' ? { id, status: 'idle', outputBuffer: [], metadata } : undefined,
    }).ownerWithholdsBrowser === true;

  it.each([
    ['a parent marked for Linear work', run(), marked, true],
    ['a Set aside parent, marked by its folder', run({ kind: 'plans' }), { [SET_ASIDE_FOLDER_METADATA]: '/repo' }, true],
    ['a paused run', run({ status: 'paused' }), marked, true],
    ['a finished run holding set-aside work', run({ status: 'completed', items: [parked] }), marked, true],
    ['an ordinary parent', run(), {}, false],
    ['a run of tickets, restricted wherever it moves', run({ kind: 'tickets' }), marked, false],
    ['a run a Linear run session started, restricted wherever it moves', run({ config: { linearRunSession: true } }), marked, false],
    ['a finished run with nothing left', run({ status: 'completed' }), marked, false],
    ['a finished run whose set-aside job was discarded', run({ status: 'cancelled', items: [{ state: 'parked', discardedAt: 1 }] }), marked, false],
  ])('%s', (_name, dto, metadata, expected) => {
    expect(noticed(dto, metadata)).toBe(expected);
  });

  it('says nothing about a parent that has gone, whose sessions start unmarked', () => {
    expect(noticed(run(), marked, false)).toBe(false);
  });
});
