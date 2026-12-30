import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@contracts/channels';
import type { IpcResponse } from '../../../shared/types/ipc.types';
import { MailRefusal } from '../../mail-watch/mail-refusal';
import { noteMailWatchStartFailed, setActiveMailWatchControl, type MailWatchControl } from '../../mail-watch/mail-watch-control';
import { registerMailWatchHandlers } from './mail-watch-handlers';

const handlers = vi.hoisted(() => new Map<string, (event: unknown, payload?: unknown) => Promise<IpcResponse>>());
vi.mock('../../logging/logger', () => ({ getLogger: () => ({ error: vi.fn() }) }));
vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, run: never) => handlers.set(channel, run) } }));
const WATCH = '3f0c4b52-6a1e-4d0c-9a51-1f1f8f9f3c10';

describe('email watching over the app window\'s own connection', () => {
  const control = { overview: vi.fn(async () => ({ folders: [] })), act: vi.fn(async () => undefined), rule: vi.fn(() => ({})), preview: vi.fn(), attention: vi.fn(), sessionWaits: vi.fn(() => []) };
  let trusted: boolean;
  const send = (channel: string, payload?: unknown) => handlers.get(channel)!({}, payload);
  beforeEach(() => {
    trusted = true;
    vi.clearAllMocks();
    setActiveMailWatchControl(control as unknown as MailWatchControl);
    registerMailWatchHandlers({ ensureTrustedSender: () => (trusted ? null : { success: false, error: { code: 'UNTRUSTED', message: 'no', timestamp: 0 } }) });
  });

  it('answers the app window, and refuses any other sender on every channel', async () => {
    expect(await send(IPC_CHANNELS.MAIL_WATCH_OVERVIEW)).toEqual({ success: true, data: { folders: [] } });
    trusted = false;
    for (const channel of handlers.keys()) expect(await send(channel, {})).toMatchObject({ success: false, error: { code: 'UNTRUSTED' } });
    expect(control.act).not.toHaveBeenCalled();
  });

  it('runs a complete action and refuses one with anything missing or added', async () => {
    const action = { action: 'pause-rule', watchId: WATCH, paused: true };
    expect(await send(IPC_CHANNELS.MAIL_WATCH_ACT, action)).toMatchObject({ success: true });
    expect(control.act).toHaveBeenCalledWith(action);
    for (const bad of [{ ...action, paused: undefined }, { ...action, extra: 1 }, { action: 'send-mail' }, null]) expect(await send(IPC_CHANNELS.MAIL_WATCH_ACT, bad)).toMatchObject({ success: false });
    expect(control.act).toHaveBeenCalledTimes(1);
  });

  it('passes a refusal on in its own words, and says when email watching has not started', async () => {
    control.act.mockRejectedValueOnce(new MailRefusal('Turn this folder off first.'));
    const remove = { action: 'remove-folder', scopeRef: WATCH };
    expect(await send(IPC_CHANNELS.MAIL_WATCH_ACT, remove)).toMatchObject({ success: false, error: { code: 'MAIL_WATCH_REFUSED', message: 'Turn this folder off first.' } });
    control.act.mockRejectedValueOnce(new Error('SQLITE_BUSY: database is locked'));
    expect(await send(IPC_CHANNELS.MAIL_WATCH_ACT, remove)).toMatchObject({ success: false, error: { code: 'MAIL_WATCH_FAILED', message: 'Something went wrong in Harness.' } });
    setActiveMailWatchControl(null);
    expect(await send(IPC_CHANNELS.MAIL_WATCH_OVERVIEW)).toMatchObject({ success: false, error: { message: expect.stringContaining('not started yet') as string } });
    expect(await send(IPC_CHANNELS.MAIL_WATCH_FAULTS)).toEqual({ success: true, data: { faults: [], reviews: 0, reviewsSince: null } });
    expect(await send(IPC_CHANNELS.MAIL_WATCH_SESSION_WAITS, { instanceId: 'one' })).toEqual({ success: true, data: [] });
  });

  it('says that email watching could not start, on its page and in "Needs you"', async () => {
    setActiveMailWatchControl(null);
    noteMailWatchStartFailed(5);
    const message = expect.stringContaining('Restart Harness to try again') as string;
    expect(await send(IPC_CHANNELS.MAIL_WATCH_OVERVIEW)).toMatchObject({ success: false, error: { code: 'MAIL_WATCH_REFUSED', message } });
    expect(await send(IPC_CHANNELS.MAIL_WATCH_FAULTS)).toEqual({ success: true, data: { faults: [{ id: 'not-started', kind: 'not-started', message, since: 5 }], reviews: 0, reviewsSince: null } });
    setActiveMailWatchControl(null);
  });
});
