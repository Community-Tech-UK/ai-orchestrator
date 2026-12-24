import { getWorkAdmission } from '../../work-admission/work-admission';
import type { FileAttachment, Instance, InstanceCreateConfig } from '../../../shared/types/instance.types';
import type { CliAdapter } from '../../cli/adapters/adapter-factory';
import { BaseCliAdapter } from '../../cli/adapters/base-cli-adapter';
import type { TurnStartedEvent } from '../../cli/adapters/base-cli-adapter.types';
import { RemoteCliAdapter } from '../../cli/adapters/remote-cli-adapter';
import { GlobalPauseService } from '../../global-pause/global-pause-service';
import { assertAutomaticStartupCurrent, markAutomaticStartupInputDispatched } from '../../work-admission/automatic-startup';
import { noteTurnStart } from '../turn-start-registry';
import { formatInternalInputForProvider } from '../internal-input-provenance';
import { getInstanceProviderLimitHandler } from '../instance-provider-limit-handler';
import { getProviderLimitLedgerPort } from '../../core/system/provider-limit-ledger';
import { currentAccountProfileId } from '../../providers/account-pool/account-failover-coordinator';
import { instanceProviderLimitScope } from '../instance-provider-limit-scope';

const initialPromptIntent = new WeakMap<Instance, boolean>();
type AgentOpening = NonNullable<InstanceCreateConfig['agentOpeningPrompt']>;
type Outcome = Parameters<AgentOpening['onDelivery']>[0];
const agentOpenings = new WeakMap<Instance, {
  pending?: Pick<AgentOpening, 'beforeDispatch' | 'onDelivery'>;
  outcome?: Outcome;
}>();

export function recordInitialPromptIntent(instance: Instance, config: InstanceCreateConfig): void {
  initialPromptIntent.set(instance, Boolean(config.agentOpeningPrompt || config.initialPrompt?.trim() || config.attachments?.length));
  if (config.agentOpeningPrompt) {
    const { beforeDispatch, onDelivery } = config.agentOpeningPrompt;
    agentOpenings.set(instance, { pending: { beforeDispatch, onDelivery } });
  }
}
export function hasConfiguredInitialPrompt(instance: Instance): boolean | undefined { return initialPromptIntent.get(instance); }

export function hasAgentOpening(instance: Instance): boolean { return agentOpenings.has(instance); }

/** Read the same account/model limit without parking: even a park with no prompt may schedule a continuation. */
function agentOpeningBlocked(instance: Instance): boolean {
  const limits = getInstanceProviderLimitHandler();
  if (limits.isParked(instance.id) || limits.accountMoveSettled(instance.id) || instance.provider === 'auto') return true;
  const scope = instanceProviderLimitScope(instance.provider, instance.currentModel, currentAccountProfileId(instance));
  return Boolean(getProviderLimitLedgerPort().getActive({
    provider: instance.provider, model: scope.model, accountProfileId: scope.accountProfileId, ...scope.ledgerOptions,
  }));
}

/** A native acknowledgement wins even when the turn itself later fails. Release the launch callbacks immediately. */
export function settleAgentOpening(instance: Instance, outcome: Outcome): Outcome | undefined {
  const opening = agentOpenings.get(instance);
  if (opening?.pending) {
    const { onDelivery } = opening.pending;
    delete opening.pending;
    opening.outcome = outcome;
    onDelivery(outcome);
  }
  return opening?.outcome;
}

class InitialPromptHeldError extends Error {}
export function isInitialPromptHeld(error: unknown): boolean { return error instanceof InitialPromptHeldError; }

/** A send can resolve on a pipe write or after an error event. Require a provider receipt. */
async function sendAgentOpening(instance: Instance, adapter: BaseCliAdapter, message: string, beforeDispatch: () => void) {
  const signal = instance.abortController?.signal;
  let resolve!: () => void;
  const receipt = new Promise<void>(done => { resolve = done; });
  const finish = (outcome: Outcome) => {
    settleAgentOpening(instance, outcome);
    resolve();
  };
  let sent = false;
  const accepted = () => { if (sent) finish('accepted'); };
  const uncertain = () => finish('uncertain');
  const started = (turn: TurnStartedEvent) => { if (turn.source === 'harness-send') accepted(); };
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await adapter.sendInput(message, undefined, { dispatch: {
      signal, inputAccepted: accepted,
      beforeProviderDispatch: () => {
        beforeDispatch();
        sent = true;
        if (adapter.getAdapterCapabilities().reportsTurnStarts) adapter.on('turn_started', started);
        else adapter.once('complete', accepted);
        adapter.once('exit', uncertain);
        adapter.once('error', uncertain);
        signal?.addEventListener('abort', uncertain, { once: true });
      },
    } });
    if (!sent) return finish('failed');
    // Keep the first turn exclusive until the receipt or the end of the normal turn binding window.
    timeout = setTimeout(uncertain, 120_000);
    await receipt;
  } finally {
    clearTimeout(timeout);
    adapter.off('turn_started', started);
    adapter.off('complete', accepted);
    adapter.off('exit', uncertain);
    adapter.off('error', uncertain);
    signal?.removeEventListener('abort', uncertain);
  }
}

/** A create-time first turn remains owned through the adapter's asynchronous preparation. */
export async function sendInitialPromptToAdapter(instance: Instance, adapter: CliAdapter, message: string, attachments?: FileAttachment[]): Promise<void> {
  const signal = instance.abortController?.signal;
  const opening = agentOpenings.get(instance);
  let dispatched = false;
  const beforeProviderDispatch = (): void => {
    getWorkAdmission().assertNotInMaintenance();
    signal?.throwIfAborted();
    assertAutomaticStartupCurrent();
    if (GlobalPauseService.peek()?.holdsAutomaticInput(instance.id)) throw new InitialPromptHeldError();
    opening?.pending?.beforeDispatch();
    markAutomaticStartupInputDispatched(instance.id);
    dispatched = true;
    noteTurnStart(instance.id, 'first-prompt');
  };
  try {
    if (opening) {
      // Only the launch request owns retries. Do not hand a copy to an account switch or a resumption queue.
      if (!opening.pending) return;
      if (!(adapter instanceof BaseCliAdapter) || agentOpeningBlocked(instance)) {
        settleAgentOpening(instance, 'failed');
        return;
      }
      message = formatInternalInputForProvider('project-session-agent', message);
      await sendAgentOpening(instance, adapter, message, beforeProviderDispatch);
      return;
    }
    if (adapter instanceof BaseCliAdapter || adapter instanceof RemoteCliAdapter) {
      await adapter.sendInput(message, attachments, { dispatch: { signal, beforeProviderDispatch } });
    } else {
      beforeProviderDispatch();
      await adapter.sendInput(message, attachments);
    }
  } catch (error) {
    if (opening) settleAgentOpening(instance, dispatched ? 'uncertain' : 'failed');
    throw error;
  }
}
