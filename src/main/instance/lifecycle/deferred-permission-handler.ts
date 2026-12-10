/**
 * DeferredPermissionHandler — Resumes a CLI session after deferred tool-use approval/denial.
 *
 * Extracted from instance-lifecycle.ts to isolate the deferred-permission
 * resume flow (mutex acquire → build the new adapter → write decision →
 * stop the held CLI → respawn with --resume → health check).
 *
 * Not a singleton — accepts dependencies via constructor injection.
 */

import type { Instance, InstanceStatus, ContextUsage } from '../../../shared/types/instance.types';
import type { CliAdapter } from '../../cli/adapters/adapter-factory';
import type { UnifiedSpawnOptions } from '../../cli/adapters/adapter-factory';
import { ClaudeCliAdapter } from '../../cli/adapters/claude-cli-adapter';
import type { ExecutionLocation } from '../../../shared/types/worker-node.types';
import type { BrowserGatewayMcpConfigOptions } from '../../browser-gateway/browser-mcp-config';
import type { ChromeDevtoolsMcpConfigOptions } from '../../browser-gateway/chrome-devtools-mcp-config';
import { getLogger } from '../../logging/logger';
import { planSessionRecovery, computeResumeConfigFingerprint } from './session-recovery';
import { getSessionContinuityManagerIfInitialized } from '../../session/session-continuity';
import { applyProviderSessionDurability } from './provider-session-durability';
import { livePermissionsOf, type ResumeDeferredOptions } from './deferred-permission-options';
import { residentClaudeForSpawn } from './interrupt-utils';
import { harnessRefusal } from '../../cli/adapters/claude-permission-response';
import { clearDeferredPermissionResume, markDeferredPermissionResume } from './deferred-permission-resume-registry';
import type { ResumeHealthVerdict } from './runtime-readiness';

const logger = getLogger('DeferredPermissionHandler');

/**
 * Statuses that mean an interrupt/cancel has already moved the instance off
 * `waiting_for_permission` while we were waiting for the session mutex
 * (LT-137 interrupt-in-flight race). `InterruptRespawnHandler.interrupt()`
 * mutates instance.status synchronously and does NOT take the session mutex,
 * so it can run to completion during the `await acquireSessionMutex(...)`
 * below. The state machine allows `interrupting`/`cancelling`/`cancelled`/
 * `interrupt-escalating` -> `respawning` (needed for their own recovery
 * flows), so proceeding here would not throw — it would silently race the
 * in-flight interrupt with a second respawn of the same instance.
 */
const INTERRUPT_IN_FLIGHT_STATUSES = new Set<InstanceStatus>([
  'interrupting',
  'cancelling',
  'cancelled',
  'interrupt-escalating',
  'terminated',
  'failed',
]);

/**
 * Claude CLI 2.1.339 in resident (stream-json) mode replays the approved call only
 * after it reads its first stdin line, and says nothing until then (measured on the
 * test Mac, 9 December 2026: no output for 3 minutes, then the call ran within 60 ms of
 * the first line). This adapter-level line, not shown in the transcript, starts the
 * replay; a CLI that already replayed at start just answers it with a short extra turn.
 */
const RESUME_NUDGE = 'Your pending tool call has been answered. Carry on from where you left off.';

/** Narrow interface for the subset of lifecycle/deps operations this handler needs. */
export interface DeferredPermissionDeps {
  getInstance: (id: string) => Instance | undefined;
  getAdapter: (id: string) => CliAdapter | undefined;
  setAdapter: (id: string, adapter: CliAdapter) => void;
  deleteAdapter: (id: string) => boolean;
  deleteDiffTracker?: (id: string) => void;
  setDiffTracker?: (id: string, tracker: unknown) => void;
  setupAdapterEvents: (instanceId: string, adapter: CliAdapter) => void;
  queueUpdate: (instanceId: string, status: InstanceStatus, contextUsage?: ContextUsage) => void;
}

/** Narrow interface for lifecycle-internal operations the handler delegates back. */
export interface DeferredPermissionLifecycleOps {
  transitionState: (instance: Instance, newState: InstanceStatus) => void;
  resolveCliTypeForInstance: (instance: Instance) => Promise<string>;
  getMcpConfig: (
    executionLocation?: ExecutionLocation,
    instanceId?: string,
    provider?: string,
  ) => string[];
  getBrowserGatewayMcpOptions?: (
    executionLocation?: ExecutionLocation,
    instanceId?: string,
    provider?: string,
  ) => BrowserGatewayMcpConfigOptions | null;
  getChromeDevtoolsMcpOptions?: (
    executionLocation: ExecutionLocation | undefined,
    instanceId: string | undefined,
  ) => ChromeDevtoolsMcpConfigOptions | null;
  getPermissionHookPath: (yoloMode: boolean) => string | undefined;
  /** Three-way verdict (see `requireResumeAlive`). */
  evaluateResumeHealth: (instanceId: string) => Promise<ResumeHealthVerdict>;
  /** Async so Copilot account routing can resolve before the respawn. */
  createCliAdapter: (
    cliType: string,
    options: UnifiedSpawnOptions,
    executionLocation?: ExecutionLocation,
  ) => Promise<CliAdapter>;
  acquireSessionMutex: (instanceId: string, label: string) => Promise<() => void>;
}

/** External services injected for the decision-writing step. */
export interface DeferredPermissionServices {
  writeDecision: (
    toolUseId: string,
    decision: 'allow' | 'deny' | 'modify',
    reason: string,
    updatedInput?: Record<string, unknown>,
  ) => void;
  getDecisionDir: () => string;
  createDiffTracker: (workingDirectory: string) => unknown;
  /** Called when a person declines a call a loop is holding, so the loop waits for them (LT-1133). */
  pauseLoopForDeclinedPermission?: (instanceId: string) => void;
}

export class DeferredPermissionHandler {
  constructor(
    private readonly deps: DeferredPermissionDeps,
    private readonly ops: DeferredPermissionLifecycleOps,
    private readonly services: DeferredPermissionServices,
  ) {}

  /**
   * Resume a Claude CLI session after the user approves or denies a deferred tool use.
   *
   * Flow:
   * 1. Build the new adapter with --resume pointing to the same session; a
   *    refusal stops here and leaves the held CLI waiting
   * 2. Write the user's decision to a file keyed by tool_use_id
   * 3. Stop the held CLI and spawn the new adapter
   * 4. The hook is re-invoked, reads the decision file, returns allow/deny (+ updatedInput)
   * 5. Claude CLI continues or receives a denial tool_result
   *
   * @param updatedInput - Optional replacement tool input for a 'modify' decision.
   *   When supplied, the decision stored is 'modify' (written as 'allow' + updatedInput
   *   in the decision file). Absent means a plain allow/deny with no input replacement.
   */
  async resumeAfterDeferredPermission(
    instanceId: string,
    approved: boolean,
    updatedInput?: Record<string, unknown>,
    options?: ResumeDeferredOptions,
  ): Promise<void> {
    const instance = this.deps.getInstance(instanceId);
    if (!instance) {
      throw new Error(`Instance ${instanceId} not found`);
    }
    const livePermissions = livePermissionsOf(this.deps.getAdapter(instanceId));
    if (livePermissions?.answer(options?.requestId, { approved, updatedInput, note: options?.denyNote, autoReason: options?.autoReason })) {
      await livePermissions.whenAnswered?.(options?.requestId);
      return;
    }
    // A stale explicit live answer must never authorize a held call or another
    // ask. A requestId that names one of this broker's own cards (still live or
    // already closed — a cancelled card, a decided card) is a live answer and
    // stops here when the broker could not take it; an explicit id is also
    // refused while any ask is pending so it can never select a different one.
    // Ids the broker never minted are held-path request ids and fall through.
    if (
      livePermissions
      && options?.requestId
      && (livePermissions.knowsCard?.(options.requestId) || livePermissions.hasPending())
    ) {
      throw new Error('Live permission request is no longer pending');
    }
    const previousYoloMode = instance.yoloMode;
    if (options?.yoloMode !== undefined) {
      instance.yoloMode = options.yoloMode;
    }

    let release: (() => void) | undefined;
    try {
      release = await this.ops.acquireSessionMutex(instanceId, 'resume-deferred-permission');

      // Re-read after the mutex wait: a concurrent interrupt/cancel may have
      // already moved the lifecycle off waiting_for_permission (LT-137).
      const latest = this.deps.getInstance(instanceId);
      if (!latest) {
        throw new Error(`Instance ${instanceId} not found`);
      }
      if (this.skipForInterruptInFlight(instanceId, latest.status, approved, updatedInput, options)) return;

      const oldAdapter = this.deps.getAdapter(instanceId);
      if (!oldAdapter) {
        throw new Error(`No adapter for instance ${instanceId}`);
      }

      // Get deferred tool use from the Claude adapter
      const claudeAdapter = oldAdapter as unknown as ClaudeCliAdapter;
      const deferred = typeof claudeAdapter.getDeferredToolUse === 'function'
        ? claudeAdapter.getDeferredToolUse()
        : null;

      if (!deferred) {
        throw new Error(`No deferred tool use pending for instance ${instanceId}`);
      }

      logger.info('Resuming after deferred permission', {
        instanceId,
        approved,
        toolName: deferred.toolName,
        toolUseId: deferred.toolUseId,
        sessionId: deferred.sessionId,
      });

      const capabilities = oldAdapter.getRuntimeCapabilities();
      const continuityState = getSessionContinuityManagerIfInitialized()?.getSessionState(instanceId);
      const recoveryPlan = planSessionRecovery({
        instanceId,
        reason: 'deferred-permission',
        previousAdapterId: oldAdapter.getName(),
        previousProviderSessionId: deferred.sessionId,
        provider: instance.provider,
        model: instance.currentModel,
        agent: instance.agentId,
        cwd: instance.workingDirectory,
        yolo: instance.yoloMode,
        executionLocation: instance.executionLocation.type,
        resumeCursor: continuityState?.resumeCursor ?? null,
        capabilities,
        activeTurnId: instance.activeTurnId,
        adapterGeneration: instance.adapterGeneration ?? 0,
        hasConversation: instance.outputBuffer.some(
          (message) => message.type === 'user' || message.type === 'assistant',
        ),
        sessionResumeBlacklisted: instance.sessionResumeBlacklisted === true,
        allowFreshWithoutConversation: false,
        replayUnsafeReason: capabilities.supportsResume
          ? undefined
          : 'deferred permission recovery requires a provider-native resumed turn',
        currentConfigFingerprint: computeResumeConfigFingerprint({
          provider: instance.provider,
          model: instance.currentModel,
          cwd: instance.workingDirectory,
          // Cross-account resume guard: a native Copilot session belongs to one
          // GitHub identity. Empty for every other provider, which keeps the
          // hash byte-identical to pre-existing cursors.
          copilotProfileId: instance.copilotAccountProfileId,
        }),
      });
      if (recoveryPlan.kind !== 'native-resume' && recoveryPlan.kind !== 'provider-fork') {
        throw new Error(`Deferred permission recovery cannot continue: ${recoveryPlan.kind === 'failed' ? recoveryPlan.reason : recoveryPlan.reason}`);
      }

      // Write the decision file for the hook to read on resume.
      // When updatedInput is supplied and approved, store a 'modify' decision so
      // the hook can forward the replacement input to the CLI.
      const decisionVerb: 'allow' | 'deny' | 'modify' =
        !approved ? 'deny' : updatedInput !== undefined ? 'modify' : 'allow';
      const writeDecision = (): void => this.services.writeDecision(
        deferred.toolUseId,
        decisionVerb,
        approved ? 'User approved via orchestrator UI'
          : harnessRefusal({ note: options?.denyNote, autoReason: options?.autoReason }, 'User denied via orchestrator UI'),
        updatedInput,
      );

      // A loop is awaiting this adapter's resident response. Keep its process
      // owner and listeners rather than leaving that promise on a dead adapter.
      if (oldAdapter instanceof ClaudeCliAdapter && oldAdapter.hasPendingResidentRequest()) {
        writeDecision();
        // Only a person's own refusal pauses the loop; a saved rule or the
        // reviewer refusing (autoReason) is policy the loop can work around.
        if (!approved && !options?.autoReason) this.services.pauseLoopForDeclinedPermission?.(instanceId);
        markDeferredPermissionResume(instanceId);
        this.ops.transitionState(instance, 'respawning');
        try {
          instance.processId = await oldAdapter.resumePendingResidentRequest(this.services.getDecisionDir(), instance.yoloMode);
          instance.sessionId = deferred.sessionId;
          // A borrowed request completes only on the CLI's own result events and no safe
          // nudge exists for it, so an unconfirmed resume stays a failure here.
          if (await this.ops.evaluateResumeHealth(instanceId) !== 'healthy') throw new Error('Native resume did not stabilize after deferred permission');
          if (this.deps.getInstance(instanceId) !== instance) throw new Error('Instance closed during deferred permission recovery');
          this.ops.transitionState(instance, oldAdapter.hasPendingResidentRequest() ? 'busy' : 'idle');
          this.deps.queueUpdate(instanceId, instance.status, instance.contextUsage);
        } catch (error) {
          instance.yoloMode = previousYoloMode;
          await oldAdapter.terminate(false);
          this.ops.transitionState(instance, 'error');
          throw error;
        }
        return;
      }

      // Build the replacement before touching the held CLI. A refusal here (an
      // automation's saved limits forbidding auto-approve, account routing)
      // then leaves the call waiting for another answer instead of killing the
      // CLI and stranding the session in `respawning` (3 December 2026).
      const cliType = await this.ops.resolveCliTypeForInstance(instance);
      const spawnOptions: UnifiedSpawnOptions = applyProviderSessionDurability(cliType, instance, {
        instanceId: instance.id,
        sessionId: deferred.sessionId,
        workingDirectory: instance.workingDirectory,
        yoloMode: instance.yoloMode,
        model: instance.currentModel,
        reasoningEffort: instance.reasoningEffort,
        bare: instance.bareMode === true,
        resume: true,
        // Every other respawn keeps the session resident; without this the resumed adapter could not
        // steer, interrupt or compact natively for the rest of the session (LT-1182).
        residentClaude: residentClaudeForSpawn(instance),
        mcpConfig: this.ops.getMcpConfig(instance.executionLocation, instance.id, cliType),
        chromeDevtoolsMcp: this.ops.getChromeDevtoolsMcpOptions?.(instance.executionLocation, instance.id) ?? undefined,
        browserGatewayMcp: this.ops.getBrowserGatewayMcpOptions?.(
          instance.executionLocation,
          instance.id,
          cliType,
        ) ?? undefined,
        permissionHookPath: this.ops.getPermissionHookPath(instance.yoloMode),
      });

      const adapter = await this.ops.createCliAdapter(cliType, spawnOptions, instance.executionLocation);
      try {
        // Building the replacement can wait (account routing). A Stop, a close or
        // an adapter swap in that time wins over this answer, as at the re-check above.
        if (this.skipForInterruptInFlight(instanceId, instance.status, approved, updatedInput, options)) {
          await adapter.terminate(false).catch(() => { /* never spawned */ });
          return;
        }
        if (this.deps.getInstance(instanceId) !== instance || this.deps.getAdapter(instanceId) !== oldAdapter) {
          throw new Error(`Instance ${instanceId} changed while its permission answer was applied`);
        }

        // Inject the decision directory into the adapter's environment so the hook
        // can find the decision file.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (adapter as any).config.env = {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          ...(adapter as any).config.env,
          ORCHESTRATOR_DECISION_DIR: this.services.getDecisionDir(),
        };

        writeDecision();
        markDeferredPermissionResume(instanceId);
        this.ops.transitionState(instance, 'respawning');
      } catch (error) {
        // The replacement never started; drop it rather than leave it registered anywhere.
        await adapter.terminate(false).catch(() => { /* never spawned */ });
        throw error;
      }
      try {
        await oldAdapter.terminate(true).catch(() => { /* already exited */ });
        this.deps.deleteAdapter(instanceId);
        this.deps.deleteDiffTracker?.(instanceId);
        // The held process was stopped on purpose. Keeping its pid would let the
        // stale-runtime check report it as a crash while the new CLI starts.
        instance.processId = null;

        this.deps.setupAdapterEvents(instanceId, adapter);
        this.deps.setAdapter(instanceId, adapter);
        if (this.deps.setDiffTracker) {
          this.deps.setDiffTracker(instanceId, this.services.createDiffTracker(instance.workingDirectory));
        }

        const pid = await adapter.spawn();
        instance.processId = pid;
        instance.sessionId = deferred.sessionId;

        await this.requireResumeAlive(instanceId);

        this.ops.transitionState(instance, 'idle');
        logger.info('Resumed after deferred permission successfully', {
          instanceId,
          pid,
          approved,
          toolName: deferred.toolName,
        });
        // After the idle transition, so the busy status this input raises is not overwritten.
        await adapter.sendInput(RESUME_NUDGE);
      } catch (error) {
        instance.yoloMode = previousYoloMode;
        this.ops.transitionState(instance, 'error');
        logger.error(
          'Failed to resume after deferred permission',
          error instanceof Error ? error : undefined,
          { instanceId, approved },
        );
        throw error;
      }

      this.deps.queueUpdate(instanceId, instance.status, instance.contextUsage);
    } catch (error) {
      if (options?.yoloMode !== undefined) {
        instance.yoloMode = previousYoloMode;
      }
      throw error;
    } finally {
      clearDeferredPermissionResume(instanceId);
      release?.();
    }
  }

  /**
   * The restarted CLI echoes its session id only after it has started its MCP
   * servers, and a resident one stays silent until it reads input, so a live
   * process that has not confirmed within the probe window is `inconclusive`,
   * not dead (about 6 s for `account_trial` on the test Mac). Keep it. Only a
   * process that died, or resumed the wrong or no session, fails the answer.
   * Reported live on 9 December 2026 (LT-1139).
   */
  private async requireResumeAlive(instanceId: string): Promise<void> {
    const verdict = await this.ops.evaluateResumeHealth(instanceId);
    if (verdict === 'unrecoverable') throw new Error('Native resume did not stabilize after deferred permission');
    if (verdict === 'inconclusive') {
      logger.warn('Resumed session has not confirmed within the probe window; keeping it so the approved call can run', { instanceId });
    }
  }

  /**
   * An interrupt or cancel that moved the instance off waiting_for_permission
   * wins over this answer (LT-137): record the decision so the held call is not
   * silently lost, but do not respawn. Returns true when the resume stops here.
   */
  private skipForInterruptInFlight(
    instanceId: string,
    status: InstanceStatus,
    approved: boolean,
    updatedInput: Record<string, unknown> | undefined,
    options: ResumeDeferredOptions | undefined,
  ): boolean {
    if (!INTERRUPT_IN_FLIGHT_STATUSES.has(status)) return false;
    const pendingAdapter = this.deps.getAdapter(instanceId);
    const pendingClaudeAdapter = pendingAdapter as unknown as ClaudeCliAdapter | undefined;
    const pendingDeferred = typeof pendingClaudeAdapter?.getDeferredToolUse === 'function'
      ? pendingClaudeAdapter.getDeferredToolUse()
      : null;
    if (pendingDeferred) {
      // Still write the decision so the hook/tool call isn't silently
      // lost, even though we won't respawn to deliver it right now.
      const decisionVerb: 'allow' | 'deny' | 'modify' =
        !approved ? 'deny' : updatedInput !== undefined ? 'modify' : 'allow';
      this.services.writeDecision(
        pendingDeferred.toolUseId,
        decisionVerb,
        approved
          ? 'User approved via orchestrator UI (interrupt in flight)'
          : harnessRefusal({ note: options?.denyNote, autoReason: options?.autoReason }, 'User denied via orchestrator UI (interrupt in flight)'),
        updatedInput,
      );
    }
    logger.warn('Skipping deferred-permission respawn; interrupt already in flight', {
      instanceId,
      status,
      approved,
    });
    return true;
  }
}
