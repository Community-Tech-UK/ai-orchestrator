/**
 * Live-test app only: a test Mac of the copy's own, for watching where a job made by the Automations form goes.
 *
 * The handler exists only when Harness was started as a live-test copy (see live-test-context.ts); a normal app never
 * registers it. A job is made the way the form makes it, with the ordinary `automationCreate`; this only stages the
 * test Mac the job's placement rule reads, in the copy's own profile (see computers/live-test-test-mac.ts).
 */

import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { IPC_CHANNELS } from '@contracts/channels';
import { LiveTestTestMacPayloadSchema } from '@contracts/schemas/remote-node';
import type { IpcResponse } from '../../../shared/types/ipc.types';
import { isHarnessLiveTest } from '../../app/live-test-context';
import { getAutomationStore } from '../../automations';
import { automationComputerRule, automationPrefersOtherComputer } from '../../automations/automation-computer-preference';
import { armLiveTestTestMac, disarmLiveTestTestMac, liveTestRemoteChecksDir } from '../../computers/live-test-test-mac';
import { readTestMachines, readUseThisMac } from '../../computers/test-machine-file';
import { getWorkerNodeRegistry } from '../../remote-node/worker-node-registry';
import { validatedHandler } from '../validated-handler';

function failure(code: string, message: string): IpcResponse {
  return { success: false, error: { code, message, timestamp: Date.now() } };
}

export function registerLiveTestTestMacHandlers(deps: {
  ensureTrustedSender?: (event: IpcMainInvokeEvent, channel: string) => IpcResponse | null;
} = {}): void {
  if (!isHarnessLiveTest()) return;

  ipcMain.handle(
    IPC_CHANNELS.LIVE_TEST_TEST_MAC,
    validatedHandler(
      IPC_CHANNELS.LIVE_TEST_TEST_MAC,
      LiveTestTestMacPayloadSchema,
      async (payload) => {
        if (payload.action === 'set') {
          armLiveTestTestMac(payload.nodeName);
        } else if (payload.action === 'clear') {
          disarmLiveTestTestMac();
          return { success: true, data: { armed: false } };
        }
        const directory = liveTestRemoteChecksDir();
        // Never read the real test machine file from here: unarmed, there is nothing to report.
        if (!directory) {
          return payload.action === 'status' && payload.automationId
            ? failure('LIVE_TEST_TEST_MAC_NOT_ARMED', 'No stand-in test Mac is set up. Call liveTestTestMac({action: "set", nodeName}) first.')
            : { success: true, data: { armed: false } };
        }
        const testMachines = readTestMachines();
        const nodeNames = new Set(testMachines.flatMap(machine => (machine.nodeName ? [machine.nodeName] : [])));
        const workerConnected = getWorkerNodeRegistry().getHealthyNodes().some(node => nodeNames.has(node.name));
        let placement: unknown;
        if (payload.action === 'status' && payload.automationId) {
          const automation = await getAutomationStore().get(payload.automationId);
          if (!automation) return failure('AUTOMATION_NOT_FOUND', `No automation ${payload.automationId} in this copy.`);
          // Same rule the runner applies, read without starting anything. `rule` has `stayHere` (the stated line) or the
          // workers it may use; with none connected and no `stayHere`, the job waits.
          placement = {
            prefersOtherComputer: automationPrefersOtherComputer(automation.action),
            rule: automationComputerRule(automation.action) ?? null,
            executionAuthority: automation.action.executionAuthority !== undefined,
          };
        }
        return { success: true, data: { armed: true, directory, testMachines, useThisMac: readUseThisMac(), workerConnected, ...(placement ? { placement } : {}) } };
      },
      { ensureTrustedSender: deps.ensureTrustedSender, errorCode: 'LIVE_TEST_TEST_MAC_FAILED' },
    ),
  );
}
