import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeMailIpc, mailAnswer, mailRefusal } from '../../../features/automations/mail-watch.testing';
import { MailAttentionStore } from '../../state/mail-attention.store';
import { ElectronIpcService, type IpcResponse } from './electron-ipc.service';
import { MailWatchIpcService, mailProblem } from './mail-watch-ipc.service';

function setUp(answers: Record<string, unknown> = {}) {
  const fake = new FakeMailIpc(answers);
  TestBed.configureTestingModule({ providers: [{ provide: ElectronIpcService, useValue: fake }] });
  return { fake, ipc: TestBed.inject(MailWatchIpcService) };
}

describe('MailWatchIpcService', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('reads once at the start, once for a burst of changes, and again after a minute', async () => {
    const { fake, ipc } = setUp();
    const read = vi.fn(async (): Promise<IpcResponse<number>> => ({ success: true, data: 1 }));
    const refresh = ipc.keepFresh(read, () => undefined);
    expect(read).toHaveBeenCalledTimes(1);
    fake.changed(); fake.changed(); fake.changed();
    await vi.advanceTimersByTimeAsync(200);
    expect(read).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read).toHaveBeenCalledTimes(3);
    refresh.stop();
  });

  it('ignores an old answer that arrives after a newer one, and any that arrives after stopping', async () => {
    const { ipc } = setUp();
    const waiting: ((value: number) => void)[] = [];
    const shown: number[] = [];
    const refresh = ipc.keepFresh<number>(() => new Promise((resolve) => waiting.push((data) => resolve({ success: true, data }))), (response) => shown.push(response.data!));
    void refresh.now();
    waiting[1]!(2);
    await vi.advanceTimersByTimeAsync(0);
    waiting[0]!(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(shown).toEqual([2]);
    void refresh.now();
    refresh.stop();
    waiting[2]!(3);
    await vi.advanceTimersByTimeAsync(0);
    expect(shown).toEqual([2]);
  });

  it('stops listening and reading when stopped', async () => {
    const { fake, ipc } = setUp();
    const read = vi.fn(async () => ({ success: true }));
    const refresh = ipc.keepFresh(read, () => undefined);
    fake.changed();
    refresh.stop();
    expect(fake.listening).toBe(0);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('shows a refusal written for James, and never a raw fault', () => {
    expect(mailProblem(mailRefusal('Turn this folder off first.'), 'Try again.')).toBe('Turn this folder off first.');
    expect(mailProblem(mailRefusal('IPC validation failed for mail-watch:act', 'MAIL_WATCH_FAILED'), 'Try again.')).toBe('Try again.');
    expect(mailProblem(mailRefusal('boom', 'IPC_ERROR'), 'Try again.')).toBe('Try again.');
    expect(mailProblem({ success: false }, 'Try again.')).toBe('Try again.');
  });

  it('keeps the last list of problems when a read fails, and lets it go when the problems clear', async () => {
    const fault = { id: 'f', kind: 'not-checked', message: 'Work mail has not been checked.', since: 1 };
    const { fake } = setUp({ 'mail-watch:faults': mailAnswer({ faults: [fault], reviews: 2, reviewsSince: 1 }) });
    const store = TestBed.inject(MailAttentionStore);
    store.initialize();
    store.initialize();
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.listening).toBe(1);
    expect(store.attention().faults).toEqual([fault]);
    fake.answers['mail-watch:faults'] = { success: false };
    fake.changed();
    await vi.advanceTimersByTimeAsync(200);
    expect(store.attention().reviews).toBe(2);
    fake.answers['mail-watch:faults'] = mailAnswer({ faults: [], reviews: 0, reviewsSince: null });
    fake.changed();
    await vi.advanceTimersByTimeAsync(200);
    expect(store.attention().faults).toEqual([]);
  });
});
