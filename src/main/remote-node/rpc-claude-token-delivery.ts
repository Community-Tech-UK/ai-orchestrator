import { getRemoteAuthService } from '../auth/remote-auth';
import { ClaudeTokenDeliverAckSchema, ClaudeTokenDeliverParamsSchema, type ClaudeTokenDeliverParams } from './claude-token-rpc';
import type { ClaudeTokenMintRegistry } from './claude-token-mint-registry';
import type { RpcRequestResponder, WorkerNodeConnectionServer } from './worker-node-connection';
import { createRpcError, createRpcResponse, RPC_ERROR_CODES, type RpcRequest, type RpcNotification } from './worker-node-rpc';

const privateRequestId = /^claude-token-private-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Drop references before any generic route or logging can inspect this envelope. */
export function eraseClaudeTokenDelivery(message: RpcRequest | RpcNotification): void {
  if (message.params && typeof message.params === 'object' && 'token' in message.params) message.params.token = '';
  message.params = undefined;
  message.token = undefined;
}

/** Private dispatch only: never render schema issues, thrown errors, or arbitrary request IDs. */
export function handleClaudeTokenDelivery(
  nodeId: string, request: RpcRequest, respond: RpcRequestResponder | undefined,
  connection: WorkerNodeConnectionServer, mints: ClaudeTokenMintRegistry,
): void {
  let payload: ClaudeTokenDeliverParams | undefined;
  let response;
  let current: (() => boolean) | null = null;
  try {
    if (typeof request.id !== 'string' || !privateRequestId.test(request.id) || !respond) return;
    current = connection.captureConfidentialResponder(nodeId, respond);
    if (!affirmative(current)) return;
    response = createRpcError(request.id, RPC_ERROR_CODES.UNAUTHORIZED, 'claude_token_delivery_refused');
    if (request.scope !== 'service' || typeof request.token !== 'string'
      || getRemoteAuthService().validateSessionToken(request.token, nodeId) !== true) return;
    const parsed = ClaudeTokenDeliverParamsSchema.safeParse(request.params);
    if (!parsed.success) return;
    payload = parsed.data;
    eraseClaudeTokenDelivery(request);
    ClaudeTokenDeliverAckSchema.parse(mints.receive(nodeId, payload, current));
    response = createRpcResponse(request.id, { delivered: true });
  } catch {
    // The sole failure response is fixed above; private errors must never leave this boundary.
  } finally {
    eraseClaudeTokenDelivery(request);
    if (payload) payload.token = '';
    if (response && respond && affirmative(current)) {
      try { respond(response); } catch { /* A closed responder must not escape to generic logging. */ }
    }
  }
}

function affirmative(check: (() => boolean) | null): boolean {
  try { return check?.() === true; } catch { return false; }
}
