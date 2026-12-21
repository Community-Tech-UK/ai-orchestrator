/**
 * Pause, restart, resume and window reload from native menus (the Harness menu and the Dock icon menu), so James
 * can use them when the window is dead or blank. Main process only: nothing here needs the renderer.
 *
 * Every action goes through `GlobalPauseService` / `SafeRestartService`, exactly like the window's buttons and the
 * agent command, and every pause/restart/resume asks for a native confirmation that shows the current pause state.
 * James is at his own Mac, so the agent switch ("Let agents restart Harness when it is safe") does not apply.
 */

import { app, dialog, Menu, type BrowserWindow, type MenuItemConstructorOptions, type MessageBoxOptions } from 'electron';
import type { GlobalPauseState } from '@contracts/schemas/global-pause';
import { getLogger } from '../logging/logger';
import type { GlobalPauseService } from './global-pause-service';
import type { SafeRestartService } from './safe-restart';
import { pauseAlreadyInPlace, pauseCanResume } from './pause-state-rules';

const logger = getLogger('OwnerPauseControls');
const REQUESTED_BY = 'owner:menu';

export interface OwnerPauseControlsDeps {
  pause: Pick<GlobalPauseService, 'getState' | 'pauseForRestart' | 'resume'>;
  restart: Pick<SafeRestartService, 'request'>;
  reloadWindow(reason: string): Promise<void>;
  /** Native yes/no question. Resolves true only when James picks the confirm button. */
  confirm(message: string, detail: string, confirmLabel: string): Promise<boolean>;
  /** Native message with one OK button. */
  inform(message: string, detail: string): Promise<void>;
}

/** One line on what is paused now, for the confirmation dialogs. Never includes notes or session names. */
export function describePauseState(state: GlobalPauseState): string {
  const held = state.entries.filter((entry) => entry.kind === 'session' && !['void', 'resumed', 'failed'].includes(entry.state)).length;
  switch (state.phase) {
    case 'none': return 'Right now nothing is paused.';
    case 'holding': return 'Right now new work is being held back, but nothing has been paused for a restart.';
    case 'collecting': return state.collectionFailed
      ? 'A pause stopped partway. Pause again to finish it, or resume to carry on without restarting.'
      : 'Harness is pausing now: it is stopping work and writing notes.';
    case 'ready': return `Everything is paused and it is safe to restart (${held} ${held === 1 ? 'session' : 'sessions'} waiting).`;
    case 'resuming': return state.resumeInterrupted
      ? 'A resume was cut short by a restart, so some work is still paused.'
      : 'Paused work is being resumed now.';
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class OwnerPauseControls {
  constructor(private readonly deps: OwnerPauseControlsDeps) {}

  async pauseForRestart(): Promise<void> {
    const state = this.deps.pause.getState();
    if (pauseAlreadyInPlace(state)) {
      await this.deps.inform('Harness is already paused', describePauseState(state));
      return;
    }
    const confirmed = await this.deps.confirm('Pause all work for a restart?',
      `${describePauseState(state)}\n\nEvery session and queue run will be stopped and saved with a note so it can carry on later. Harness does not restart until you choose to.`,
      'Pause for restart');
    if (!confirmed) return;
    logger.info('Pause for restart requested', { requestedBy: REQUESTED_BY });
    try {
      await this.deps.pause.pauseForRestart({ withNotes: true });
    } catch (error) {
      logger.warn('Pause for restart from the menu did not finish', { requestedBy: REQUESTED_BY, error: message(error) });
      await this.deps.inform('The pause did not finish', `${message(error)}\n\nTry again before restarting.`);
      return;
    }
    await this.deps.inform('Harness is paused and safe to restart',
      'Quit Harness or choose "Restart Harness safely" when you are ready. Choose "Resume paused work" to carry on without restarting.');
  }

  async restartSafely(): Promise<void> {
    const state = this.deps.pause.getState();
    if (state.phase !== 'none' && state.phase !== 'ready') {
      await this.deps.inform('Harness cannot restart safely right now', `${describePauseState(state)}${state.collectionFailed ? '' : '\n\nWait for that to finish, or resume or release it first.'}`);
      return;
    }
    const confirmed = await this.deps.confirm('Restart Harness safely?', state.phase === 'ready'
      ? `${describePauseState(state)}\n\nHarness restarts now and resumes the paused work by itself when it is back.`
      : `${describePauseState(state)}\n\nEvery session and queue run will be paused and saved, Harness restarts once that is done, and the work resumes by itself. If something will not stop, nothing restarts and the work carries on.`,
    'Restart safely');
    if (!confirmed) return;
    let accepted: { message: string };
    try {
      accepted = this.deps.restart.request({ kind: 'owner', via: 'menu' }, (reason) => {
        void this.deps.inform('Harness did not restart', `${reason} Nothing was restarted and the work was resumed.`)
          .catch((error: unknown) => logger.error('Could not show the refused restart', error instanceof Error ? error : undefined));
      });
    } catch (error) {
      await this.deps.inform('Harness did not restart', message(error));
      return;
    }
    await this.deps.inform('Restarting Harness', accepted.message);
  }

  async resume(): Promise<void> {
    const state = this.deps.pause.getState();
    if (!pauseCanResume(state)) {
      await this.deps.inform('Nothing is waiting to be resumed', describePauseState(state));
      return;
    }
    const confirmed = await this.deps.confirm('Resume paused work?',
      `${describePauseState(state)}\n\nEvery paused session and queue run starts again, carrying on from its note.`, 'Resume');
    if (!confirmed) return;
    // The question can stay open a while; something else may have resumed or discarded the pause meanwhile.
    const now = this.deps.pause.getState();
    if (!pauseCanResume(now)) {
      await this.deps.inform('Nothing is waiting to be resumed any more', describePauseState(now));
      return;
    }
    logger.info('Resume requested', { requestedBy: REQUESTED_BY });
    try {
      await this.deps.pause.resume();
    } catch (error) {
      await this.deps.inform('Resume did not finish', message(error));
      return;
    }
    const summary = this.deps.pause.getState().summary;
    if (summary) await this.deps.inform('Paused work resumed', summary);
  }

  /** Not destructive, so no confirmation (unlike the pause actions): the window is reloaded or reopened and work carries on. */
  async reloadWindow(): Promise<void> {
    await this.deps.reloadWindow('menu:reload-window');
  }

  menuItems(): MenuItemConstructorOptions[] {
    const run = (action: () => Promise<void>, name: string) => () => {
      action().catch((error: unknown) => logger.warn(`Menu action did not run: ${name}`, { error: String(error) }));
    };
    return [
      { label: 'Pause for restart…', click: run(() => this.pauseForRestart(), 'pause for restart') },
      { label: 'Restart Harness safely…', click: run(() => this.restartSafely(), 'restart safely') },
      { label: 'Resume paused work…', click: run(() => this.resume(), 'resume') },
      { label: 'Reload window', click: run(() => this.reloadWindow(), 'reload window') },
    ];
  }
}

/** Where a native dialog attaches. Null only when no window could be shown. */
export type DialogParent = () => Promise<BrowserWindow | null>;

/**
 * Shows a native message box attached to the Harness window. On macOS a message box with no parent window runs
 * synchronously (Electron's own note on `signal`): it blocks the main process, so every session stalls until
 * someone clicks, and it ignores a timeout. Attached to a window it is an ordinary sheet that does neither.
 */
async function showAttached(parentWindow: DialogParent, options: MessageBoxOptions): Promise<number | null> {
  const parent = await parentWindow();
  if (!parent) {
    logger.warn('No Harness window to show a dialog on; skipping it', { message: options.message });
    return null;
  }
  return (await dialog.showMessageBox(parent, options)).response;
}

/**
 * Asks James on the Mac whether a command-line restart or resume may go ahead. The command line is open to anything
 * running as his user, agents included, so this is the check that it really was him. Closes as "no" after the time
 * limit, so a command run over SSH while he is away is refused rather than left waiting.
 */
export async function confirmOwnerCommandOnMac(
  action: 'restart' | 'resume', state: GlobalPauseState, timeoutMs: number, parentWindow: DialogParent,
): Promise<boolean> {
  const signal = AbortSignal.timeout(timeoutMs);
  // A security question has to be seen: bring Harness to the front.
  app.focus({ steal: true });
  // The time limit covers opening the window too, so a window that never finishes loading cannot keep the question
  // (and the one-question-at-a-time slot) open. Electron closes a sheet already shown when the signal fires.
  const timedOut = new Promise<null>((resolve) => signal.addEventListener('abort', () => resolve(null), { once: true }));
  const response = await Promise.race([timedOut, showAttached(parentWindow, {
    type: 'warning', title: 'Harness',
    message: action === 'restart' ? 'A command on this Mac asked to restart Harness.' : 'A command on this Mac asked to resume paused work.',
    detail: `${describePauseState(state)}\n\nAllow it only if you ran "aio-mcp pause ${action}" yourself. An agent could have run it too. `
      + `This question closes by itself after ${Math.round(timeoutMs / 1000)} seconds.`,
    buttons: ['Allow', 'Don\'t allow'], defaultId: 1, cancelId: 1, signal,
  })]);
  if (response === null && !signal.aborted) throw new Error('Harness has no window to ask you in yet. Try again once it has started.');
  return response === 0 && !signal.aborted;
}

/**
 * Adds the controls to the macOS Harness menu and Dock menu. Windows and Linux have no tray and no menu bar, so
 * there is nowhere native to put them there.
 */
export function installOwnerPauseControls(deps: Pick<OwnerPauseControlsDeps, 'pause' | 'restart' | 'reloadWindow'> & {
  setAppMenuItems(items: MenuItemConstructorOptions[]): void;
  parentWindow: DialogParent;
}): OwnerPauseControls | null {
  if (process.platform !== 'darwin') return null;
  const controls = new OwnerPauseControls({
    ...deps,
    confirm: async (message, detail, confirmLabel) => await showAttached(deps.parentWindow, {
      type: 'question', title: 'Harness', message, detail, buttons: [confirmLabel, 'Cancel'], defaultId: 0, cancelId: 1,
    }) === 0,
    inform: async (message, detail) => {
      await showAttached(deps.parentWindow, { type: 'info', title: 'Harness', message, detail, buttons: ['OK'] });
    },
  });
  deps.setAppMenuItems(controls.menuItems());
  app.dock?.setMenu(Menu.buildFromTemplate(controls.menuItems()));
  return controls;
}
