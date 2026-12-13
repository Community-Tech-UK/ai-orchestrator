/**
 * Live-test copies only: records every native message box Harness shows, and lets a live test answer one as if a button
 * had been clicked. Over SSH an agent cannot see or click a native box on the test Mac (macOS refuses screen capture and
 * synthetic input there), so without this every check that needs an answer to one was left for James.
 *
 * It wraps `dialog.showMessageBox` once, for the whole app, so every caller is seen without changing any of them. An
 * answer closes the native box through an abort signal of its own and hands the caller that button's index; the
 * caller's own signal (a time limit, say) still closes it as before and is never reported as an answer. A box with no
 * parent window on macOS blocks the main process, so it cannot be answered from here; `attached: false` shows it.
 */

import { randomUUID } from 'node:crypto';
import { BrowserWindow, dialog, type MessageBoxOptions, type MessageBoxReturnValue } from 'electron';

export interface LiveTestMessageBox {
  id: string;
  title: string | null;
  message: string;
  detail: string | null;
  buttons: string[];
  defaultId: number | null;
  cancelId: number | null;
  attached: boolean;
  openedAt: number;
}

interface OpenBox { box: LiveTestMessageBox; answer: (button: number) => void }

const open = new Map<string, OpenBox>();
let installed = false;

/** Wraps `dialog.showMessageBox`. Call only in a live-test copy; a second call does nothing. */
export function installLiveTestMessageBoxRecorder(now: () => number = Date.now): void {
  if (installed) return;
  installed = true;
  const original = dialog.showMessageBox.bind(dialog) as (...args: unknown[]) => Promise<MessageBoxReturnValue>;

  const recorded = async (first: BrowserWindow | MessageBoxOptions, second?: MessageBoxOptions): Promise<MessageBoxReturnValue> => {
    const parent = first instanceof BrowserWindow ? first : null;
    const options = (parent ? second : first) as MessageBoxOptions;
    const answered = new AbortController();
    let answer: number | null = null;
    const id = randomUUID();
    open.set(id, {
      box: {
        id,
        title: options.title ?? null,
        message: options.message,
        detail: options.detail ?? null,
        buttons: options.buttons ?? ['OK'],
        defaultId: options.defaultId ?? null,
        cancelId: options.cancelId ?? null,
        attached: parent !== null,
        openedAt: now(),
      },
      answer: (button) => { answer = button; answered.abort(); },
    });
    const signal = options.signal ? AbortSignal.any([options.signal, answered.signal]) : answered.signal;
    try {
      const result = parent ? await original(parent, { ...options, signal }) : await original({ ...options, signal });
      return answer === null ? result : { ...result, response: answer };
    } finally {
      open.delete(id);
    }
  };
  dialog.showMessageBox = recorded as typeof dialog.showMessageBox;
}

export function openLiveTestMessageBoxes(): LiveTestMessageBox[] {
  return [...open.values()].map(({ box }) => box);
}

/** Answers an open box with that button. Throws when the box is no longer open or has no such button. */
export function answerLiveTestMessageBox(id: string, button: number): void {
  const entry = open.get(id);
  if (!entry) throw new Error('That message box is no longer open.');
  if (button >= entry.box.buttons.length) throw new Error(`That message box has ${entry.box.buttons.length} button(s).`);
  open.delete(id);
  entry.answer(button);
}

export function _resetLiveTestMessageBoxesForTesting(): void {
  open.clear();
  installed = false;
}
