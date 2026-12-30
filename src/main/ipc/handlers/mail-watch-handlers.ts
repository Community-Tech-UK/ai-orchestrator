import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { IPC_CHANNELS } from '@contracts/channels';
import { validateIpcPayload } from '@contracts/schemas/common';
import { MailPreviewMessageSchema, MailRuleRefSchema, MailSessionRefSchema, MailWatchActionSchema } from '@contracts/schemas/mail-watch';
import type { IpcResponse } from '../../../shared/types/ipc.types';
import { getLogger } from '../../logging/logger';
import { MailRefusal } from '../../mail-watch/mail-refusal';
import { getActiveMailWatchControl, mailWatchAttention, requireMailWatchControl } from '../../mail-watch/mail-watch-control';

const logger = getLogger('MailWatchHandlers');

/** James's controls for email watching. A refusal is written for him to read, so it is passed on as it is. */
export function registerMailWatchHandlers(deps: { ensureTrustedSender: (event: IpcMainInvokeEvent, channel: string) => IpcResponse | null }): void {
  const handle = (channel: string, run: (payload: unknown) => unknown): void => {
    ipcMain.handle(channel, async (event, payload: unknown): Promise<IpcResponse> => {
      const refused = deps.ensureTrustedSender(event, channel);
      if (refused) return refused;
      try {
        return { success: true, data: await run(payload) };
      } catch (error) {
        if (error instanceof MailRefusal) return { success: false, error: { code: 'MAIL_WATCH_REFUSED', message: error.message, timestamp: Date.now() } };
        logger.error('An email watching request failed', error instanceof Error ? error : undefined, { channel });
        return { success: false, error: { code: 'MAIL_WATCH_FAILED', message: 'Something went wrong in Harness.', timestamp: Date.now() } };
      }
    });
  };
  handle(IPC_CHANNELS.MAIL_WATCH_OVERVIEW, () => requireMailWatchControl().overview());
  handle(IPC_CHANNELS.MAIL_WATCH_FAULTS, () => mailWatchAttention());
  handle(IPC_CHANNELS.MAIL_WATCH_RULE, (payload) => requireMailWatchControl().rule(validateIpcPayload(MailRuleRefSchema, payload, 'MAIL_WATCH_RULE').watchId));
  handle(IPC_CHANNELS.MAIL_WATCH_PREVIEW, (payload) => requireMailWatchControl().preview(validateIpcPayload(MailPreviewMessageSchema, payload, 'MAIL_WATCH_PREVIEW')));
  handle(IPC_CHANNELS.MAIL_WATCH_ACT, (payload) => requireMailWatchControl().act(validateIpcPayload(MailWatchActionSchema, payload, 'MAIL_WATCH_ACT')));
  handle(IPC_CHANNELS.MAIL_WATCH_SESSION_WAITS, (payload) => (
    getActiveMailWatchControl()?.sessionWaits(validateIpcPayload(MailSessionRefSchema, payload, 'MAIL_WATCH_SESSION_WAITS').instanceId) ?? []));
}
