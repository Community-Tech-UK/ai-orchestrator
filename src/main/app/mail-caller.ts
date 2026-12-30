import type { MailCaller } from '../../shared/types/mail-watch.types';
import { getAutomationStore } from '../automations';
import type { InstanceManager } from '../instance/instance-manager';
import { createMailCallerResolver } from '../mail-watch/mail-watch-callers';

/** Who a session or job is to email watching. Refuses, with a reason, one that may not own a wait. */
export function mailCallerOf(instanceManager: Pick<InstanceManager, 'getInstance'>): (instanceId: string) => MailCaller {
  return createMailCallerResolver({
    getInstance: (id) => instanceManager.getInstance(id),
    run: (runId) => {
      const run = getAutomationStore().getRun(runId);
      return run && { jobId: run.automationId, running: run.status === 'running', instanceId: run.instanceId };
    },
  });
}
