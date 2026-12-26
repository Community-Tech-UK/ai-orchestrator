/** The Set aside channels between the page and the queue: press, list, stop, check again and the change message. */
import type { IpcRenderer, IpcRendererEvent } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, type IpcResponse } from '../../../../shared/types/ipc.types';
import { createPlanQueueDomain } from '../../../../preload/domains/plan-queue.preload';

const state = vi.hoisted(() => {
  const followUp = { press: vi.fn(), list: vi.fn(), stop: vi.fn(), checkAgain: vi.fn() };
  return {
    handlers: new Map<string, (event: unknown, payload: unknown) => Promise<IpcResponse>>(),
    listeners: new Map<string, (payload: unknown) => void>(),
    followUp,
    coordinator: { on: vi.fn(), isInitialized: vi.fn(), setAside: { followUp } },
  };
});
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, callback: (event: unknown, payload: unknown) => Promise<IpcResponse>) => state.handlers.set(channel, callback) },
}));
vi.mock('../../../plan-queue/plan-queue-coordinator', () => ({ getPlanQueueCoordinator: () => state.coordinator }));
vi.mock('../../../plan-queue/plan-queue-ticket-answer', () => ({ readTicketAsk: vi.fn() }));
vi.mock('../../../plan-queue/plan-queue-livetest-fixture', () => ({
  getPlanQueueLiveTestFixtures: () => ({}), PlanQueueLiveTestFixtureRemoveSchema: { parse: (value: unknown) => value }, PlanQueueLiveTestFixtureStartSchema: { parse: (value: unknown) => value },
}));
vi.mock('../../../plan-queue/plan-queue-discovery', () => ({ previewPlanQueueDocuments: vi.fn() }));
vi.mock('../../../plan-queue/plan-queue-git', () => ({ repositoryRoot: vi.fn() }));
import { registerPlanQueueHandlers } from '../plan-queue-handlers';

const FOLDER = '/work/project';
const project = { ok: false as const, workspaceCwd: FOLDER, message: 'Could not check progress.' };

/** The page's own bridge, wired straight to the handlers and to what the main process sends. */
function api() {
  const heard = new Map<string, (event: IpcRendererEvent, payload: unknown) => void>();
  registerPlanQueueHandlers({ windowManager: { sendToRenderer: (channel: string, payload: unknown) => heard.get(channel)?.({} as IpcRendererEvent, payload) } as never });
  return createPlanQueueDomain({
    invoke: (channel: string, payload: unknown) => state.handlers.get(channel)!({}, payload),
    on: (channel: string, listener: (event: IpcRendererEvent, payload: unknown) => void) => { heard.set(channel, listener); },
    removeListener: (channel: string) => { heard.delete(channel); },
  } as unknown as IpcRenderer, IPC_CHANNELS);
}

beforeEach(() => {
  state.coordinator.isInitialized.mockReturnValue(true);
  state.coordinator.on.mockImplementation((event: string, listener: (payload: unknown) => void) => { state.listeners.set(event, listener); });
});
afterEach(() => {
  vi.resetAllMocks();
  state.handlers.clear();
  state.listeners.clear();
});

describe('the Set aside channels', () => {
  it('presses for one project or, with no folder, for all of them', async () => {
    const results = [{ workspaceCwd: FOLDER, outcome: 'started', jobs: 2, added: 2, instanceId: 'agent', message: null }];
    state.followUp.press.mockResolvedValue(results);
    const page = api();
    await expect(page.planQueueStartSetAsideAgent({})).resolves.toEqual({ success: true, data: { projects: results } });
    await expect(page.planQueueStartSetAsideAgent({ workspaceCwd: FOLDER })).resolves.toMatchObject({ success: true });
    expect(state.followUp.press.mock.calls).toEqual([[undefined], [FOLDER]]);
  });

  it('lists every followed project, and none before the queue is ready', async () => {
    state.followUp.list.mockReturnValue([project]);
    const page = api();
    await expect(page.planQueueSetAsideList()).resolves.toEqual({ success: true, data: { projects: [project] } });
    state.coordinator.isInitialized.mockReturnValue(false);
    await expect(page.planQueueSetAsideList()).resolves.toEqual({ success: true, data: { projects: [] } });
  });

  it('stops a project and checks a job, or a whole project, again', async () => {
    const page = api();
    await expect(page.planQueueSetAsideStop({ workspaceCwd: FOLDER })).resolves.toMatchObject({ success: true });
    await page.planQueueSetAsideCheckAgain({ workspaceCwd: FOLDER, itemId: 'job-1' });
    await page.planQueueSetAsideCheckAgain({ workspaceCwd: FOLDER });
    expect(state.followUp.stop.mock.calls).toEqual([[FOLDER]]);
    expect(state.followUp.checkAgain.mock.calls).toEqual([[FOLDER, 'job-1'], [FOLDER, undefined]]);
  });

  it('refuses a malformed request before it reaches the queue, and passes a refusal back', async () => {
    const page = api();
    for (const reply of [page.planQueueStartSetAsideAgent({ workspaceCwd: '' }), page.planQueueStartSetAsideAgent({ workspaceCwd: FOLDER, everything: true } as never),
      page.planQueueSetAsideStop({} as never), page.planQueueSetAsideCheckAgain({ itemId: 'job-1' } as never)]) await expect(reply).resolves.toMatchObject({ success: false });
    expect(state.followUp.press).not.toHaveBeenCalled();
    expect(state.followUp.stop).not.toHaveBeenCalled();
    expect(state.followUp.checkAgain).not.toHaveBeenCalled();
    state.followUp.stop.mockImplementation(() => { throw new Error('Harness is not following that project.'); });
    await expect(page.planQueueSetAsideStop({ workspaceCwd: FOLDER })).resolves.toMatchObject({ success: false, error: { message: expect.stringContaining('not following that project') } });
  });

  it('passes a changed project on to the page until it stops listening', () => {
    const heard = vi.fn(), stop = api().onPlanQueueSetAsideChanged(heard);
    state.listeners.get('set-aside-changed')!(project);
    stop();
    state.listeners.get('set-aside-changed')!(project);
    expect(heard.mock.calls).toEqual([[project]]);
  });
});
