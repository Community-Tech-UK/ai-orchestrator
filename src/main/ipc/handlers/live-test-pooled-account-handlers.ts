/**
 * Live-test app only: make and give figures to stand-in pooled Claude accounts, for checks about how the pool routes a
 * first message or how the spare-usage rules treat a pooled account inside its last 36 hours (a copy has no signed-in
 * pool account of its own).
 *
 * The handler exists only when Harness was started as a live-test copy (see live-test-context.ts); a normal app never
 * registers it. It acts on accounts it made itself and refuses every other id, provider or shape. The rules live in
 * `LiveTestPooledAccounts`; this file is the thin IPC edge. Routing order, the ownership acknowledgement and enabling
 * stay the pool's own controls (`setProviderAccountPriorityOrder`, `acknowledgeProviderAccountOwnership`, `updateProviderAccount`).
 */

import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { IPC_CHANNELS } from '@contracts/channels';
import { LiveTestPooledAccountPayloadSchema } from '@contracts/schemas/quota';
import type { IpcResponse } from '../../../shared/types/ipc.types';
import { isHarnessLiveTest } from '../../app/live-test-context';
import {
  getLiveTestPooledAccounts,
  LiveTestPooledAccountRefusal,
} from '../../providers/account-pool/live-test-pooled-accounts';
import { accountProfilesInUse, type AccountInUseInstance } from '../../providers/account-pool/provider-account-list-rules';
import { validatedHandler } from '../validated-handler';

function failure(code: string, message: string): IpcResponse {
  return { success: false, error: { code, message, timestamp: Date.now() } };
}

export function registerLiveTestPooledAccountHandlers(deps: {
  ensureTrustedSender?: (event: IpcMainInvokeEvent, channel: string) => IpcResponse | null;
  getInstances?: () => readonly AccountInUseInstance[];
} = {}): void {
  if (!isHarnessLiveTest()) return;
  const accounts = getLiveTestPooledAccounts({
    profilesInUse: () => accountProfilesInUse(deps.getInstances?.() ?? [], 'claude'),
  });

  ipcMain.handle(
    IPC_CHANNELS.LIVE_TEST_POOLED_ACCOUNT,
    validatedHandler(
      IPC_CHANNELS.LIVE_TEST_POOLED_ACCOUNT,
      // The shape is checked inside, so every bad payload (another provider, an extra field) is this control's own refusal.
      z.unknown(),
      async (raw) => {
        const parsed = LiveTestPooledAccountPayloadSchema.safeParse(raw);
        if (!parsed.success) {
          const reason = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'payload'}: ${issue.message}`).join('; ');
          return failure('LIVE_TEST_POOLED_ACCOUNT_REFUSED', `Not a stand-in account request. ${reason}`);
        }
        const payload = parsed.data;
        try {
          switch (payload.action) {
            case 'create': {
              const created = accounts.create(payload.label);
              return { success: true, data: { ...accounts.status(), profileId: created.profileId } };
            }
            case 'set-usage':
              accounts.setUsage(payload.profileId, payload.usage);
              return { success: true, data: accounts.status() };
            case 'remove':
              accounts.remove(payload.profileId);
              return { success: true, data: accounts.status() };
            case 'status':
              return { success: true, data: accounts.status() };
          }
        } catch (error) {
          if (error instanceof LiveTestPooledAccountRefusal) {
            return failure('LIVE_TEST_POOLED_ACCOUNT_REFUSED', error.message);
          }
          throw error;
        }
      },
      { ensureTrustedSender: deps.ensureTrustedSender, errorCode: 'LIVE_TEST_POOLED_ACCOUNT_FAILED' },
    ),
  );
}
