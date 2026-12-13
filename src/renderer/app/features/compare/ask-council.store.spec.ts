import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CompareIpcService } from '../../core/services/ipc/compare-ipc.service';
import type { CouncilRun } from '../../core/services/ipc/compare-ipc.service';
import { AskCouncilStore } from './ask-council.store';
import { FeatureUsageService } from '../../shared/tips/feature-usage.service';

function makeRun(overrides: Partial<CouncilRun> = {}): CouncilRun {
  return {
    id: 'council-1',
    prompt: 'test prompt',
    createdAt: 1,
    members: [
      { provider: 'claude', status: 'succeeded', answer: 'Claude says hi', durationMs: 100 },
      { provider: 'antigravity', status: 'running' },
    ],
    cancelled: false,
    ...overrides,
  };
}

function makeIpc(overrides: Partial<Record<keyof CompareIpcService, unknown>> = {}) {
  return {
    compareListProviders: vi.fn().mockResolvedValue({ success: true, data: ['claude', 'antigravity'] }),
    compareGetRun: vi.fn().mockResolvedValue({ success: true, data: null }),
    compareStart: vi.fn(),
    compareCancel: vi.fn(),
    compareSynthesize: vi.fn(),
    onCompareRunUpdated: vi.fn(() => () => undefined),
    ...overrides,
  };
}

function setupStore(ipc: ReturnType<typeof makeIpc>): AskCouncilStore {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [AskCouncilStore, { provide: CompareIpcService, useValue: ipc }],
  });
  return TestBed.inject(AskCouncilStore);
}

describe('AskCouncilStore', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    localStorage.removeItem('working-tips:v1');
  });

  describe('initialize()', () => {
    it('loads providers and rehydrates the latest run', async () => {
      const ipc = makeIpc({
        compareGetRun: vi.fn().mockResolvedValue({ success: true, data: makeRun() }),
      });
      const store = setupStore(ipc);

      await store.initialize();

      expect(store.availableProviders()).toEqual(['claude', 'antigravity']);
      expect(store.run()?.id).toBe('council-1');
    });

    it('leaves run null when there is nothing to rehydrate', async () => {
      const store = setupStore(makeIpc());
      await store.initialize();
      expect(store.run()).toBeNull();
    });

    it('is idempotent — a second call does not re-fetch', async () => {
      const ipc = makeIpc();
      const store = setupStore(ipc);
      await store.initialize();
      await store.initialize();
      expect(ipc.compareListProviders).toHaveBeenCalledOnce();
    });
  });

  describe('derived member signals', () => {
    it('isRunning is true while any member is queued or running', async () => {
      const store = setupStore(makeIpc());
      await store.initialize();
      const ipc2 = makeIpc({
        compareStart: vi.fn().mockResolvedValue({ success: true, data: makeRun() }),
      });
      const store2 = setupStore(ipc2);
      await store2.initialize();
      await store2.start('hi', ['claude', 'antigravity']);

      expect(store2.isRunning()).toBe(true);
      expect(store2.succeededMembers()).toHaveLength(1);
    });

    it('canSynthesize requires at least 2 succeeded members', async () => {
      const oneDone = makeRun({ members: [{ provider: 'claude', status: 'succeeded', answer: 'x' }] });
      const ipc = makeIpc({ compareStart: vi.fn().mockResolvedValue({ success: true, data: oneDone }) });
      const store = setupStore(ipc);
      await store.initialize();
      await store.start('hi', ['claude']);
      expect(store.canSynthesize()).toBe(false);

      const twoDone = makeRun({
        members: [
          { provider: 'claude', status: 'succeeded', answer: 'x' },
          { provider: 'antigravity', status: 'succeeded', answer: 'y' },
        ],
      });
      const ipc2 = makeIpc({ compareStart: vi.fn().mockResolvedValue({ success: true, data: twoDone }) });
      const store2 = setupStore(ipc2);
      await store2.initialize();
      await store2.start('hi', ['claude', 'antigravity']);
      expect(store2.canSynthesize()).toBe(true);
    });

    it('canSynthesize does not require every member to be finished (N-1 progressive synthesis)', async () => {
      const run = makeRun({
        members: [
          { provider: 'claude', status: 'succeeded', answer: 'x' },
          { provider: 'antigravity', status: 'succeeded', answer: 'y' },
          { provider: 'codex', status: 'running' },
        ],
      });
      const ipc = makeIpc({ compareStart: vi.fn().mockResolvedValue({ success: true, data: run }) });
      const store = setupStore(ipc);
      await store.initialize();
      await store.start('hi', ['claude', 'antigravity', 'codex']);

      expect(store.isRunning()).toBe(true);
      expect(store.canSynthesize()).toBe(true);
    });
  });

  describe('start()', () => {
    it('sets the run from a successful compareStart response', async () => {
      const run = makeRun();
      const ipc = makeIpc({ compareStart: vi.fn().mockResolvedValue({ success: true, data: run }) });
      const store = setupStore(ipc);
      await store.initialize();

      await store.start('hi', ['claude', 'antigravity'], '/tmp/wd');

      expect(ipc.compareStart).toHaveBeenCalledWith({ prompt: 'hi', providers: ['claude', 'antigravity'], workingDirectory: '/tmp/wd' });
      expect(store.run()).toEqual(run);
      expect(TestBed.inject(FeatureUsageService).count('ask-council')).toBe(1);
    });

    it('sets errorMessage on failure and leaves run untouched', async () => {
      const ipc = makeIpc({
        compareStart: vi.fn().mockResolvedValue({ success: false, error: { message: 'no providers' } }),
      });
      const store = setupStore(ipc);
      await store.initialize();

      await store.start('hi', ['claude']);

      expect(store.errorMessage()).toBe('no providers');
      expect(store.run()).toBeNull();
      expect(TestBed.inject(FeatureUsageService).count('ask-council')).toBe(0);
    });
  });

  describe('cancel()', () => {
    it('replaces the run with the cancelled snapshot returned by the IPC call', async () => {
      const run = makeRun();
      const cancelled = { ...run, cancelled: true };
      const ipc = makeIpc({
        compareStart: vi.fn().mockResolvedValue({ success: true, data: run }),
        compareCancel: vi.fn().mockResolvedValue({ success: true, data: cancelled }),
      });
      const store = setupStore(ipc);
      await store.initialize();
      await store.start('hi', ['claude']);

      await store.cancel();

      expect(ipc.compareCancel).toHaveBeenCalledWith(run.id);
      expect(store.run()?.cancelled).toBe(true);
    });

    it('is a no-op when there is no active run', async () => {
      const ipc = makeIpc();
      const store = setupStore(ipc);
      await store.initialize();
      await store.cancel();
      expect(ipc.compareCancel).not.toHaveBeenCalled();
    });
  });

  describe('synthesize()', () => {
    it('does nothing when canSynthesize is false', async () => {
      const run = makeRun({ members: [{ provider: 'claude', status: 'succeeded', answer: 'x' }] });
      const ipc = makeIpc({ compareStart: vi.fn().mockResolvedValue({ success: true, data: run }) });
      const store = setupStore(ipc);
      await store.initialize();
      await store.start('hi', ['claude']);

      await store.synthesize('consensus');

      expect(ipc.compareSynthesize).not.toHaveBeenCalled();
    });

    it('calls compareSynthesize with the run id and method, and stores the result', async () => {
      const run = makeRun({
        members: [
          { provider: 'claude', status: 'succeeded', answer: 'x' },
          { provider: 'antigravity', status: 'succeeded', answer: 'y' },
        ],
      });
      const synthesized = { ...run, synthesis: { method: 'consensus' as const, text: 'merged', attribution: [], generatedAt: 1 } };
      const ipc = makeIpc({
        compareStart: vi.fn().mockResolvedValue({ success: true, data: run }),
        compareSynthesize: vi.fn().mockResolvedValue({ success: true, data: synthesized }),
      });
      const store = setupStore(ipc);
      await store.initialize();
      await store.start('hi', ['claude', 'antigravity']);

      await store.synthesize('consensus');

      expect(ipc.compareSynthesize).toHaveBeenCalledWith({ runId: run.id, method: 'consensus' });
      expect(store.synthesis()?.text).toBe('merged');
    });
  });

  describe('live updates', () => {
    it('only applies onCompareRunUpdated events matching the current run id', async () => {
      const run = makeRun();
      let pushUpdate: ((run: CouncilRun) => void) | undefined;
      const ipc = makeIpc({
        compareStart: vi.fn().mockResolvedValue({ success: true, data: run }),
        onCompareRunUpdated: vi.fn((cb: (run: CouncilRun) => void) => {
          pushUpdate = cb;
          return () => undefined;
        }),
      });
      const store = setupStore(ipc);
      await store.initialize();
      await store.start('hi', ['claude', 'antigravity']);

      pushUpdate?.({ ...run, id: 'some-other-run', cancelled: true });
      expect(store.run()?.cancelled).toBe(false);

      const updatedSameRun = { ...run, members: [{ ...run.members[0] }, { provider: 'antigravity', status: 'succeeded' as const, answer: 'done' }] };
      pushUpdate?.(updatedSameRun);
      expect(store.members().find((m) => m.provider === 'antigravity')?.status).toBe('succeeded');
    });

    it('LT-197: a run-updated push that races ahead of compareStart()\'s own response is not lost', async () => {
      // Live-reproduced 2026-08-18: startRun() on the main side is synchronous
      // and returns the initial all-queued snapshot, but member execution
      // begins immediately after via a fire-and-forget async call whose first
      // action is a 'running' patch pushed over a *separate* IPC channel with
      // no ordering guarantee against the invoke() round-trip. This test
      // simulates that race by holding compareStart()'s promise open and
      // firing the push first.
      const run = makeRun({ members: [{ provider: 'claude', status: 'queued' }, { provider: 'antigravity', status: 'queued' }] });
      let pushUpdate: ((run: CouncilRun) => void) | undefined;
      let resolveStart!: (value: { success: true; data: CouncilRun }) => void;
      const ipc = makeIpc({
        compareStart: vi.fn(() => new Promise((resolve) => { resolveStart = resolve; })),
        onCompareRunUpdated: vi.fn((cb: (run: CouncilRun) => void) => {
          pushUpdate = cb;
          return () => undefined;
        }),
      });
      const store = setupStore(ipc);
      await store.initialize();

      const startPromise = store.start('hi', ['claude', 'antigravity']);

      // The 'running' push for the new run arrives BEFORE start()'s own
      // response — the store does not know the run's id yet.
      const racedRunningUpdate = { ...run, members: [{ provider: 'claude', status: 'running' as const }, { provider: 'antigravity', status: 'queued' as const }] };
      pushUpdate?.(racedRunningUpdate);
      // Not applied yet — store doesn't recognize the id and isn't done starting.
      expect(store.run()).toBeNull();

      // Now compareStart()'s invoke() round-trip finally resolves with the
      // stale all-queued snapshot it was holding the whole time.
      resolveStart({ success: true, data: run });
      await startPromise;

      // The buffered, fresher 'running' update must win — not the stale
      // all-queued response.
      expect(store.members().find((m) => m.provider === 'claude')?.status).toBe('running');
    });
  });

  describe('clearRun()', () => {
    it('resets run and errorMessage', async () => {
      const run = makeRun();
      const ipc = makeIpc({ compareStart: vi.fn().mockResolvedValue({ success: true, data: run }) });
      const store = setupStore(ipc);
      await store.initialize();
      await store.start('hi', ['claude']);

      store.clearRun();

      expect(store.run()).toBeNull();
      expect(store.errorMessage()).toBeNull();
    });
  });
});
