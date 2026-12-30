import * as fs from 'node:fs';
import * as path from 'node:path';
import { app } from 'electron';
import type { AccountTrialOperations, AccountTrialTranscriptPage } from '../../shared/types/account-trial.types';
import type { CodexTestProfileOperations } from '../../shared/types/codex-test-profile.types';
import type { OutputMessage } from '../../shared/types/instance.types';
import { getHistoryManager } from '../history/history-manager';
import { getCompleteInstanceMessages } from '../history/complete-instance-messages';
import type { InstanceManager } from '../instance/instance-manager';
import { createInstanceWithMessage } from '../ipc/handlers/instance-create-with-message';
import { getLogger } from '../logging/logger';
import { getPlanQueueCoordinator } from '../plan-queue/plan-queue-coordinator';
import { livetestScopeOf } from '../plan-queue/plan-queue-livetest-scope';
import { AccountTrialLeaseService } from '../providers/account-pool/account-trial-lease-service';
import { codexTestProfileHasSignIn, existingCodexTestProfileHome } from '../providers/account-pool/codex-test-profile-home';
import { CodexTestProfileService } from '../providers/account-pool/codex-test-profile-service';
import { getProviderAccountBindingService } from '../providers/account-pool/provider-account-binding-service';
import { accountProfilesInUse } from '../providers/account-pool/provider-account-list-rules';
import { getProviderAccountStore } from '../providers/account-pool/provider-account-store';
import { SESSION_READ_NOTICE } from '../session/session-transcript-reader';
import { projectSessionTranscript } from '../session/session-transcript-view';
import { registerCleanup } from '../util/cleanup-registry';

const logger = getLogger('AccountTrialWiring');
const SWEEP_INTERVAL_MS = 30_000;
const CODEX_TEST_PROFILE_SWEEP_INTERVAL_MS = 60_000;
const START_TIMEOUT_MS = 120_000;
const START_POLL_MS = 250;

/** A session in one of these has ended and takes no further input. */
const ENDED_STATUSES: ReadonlySet<string> = new Set(['error', 'failed', 'terminated']);

/**
 * A session in one of these is gone for good: it neither owns a lease or test profile nor uses an account. Edit-and-resend
 * keeps the replaced session's record, marked `superseded` with its CLI stopped, and it can only become `terminated`.
 */
const GONE_STATUSES: ReadonlySet<string> = new Set(['terminated', 'failed', 'superseded']);

function isOwnerLive(instanceManager: InstanceManager, instanceId: string): boolean {
  const status = instanceManager.getInstance(instanceId)?.status;
  return status !== undefined && !GONE_STATUSES.has(status);
}

/** A session in one of these has not started and will not. */
const START_FAILED_STATUSES: ReadonlySet<string> = new Set(['error', 'failed', 'terminated']);

/**
 * `createInstance` returns before the account route is checked and the CLI starts; a refused account (signed out,
 * identity mismatch, disabled) only shows up when that background start fails. Wait for the start, so the caller gets
 * the refusal as an error instead of a session id for a session that never ran, and stop what did not start.
 *
 * "Started" means the CLI is up and the account route was accepted: the status has left `initializing`. It is not
 * `readyPromise`, which for Codex and OpenCode also covers the first turn and so can stay pending for as long as the
 * task runs. A session that is merely busy is never stopped; only one still `initializing` at the limit is.
 */
async function confirmSessionStarted(
  instanceManager: InstanceManager,
  instanceId: string,
  limits: { timeoutMs: number; pollMs: number } = { timeoutMs: START_TIMEOUT_MS, pollMs: START_POLL_MS },
): Promise<void> {
  const ready = instanceManager.getInstance(instanceId)?.readyPromise;
  const failure = await new Promise<string | null>((resolve) => {
    const finish = (result: string | null): void => {
      clearInterval(poll);
      clearTimeout(timer);
      resolve(result);
    };
    const statusFailure = (): string | null => {
      const instance = instanceManager.getInstance(instanceId);
      if (!instance) return 'the session ended while starting';
      return START_FAILED_STATUSES.has(instance.status) ? 'the session failed while starting' : null;
    };
    const check = (): void => {
      const instance = instanceManager.getInstance(instanceId);
      // With a start still in flight its own rejection carries the reason, so leave a failed status to it.
      if (ready && instance && START_FAILED_STATUSES.has(instance.status)) return;
      const failed = statusFailure();
      if (failed !== null) finish(failed);
      else if (instance?.status !== 'initializing') finish(null);
    };
    const poll = setInterval(check, limits.pollMs);
    const timer = setTimeout(() => finish(`did not start within ${limits.timeoutMs / 1000} seconds`), limits.timeoutMs);
    ready?.then(() => finish(statusFailure()), (error: unknown) => finish(error instanceof Error ? error.message : String(error)));
    check();
  });
  if (failure !== null) {
    await instanceManager.terminateInstance(instanceId).catch((error: unknown) => {
      logger.warn('account_trial could not stop a session that failed to start', {
        instanceId, error: error instanceof Error ? error.message : String(error),
      });
    });
    throw new Error(`The session could not start on that account: ${failure}`);
  }
}

/** One page of a trial session: live, or from saved history once it has been stopped. */
async function readTrialSession(
  instanceManager: InstanceManager,
  instanceId: string,
  options: { view?: 'messages' | 'activity'; before?: number; limit?: number },
): Promise<AccountTrialTranscriptPage> {
  const live = instanceManager.getInstance(instanceId);
  let messages: OutputMessage[] | undefined;
  if (live) {
    messages = await getCompleteInstanceMessages(live);
  } else {
    const history = getHistoryManager();
    const entry = history.getEntries().find((candidate) => candidate.originalInstanceId === instanceId);
    messages = entry ? (await history.loadConversation(entry.id))?.messages : undefined;
  }
  if (!messages) throw new Error('That session has ended and its transcript was not saved.');
  const page = projectSessionTranscript(messages, options);
  return {
    status: live?.status ?? 'ended',
    tokens: live
      ? {
        totalTokensUsed: live.totalTokensUsed,
        ...(live.contextUsage.cumulativeTokens !== undefined ? { cumulativeTokens: live.contextUsage.cumulativeTokens } : {}),
        ...(live.contextUsage.inputTokens !== undefined ? { inputTokens: live.contextUsage.inputTokens } : {}),
        ...(live.contextUsage.outputTokens !== undefined ? { outputTokens: live.contextUsage.outputTokens } : {}),
      }
      : null,
    notice: SESSION_READ_NOTICE,
    totalItems: page.totalItems,
    items: page.items,
    olderCursor: page.olderCursor,
    truncated: page.truncated,
  };
}

/**
 * Starts the `account_trial` lease service against the real account store and instance manager.
 * Leases left by a previous run are ended first, so a crash cannot leave an account policy changed.
 */
export async function startAccountTrial(
  instanceManager: InstanceManager,
): Promise<AccountTrialOperations> {
  const service = new AccountTrialLeaseService({
    store: getProviderAccountStore(),
    filePath: path.join(app.getPath('userData'), 'account-trial-leases.json'),
    isInstanceLive: (instanceId) => isOwnerLive(instanceManager, instanceId),
    startSession: async ({ ownerInstanceId, provider, profileId, prompt, model, workingDirectory, name }) => {
      const directory = workingDirectory ?? instanceManager.getInstance(ownerInstanceId)?.workingDirectory;
      if (!directory) throw new Error('Pass workingDirectory: the calling session has no folder to default to.');
      const response = await createInstanceWithMessage(
        instanceManager,
        { message: prompt, provider, accountProfileId: profileId, ...(model ? { model } : {}), ...(name ? { displayName: name } : {}) },
        directory,
        undefined,
      );
      const instanceId = (response.data as { id?: unknown } | undefined)?.id;
      if (typeof instanceId !== 'string') throw new Error('The session was created but its id was not returned.');
      await confirmSessionStarted(instanceManager, instanceId);
      return { instanceId };
    },
    terminateSession: async (instanceId) => {
      if (instanceManager.getInstance(instanceId)) await instanceManager.terminateInstance(instanceId);
    },
    readSession: (instanceId, options) => readTrialSession(instanceManager, instanceId, options),
    sendMessage: async (instanceId, message) => {
      const status = instanceManager.getInstance(instanceId)?.status;
      if (status === undefined || ENDED_STATUSES.has(status)) {
        throw new Error('That session has stopped, so it cannot take a message.');
      }
      // The ordinary send path, with no queue of its own: a session that cannot take input mid-turn answers as it
      // does for any other main-process sender, and the caller sees that answer. `sendInput` only settles when the
      // provider's turn does, so "accepted" is the moment Harness hands the message to the provider
      // (`beforeProviderDispatch`); a refusal comes before that point and is passed on. A failure after it belongs to
      // the session and shows in its transcript, so it is logged instead of reported as a refusal.
      await new Promise<void>((resolve, reject) => {
        let dispatched = false;
        instanceManager.sendInput(instanceId, message, undefined, {
          beforeProviderDispatch: () => {
            dispatched = true;
            resolve();
          },
        }).then(resolve, (error: unknown) => {
          if (!dispatched) {
            reject(error);
            return;
          }
          logger.warn('account_trial message failed after it was handed to the provider', {
            instanceId,
            error: error instanceof Error ? error.message : String(error),
          });
        });
      });
    },
  });
  await service.recover();
  const sweep = setInterval(() => {
    void service.sweep().catch((error) => {
      logger.warn('account_trial sweep failed', { error: error instanceof Error ? error.message : String(error) });
    });
  }, SWEEP_INTERVAL_MS);
  sweep.unref();
  registerCleanup(async () => {
    clearInterval(sweep);
    await service.recover();
  });
  return service;
}

/**
 * Starts the `codex_test_profile` fixture service against the real account store and instance manager, or returns
 * null (and logs) when it cannot start, so the other orchestrator tools still come up. Fixtures that fell due while
 * the app was off are ended first; other fixtures stay until they expire.
 */
export async function startCodexTestProfile(instanceManager: InstanceManager): Promise<CodexTestProfileOperations | null> {
  try {
    const service = new CodexTestProfileService({
      store: getProviderAccountStore(),
      filePath: path.join(app.getPath('userData'), 'codex-test-profiles.json'),
      scopeOf: (instanceId) => livetestScopeOf({
        getInstance: (id) => instanceManager.getInstance(id),
        findRun: (runId) => {
          try {
            return getPlanQueueCoordinator().getRun(runId);
          } catch {
            // The queue is not running, or the run is gone: no live-test scope.
            return null;
          }
        },
        // Only asked once the run was found, so the queue is running.
        isRepairItem: (itemId) => getPlanQueueCoordinator().store.capabilities.forRepairItem(itemId) !== undefined,
      }, instanceId),
      isInstanceLive: (instanceId) => isOwnerLive(instanceManager, instanceId),
      // The same rule as an owner being gone, so a session that cannot take a fixture over cannot block its removal either.
      profilesInUse: () => accountProfilesInUse(
        instanceManager.getAllInstances().filter((instance) => !GONE_STATUSES.has(instance.status)),
        'codex',
      ),
      homeHasSignIn: (profileId) => codexTestProfileHasSignIn(profileId),
      removeHome: (profileId) => {
        const home = existingCodexTestProfileHome(profileId);
        if (home === null) return false;
        fs.rmSync(home, { recursive: true, force: true });
        return true;
      },
      invalidateBinding: (profileId) => getProviderAccountBindingService().invalidate('codex', profileId),
    });
    await service.sweep();
    const sweep = setInterval(() => {
      void service.sweep().catch((error) => {
        logger.warn('codex_test_profile sweep failed', { error: error instanceof Error ? error.message : String(error) });
      });
    }, CODEX_TEST_PROFILE_SWEEP_INTERVAL_MS);
    sweep.unref();
    registerCleanup(() => {
      clearInterval(sweep);
    });
    return service;
  } catch (error) {
    logger.error('codex_test_profile is unavailable', error instanceof Error ? error : new Error(String(error)));
    return null;
  }
}
