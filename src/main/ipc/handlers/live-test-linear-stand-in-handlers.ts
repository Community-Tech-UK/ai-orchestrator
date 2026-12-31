/**
 * Live-test app only: a stand-in Linear (one private team, the statuses Harness looks for, a few invented tickets) the copy's own
 * Linear code can connect to, so a check that needs a Linear connector runs in a copy that has no Linear sign-in and is given
 * none. See plan-queue/linear/linear-live-test-stand-in.ts for what it serves and what it does not.
 *
 * The handler exists only when Harness was started as a live-test copy (see live-test-context.ts); a normal app never
 * registers it. A refusal comes back as `LIVE_TEST_LINEAR_STAND_IN_REFUSED` with a plain reason.
 */

import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { IPC_CHANNELS } from '@contracts/channels';
import { LiveTestLinearStandInPayloadSchema } from '@contracts/schemas/remote-node';
import type { IpcResponse } from '../../../shared/types/ipc.types';
import { isHarnessLiveTest } from '../../app/live-test-context';
import { getLiveTestLinearStandIn } from '../../plan-queue/linear/linear-live-test-stand-in-singleton';
import { validatedHandler } from '../validated-handler';

function failure(code: string, message: string): IpcResponse {
  return { success: false, error: { code, message, timestamp: Date.now() } };
}

export function registerLiveTestLinearStandInHandlers(deps: {
  ensureTrustedSender?: (event: IpcMainInvokeEvent, channel: string) => IpcResponse | null;
} = {}): void {
  if (!isHarnessLiveTest()) return;

  ipcMain.handle(
    IPC_CHANNELS.LIVE_TEST_LINEAR_STAND_IN,
    validatedHandler(
      IPC_CHANNELS.LIVE_TEST_LINEAR_STAND_IN,
      LiveTestLinearStandInPayloadSchema,
      async (payload) => {
        const standIn = getLiveTestLinearStandIn();
        try {
          switch (payload.action) {
            case 'start':
              return { success: true, data: await standIn.start(payload.tickets, payload.keepAcrossRestart) };
            case 'edit':
              return { success: true, data: standIn.edit(payload.ticket, payload.status) };
            case 'clear':
              return { success: true, data: await standIn.clear() };
            case 'status':
              return { success: true, data: standIn.status() };
          }
        } catch (error) {
          return failure('LIVE_TEST_LINEAR_STAND_IN_REFUSED', error instanceof Error ? error.message : String(error));
        }
      },
      { ensureTrustedSender: deps.ensureTrustedSender, errorCode: 'LIVE_TEST_LINEAR_STAND_IN_FAILED' },
    ),
  );
}
