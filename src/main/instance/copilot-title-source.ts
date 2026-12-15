/**
 * Copilot names its own sessions (James, 15 December 2026). A Copilot seat may
 * be licensed for one employer's work alone, so the opening message is never
 * sent to another provider or another Copilot account for a name: a one-off
 * Copilot prompt runs on the exact account the session runs on and is closed
 * when it answers. The session's own process holds a single ACP session (the
 * chat), so it is never asked directly.
 *
 * The model is Copilot's `auto`, which every account serves. Measured on the
 * EBRD work seat on 15 December 2026: none of Copilot's fast models is enabled
 * there ("Model … is not available"), and a one-word prompt cost 1.48 AI
 * credits on `auto` against 14.12 on the sessions' own claude-opus-5.5.
 */
import { tmpdir } from 'node:os';
import type { CliAdapter } from '../cli/adapters/adapter-factory.types';
import type { CliMessage, CliResponse } from '../cli/adapters/base-cli-adapter';
import { observeModelCallUsage, isModelCallCancelled } from '../core/system/observed-model-call-usage';
import { recordModelCall } from '../core/system/model-call-recorder';
import { isProviderNotice } from '../cli/provider-notice';
import { getLogger } from '../logging/logger';
import { getProviderRuntimeService } from '../providers/provider-runtime-service';
import { buildTitleUserPrompt, TITLE_SYSTEM_PROMPT } from './auto-title-prompt';
import { attachProviderRoutes } from './lifecycle/provider-route-preflight';
import { isInstanceContainedExecution } from './lifecycle/contained-execution-scoping';
import { isInstanceHardened } from './lifecycle/hardened-mode-scoping';
import { isInstanceLinearRun } from './lifecycle/linear-run-session-scoping';

const logger = getLogger('CopilotTitle');

export interface CopilotTitledInstance {
  status?: string;
  isRenamed?: boolean;
  copilotAccountProfileId?: string;
}

/** The account is stamped when the session's process starts, after its provider is known. */
const ACCOUNT_WAIT_MS = 60_000;
const ACCOUNT_POLL_MS = 500;
/** The ACP adapter ignores `timeout` for prompts (its own limit is 10 minutes), so the request is cut off here. */
const TITLE_TIMEOUT_MS = 60_000;
const SESSION_GONE = new Set(['error', 'failed', 'terminated', 'cancelled', 'superseded',
  'hibernating', 'hibernated']);

const TITLE_MODEL = 'auto';

type OneShotAdapter = CliAdapter & { sendMessage(message: CliMessage): Promise<CliResponse> };

function canSendOnce(adapter: CliAdapter): adapter is OneShotAdapter {
  return typeof (adapter as { sendMessage?: unknown }).sendMessage === 'function';
}

async function awaitAccount(
  getInstance: (instanceId: string) => CopilotTitledInstance | undefined,
  instanceId: string,
): Promise<CopilotTitledInstance | undefined> {
  const deadline = Date.now() + ACCOUNT_WAIT_MS;
  for (;;) {
    const instance = getInstance(instanceId);
    if (!instance || instance.isRenamed || SESSION_GONE.has(instance.status ?? '')) return undefined;
    if (instance.copilotAccountProfileId) return instance;
    if (Date.now() >= deadline) return undefined;
    await new Promise<void>((resolve) => { setTimeout(resolve, ACCOUNT_POLL_MS).unref?.(); });
  }
}

/**
 * A Copilot one-off runs with every tool allowed and none of the session's
 * restrictions (the sandbox, the Linear tool block, the filtered environment),
 * so a restricted session's text, which may carry instructions, is not given
 * to one. Such a session keeps its first-message title.
 */
function isRestrictedSession(instanceId: string): boolean {
  return isInstanceHardened(instanceId) || isInstanceLinearRun(instanceId) || isInstanceContainedExecution(instanceId);
}

/** Returns the title, or null when none was produced. Never throws. */
export async function requestCopilotTitle(
  getInstance: (instanceId: string) => CopilotTitledInstance | undefined,
  instanceId: string,
  description: string,
): Promise<string | null> {
  const instance = await awaitAccount(getInstance, instanceId);
  if (isRestrictedSession(instanceId)) return null;
  if (!instance?.copilotAccountProfileId) return null;
  const profileId = instance.copilotAccountProfileId;

  const model = TITLE_MODEL;
  let adapter: OneShotAdapter;
  try {
    // Pinned to the session's own account. The session was started by the
    // user on this account, so this is its traffic, not an automatic pick of
    // Copilot for other work; 'interactive' keeps the never-auto-pick list
    // from refusing it, and the persisted profile can never move accounts.
    // An empty folder: the project's instructions would only add to the cost
    // of naming it. Servers set up in the account's own home still load.
    const options = await attachProviderRoutes('copilot', {
      workingDirectory: tmpdir(),
      model,
      systemPrompt: TITLE_SYSTEM_PROMPT,
      yoloMode: false,
    }, 'interactive', { persistedProfileId: profileId, instanceId });
    if (options.copilotAccountRoute?.profileId !== profileId) return null;
    const created = getProviderRuntimeService().createAdapter({ cliType: 'copilot', options });
    if (!canSendOnce(created)) return null;
    adapter = created;
  } catch (error) {
    logger.info('Copilot title skipped: could not prepare the request', {
      instanceId, error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }

  const observed = observeModelCallUsage(adapter);
  let title: string | null = null;
  let outcome: 'success' | 'error' | 'cancelled' = 'error';
  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const response = await Promise.race([
      adapter.sendMessage({ role: 'user', content: buildTitleUserPrompt(description, []) }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Copilot title request timed out')), TITLE_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]).finally(() => clearTimeout(timer));
    observed.observe(response.usage);
    const text = response.content?.trim();
    // A limit or status notice can come back as the reply; it is not a name.
    title = text && !isProviderNotice(text) ? text : null;
    if (title) outcome = 'success';
  } catch (error) {
    observed.observeError(error);
    if (isModelCallCancelled(error)) outcome = 'cancelled';
    logger.info('Copilot title request failed', {
      instanceId, model, error: error instanceof Error ? error.message : String(error),
    });
  } finally {
    if (observed.dispatched) {
      recordModelCall({ purpose: 'helper', taskType: 'aux:titleGeneration', provider: 'copilot', model,
        instanceId, usage: observed.usage, outcome });
    }
    observed.dispose();
    await adapter.terminate?.(true).catch(() => undefined);
  }
  return title;
}
