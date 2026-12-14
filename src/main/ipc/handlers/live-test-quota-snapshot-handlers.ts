/**
 * Live-test app only: hold a Claude usage snapshot in the copy, for checks that need one model's weekly allowance spent
 * while the all-models window is not (a copy has no signed-in account to produce that, and the usage probe's address
 * cannot be redirected).
 *
 * The handler exists only when Harness was started as a live-test copy (see live-test-context.ts); a normal app never
 * registers it. The figures go through the probe's own parser (`liveTestClaudeSnapshot`) and are pinned in the quota
 * service, so a later poll or session telemetry cannot replace them until `clear`. The pin is in memory: stopping the
 * copy ends it. It touches the provider-level Claude snapshot only, never a pool account's.
 */

import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { IPC_CHANNELS } from '@contracts/channels';
import { LiveTestQuotaSnapshotPayloadSchema } from '@contracts/schemas/quota';
import type { IpcResponse } from '../../../shared/types/ipc.types';
import { isHarnessLiveTest } from '../../app/live-test-context';
import { getProviderQuotaService } from '../../core/system/provider-quota-service';
import { liveTestClaudeSnapshot } from '../../core/system/provider-quota/live-test-claude-snapshot';
import { validatedHandler } from '../validated-handler';

function failure(code: string, message: string): IpcResponse {
  return { success: false, error: { code, message, timestamp: Date.now() } };
}

/** Counts and figures only: the window ids, labels, used percent and reset time. */
function status() {
  const quota = getProviderQuotaService();
  const snapshot = quota.getSnapshot('claude');
  return {
    pinned: quota.isLiveTestPinned('claude'),
    windows: (snapshot?.windows ?? []).map(({ id, label, used, limit, resetsAt }) => ({ id, label, used, limit, resetsAt })),
  };
}

export function registerLiveTestQuotaSnapshotHandlers(deps: {
  ensureTrustedSender?: (event: IpcMainInvokeEvent, channel: string) => IpcResponse | null;
} = {}): void {
  if (!isHarnessLiveTest()) return;

  ipcMain.handle(
    IPC_CHANNELS.LIVE_TEST_QUOTA_SNAPSHOT,
    validatedHandler(
      IPC_CHANNELS.LIVE_TEST_QUOTA_SNAPSHOT,
      LiveTestQuotaSnapshotPayloadSchema,
      async (payload) => {
        const quota = getProviderQuotaService();
        if (payload.action === 'set') {
          let snapshot;
          try {
            snapshot = liveTestClaudeSnapshot(payload.usage);
          } catch (error) {
            return failure('LIVE_TEST_QUOTA_SNAPSHOT_REFUSED', error instanceof Error ? error.message : String(error));
          }
          quota.pinLiveTestSnapshot('claude', snapshot);
        } else if (payload.action === 'clear') {
          quota.releaseLiveTestSnapshot('claude');
        }
        return { success: true, data: status() };
      },
      { ensureTrustedSender: deps.ensureTrustedSender, errorCode: 'LIVE_TEST_QUOTA_SNAPSHOT_FAILED' },
    ),
  );
}
