import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  class FakeBrowserWindow {}
  // Stands in for the native box: it stays open until its signal fires, then reports the cancel button.
  const nativeShow = async (...args: unknown[]) => {
    const options = (args.length === 2 ? args[1] : args[0]) as { signal: AbortSignal; cancelId?: number };
    await new Promise((resolve) => {
      if (options.signal.aborted) resolve(undefined);
      options.signal.addEventListener('abort', resolve, { once: true });
    });
    return { response: options.cancelId ?? 0, checkboxChecked: false };
  };
  return { FakeBrowserWindow, nativeShow, dialog: { showMessageBox: vi.fn(nativeShow) } };
});

vi.mock('electron', () => ({ BrowserWindow: mocks.FakeBrowserWindow, dialog: mocks.dialog }));

import {
  _resetLiveTestMessageBoxesForTesting,
  answerLiveTestMessageBox,
  installLiveTestMessageBoxRecorder,
  openLiveTestMessageBoxes,
} from './live-test-message-boxes';

const question = { type: 'warning' as const, message: 'Restart?', detail: 'Paused.', buttons: ['Allow', 'Don\'t allow'], defaultId: 1, cancelId: 1 };

describe('live-test message box recorder', () => {
  let native: typeof mocks.dialog.showMessageBox;

  beforeEach(() => {
    _resetLiveTestMessageBoxesForTesting();
    native = vi.fn(mocks.nativeShow);
    mocks.dialog.showMessageBox = native;
    installLiveTestMessageBoxRecorder(() => 42);
  });

  it('records an attached box and answers it with the chosen button', async () => {
    const parent = new mocks.FakeBrowserWindow();
    const shown = mocks.dialog.showMessageBox(parent as never, question);
    const [box] = openLiveTestMessageBoxes();
    expect(box).toMatchObject({ message: 'Restart?', detail: 'Paused.', buttons: ['Allow', 'Don\'t allow'], defaultId: 1, cancelId: 1, attached: true, openedAt: 42 });
    // The native box got the parent and a signal of its own to close it with.
    expect(native.mock.calls[0][0]).toBe(parent);

    answerLiveTestMessageBox(box.id, 0);
    await expect(shown).resolves.toMatchObject({ response: 0 });
    expect(openLiveTestMessageBoxes()).toEqual([]);
  });

  it('shows a box with no parent window as not attached', async () => {
    const shown = mocks.dialog.showMessageBox(question);
    const [box] = openLiveTestMessageBoxes();
    expect(box.attached).toBe(false);
    answerLiveTestMessageBox(box.id, 1);
    await expect(shown).resolves.toMatchObject({ response: 1 });
  });

  it('does not report a box closed by its own time limit as answered', async () => {
    const limit = new AbortController();
    const shown = mocks.dialog.showMessageBox(new mocks.FakeBrowserWindow() as never, { ...question, signal: limit.signal });
    const [box] = openLiveTestMessageBoxes();
    limit.abort();
    await expect(shown).resolves.toMatchObject({ response: 1 });
    expect(() => answerLiveTestMessageBox(box.id, 0)).toThrow('no longer open');
  });

  it('refuses a button the box does not have, and leaves it open', () => {
    void mocks.dialog.showMessageBox(question);
    const [box] = openLiveTestMessageBoxes();
    expect(() => answerLiveTestMessageBox(box.id, 2)).toThrow('2 button(s)');
    expect(openLiveTestMessageBoxes()).toHaveLength(1);
    answerLiveTestMessageBox(box.id, 1);
  });

  it('wraps only once', () => {
    const wrapped = mocks.dialog.showMessageBox;
    installLiveTestMessageBoxRecorder();
    expect(mocks.dialog.showMessageBox).toBe(wrapped);
  });
});
