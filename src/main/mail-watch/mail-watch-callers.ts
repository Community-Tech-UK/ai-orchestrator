import type { Instance } from '../../shared/types/instance.types';
import type { MailCaller } from '../../shared/types/mail-watch.types';
import { isLinearRunSession } from '../../shared/utils/linear-run-session';
import { memberProfileIdOf } from '../../shared/utils/mobile-profile-stamp';
import { isInstanceLinearRun } from '../instance/lifecycle/linear-run-session-scoping';
import { approvedToolsOf } from '../mcp/livetest-child-tool-approval';
import { isActiveLoopChat } from '../observation/active-loop-chat';
import { isUnattendedSession } from '../observation/unattended-session';
import { getPlanQueueCoordinator } from '../plan-queue/plan-queue-coordinator';
import { MailRefusal } from './mail-refusal';

export interface MailCallerDeps {
  getInstance(instanceId: string): Instance | undefined;
  /** The job and state of a run, from Automations' own record. */
  run(runId: string): { jobId: string; running: boolean; instanceId: string | null } | null;
}

const REFUSED = 'Only an ordinary chat on this computer, or a scheduled job\'s own session, can use email waits.';

/**
 * Turns an authenticated session into the owner its waits and matches belong to. The session never says who it is.
 * A wait outlives its turn, so anything restricted, nested or run by Harness itself is refused.
 */
export function createMailCallerResolver({ getInstance, run }: MailCallerDeps): (instanceId: string) => MailCaller {
  return (instanceId) => {
    const caller = getInstance(instanceId);
    if (!caller || caller.executionLocation.type !== 'local' || caller.parentId || caller.depth !== 0
      || memberProfileIdOf(caller.metadata) || isLinearRunSession(caller.metadata) || isInstanceLinearRun(instanceId)) throw new MailRefusal(REFUSED);

    const runId = caller.metadata?.['automationRunId'];
    if (typeof runId === 'string') {
      const owned = run(runId);
      if (!owned?.running || (owned.instanceId !== null && owned.instanceId !== instanceId)) throw new MailRefusal('This scheduled run has already ended, so its emails belong to the next one.');
      return { kind: 'job', ownerKey: owned.jobId, instanceId, runId };
    }

    if (!caller.historyThreadId || caller.toolPermissionsOverride || caller.automationAuthority || caller.hardened || caller.containedExecution
      || caller.metadata?.['sideChatId'] || approvedToolsOf(caller.metadata).length || getPlanQueueCoordinator().isQueueInstance(instanceId)
      || isUnattendedSession(instanceId, caller.metadata ?? {}, { getInstance, isMachineSession: isActiveLoopChat })) throw new MailRefusal(REFUSED);
    return { kind: 'session', ownerKey: caller.historyThreadId, instanceId };
  };
}
