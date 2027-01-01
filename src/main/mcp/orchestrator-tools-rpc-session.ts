import {
  SESSION_CLI_METHODS,
  OpenedSessionsSchema, SessionListPayloadSchema, SessionSendSchema, SessionAutoApproveSchema, SessionAutoApproveResultSchema,
  SessionIdPayloadSchema,
  SessionCliRehideResultSchema,
  SessionCliSetAccountPayloadSchema,
  SessionCliSetAccountResultSchema,
  SessionCliSetProviderPayloadSchema,
  SessionCliSetProviderResultSchema,
  type SessionCliOperations,
} from './session-cli';

/** Built in the app step (`session-cli-operations.ts`), so the RPC server never imports the instance manager. */
export type { SessionCliOperations } from './session-cli';

export function isSessionCliRpcMethod(method: string): boolean {
  return Object.values(SESSION_CLI_METHODS).some((value) => value === method);
}

export async function dispatchSessionCliRpc(
  method: string,
  callerInstanceId: string,
  payload: Record<string, unknown>,
  operations: SessionCliOperations | null,
): Promise<unknown> {
  if (!isSessionCliRpcMethod(method)) throw new Error('Unknown session command');
  if (!operations) throw new Error('Session commands are unavailable');
  if (method === SESSION_CLI_METHODS.listOpened) {
    SessionListPayloadSchema.parse(payload);
    return OpenedSessionsSchema.parse(await operations.listOpened(callerInstanceId));
  }
  if (method === SESSION_CLI_METHODS.send) {
    return SessionIdPayloadSchema.parse(await operations.send(callerInstanceId, SessionSendSchema.parse(payload)));
  }
  if (method === SESSION_CLI_METHODS.closeCheck) {
    return SessionIdPayloadSchema.parse(await operations.closeCheck(callerInstanceId, SessionIdPayloadSchema.parse(payload)));
  }
  if (method === SESSION_CLI_METHODS.setAutoApprove) {
    return SessionAutoApproveResultSchema.parse(await operations.setAutoApprove(callerInstanceId, SessionAutoApproveSchema.parse(payload)));
  }
  if (method === SESSION_CLI_METHODS.rehide) {
    const parsed = SessionIdPayloadSchema.parse(payload);
    return SessionCliRehideResultSchema.parse(await operations.rehide(callerInstanceId, parsed));
  }
  if (method === SESSION_CLI_METHODS.setAccount) {
    const parsed = SessionCliSetAccountPayloadSchema.parse(payload);
    return SessionCliSetAccountResultSchema.parse(await operations.setAccount(callerInstanceId, parsed));
  }
  const parsed = SessionCliSetProviderPayloadSchema.parse(payload);
  return SessionCliSetProviderResultSchema.parse(await operations.setProvider(callerInstanceId, parsed));
}
