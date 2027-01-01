import { createHash, randomUUID } from 'node:crypto';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, parse, sep } from 'node:path';
import type { Instance, InstanceCreateConfig } from '../../shared/types/instance.types';
import { isAutomationAttentionStatus } from '../../shared/types/instance-status-policy';
import { machineSessionReasonOf } from '../../shared/utils/machine-session';
import { isLinearRunSession } from '../../shared/utils/linear-run-session';
import { memberProfileIdOf } from '../../shared/utils/mobile-profile-stamp';
import { isInTemporaryFolder } from '../../shared/utils/throwaway-chat';
import { getSettingsManager } from '../core/config/settings-manager';
import { resolveSpendPurpose } from '../core/system/spend-purpose';
import { getCompleteInstanceMessages } from '../history/complete-instance-messages';
import { describePersonTurnRefusal, getInputTurnRegistry } from '../instance/input-turn-registry';
import type { InstanceManager } from '../instance/instance-manager';
import { isInstanceLinearRun } from '../instance/lifecycle/linear-run-session-scoping';
import { sessionOwnerId } from '../instance/session-ownership';
import { getLogger } from '../logging/logger';
import { approvedToolsOf } from '../mcp/livetest-child-tool-approval';
import type { StartProjectSession } from '../mcp/orchestrator-project-session-tool';
import { isActiveLoopChat } from '../observation/active-loop-chat';
import { isUnattendedSession } from '../observation/unattended-session';
import { getPauseCoordinator } from '../pause/pause-coordinator';
import { getPlanQueueCoordinator } from '../plan-queue/plan-queue-coordinator';
import { validatePath } from '../security/path-validator';
import { getPermissionManager } from '../security/permission-manager';
import { getSessionContinuityManagerIfInitialized } from '../session/session-continuity';
import { ToolListFilter } from '../tools/tool-list-filter';
import { getWorkAdmission } from '../work-admission/work-admission';

type Manager = Pick<InstanceManager, 'createInstance' | 'terminateInstance' | 'getInstance' | 'getInstanceCount'>;
type Request = Parameters<StartProjectSession>[1];
type Delivery = Parameters<NonNullable<InstanceCreateConfig['agentOpeningPrompt']>['onDelivery']>[0];
interface Result {
  status: 'pending' | 'failed' | 'started';
  instanceId: string | null;
  workingDirectory: string;
  title: string;
  navigation?: string;
  message?: string;
}

const logger = getLogger('ProjectSession');
const TOOL = 'start_project_session';

function authorisedCaller(manager: Pick<Manager, 'getInstance'>, id: string) {
  const caller = manager.getInstance(id);
  const filter = caller?.metadata?.['toolFilter'];
  if (!caller || caller.executionLocation.type !== 'local' || caller.parentId || caller.depth !== 0
    || caller.agentMode !== 'build' || caller.agentId !== 'build' || caller.planMode?.enabled
    || caller.toolPermissionsOverride || caller.automationAuthority || caller.allowedAccountProfileIds
    || caller.hardened || caller.containedExecution || caller.browserToolsMode === 'off' || caller.computerUseMode
    || memberProfileIdOf(caller.metadata) || isLinearRunSession(caller.metadata) || isInstanceLinearRun(id)
    || approvedToolsOf(caller.metadata).length || getPlanQueueCoordinator().isQueueInstance(id)
    || resolveSpendPurpose(caller).purpose !== 'chat' || caller.metadata?.['sideChatId']
    || isUnattendedSession(id, caller.metadata ?? {}, { getInstance: key => manager.getInstance(key), isMachineSession: isActiveLoopChat })
    || (filter instanceof ToolListFilter && [TOOL, 'Task'].some(tool => filter.isBlanketDenied(tool) || filter.isRuntimeDenied(tool)))
    || getPermissionManager().getSessionDenyRules(id).length) {
    throw new Error('Only an unrestricted local Build session can manage another project session.');
  }
  const turn = getInputTurnRegistry().checkPersonTurn(id);
  if (!turn.ok) throw new Error(describePersonTurnRefusal(turn.reason, 'James can open the project himself.'));
  return { caller, messageId: turn.messageId };
}

/** Restore only the mark start_project_session puts on its own temporary checks. */
export async function rehideProjectSession(
  manager: Pick<InstanceManager, 'getInstance' | 'queueInstanceUpdate'>, callerId: string, sessionId: string,
) {
  const { caller, messageId } = authorisedCaller(manager, callerId);
  const target = manager.getInstance(sessionId);
  const eligible = (session: Instance) => session !== caller && session.agentOpenedBy?.kind !== 'trial' && session.executionLocation.type === 'local'
    && !machineSessionReasonOf(session) && !memberProfileIdOf(session.metadata) && !isLinearRunSession(session.metadata)
    && !session.metadata?.['automationRevealed'] && !session.metadata?.['sideChatId']
    && !isAutomationAttentionStatus(session.status) && session.waitReason?.kind !== 'terminating'
    && isInTemporaryFolder(session.workingDirectory, tmpdir());
  if (!target || !eligible(target)) throw new Error('Only a temporary agent check that needs no attention can be hidden.');

  // Earlier messages may have left the live buffer. Never infer origin from the title or folder alone.
  const messages = await getCompleteInstanceMessages(target);
  const current = authorisedCaller(manager, callerId);
  if (current.caller !== caller || current.messageId !== messageId || manager.getInstance(sessionId) !== target || !eligible(target)) {
    throw new Error('The session changed during the check. Its visibility has not been changed.');
  }
  if (!messages.some(m => m.type === 'system' && m.metadata?.internalInput?.source === 'project-session-agent')
    || messages.some(m => m.type === 'user') || target.outputBuffer.some(m => m.type === 'user') || target.retainedPrompts?.length) {
    throw new Error('Only a check started by an agent that you have not taken over can be hidden.');
  }
  const continuity = getSessionContinuityManagerIfInitialized();
  const state = continuity?.getSessionState(sessionId);
  if (!continuity || !state || (state.automation && (!('throwaway' in state.automation) || state.automation.revealed))) {
    throw new Error('Harness could not confirm that this check can be hidden in the saved conversation.');
  }
  const changed = target.metadata?.['automationHidden'] !== true;
  if (changed) {
    target.metadata = { ...target.metadata, automationHidden: true };
    manager.queueInstanceUpdate(sessionId, {});
  }
  await continuity.updateState(sessionId, { automation: { throwaway: true } });
  return { sessionId, changed };
}

function projectFolder(path: string) {
  const error = new Error('Choose an existing, accessible project folder allowed by Harness. Use its full local path.');
  if (!isAbsolute(path) || path.split(sep).includes('..') || path.includes('\0')) throw error;
  const checked = validatePath(path);
  if (!checked.valid) throw error;
  try {
    const resolved = realpathSync.native(path);
    if (resolved !== checked.resolved || resolved === parse(resolved).root) throw error;
    const stat = statSync(resolved);
    if (!stat.isDirectory()) throw error;
    accessSync(resolved, constants.R_OK | constants.X_OK);
    return { resolved, dev: stat.dev, ino: stat.ino };
  } catch {
    throw error;
  }
}

function checkAccess(caller: Instance, folder: string): void {
  const permissions = getPermissionManager();
  // A person turn and the path sandbox are the normal MCP authority. An explicit
  // restriction must not be lost by opening a separate root with fresh permissions.
  for (const [scope, resource] of [['tool_use', TOOL], ['directory_read', folder], ['subprocess_spawn', folder]] as const) {
    const decision = permissions.checkPermission({
      id: randomUUID(), instanceId: caller.id, scope, resource, timestamp: Date.now(),
      context: { agentId: caller.agentId, workingDirectory: caller.workingDirectory, toolName: TOOL, depth: 0, yoloMode: false },
    });
    if (decision.action === 'deny' || (decision.action === 'ask' && decision.matchedRule)) {
      throw new Error('This session does not have permission to start a session in that folder.');
    }
  }
}

function checkPause(): void {
  if (getPauseCoordinator().isPaused()) throw new Error('Harness is paused. Resume before starting a session.');
  const admission = getWorkAdmission().check('timed-wakeup');
  if (!admission.allowed) throw new Error(admission.detail);
}

interface Attempt {
  fingerprint: string;
  completion: Promise<Result>;
  pending: Result;
  retryable: boolean;
  retainedId?: string;
}

/** Bound the tool call, never the lifetime of the underlying send. */
async function readAttempt(attempt: Attempt): Promise<Result> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([attempt.completion, new Promise<Result>(resolve => {
      timer = setTimeout(() => resolve(attempt.pending), 8_000);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

/** Keep replies for the lifetime of the requesting runtime, even after the new session closes.
 * A lost tool connection or a slow acknowledgement must never become a second send. */
export function createProjectSessionStarter(manager: Manager) {
  const requests = new WeakMap<Instance, Map<string, Attempt>>();
  let creating = 0;

  return async (id: string, input: Request): Promise<Result> => {
    const { caller } = authorisedCaller(manager, id);
    const { title, prompt, requestId, workingDirectory, provider, model } = input;
    if (!prompt.trim()) throw new Error('The opening prompt is blank.');
    const byId = requests.get(caller) ?? new Map<string, Attempt>();
    const fingerprint = createHash('sha256').update(JSON.stringify([workingDirectory, title, prompt, provider, model])).digest('hex');
    const previous = byId.get(requestId);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new Error('This request ID already belongs to different inputs.');
      if (!previous.retryable || (previous.retainedId && manager.getInstance(previous.retainedId))) {
        return readAttempt(previous);
      }
    }

    checkPause();
    const folder = projectFolder(workingDirectory);
    checkAccess(caller, folder.resolved);
    const limit = getSettingsManager().get('maxTotalInstances');
    if (limit > 0 && manager.getInstanceCount() + creating >= limit) {
      throw new Error('Harness has reached its session limit. Close a session before starting another.');
    }

    // Reserve the slot before createInstance's first await. After it returns the
    // real session is in the manager's count, including while the provider starts.
    creating++;
    const base = { title, workingDirectory: folder.resolved };
    const launch = async (): Promise<Result> => {
      let dispatched = false;
      let notify!: (delivery: Delivery) => void;
      const acknowledgement = new Promise<Delivery>(resolve => { notify = resolve; });
      let instance: Instance;
      try {
        instance = await manager.createInstance({
          workingDirectory: folder.resolved, displayName: title, isRenamed: true, yoloMode: false,
          agentOpenedBy: { kind: 'project', ownerId: sessionOwnerId(caller) },
          ...(provider ? { provider } : {}),
          ...(model ? { modelOverride: model } : {}),
          ...(isInTemporaryFolder(folder.resolved, tmpdir()) ? { metadata: { automationHidden: true } } : {}),
          agentOpeningPrompt: {
            text: prompt,
            beforeDispatch: () => {
              checkPause();
              const current = projectFolder(workingDirectory);
              if (current.resolved !== folder.resolved || current.dev !== folder.dev || current.ino !== folder.ino) {
                throw new Error('The project folder changed while the session was starting.');
              }
              dispatched = true;
            },
            onDelivery: notify,
          },
        });
      } catch {
        return { ...base, instanceId: null, status: dispatched ? 'pending' : 'failed',
          message: dispatched ? 'Delivery is uncertain. Do not resend.' : 'Harness could not create the session.' };
      } finally {
        creating--;
      }

      logger.info('Project session opened', { sessionId: instance.id, requestedBy: id, provider, model });
      const reference = { ...base, instanceId: instance.id };
      const navigation = 'Use Find session and select the matching title and folder.';
      attempt.pending = { ...reference, navigation, status: 'pending' };
      // Some adapters acknowledge before readyPromise settles. Others can fail
      // during setup without ever reaching the provider.
      const ended = () => notify(dispatched ? 'uncertain' : 'failed');
      void Promise.resolve(instance.readyPromise).then(ended, ended);
      const outcome = await acknowledgement;
      if (outcome === 'accepted') return { ...reference, navigation, status: 'started' };
      if (outcome === 'uncertain') return { ...reference, navigation, status: 'pending', message: 'Delivery is uncertain. Do not resend.' };
      await instance.readyPromise?.catch(() => undefined);
      // A failed spawn leaves a published card behind. Remove only our unused
      // card. A person who took over the session owns it from then on.
      if (!instance.outputBuffer?.some(message => message.type === 'user' || message.type === 'assistant')) {
        try {
          await manager.terminateInstance(instance.id, false);
        } catch {
          attempt.retainedId = instance.id;
          return { ...reference, navigation, status: 'failed',
            message: 'Harness could not close the failed session. Close it before retrying with the same request ID.' };
        }
      }
      return { ...reference, status: 'failed', message: 'The opening prompt did not start. Retry with the same request ID.' };
    };

    const attempt: Attempt = {
      fingerprint, retryable: false,
      pending: { ...base, status: 'pending', instanceId: null },
      completion: launch().then(result => {
        attempt.retryable = result.status === 'failed';
        return result;
      }),
    };
    byId.set(requestId, attempt);
    requests.set(caller, byId);
    return readAttempt(attempt);
  };
}
