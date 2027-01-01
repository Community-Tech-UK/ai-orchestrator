/**
 * The parent-process side of `aio-mcp session set-provider` (`session-cli.ts`). It calls the same step as the
 * composer's provider picker (`requestModelChange`), so the picker's refusals, including a session working on a Linear
 * ticket (`linear-session-provider-guard.ts`), reach the command unchanged.
 *
 * A Plan Queue worker, checker or triage session is refused: the run chose its provider (a checker from a different
 * family than its worker, providers left out after a failed check), and an agent moving it would skip those choices.
 * A queue session working on a Linear ticket gets the picker's own refusal for that instead, from the same guard.
 *
 * `set-account` makes the account picker's request. Its caller either started the session or was pointed at it by a
 * person (`sessionsNamedByPerson`, the rule `read_session` uses). An account kept out of automatic work can only be
 * used for a session a person named.
 */
import { tmpdir } from 'node:os';
import { isInTemporaryFolder, isThrowawayChat } from '../../shared/utils/throwaway-chat';
import type { InstanceManager } from './instance-manager';
import { sendAgentFollowup } from './send-agent-followup';
import { sessionOwnerId } from './session-ownership';
import type { SessionCliOperations } from '../mcp/session-cli';
import type { Instance, OutputMessage } from '../../shared/types/instance.types';
import { isModelSwitchAllowedStatus } from '../../shared/types/instance-status-policy';
import {
  LEGACY_ACCOUNT_PROFILE_ID, isLogicalMiMoModel, isPooledProvider, pooledProviderLabel, type PooledProvider, type ProviderAccountProfile,
} from '../../shared/types/provider-account.types';
import { machineSessionReasonOf } from '../../shared/utils/machine-session';
import { getCompleteInstanceMessages } from '../history/complete-instance-messages';
import { errorDiagnostic } from '../logging/source-diagnostics';
import { avoidedFailure } from '../providers/account-pool/provider-account-route-failures';
import { getProviderAccountStore } from '../providers/account-pool/provider-account-store';
import { sessionsNamedByPerson } from '../session/session-transcript-reader';
import { assertSessionKeepsProvider } from './lifecycle/linear-session-provider-guard';
import { getLogger } from '../logging/logger';

const logger = getLogger('SessionCli');

export const SESSION_CLI_NOT_FOUND = (sessionId: string): string => `There is no session ${sessionId}.`;
export const SESSION_CLI_NOT_YOURS =
  'This session did not start that one. Ask the user to request the provider switch with the session ID in a message here.';
const NAMED_SWITCH_RULE = 'A typed ID only shows the user named this session. Switch only when the user asked for that switch, never for reading or diagnosis.';
export const SESSION_CLI_QUEUE_SESSION = 'That session belongs to a Plan Queue run, which chose its provider. '
  + 'Change the run\'s providers instead (plan_queue_control set-routing); its next session uses them.';

export const SESSION_CLI_ACCOUNT_NOT_YOURS = 'This session did not start that one, and the user has not named it here by its id, '
  + 'so it can\'t change its account. Ask the user to request the account switch with the session ID in a message here.';
export const SESSION_CLI_ACCOUNT_QUEUE_SESSION = 'That session belongs to a Plan Queue run, which chose its account. '
  + 'Change the run\'s accounts instead (plan_queue_control set-routing); its next session uses them.';
export const SESSION_CLI_NOT_POOLED = 'Account switching is available for Claude, Codex and MiMo sessions only.';

export const SESSION_CLI_LOCAL_MODEL = 'That session runs on a local model, so it uses no account. Choose a cloud model in its message box first.';
export const SESSION_CLI_CHANGE_WAITING =
  'That session is already moving to another account, another provider or a local model. Try again once that has finished.';
export const SESSION_CLI_ENDED = 'That session has ended, so its account can\'t be changed.';
export const SESSION_CLI_NO_ACCOUNT = 'That session has no account recorded, so it can\'t be confirmed which one it is on.';
export const SESSION_CLI_STARTING = 'That session is starting. Try again once it is ready.';

export type SessionCliInstances = Pick<InstanceManager,
  'getInstance' | 'getAllInstances' | 'requestModelChange' | 'requestYoloModeToggle' | 'sendInput' | 'terminateInstance'>;

function openedBy(caller: Instance, target: Instance) {
  if (target.parentId || target === caller || !target.agentOpenedBy || target.agentOpenedBy.ownerId !== sessionOwnerId(caller)) return undefined;
  return target.agentOpenedBy.kind;
}

function available(target: Instance) {
  return !['terminated', 'superseded', 'failed'].includes(target.status) && target.waitReason?.kind !== 'terminating';
}

/**
 * How long `set-account` waits for the move itself before answering that it is waiting. A free session restarts within
 * this, unless a loop is using it; it stays under the command's own 5-minute limit. A session that isn't free only
 * needs long enough for a refusal to come back.
 */
const FREE_SESSION_WAIT_MS = 240_000;
const WAITING_SESSION_WAIT_MS = 1_000;

export interface SessionCliAccountDeps {
  listAccounts(provider: PooledProvider): ProviderAccountProfile[];
  getMessages(instance: Instance): Promise<OutputMessage[]>;
}

const defaultAccountDeps: SessionCliAccountDeps = {
  listAccounts: (provider) => getProviderAccountStore().listProfiles(provider),
  getMessages: getCompleteInstanceMessages,
};

/** Why this session may not move to `account`. Checked first because the move itself doesn't refuse all of these. */
function accountRefusal(
  account: ProviderAccountProfile, target: Instance, provider: PooledProvider, namedByPerson: boolean,
): string | undefined {
  if (!account.enabled) return `The ${account.label} account is switched off. The user can switch it on in Settings → Accounts.`;
  if (account.automationPolicy === 'disabled') {
    return `The ${account.label} account's automatic use is set to Never. The user can change that in Settings → Accounts.`;
  }
  if (!namedByPerson && account.automationPolicy === 'manual-only') {
    return `The ${account.label} account is kept out of automatic work, so only a session the user named here by its id can move to it.`;
  }
  if (target.accountPreferences?.avoid.includes(account.id)) return avoidedFailure(provider, account.label, account.id).detail;
  if (target.allowedAccountProfileIds?.length && !target.allowedAccountProfileIds.includes(account.id)) {
    return `That session is limited to certain accounts, and ${account.label} is not one of them.`;
  }
  return undefined;
}

/** The session once `move` is done, undefined when it is still waiting after `ms`. A refusal inside that time is thrown. */
async function finishedWithin(move: Promise<Instance>, ms: number): Promise<Instance | undefined> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      move,
      new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), ms); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** The account called `wanted` (its name, or its id), if this move may use it. */
function chooseAccount(
  accounts: readonly ProviderAccountProfile[], label: string, wanted: string, refusalFor: (account: ProviderAccountProfile) => string | undefined,
): ProviderAccountProfile {
  const matches = accounts.filter((account) => account.id === wanted || account.label.toLowerCase() === wanted.toLowerCase());
  if (matches.length > 1) {
    throw new Error(`More than one ${label} account matches "${wanted}". Use its id: ${matches.map((account) => account.id).join(', ')}.`);
  }
  const account = matches[0];
  if (!account) {
    const usable = accounts.filter((candidate) => !refusalFor(candidate)).map((candidate) => candidate.label).join(', ');
    throw new Error(`There is no ${label} account called "${wanted}". Accounts that can be used: ${usable || 'none'}.`);
  }
  const refusal = refusalFor(account);
  if (refusal) throw new Error(refusal);
  return account;
}

export function createSessionCliOperations(
  instances: SessionCliInstances, accountDeps: SessionCliAccountDeps = defaultAccountDeps,
): Omit<SessionCliOperations, 'rehide'> {
  function lookup(id: string) {
    const instance = instances.getInstance(id);
    if (!instance) throw new Error(SESSION_CLI_NOT_FOUND(id));
    return instance;
  }

  function checkCurrent(caller: Instance, target: Instance) {
    if (lookup(caller.id) !== caller || lookup(target.id) !== target || !available(caller)) {
      throw new Error('A session changed during this request. Check the session IDs and try again.');
    }
  }

  function requireOpened(caller: Instance, target: Instance, projectOnly = false) {
    checkCurrent(caller, target);
    const kind = openedBy(caller, target);
    if (!kind || (projectOnly && kind !== 'project')) {
      throw new Error(projectOnly ? 'Use a session you opened with start_project_session. For trials use account_trial.'
        : 'You can change Auto-approve only for sessions you opened with start_project_session or account_trial.');
    }
    if (machineSessionReasonOf(target) === 'plan-queue') throw new Error(SESSION_CLI_QUEUE_SESSION);
    if (!available(target)) throw new Error('That session has ended. Start another session.');
  }

  async function switchAccess(caller: Instance, target: Instance, account: boolean) {
    const own = target.parentId === caller.id ? 'child' : openedBy(caller, target);
    // Manual-only accounts need the typed reference even for an owned session.
    const named = (account || !own) && sessionsNamedByPerson(await accountDeps.getMessages(caller), new Set([target.id])).has(target.id);
    if (!own && !named) throw new Error(account ? SESSION_CLI_ACCOUNT_NOT_YOURS : SESSION_CLI_NOT_YOURS);
    return { named, access: own ?? 'named', ...(named ? { rule: NAMED_SWITCH_RULE } : {}) };
  }

  return {
    async listOpened(callerId) {
      const caller = lookup(callerId);
      return instances.getAllInstances().flatMap(target => {
        const kind = openedBy(caller, target);
        return kind && available(target) ? [{
          sessionId: target.id, openedId: sessionOwnerId(target), kind, provider: target.provider,
          status: target.status, autoApprove: target.yoloMode,
        }] : [];
      });
    },
    async send(callerId, { sessionId, message }) {
      const caller = lookup(callerId);
      const target = lookup(sessionId);
      await sendAgentFollowup(instances, sessionId, message, () => requireOpened(caller, target, true));
      logger.info('Project session follow-up accepted', { sessionId, requestedBy: callerId });
      return { sessionId };
    },
    async closeCheck(callerId, { sessionId }) {
      const caller = lookup(callerId);
      const target = lookup(sessionId);
      requireOpened(caller, target, true);
      const messages = await accountDeps.getMessages(target);
      requireOpened(caller, target, true);
      if (!isThrowawayChat(target.metadata) || !isInTemporaryFolder(target.workingDirectory, tmpdir())
        || target.status !== 'idle' || target.desiredRuntime || target.childrenIds.length || target.retainedPrompts?.length
        || messages.some(m => m.type === 'user') || target.outputBuffer.some(m => m.type === 'user')) {
        throw new Error('Only an idle temporary project check without helper agents or user messages can be closed.');
      }
      await instances.terminateInstance(sessionId);
      logger.info('Temporary project check closed', { sessionId, requestedBy: callerId });
      return { sessionId };
    },
    async setAutoApprove(callerId, { sessionId, enabled }) {
      const caller = lookup(callerId);
      const target = lookup(sessionId);
      requireOpened(caller, target);
      if (enabled && (!caller.yoloMode || caller.desiredRuntime?.yoloMode === false)) {
        throw new Error('Your own session must have Auto-approve on before you can turn it on in another session.');
      }
      const effective = target.desiredRuntime?.yoloMode ?? target.yoloMode;
      const changed = effective === enabled ? target : await instances.requestYoloModeToggle(sessionId);
      logger.info('Session Auto-approve requested through aio-mcp', { sessionId, enabled, requestedBy: callerId });
      return { sessionId, enabled, waitsForTurn: changed.yoloMode !== enabled };
    },
    async setProvider(callerInstanceId, { sessionId, provider, model }) {
      const target = lookup(sessionId);
      const caller = lookup(callerInstanceId);
      const access = await switchAccess(caller, target, false);
      checkCurrent(caller, target);
      if (machineSessionReasonOf(target) === 'plan-queue') {
        if (provider !== target.provider) assertSessionKeepsProvider(target);
        throw new Error(SESSION_CLI_QUEUE_SESSION);
      }
      logger.info('Session provider change requested through aio-mcp', { sessionId, provider, model, requestedBy: callerInstanceId, ...access });
      const changed = await instances.requestModelChange(sessionId, { provider, ...(model ? { model } : {}) });
      return { sessionId, provider, waitsForTurn: changed.desiredRuntime !== undefined };
    },
    async setAccount(callerInstanceId, { sessionId, account: wanted }) {
      const target = lookup(sessionId);
      const caller = lookup(callerInstanceId);
      const access = await switchAccess(caller, target, true);
      checkCurrent(caller, target);
      if (machineSessionReasonOf(target) === 'plan-queue') throw new Error(SESSION_CLI_ACCOUNT_QUEUE_SESSION);
      if (target.status === 'failed' || target.status === 'terminated' || target.status === 'superseded') throw new Error(SESSION_CLI_ENDED);
      const { provider, desiredRuntime: waiting } = target;
      // An account move would take the conversation off the local model and send it to the provider.
      if (target.modelRuntimeTarget?.kind === 'local-model') throw new Error(SESSION_CLI_LOCAL_MODEL);
      // OpenCode has accounts only for its MiMo models, so the session must be on one now and stay on one.
      if (!isPooledProvider(provider)
        || (provider === 'opencode' && [target.currentModel, waiting?.model ?? target.currentModel].some((model) => !isLogicalMiMoModel(model)))) {
        throw new Error(SESSION_CLI_NOT_POOLED);
      }
      const accounts = accountDeps.listAccounts(provider);
      const label = pooledProviderLabel(provider);
      const account = chooseAccount(accounts, label, wanted, (candidate) => accountRefusal(candidate, target, provider, access.named));
      // While a session changes account, the account recorded on it can still be put back, so no answer would be sure.
      if (waiting && (waiting.provider !== provider || waiting.modelRuntimeTarget || waiting.accountProfileId)) throw new Error(SESSION_CLI_CHANGE_WAITING);
      if (target.status === 'initializing' || target.status === 'respawning') throw new Error(SESSION_CLI_STARTING);
      if (target.accountProfileId === account.id) return { sessionId, account: account.label, waits: false };
      // The move would be taken for one to the account it is already on, and do nothing.
      if (!target.accountProfileId && account.id === LEGACY_ACCOUNT_PROFILE_ID) {
        throw new Error(accounts.length === 1 ? `${account.label} is the only ${label} account, so there is nothing to change.` : SESSION_CLI_NO_ACCOUNT);
      }
      const waitMs = isModelSwitchAllowedStatus(target.status) ? FREE_SESSION_WAIT_MS : WAITING_SESSION_WAIT_MS;
      // A request replaces the one already waiting, so a waiting model or reasoning change goes along with it.
      const move = instances.requestModelChange(sessionId, {
        ...waiting,
        provider,
        accountProfileId: account.id,
        accountHandoffKind: 'explicit',
        accountHandoffConfirmed: true,
        accountHandoffReason: callerInstanceId === sessionId ? 'requested in this session' : 'moved by another session',
      });
      logger.info('Session account change requested through aio-mcp', { sessionId, provider, profileId: account.id, requestedBy: callerInstanceId, ...access });
      // The request answers only once the move has happened, so one waiting for a busy or sleeping session outlives this call.
      const moved = await finishedWithin(move, waitMs);
      if (!moved) {
        void move.catch((error: unknown) => { logger.warn('A waiting account change did not happen', { sessionId, ...errorDiagnostic(error) }); });
        return { sessionId, account: account.label, waits: true };
      }
      // A start can be sent on to another account than the one asked for (`accountMoveLogField`), so say where it landed.
      const landedOn = moved.accountProfileId ?? LEGACY_ACCOUNT_PROFILE_ID;
      if (landedOn !== account.id) {
        const landedLabel = accounts.find((candidate) => candidate.id === landedOn)?.label ?? landedOn;
        throw new Error(`Harness could not use ${account.label} for that session. It is on ${landedLabel}.`);
      }
      return { sessionId, account: account.label, waits: false };
    },
  };
}
