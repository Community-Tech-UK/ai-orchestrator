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

  const FAILURES = [
    ['refused', () => Promise.resolve({ success: false, error: { message: 'no' } })],
    ['rejected', () => Promise.reject(new Error('no'))],
  ] as const;

  it.each(FAILURES)('drops the summary when a refresh is %s, until one succeeds', async (_how, fail) => {
    await store.refresh();
    api.sinceLastLookedGet.mockImplementation(fail);
    await store.refresh();
    expect(store.summary()).toBeNull();
    expect(store.counts()).toEqual({ finished: 0, other: 0 });
    api.sinceLastLookedGet.mockResolvedValue({ success: true, data: LATER });
    await store.refresh();
    expect(store.summary()).toEqual(LATER);
  });

  it('reads for one caller without sharing what it got, or dropping what is shared', async () => {
    expect(await store.read()).toEqual(SUMMARY);
    expect(store.summary()).toBeNull();

    await store.refresh();
    api.sinceLastLookedGet.mockResolvedValue({ success: true, data: LATER });
    expect(await store.read()).toEqual(LATER);
    expect(store.summary()).toEqual(SUMMARY);
  });

  it.each(FAILURES)('returns null when a read is %s, keeping what is shared', async (_how, fail) => {
    await store.refresh();
    api.sinceLastLookedGet.mockImplementation(fail);
    expect(await store.read()).toBeNull();
    expect(store.summary()).toEqual(SUMMARY);
  });

  it.each(FAILURES)('says the looked time was not saved when the save is %s, until one is', async (_how, fail) => {
    await store.refresh();
    api.sinceLastLookedMark.mockImplementation(fail);
    await store.markLooked();
    expect(store.markFailed()).toBe(true);
    // A good read does not mean the time was saved.
    await store.refresh();
    expect(store.markFailed()).toBe(true);

    api.sinceLastLookedMark.mockResolvedValue({ success: true });
    await store.markLooked();
    expect(store.markFailed()).toBe(false);
  });

  it('marks the summary\'s own time, drops it and reads nothing until the next refresh', async () => {
    await store.refresh();
    api.sinceLastLookedGet.mockResolvedValue({ success: true, data: LATER });
    await store.markLooked();
    expect(api.sinceLastLookedMark).toHaveBeenCalledExactlyOnceWith(SUMMARY.now);
    expect(api.sinceLastLookedGet).toHaveBeenCalledTimes(1);
    expect(store.summary()).toBeNull();
    expect(store.counts()).toEqual({ finished: 0, other: 0 });

    await store.refresh();
    expect(store.summary()).toEqual(LATER);
  });

  it('keeps the latest refresh when an earlier one answers after it', async () => {
    let answerEarlier: (response: { success: boolean; data: SinceLastLookedSummary }) => void = () => undefined;
    api.sinceLastLookedGet.mockReturnValueOnce(new Promise((resolve) => { answerEarlier = resolve; }));
    const earlier = store.refresh();
    api.sinceLastLookedGet.mockResolvedValue({ success: true, data: LATER });
    await store.refresh();
    answerEarlier({ success: true, data: SUMMARY });
    await earlier;
    expect(store.summary()).toEqual(LATER);
  });

  it('marks the summary it is given, whatever is shared', async () => {
    const shown = await store.read();
    expect(shown).toEqual(SUMMARY);
    await store.markLooked(shown);
    expect(api.sinceLastLookedMark).toHaveBeenCalledExactlyOnceWith(SUMMARY.now);
  });

  it.each([
    ['good', { success: true }, { success: false }, true],
    ['failed', { success: false }, { success: true }, false],
  ])('goes by the latest save when an earlier %s one answers after it', async (_how, earlier, latest, failed) => {
    let answerEarlier: (response: { success: boolean }) => void = () => undefined;
    api.sinceLastLookedMark.mockReturnValueOnce(new Promise((resolve) => { answerEarlier = resolve; }));
    const first = store.markLooked(SUMMARY);
    api.sinceLastLookedMark.mockResolvedValue(latest);
    await store.markLooked(LATER);
    answerEarlier(earlier);
    await first;
    expect(store.markFailed()).toBe(failed);
  });

  it('marks nothing after a failed refresh, which showed nothing', async () => {
    await store.refresh();
    api.sinceLastLookedGet.mockResolvedValue({ success: false, error: { message: 'no' } });
    await store.refresh();
    await store.markLooked();
    expect(api.sinceLastLookedMark).not.toHaveBeenCalled();
  });

  it('does not share a refresh that was already on its way when a save started', async () => {
    await store.refresh();
    let answerEarlier: (response: unknown) => void = () => undefined;
    api.sinceLastLookedGet.mockReturnValueOnce(new Promise((resolve) => { answerEarlier = resolve; }));
    const earlier = store.refresh();
    let answerSave: (response: { success: boolean }) => void = () => undefined;
    api.sinceLastLookedMark.mockReturnValue(new Promise((resolve) => { answerSave = resolve; }));

    const marking = store.markLooked();
    expect(store.counts()).toEqual({ finished: 0, other: 0 });
    answerEarlier({ success: true, data: SUMMARY });
    await earlier;
    expect(store.counts()).toEqual({ finished: 0, other: 0 });

    answerSave({ success: true });
    await marking;
    await store.refresh();
    expect(store.counts()).toEqual({ finished: 31, other: 3 });
  });

  it('shares nothing once cleared, not even a refresh already on its way, until the next refresh', async () => {
    await store.refresh();
    const earlier = store.refresh();
    store.clear();
    await earlier;
    expect(store.summary()).toBeNull();
    expect(api.sinceLastLookedMark).not.toHaveBeenCalled();

    await store.refresh();
    expect(store.summary()).toEqual(SUMMARY);
  });

  it('marks nothing before there is a summary', async () => {
    await store.markLooked();
    expect(api.sinceLastLookedMark).not.toHaveBeenCalled();
    expect(api.sinceLastLookedGet).not.toHaveBeenCalled();
  });
});
