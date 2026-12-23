import { describe, expect, it, vi } from 'vitest';

vi.mock('../../core/config/settings-manager', () => ({
  getSettingsManager: () => ({ getAll: () => ({}) }),
}));
vi.mock('../../browser-gateway/browser-approval-store', () => ({
  getBrowserApprovalStore: () => ({ listRequests: () => [] }),
}));

import { CodexCliAdapter } from './codex-cli-adapter';

interface Notification { method: string; params: Record<string, unknown> }

/** A client that acknowledges `turn/start` at once but finishes the turn only when told to. */
function createClient() {
  const client = {
    exitPromise: new Promise<void>(() => undefined),
    notificationHandler: null as ((notification: Notification) => void) | null,
    request: vi.fn(async (method: string): Promise<object> => {
      if (method === 'thread/inject_items') return {};
      if (method !== 'turn/start') throw new Error(`Unexpected RPC: ${method}`);
      return { turn: { id: 'turn-1', status: 'inProgress' } };
    }),
    setNotificationHandler(handler: ((notification: Notification) => void) | null) { client.notificationHandler = handler; },
    subscribeNotifications(handler: (notification: Notification) => void) {
      const previous = client.notificationHandler;
      client.notificationHandler = (notification) => { previous?.(notification); handler(notification); };
      return () => { client.notificationHandler = previous; };
    },
    finishTurn() {
      client.notificationHandler?.({
        method: 'turn/completed',
        params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed', usage: { input_tokens: 1, output_tokens: 1 } } },
      });
    },
  };
  return client;
}

describe('Codex input acceptance', () => {
  it('reports the input accepted when Codex acknowledges it, before the turn finishes', async () => {
    const adapter = new CodexCliAdapter({ workingDir: process.cwd() });
    const client = createClient();
    Object.assign(adapter, { appServerClient: client, appServerThreadId: 'thread-1', useAppServer: true, isSpawned: true });
    const inputAccepted = vi.fn();
    let finished = false;
    const sending = adapter.sendInput('hello', undefined, { dispatch: { inputAccepted } }).then(() => { finished = true; });
    await vi.waitFor(() => expect(inputAccepted).toHaveBeenCalledOnce());
    expect(finished).toBe(false);
    client.finishTurn();
    await sending;
    expect(inputAccepted).toHaveBeenCalledOnce();
  });
  it('reports a message Harness wrote itself as accepted once Codex starts the turn for it', async () => {
    const adapter = new CodexCliAdapter({ workingDir: process.cwd() });
    const client = createClient();
    Object.assign(adapter, { appServerClient: client, appServerThreadId: 'thread-1', useAppServer: true, isSpawned: true });
    const inputAccepted = vi.fn();
    let finished = false;
    const sending = adapter.sendInput('carry on', undefined, { internalSource: 'global-pause-resume', dispatch: { inputAccepted } }).then(() => { finished = true; });
    await vi.waitFor(() => expect(inputAccepted).toHaveBeenCalledOnce());
    expect(finished).toBe(false);
    client.finishTurn();
    await sending;
    expect(inputAccepted).toHaveBeenCalledOnce();
  });
  it('does not report it accepted when Codex refuses to start the turn', async () => {
    const adapter = new CodexCliAdapter({ workingDir: process.cwd() });
    adapter.on('error', () => undefined);
    const client = createClient();
    client.request.mockImplementation(async (method: string) => {
      if (method === 'turn/start') throw new Error('turn refused');
      return {};
    });
    Object.assign(adapter, { appServerClient: client, appServerThreadId: 'thread-1', useAppServer: true, isSpawned: true });
    const inputAccepted = vi.fn();
    await expect(adapter.sendInput('carry on', undefined, { internalSource: 'global-pause-resume', dispatch: { inputAccepted } })).rejects.toThrow('turn refused');
    expect(inputAccepted).not.toHaveBeenCalled();
  });
});
