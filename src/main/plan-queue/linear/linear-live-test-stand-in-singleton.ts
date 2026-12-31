/**
 * The copy's one stand-in Linear, wired to the real connector list, credential store and Linear connection. Kept apart from
 * the class so its tests never load the app's singletons. Only a live-test copy calls it: its IPC handler and its
 * start-up step that restores kept tickets.
 */
import { harnessLiveTestDataPath, isHarnessLiveTest } from '../../app/live-test-context';
import { getSettingsManager } from '../../core/config/settings-manager';
import { getConnectorAuthService } from '../../mcp/connector-auth-service';
import { getOrchestratorMcpRepository } from '../../mcp/mcp-multi-provider-singletons';
import { getLinearConnectionService } from './linear-connection-singleton';
import { LiveTestLinearStandIn } from './linear-live-test-stand-in';
import { liveTestLinearStandInStoreIn } from './linear-live-test-stand-in-state';

let instance: LiveTestLinearStandIn | null = null;

export function getLiveTestLinearStandIn(): LiveTestLinearStandIn {
  if (instance) return instance;
  const dataPath = harnessLiveTestDataPath();
  if (!dataPath) throw new Error('The stand-in Linear is only available in a live-test copy of Harness.');
  instance = new LiveTestLinearStandIn({
    kept: liveTestLinearStandInStoreIn(dataPath),
    readBearerToken: async (id) => {
      const auth = getConnectorAuthService();
      return auth.status(id).state === 'signed-in' ? auth.getAccessToken(id) : undefined;
    },
    isLiveTest: isHarnessLiveTest,
    upsertConnector: (record) => getOrchestratorMcpRepository().upsert(record).record,
    deleteConnector: (id) => getOrchestratorMcpRepository().delete(id),
    getConnector: (id) => getOrchestratorMcpRepository().get(id),
    setBearerToken: (id, token) => getConnectorAuthService().setBearerToken(id, token),
    readConnection: () => getSettingsManager().getAll().planQueueLinearConnection ?? null,
    forgetConnection: () => {
      getLinearConnectionService().forget();
    },
    now: () => Date.now(),
  });
  return instance;
}

export function _resetLiveTestLinearStandInForTesting(): void {
  instance = null;
}
