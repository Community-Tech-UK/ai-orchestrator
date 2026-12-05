import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SpareTimeList } from '@contracts/schemas/spare-time';
import { SpareTimeIpcService } from '../services/ipc/spare-time-ipc.service';
import { SpareTimeStore } from './spare-time.store';

const listing = (note: string | null, overrides: Partial<SpareTimeList> = {}): SpareTimeList => ({
  status: 'read', note, readAt: 1, ageMs: 0, startNote: null, nextStartAt: null,
  teams: [], waiting: [], running: [], landed: [], handedBack: [],
  ...overrides,
});

describe('SpareTimeStore', () => {
  const ipc = {
    list: vi.fn(), refresh: vi.fn(), accounts: vi.fn(), stop: vi.fn(),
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

  it('keeps the queue, the running jobs, the landed ones and the handed-back ones as the main process sent them', async () => {
    const waiting = { linearId: 'lin-1', identifier: 'COM-1', title: 'First', teamName: null, priority: 2, position: 1, reason: null };
    const claim = {
      claimId: 'c-1', linearId: 'lin-2', identifier: 'COM-2', title: 'Second', teamName: 'Team', priority: 0,
      account: { provider: 'claude', accountProfileId: 'a', label: 'Work Claude' }, runId: 'run-1', reason: null, linearWriteFailed: false, claimedAt: 1, finishedAt: null,
    };
    ipc.list.mockResolvedValue({ success: true, data: listing(null, { waiting: [waiting], running: [claim], landed: [claim], handedBack: [{ ...claim, reason: 'Changed.' }] }) });
    await store.load();
    expect(store.list()?.waiting).toEqual([waiting]);
    expect(store.list()?.running).toEqual([claim]);
    expect(store.list()?.landed).toEqual([claim]);
    expect(store.list()?.handedBack[0].reason).toBe('Changed.');
  });

  it('answers null when a stop worked and does not read the list again', async () => {
    ipc.stop.mockResolvedValueOnce({ success: true, data: { kind: 'stopping' } });
    expect(await store.stop('lin-1')).toBeNull();
    expect(ipc.stop).toHaveBeenCalledWith('lin-1');
    expect(ipc.list).not.toHaveBeenCalled();
  });

  it('gives the reason and reads the list again when a stop is refused', async () => {
    ipc.stop.mockResolvedValueOnce({ success: true, data: { kind: 'refused', reason: 'Not now.' } });
    ipc.list.mockResolvedValue({ success: true, data: listing(null) });
    expect(await store.stop('lin-1')).toBe('Not now.');
    await vi.waitFor(() => expect(ipc.list).toHaveBeenCalledTimes(1));
  });

  it('gives the main process\'s words when the stop call itself fails', async () => {
    ipc.stop.mockResolvedValueOnce({ success: false, error: { message: 'Harness is not ready.' } });
    ipc.list.mockResolvedValue({ success: true, data: listing(null) });
    expect(await store.stop('lin-1')).toBe('Harness is not ready.');
  });

  describe('account statuses', () => {
    const statuses = (label: string) => ({ accounts: [{ label }] });

    it('loads once for the Accounts page and again when told something changed, without reading the list', async () => {
      ipc.accounts.mockResolvedValue({ success: true, data: statuses('first') });
      store.ensureAccountsLoaded();
      store.ensureAccountsLoaded();
      await vi.waitFor(() => expect(store.accounts()).toEqual([{ label: 'first' }]));
      expect(ipc.accounts).toHaveBeenCalledTimes(1);
      ipc.accounts.mockResolvedValue({ success: true, data: statuses('second') });
      changed();
      await vi.waitFor(() => expect(store.accounts()).toEqual([{ label: 'second' }]));
      expect(ipc.list).not.toHaveBeenCalled();
      expect(ipc.onChanged).toHaveBeenCalledTimes(1);
    });

    it('keeps the last statuses and says why when a later read fails', async () => {
      ipc.accounts.mockResolvedValueOnce({ success: true, data: statuses('kept') });
      await store.loadAccounts();
      ipc.accounts.mockResolvedValueOnce({ success: false, error: { message: 'Not running.' } });
      await store.loadAccounts();
      expect(store.accounts()).toEqual([{ label: 'kept' }]);
      expect(store.accountsError()).toBe('Not running.');
      ipc.accounts.mockResolvedValueOnce({ success: true, data: statuses('back') });
      await store.loadAccounts();
      expect(store.accountsError()).toBeNull();
    });

    it('says why and allows a retry when the request itself is rejected', async () => {
      ipc.accounts.mockRejectedValueOnce(new Error('Bridge went away.'));
      store.ensureAccountsLoaded();
      await vi.waitFor(() => expect(store.accountsError()).toBe('Bridge went away.'));
      ipc.accounts.mockResolvedValueOnce({ success: true, data: statuses('back') });
      store.ensureAccountsLoaded();
      await vi.waitFor(() => expect(store.accounts()).toEqual([{ label: 'back' }]));
      expect(store.accountsError()).toBeNull();
      expect(ipc.accounts).toHaveBeenCalledTimes(2);
    });

    it('drops a slow answer to an older read', async () => {
      let releaseOld: (value: unknown) => void = () => { /* set below */ };
      ipc.accounts.mockReturnValueOnce(new Promise((resolve) => { releaseOld = resolve; }));
      ipc.accounts.mockResolvedValueOnce({ success: true, data: statuses('newer') });
      const old = store.loadAccounts();
      await store.loadAccounts();
      releaseOld({ success: true, data: statuses('older') });
      await old;
      expect(store.accounts()).toEqual([{ label: 'newer' }]);
    });

    it('reloads both when the list and the statuses are both on screen', async () => {
      ipc.list.mockResolvedValue({ success: true, data: listing('a') });
      ipc.accounts.mockResolvedValue({ success: true, data: statuses('a') });
      store.ensureLoaded();
      store.ensureAccountsLoaded();
      await vi.waitFor(() => expect(store.accounts()).not.toBeNull());
      changed();
      await vi.waitFor(() => expect(ipc.list).toHaveBeenCalledTimes(2));
      expect(ipc.accounts).toHaveBeenCalledTimes(2);
    });
  });
});
