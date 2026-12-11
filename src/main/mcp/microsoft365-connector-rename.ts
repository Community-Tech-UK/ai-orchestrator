import { IPC_CHANNELS } from '../../shared/types/ipc.types';
import type { OrchestratorMcpServer } from '../../shared/types/mcp-orchestrator.types';
import { getMainEventBus } from '../event-bus/main-event-bus';
import { getGraphConnectorService } from '../graph/graph-connector-service';
import { assertConnectorName } from './connector-storage';
import { getCliMcpConfigService, getOrchestratorMcpRepository } from './mcp-multi-provider-singletons';

export interface RenameMicrosoft365ConnectorInput {
  name: string;
  newName: string;
}

export interface RenamedMicrosoft365Connector {
  name: string;
  previousName: string;
  username?: string;
}

/**
 * Finds the Microsoft 365 connector called `name` (in any case) and checks that
 * `newName` is free. Changing only the case of its own name is allowed.
 */
export function findMicrosoft365ConnectorToRename(input: RenameMicrosoft365ConnectorInput): OrchestratorMcpServer {
  assertConnectorName(input.newName);
  const entries = getOrchestratorMcpRepository().list();
  const current = entries.find(({ record }) => record.name.toLowerCase() === input.name.toLowerCase())?.record;
  if (!current) throw new Error(`No connector is called ${input.name}. Check the name on the Connectors screen.`);
  if (current.kind !== 'microsoft365') {
    throw new Error(`${current.name} is not a Microsoft 365 connector. This command renames Microsoft 365 connectors only.`);
  }
  if (current.name === input.newName) throw new Error(`The connector is already called ${current.name}.`);
  const newName = input.newName.toLowerCase();
  if (entries.some(({ record }) => record.id !== current.id && record.name.toLowerCase() === newName)) {
    throw new Error('A connector already uses that name. Choose a different name.');
  }
  return current;
}

/**
 * Renames a Microsoft 365 connector in place. It keeps its id, so the account,
 * email access, injection targets and write permission (all keyed by id or by
 * the account) stay as they are. Sessions running now were given the old name
 * and lose its tools; new sessions get them under the new name.
 */
export async function renameMicrosoft365Connector(input: RenameMicrosoft365ConnectorInput): Promise<RenamedMicrosoft365Connector> {
  const current = findMicrosoft365ConnectorToRename(input);
  const config = getCliMcpConfigService();
  config.orchestratorUpsert({ id: current.id, name: input.newName });
  getMainEventBus().emitRendererEvent(IPC_CHANNELS.MCP_MULTI_PROVIDER_STATE_CHANGED, await config.getMultiProviderState());
  const username = current.accountId ? getGraphConnectorService().accountEmail(current.accountId) : undefined;
  return { name: input.newName, previousName: current.name, ...(username ? { username } : {}) };
}
