import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, type IpcResponse } from '../../../../shared/types/ipc.types';
import type { InstanceManager } from '../../../instance/instance-manager';

const { emitRendererEvent, handlers, listCommands, watch } = vi.hoisted(() => ({
  emitRendererEvent: vi.fn(),
  handlers: new Map<string, (event: unknown, payload: unknown) => Promise<IpcResponse>>(),
  listCommands: vi.fn(),
  watch: vi.fn(),
}));

vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, handler: (event: unknown, payload: unknown) => Promise<IpcResponse>) => handlers.set(channel, handler) },
}));
vi.mock('chokidar', () => ({ default: { watch } }));
vi.mock('../../../commands/markdown-command-registry', () => ({ getMarkdownCommandRegistry: () => ({ listCommands }) }));
vi.mock('../../../agents/agent-registry', () => ({ getAgentRegistry: () => ({ listAgents: async () => ({ scanDirs: [] }) }) }));
vi.mock('../../../tools/tool-registry', () => ({ getToolRegistry: () => ({ listTools: async () => ({ scanDirs: [] }) }) }));
vi.mock('../../../plugins/plugin-manager', () => ({ getOrchestratorPluginManager: () => ({ listPlugins: async () => ({ scanDirs: [] }) }) }));
vi.mock('../../../instance/output-style-registry', () => ({ getOutputStyleRegistry: () => ({ listUserStyles: async () => ({ scanDirs: [] }) }) }));
vi.mock('../../../event-bus/main-event-bus', () => ({ getMainEventBus: () => ({ emitRendererEvent }) }));

import { registerEcosystemHandlers } from '../ecosystem-handlers';

const project = { workingDirectory: '/project' };
const start = () => handlers.get(IPC_CHANNELS.ECOSYSTEM_WATCH_START)!({}, project);
const stop = () => handlers.get(IPC_CHANNELS.ECOSYSTEM_WATCH_STOP)!({}, project);

describe('watching the extension folders', () => {
  /** Watchers opened and not closed. */
  let open: Set<EventEmitter>;
  /** Finishes each pending look-up of the folders to watch, oldest first. */
  let found: (() => void)[];

  beforeEach(() => {
    handlers.clear();
    open = new Set();
    found = [];
    listCommands.mockReset().mockImplementation(() => new Promise((resolve) => {
      found.push(() => resolve({ scanDirs: ['/project/.claude/commands'] }));
    }));
    watch.mockReset().mockImplementation(() => {
      const watcher = Object.assign(new EventEmitter(), { close: async () => { open.delete(watcher); } });
      open.add(watcher);
      return watcher;
    });
    registerEcosystemHandlers({} as InstanceManager);
  });

  it('opens one watcher and closes it when stopped', async () => {
    const started = start();
    found[0]();
    expect(await started).toMatchObject({ success: true, data: { watching: true } });
    expect(open.size).toBe(1);
    await stop();
    expect(open.size).toBe(0);
  });

  it('opens nothing when stopped while still finding the folders', async () => {
    const started = start();
    await stop();
    found[0]();
    expect(await started).toMatchObject({ success: true, data: { watching: false } });
    expect(open.size).toBe(0);
  });

  it('opens one watcher when started again while still finding the folders', async () => {
    const started = [start(), start()];
    found.forEach((finish) => finish());
    for (const reply of await Promise.all(started)) expect(reply).toMatchObject({ success: true, data: { watching: true } });
    expect(open.size).toBe(1);
    await stop();
    expect(open.size).toBe(0);
  });

  it('keeps only the later start after a stop in between', async () => {
    const first = start();
    await stop();
    const second = start();
    found.forEach((finish) => finish());
    await Promise.all([first, second]);
    expect(open.size).toBe(1);
    await stop();
    expect(open.size).toBe(0);
  });

  it('can start again after failing to find the folders', async () => {
    listCommands.mockRejectedValueOnce(new Error('unreadable'));
    expect((await start()).success).toBe(false);
    const started = start();
    found[0]();
    await started;
    expect(open.size).toBe(1);
  });

  it('tells both of two overlapping starts when it fails', async () => {
    watch.mockImplementationOnce(() => { throw new Error('no watcher'); });
    const started = [start(), start()];
    found.forEach((finish) => finish());
    for (const reply of await Promise.all(started)) expect(reply.success).toBe(false);
    expect(open.size).toBe(0);
  });

  it('can start again after the watcher fails to open', async () => {
    watch.mockImplementationOnce(() => { throw new Error('no watcher'); });
    const failed = start();
    found[0]();
    expect((await failed).success).toBe(false);
    const started = start();
    found[1]();
    expect(await started).toMatchObject({ success: true, data: { watching: true } });
    expect(open.size).toBe(1);
  });

  it('keeps watching the other folders when one cannot be watched', async () => {
    const started = start();
    found[0]();
    await started;
    const [watcher] = open;
    expect(() => watcher.emit('error', new Error('EACCES'))).not.toThrow();
    watcher.emit('change', '/project/.claude/commands/a.md');
    expect(emitRendererEvent).toHaveBeenCalledWith(IPC_CHANNELS.ECOSYSTEM_CHANGED, expect.objectContaining({ event: 'change' }));
    expect(open.size).toBe(1);
  });
});
