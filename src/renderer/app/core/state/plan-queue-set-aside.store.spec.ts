import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanQueueSetAsideProject } from '@contracts/schemas/plan-queue';
import { setAsideCountsTotal, setAsideSummaryLine } from '../../../../shared/utils/plan-queue-set-aside-status';
import { followed, followedJob, progressOf } from '../../features/plan-queue/plan-queue-set-aside.test-helpers';
import { PlanQueueIpcService } from '../services/ipc/plan-queue-ipc.service';
import { PlanQueueSetAsideStore } from './plan-queue-set-aside.store';

describe('PlanQueueSetAsideStore', () => {
  let changed: (project: PlanQueueSetAsideProject) => void;
  const order: string[] = [];
  const ipc = {
    setAsideList: vi.fn(), startSetAsideAgent: vi.fn(), setAsideStop: vi.fn(), setAsideCheckAgain: vi.fn(),
    onSetAsideChanged: vi.fn((cb: typeof changed) => { order.push('listen'); changed = cb; return () => undefined; }),
  };
  const answer = (...projects: PlanQueueSetAsideProject[]) => ({ success: true, data: { projects } });
  const at = (revision: number, status: Parameters<typeof followedJob>[1] = 'working', overrides = {}) => followed(progressOf('/work/a', [followedJob('a', status)], { revision, ...overrides }));
  let store: PlanQueueSetAsideStore;

  beforeEach(() => {
    vi.clearAllMocks();
    order.length = 0;
    ipc.setAsideList.mockImplementation(async () => { order.push('load'); return answer(at(1)); });
    ipc.startSetAsideAgent.mockResolvedValue({ success: true, data: { projects: [] } });
    ipc.setAsideStop.mockResolvedValue({ success: true, data: null });
    ipc.setAsideCheckAgain.mockResolvedValue({ success: true, data: null });
    TestBed.configureTestingModule({ providers: [{ provide: PlanQueueIpcService, useValue: ipc }] });
    store = TestBed.inject(PlanQueueSetAsideStore);
  });

  it('listens before it loads, once, and ignores a delayed older snapshot', async () => {
    let reply!: (value: unknown) => void;
    ipc.setAsideList.mockImplementationOnce(() => { order.push('load'); return new Promise((resolve) => { reply = resolve; }); });
    const loading = store.load();
    expect(order).toEqual(['listen', 'load']);
    changed(at(5, 'landed', { state: 'finished', endedAt: 200 }));
    reply(answer(at(4)));
    await loading;
    expect(store.projects()[0].progress).toMatchObject({ revision: 5, state: 'finished' });
    changed(at(3));
    expect(store.projects()[0].progress?.revision).toBe(5);
    await store.load();
    expect(ipc.onSetAsideChanged).toHaveBeenCalledTimes(1);
  });

  it('keeps the last good figures when a read fails, says so, and recovers on Retry', async () => {
    await store.load();
    ipc.setAsideList.mockResolvedValueOnce({ success: false, error: { message: 'Database busy' } });
    await store.load();
    expect(store.loadError()).toBe('Database busy');
    expect(store.projects()[0].progress?.revision).toBe(1);

    changed({ ok: false, workspaceCwd: '/work/a', message: 'Could not check progress.' });
    expect(store.projects()[0]).toMatchObject({ problem: 'Could not check progress.', progress: { revision: 1 } });
    await store.load();
    expect(store.loadError()).toBeNull();
    expect(store.projects()[0].problem).toBeNull();

    ipc.setAsideList.mockRejectedValueOnce(new Error('Gone'));
    await store.load();
    expect(store.loadError()).toBe('Gone');
  });

  it('presses once for every project and keeps each result, including the one that failed', async () => {
    const results = [{ workspaceCwd: '/work/a', outcome: 'started', jobs: 1, added: 1, instanceId: 'x', message: null },
      { workspaceCwd: '/work/b', outcome: 'failed', jobs: 2, added: 2, instanceId: null, message: 'No provider.' }];
    let reply!: (value: unknown) => void;
    ipc.startSetAsideAgent.mockReturnValue(new Promise((resolve) => { reply = resolve; }));
    const pressing = store.start();
    void store.start();
    expect(store.startingAll()).toBe(true);
    reply({ success: true, data: { projects: results } });
    await pressing;
    expect(ipc.startSetAsideAgent.mock.calls).toEqual([[undefined]]);
    expect(store.startingAll()).toBe(false);
    expect(store.lastStart()).toEqual(results);
    // The durable request is read again even if no change message arrived.
    expect(ipc.setAsideList).toHaveBeenCalledTimes(1);
  });

  it('drops what a press did once it is no longer so', async () => {
    const result = (outcome: string) => ({ workspaceCwd: '/work/a', outcome, jobs: 1, added: 1, instanceId: 'x', message: null });
    const press = async (outcome: string): Promise<void> => {
      ipc.startSetAsideAgent.mockResolvedValue({ success: true, data: { projects: [result(outcome)] } });
      await store.start();
      expect(store.lastStart()).toHaveLength(1);
    };
    ipc.setAsideList.mockResolvedValue(answer(at(1, 'working', { agent: { status: 'failed', instanceId: null, problem: 'No provider.' } })));
    await press('failed');
    changed(at(2));
    expect(store.lastStart()).toEqual([]);
    await press('started');
    changed(at(3, 'landed', { state: 'finished', endedAt: 200 }));
    expect(store.lastStart()).toEqual([]);
    changed(at(4));
    await press('joined');
    await store.checkAgain('/work/a');
    changed(at(5));
    expect(store.lastStart()).toEqual([]);
  });

  it('drops the last press and its refusal when the tab is opened again', async () => {
    ipc.startSetAsideAgent.mockResolvedValue({ success: true, data: { projects: [{ workspaceCwd: '/work/a', outcome: 'started', jobs: 1, added: 1, instanceId: 'x', message: null }] } });
    await store.start();
    store.reportFailure('That session is no longer in History.');
    expect(store.lastStart()).toHaveLength(1);
    await store.opened();
    expect([store.lastStart(), store.actionError()]).toEqual([[], null]);
    expect(ipc.setAsideList).toHaveBeenCalledTimes(2);
  });

  it('starts one project, stops and checks again, and reports a refusal', async () => {
    await store.start('/work/a');
    expect(ipc.startSetAsideAgent).toHaveBeenCalledWith('/work/a');
    expect(store.startingFolders().size).toBe(0);
    await store.checkAgain('/work/a', 'a');
    await store.checkAgain('/work/a');
    expect(ipc.setAsideCheckAgain.mock.calls).toEqual([[{ workspaceCwd: '/work/a', itemId: 'a' }], [{ workspaceCwd: '/work/a' }]]);
    ipc.setAsideStop.mockResolvedValueOnce({ success: false, error: { message: 'Harness is not following that project.' } });
    await store.stop('/work/a');
    expect(store.actionError()).toBe('Harness is not following that project.');
    await store.stop('/work/a');
    expect(store.actionError()).toBeNull();
  });

  it('adds up every project of the same piece of work, and leaves an old report out of the figures', async () => {
    const many = (folder: string, count: number, status: Parameters<typeof followedJob>[1]) => Array.from({ length: count }, (_, index) => followedJob(`${folder}-${index}`, status));
    ipc.setAsideList.mockResolvedValue(answer(
      followed(progressOf('/work/a', many('a', 25, 'working'))),
      followed(progressOf('/work/b', many('b', 10, 'landed'), { state: 'finished', endedAt: 150 })),
      followed(progressOf('/work/c', [...many('c', 5, 'needs-you'), followedJob('repair', 'waiting-worker', { role: 'linked' })], { state: 'stopped', endedAt: 160 })),
      followed(progressOf('/work/old', many('old', 7, 'landed'), { state: 'finished', startedAt: 1, endedAt: 50 })),
    ));
    await store.load();
    expect(setAsideCountsTotal(store.counts())).toBe(40);
    expect(setAsideSummaryLine(store.counts())).toBe('Of 40 documents, 10 finished, 25 in progress and 5 need you.');
    expect(store.projects()).toHaveLength(4);
  });

  it('shows a job two projects follow under the one whose list it was on', async () => {
    ipc.setAsideList.mockResolvedValue(answer(
      followed(progressOf('/work/a', [followedJob('shared', 'working', { role: 'linked' })])),
      followed(progressOf('/work/b', [followedJob('shared', 'working')])),
      followed(progressOf('/work/c', [followedJob('shared', 'working', { role: 'linked' })])),
    ));
    await store.load();
    expect(store.jobs().get('shared')).toMatchObject({ folder: '/work/b', group: 'in-progress' });
  });
});
