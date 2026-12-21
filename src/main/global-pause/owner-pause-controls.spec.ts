import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuItemConstructorOptions } from 'electron';
import type { GlobalPauseEntry, GlobalPauseState } from '@contracts/schemas/global-pause';

const mocks = vi.hoisted(() => ({
  setDockMenu: vi.fn(),
  showMessageBox: vi.fn(async (_parent?: unknown, _options?: unknown) => ({ response: 1 })),
}));

vi.mock('electron', () => ({
  app: { dock: { setMenu: mocks.setDockMenu }, focus: vi.fn() },
  dialog: { showMessageBox: mocks.showMessageBox },
  Menu: { buildFromTemplate: (template: MenuItemConstructorOptions[]) => ({ template }) },
}));
vi.mock('../logging/logger', () => ({
  getLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { confirmOwnerCommandOnMac, describePauseState, installOwnerPauseControls, OwnerPauseControls, type OwnerPauseControlsDeps } from './owner-pause-controls';

const harnessWindow = { id: 'harness-window' } as unknown as import('electron').BrowserWindow;

function state(overrides: Partial<GlobalPauseState> = {}): GlobalPauseState {
  return {
    phase: 'none', since: null, reason: null, batchId: null, entries: [], heldInstanceIds: [], totalNotes: 0,
    completedNotes: 0, resumeInterrupted: false, stale: false, summary: null, ...overrides,
  };
}

const heldSession = {
  id: 'entry-1', kind: 'session', targetId: 'session-secret-id', displayName: 'Secret project', wasBusy: true,
  noteText: 'Private continuation note', noteKind: 'agent', state: 'ready', voidReason: null, createdAt: 1, updatedAt: 1,
} as GlobalPauseEntry;

describe('OwnerPauseControls', () => {
  let current: GlobalPauseState;
  let deps: OwnerPauseControlsDeps & {
    pause: { getState: ReturnType<typeof vi.fn>; pauseForRestart: ReturnType<typeof vi.fn>; resume: ReturnType<typeof vi.fn> };
    restart: { request: ReturnType<typeof vi.fn> };
    confirm: ReturnType<typeof vi.fn>;
    inform: ReturnType<typeof vi.fn>;
    reloadWindow: ReturnType<typeof vi.fn>;
  };
  let controls: OwnerPauseControls;

  beforeEach(() => {
    current = state();
    deps = {
      pause: {
        getState: vi.fn(() => current),
        pauseForRestart: vi.fn(async () => { current = state({ phase: 'ready', entries: [heldSession] }); }),
        resume: vi.fn(async () => { current = state({ summary: 'Resumed 1 pieces of work.' }); }),
      },
      restart: { request: vi.fn(() => ({ accepted: true as const, message: 'Restart started.' })) },
      reloadWindow: vi.fn(async () => undefined),
      confirm: vi.fn(async () => true),
      inform: vi.fn(async () => undefined),
    };
    controls = new OwnerPauseControls(deps);
  });

  it('pauses through GlobalPauseService only after James confirms', async () => {
    deps.confirm.mockResolvedValueOnce(false);
    await controls.pauseForRestart();
    expect(deps.pause.pauseForRestart).not.toHaveBeenCalled();

    await controls.pauseForRestart();
    expect(deps.confirm).toHaveBeenLastCalledWith('Pause all work for a restart?', expect.stringContaining('Right now nothing is paused.'), 'Pause for restart');
    expect(deps.pause.pauseForRestart).toHaveBeenCalledWith({ withNotes: true });
    expect(deps.inform).toHaveBeenLastCalledWith('Harness is paused and safe to restart', expect.any(String));
  });

  it('reports a pause that did not finish', async () => {
    deps.pause.pauseForRestart.mockRejectedValueOnce(new Error('A queue run could not be checkpointed'));
    await controls.pauseForRestart();
    expect(deps.inform).toHaveBeenLastCalledWith('The pause did not finish', expect.stringContaining('could not be checkpointed'));
  });

  it('tries a pause again, or resumes it, after it stopped partway', async () => {
    current = state({ phase: 'collecting', collectionFailed: true });
    expect(describePauseState(current)).toContain('stopped partway');
    await controls.pauseForRestart();
    expect(deps.pause.pauseForRestart).toHaveBeenCalledWith({ withNotes: true });
    current = state({ phase: 'collecting', collectionFailed: true });
    await controls.restartSafely();
    expect(deps.inform).toHaveBeenLastCalledWith('Harness cannot restart safely right now', expect.not.stringContaining('Wait for that to finish'));
    await controls.resume();
    expect(deps.pause.resume).toHaveBeenCalledTimes(1);
  });

  it('does not pause again while a pause is still being written', async () => {
    current = state({ phase: 'collecting' });
    await controls.pauseForRestart();
    expect(deps.pause.pauseForRestart).not.toHaveBeenCalled();
    expect(deps.inform).toHaveBeenLastCalledWith('Harness is already paused', expect.stringContaining('writing notes'));
  });

  it('does not pause again while already paused', async () => {
    current = state({ phase: 'ready', entries: [heldSession] });
    await controls.pauseForRestart();
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(deps.pause.pauseForRestart).not.toHaveBeenCalled();
  });

  it('restarts through SafeRestartService as the owner, after confirmation', async () => {
    deps.confirm.mockResolvedValueOnce(false);
    await controls.restartSafely();
    expect(deps.restart.request).not.toHaveBeenCalled();

    await controls.restartSafely();
    expect(deps.restart.request).toHaveBeenCalledWith({ kind: 'owner', via: 'menu' }, expect.any(Function));
    expect(deps.inform).toHaveBeenLastCalledWith('Restarting Harness', 'Restart started.');

    // A restart that started but was called off later is reported, not silent.
    const onRefused = deps.restart.request.mock.calls[0][1] as (reason: string) => void;
    onRefused('A session did not stop in time.');
    expect(deps.inform).toHaveBeenLastCalledWith('Harness did not restart', 'A session did not stop in time. Nothing was restarted and the work was resumed.');

    current = state({ phase: 'ready', entries: [heldSession] });
    await controls.restartSafely();
    expect(deps.confirm).toHaveBeenLastCalledWith('Restart Harness safely?', expect.stringContaining('restarts now'), 'Restart safely');
    expect(deps.restart.request).toHaveBeenCalledTimes(2);
  });

  it('shows why a restart was refused', async () => {
    deps.restart.request.mockImplementationOnce(() => { throw new Error('A restart is already under way.'); });
    await controls.restartSafely();
    expect(deps.inform).toHaveBeenLastCalledWith('Harness did not restart', 'A restart is already under way.');
  });

  it('will not restart while work is held or being paused', async () => {
    for (const phase of ['holding', 'collecting', 'resuming'] as const) {
      current = state({ phase });
      await controls.restartSafely();
    }
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(deps.restart.request).not.toHaveBeenCalled();
  });

  it('resumes through GlobalPauseService after confirmation, including an interrupted resume', async () => {
    current = state({ phase: 'ready', entries: [heldSession] });
    deps.confirm.mockResolvedValueOnce(false);
    await controls.resume();
    expect(deps.pause.resume).not.toHaveBeenCalled();

    await controls.resume();
    expect(deps.pause.resume).toHaveBeenCalledTimes(1);
    expect(deps.inform).toHaveBeenLastCalledWith('Paused work resumed', 'Resumed 1 pieces of work.');

    current = state({ phase: 'resuming', resumeInterrupted: true });
    await controls.resume();
    expect(deps.pause.resume).toHaveBeenCalledTimes(2);
  });

  it('does not resume if the pause ended while the confirmation was open', async () => {
    current = state({ phase: 'ready', entries: [heldSession] });
    deps.confirm.mockImplementationOnce(async () => { current = state(); return true; });
    await controls.resume();
    expect(deps.pause.resume).not.toHaveBeenCalled();
    expect(deps.inform).toHaveBeenCalledWith('Nothing is waiting to be resumed any more', 'Right now nothing is paused.');
  });

  it('says so when nothing is waiting to be resumed', async () => {
    await controls.resume();
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(deps.inform).toHaveBeenCalledWith('Nothing is waiting to be resumed', 'Right now nothing is paused.');
  });

  it('reloads the window without asking', async () => {
    await controls.reloadWindow();
    expect(deps.reloadWindow).toHaveBeenCalledWith('menu:reload-window');
    expect(deps.confirm).not.toHaveBeenCalled();
  });

  it('describes the pause state without notes or session names', () => {
    const text = describePauseState(state({ phase: 'ready', entries: [heldSession] }));
    expect(text).toBe('Everything is paused and it is safe to restart (1 session waiting).');
    expect(text).not.toContain('Secret');
    expect(text).not.toContain('Private');
  });
});

describe('installOwnerPauseControls', () => {
  const originalPlatform = process.platform;
  const setPlatform = (platform: NodeJS.Platform): void => {
    Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  };
  const baseDeps = () => ({
    pause: { getState: vi.fn(() => state()), pauseForRestart: vi.fn(), resume: vi.fn() },
    restart: { request: vi.fn() },
    reloadWindow: vi.fn(async () => undefined),
    setAppMenuItems: vi.fn(),
    parentWindow: async () => harnessWindow,
  });

  beforeEach(() => {
    mocks.setDockMenu.mockClear();
    mocks.showMessageBox.mockClear();
  });
  afterEach(() => setPlatform(originalPlatform));

  it('builds the Harness menu and Dock menu items on macOS, and they act only after confirmation', async () => {
    setPlatform('darwin');
    const deps = baseDeps();
    expect(installOwnerPauseControls(deps)).not.toBeNull();

    const items = deps.setAppMenuItems.mock.calls[0][0] as MenuItemConstructorOptions[];
    expect(items.map((item) => item.label)).toEqual(['Pause for restart…', 'Restart Harness safely…', 'Resume paused work…', 'Reload window']);
    const dockTemplate = (mocks.setDockMenu.mock.calls[0][0] as { template: MenuItemConstructorOptions[] }).template;
    expect(dockTemplate.map((item) => item.label)).toEqual(items.map((item) => item.label));

    // The native dialog answers Cancel (button 1): nothing happens.
    for (const item of dockTemplate.slice(0, 2)) (item.click as () => void)();
    await vi.waitFor(() => expect(mocks.showMessageBox).toHaveBeenCalledTimes(2));
    // Attached to the Harness window: a parentless message box on macOS blocks the whole main process.
    for (const call of mocks.showMessageBox.mock.calls) expect(call[0]).toBe(harnessWindow);
    expect(deps.pause.pauseForRestart).not.toHaveBeenCalled();
    expect(deps.restart.request).not.toHaveBeenCalled();
  });

  it('adds nothing on Windows and Linux, which have no tray or menu bar', () => {
    for (const platform of ['win32', 'linux'] as const) {
      setPlatform(platform);
      const deps = baseDeps();
      expect(installOwnerPauseControls(deps)).toBeNull();
      expect(deps.setAppMenuItems).not.toHaveBeenCalled();
    }
    expect(mocks.setDockMenu).not.toHaveBeenCalled();
  });
});

describe('confirmOwnerCommandOnMac', () => {
  const parent = async () => harnessWindow;
  beforeEach(() => { mocks.showMessageBox.mockReset(); });

  it('allows only when James clicks Allow, and defaults to no', async () => {
    mocks.showMessageBox.mockResolvedValueOnce({ response: 0 });
    await expect(confirmOwnerCommandOnMac('restart', state(), 60_000, parent)).resolves.toBe(true);
    expect(mocks.showMessageBox.mock.calls[0][0]).toBe(harnessWindow);
    const options = (mocks.showMessageBox.mock.calls[0] as unknown[])[1] as { buttons: string[]; defaultId: number; cancelId: number; signal: AbortSignal };
    expect(options.buttons[0]).toBe('Allow');
    expect(options.defaultId).toBe(1);
    expect(options.cancelId).toBe(1);
    expect(options.signal).toBeInstanceOf(AbortSignal);

    mocks.showMessageBox.mockResolvedValueOnce({ response: 1 });
    await expect(confirmOwnerCommandOnMac('resume', state(), 60_000, parent)).resolves.toBe(false);
  });

  it('refuses without a dialog, saying why, when there is no Harness window to attach it to', async () => {
    await expect(confirmOwnerCommandOnMac('restart', state(), 60_000, async () => null)).rejects.toThrow('no window to ask you in');
    expect(mocks.showMessageBox).not.toHaveBeenCalled();
  });

  it('says no at the time limit even while the window it needs is still opening', async () => {
    const neverOpens = () => new Promise<null>(() => undefined);
    await expect(confirmOwnerCommandOnMac('restart', state(), 20, neverOpens)).resolves.toBe(false);
    expect(mocks.showMessageBox).not.toHaveBeenCalled();
  });

  it('counts an unanswered dialog as no once the time limit passes', async () => {
    mocks.showMessageBox.mockImplementationOnce(async (_parent?: unknown, raw?: unknown) => {
      const options = raw as { signal: AbortSignal };
      await new Promise((resolve) => options.signal.addEventListener('abort', resolve));
      return { response: 0 };
    });
    await expect(confirmOwnerCommandOnMac('restart', state(), 20, parent)).resolves.toBe(false);
  });
});
