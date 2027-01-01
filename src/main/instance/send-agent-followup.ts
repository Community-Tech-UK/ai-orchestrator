import { getLogger } from '../logging/logger';
import type { InstanceManager } from './instance-manager';

const logger = getLogger('AgentFollowup');

/** Report acceptance at handoff. Waiting for sendInput itself can mean waiting for the entire reply. */
export async function sendAgentFollowup(
  manager: Pick<InstanceManager, 'sendInput'>,
  instanceId: string,
  message: string,
  assertCurrent: () => void,
): Promise<void> {
  assertCurrent();
  await new Promise<void>((resolve, reject) => {
    let dispatched = false;
    manager.sendInput(instanceId, message, undefined, {
      internalSource: 'project-session-agent',
      automatedInput: true,
      assertProviderDispatchCurrent: assertCurrent,
      beforeProviderDispatch: () => {
        assertCurrent();
        dispatched = true;
        resolve();
      },
    }).then(() => {
      // A provider limit can park the message and return normally without dispatching it.
      if (!dispatched) reject(new Error('Delivery is unconfirmed. Harness may have held the message. Check the session before sending again.'));
    }, (error: unknown) => {
      if (!dispatched) {
        reject(error);
        return;
      }
      // The session shows the failure. Do not expose prompt text in logs or invite a duplicate send.
      logger.warn('Agent follow-up failed after provider dispatch', { instanceId });
    });
  });
}
