/**
 * Live-test app only: arm, read, release or cancel one hold on a completed Claude turn's usage (see
 * `instance/live-test-usage-hold.ts`), so a check can change the session's effort before the usage is booked.
 *
 * This handler exists only when Harness was started as a live-test copy; a normal app never registers it. `arm` acts
 * only on a Claude session running on this computer whose working folder resolves inside the copy's own profile (a
 * remote session's folder path names a folder on the worker, not one here), one hold at a time. The same is checked
 * again when the turn is held and when it is released, and a release waits for the settings change to finish. The other
 * actions answer only for the id `arm` returned. Removing the session, cancelling or the time limit books the held turn.
 */
import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { IPC_CHANNELS } from '@contracts/channels';
import { LiveTestUsageHoldPayloadSchema } from '@contracts/schemas/quota';
import type { IpcResponse } from '../../../shared/types/ipc.types';
import { harnessLiveTestDataPath, isHarnessLiveTest } from '../../app/live-test-context';
import { isInsideLiveTestProfile } from '../../app/live-test-profile-folder';
import type { InstanceManager } from '../../instance/instance-manager';
import type { Instance } from '../../../shared/types/instance.types';
import {
  armLiveTestUsageHold,
  cancelLiveTestUsageHold,
  cancelLiveTestUsageHoldForInstance,
  liveTestUsageHoldStatus,
  releaseLiveTestUsageHold,
  type LiveTestUsageHoldRefusal,
} from '../../instance/live-test-usage-hold';
import { validatedHandler } from '../validated-handler';

const DEFAULT_TIMEOUT_MS = 120000;

function refuse(message: string): IpcResponse {
  return { success: false, error: { code: 'LIVE_TEST_USAGE_HOLD_REFUSED', message, timestamp: Date.now() } };
}

const UNKNOWN_HOLD = 'That is not the current hold. Use the holdId returned by liveTestUsageHold({action: "arm"}).';

const RELEASE_REFUSALS: Record<LiveTestUsageHoldRefusal, string> = {
  unknown: UNKNOWN_HOLD,
  not_held: 'No turn is being held. Read the hold with action "status".',
  not_owned: "The session is no longer a Claude session on this computer working inside this copy's profile. Cancel the hold.",
  change_unfinished: 'The change to the session has not finished: wait until it is ready again, or cancel the hold.',
  effort_unchanged: "The session's effort has not changed from the held turn's. Change it, or cancel the hold.",
};

/** Why the control may not act on this session as it is now; null when it may. */
function ownershipRefusal(instance: Instance | undefined, dataPath: string): string | null {
  if (!instance) return 'No session with that id exists in this copy.';
  if (instance.provider !== 'claude') return 'Only a Claude session can have its usage held.';
  if (instance.executionLocation.type !== 'local') return 'Only a session running on this computer can have its usage held.';
  if (!isInsideLiveTestProfile(instance.workingDirectory, dataPath)) {
    return "The session's working folder must be inside this copy's own profile folder.";
  }
  return null;
}

export function registerLiveTestUsageHoldHandler(deps: {
  instanceManager: Pick<InstanceManager, 'getInstance' | 'on'>;
  ensureTrustedSender?: (event: IpcMainInvokeEvent, channel: string) => IpcResponse | null;
}): void {
  if (!isHarnessLiveTest()) return;
  const { instanceManager, ensureTrustedSender } = deps;
  instanceManager.on('instance:removed', (instanceId: string) => cancelLiveTestUsageHoldForInstance(instanceId));

  ipcMain.handle(
    IPC_CHANNELS.LIVE_TEST_USAGE_HOLD,
    validatedHandler(
      IPC_CHANNELS.LIVE_TEST_USAGE_HOLD,
      LiveTestUsageHoldPayloadSchema,
      async (payload): Promise<IpcResponse> => {
        if (payload.action === 'arm') {
          const dataPath = harnessLiveTestDataPath();
          if (!dataPath) throw new Error('The usage hold control is only available in a live-test copy of Harness.');
          const session = () => instanceManager.getInstance(payload.instanceId);
          const refusal = ownershipRefusal(session(), dataPath);
          if (refusal) return refuse(refusal);
          const armed = armLiveTestUsageHold(
            payload.instanceId,
            payload.timeoutMs ?? DEFAULT_TIMEOUT_MS,
            session,
            () => ownershipRefusal(session(), dataPath) === null,
          );
          return armed ? { success: true, data: armed } : refuse('Another usage hold is still armed or held.');
        }

        if (payload.action === 'release') {
          const released = releaseLiveTestUsageHold(payload.holdId);
          return typeof released === 'string' ? refuse(RELEASE_REFUSALS[released]) : { success: true, data: released };
        }

        const status = payload.action === 'cancel'
          ? cancelLiveTestUsageHold(payload.holdId)
          : liveTestUsageHoldStatus(payload.holdId);
        return status ? { success: true, data: status } : refuse(UNKNOWN_HOLD);
      },
      { ensureTrustedSender, errorCode: 'LIVE_TEST_USAGE_HOLD_FAILED' },
    ),
  );
}
