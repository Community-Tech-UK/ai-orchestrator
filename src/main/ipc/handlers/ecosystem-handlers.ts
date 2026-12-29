/**
 * Ecosystem IPC Handlers
 *
 * Exposes file-based "extensibility" surfaces to the renderer:
 * - Slash commands (markdown)
 * - Custom agents (markdown)
 * - Local tools (CommonJS JS modules)
 * - Plugins (JS hooks)
 *
 * This is intentionally implemented in-repo (no runtime dependency on sibling repos).
 */

import { ipcMain, IpcMainInvokeEvent } from 'electron';
import { IPC_CHANNELS, IpcResponse } from '../../../shared/types/ipc.types';
import { validateIpcPayload } from '@contracts/schemas/common';
import { EcosystemListPayloadSchema } from '@contracts/schemas/provider';
import type { InstanceManager } from '../../instance/instance-manager';
import { getMarkdownCommandRegistry } from '../../commands/markdown-command-registry';
import { getAgentRegistry } from '../../agents/agent-registry';
import { getToolRegistry } from '../../tools/tool-registry';
import { getOrchestratorPluginManager } from '../../plugins/plugin-manager';
import { getOutputStyleRegistry } from '../../instance/output-style-registry';
import { listOutputStyles } from '../../instance/output-style';
import chokidar, { type FSWatcher } from 'chokidar';
import { getLogger } from '../../logging/logger';
import { getMainEventBus } from '../../event-bus/main-event-bus';

const logger = getLogger('EcosystemHandlers');

interface FolderWatch {
  /** Settles once the watcher is open; every start for the folder gets this same answer. */
  opening?: Promise<{ watching: boolean; dirs?: string[] }>;
  watcher?: FSWatcher;
}

export function registerEcosystemHandlers(instanceManager: InstanceManager): void {
  /** One entry per watched folder, added before its watcher opens so that a stop in between cancels it. */
  const watches = new Map<string, FolderWatch>();

  async function buildWatchDirs(workingDirectory: string): Promise<string[]> {
    const commands = await getMarkdownCommandRegistry().listCommands(workingDirectory);
    const agents = await getAgentRegistry().listAgents(workingDirectory);
    const tools = await getToolRegistry().listTools(workingDirectory);
    const plugins = await getOrchestratorPluginManager().listPlugins(workingDirectory, instanceManager);
    const outputStyles = await getOutputStyleRegistry().listUserStyles(workingDirectory);

    const dirs = [
      ...commands.scanDirs,
      ...agents.scanDirs,
      ...tools.scanDirs,
      ...plugins.scanDirs,
      ...outputStyles.scanDirs,
    ];

    // De-dupe, keep stable order.
    const out: string[] = [];
    const seen = new Set<string>();
    for (const d of dirs) {
      if (!d) continue;
      if (seen.has(d)) continue;
      seen.add(d);
      out.push(d);
    }
    return out;
  }

  function openWatcher(wd: string, dirs: string[]): FSWatcher {
    const watcher = chokidar.watch(dirs, {
      ignoreInitial: true,
      ignored: ['**/node_modules/**', '**/.git/**'],
      persistent: true,
    });

    const emitChanged = (event: string, filePath: string) => {
      try {
        getMainEventBus().emitRendererEvent(IPC_CHANNELS.ECOSYSTEM_CHANGED, {
          workingDirectory: wd,
          event,
          path: filePath,
          timestamp: Date.now(),
        });
      } catch (error) {
        logger.warn('Failed to send ecosystem changed event to renderer window', { event, filePath, error: error instanceof Error ? error.message : String(error) });
      }
    };

    watcher.on('add', (p) => emitChanged('add', p));
    watcher.on('change', (p) => emitChanged('change', p));
    watcher.on('unlink', (p) => emitChanged('unlink', p));
    // One unreadable folder ends up here; the others are still watched, so the watch stays open.
    watcher.on('error', (error) => {
      logger.warn('Could not watch an extension folder', { workingDirectory: wd, error: error instanceof Error ? error.message : String(error) });
    });
    return watcher;
  }

  async function openWatch(wd: string, watch: FolderWatch): Promise<{ watching: boolean; dirs?: string[] }> {
    try {
      const dirs = await buildWatchDirs(wd);
      if (watches.get(wd) !== watch) return { watching: false };
      watch.watcher = openWatcher(wd, dirs);
      return { watching: true, dirs };
    } catch (error) {
      if (watches.get(wd) === watch) watches.delete(wd);
      throw error;
    }
  }

  ipcMain.handle(
    IPC_CHANNELS.ECOSYSTEM_LIST,
    async (
      _event: IpcMainInvokeEvent,
      payload: unknown
    ): Promise<IpcResponse> => {
      try {
        const validated = validateIpcPayload(EcosystemListPayloadSchema, payload, 'ECOSYSTEM_LIST');
        const workingDirectory = validated.workingDirectory;

        // Ensure edits show up immediately in the UI.
        getMarkdownCommandRegistry().clearCache(workingDirectory);
        getAgentRegistry().clearCache(workingDirectory);
        getToolRegistry().clearCache(workingDirectory);
        getOrchestratorPluginManager().clearCache(workingDirectory);
        getOutputStyleRegistry().clearCache(workingDirectory);

        const commands = await getMarkdownCommandRegistry().listCommands(
          workingDirectory
        );
        const agents = await getAgentRegistry().listAgents(workingDirectory);
        const tools = await getToolRegistry().listTools(workingDirectory);
        const plugins = await getOrchestratorPluginManager().listPlugins(
          workingDirectory,
          instanceManager
        );
        const outputStyles = await getOutputStyleRegistry().listUserStyles(workingDirectory);

        // Built-in styles are the curated source of truth (output-style.ts); the
        // renderer picker merges them with the discovered user styles above.
        const builtInOutputStyles = listOutputStyles().map((s) => ({
          name: s.name,
          label: s.label,
        }));

        return {
          success: true,
          data: {
            workingDirectory,
            commands,
            agents,
            tools,
            plugins,
            outputStyles,
            builtInOutputStyles
          }
        };
      } catch (error) {
        return {
          success: false,
          error: {
            code: 'ECOSYSTEM_LIST_FAILED',
            message: (error as Error).message,
            timestamp: Date.now()
          }
        };
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.ECOSYSTEM_WATCH_START,
    async (
      _event: IpcMainInvokeEvent,
      payload: unknown
    ): Promise<IpcResponse> => {
      try {
        const validated = validateIpcPayload(EcosystemListPayloadSchema, payload, 'ECOSYSTEM_WATCH_START');
        const wd = validated.workingDirectory;
        if (!wd) return { success: true, data: { watching: false } };
        let watch = watches.get(wd);
        if (!watch) {
          watch = {};
          watches.set(wd, watch);
          watch.opening = openWatch(wd, watch);
        }
        return { success: true, data: await watch.opening };
      } catch (error) {
        return {
          success: false,
          error: {
            code: 'ECOSYSTEM_WATCH_START_FAILED',
            message: (error as Error).message,
            timestamp: Date.now()
          }
        };
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.ECOSYSTEM_WATCH_STOP,
    async (
      _event: IpcMainInvokeEvent,
      payload: unknown
    ): Promise<IpcResponse> => {
      try {
        const validated = validateIpcPayload(EcosystemListPayloadSchema, payload, 'ECOSYSTEM_WATCH_STOP');
        const wd = validated.workingDirectory;
        const watch = wd ? watches.get(wd) : null;
        if (!watch) return { success: true, data: { watching: false } };
        watches.delete(wd);
        await watch.watcher?.close();
        return { success: true, data: { watching: false } };
      } catch (error) {
        return {
          success: false,
          error: {
            code: 'ECOSYSTEM_WATCH_STOP_FAILED',
            message: (error as Error).message,
            timestamp: Date.now()
          }
        };
      }
    }
  );
}
