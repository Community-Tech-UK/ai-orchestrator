import { randomUUID } from 'node:crypto';
import {
  MICROSOFT365_CLI_METHODS,
  Microsoft365CliAddPayloadSchema,
  Microsoft365CliAddResultSchema,
  Microsoft365CliRenamePayloadSchema,
  Microsoft365CliRenameResultSchema,
} from './microsoft365-cli';
import type { AddedMicrosoft365Connector, AddMicrosoft365ConnectorInput } from './microsoft365-connector-add';
import type { RenamedMicrosoft365Connector, RenameMicrosoft365ConnectorInput } from './microsoft365-connector-rename';

const APPROVAL_TIMEOUT_MS = 5 * 60_000;

/** What James is asked to approve. */
export interface Microsoft365ApprovalRequest {
  action: 'microsoft365_add_account' | 'microsoft365_rename_connector';
  description: string;
  details: Record<string, unknown>;
}

export interface Microsoft365CliOperations {
  assertNameAvailable(name: string): void;
  /** Returns the connector's current name as saved; throws a plain error when it cannot be renamed. */
  findConnectorToRename(input: RenameMicrosoft365ConnectorInput): string;
  /** Resolves true only when the operator approved it in Harness; auto-approval never counts. */
  requestApproval(instanceId: string, request: Microsoft365ApprovalRequest, signal?: AbortSignal): Promise<boolean>;
  add(input: AddMicrosoft365ConnectorInput): Promise<AddedMicrosoft365Connector>;
  /** Checks again before renaming, since the connectors may have changed while James decided. */
  rename(input: RenameMicrosoft365ConnectorInput): Promise<RenamedMicrosoft365Connector>;
}

export function isMicrosoft365CliRpcMethod(method: string): boolean {
  return Object.values(MICROSOFT365_CLI_METHODS).some(value => value === method);
}

/**
 * Agents may start adding an account or renaming a connector, but the operator
 * approves it first, and Microsoft sign-in itself stays with the operator. These
 * commands cannot change sign-in settings or which accounts agents may write to
 * (the privileged settings command can, when James asks).
 */
export async function dispatchMicrosoft365CliRpc(
  method: string,
  instanceId: string,
  payload: Record<string, unknown>,
  signal?: AbortSignal,
  injected?: Microsoft365CliOperations,
): Promise<unknown> {
  if (method === MICROSOFT365_CLI_METHODS.add) {
    const input = Microsoft365CliAddPayloadSchema.parse(payload);
    const operations = injected ?? (await defaultOperations());
    operations.assertNameAvailable(input.name);
    const approved = await operations.requestApproval(instanceId, {
      action: 'microsoft365_add_account',
      description: `Add a Microsoft 365 account as the connector ${input.name}${input.mailEnabled ? ', with email' : ''}? `
        + 'Microsoft sign-in opens in your browser after you approve. Whether agents may write to it stays your choice on the connector.',
      details: { connectorName: input.name, mailEnabled: input.mailEnabled },
    }, signal);
    if (!approved) throw new Error('The Microsoft 365 account was not added: the request was not approved in Harness.');
    signal?.throwIfAborted();
    return Microsoft365CliAddResultSchema.parse(await operations.add(input));
  }
  if (method === MICROSOFT365_CLI_METHODS.rename) {
    const input = Microsoft365CliRenamePayloadSchema.parse(payload);
    const operations = injected ?? (await defaultOperations());
    const currentName = operations.findConnectorToRename(input);
    const approved = await operations.requestApproval(instanceId, {
      action: 'microsoft365_rename_connector',
      description: `Rename the Microsoft 365 connector ${currentName} to ${input.newName}? `
        + 'Agents will see its tools under the new name in new sessions; sessions already running lose them. '
        + 'The sign-in and write permission stay as they are.',
      details: { connectorName: currentName, newName: input.newName },
    }, signal);
    if (!approved) throw new Error('The connector was not renamed: the request was not approved in Harness.');
    signal?.throwIfAborted();
    return Microsoft365CliRenameResultSchema.parse(await operations.rename(input));
  }
  throw new Error('Unknown microsoft365 command');
}

async function defaultOperations(): Promise<Microsoft365CliOperations> {
  // Lazy: keeps the Graph, SQLite and connector stores out of the RPC server's module graph.
  const [
    { addMicrosoft365Connector, assertMicrosoft365ConnectorNameAvailable },
    { findMicrosoft365ConnectorToRename, renameMicrosoft365Connector },
    { getPermissionRegistry },
  ] = await Promise.all([
    import('./microsoft365-connector-add'),
    import('./microsoft365-connector-rename'),
    import('../orchestration/permission-registry'),
  ]);
  return {
    assertNameAvailable: assertMicrosoft365ConnectorNameAvailable,
    findConnectorToRename: input => findMicrosoft365ConnectorToRename(input).name,
    add: addMicrosoft365Connector,
    rename: renameMicrosoft365Connector,
    requestApproval: async (instanceId, request, signal) => {
      signal?.throwIfAborted();
      const registry = getPermissionRegistry();
      const id = `${request.action}_${randomUUID()}`;
      const cancel = (): void => { registry.resolve(id, false, 'cancelled'); };
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        const decision = await registry.requestPermission({
          id,
          instanceId,
          ...request,
          createdAt: Date.now(),
          timeoutMs: APPROVAL_TIMEOUT_MS,
        });
        return decision.granted && decision.decidedBy === 'user';
      } finally {
        signal?.removeEventListener('abort', cancel);
      }
    },
  };
}
