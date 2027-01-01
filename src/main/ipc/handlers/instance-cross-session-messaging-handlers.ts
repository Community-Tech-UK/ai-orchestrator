/**
 * IPC handlers for user-initiated cross-session messaging from the renderer:
 * sending a message to another live instance, and listing which instances are
 * currently addressable.
 */

import { ipcMain, IpcMainInvokeEvent } from 'electron';
import { IPC_CHANNELS } from '@contracts/channels';
import { validateIpcPayload } from '@contracts/schemas/common';
import {
  CrossSessionMessageSendPayloadSchema,
  InstanceListMessageableSessionsPayloadSchema,
} from '@contracts/schemas/instance';
import type { IpcResponse } from '../../../shared/types/ipc.types';
import { getCrossSessionMessagingService } from '../../instance/cross-session-messaging';

export function registerInstanceCrossSessionMessagingHandlers(): void {
  ipcMain.handle(
    IPC_CHANNELS.INSTANCE_SEND_CROSS_SESSION_MESSAGE,
    async (_event: IpcMainInvokeEvent, payload: unknown): Promise<IpcResponse> => {
      try {
        const validated = validateIpcPayload(
          CrossSessionMessageSendPayloadSchema,
          payload,
          'INSTANCE_SEND_CROSS_SESSION_MESSAGE',
        );
        // The discriminated result (delivered/rejected/not-found/ambiguous) is
        // the payload itself, not a success/failure split — the renderer needs
        // to show *why* a send was rejected, not just that it failed.
        const result = await getCrossSessionMessagingService().sendMessage(validated);
        return { success: true, data: result };
      } catch (error) {
        return {
          success: false,
          error: {
            code: 'CROSS_SESSION_MESSAGE_SEND_FAILED',
            message: (error as Error).message,
            timestamp: Date.now(),
          },
        };
      }
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.INSTANCE_LIST_MESSAGEABLE_SESSIONS,
    async (_event: IpcMainInvokeEvent, payload: unknown): Promise<IpcResponse> => {
      try {
        const validated = validateIpcPayload(
          InstanceListMessageableSessionsPayloadSchema,
          payload,
          'INSTANCE_LIST_MESSAGEABLE_SESSIONS',
        );
        const result = getCrossSessionMessagingService().listMessageableSessions(
          validated.sourceInstanceId,
        );
        return { success: true, data: result };
      } catch (error) {
        return {
          success: false,
          error: {
            code: 'LIST_MESSAGEABLE_SESSIONS_FAILED',
            message: (error as Error).message,
            timestamp: Date.now(),
          },
        };
      }
    },
  );
}
