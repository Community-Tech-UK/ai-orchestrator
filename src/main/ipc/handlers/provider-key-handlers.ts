/**
 * IPC surface for pasting a Copilot or Cursor key in Settings.
 *
 * ============================ SECURITY CONTRACT ============================
 * `provider-key:save` is a place a pasted key crosses the IPC boundary, so:
 *
 *   1. The payload is never logged. Only the tool and the account id are ever written to the log.
 *   2. The key is never returned and never put in an error message. A refused request reports a fixed sentence,
 *      not what Zod saw: the shared validator would repeat the names of unexpected fields, so the schema is wrapped
 *      to give one fixed refusal with no detail.
 *   3. A failure in the service is reported with fixed wording. The caught error is deliberately not passed to the
 *      logger or the response.
 *
 * The rules for what a good key looks like, and the saving itself, live in `ProviderKeyService`.
 * ===========================================================================
 */

import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { IPC_CHANNELS } from '@contracts/channels';
import {
  ProviderKeySavePayloadSchema,
  ProviderKeyStatusPayloadSchema,
  type ProviderKeySavePayload,
  type ProviderKeyStatusPayload,
} from '@contracts/schemas/provider-key.schemas';
import type { ProviderKeySaveResult, ProviderKeyStatus } from '../../../shared/types/provider-key.types';
import { getLogger } from '../../logging/logger';
import { getProviderKeyService } from '../../providers/account-pool/provider-key-route';
import type { ProviderKeyService } from '../../providers/account-pool/provider-key-service';
import { validatedHandler, type IpcResponse } from '../validated-handler';

const logger = getLogger('ProviderKeyHandlers');

const STARTING_MESSAGE = 'Harness is still starting. Try again in a moment.';
const FAILED_MESSAGE = 'The key could not be saved. Try again.';

export interface RegisterProviderKeyHandlersDeps {
  ensureTrustedSender?: (event: IpcMainInvokeEvent, channel: string) => IpcResponse | null;
  /** Defaults to the running app's service; throws while the app is still starting. */
  getService?: () => ProviderKeyService;
}

/** The same check as `schema`, but a refusal carries one fixed sentence and nothing the payload contained. */
function withoutEcho<T>(schema: z.ZodType<T>): z.ZodType<T> {
  return z.unknown().transform((value, ctx) => {
    const parsed = schema.safeParse(value);
    if (parsed.success) return parsed.data;
    ctx.addIssue({ code: 'custom', message: 'The request was not in the expected form.' });
    return z.NEVER;
  });
}

export function registerProviderKeyHandlers(deps: RegisterProviderKeyHandlersDeps = {}): void {
  const service = (): ProviderKeyService | null => {
    try {
      return (deps.getService ?? getProviderKeyService)();
    } catch {
      return null;
    }
  };

  ipcMain.handle(
    IPC_CHANNELS.PROVIDER_KEY_SAVE,
    validatedHandler<ProviderKeySavePayload, ProviderKeySaveResult>(
      IPC_CHANNELS.PROVIDER_KEY_SAVE,
      withoutEcho(ProviderKeySavePayloadSchema),
      async ({ tool, accountId, key }) => {
        const running = service();
        if (!running) return { success: true, data: { ok: false, problem: 'save_failed', message: STARTING_MESSAGE } };
        try {
          return { success: true, data: await running.save(tool, accountId, key) };
        } catch {
          logger.warn('A provider key request failed', { tool, accountId });
          return { success: true, data: { ok: false, problem: 'save_failed', message: FAILED_MESSAGE } };
        }
      },
      { ensureTrustedSender: deps.ensureTrustedSender, errorCode: 'PROVIDER_KEY_SAVE_FAILED' },
    ),
  );

  ipcMain.handle(
    IPC_CHANNELS.PROVIDER_KEY_STATUS,
    validatedHandler<ProviderKeyStatusPayload, Pick<ProviderKeyStatus, 'present' | 'savedAt'> & { problem?: string }>(
      IPC_CHANNELS.PROVIDER_KEY_STATUS,
      withoutEcho(ProviderKeyStatusPayloadSchema),
      async ({ tool, accountId }) => {
        const running = service();
        if (!running) return { success: true, data: { present: false } };
        try {
          const { present, savedAt, problem } = await running.status(tool, accountId);
          return { success: true, data: { present, ...(savedAt !== undefined ? { savedAt } : {}), ...(problem ? { problem } : {}) } };
        } catch {
          logger.warn('A provider key status check failed', { tool, accountId });
          return { success: true, data: { present: false } };
        }
      },
      { ensureTrustedSender: deps.ensureTrustedSender, errorCode: 'PROVIDER_KEY_STATUS_FAILED' },
    ),
  );
}
