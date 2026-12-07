/**
 * The parent-process side of `aio-mcp session set-provider` (`session-cli.ts`). It calls the same step as the
 * composer's provider picker (`requestModelChange`), so the picker's refusals, including a session working on a Linear
 * ticket (`linear-session-provider-guard.ts`), reach the command unchanged.
 *
 * A Plan Queue worker, checker or triage session is refused: the run chose its provider (a checker from a different
 * family than its worker, providers left out after a failed check), and an agent moving it would skip those choices.
 * A queue session working on a Linear ticket gets the picker's own refusal for that instead, from the same guard.
 */
import type { SessionCliOperations } from '../mcp/session-cli';
import type { Instance, RuntimeChangeRequest } from '../../shared/types/instance.types';
import { machineSessionReasonOf } from '../../shared/utils/machine-session';
import { assertLinearSessionKeepsProvider } from './lifecycle/linear-session-provider-guard';
import { getLogger } from '../logging/logger';

const logger = getLogger('SessionCli');

export const SESSION_CLI_NOT_FOUND = (sessionId: string): string => `There is no session ${sessionId}.`;
export const SESSION_CLI_NOT_YOURS =
  'This session did not start that one, so it can\'t change its provider. Only the session that started it can.';
export const SESSION_CLI_QUEUE_SESSION = 'That session belongs to a Plan Queue run, which chose its provider. '
  + 'Change the run\'s providers instead (plan_queue_control set-routing); its next session uses them.';

export interface SessionCliInstances {
  getInstance(instanceId: string): Instance | undefined;
  requestModelChange(instanceId: string, request: RuntimeChangeRequest): Promise<Instance>;
}

export function createSessionCliOperations(instances: SessionCliInstances): SessionCliOperations {
  return {
    async setProvider(callerInstanceId, { sessionId, provider, model }) {
      const target = instances.getInstance(sessionId);
      if (!target) throw new Error(SESSION_CLI_NOT_FOUND(sessionId));
      if (target.parentId !== callerInstanceId) throw new Error(SESSION_CLI_NOT_YOURS);
      if (machineSessionReasonOf(target) === 'plan-queue') {
        if (provider !== target.provider) assertLinearSessionKeepsProvider(target);
        throw new Error(SESSION_CLI_QUEUE_SESSION);
      }
      const changed = await instances.requestModelChange(sessionId, { provider, ...(model ? { model } : {}) });
      logger.info('Session provider change requested through aio-mcp', { sessionId, provider, requestedBy: callerInstanceId });
      return { sessionId, provider, waitsForTurn: changed.desiredRuntime !== undefined };
    },
  };
}
