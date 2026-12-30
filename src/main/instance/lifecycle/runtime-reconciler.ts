/**
 * RuntimeReconciler — the single owner of instance runtime changes.
 *
 * Architectural direction (agreed 2026-07-16): the conversation is the durable
 * entity the orchestrator owns; a provider/model is a replaceable runtime
 * attachment. Provider-native sessions (resume cursors, JSONL threads) are a
 * cache, never the authority. Runtime changes flow diff → continuity plan →
 * execution under one mutex.
 *
 * Provider/model swap is the first client. The existing respawn paths
 * (toggleYoloMode, interrupt-respawn, unexpected-exit, history-restore
 * fallback) migrate here one-per-change — see
 * docs/superpowers/specs/2026-07-16-runtime-reconciler-migration_spec.md.
 *
 * `applyRuntimeChange` is the extracted body of the former
 * `InstanceLifecycleManager.changeModel` (incident-hardened: fresh-fallback
 * ordering, writeThroughIdentityLocked, waitForResumeHealth), extended with
 * cross-provider swap logic. Behavior for same-provider model changes is
 * unchanged — the pre-existing changeModel unit tests run against the shim.
 */

import { getLogger } from '../../logging/logger';
import { generateId } from '../../../shared/utils/id-generator';
import { normalizeOpenCodeAdditionalDirectories } from '../../../shared/utils/opencode-additional-directories';
import { getModelSwitchUnavailableReason } from '../../../shared/types/instance-status-policy';
import { getSessionMutex } from '../../session/session-mutex';
import { getSessionAdmissionService } from '../../session/session-admission-service';
import { describeReplayWindow } from '../../session/replay-continuity';
import {
  getSessionContinuityManager,
  getSessionContinuityManagerIfInitialized,
} from '../../session/session-continuity';
import { stoppedHelperNoticeText, stoppedHelperResumeNotices } from '../../session/stopped-helper-resume-notice';
import {
  getDefaultModelForCli,
  getProviderModelContextWindow,
  isModelTier,
  isDynamicProviderModelId,
  resolveModelForTier,
} from '../../../shared/types/provider.types';
import { getAgentRegistry } from '../../agents/agent-registry';
import {
  attachToolFilterMetadata,
  buildToolPermissionConfig,
} from './tool-permission-config';
import { getKnownModelsForCli } from './create-validation-helpers';
import { resolveRuntimeChangeModel } from './model-selection-degradation';
import { attachCopilotRoute } from './copilot-route-preflight';
import { resolveSwapContextUsage } from './context-usage-restore';
import { resolveExecutionLocation } from './execution-location-resolver';
import { buildLocalModelRuntimeSummary } from './instance-create-builder';
import {
  assertSwapTargetCliAvailable,
  mapReasoningEffortForProvider,
  resolveSwapModelWithSource,
  type SwapModelSource,
  type SwapTargetProvider,
} from './model-change-provider-swap';
import { computeRuntimeDiff, isPermissionOnlyChange, planContinuity, planRuntimeContinuity } from './runtime-reconciler-plan';
import { resolveReconcilerResumeHealth } from './runtime-reconciler-resume-health';
import { prepareRemoteModelChange } from './remote-runtime-model-change';
import { assertRuntimeChangeOwner, createOwnedRuntimeAdapter, evaluateOwnedResumeHealth, publishRuntimeChange } from './runtime-reconciler-ownership';
import { assertAdapterNotOnLoan, beginRuntimeChange, type RuntimeChangeClaim } from './adapter-loan-registry';
import { announceRuntimeChangeSet, runtimeChangeNoticesFor } from './runtime-change-notices';
import { canTryLiveSwitch, tryLiveClaudeSwitch } from './runtime-live-switch';
import type { UnifiedSpawnOptions } from '../../cli/adapters/adapter-factory';
import { stampRtkArm } from '../../cli/rtk/rtk-rollout';
import type { DesiredRuntime, Instance } from '../../../shared/types/instance.types';
import { isLogicalMiMoModel } from '../../../shared/types/provider-account.types';
import { initializeInstanceEvidenceOwnership } from '../../context-evidence/evidence-conversation-resolver';
import { assertSessionKeepsProvider, assertSessionMayAutoApprove } from './linear-session-provider-guard';
import { boundToAutomationAuthority } from './instance-spawn-policy';
import { getInstanceProviderLimitHandler } from '../instance-provider-limit-handler';
import { userTurnFollowsPark } from '../instance-provider-limit-runtime';
import { currentAccountProfileId } from '../../providers/account-pool/account-failover-coordinator';
import { ACCOUNT_HANDOFF_SAVE_WARNING, accountChangeNotice, accountMoveLogField, accountPreferencesAfterProviderSwap, applyAccountHandoff, isAccountOnlyChange, restoreAccount, snapshotAccount, tryAccountSwitchInPlace } from './runtime-reconciler-account-handoff';
import type {
  RecoveryRespawnHooks,
  RecoveryRespawnOutcome,
  RecoveryRespawnRequest,
  RuntimeReconcilerDeps,
} from './runtime-reconciler.types';

const logger = getLogger('RuntimeReconciler');

export { computeRuntimeDiff, planContinuity };

/** What a provider limit applies to; a model change stays on the same account. */
function limitedRuntimeOf(instance: Instance): string {
  return JSON.stringify([instance.provider, currentAccountProfileId(instance), instance.copilotAccountProfileId]);
}

export class RuntimeReconciler {
  constructor(private readonly deps: RuntimeReconcilerDeps) {}

  /**
   * Apply a desired runtime to an instance while preserving conversation
   * context: session mutex, status gate, adapter terminate, respawn per the
   * continuity plan, identity persistence, notices, and state broadcast.
   */
  async applyRuntimeChange(instanceId: string, desired: DesiredRuntime): Promise<Instance> {
    const instance = this.deps.getInstance(instanceId);
    if (!instance) {
      throw new Error(`Instance ${instanceId} not found`);
    }
    const limitedRuntime = limitedRuntimeOf(instance);
    await this.applyRuntimeChangeLocked(instanceId, instance, desired, limitedRuntime);
    // After the session lock is released: ending a park can send the held turn.
    if (limitedRuntimeOf(instance) !== limitedRuntime) {
      getInstanceProviderLimitHandler().endParkAfterRuntimeMove(instanceId);
    }
    return instance;
  }

  private async applyRuntimeChangeLocked(instanceId: string, instance: Instance, desired: DesiredRuntime, limitedRuntime: string): Promise<void> {
    const release = await getSessionMutex().acquire(instanceId, 'runtime-change');
    const assertCurrent = () => assertRuntimeChangeOwner(this.deps, instance);
    let runtimeChangeClaim: RuntimeChangeClaim | undefined;
    /** Set when the resume ladder fell back; delivered with the notices (LT-030). */
    let fallbackPreamble: string | undefined;
    try {
      assertCurrent();
      normalizeOpenCodeAdditionalDirectories(instance.additionalDirectories, desired.modelRuntimeTarget?.kind === 'local-model' ? 'local-model' : desired.provider);
      const unavailableReason = getModelSwitchUnavailableReason(instance.status);
      if (unavailableReason) {
        throw new Error(unavailableReason);
      }

      // LT-020 choke point for every change-driven respawn; LT-030 reciprocal
      // claim, held through the post-change messaging.
      assertAdapterNotOnLoan(instanceId, Boolean(this.deps.getAdapter(instanceId)));
      runtimeChangeClaim = beginRuntimeChange(instanceId);
      const oldModel = instance.currentModel || 'default';
      const oldCurrentModel = instance.currentModel;
      const oldProvider = instance.provider;
      const oldFastMode = instance.fastMode;
      const oldYoloMode = instance.yoloMode;
      const oldReasoningEffort = instance.reasoningEffort;
      const oldCopilotProfileId = instance.copilotAccountProfileId;
      const oldCopilotRoutingSource = instance.copilotRoutingSource;
      const oldCopilotRoutingRuleId = instance.copilotRoutingRuleId;
      const oldAccount = snapshotAccount(instance);
      const oldAccountPreferences = instance.accountPreferences;
      const oldContextEvidence = instance.contextEvidence;
      const localModelTarget = desired.modelRuntimeTarget?.kind === 'local-model'
        ? desired.modelRuntimeTarget
        : null;
      const diff = computeRuntimeDiff(instance, desired);
      // Linear run and phone-app member sessions keep their provider (see the guard); nothing has changed yet.
      if (diff.providerChanged) assertSessionKeepsProvider(instance);
      if (diff.yoloModeChanged && desired.yoloMode) assertSessionMayAutoApprove(instance);
      // An automation's saved limits refuse before a live switch or a stopped CLI; the build refused too late and left no CLI (3 December 2026).
      try {
        boundToAutomationAuthority(diff.providerChanged ? desired.provider : instance.provider, instance, { instanceId, launchMode: instance.launchMode,
          model: localModelTarget?.modelId ?? desired.model ?? instance.currentModel, modelRuntimeTarget: localModelTarget ?? undefined, yoloMode: desired.yoloMode ?? instance.yoloMode,
          reasoningEffort: desired.reasoningEffort === undefined ? instance.reasoningEffort : desired.reasoningEffort ?? undefined });
      } catch (error) { logger.warn('Runtime change refused by the automation limits', { instanceId, desired, error: String(error) }); throw error; }
      if (diff.accountProfileChanged && desired.provider === 'opencode'
        && !isLogicalMiMoModel(desired.model ?? instance.currentModel)) {
        throw new Error('MiMo account switches require a MiMo Token Plan model.');
      }
      // MiMo multi-account (plan 2026-10-10 phase 4, Decision 6): an
      // account-only change on a RUNNING OpenCode session switches the live
      // session between accounts in place — one shared session store, no
      // restart. Anything else falls through to the respawn handoff below.
      if (isAccountOnlyChange(diff) && await tryAccountSwitchInPlace({
        instance,
        desired,
        adapter: this.deps.getAdapter(instanceId),
        oldAccount,
        assertCurrent,
        emitSystemNotice: this.deps.emitSystemNotice.bind(this.deps),
        queueUpdate: this.deps.queueUpdate.bind(this.deps),
        emitRuntimeChanged: this.deps.emitRuntimeChanged.bind(this.deps),
      })) {
        assertCurrent();
        logger.info('Account switched in place on the live OpenCode session', {
          instanceId,
          accountProfileId: instance.accountProfileId,
        });
        return;
      }
      assertCurrent();
      if (canTryLiveSwitch({ diff, desired, instance, adapter: this.deps.getAdapter(instanceId) })
        && await tryLiveClaudeSwitch({
          diff, desired, instance, adapter: this.deps.getAdapter(instanceId),
          oldModel: oldCurrentModel, oldReasoningEffort,
          assertCurrent,
          emitSystemNotice: this.deps.emitSystemNotice.bind(this.deps),
          queueUpdate: this.deps.queueUpdate.bind(this.deps),
          emitRuntimeChanged: this.deps.emitRuntimeChanged.bind(this.deps),
        })) return;
      const isProviderSwap = diff.providerChanged;
      const targetProvider = desired.provider as SwapTargetProvider;
      const settingsAll = this.deps.getSettings();
      const nextYoloMode = desired.yoloMode === undefined ? instance.yoloMode : desired.yoloMode;
      // A change that touches ONLY the permission posture uses yolo's own
      // continuity rule (below) instead of planContinuity, which forces
      // replay for every Claude change to guarantee a *model* change actually
      // takes effect. That reasoning doesn't apply when the model isn't
      // changing — Claude native-resume is safe for a pure yolo toggle.
      const isYoloOnlyChange = isPermissionOnlyChange(diff);
      if (diff.yoloModeChanged && nextYoloMode) {
        logger.warn('YOLO mode enabled for instance', {
          instanceId: instance.id,
          parentId: instance.parentId,
          provider: instance.provider,
        });
      }

      let newModel = desired.model;
      // LT-016: a model from the *global* default was never chosen for this
      // provider, so its rejection must not be reported as a degraded selection.
      let swapModelSource: SwapModelSource | undefined;
      if (isProviderSwap) {
        await assertSwapTargetCliAvailable(instance, targetProvider, settingsAll.defaultCli);
        assertCurrent();
        const resolution = resolveSwapModelWithSource(targetProvider, desired.model, settingsAll);
        newModel = resolution.model;
        swapModelSource = resolution.source;
      } else if (newModel === undefined && !localModelTarget) {
        // Same-provider request without a model — nothing to change to.
        newModel = instance.currentModel;
      }
      let nextReasoningEffort =
        desired.reasoningEffort === undefined
          ? instance.reasoningEffort
          : desired.reasoningEffort ?? undefined;
      if (isProviderSwap) {
        nextReasoningEffort = mapReasoningEffortForProvider(targetProvider, nextReasoningEffort);
      }
      logger.info('Applying runtime change', {
        instanceId,
        oldModel,
        newModel,
        oldProvider,
        targetProvider: isProviderSwap ? targetProvider : undefined,
        oldReasoningEffort,
        nextReasoningEffort,
        adapterExists: !!this.deps.getAdapter(instanceId),
      });

      let nextExecutionLocation = instance.executionLocation;
      if (localModelTarget) {
        await this.deps.assertLocalModelRuntimeAvailable(localModelTarget);
        assertCurrent();
        nextExecutionLocation = resolveExecutionLocation({
          workingDirectory: instance.workingDirectory,
          modelRuntimeTarget: localModelTarget,
        });
      }

      // Check if there's a conversation to resume
      const hasConversation = instance.outputBuffer.some(
        (msg) => msg.type === 'user' || msg.type === 'assistant'
      );
      // The transcript can show a turn the provider never stored: a fresh
      // session whose first turn has not settled (e.g. held by a known usage
      // limit before it was sent). Resuming that id fails ("no rollout found").
      const providerHasConversation = hasConversation && instance.providerSessionPersisted !== false;

      // Terminate existing adapter
      const oldAdapter = this.deps.getAdapter(instanceId);
      const oldAdapterCapabilities = this.deps.getAdapterRuntimeCapabilities(oldAdapter);
      const remoteModelChange = prepareRemoteModelChange(this.deps, instance, oldAdapter, diff, !!localModelTarget);
      if (oldAdapter) {
        // LT-020: re-check with nothing awaiting between here and the
        // terminate — the entry check cannot cover the swap's CLI probe.
        assertAdapterNotOnLoan(instanceId, true);
        this.deps.deleteAdapter(instanceId);
        if (remoteModelChange) oldAdapter.removeAllListeners();
        else await oldAdapter.terminate(true);
        assertCurrent();
      }

      let validatedModel: string | undefined = localModelTarget?.modelId ?? newModel;
      // Admission and adapter construction can reject before spawn. Cover
      // every post-teardown mutation with the same rollback as spawn.
      try {
        // Update instance state
        this.deps.transitionState(instance, 'initializing');
        assertCurrent();
        instance.yoloMode = nextYoloMode;

        // Resolve agent and permissions
        const agent = await getAgentRegistry().resolveAgent(instance.workingDirectory, instance.agentId); assertCurrent(); // as creation: project-defined agents too
        const toolPermissions = buildToolPermissionConfig(
          instance.toolPermissionsOverride ?? agent.permissions,
          {
            allowedToolsPolicy: 'standard-unless-yolo',
            yoloMode: nextYoloMode,
          },
        );
        attachToolFilterMetadata(instance, toolPermissions.toolFilter);

        if (isProviderSwap) {
          // Must happen before resolveCliTypeForInstance — the CLI type (and
          // every spawn option keyed off it: MCP config, browser-gateway MCP,
          // permission hooks) derives from instance.provider.
          instance.provider = targetProvider;
          // Account IDs belong to one provider's pool. A fresh destination
          // must route anew, even when its pool contains the same profile ID.
          // Keep the invocation origin and allowed-account fence enforced.
          restoreAccount(instance, {
            accountProfileId: undefined,
            accountRoutingSource: undefined,
            accountSwitches: undefined,
          });
          // The never-use and use-last lists hold the old provider's account ids.
          // Read the rules now, not from the settings snapshot above: a rule saved during the swap must count.
          instance.accountPreferences = accountPreferencesAfterProviderSwap(instance, this.deps.getSettings().planQueueAccountRules, targetProvider);
          if (instance.fastMode && targetProvider !== 'claude' && targetProvider !== 'codex') {
            logger.info('Dropping fast mode — target provider has no equivalent', {
              instanceId,
              targetProvider,
            });
            instance.fastMode = false;
          }
          // The evidence mode is set per provider; keeping the old provider's
          // mode made a Codex-to-Claude session refuse every Harness tool (LT-728).
          await initializeInstanceEvidenceOwnership(instance, this.deps.getSettings());
          assertCurrent();
        }

        // Copilot account handoff. Terminating the old provider session and
        // creating a new one is the ONLY way to move a conversation between
        // GitHub accounts: a native resume would replay this conversation's
        // context through the new seat under the old session's identity.
        // Requires explicit confirmation because the context does cross.
        if (diff.copilotAccountChanged) {
          if (!desired.copilotAccountHandoffConfirmed) {
            throw new Error(
              'Switching this conversation to another GitHub Copilot account needs explicit confirmation: '
              + 'the existing provider session is ended and the conversation context is sent through the new account.',
            );
          }
          instance.copilotAccountProfileId = desired.copilotAccountProfileId;
          instance.copilotRoutingSource = 'explicit';
          instance.copilotRoutingRuleId = undefined;
        }

        // Claude/Codex account-pool handoff: failover/pre-emptive need no confirmation.
        const accountContinuation = diff.accountProfileChanged ? applyAccountHandoff(instance, desired) : undefined;
        const cliType = await this.deps.resolveCliTypeForInstance(instance);
        assertCurrent();
        const copilotAccountRoute = cliType === 'copilot'
          ? (await attachCopilotRoute(cliType, {
              instanceId, workingDirectory: instance.workingDirectory,
            }, instance.accountRouteOrigin ?? 'interactive', {
              persistedProfileId: instance.copilotAccountProfileId,
              executionNodeId: nextExecutionLocation.type === 'remote' ? nextExecutionLocation.nodeId : undefined,
              avoidProfileIds: instance.accountPreferences?.avoid,
            })).copilotAccountRoute
          : undefined;
        assertCurrent();
        const continuity = planRuntimeContinuity({
          diff,
          capabilities: oldAdapterCapabilities,
          hasConversation: providerHasConversation,
          cliType,
          isLocalModelTarget: !!localModelTarget,
          accountContinuation,
        });
        const shouldResume = continuity !== 'replay';
        let actuallyResumed = shouldResume;
        const shouldForkSession = continuity === 'native-resume-fork';

        // Validate model against provider before passing it
        if (!localModelTarget && newModel !== undefined && isModelTier(newModel)) {
          validatedModel = resolveModelForTier(newModel, cliType);
        }

        // A remote Copilot worker owns its model roster; local validation uses
        // the account already resolved for this exact replacement runtime.
        const modelToValidate = validatedModel;
        if (!localModelTarget && modelToValidate !== undefined
          && (cliType !== 'copilot' || nextExecutionLocation.type !== 'remote')) {
          // Keyed by the session's Copilot account: an account policy can deny an
          // individual model, so a denial under one seat must not decide what is
          // valid for the other.
          const knownModelIds = await getKnownModelsForCli(
            cliType,
            copilotAccountRoute?.profileId ?? instance.copilotAccountProfileId,
          );
          assertCurrent();
          const selection = resolveRuntimeChangeModel({
            provider: cliType,
            requestedModel: modelToValidate,
            knownModelIds,
            fallbackModel: getDefaultModelForCli(cliType),
            allowDynamicModel: isDynamicProviderModelId(cliType, modelToValidate),
            modelSource: swapModelSource,
          });
          if (selection.degradation) {
            logger.warn('Model not valid for target provider during runtime change, using the closest equivalent or the provider default', {
              model: selection.degradation.requestedModel,
              provider: cliType,
              validModelCount: knownModelIds.length,
              fallbackModel: selection.degradation.fallbackModel ?? 'provider-default',
              source: swapModelSource ?? 'requested',
              userVisible: selection.userVisible,
            });
            if (selection.userVisible) {
              this.deps.emitModelSelectionDegradation(instance, selection.degradation);
              assertCurrent();
            }
          }
          validatedModel = selection.model;
        }

        // The id the CLI must resume FROM. A fork mints its own target id, so the
        // pre-generated `newSessionId` below has never existed as a transcript —
        // passing it as the resume source makes the adapter skip `--resume`
        // entirely, the health probe find no proof, and this method tear down a
        // perfectly live session (LT-008). Mirrors interrupt-respawn-handler.
        const resumeSourceSessionId = instance.sessionId;
        const newSessionId = shouldResume && shouldForkSession
          ? generateId()
          : (shouldResume ? instance.sessionId : generateId());
        instance.sessionId = newSessionId;

        instance.currentModel = validatedModel;
        instance.reasoningEffort = nextReasoningEffort;
        instance.executionLocation = nextExecutionLocation;
        if (localModelTarget) {
          instance.modelRuntimeTarget = localModelTarget;
          instance.runtimeSummary = buildLocalModelRuntimeSummary(localModelTarget);
        } else {
          instance.modelRuntimeTarget = undefined;
          instance.runtimeSummary = undefined;
        }
        const contextTotal = getProviderModelContextWindow(cliType, validatedModel);
        // LT-018: see resolveSwapContextUsage.
        instance.contextUsage = resolveSwapContextUsage(
          instance.contextUsage,
          contextTotal,
          shouldResume,
        );

        const spawnConfigBuilder = this.deps.spawnConfigBuilder;
        const spawnOptions: UnifiedSpawnOptions = {
          instanceId: instance.id,
          ...(copilotAccountRoute ? { copilotAccountRoute } : {}),
          sessionId: shouldResume ? resumeSourceSessionId : newSessionId,
          workingDirectory: instance.workingDirectory,
          ...(await this.deps.swapSystemPrompt(instance, agent, cliType, shouldResume)),
          model: validatedModel,
          yoloMode: instance.yoloMode,
          launchMode: instance.launchMode,
          bare: instance.bareMode === true,
          reasoningEffort: nextReasoningEffort,
          fastMode: instance.fastMode,
          residentClaude: this.deps.residentClaudeForSpawn(instance),
          allowedTools: toolPermissions.allowedTools,
          disallowedTools: toolPermissions.disallowedToolsForSpawn,
          resume: shouldResume,
          forkSession: shouldForkSession,
          mcpConfig: spawnConfigBuilder.getMcpConfig(
            instance.executionLocation,
            instance.id,
            cliType,
            instance.workingDirectory,
          ),
          chromeDevtoolsMcp: spawnConfigBuilder.getChromeDevtoolsMcpOptions(instance.executionLocation, instance.id) ?? undefined,
          browserGatewayMcp: spawnConfigBuilder.getBrowserGatewayMcpOptions(
            instance.executionLocation,
            instance.id,
            cliType,
          ) ?? undefined,
          nodePlacement: instance.nodePlacement,
          permissionHookPath: spawnConfigBuilder.getPermissionHookPath(instance.yoloMode),
          rtk: stampRtkArm(instance, spawnConfigBuilder.getRtkSpawnConfig(instance.id), cliType, instance.executionLocation.type === 'local'),
          ...(localModelTarget ? { modelRuntimeTarget: localModelTarget } : {}),
        };

        let adapter = await createOwnedRuntimeAdapter(this.deps, instance, cliType, spawnOptions, instance.executionLocation);

        let pid: number;
        try {
          assertCurrent();
          pid = await (remoteModelChange ? remoteModelChange.spawn(adapter) : adapter.spawn());
          assertCurrent();
          instance.processId = pid;
          if (shouldResume && !(await resolveReconcilerResumeHealth(
            instanceId,
            () => evaluateOwnedResumeHealth(this.deps, instance),
          ))) {
            throw new Error('Native resume did not stabilize after model change');
          }
          assertCurrent();
          await this.deps.waitForInputReadinessBoundary(instanceId, adapter);
          assertCurrent();
        } catch (spawnError) {
          assertCurrent();
          // A worker refusal must not be converted into an unguarded fresh spawn.
          if (remoteModelChange && !remoteModelChange.canRetryAfterFailure()) throw spawnError;
          if (shouldResume) {
            actuallyResumed = false;
            logger.warn('Failed to spawn with resume, falling back to fresh session', { error: spawnError instanceof Error ? spawnError.message : String(spawnError), instanceId });
            // Strip listeners BEFORE terminating so the doomed resume adapter's
            // exit is not handled as a real instance exit. Without this the exit
            // handler drives the instance to `error` while this method is still
            // respawning it, and the follow-up sendInput then dies on
            // `Illegal transition: error → busy` (LT-008). applyRecoveryRespawn
            // has always done this; the runtime-change path never did.
            adapter.removeAllListeners();
            assertCurrent();
            await adapter.terminate(true);
            assertCurrent();

            const fallbackOptions = { ...spawnOptions, resume: false, forkSession: false, sessionId: generateId(), ...(await this.deps.swapSystemPrompt(instance, agent, cliType, false)),
              mcpConfig: spawnConfigBuilder.getMcpConfig(instance.executionLocation, instance.id, cliType, instance.workingDirectory),
              browserGatewayMcp: spawnConfigBuilder.getBrowserGatewayMcpOptions(instance.executionLocation, instance.id, cliType) ?? undefined,
            };
            instance.sessionId = fallbackOptions.sessionId;
            // LT-018: resume failed, identity is fresh — recompute occupancy.
            instance.contextUsage = resolveSwapContextUsage(instance.contextUsage, contextTotal, false);
            adapter = await createOwnedRuntimeAdapter(this.deps, instance, cliType, fallbackOptions, instance.executionLocation);
            assertCurrent();
            pid = await adapter.spawn();
            assertCurrent();
            try {
              await getSessionContinuityManager().writeThroughIdentityLocked(instanceId, { sessionId: fallbackOptions.sessionId, resumeCursor: null });
            } catch (err) {
              logger.warn('writeThroughIdentity failed after fresh fallback (runtime-change)', {
                instanceId,
                error: err instanceof Error ? err.message : String(err),
              });
            }
            assertCurrent();
            await this.deps.waitForInputReadinessBoundary(instanceId, adapter);
            assertCurrent();

            if (hasConversation) {
              this.deps.prepareStatusForAdapterInput(instance);
              assertCurrent();
              // LT-030: carried as the preamble so it ships in the SAME
              // delivery as the notices — a separate send starts a turn they hit.
              fallbackPreamble = await this.deps.buildFallbackHistory(instance, 'resume-failed-fallback');
              assertCurrent();
            }
          } else {
            throw spawnError;
          }
        }

        instance.processId = pid;
        if (diff.accountProfileChanged) instance.recoveryMethod = actuallyResumed ? 'native' : providerHasConversation ? 'replay' : 'fresh';
        this.deps.transitionState(instance, 'idle');
        assertCurrent();
        logger.info('Runtime change applied', {
          instanceId,
          pid,
          newModel: validatedModel || 'provider-default',
          provider: instance.provider, executionLocation: instance.executionLocation.type,
          reasoningEffort: nextReasoningEffort ?? 'provider-default',
          continuity: actuallyResumed ? continuity : 'replay', ...accountMoveLogField(instance, oldProvider, oldAccount.accountProfileId, { tried: shouldResume, held: actuallyResumed, adapter }),
        });

        if (isProviderSwap || diff.accountProfileChanged) {
          // Restore reads the tracked snapshot, not the live instance. Persist
          // account-only respawns too; only a provider swap invalidates the cursor.
          if (isProviderSwap) instance.providerSessionId = instance.sessionId;
          try {
            await getSessionContinuityManager().updateState(instanceId, {
              provider: instance.provider,
              accountProfileId: instance.accountProfileId,
              accountRoutingSource: instance.accountRoutingSource,
              accountSwitches: instance.accountSwitches,
              accountPreferences: instance.accountPreferences,
              ...(validatedModel !== undefined ? { modelId: validatedModel } : {}),
            });
            assertCurrent();
            await getSessionContinuityManager().writeThroughIdentityLocked(instanceId, {
              sessionId: instance.sessionId,
              ...(isProviderSwap ? { resumeCursor: null } : {}),
            });
          } catch (err) {
            logger.warn('writeThroughIdentity failed after provider or account swap', {
              instanceId,
              error: err instanceof Error ? err.message : String(err),
            });
            assertCurrent();
            if (diff.accountProfileChanged) this.deps.emitSystemNotice(instance, ACCOUNT_HANDOFF_SAVE_WARNING);
          }
          assertCurrent();
        }

        // LT-030: the preamble rides WITH the notices in one delivery.
        const why = isYoloOnlyChange ? 'yolo-toggle' : isProviderSwap ? 'provider-change' : 'model-change';
        const preamble = fallbackPreamble ?? (!shouldResume && hasConversation
          ? this.deps.buildReplayContinuityMessage(instance, why) : undefined);

        // Helpers that stopped with the old runtime get one carry-on notice in
        // the same delivery (usage-burn item 3.2). The take is one-shot, so no
        // later resume repeats it; the cause says what tore the runtime down.
        const stoppedHelpers = await getSessionContinuityManagerIfInitialized()?.takeStoppedHelpers(instanceId) ?? [];
        const stoppedHelperNotices = stoppedHelperResumeNotices(
          stoppedHelpers,
          diff.accountProfileChanged ? 'the account switch' : isProviderSwap ? 'the provider change' : 'the restart',
        );

        // LT-015/LT-020: control messages for the model, and the user must see
        // the runtime changed too. LT-030: notice delivery remains best-effort;
        // loss of runtime ownership still rejects the change.
        await announceRuntimeChangeSet({
          instance,
          adapter,
          assertCurrent,
          // An account-only handoff before the provider stored anything (and before
          // any reply) leaves the model nothing to reconcile; a notice turn would
          // only start a run on the notice alone. Stopped helpers still need their
          // carry-on notice, so their presence rules this delivery out.
          ...(isAccountOnlyChange(diff) && !providerHasConversation
            && stoppedHelpers.length === 0
            && !instance.outputBuffer.some((msg) => msg.type === 'assistant') ? { delivery: 'transcript-only' as const }
            : diff.accountProfileChanged && instance.provider === 'opencode' ? { delivery: 'next-prompt' as const }
            : limitedRuntimeOf(instance) !== limitedRuntime && userTurnFollowsPark(instanceId) ? { delivery: 'with-next-input' as const } : {}),
          emitSystemNotice: this.deps.emitSystemNotice.bind(this.deps),
          notices: [...runtimeChangeNoticesFor({
            isYoloOnlyChange,
            isProviderSwap,
            yoloModeChanged: diff.yoloModeChanged,
            nextYoloMode,
            oldProvider,
            newProvider: instance.provider,
            oldModel,
            newModel: validatedModel,
            oldReasoningEffort,
            newReasoningEffort: nextReasoningEffort,
            ...(!actuallyResumed && !isProviderSwap && instance.provider === 'claude'
              ? { replayWindow: describeReplayWindow(instance.outputBuffer) }
              : {}),
            ...(diff.copilotAccountChanged
              ? {
                  copilotAccountChange: {
                    oldProfileLabel: oldCopilotProfileId,
                    newProfileLabel: instance.copilotAccountProfileId,
                  },
                }
              : {}),
            ...(diff.accountProfileChanged ? { accountChange: accountChangeNotice(instance, desired, oldAccount.accountProfileId) } : {}),
          }), ...stoppedHelperNotices],
          divergence: isProviderSwap
            ? this.deps.describeLoopProviderDivergence?.(instanceId, instance.provider)
            : null,
          preamble,
          holdUntilAnswered: (text, attachments) => this.deps.holdContinuityUntilAnswered(instanceId, text, attachments),
        });
        assertCurrent();
      } catch (error) {
        assertCurrent();
        const retainedRemoteRuntime = remoteModelChange?.restoreIfUnacknowledged() ?? false;
        instance.yoloMode = oldYoloMode; // The screen never heard of it; a later restart must not reuse the failed setting.
        if (isProviderSwap) {
          // Leave the instance pointed at its previous provider so a manual
          // restart relaunches the CLI that was actually running. The resume
          // cursor is only cleared after a successful swap spawn, so the old
          // session remains resumable where the provider supports it.
          instance.provider = oldProvider;
          instance.fastMode = oldFastMode;
          instance.currentModel = oldCurrentModel;
          instance.reasoningEffort = oldReasoningEffort;
          instance.contextEvidence = oldContextEvidence;
        }
        if (isProviderSwap || diff.copilotAccountChanged) {
          // Same reasoning as the provider rollback above: a failed handoff
          // must leave the session pointed at the account it can actually
          // resume under, not the one it never reached.
          instance.copilotAccountProfileId = oldCopilotProfileId;
          instance.copilotRoutingSource = oldCopilotRoutingSource;
          instance.copilotRoutingRuleId = oldCopilotRoutingRuleId;
        }
        if (isProviderSwap || diff.accountProfileChanged) restoreAccount(instance, oldAccount);
        // Only a provider swap changes the lists. Rebuild the old provider's from the rules as they are now, so neither
        // rollback undoes a rule change made meanwhile.
        if (isProviderSwap) {
          instance.accountPreferences = accountPreferencesAfterProviderSwap(
            { accountPreferences: oldAccountPreferences }, this.deps.getSettings().planQueueAccountRules, oldProvider);
        }
        if (!retainedRemoteRuntime) this.deps.transitionState(instance, 'error');
        assertCurrent();
        logger.error('Failed to apply runtime change', error instanceof Error ? error : undefined, { instanceId, newModel, targetProvider });
        throw error;
      }

      publishRuntimeChange(this.deps, instance, { isYoloOnlyChange, model: validatedModel ?? newModel,
        nextReasoningEffort, yoloModeChanged: diff.yoloModeChanged, nextYoloMode });
    } finally {
      // LT-030: claim first, so a waiting loop wakes into a settled instance.
      runtimeChangeClaim?.release();
      release();
    }
  }

  /**
   * Spec item 2: the recovery-respawn spawn core (interrupt today; the
   * unexpected-exit and history-restore paths migrate onto this in items 3/4).
   *
   * Contract: the CALLER holds the per-instance session lock (acquired with
   * its recovery metadata before breaker/abort/plan work) — asserted here so
   * misuse fails loudly instead of racing. This preserves the "reconciler is
   * the single mutex-owning executor" intent without re-entering the
   * non-reentrant SessionMutex (see the self-deadlock incident).
   *
   * Owns, in incident-hardened order: adapter create/register → abort check →
   * spawn → resume-health wait → readiness wait; on resume failure:
   * listener-strip → terminate → fresh session identity
   * (blacklist/persisted flags) → re-create → abort check → spawn →
   * `writeThroughIdentityLocked` (fresh id, null cursor, BEFORE reporting
   * complete) → readiness wait → fallback-history delivery. Success-path
   * session flags and `recoveryMethod` are set here; all interrupt-phase and
   * renderer bookkeeping stays with the orchestrator.
   */
  async applyRecoveryRespawn(
    instanceId: string,
    request: RecoveryRespawnRequest,
    hooks: RecoveryRespawnHooks,
  ): Promise<RecoveryRespawnOutcome> {
    const instance = this.deps.getInstance(instanceId);
    if (!instance) {
      throw new Error(`Instance ${instanceId} not found`);
    }
    if (!getSessionMutex().getLockInfo(instanceId)) {
      throw new Error(
        'applyRecoveryRespawn requires the caller to hold the session lock (recovery-entry contract)',
      );
    }

    // Spawn can report ready before fresh-fallback history reconciles children.
    // Keep respawning child completions pending through that reconciliation.
    const releaseChildCompletions = getSessionAdmissionService()
      .holdRespawningChildCompletions(instanceId);
    try {
      return await this.runRecoveryRespawn(instanceId, instance, request, hooks);
    } finally {
      releaseChildCompletions();
    }
  }

  private async runRecoveryRespawn(
    instanceId: string,
    instance: Instance,
    request: RecoveryRespawnRequest,
    hooks: RecoveryRespawnHooks,
  ): Promise<RecoveryRespawnOutcome> {

    let adapter = await this.deps.createRuntimeAdapter(
      request.cliType,
      request.spawnOptions,
      instance.executionLocation,
    );
    this.deps.setupAdapterEvents(instanceId, adapter);
    this.deps.setAdapter(instanceId, adapter);

    if (hooks.shouldAbort()) {
      await hooks.onAborted(adapter, 'pre-spawn recovery respawn cancellation');
      return { status: 'aborted' };
    }

    let pid: number;
    let actuallyResumed = request.shouldResume;
    let recoveryInputSent = false;
    try {
      pid = await adapter.spawn();
      instance.processId = pid;
      if (request.shouldResume && !(await resolveReconcilerResumeHealth(
        instanceId,
        () => this.deps.evaluateResumeHealth(instanceId),
      ))) {
        throw new Error('Native resume did not stabilize during recovery respawn');
      }
      instance.providerSessionId = request.postSpawnProviderSessionId;
      await hooks.waitReady(adapter);
    } catch (spawnError) {
      if (hooks.shouldAbort()) {
        await hooks.onAborted(adapter, 'recovery respawn spawn cancelled');
        return { status: 'aborted' };
      }
      if (!request.shouldResume) {
        throw spawnError;
      }

      // Resume failed (e.g. corrupted session). Fall back to a fresh session
      // with replay continuity.
      logger.warn('Resume failed during recovery respawn, falling back to fresh session', {
        instanceId,
        error: spawnError instanceof Error ? spawnError.message : String(spawnError),
      });
      // Remove listeners BEFORE terminating so the exit handler does not treat
      // the doomed resume adapter's exit as a real instance exit.
      adapter.removeAllListeners();
      // eslint-disable-next-line @typescript-eslint/no-empty-function
      await adapter.terminate(true).catch(() => {});

      const fallbackSessionId = generateId();
      instance.sessionId = fallbackSessionId;
      // Fresh session — unblock future resume attempts against the new id,
      // and block a premature re-resume until its first turn settles.
      instance.sessionResumeBlacklisted = false;
      instance.providerSessionPersisted = false;
      const fallbackOptions: UnifiedSpawnOptions = {
        ...request.spawnOptions,
        resume: false,
        forkSession: false,
        sessionId: fallbackSessionId,
        mcpConfig: this.deps.spawnConfigBuilder.getMcpConfig(instance.executionLocation, instance.id, request.cliType, instance.workingDirectory),
        browserGatewayMcp: this.deps.spawnConfigBuilder.getBrowserGatewayMcpOptions(instance.executionLocation, instance.id, request.cliType) ?? undefined,
      };
      adapter = await this.deps.createRuntimeAdapter(
        request.cliType,
        fallbackOptions,
        instance.executionLocation,
      );
      this.deps.setupAdapterEvents(instanceId, adapter);
      this.deps.setAdapter(instanceId, adapter);

      if (hooks.shouldAbort()) {
        await hooks.onAborted(adapter, 'pre-spawn recovery fallback cancellation');
        return { status: 'aborted' };
      }

      pid = await adapter.spawn();
      actuallyResumed = false;
      instance.processId = pid;
      instance.providerSessionId = fallbackSessionId;
      // LT-018: fresh session after a dead resume — pre-crash occupancy is not
      // this runtime's. Sibling restart flows already reset the same way.
      const ctx = instance.contextUsage;
      instance.contextUsage = resolveSwapContextUsage(ctx, ctx.total, false);
      // C1/B4: Persist the fresh session ID before reporting respawn complete
      // so a crash cannot replay the old doomed session/cursor.
      try {
        await getSessionContinuityManagerIfInitialized()?.writeThroughIdentityLocked(instanceId, {
          sessionId: fallbackSessionId,
          resumeCursor: null,
        });
      } catch (err) {
        logger.warn('writeThroughIdentity failed after recovery fresh fallback', {
          instanceId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      await hooks.waitReady(adapter);

      if (request.hasConversation) {
        // Helpers that stopped with the crashed runtime get their carry-on
        // notice prepended to the fallback history — one delivery on the one
        // body the fresh session receives (usage-burn item 3.2).
        const stopped = await getSessionContinuityManagerIfInitialized()?.takeStoppedHelpers(instanceId) ?? [];
        const fallbackBody = await this.deps.buildFallbackHistory(instance, request.fallbackReason);
        recoveryInputSent = await hooks.deliverContinuity(
          adapter,
          stopped.length > 0 ? `${stoppedHelperNoticeText(stopped, 'the restart')}\n\n${fallbackBody}` : fallbackBody,
        );
      }
    }

    if (hooks.shouldAbort()) {
      await hooks.onAborted(adapter, 'post-spawn recovery respawn cancellation');
      return { status: 'aborted' };
    }

    instance.recoveryMethod = actuallyResumed
      ? 'native'
      : (request.hasConversation ? 'replay' : 'fresh');
    if (actuallyResumed) {
      // Clear any stale blacklist — resume just succeeded against this id —
      // and record that the provider session is demonstrably on disk.
      instance.sessionResumeBlacklisted = false;
      instance.providerSessionPersisted = true;
    }
    instance.processId = pid;

    if (!request.shouldResume && request.hasConversation) {
      // Same carry-on notice, prepended to the replay body (usage-burn item 3.2).
      const stopped = await getSessionContinuityManagerIfInitialized()?.takeStoppedHelpers(instanceId) ?? [];
      const replayBody = this.deps.buildReplayContinuityMessage(instance, request.replayReason);
      recoveryInputSent = await hooks.deliverContinuity(
        adapter,
        stopped.length > 0 ? `${stoppedHelperNoticeText(stopped, 'the restart')}\n\n${replayBody}` : replayBody,
      );
    } else if (actuallyResumed) {
      // Native resume kept the conversation; helpers that stopped with the old
      // runtime still need their one carry-on notice (usage-burn item 3.2).
      const stopped = await getSessionContinuityManagerIfInitialized()?.takeStoppedHelpers(instanceId) ?? [];
      if (stopped.length > 0) {
        recoveryInputSent = await hooks.deliverContinuity(
          adapter,
          stoppedHelperNoticeText(stopped, 'the restart'),
        );
      }
    }

    logger.info('Recovery respawn complete', { instanceId, pid, resumed: actuallyResumed });
    return {
      status: 'ok',
      pid,
      adapter,
      actuallyResumed,
      recoveryInputSent,
      sessionId: instance.sessionId,
    };
  }
}
