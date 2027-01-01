import {
  SESSION_CLI_METHODS,
  SessionCliRehidePayloadSchema,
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
  if (method === SESSION_CLI_METHODS.rehide) {
    const parsed = SessionCliRehidePayloadSchema.parse(payload);
    return SessionCliRehideResultSchema.parse(await operations.rehide(callerInstanceId, parsed));
  }
  if (method === SESSION_CLI_METHODS.setAccount) {
    const parsed = SessionCliSetAccountPayloadSchema.parse(payload);
    return SessionCliSetAccountResultSchema.parse(await operations.setAccount(callerInstanceId, parsed));
  }
  const parsed = SessionCliSetProviderPayloadSchema.parse(payload);
  return SessionCliSetProviderResultSchema.parse(await operations.setProvider(callerInstanceId, parsed));
}
