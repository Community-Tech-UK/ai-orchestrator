/**
 * The copy's one stand-in Linear, wired to the real connector list, credential store and Linear connection. Kept apart from
 * the class so its tests never load the app's singletons. Only a live-test copy's IPC handler ever calls it.
 */
import { isHarnessLiveTest } from '../../app/live-test-context';
import { getSettingsManager } from '../../core/config/settings-manager';
import { getConnectorAuthService } from '../../mcp/connector-auth-service';
import { getOrchestratorMcpRepository } from '../../mcp/mcp-multi-provider-singletons';
import { getLinearConnectionService } from './linear-connection-singleton';
import { LiveTestLinearStandIn } from './linear-live-test-stand-in';

let instance: LiveTestLinearStandIn | null = null;

export function getLiveTestLinearStandIn(): LiveTestLinearStandIn {
  instance ??= new LiveTestLinearStandIn({
    isLiveTest: isHarnessLiveTest,
    upsertConnector: (record) => getOrchestratorMcpRepository().upsert(record).record,
    deleteConnector: (id) => getOrchestratorMcpRepository().delete(id),
    getConnector: (id) => getOrchestratorMcpRepository().get(id)?.record ?? null,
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
