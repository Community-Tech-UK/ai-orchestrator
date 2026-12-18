import { describe, expect, it, vi } from 'vitest';

vi.mock('../../core/config/settings-manager', () => ({
  getSettingsManager: () => ({ getAll: () => ({}) }),
}));
vi.mock('../../browser-gateway/browser-approval-store', () => ({
  getBrowserApprovalStore: () => ({ listRequests: () => [] }),
}));

import { CodexCliAdapter } from './codex-cli-adapter';

type Notification = { method: string; params: Record<string, unknown> };

/** A client that acknowledges `turn/start` at once but finishes the turn only when told to. */
function createClient() {
  const client = {
    exitPromise: new Promise<void>(() => undefined),
    notificationHandler: null as ((notification: Notification) => void) | null,
    request: vi.fn(async (method: string) => {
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
});
