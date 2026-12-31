/**
 * Live-test app only: a disposable Codex session whose model provider is a loopback stand-in, so a
 * native Codex stream retry or to-do list can be provoked on demand (see live-test-codex-stand-in.ts).
 *
 * The handler exists only when Harness was started as a live-test copy (its own profile and ownership
 * receipt, see live-test-context.ts); a normal app never registers it. A session is made in a folder
 * this module creates inside the test profile, and only a session made here can be read or removed here.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { IPC_CHANNELS } from '@contracts/channels';
import { LiveTestCodexStandInPayloadSchema } from '@contracts/schemas/instance';
import type { IpcResponse } from '../../../shared/types/ipc.types';
import { harnessLiveTestDataPath, isHarnessLiveTest } from '../../app/live-test-context';
import {
  claimLiveTestCodexStandInFolder,
  DEFAULT_LIVE_TEST_CODEX_DROPS,
  LiveTestCodexStandInServer,
  liveTestCodexStandInSendStatus,
  MAX_LIVE_TEST_CODEX_STAND_INS,
  releaseLiveTestCodexStandInFolder,
} from '../../cli/adapters/live-test-codex-stand-in';
import type { InstanceManager } from '../../instance/instance-manager';
import { validatedHandler } from '../validated-handler';

interface OwnedStandIn { folder: string; server: LiveTestCodexStandInServer }

/** Session id to its folder and server, for sessions made here and not yet removed. */
const owned = new Map<string, OwnedStandIn>();

function notOurs(): IpcResponse {
  return {
    success: false,
    error: {
      code: 'NOT_A_LIVE_TEST_CODEX_STAND_IN',
      message: 'Only a session started by liveTestCodexStandIn({action: "start"}) can be read or removed here.',
      timestamp: Date.now(),
    },
  };
}

async function discard(folder: string, server: LiveTestCodexStandInServer | undefined): Promise<void> {
  try {
    await server?.close();
  } finally {
    releaseLiveTestCodexStandInFolder(folder);
    await rm(folder, { recursive: true, force: true });
  }
}

export function registerLiveTestCodexStandInHandler(deps: {
  instanceManager: InstanceManager;
  ensureTrustedSender?: (event: IpcMainInvokeEvent, channel: string) => IpcResponse | null;
}): void {
  if (!isHarnessLiveTest()) return;
  const { instanceManager, ensureTrustedSender } = deps;

  ipcMain.handle(
    IPC_CHANNELS.LIVE_TEST_CODEX_STAND_IN,
    validatedHandler(
      IPC_CHANNELS.LIVE_TEST_CODEX_STAND_IN,
      LiveTestCodexStandInPayloadSchema,
      async (payload) => {
        if (payload.action === 'start') {
          const dataPath = harnessLiveTestDataPath();
          if (!dataPath) throw new Error('The Codex stand-in is only available in a live-test copy of Harness.');
          if (owned.size >= MAX_LIVE_TEST_CODEX_STAND_INS) {
            throw new Error(`At most ${MAX_LIVE_TEST_CODEX_STAND_INS} live-test Codex stand-in sessions may exist at once. Remove one first.`);
          }
          const folder = await mkdtemp(join(dataPath, 'codex-stand-in-'));
          let server: LiveTestCodexStandInServer | undefined;
          try {
            const { dropStreams = DEFAULT_LIVE_TEST_CODEX_DROPS, refuseFirstSend, todoList } = payload;
            server = await LiveTestCodexStandInServer.start(dropStreams, todoList);
            if (!claimLiveTestCodexStandInFolder(folder, server.port, { refuseFirstSend, todoList })) {
              throw new Error(`At most ${MAX_LIVE_TEST_CODEX_STAND_INS} live-test Codex stand-in sessions may exist at once. Remove one first.`);
            }
            const instance = await instanceManager.createInstance({
              workingDirectory: folder,
              provider: 'codex',
              // The stand-in answers with fixed text and at most one to-do list; nothing here may run a tool unasked.
              yoloMode: false,
              displayName: 'Live-test Codex stand-in',
            });
            owned.set(instance.id, { folder, server });
            return { success: true, data: { instanceId: instance.id, port: server.port } };
          } catch (error) {
            await discard(folder, server);
            throw error;
          }
        }

        const entry = owned.get(payload.instanceId);
        if (!entry) return notOurs();

        if (payload.action === 'status') {
          return {
            success: true,
            data: { ...entry.server.status(), ...liveTestCodexStandInSendStatus(entry.folder), sessionPresent: Boolean(instanceManager.getInstance(payload.instanceId)) },
          };
        }

        try {
          // Already closed some other way: nothing to stop, but its server and folder are still ours to clean up.
          if (instanceManager.getInstance(payload.instanceId)) await instanceManager.terminateInstance(payload.instanceId, false);
        } finally {
          owned.delete(payload.instanceId);
          await discard(entry.folder, entry.server);
        }
        return { success: true };
      },
      { ensureTrustedSender, errorCode: 'LIVE_TEST_CODEX_STAND_IN_FAILED' },
    ),
  );
}

export function _resetLiveTestCodexStandInForTesting(): void {
  owned.clear();
}
