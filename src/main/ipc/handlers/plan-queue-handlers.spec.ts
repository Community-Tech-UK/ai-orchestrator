import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@contracts/channels';
import type { IpcResponse } from '../../../shared/types/ipc.types';
import { HARNESS_RUN_PARENT_ID } from '../../../shared/utils/harness-started-run';

const registered = vi.hoisted(() => new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>());
const startRun = vi.hoisted(() => vi.fn());

vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, handler: (event: unknown, payload: unknown) => Promise<unknown>) => registered.set(channel, handler) },
}));
vi.mock('../../plan-queue/plan-queue-coordinator', () => ({
  getPlanQueueCoordinator: () => ({ on: () => undefined, startRun }),
}));

const { registerPlanQueueHandlers } = await import('./plan-queue-handlers');

describe('PLAN_QUEUE_START', () => {
  const start = (parentInstanceId: string) => registered.get(IPC_CHANNELS.PLAN_QUEUE_START)!(
    {}, { parentInstanceId, kind: 'plans', workspaceCwd: '/repo' }) as Promise<IpcResponse>;

  beforeEach(() => {
    startRun.mockReset().mockResolvedValue({ run: { id: 'run' } });
    registerPlanQueueHandlers({ windowManager: { sendToRenderer: vi.fn() } as never });
  });

  it('refuses the owner id of a run Harness starts itself', async () => {
    const response = await start(HARNESS_RUN_PARENT_ID);

    expect(response).toMatchObject({ success: false, error: { code: 'PLAN_QUEUE_START_FAILED', message: expect.stringContaining('Only Harness') } });
    expect(startRun).not.toHaveBeenCalled();
  });

  it('starts a run for a session', async () => {
    expect(await start('session-1')).toMatchObject({ success: true });
    expect(startRun).toHaveBeenCalledWith(expect.objectContaining({ parentInstanceId: 'session-1' }));
  });
});
