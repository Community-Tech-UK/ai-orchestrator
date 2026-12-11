/**
 * Live-test app only: callers for the Plan Queue live-test child tools, and the restart-orphan stand-in they reap.
 *
 * Registered only when Harness was started as a live-test copy (see live-test-context.ts); a normal app never has these
 * channels. The bounds and the reason for them are in plan-queue-livetest-child-call.ts and plan-queue-livetest-child-orphan.ts.
 */
import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { IPC_CHANNELS } from '@contracts/channels';
import type { IpcResponse } from '../../../shared/types/ipc.types';
import { harnessLiveTestDataPath, isHarnessLiveTest } from '../../app/live-test-context';
import type { InstanceManager } from '../../instance/instance-manager';
import { createPlanQueueToolDefinitions } from '../../mcp/plan-queue-tools';
import { getPlanQueueCoordinator } from '../../plan-queue/plan-queue-coordinator';
import {
  ChildCallSchema,
  ChildCallerCreateSchema,
  ChildCallerRemoveSchema,
  LivetestChildCallers,
} from '../../plan-queue/plan-queue-livetest-child-call';
import { getLivetestChildService } from '../../plan-queue/plan-queue-livetest-child';
import { ChildOrphanSchema, LivetestChildOrphans } from '../../plan-queue/plan-queue-livetest-child-orphan';
import { getPlanQueueLiveTestFixtures } from '../../plan-queue/plan-queue-livetest-fixture';
import { createPlanQueueToolOperations } from '../../plan-queue/plan-queue-tool-operations';
import { validatedHandler } from '../validated-handler';

let callers: LivetestChildCallers | null = null;
let orphans: LivetestChildOrphans | null = null;

export function registerLiveTestChildCallHandlers(deps: {
  instanceManager: InstanceManager;
  ensureTrustedSender?: (event: IpcMainInvokeEvent, channel: string) => IpcResponse | null;
}): void {
  if (!isHarnessLiveTest()) return;
  const { instanceManager, ensureTrustedSender } = deps;
  const ops = createPlanQueueToolOperations(getPlanQueueCoordinator);
  const service = (): LivetestChildCallers => {
    callers ??= new LivetestChildCallers({
      dataPath: harnessLiveTestDataPath,
      instances: instanceManager,
      fixtures: () => getPlanQueueLiveTestFixtures(getPlanQueueCoordinator()).list(),
      toolsFor: instanceId => createPlanQueueToolDefinitions({ instanceId, planQueueTools: ops }),
      removeChildrenOf: instanceId => getLivetestChildService().removeOwnedBy(instanceId),
    });
    return callers;
  };
  const orphanService = (): LivetestChildOrphans => {
    orphans ??= new LivetestChildOrphans({ dataPath: harnessLiveTestDataPath, instances: instanceManager });
    return orphans;
  };
  const options = (errorCode: string) => ({ ensureTrustedSender, errorCode });

  ipcMain.handle(IPC_CHANNELS.LIVE_TEST_CHILD_CALLER_CREATE, validatedHandler(
    IPC_CHANNELS.LIVE_TEST_CHILD_CALLER_CREATE, ChildCallerCreateSchema,
    async (payload) => ({ success: true, data: await service().create(payload) }), options('LIVE_TEST_CHILD_CALLER_CREATE_FAILED')));
  ipcMain.handle(IPC_CHANNELS.LIVE_TEST_CHILD_CALL, validatedHandler(
    IPC_CHANNELS.LIVE_TEST_CHILD_CALL, ChildCallSchema,
    async (payload) => ({ success: true, data: await service().call(payload) }), options('LIVE_TEST_CHILD_CALL_REFUSED')));
  ipcMain.handle(IPC_CHANNELS.LIVE_TEST_CHILD_CALLER_REMOVE, validatedHandler(
    IPC_CHANNELS.LIVE_TEST_CHILD_CALLER_REMOVE, ChildCallerRemoveSchema,
    async (payload) => ({ success: true, data: await service().remove(payload.callerInstanceId) }), options('LIVE_TEST_CHILD_CALLER_REMOVE_FAILED')));
  ipcMain.handle(IPC_CHANNELS.LIVE_TEST_CHILD_ORPHAN, validatedHandler(
    IPC_CHANNELS.LIVE_TEST_CHILD_ORPHAN, ChildOrphanSchema,
    async (payload) => ({ success: true, data: await orphanService().run(payload.action) }), options('LIVE_TEST_CHILD_ORPHAN_FAILED')));
}
