import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@contracts/channels';

type Result = { success: boolean; data?: unknown; error?: { code: string; message: string } };
type Handler = (event: unknown, payload: unknown) => Promise<Result>;
const handlers = vi.hoisted(() => new Map<string, Handler>());
const liveTest = vi.hoisted(() => ({ on: false }));
const standIn = vi.hoisted(() => ({
  start: vi.fn(),
  status: vi.fn(),
  edit: vi.fn(),
  clear: vi.fn(),
}));

vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) } }));
vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../app/live-test-context', () => ({ isHarnessLiveTest: () => liveTest.on }));
vi.mock('../../plan-queue/linear/linear-live-test-stand-in-singleton', () => ({ getLiveTestLinearStandIn: () => standIn }));

import { registerLiveTestLinearStandInHandlers } from './live-test-linear-stand-in-handlers';

const call = (payload: unknown) => handlers.get(IPC_CHANNELS.LIVE_TEST_LINEAR_STAND_IN)!(null, payload);

describe('live-test Linear stand-in handler', () => {
  beforeEach(() => {
    handlers.clear();
    liveTest.on = true;
    for (const fn of Object.values(standIn)) fn.mockReset();
    standIn.start.mockResolvedValue({ running: true });
    standIn.status.mockReturnValue({ running: true });
    standIn.edit.mockReturnValue({ running: true });
    standIn.clear.mockResolvedValue({ running: false });
  });

  it('registers nothing in an ordinary app', () => {
    liveTest.on = false;
    registerLiveTestLinearStandInHandlers();
    expect(handlers.size).toBe(0);
  });

  it('passes each action to the stand-in', async () => {
    registerLiveTestLinearStandInHandlers();
    expect(await call({ action: 'start', tickets: 3 })).toEqual({ success: true, data: { running: true } });
    expect(standIn.start).toHaveBeenCalledWith(3, undefined);
    expect(await call({ action: 'start', tickets: 1, keepAcrossRestart: true })).toMatchObject({ success: true });
    expect(standIn.start).toHaveBeenLastCalledWith(1, true);
    expect(await call({ action: 'status' })).toEqual({ success: true, data: { running: true } });
    expect(await call({ action: 'edit', ticket: 'ORC-1', status: 'Todo' })).toMatchObject({ success: true });
    expect(standIn.edit).toHaveBeenCalledWith('ORC-1', 'Todo');
    expect(await call({ action: 'clear' })).toEqual({ success: true, data: { running: false } });
  });

  it('turns a refusal from the stand-in into LIVE_TEST_LINEAR_STAND_IN_REFUSED', async () => {
    standIn.start.mockRejectedValue(new Error('already running'));
    registerLiveTestLinearStandInHandlers();
    expect(await call({ action: 'start' })).toMatchObject({
      success: false,
      error: { code: 'LIVE_TEST_LINEAR_STAND_IN_REFUSED', message: 'already running' },
    });
  });

  it.each([
    ['an unknown action', { action: 'inject' }],
    ['too many tickets', { action: 'start', tickets: 6 }],
    ['extra fields on start', { action: 'start', url: 'https://example.test' }],
    ['a keep choice that is not yes or no', { action: 'start', keepAcrossRestart: 'yes' }],
    ['a ticket outside the scratch team', { action: 'edit', ticket: 'ENG-1', status: 'Todo' }],
    ['a status the workspace does not have', { action: 'edit', ticket: 'ORC-1', status: 'Shipped' }],
    ['extra fields on clear', { action: 'clear', force: true }],
    ['no payload', undefined],
  ])('refuses a payload with %s and calls nothing', async (_name, payload) => {
    registerLiveTestLinearStandInHandlers();
    expect(await call(payload)).toMatchObject({ success: false, error: { code: 'VALIDATION_FAILED' } });
    for (const fn of Object.values(standIn)) expect(fn).not.toHaveBeenCalled();
  });

  it('does nothing for an untrusted sender', async () => {
    const ensureTrustedSender = vi.fn(() => ({ success: false, error: { code: 'UNTRUSTED', message: 'no', timestamp: 0 } }));
    registerLiveTestLinearStandInHandlers({ ensureTrustedSender });
    expect((await call({ action: 'start' })).error?.code).toBe('UNTRUSTED');
    expect(standIn.start).not.toHaveBeenCalled();
  });
});
