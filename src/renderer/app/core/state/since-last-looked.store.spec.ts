import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SinceLastLookedSummary } from '../../../../shared/types/since-last-looked.types';
import { ElectronIpcService } from '../services/ipc/electron-ipc.service';
import { SinceLastLookedStore } from './since-last-looked.store';

const SUMMARY: SinceLastLookedSummary = {
  since: 10,
  now: 20,
  finished: { total: 31, jobs: [] },
  lines: [{ key: 'a', text: 'One', at: 11 }, { key: 'b', text: 'Two', at: 12 }],
  loops: [{
    runId: 'run', chatId: 'chat', goal: 'Goal', outcome: 'finished', status: 'completed', iterations: 1,
    durationMs: 1, costCents: 0, outstandingCount: 0, endReason: null,
  }],
};
const LATER: SinceLastLookedSummary = { since: 20, now: 30, finished: { total: 0, jobs: [] }, lines: [], loops: [] };

describe('SinceLastLookedStore', () => {
  const api = { sinceLastLookedGet: vi.fn(), sinceLastLookedMark: vi.fn() };
  let store: SinceLastLookedStore;

  beforeEach(() => {
    api.sinceLastLookedGet.mockReset().mockResolvedValue({ success: true, data: SUMMARY });
    api.sinceLastLookedMark.mockReset().mockResolvedValue({ success: true });
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{ provide: ElectronIpcService, useValue: { getApi: () => api } }],
    });
    store = TestBed.inject(SinceLastLookedStore);
  });

  it('starts empty, then holds what main built', async () => {
    expect(store.summary()).toBeNull();
    expect(store.counts()).toEqual({ finished: 0, other: 0 });
    await store.refresh();
    expect(store.summary()).toEqual(SUMMARY);
    // Finished counts every job, not only the ones listed; other counts added lines and loop runs together.
    expect(store.counts()).toEqual({ finished: 31, other: 3 });
  });

  it('keeps the last summary when a read fails', async () => {
    await store.refresh();
    api.sinceLastLookedGet.mockResolvedValue({ success: false, error: { message: 'no' } });
    await store.refresh();
    expect(store.summary()).toEqual(SUMMARY);
  });

  it('marks the summary\'s own time, then reads again', async () => {
    await store.refresh();
    api.sinceLastLookedGet.mockResolvedValue({ success: true, data: LATER });
    await store.markLooked();
    expect(api.sinceLastLookedMark).toHaveBeenCalledExactlyOnceWith(SUMMARY.now);
    expect(api.sinceLastLookedMark.mock.invocationCallOrder[0])
      .toBeLessThan(api.sinceLastLookedGet.mock.invocationCallOrder[1]);
    expect(store.summary()).toEqual(LATER);
  });

  it('marks nothing before there is a summary', async () => {
    await store.markLooked();
    expect(api.sinceLastLookedMark).not.toHaveBeenCalled();
    expect(api.sinceLastLookedGet).not.toHaveBeenCalled();
  });
});
