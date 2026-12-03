import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SpareTimeList } from '@contracts/schemas/spare-time';
import { SpareTimeIpcService } from '../services/ipc/spare-time-ipc.service';
import { SpareTimeStore } from './spare-time.store';

const listing = (note: string | null): SpareTimeList => ({ status: 'listed', note, readAt: 1, ageMs: 0, tickets: [] });

describe('SpareTimeStore', () => {
  const ipc = {
    list: vi.fn(), refresh: vi.fn(), show: vi.fn(), confirm: vi.fn(), unconfirm: vi.fn(), stop: vi.fn(),
    onChanged: vi.fn(),
  };
  let changed: () => void;
  let store: SpareTimeStore;

  beforeEach(() => {
    for (const mock of Object.values(ipc)) mock.mockReset();
    ipc.onChanged.mockImplementation((cb: () => void) => { changed = cb; return () => { /* noop */ }; });
    TestBed.configureTestingModule({ providers: [{ provide: SpareTimeIpcService, useValue: ipc }] });
    store = TestBed.inject(SpareTimeStore);
  });

  it('loads once for a section that is on screen, and again when told the list changed', async () => {
    ipc.list.mockResolvedValue({ success: true, data: listing('one') });
    store.ensureLoaded();
    store.ensureLoaded();
    await vi.waitFor(() => expect(store.list()?.note).toBe('one'));
    expect(ipc.list).toHaveBeenCalledTimes(1);
    ipc.list.mockResolvedValue({ success: true, data: listing('two') });
    changed();
    await vi.waitFor(() => expect(store.list()?.note).toBe('two'));
    expect(ipc.onChanged).toHaveBeenCalledTimes(1);
  });

  it('reads Linear again only when asked to refresh', async () => {
    ipc.refresh.mockResolvedValue({ success: true, data: listing('fresh') });
    await store.load(true);
    expect(ipc.refresh).toHaveBeenCalledTimes(1);
    expect(ipc.list).not.toHaveBeenCalled();
    expect(store.list()?.note).toBe('fresh');
  });

  it('keeps the last list and says why when a later read fails', async () => {
    ipc.list.mockResolvedValueOnce({ success: true, data: listing('kept') });
    await store.load();
    ipc.list.mockResolvedValueOnce({ success: false, error: { message: 'Linear is not reachable.' } });
    await store.load();
    expect(store.list()?.note).toBe('kept');
    expect(store.error()).toBe('Linear is not reachable.');
    ipc.list.mockResolvedValueOnce({ success: true, data: listing('back') });
    await store.load();
    expect(store.error()).toBeNull();
  });

  it('drops a slow answer to an older request', async () => {
    let releaseOld: (value: unknown) => void = () => { /* set below */ };
    ipc.list.mockReturnValueOnce(new Promise((resolve) => { releaseOld = resolve; }));
    ipc.refresh.mockResolvedValueOnce({ success: true, data: listing('newer') });
    const old = store.load();
    await store.load(true);
    releaseOld({ success: true, data: listing('older') });
    await old;
    expect(store.list()?.note).toBe('newer');
    expect(store.isLoading()).toBe(false);
  });

  it('turns a failed call into a refusal in the main process\'s words', async () => {
    ipc.show.mockResolvedValue({ success: false, error: { message: 'Linear is not connected yet.' } });
    expect(await store.show('lin-1')).toEqual({ kind: 'refused', reason: 'Linear is not connected yet.' });
    ipc.confirm.mockResolvedValue({ success: true, data: { kind: 'refused', reason: 'Expired.' } });
    expect(await store.confirm('tok')).toEqual({ kind: 'refused', reason: 'Expired.' });
  });

  it.each([
    ['unconfirm', 'taken-back', 'unconfirm' as const],
    ['stop', 'stopping', 'stop' as const],
  ])('%s answers null when it worked and reads the list again when it was refused', async (_name, okKind, method) => {
    ipc[method].mockResolvedValueOnce({ success: true, data: { kind: okKind } });
    expect(await store[method]('lin-1')).toBeNull();
    expect(ipc.list).not.toHaveBeenCalled();
    ipc[method].mockResolvedValueOnce({ success: true, data: { kind: 'refused', reason: 'Not now.' } });
    ipc.list.mockResolvedValue({ success: true, data: listing(null) });
    expect(await store[method]('lin-1')).toBe('Not now.');
    await vi.waitFor(() => expect(ipc.list).toHaveBeenCalledTimes(1));
  });
});
