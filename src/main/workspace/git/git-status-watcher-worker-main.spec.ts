import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import type {
  GitStatusWatcherWorkerInboundMsg,
  GitStatusWatcherWorkerOutboundMsg,
} from './git-status-watcher-protocol';

type ElectronParentPort = EventEmitter & {
  start: Mock<() => void>;
  postMessage: Mock<(message: GitStatusWatcherWorkerOutboundMsg) => void>;
};

function processWithParentPort(): NodeJS.Process & { parentPort?: ElectronParentPort } {
  return process as NodeJS.Process & { parentPort?: ElectronParentPort };
}

/** Wait until parentPort.postMessage has been called `count` times. */
async function waitForPostMessages(
  parentPort: ElectronParentPort,
  count: number,
  timeoutMs = 2_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (parentPort.postMessage.mock.calls.length < count) {
    if (Date.now() > deadline) {
      throw new Error(
        `timed out waiting for ${count} postMessage call(s); got ${parentPort.postMessage.mock.calls.length}`,
      );
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

describe('git-status-watcher-worker-main', () => {
  const originalParentPort = processWithParentPort().parentPort;

  afterEach(() => {
    processWithParentPort().parentPort = originalParentPort;
    vi.restoreAllMocks();
    vi.resetModules();
  });

  function installParentPort(): ElectronParentPort {
    const parentPort = Object.assign(new EventEmitter(), {
      start: vi.fn(),
      postMessage: vi.fn(),
    }) as ElectronParentPort;
    processWithParentPort().parentPort = parentPort;
    return parentPort;
  }

  it('keeps its watches alive, and reports when they go quiet and when they work again', async () => {
    const { getFileWatchRevival } = await import('../../util/file-watch-revival');
    const revival = getFileWatchRevival();
    const start = vi.spyOn(revival, 'start').mockReturnValue(undefined);
    const stop = vi.spyOn(revival, 'stop').mockReturnValue(undefined);
    const onQuiet = vi.spyOn(revival, 'onQuiet');
    const onRevived = vi.spyOn(revival, 'onRevived');
    const parentPort = installParentPort();
    await import('./git-status-watcher-worker-main');

    expect(start).toHaveBeenCalledOnce();
    onQuiet.mock.calls[0][0]();
    onRevived.mock.calls[0][0]();
    expect(parentPort.postMessage.mock.calls.map(([message]) => message)).toEqual([
      { type: 'watches-quiet', quiet: true },
      { type: 'watches-quiet', quiet: false },
    ]);

    parentPort.emit('message', { data: { type: 'shutdown', id: 1 } satisfies GitStatusWatcherWorkerInboundMsg });
    await waitForPostMessages(parentPort, 3);
    expect(stop).toHaveBeenCalledOnce();
  });

  it('receives set-repos and shutdown over Electron utilityProcess parentPort', async () => {
    const parentPort = installParentPort();
    await import('./git-status-watcher-worker-main');

    const setReposMessage: GitStatusWatcherWorkerInboundMsg = {
      type: 'set-repos',
      id: 1,
      repoPaths: [],
    };
    parentPort.emit('message', { data: setReposMessage });
    await waitForPostMessages(parentPort, 1);

    expect(parentPort.start).toHaveBeenCalledOnce();
    expect(parentPort.postMessage).toHaveBeenCalledWith({
      type: 'response',
      id: 1,
      ok: true,
      watchedRepos: [],
    } satisfies GitStatusWatcherWorkerOutboundMsg);

    const shutdownMessage: GitStatusWatcherWorkerInboundMsg = {
      type: 'shutdown',
      id: 2,
    };
    parentPort.emit('message', { data: shutdownMessage });
    await waitForPostMessages(parentPort, 2);

    expect(parentPort.postMessage).toHaveBeenCalledWith({
      type: 'response',
      id: 2,
      ok: true,
      watchedRepos: [],
    } satisfies GitStatusWatcherWorkerOutboundMsg);
  });
});
