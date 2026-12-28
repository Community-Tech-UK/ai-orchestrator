import { assertLoopExecutionAuthority, hasPinnedLoopExecution, loopExecutionSpawnOptions, loopAdapterHonorsAuthority, rememberLoopExecutionSettings } from './loop-execution-authority';
import { createLoopStopGuard, createTrackedAdapterTerminator, shouldReapPersistent } from './tracked-adapter-terminator';
import { createLoopEndTracker } from './loop-end-tracker';
import type { LoopConfig } from '../../shared/types/loop.types';
/** Wire orchestration invocation events to the repository's CLI adapters. */

import type { InstanceManager } from '../instance/instance-manager';
import { endAdapterLoan } from '../instance/lifecycle/adapter-loan-registry';
import { decideAdapterBorrow } from './loop-adapter-borrow';
import { setLoopLiveChatModelReader } from './loop-quota-model';
import type { DegradedReason } from '../cli/adapters/degraded-output-classifier';
import { getLogger } from '../logging/logger';
import { getMultiVerifyCoordinator } from './multi-verify-coordinator';
import { getReviewCoordinator } from '../agents/review-coordinator';
import { getDebateCoordinator } from './debate-coordinator';
import { getWorkflowManager } from '../workflows/workflow-manager';
import { resolveCliType, type CliAdapter, type UnifiedSpawnOptions } from '../cli/adapters/adapter-factory';
import { getAutomationRtk, rtkAdapterConfig } from '../cli/rtk/rtk-rollout';
import {
  copilotOriginForRoutingIntent,
} from '../instance/lifecycle/copilot-route-preflight';
import { attachProviderRoutes } from '../instance/lifecycle/provider-route-preflight';
import { getLoopAccountFailover } from '../providers/account-pool/loop-account-failover';
import { canReuseLoopAdapter, getLoopAdapterInvocation, noteLoopAdapterAccountScope } from './loop-adapter-account-scope';
import type { CopilotInvocationOrigin } from '../../shared/types/copilot-account.types';
import { getProviderRuntimeService } from '../providers/provider-runtime-service';
import { readCodexAuthMode } from '../providers/codex-auth-mode';
import type { CliMessage, CliResponse } from '../cli/adapters/base-cli-adapter';
import { getSettingsManager } from '../core/config/settings-manager';
import { oneShotTrialMetadata } from './rtk-trial-attribution';
import { sendRecordedOrchestrationCall, waitForCompletionUsage } from './orchestration-call-recording';
import { getProviderLimitLedgerPort } from '../core/system/provider-limit-ledger';
import { getCircuitBreakerRegistry } from '../core/circuit-breaker';
import { isHarnessStopError } from '../../shared/utils/harness-stop';
import type { ProviderId, ProviderQuotaSnapshot } from '../../shared/types/provider-quota.types';
import { getModelRouter, resolveRoutedModel } from '../routing';
import {
  scheduleProviderLimitResume,
  type ProviderLimitResumeRequest,
} from './provider-limit-resume-scheduler';
import {
  DebateCritiqueInvocationPayloadSchema,
  DebateDefenseInvocationPayloadSchema,
  DebateResponseInvocationPayloadSchema,
  DebateSynthesisInvocationPayloadSchema,
  normalizeInvocationTextResult,
  ReviewAgentInvocationPayloadSchema,
  VerificationAgentInvocationPayloadSchema,
  WorkflowAgentInvocationPayloadSchema,
} from '../../shared/types/orchestration-invocation.types';
import type { z } from 'zod';
import { buildLoopInvocationErrorPayload, logInvocationFailure } from './loop-invocation-error-payload';
import {
  resolveScaffoldingProvider,
  type ScaffoldingProviderChoice,
} from './scaffolding-local-provider';
import type { OrchestrationRoutingPolicyKey } from '../../shared/types/settings.types';
import { applyWrapUpToolsDisable } from './loop-tools-disable';
import { getWorkAdmission } from '../work-admission/work-admission';
import { waitForConsult } from '../work-admission/consult-admission';
import { trackConsultAdapter } from '../work-admission/consult-adapter-lifecycle';

const logger = getLogger('DefaultInvokers');

type DebateInvocationSchema =
  | typeof DebateResponseInvocationPayloadSchema
  | typeof DebateCritiqueInvocationPayloadSchema
  | typeof DebateDefenseInvocationPayloadSchema
  | typeof DebateSynthesisInvocationPayloadSchema;

// Model resolution for this invoker path lives in invocation-model-resolver.ts
// (split out for the file-size ratchet). Re-exported so existing importers of
// resolveModelForInvocation / classifyCheapModelEligible / RoutingIntent keep
// resolving through this module.
export {
  classifyCheapModelEligible,
  _resetCheapEligibleCacheForTesting,
  resolveModelForInvocation,
  type RoutingIntent,
} from './invocation-model-resolver';
import {
  classifyCheapModelEligible,
  isExplicitModel,
  resolveModelForInvocation,
  shouldPreferScaffoldingProvider,
  type RoutingIntent,
} from './invocation-model-resolver';
import { snapshotLoopThreadCaps } from './loop-goal-reanchor';
import { applyAutomationSpawnFields } from './automation-spawn-fields';
import { loopCacheLifetimeFields } from './loop-cache-lifetime';
import { registerLoopSleepContext, type LoopSleepCoordinator } from './loop-sleep-context';

function isBaseCliAdapterLike(adapter: CliAdapter): adapter is CliAdapter & { sendMessage: (m: CliMessage) => Promise<CliResponse> } {
  return typeof (adapter as { sendMessage?: unknown }).sendMessage === 'function';
}

const LOOP_DEFAULT_ACTIVE_TIMEOUT_MS = 5 * 60 * 1000;

async function terminateCliAdapter(adapter: unknown, graceful: boolean): Promise<void> {
  const terminator = (adapter as { terminate?: (graceful?: boolean) => Promise<void> } | null | undefined)?.terminate;
  if (typeof terminator === 'function') {
    await terminator.call(adapter, graceful);
  }
}

function buildUserPrompt(userPrompt: string, context?: string): string {
  if (!context || !context.trim()) return userPrompt;
  return `${context.trim()}\n\n---\n\n${userPrompt}`;
}

function parseInvocationPayload<T>(
  schema: z.ZodType<T>,
  payload: unknown,
  invocationName: string,
): T {
  const result = schema.safeParse(payload);
  if (!result.success) {
    throw new Error(`${invocationName} payload validation failed: ${result.error.issues[0]?.message ?? result.error.message}`);
  }
  return result.data;
}

function getCallbackFromPayload<T extends (...args: never[]) => unknown>(
  payload: unknown,
): T | undefined {
  const callback = (payload as { callback?: unknown } | null | undefined)?.callback;
  return typeof callback === 'function' ? (callback as T) : undefined;
}

async function invokeCliTextResponse(params: {
  instanceManager: InstanceManager;
  executionConfig?: Partial<LoopConfig>;
  instanceId?: string;
  /** Fresh children need their project directory; process.cwd() belongs to Electron. */
  workingDirectory?: string;
  requestedProvider?: string;
  payloadModel?: string;
  /**
   * Opt-in cost-tiered routing for this call (intent-routing Phase 2).
   * Loop, workflow, and non-synthesis scaffolding gates set this; debate
   * synthesis passes 'synthesis' (balanced tier, no provider steering).
   * Consensus-merge leaves it unset so it keeps the strong default model.
   * Routing also requires the router to be enabled and `payloadModel` unset.
   */
  routingIntent?: RoutingIntent;
  /** Copilot account-routing origin for this call. Every automatic surface
   *  passes its own so per-profile automation policy can distinguish them. */
  copilotOrigin?: CopilotInvocationOrigin;
  machineSessionTrialKey?: string;
  /** Runtime-owned job and chat IDs, independent of trial grouping and adapter borrowing. */
  jobId?: string;
  ownerInstanceId?: string;
  /**
   * Which orchestration gate this is, for the operator routing policy
   * (`orchestrationRoutingPolicyJson`). Finer-grained than `routingIntent`:
   * verify/review/debate all share the `scaffolding` intent but are tuned
   * independently. Omit to keep the intent-based default tier.
   */
  routingPolicyKey?: OrchestrationRoutingPolicyKey;
  systemPrompt?: string;
  prompt: string;
  /** T2: always-goal-bearing text for model routing / cheap classification. */
  routingPrompt?: string;
  context?: string;
  breakerKey: string;
  correlationId: string;
  /** Optional override for the spawn wall-clock timeout in milliseconds.
   *  Acts as the outer safety net for the invocation. */
  timeoutMs?: number;
  /** Agentic-turn backstop for the spawned CLI run (`--max-turns`). Bounds
   *  runaway sessions within a single invocation; the wall-clock timeout and
   *  outer iteration caps do not bound turns. */
  maxTurns?: number;
  /** Optional override for the adapter's stream-idle warning threshold. */
  streamIdleTimeoutMs?: number;
  /** Run the child non-interactively, auto-approving CLI tool permissions. */
  yoloMode?: boolean;
  /**
   * A plain text completion: no tools, no MCP servers, none of the user's settings, so it cannot read or change
   * any file. Only the Claude adapter supports it, so it runs on Claude or refuses to start.
   */
  plainCompletion?: boolean;
  /** Return partial CLI output instead of failing if a loop iteration hits its wall-clock cap. */
  allowPartialOnTimeout?: boolean;
  /** Treat the wall-clock timeout as a checkpoint while recent CLI output proves the child is active. */
  continueWhileActiveOnTimeout?: boolean;
  /** Recent-output window used to decide whether a timed-out loop child is still active. */
  activeTimeoutMs?: number;
  /** Hidden loop workers cannot ask the user; ordinary clarification prompts get an autonomous response. */
  autoAnswerInputRequired?: boolean;
  /** D2 (#6): deny tool use for this send (cap wrap-up). Enforced where the
   *  adapter supports it (claude); otherwise prompt-only fallback. */
  disableTools?: boolean;
  permissionHookPath?: string;
  env?: Record<string, string>;
  rtk?: UnifiedSpawnOptions['rtk'];
  /** Reuse an existing adapter instead of creating + terminating a fresh
   *  one for every call. Used by Loop Mode's `same-session` contextStrategy
   *  so the conversation persists across iterations. The caller owns the
   *  adapter lifecycle when this is set. */
  reusedAdapter?: unknown;
  /**
   * loopEnded: the loop cleaned up; no adapter is created after that. stopSignal: aborts when the caller stops
   * (its verification was cancelled); no adapter is created after that, and an owned adapter still preparing its
   * call is stopped at once. reapReusedAdapter: tear down a reused adapter its owner let go.
   */
  loopEnded?: () => boolean;
  stopSignal?: AbortSignal;
  reapReusedAdapter?: (adapter: unknown) => boolean;
  activity?: (activity: LoopInvocationActivity) => void;
  onAdapterReady?: (adapter: CliAdapter, model: string | undefined, cliType: string) => (() => void) | void;
  cleanupAdapter?: (adapter: CliAdapter, graceful: boolean) => Promise<void>;
}): Promise<ReturnType<typeof normalizeInvocationTextResult> & {
  costKnown: boolean;
  /** Resolved model, so cost-persisting callers can look up the per-model rate. */
  model?: string;
  /**
   * Full usage breakdown from the adapter. Callers that persist cost (Loop
   * Mode) need this: the scalar `tokens` cannot distinguish a cache read
   * (~10% of the input rate) from a cache write (full input rate).
   */
  usage?: LoopChildUsage;
  degradedReason?: DegradedReason;
  finishReason?: string;
  /** The adapter attached a structured plan-limit signal (e.g. Claude's 429 `result`). */
  providerQuotaExhausted?: boolean;
}> {
  const isLoop = params.routingIntent === 'loop' || params.breakerKey.startsWith('loop-');
  const loopStop = createLoopStopGuard(params);
  // A stop during a wait for a consult slot ends the wait at once as `instance-interrupted`, never counted by the breaker.
  const waitForConsultUnlessStopped = async (): Promise<void> => {
    if (isLoop) return;
    try {
      await waitForConsult(params.stopSignal);
    } catch (error) {
      loopStop.throwIfEnded();
      throw error;
    }
  };
  await waitForConsultUnlessStopped();
  const instance = params.instanceId
    ? params.instanceManager.getInstance(params.instanceId)
    : undefined;
  const workingDirectory = params.workingDirectory || instance?.workingDirectory || process.cwd();
  const fallbackProvider = instance?.provider as string | undefined;
  // Only the Claude adapter has a tool-free plain completion, so one runs on Claude or not at all.
  let requestedProvider = params.plainCompletion ? 'claude' : params.requestedProvider ?? fallbackProvider ?? 'auto';
  const defaultCli = getSettingsManager().getAll().defaultCli;
  let scaffoldingChoice: ScaffoldingProviderChoice | undefined;
  if (!params.plainCompletion && shouldPreferScaffoldingProvider({
    routingIntent: params.routingIntent,
    explicitRequestedProvider: params.requestedProvider,
    payloadModel: params.payloadModel,
  })) {
    scaffoldingChoice = await resolveScaffoldingProvider(defaultCli, params.routingIntent);
    if (scaffoldingChoice) requestedProvider = scaffoldingChoice.provider;
  }
  // Ollama scaffolding bypasses binary detection: the adapter is REST-only and
  // the endpoint probe already proved availability. resolveCliType would fall
  // back to claude on machines without the (unneeded) ollama binary.
  const cliType = scaffoldingChoice?.provider === 'ollama'
    ? 'ollama'
    : await resolveCliType(requestedProvider as Parameters<typeof resolveCliType>[0], defaultCli);
  if (params.plainCompletion && cliType !== 'claude') {
    throw new Error(`A tool-free call needs Claude, the only provider with a tool-free completion; it resolved to ${cliType}, so it was not started.`);
  }
  // The ollama scaffolding override is a concrete installed model — the tier
  // map has no ollama entries, so resolveModelForInvocation cannot produce one.
  const routingPrompt = params.routingPrompt ?? params.prompt;
  let model = scaffoldingChoice?.model ?? resolveModelForInvocation({
    cliType,
    requestedProvider,
    payloadModel: params.payloadModel,
    prompt: routingPrompt,
    routingIntent: params.routingIntent,
    routingPolicyKey: params.routingPolicyKey,
  });

  // routingClassification slot: when cost-tier routing applies (same guards as
  // resolveModelForInvocation), ask the aux LLM if the task is cheap-model
  // eligible and prefer the fast tier. Graceful no-op on any failure.
  const explicitlyRequested = isExplicitModel(params.payloadModel);
  const isCodexChatgpt =
    (cliType === 'codex' || requestedProvider === 'codex') && readCodexAuthMode() === 'chatgpt';
  if (
    params.routingIntent === 'loop' &&
    !explicitlyRequested &&
    !isCodexChatgpt &&
    getModelRouter().getConfig().enabled &&
    getSettingsManager().getAll().auxiliaryLlmRoutingClassificationEnabled &&
    (await classifyCheapModelEligible(routingPrompt))
  ) {
    const providerHint =
      requestedProvider && requestedProvider !== 'auto' ? requestedProvider : cliType;
    const fastModel = resolveRoutedModel(params.prompt, {
      provider: providerHint,
      explicitModel: 'fast',
    }).model;
    if (fastModel && fastModel !== model) {
      logger.info('routingClassification: task is cheap-model eligible, preferring fast tier', {
        from: model,
        to: fastModel,
        provider: providerHint,
      });
      model = fastModel;
    }
  }
  const spawnOptions = applyAutomationSpawnFields(cliType, {
    workingDirectory,
    ...loopExecutionSpawnOptions({ ...params.executionConfig, model }, cliType),
    systemPrompt: params.systemPrompt,
    yoloMode: params.executionConfig ? (params.executionConfig.yoloMode ?? params.executionConfig.executionAuthority?.yoloMode ?? params.yoloMode ?? false) : params.yoloMode ?? false,
    permissionHookPath: params.permissionHookPath,
    env: params.env,
    rtk: params.reusedAdapter ? rtkAdapterConfig(params.reusedAdapter)
      : params.rtk ?? (params.routingIntent === 'loop' && cliType === 'claude' ? getAutomationRtk(params.machineSessionTrialKey) : undefined),
    trialKey: params.machineSessionTrialKey,
    jobId: params.jobId,
    instanceId: params.ownerInstanceId ?? params.instanceId,
    timeout: params.timeoutMs ?? 300000,
    maxTurns: params.maxTurns,
    ...(params.plainCompletion ? { plainCompletion: true } : {}),
    ...(params.routingIntent === 'loop' ? { concurrencyPriority: 'overflow' as const } : {}),
    ...(scaffoldingChoice?.endpoint ? { ollamaEndpoint: scaffoldingChoice.endpoint } : {}),
  }, params.machineSessionTrialKey ? 'loop-run' : undefined);
  const breaker = getCircuitBreakerRegistry().getBreaker(params.breakerKey, {
    failureThreshold: 3,
    resetTimeoutMs: 60000,
    // Interactive turns run for minutes; count failures, never slow successes.
    trackSlowCalls: false,
    // A round Harness stopped at its token limit says nothing about the provider.
    ignoreError: isHarnessStopError,
  });
  const routedSpawnOptions = params.reusedAdapter
    ? spawnOptions
    : await attachProviderRoutes(
        cliType,
        spawnOptions,
        params.copilotOrigin ?? copilotOriginForRoutingIntent(params.routingIntent),
      );
  const prompt = buildUserPrompt(params.prompt, params.context);
  loopStop.throwIfEnded(); // not a provider failure: stays outside the breaker
  const response = await breaker.execute(async () => {
    await waitForConsultUnlessStopped();
    const decision = getWorkAdmission().check('consult', { remote: isLoop });
    if (!decision.allowed) throw new Error(isLoop ? 'instance-interrupted' : decision.detail);
    loopStop.throwIfEnded(); // the caller may have stopped during the wait above; aborts, so the breaker ignores it
    // Either reuse the caller's adapter (same-session loop) or create a
    // fresh one (one-shot — chat orchestration, debate, fresh-child loop).
    const ownsAdapter = !params.reusedAdapter;
    const adapter: CliAdapter = (params.reusedAdapter as CliAdapter | undefined)
      ?? getProviderRuntimeService().createAdapter({ cliType, options: routedSpawnOptions });
    if (params.executionConfig && !params.reusedAdapter) rememberLoopExecutionSettings(adapter, params.executionConfig);
    const cleanup = params.cleanupAdapter ?? terminateCliAdapter;
    const finishConsult = isLoop ? undefined : trackConsultAdapter(adapter, () => ownsAdapter ? cleanup(adapter, false) : Promise.resolve());
    const untrackAdapter = params.onAdapterReady?.(adapter, model, cliType) ?? (() => { /* noop */ });
    const stopGuard = loopStop.watch(adapter, ownsAdapter, () => cleanup(adapter, false));
    const detachActivity = params.activity
      ? attachInvocationActivity(adapter, params.activity, {
          autoAnswerInputRequired: params.autoAnswerInputRequired && (!params.executionConfig || spawnOptions.yoloMode === true),
        })
      : () => { /* noop */ };
    // D2 (#6): adapter-enforced tools-disable for the cap wrap-up send; reused
    // adapters get the override cleared in `finally`. Providers without a
    // mechanism fall back to the prompt-only wrap-up directive (per-provider
    // matrix in loop-tools-disable.ts).
    const toolsDisable = params.disableTools ? applyWrapUpToolsDisable(adapter) : null;
    if (params.disableTools && !toolsDisable?.applied) {
      logger.info('disableTools requested but adapter has no tools-disable mechanism; prompt-only wrap-up', { cliType });
    }
    params.activity?.({
      kind: ownsAdapter ? 'spawned' : 'status',
      message: ownsAdapter
        ? `Starting ${cliType} loop child in ${workingDirectory}`
        : `Reusing ${cliType} loop child in ${workingDirectory}`,
      detail: { cliType, workingDirectory, reused: !ownsAdapter },
    });
    try {
      if (!isBaseCliAdapterLike(adapter)) {
        throw new Error(`CLI adapter "${cliType}" does not support one-shot sendMessage`);
      }
      // Apply per-call stream-idle threshold override if the caller set one.
      // Default is whatever the adapter was constructed with (env var or 90s).
      if (typeof params.streamIdleTimeoutMs === 'number') {
        const setter = (adapter as { setStreamIdleTimeoutMs?: (ms: number) => void }).setStreamIdleTimeoutMs;
        if (typeof setter === 'function') setter.call(adapter, params.streamIdleTimeoutMs);
      }

      // Stream-idle is intentionally advisory here. Claude CLI can be quiet
      // for minutes during real planning/thinking phases before emitting the
      // next JSON chunk, so treating the adapter's no-stdout watchdog as a
      // hard failure kills valid Loop Mode work. Loop Mode can opt into
      // treating the wall-clock timeout as a checkpoint while recent stdout
      // proves the child is still active.
      const sendMetadata: CliMessage['metadata'] | undefined = params.allowPartialOnTimeout
        ? {
            allowPartialOnTimeout: true,
            ...(params.continueWhileActiveOnTimeout ? { continueWhileActiveOnTimeout: true } : {}),
            ...(typeof params.activeTimeoutMs === 'number' ? { activeTimeoutMs: params.activeTimeoutMs } : {}),
          }
        : undefined;
      const message: CliMessage = {
          role: 'user',
          content: prompt,
          metadata: sendMetadata,
      };
      const record = { taskType: params.breakerKey, correlationId: params.correlationId,
        instanceId: params.instanceId, provider: cliType, model,
        attribution: () => ({
          sessionId: adapter.getSessionId?.() || undefined,
          reasoningEffort: routedSpawnOptions.reasoningEffort ?? instance?.reasoningEffort ?? undefined,
          ...oneShotTrialMetadata(cliType, adapter.getSessionId?.() || undefined,
            routedSpawnOptions.rtk as ReturnType<typeof getAutomationRtk>, routedSpawnOptions.yoloMode === true),
        }),
      };
      if (!ownsAdapter) {
        const requestResponse = (adapter as {
          requestResponse?: (m: CliMessage) => Promise<CliResponse>;
        }).requestResponse;
        if (typeof requestResponse === 'function') {
          return await sendRecordedOrchestrationCall(adapter, record, () => requestResponse.call(adapter, message));
        }
        const initializeForRequest = (adapter as {
          initializeForRequest?: () => Promise<void>;
        }).initializeForRequest;
        if (typeof initializeForRequest === 'function') {
          await initializeForRequest.call(adapter);
        }
      }
      return await sendRecordedOrchestrationCall(adapter, record, () => adapter.sendMessage(message));
    } catch (error) {
      throw stopGuard.translate(error);
    } finally {
      stopGuard.unwatch();
      toolsDisable?.restore();
      detachActivity();
      // Caller owns the lifecycle when reusing an adapter (same-session
      // loops keep it alive across iterations and tear it down on terminate).
      if (ownsAdapter || params.reapReusedAdapter?.(adapter)) {
        await (finishConsult ? finishConsult() : cleanup(adapter, false)).catch((cleanupError: unknown) => {
          logger.warn('One-shot invocation adapter cleanup failed', {
            correlationId: params.correlationId,
            cliType,
            error: cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
          });
        });
      }
      untrackAdapter();
      if (!ownsAdapter) await finishConsult?.();
    }
  }, loopStop.signal);

  await waitForCompletionUsage(response);
  const reportedCost = typeof response.usage?.cost === 'number' && Number.isFinite(response.usage.cost)
    ? Math.max(0, response.usage.cost)
    : null;
  const normalized = normalizeInvocationTextResult({
    response: response.content,
    tokens: response.usage?.totalTokens ?? 0,
    cost: reportedCost ?? 0,
  });

  logger.info('Orchestration invocation completed', {
    correlationId: params.correlationId,
    cliType,
    breakerKey: params.breakerKey,
    model,
    tokens: normalized.tokens,
    cost: normalized.cost,
    ...(response.degradedReason ? { degradedReason: response.degradedReason } : {}),
  });

  const finishReason = extractFinishReasonFromResponse(response);
  return {
    ...normalized,
    costKnown: reportedCost !== null,
    // Surface the full usage breakdown and the resolved model. Callers that
    // persist cost (Loop Mode) need these to price an iteration correctly:
    // `tokens` is a single scalar and cannot distinguish a cache read (~10% of
    // the input rate) from a cache write (full input rate).
    model,
    usage: {
      inputTokens: response.usage?.inputTokens,
      outputTokens: response.usage?.outputTokens,
      cacheReadTokens: response.usage?.cacheReadTokens,
      cacheWriteTokens: response.usage?.cacheWriteTokens,
      reasoningTokens: response.usage?.reasoningTokens,
    },
    ...(response.degradedReason ? { degradedReason: response.degradedReason } : {}),
    ...(finishReason ? { finishReason } : {}),
    ...((response.metadata?.['quota'] as { exhausted?: unknown } | undefined)?.exhausted === true ? { providerQuotaExhausted: true } : {}),
  };
}

export function registerDefaultMultiVerifyInvoker(instanceManager: InstanceManager): void {
  const coordinator = getMultiVerifyCoordinator();

  // Avoid double-registration if initialize() is called multiple times (macOS window lifecycle).
  const alreadyRegistered = coordinator.listenerCount('verification:invoke-agent') > 0;
  if (alreadyRegistered) return;

  coordinator.on('verification:invoke-agent', async (payload: unknown) => {
    const callback = getCallbackFromPayload<
      z.infer<typeof VerificationAgentInvocationPayloadSchema>['callback']
    >(payload);
    let parsed: z.infer<typeof VerificationAgentInvocationPayloadSchema>;
    try {
      parsed = parseInvocationPayload(
        VerificationAgentInvocationPayloadSchema,
        payload,
        'verification:invoke-agent',
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error('Verification invocation payload rejected', error instanceof Error ? error : undefined);
      callback?.(message);
      return;
    }

    try {
      const result = await invokeCliTextResponse({
        instanceManager,
        instanceId: parsed.instanceId,
        workingDirectory: parsed.workingDirectory,
        ...(parsed.timeoutMs ? { timeoutMs: parsed.timeoutMs } : {}),
        ...(parsed.toolFree ? { plainCompletion: true } : {}),
        ...(parsed.cancelSignal ? { stopSignal: parsed.cancelSignal } : {}),
        jobId: parsed.requestId,
        copilotOrigin: 'verification',
        payloadModel: parsed.model,
        systemPrompt: parsed.systemPrompt,
        prompt: parsed.userPrompt,
        context: parsed.context,
        breakerKey: 'verify-orchestration',
        routingPolicyKey: 'verify',
        correlationId: parsed.correlationId,
        routingIntent: 'scaffolding',
      });
      parsed.callback(null, result.response, result.tokens, result.cost);
    } catch (err) {
      const message = logInvocationFailure({
        correlationId: parsed.correlationId,
        invocation: 'Verification agent invocation',
        error: err,
        instanceId: parsed.instanceId,
        model: parsed.model,
      });
      parsed.callback(message);
    }
  });
}

export function registerDefaultReviewInvoker(instanceManager: InstanceManager): void {
  const coordinator = getReviewCoordinator();

  const alreadyRegistered = coordinator.listenerCount('review:invoke-agent') > 0;
  if (alreadyRegistered) return;

  coordinator.on('review:invoke-agent', async (payload: unknown) => {
    const callback = getCallbackFromPayload<
      z.infer<typeof ReviewAgentInvocationPayloadSchema>['callback']
    >(payload);
    let parsed: z.infer<typeof ReviewAgentInvocationPayloadSchema>;
    try {
      parsed = parseInvocationPayload(
        ReviewAgentInvocationPayloadSchema,
        payload,
        'review:invoke-agent',
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error('Review invocation payload rejected', error instanceof Error ? error : undefined);
      callback?.(message);
      return;
    }

    try {
      const result = await invokeCliTextResponse({
        instanceManager,
        instanceId: parsed.instanceId,
        jobId: parsed.reviewId,
        copilotOrigin: 'review',
        payloadModel: parsed.model,
        systemPrompt: parsed.systemPrompt,
        prompt: parsed.userPrompt,
        context: parsed.context,
        breakerKey: 'review-orchestration',
        routingPolicyKey: 'review',
        correlationId: parsed.correlationId,
        routingIntent: 'scaffolding',
      });
      parsed.callback(null, result.response, result.tokens, result.cost);
    } catch (err) {
      const message = logInvocationFailure({
        correlationId: parsed.correlationId,
        invocation: 'Review agent invocation',
        error: err,
        instanceId: parsed.instanceId,
        model: parsed.model,
      });
      parsed.callback(message);
    }
  });
}

const DEBATE_EVENTS = [
  'debate:generate-response',
  'debate:generate-critiques',
  'debate:generate-defense',
  'debate:generate-synthesis',
] as const;
type DebateEventName = (typeof DEBATE_EVENTS)[number];

export function registerDefaultDebateInvoker(instanceManager: InstanceManager): void {
  const coordinator = getDebateCoordinator();
  const schemasByEvent: Record<DebateEventName, DebateInvocationSchema> = {
    'debate:generate-response': DebateResponseInvocationPayloadSchema,
    'debate:generate-critiques': DebateCritiqueInvocationPayloadSchema,
    'debate:generate-defense': DebateDefenseInvocationPayloadSchema,
    'debate:generate-synthesis': DebateSynthesisInvocationPayloadSchema,
  };

  for (const eventName of DEBATE_EVENTS) {
    const alreadyRegistered = coordinator.listenerCount(eventName) > 0;
    if (alreadyRegistered) continue;

    coordinator.on(eventName, async (payload: unknown) => {
      const callback = getCallbackFromPayload<
        | z.infer<typeof DebateResponseInvocationPayloadSchema>['callback']
        | z.infer<typeof DebateCritiqueInvocationPayloadSchema>['callback']
        | z.infer<typeof DebateDefenseInvocationPayloadSchema>['callback']
        | z.infer<typeof DebateSynthesisInvocationPayloadSchema>['callback']
      >(payload);
      let parsed:
        | z.infer<typeof DebateResponseInvocationPayloadSchema>
        | z.infer<typeof DebateCritiqueInvocationPayloadSchema>
        | z.infer<typeof DebateDefenseInvocationPayloadSchema>
        | z.infer<typeof DebateSynthesisInvocationPayloadSchema>;
      try {
        parsed = parseInvocationPayload(
          schemasByEvent[eventName],
          payload,
          eventName,
        );
      } catch (error) {
        logger.error(`${eventName} payload rejected`, error instanceof Error ? error : undefined);
        if (callback) {
          logger.warn('Rejected debate payload has no error callback channel', { eventName });
        }
        return;
      }

      try {
        const result = await invokeCliTextResponse({
          instanceManager,
          instanceId: parsed.instanceId,
          jobId: parsed.debateId,
          copilotOrigin: 'consensus',
          requestedProvider: parsed.provider,
          payloadModel: parsed.model,
          systemPrompt: parsed.systemPrompt,
          prompt: parsed.prompt,
          context: parsed.context,
          breakerKey: `debate-orchestration:${eventName}`,
          // Synthesis is tuned separately: the claude-fanout audit measured it
          // on the powerful tier as 38.3% of that run's spend — the single most
          // expensive call. The other debate turns share the `debate` key.
          routingPolicyKey:
            eventName === 'debate:generate-synthesis' ? 'debateSynthesis' : 'debate',
          correlationId: parsed.correlationId,
          routingIntent: eventName === 'debate:generate-synthesis' ? 'synthesis' : 'scaffolding',
        });
        if (eventName === 'debate:generate-response') {
          (
            parsed as z.infer<typeof DebateResponseInvocationPayloadSchema>
          ).callback(result.response, result.tokens);
        } else {
          (
            parsed as
              | z.infer<typeof DebateCritiqueInvocationPayloadSchema>
              | z.infer<typeof DebateDefenseInvocationPayloadSchema>
              | z.infer<typeof DebateSynthesisInvocationPayloadSchema>
          ).callback(result.response);
        }
      } catch (err) {
        logInvocationFailure({
          correlationId: parsed.correlationId,
          invocation: 'Debate agent invocation',
          error: err,
          eventName,
          provider: parsed.provider,
          model: parsed.model,
          instanceId: parsed.instanceId,
        });
        // Debate callbacks don't have an error parameter — the Promise will
        // time out on the coordinator side if no callback is invoked.
        logger.error('Error handling debate event', err instanceof Error ? err : undefined, { eventName });
      }
    });
  }
}

export function registerDefaultWorkflowInvoker(instanceManager: InstanceManager): void {
  const manager = getWorkflowManager();

  const alreadyRegistered = manager.listenerCount('workflow:invoke-agent') > 0;
  if (alreadyRegistered) return;

  manager.on('workflow:invoke-agent', async (payload: unknown) => {
    const callback = getCallbackFromPayload<
      z.infer<typeof WorkflowAgentInvocationPayloadSchema>['callback']
    >(payload);
    let parsed: z.infer<typeof WorkflowAgentInvocationPayloadSchema>;
    try {
      parsed = parseInvocationPayload(
        WorkflowAgentInvocationPayloadSchema,
        payload,
        'workflow:invoke-agent',
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error('Workflow invocation payload rejected', error instanceof Error ? error : undefined);
      callback?.(`[Error: ${message}]`, 0);
      return;
    }

    try {
      // Find the instance associated with this workflow execution by scanning instanceExecutions
      let instance: ReturnType<InstanceManager['getInstance']> | undefined;
      if (parsed.executionId) {
        for (const inst of instanceManager.getAllInstances()) {
          const execution = manager.getExecutionByInstance(inst.id);
          if (execution?.id === parsed.executionId) {
            instance = inst;
            break;
          }
        }
      }

      const agentType = parsed.agentType;
      const systemPrompt = agentType
        ? `You are a ${agentType} agent. Complete the task described below thoroughly and accurately.`
        : undefined;
      const result = await invokeCliTextResponse({
        instanceManager,
        instanceId: instance?.id,
        jobId: parsed.executionId,
        payloadModel: parsed.model,
        systemPrompt,
        prompt: parsed.prompt,
        breakerKey: 'workflow-orchestration',
        routingPolicyKey: 'workflow',
        correlationId: parsed.correlationId,
        routingIntent: 'workflow',
      });
      parsed.callback(result.response, result.tokens);
    } catch (err) {
      const message = logInvocationFailure({
        correlationId: parsed.correlationId,
        invocation: 'Workflow agent invocation',
        error: err,
        instanceId: instanceManager
          .getAllInstances()
          .find((inst) => manager.getExecutionByInstance(inst.id)?.id === parsed.executionId)
          ?.id,
        model: parsed.model,
      });
      logger.error('Error handling workflow:invoke-agent', err instanceof Error ? err : undefined);
      // Workflow callbacks expect (response, tokens) — return error as response
      parsed.callback(`[Error: ${message}]`, 0);
    }
  });
}

// ─── Loop Mode invoker ─────────────────────────────────────────────────────

import {
  branchSelectErr,
  runVerifyInDir,
  commitWorktreeChanges,
  scoreCandidatesListwise,
} from './loop-branch-selector-helpers';
import * as pathLoop from 'path';
import { getLoopCoordinator } from './loop-coordinator';
import { getProviderQuotaService } from '../core/system/provider-quota-service';
import { registerLoopSafetyAdvisor } from './loop-safety-advisor';
import type { LoopChildInvocationError, LoopChildResult, LoopChildUsage } from './loop-coordinator';
import type { LoopResumeTrigger } from './loop-coordinator.types';
import { isTerminalLoopRuntimeState } from './loop-runtime-status';
import type { LoopErrorRecord, LoopProvider, LoopStatus } from '../../shared/types/loop.types';
import {
  buildObservedAttemptEvidence,
  createAttemptDeltaObserver,
} from './loop-attempt-observation';
import { defaultLoopContextConfig, LOOP_DEFAULT_MAX_TURNS_PER_ITERATION } from '../../shared/types/loop.types';
import { evaluateLoopContextDiscipline } from './loop-context-discipline-runtime';
import { attachInvocationActivity, boundActivityDetail, type LoopInvocationActivity, type LoopInvocationActivityKind } from './loop-invocation-activity';
import { observeLoopProviderRuntimeEvents } from './loop-provider-event-capture';
import {
  captureFileEvidence, createLoopInvocationCapture,
  createToolTimeoutWatchdogWidener,
  extractFinishReasonFromResponse,
} from './loop-invoker-capture';
import {
  runBranchSelect,
  pickCandidateProvider,
  type BranchCandidate,
  type BranchSelectDeps,
  type BranchSelectInput,
} from './loop-branch-select';
import { collectWorkspaceDiff } from './loop-diff';
import { DurableLoopMemoryStore } from './loop-memory';
import { maybeExternalizeLoopOutput } from './loop-output-externalize';
import { buildBranchCandidatePrompt } from './loop-branch-task-prompt';
import { getWorktreeManager } from '../workspace/git/worktree-manager';
import { loopExecutionCwd } from './loop-cwd';
import { watchBorrowedTurn } from './loop-borrowed-turn';
import {
  classifyIterationErrors,
  createPersistentLoopAdapter,
  enableAdapterResume,
  interruptLoopAdapter,
  parseTestCounts,
} from './default-loop-invoker-helpers';
export {
  classifyIterationErrors,
  parseTestCounts,
} from './default-loop-invoker-helpers';

/**
 * LF-5 — real branch-and-select I/O deps: isolate each candidate in a git
 * worktree, run a CLI turn there, verify it, then (on a winner) merge it back
 * and tear down every worktree. The pure orchestration/selection lives in
 * `runBranchSelect`/`selectWinner`; this is the thin runtime glue.
 */
export function buildLoopBranchSelectorDeps(instanceManager: InstanceManager): BranchSelectDeps {
  return {
    async fanout(input: BranchSelectInput): Promise<BranchCandidate[]> {
      if (!input.verifyCommand.trim()) {
        logger.info('Branch-select: no verify command — cannot rank candidates; skipping fan-out', {
          loopRunId: input.loopRunId,
        });
        return [];
      }
      const wm = getWorktreeManager();
      const candidates: BranchCandidate[] = [];
      for (let i = 0; i < input.exploration.fanout; i++) {
        const provider = pickCandidateProvider(input.provider, input.exploration.crossModel, i);
        let session: { id: string; worktreePath: string };
        try {
          session = await wm.createWorktree(
            `loop-branch-${input.loopRunId}`,
            `branch-select candidate ${i + 1} (${provider})`,
            // T37: branch-select candidates run the same verify as the loop,
            // so they need the same dependency provisioning.
            { repoRoot: input.workspaceCwd, taskType: 'feature' },
          );
        } catch (err) {
          logger.warn('Branch-select: createWorktree failed; skipping candidate', {
            loopRunId: input.loopRunId, index: i, error: branchSelectErr(err),
          });
          continue;
        }
        let response = '';
        // N3: the candidate's spend was already being computed and discarded.
        let costUsd: number | undefined;
        try {
          const result = await invokeCliTextResponse({
            instanceManager,
            workingDirectory: session.worktreePath,
            requestedProvider: provider,
            prompt: buildBranchCandidatePrompt({
              goal: input.goal,
              candidateIndex: i,
              candidateCount: input.exploration.fanout,
              verifyCommand: input.verifyCommand,
              taskPacket: input.taskPackets?.[i],
            }),
            breakerKey: `loop-branch:${provider}`,
            machineSessionTrialKey: input.loopRunId,
            correlationId: `${input.loopRunId}::branch::${i}`,
            jobId: input.loopRunId,
            copilotOrigin: 'loop',
            timeoutMs: input.iterationTimeoutMs,
            yoloMode: true,
            allowPartialOnTimeout: true,
            continueWhileActiveOnTimeout: true,
            autoAnswerInputRequired: true,
          });
          response = result.response;
          // Only when the provider actually reported one — an estimate recorded
          // as a measurement is worse than no figure.
          if (result.costKnown) costUsd = result.cost;
        } catch (err) {
          logger.warn('Branch-select: candidate invocation failed', {
            loopRunId: input.loopRunId, index: i, error: branchSelectErr(err),
          });
        }
        const verifyPassed = runVerifyInDir(input.verifyCommand, session.worktreePath, input.verifyTimeoutMs);
        let filesChanged = 0;
        let summary = response.slice(0, 800);
        try {
          // Capture the diff BEFORE committing (git diff HEAD shows the
          // still-uncommitted candidate edits + untracked files).
          const diff = collectWorkspaceDiff(session.worktreePath, { maxChars: 4000 });
          filesChanged = diff.changedFiles.length;
          summary = `${summary}\n--- diff ---\n${diff.diff.slice(0, 2000)}`;
        } catch { /* diff is best-effort */ }
        // Commit the candidate's edits onto its branch so the winner is mergeable.
        commitWorktreeChanges(session.worktreePath);
        candidates.push({
          id: session.id, provider, workdir: session.worktreePath,
          verifyPassed, filesChanged, summary,
          ...(costUsd === undefined ? {} : { costUsd }),
        });
      }
      return candidates;
    },

    async adopt(winner: BranchCandidate): Promise<void> {
      const result = await getWorktreeManager().mergeWorktree(winner.id, {
        strategy: 'auto',
        commitMessage: `loop branch-select: adopt candidate (${winner.provider})`,
        allowConflicts: false,
      });
      if (!result.success) {
        throw new Error(`worktree merge failed: ${result.error ?? 'unknown'}`);
      }
    },

    async cleanup(candidates: readonly BranchCandidate[]): Promise<void> {
      const wm = getWorktreeManager();
      for (const candidate of candidates) {
        try {
          await wm.abandonWorktree(candidate.id, 'branch-select cleanup');
        } catch (err) {
          logger.warn('Branch-select: abandonWorktree failed', { id: candidate.id, error: branchSelectErr(err) });
        }
      }
    },

    listwiseScore: (candidates, goal) => scoreCandidatesListwise(candidates, goal),
  };
}

/**
 * Wire `loop:invoke-iteration` to the existing CLI adapter pipeline. The
 * prompt is sent as a single user message; the response text is captured
 * along with token usage. File diffs are best-effort via git.
 *
 * Tool calls, result hashes, read paths, and finish metadata are captured from
 * adapter activity while the turn is live; they cannot be reconstructed later
 * from the sealed assistant text.
 */
export function registerDefaultLoopInvoker(instanceManager: InstanceManager): void {
  const coordinator = getLoopCoordinator();
  if (coordinator.listenerCount('loop:invoke-iteration') > 0) return;

  // claude2_todo #20: non-blocking post-iteration safety advisor. Guarded by
  // the same once-per-coordinator gate above so it isn't double-registered.
  registerLoopSafetyAdvisor(coordinator);

  // Per-loop persistent adapters for `contextStrategy: 'same-session'`. The
  // map is keyed by loopRunId; entries are torn down when the coordinator
  // emits a terminal `loop:state-changed` for the matching run.
  const persistentLoopAdapters = new Map<string, unknown>();
  const persistentLoopAdapterModels = new Map<string, string | undefined>();
  const activeLoopAdapters = new Map<string, Set<unknown>>();
  // Borrowed adapters belong to their chat instance. Track them only for the
  // timeout interrupt; terminal loop cleanup must never terminate them.
  const borrowedLoopAdapters = new Map<string, Set<unknown>>();
  // LF-1: cumulative same-session tokens per loop, used to decide when to
  // recycle the persistent adapter to a fresh session (context discipline).
  const loopContextTokens = new Map<string, number>();
  const loopContextIterations = new Map<string, number>();
  // WS4: loops already told (once) that occupancy is unavailable, so the
  // unknown-observation diagnostic stays bounded instead of firing per iteration.
  const loopOccupancyUnavailableNotified = new Set<string>();
  const loopBorrowedChat = new Set<string>(); // loops that ran inside the person's chat session (T13.1)

  const terminateTrackedAdapter = createTrackedAdapterTerminator(terminateCliAdapter);

  const trackAdapter = (
    adaptersByLoop: Map<string, Set<unknown>>,
    loopRunId: string,
    adapter: unknown,
  ): (() => void) => {
    const set = adaptersByLoop.get(loopRunId) ?? new Set<unknown>();
    set.add(adapter);
    adaptersByLoop.set(loopRunId, set);
    return () => {
      const current = adaptersByLoop.get(loopRunId);
      if (!current) return;
      current.delete(adapter);
      if (current.size === 0) adaptersByLoop.delete(loopRunId);
    };
  };

  // LF-1: recycle a loop's persistent same-session adapter to a fresh session.
  // Terminates the current adapter, drops it from both tracking maps, and zeroes
  // the cumulative-token counter so the NEXT iteration creates a fresh adapter.
  // Durable disk state (STAGE/NOTES/ITERATION_LOG/plan + the goal persisted each
  // iteration) re-anchors the fresh session. terminateTrackedAdapter shares one
  // in-flight teardown between concurrent callers.
  const recyclePersistentLoopAdapter = async (loopRunId: string): Promise<void> => {
    const adapter = persistentLoopAdapters.get(loopRunId);
    persistentLoopAdapters.delete(loopRunId);
    persistentLoopAdapterModels.delete(loopRunId);
    loopContextTokens.delete(loopRunId);
    loopContextIterations.delete(loopRunId);
    if (adapter) {
      const set = activeLoopAdapters.get(loopRunId);
      if (set) {
        set.delete(adapter);
        if (set.size === 0) activeLoopAdapters.delete(loopRunId);
      }
      try {
        await terminateTrackedAdapter(adapter, true);
      } catch (err) {
        logger.warn('LF-1 context recycle: adapter teardown failed', {
          loopRunId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  };

  const isTerminalLoopState = (state: { status?: LoopStatus; endedAt?: number | null } | undefined): boolean =>
    state?.status !== undefined && isTerminalLoopRuntimeState({ status: state.status, endedAt: state.endedAt ?? null });

  // FU-8: cleanup function that tears down every adapter we own for a
  // given loop. Two callers may invoke this concurrently (the awaitable
  // hook AND the `loop:state-changed` listener — see comment below). We
  // dedupe via `inFlightCleanups` so the second caller observes the
  // first caller's promise instead of running a separate (now-empty)
  // pass. Without the dedupe, the hook's promise would resolve
  // instantly (the listener already drained the maps) and `cancelLoop`'s
  // `awaitTerminalCleanup` would return before the actual CLI children
  // are torn down — the exact behaviour FU-8 exists to prevent.
  const inFlightCleanups = new Map<string, Promise<void>>();
  const loopEnds = createLoopEndTracker();
  const cleanupLoopAdapters = (loopRunId: string): Promise<void> => {
    loopEnds.end(loopRunId);
    const existing = inFlightCleanups.get(loopRunId);
    if (existing) return existing;
    const adapters = new Set<unknown>(activeLoopAdapters.get(loopRunId) ?? []);
    const persistentAdapter = persistentLoopAdapters.get(loopRunId);
    if (persistentAdapter) adapters.add(persistentAdapter);
    activeLoopAdapters.delete(loopRunId);
    borrowedLoopAdapters.delete(loopRunId);
    persistentLoopAdapters.delete(loopRunId);
    persistentLoopAdapterModels.delete(loopRunId);
    loopContextTokens.delete(loopRunId); // LF-1: drop cumulative-token tracking.
    loopContextIterations.delete(loopRunId);
    loopOccupancyUnavailableNotified.delete(loopRunId); // WS4: reset the bounded diagnostic.
    loopBorrowedChat.delete(loopRunId);
    getLoopAccountFailover().clear(loopRunId);
    if (adapters.size === 0) return Promise.resolve();
    const promise = Promise.allSettled(
      [...adapters].map(async (adapter) => {
        try {
          await terminateTrackedAdapter(adapter, false);
        } catch (err) {
          logger.warn('Loop adapter teardown failed', {
            loopRunId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }),
    ).then(() => undefined);
    inFlightCleanups.set(loopRunId, promise);
    void promise.finally(() => {
      if (inFlightCleanups.get(loopRunId) === promise) {
        inFlightCleanups.delete(loopRunId);
      }
    });
    return promise;
  };
  // FU-8: prefer the awaitable hook (lets cancelLoop / app-shutdown
  // wait for real CLI teardown). Older test harnesses construct a plain
  // EventEmitter as the coordinator stub, so guard the call.
  const setHook = (coordinator as { setAdapterCleanupHook?: (h: typeof cleanupLoopAdapters) => void })
    .setAdapterCleanupHook;
  if (typeof setHook === 'function') {
    setHook.call(coordinator, cleanupLoopAdapters);
  }
  coordinator.on('loop:iteration-timeout', (data: unknown) => {
    const payload = data as { loopRunId?: string };
    if (!payload?.loopRunId) return;
    const live = new Set<unknown>(activeLoopAdapters.get(payload.loopRunId) ?? []);
    const persistent = persistentLoopAdapters.get(payload.loopRunId);
    if (persistent) live.add(persistent);
    for (const borrowed of borrowedLoopAdapters.get(payload.loopRunId) ?? []) live.add(borrowed);
    for (const adapter of live) interruptLoopAdapter(adapter);
  });
  coordinator.on('loop:pause-for-restart', (data: unknown) => {
    const { loopRunId } = data as { loopRunId: string };
    const live = new Set<unknown>(activeLoopAdapters.get(loopRunId) ?? []);
    const persistent = persistentLoopAdapters.get(loopRunId);
    if (persistent) live.add(persistent);
    for (const borrowed of borrowedLoopAdapters.get(loopRunId) ?? []) live.add(borrowed);
    for (const adapter of live) interruptLoopAdapter(adapter);
  });
  // Defense-in-depth: also clean up on any terminal state-change. Catches
  // exotic paths that bypass `terminate()` directly (test mocks emitting
  // state-changed without invoking the hook). `cleanupLoopAdapters` is
  // idempotent: if a cleanup is already in flight for the loop, this
  // call observes the same promise.
  coordinator.on('loop:state-changed', (data: unknown) => {
    const payload = data as { loopRunId: string; state?: { status?: LoopStatus; chatId?: string; endedAt?: number | null } };
    if (!isTerminalLoopState(payload?.state)) return;
    // Clear quota-park waitReason when the loop terminates.
    const chatId = payload?.state?.chatId;
    if (chatId) {
      instanceManager.queueInstanceUpdate(chatId, { waitReason: null });
    }
    void cleanupLoopAdapters(payload.loopRunId);
  });

  // D7: Surface quota-park as a machine-readable waitReason on the chat instance
  // so the renderer can show "Provider limit — resumes in Xm" with a countdown.
  coordinator.on('loop:provider-limit', (data: unknown) => {
    const ev = data as { loopRunId?: string; resumeAt: number | null; willResume?: boolean };
    if (!ev?.loopRunId) return;
    // getLoop() returns the live LoopState; it's the only way to resolve chatId from loopRunId here.
    const loopState = (coordinator as { getLoop?: (id: string) => { chatId?: string; config?: { provider?: string } } | undefined }).getLoop?.(ev.loopRunId);
    const chatId = loopState?.chatId;
    const provider = loopState?.config?.provider ?? 'unknown';
    if (!chatId) return;
    if (ev.willResume && typeof ev.resumeAt === 'number') {
      instanceManager.queueInstanceUpdate(chatId, {
        waitReason: { kind: 'quota-park', provider, resumeAt: ev.resumeAt },
      });
    } else {
      // Not resuming (terminated) — clear the waitReason.
      instanceManager.queueInstanceUpdate(chatId, { waitReason: null });
    }
  });

  // T13.1: a loop that will sleep past its cache lifetime starts its next iteration in a fresh session.
  registerLoopSleepContext({
    coordinator: coordinator as unknown as LoopSleepCoordinator,
    getPersistentAdapter: (loopRunId) => persistentLoopAdapters.get(loopRunId),
    isBorrowedChat: (loopRunId) => loopBorrowedChat.has(loopRunId),
  });

  // LF-5: wire the real branch-and-select runtime fan-out (worktree-isolated
  // candidates + verify + merge-winner). Opt-in via `LoopConfig.exploration`;
  // the coordinator only invokes it on a CRITICAL when enabled + a cost cap is
  // set, so the default config remains a no-op. Guarded for test stubs.
  const setBranchSelector = (coordinator as {
    setBranchSelector?: (s: (i: BranchSelectInput) => Promise<unknown>) => void;
  }).setBranchSelector;
  if (typeof setBranchSelector === 'function') {
    const deps = buildLoopBranchSelectorDeps(instanceManager);
    setBranchSelector.call(coordinator, (input: BranchSelectInput) => runBranchSelect(input, deps));
  }

  // LF-6: wire durable, cross-restart loop memory under the app's userData dir.
  // Falls back to the in-memory default when electron's app path is unavailable
  // (headless/test). Best-effort — never blocks invoker registration.
  const setLoopMemoryStore = (coordinator as {
    setLoopMemoryStore?: (s: DurableLoopMemoryStore) => void;
  }).setLoopMemoryStore;
  if (typeof setLoopMemoryStore === 'function') {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const electron = require('electron') as { app?: { getPath?: (n: string) => string } };
      const userData = electron?.app?.getPath?.('userData');
      if (userData) {
        setLoopMemoryStore.call(coordinator, new DurableLoopMemoryStore(pathLoop.join(userData, 'loop-learnings.json')));
        logger.info('Wired durable loop memory', { path: pathLoop.join(userData, 'loop-learnings.json') });
      }
    } catch (err) {
      logger.info('Durable loop memory unavailable; using in-memory default', { error: branchSelectErr(err) });
    }
  }

  // Usage-aware throttling: feed the loop the live provider quota snapshot so
  // its pre-iteration pre-flight can park before spilling into paid overage.
  // Guarded for test stubs (plain EventEmitter coordinators).
  const setQuotaSnapshotProvider = (coordinator as {
    setQuotaSnapshotProvider?: (fn: (provider: ProviderId, accountProfileId?: string | null) => unknown) => void;
  }).setQuotaSnapshotProvider;
  if (typeof setQuotaSnapshotProvider === 'function') {
    setQuotaSnapshotProvider.call(coordinator, (provider, accountProfileId) =>
      getProviderQuotaService().getSnapshot(provider, accountProfileId),
    );
  }

  // LT-1244: a loop that borrows its chat's live Claude session runs that session's model.
  setLoopLiveChatModelReader((chatId) => {
    const instance = instanceManager.getInstance(chatId);
    return instance?.provider === 'claude' && instanceManager.getAdapter(chatId) && typeof instance.currentModel === 'string'
      ? instance.currentModel : null;
  });

  const setQuotaSnapshotRefresher = (coordinator as {
    setQuotaSnapshotRefresher?: (fn: (provider: ProviderId, accountProfileId?: string | null) => Promise<ProviderQuotaSnapshot | null>) => void;
  }).setQuotaSnapshotRefresher;
  if (typeof setQuotaSnapshotRefresher === 'function') {
    setQuotaSnapshotRefresher.call(coordinator, (provider, accountProfileId) =>
      getProviderQuotaService().refresh(provider, accountProfileId),
    );
  }

  // The overage guard has no natural expiry, so it needs an off switch. Read
  // lazily so a toggle applies to a running loop's next iteration.
  const setAllowOverage = (coordinator as { setAllowOverage?: (v: boolean | (() => boolean)) => void }).setAllowOverage;
  setAllowOverage?.call(coordinator, () => getSettingsManager().getAll().loopAllowProviderOverage === true);

  const setProviderLimitLedger = (coordinator as {
    setProviderLimitLedger?: (ledger: ReturnType<typeof getProviderLimitLedgerPort>) => void;
  }).setProviderLimitLedger;
  if (typeof setProviderLimitLedger === 'function') {
    setProviderLimitLedger.call(coordinator, getProviderLimitLedgerPort());
  }

  const setProviderLimitResumeScheduler = (coordinator as {
    setProviderLimitResumeScheduler?: (fn: (request: ProviderLimitResumeRequest) => (() => void) | void) => void;
    resumeLoop?: (loopRunId: string) => boolean;
  }).setProviderLimitResumeScheduler;
  if (typeof setProviderLimitResumeScheduler === 'function') {
    setProviderLimitResumeScheduler.call(coordinator, (request: ProviderLimitResumeRequest) =>
      scheduleProviderLimitResume({ request, resumeLoop: (loopRunId) => {
        const resume = (coordinator as { resumeLoop?: (id: string, trigger: LoopResumeTrigger) => boolean }).resumeLoop;
        return typeof resume === 'function' ? resume.call(coordinator, loopRunId, 'limit-wake') : false;
      } }),
    );
  }

  coordinator.on('loop:invoke-iteration', async (payload: unknown) => {
    interface Payload {
      correlationId: string;
      loopRunId: string;
      chatId: string;
      provider: LoopProvider;
      model?: string;
      workspaceCwd: string;
      /** P2: per-session worktree path; falls back to workspaceCwd when absent. */
      executionCwd?: string;
      stage: string;
      seq: number;
      prompt: string;
      /** T2: goal-bearing prompt for model routing when `prompt` omitted the goal. */
      routingPrompt?: string;
      config: Partial<LoopConfig>;
      callback: (result: LoopChildResult | LoopChildInvocationError) => void;
      // Forwarded from LoopConfig — overrides the invoker's defaults.
      iterationTimeoutMs?: number;
      streamIdleTimeoutMs?: number;
      /** B6: provider/model context window learned from an overflow response. */
      contextWindowTokens?: number;
      loopControlEnv?: Record<string, string>;
      // LF-4 RPI: recycle the same-session adapter before this iteration runs.
      forceContextReset?: boolean;
      /** D2 (#6): cap wrap-up runs this iteration with tools disabled (optional; default off). */
      disableTools?: boolean;
      /** Stable key assigned by the loop coordinator for this exact iteration. */
      idempotencyKey: string;
    }
    const p = payload as Payload;
    if (!p?.callback || typeof p.callback !== 'function') {
      logger.warn('loop:invoke-iteration payload missing callback');
      return;
    }
    const loopEnded = loopEnds.watch(p.loopRunId);
    try { assertLoopExecutionAuthority({ ...p.config, provider: p.provider }); }
    catch (error) { p.callback({ error: (error as Error).message }); return; }
    const workspaceDir = loopExecutionCwd(p);
    const capture = createLoopInvocationCapture({
      workspaceDir,
      rwLocksEnabled: p.config?.phase4?.toolRwLocks?.enabled === true,
    });
    const loopIterationTimeoutMs = p.iterationTimeoutMs ?? 30 * 60 * 1000;
    const loopActiveTimeoutMs = p.streamIdleTimeoutMs ?? LOOP_DEFAULT_ACTIVE_TIMEOUT_MS;
    // FU-1: when we see meaningful activity from the adapter's event
    // stream (tool use, assistant tokens, input_required), nudge the
    // adapter's stream-idle watchdog so it doesn't fire while the child
    // is demonstrably working. The watchdog already resets on stdout
    // (and now stderr + heartbeat per FU-1 in base-cli-adapter), but
    // these higher-level events catch cases where progress is reported
    // over non-stdout channels (e.g. JSON-RPC notifications) parsed by
    // the adapter without re-emitting raw stdout.
    let activeAdapterRef: CliAdapter | null = null;
    const meaningfulKinds = new Set<LoopInvocationActivityKind>([
      'spawned',
      'tool_use',
      'tool_result',
      'assistant',
      'input_required',
      'heartbeat',
      'complete',
    ]);
    const nudgeAdapterIdle = (): void => {
      const a = activeAdapterRef as { noteActivity?: () => void } | null;
      if (a && typeof a.noteActivity === 'function') a.noteActivity();
    };
    // E2 (#12): widen the adapter's stream-idle kill threshold to cover an
    // in-flight tool call's own declared timeout (e.g. a 20-minute Bash
    // build), reverting once that call settles. Composes with host-load
    // scaling — setStreamIdleTimeoutMs only changes the base the adapter
    // later multiplies by SystemLoadMonitor's multiplier.
    const toolTimeoutWidener = createToolTimeoutWatchdogWidener({
      baseTimeoutMs: loopActiveTimeoutMs,
      applyTimeoutMs: (timeoutMs) => {
        const setter = (activeAdapterRef as { setStreamIdleTimeoutMs?: (ms: number) => void } | null)
          ?.setStreamIdleTimeoutMs;
        if (typeof setter === 'function') setter.call(activeAdapterRef, timeoutMs);
      },
    });
    const emitActivity = (activity: LoopInvocationActivity) => {
      if (meaningfulKinds.has(activity.kind)) nudgeAdapterIdle();
      if (activity.kind === 'tool_use') toolTimeoutWidener.onToolUse(activity);
      else if (activity.kind === 'tool_result') toolTimeoutWidener.onToolResult(activity);
      else if (activity.kind === 'complete' || activity.kind === 'error') toolTimeoutWidener.onIterationSettled();
      capture.recordActivity(activity);
      coordinator.emit('loop:activity', {
        loopRunId: p.loopRunId,
        seq: p.seq,
        stage: p.stage,
        timestamp: Date.now(),
        ...activity,
        // LT-021: `tool_use`/`tool_result` now actually reach the renderer, and
        // their `detail` carries the raw tool input/result — a 300 KB Write or a
        // large Read would otherwise be copied to the renderer and to every
        // connected thin/mobile client, per event. `message` is already capped
        // upstream; `detail` was not, because it never crossed IPC before.
        ...(activity.detail ? { detail: boundActivityDetail(activity.detail) } : {}),
      });
    };
    emitActivity({
      kind: 'status',
      message: `Iteration ${p.seq + 1} starting in ${workspaceDir}`,
      detail: { provider: p.provider, contextStrategy: p.config?.contextStrategy ?? 'same-session' },
    });
    // Agentic-turn backstop: `null` disables, `undefined` falls back to the
    // default. Bounds runaway single iterations (observed: one iteration at
    // 7.24M tokens) that the wall-clock/iteration caps cannot catch.
    const loopMaxTurns = p.config?.maxTurnsPerIteration === null
      ? undefined
      : p.config?.maxTurnsPerIteration ?? LOOP_DEFAULT_MAX_TURNS_PER_ITERATION;

    const contextStrategy = p.config?.contextStrategy ?? 'same-session';
    const sameSession = contextStrategy === 'same-session';

    // Priority 1 of the adapter-selection ladder (see loop-adapter-borrow.ts):
    // borrow the parent instance's live adapter, and take the LT-020 loan on
    // the same tick. Priorities 2 (persistent loop adapter) and 3 (fresh child)
    // are handled below and inside invokeCliTextResponse respectively.
    const borrow = await decideAdapterBorrow(hasPinnedLoopExecution(p.config) ? {} : instanceManager, {
      chatId: p.chatId,
      loopRunId: p.loopRunId,
      provider: p.provider,
      model: p.model,
      workspaceCwd: p.workspaceCwd,
      executionCwd: p.executionCwd,
      contextStrategy,
    });
    const { borrowedFromInstance, adapterLoan, liveInstance } = borrow;
    if (borrowedFromInstance) loopBorrowedChat.add(p.loopRunId);
    const borrowedTurn = borrowedFromInstance ? watchBorrowedTurn(instanceManager, coordinator, p) : null;
    // Reassigned below by the persistent-adapter and context-reset paths.
    let reusedAdapter = borrow.reusedAdapter;
    // Everything from here to the invocation's `finally` is covered by the loan.
    try {

    // LF-4 RPI: a PLAN→IMPLEMENT context reset recycles the persistent adapter
    // first, so the IMPLEMENT iteration starts from a fresh session anchored on
    // the finalized plan (durable disk state) rather than the planning chatter.
    // Also used by degraded-iteration retries. Tracked so B5a rehydration can
    // fire via `childResult.contextCompacted` after the iteration seals.
    let oneShotContextReset = false;
    if (sameSession) getLoopAccountFailover().registerRecycler(p.loopRunId, () => recyclePersistentLoopAdapter(p.loopRunId));
    if (sameSession && p.forceContextReset && persistentLoopAdapters.has(p.loopRunId)) {
      await recyclePersistentLoopAdapter(p.loopRunId);
      oneShotContextReset = true;
      emitActivity({ kind: 'status', message: 'Started this round with a clean context' });
    }
    if (!reusedAdapter && sameSession) {
      const persistentCliType = await resolveCliType(
        p.provider as Parameters<typeof resolveCliType>[0],
        getSettingsManager().getAll().defaultCli,
      );
      const persistentModel = resolveModelForInvocation({
        cliType: persistentCliType,
        requestedProvider: p.provider,
        payloadModel: p.model,
        prompt: p.prompt,
        routingIntent: 'loop',
        // Must match the fresh-child path below, or a same-session loop would
        // resolve a different model than an otherwise-identical fresh-child one.
        routingPolicyKey: 'loop',
      });
      const existing = persistentLoopAdapters.get(p.loopRunId);
      if (existing) {
        const existingModel = persistentLoopAdapterModels.get(p.loopRunId);
        if (!loopAdapterHonorsAuthority(existing, p.config ?? {}) || !canReuseLoopAdapter(p.loopRunId, existing, persistentCliType, persistentModel, persistentLoopAdapterModels)) {
          await recyclePersistentLoopAdapter(p.loopRunId);
          oneShotContextReset = true;
          emitActivity({
            kind: 'status',
            message: `Context reset for model switch (${existingModel ?? 'default'} → ${persistentModel ?? 'default'})`,
            detail: { previousModel: existingModel, nextModel: persistentModel },
          });
        } else {
          reusedAdapter = existing;
        }
      }
      if (!reusedAdapter) {
        // Create once and reuse across iterations, with the same model routing
        // and explicit ownership metadata as a fresh child.
        reusedAdapter = await createPersistentLoopAdapter({
          executionConfig: p.config,
          provider: p.provider,
          model: persistentModel,
          workingDirectory: loopExecutionCwd(p),
          timeoutMs: loopIterationTimeoutMs,
          streamIdleTimeoutMs: loopActiveTimeoutMs,
          maxTurns: loopMaxTurns,
          env: p.loopControlEnv,
          trialKey: p.loopRunId,
          jobId: p.loopRunId,
          instanceId: p.chatId,
        }).catch((err: unknown) => {
          logger.warn('Failed to create same-session loop adapter, falling back to fresh-child', {
            loopRunId: p.loopRunId,
            error: err instanceof Error ? err.message : String(err),
          });
          return undefined;
        });
        if (reusedAdapter && loopEnded()) {
          await terminateTrackedAdapter(reusedAdapter, false); // cancelled while it was being created; the invocation below refuses to run
        } else if (reusedAdapter) {
          persistentLoopAdapters.set(p.loopRunId, reusedAdapter);
          persistentLoopAdapterModels.set(p.loopRunId, getLoopAdapterInvocation(reusedAdapter)?.model);
        }
      }
    }

    // WS5: capture the before-snapshot OUTSIDE the try so the error path can
    // still observe the workspace delta (when isolation is active this is the
    // worktree, not the repo root). Observer failure ⇒ `unknown` evidence.
    const attemptObserver = createAttemptDeltaObserver(workspaceDir);
    try {
      const result = await invokeCliTextResponse({
        instanceManager,
        executionConfig: p.config,
        // Borrowed adapters inherit the instance's defaults and transcript.
        // Fresh children receive their owning chat separately below.
        instanceId: borrowedFromInstance ? p.chatId : undefined,
        // Use the loop's worktree when isolated, otherwise its workspace root.
        workingDirectory: loopExecutionCwd(p),
        requestedProvider: p.provider,
        payloadModel: p.model,
        // Opt this (Loop Mode) call into cost-tiered routing. Routing only
        // actually fires when the router is enabled and no explicit model was
        // requested; otherwise the strong default is used as before.
        routingIntent: 'loop',
        routingPolicyKey: 'loop',
        machineSessionTrialKey: p.loopRunId,
        jobId: p.loopRunId,
        ownerInstanceId: p.chatId,
        systemPrompt: undefined,
        prompt: p.prompt,
        routingPrompt: p.routingPrompt ?? p.prompt,
        breakerKey: `loop-orchestration:${p.provider}`,
        correlationId: p.correlationId,
        // Wall-clock checkpoint per iteration — generous by default so
        // legitimate long work (deep thinking, many tool calls, file edits)
        // isn't killed. If the child is still producing output near the
        // checkpoint, the adapter keeps waiting until it goes quiet past the
        // stream-idle threshold.
        timeoutMs: loopIterationTimeoutMs,
        streamIdleTimeoutMs: loopActiveTimeoutMs,
        maxTurns: loopMaxTurns,
        yoloMode: true,
        allowPartialOnTimeout: true,
        continueWhileActiveOnTimeout: true,
        activeTimeoutMs: loopActiveTimeoutMs,
        autoAnswerInputRequired: true,
        disableTools: p.disableTools === true,
        env: p.loopControlEnv,
        reusedAdapter,
        loopEnded,
        activity: emitActivity,
        // Track + clean up adapters the loop owns. The instance's adapter is
        // borrowed (the instance owns its own lifecycle) so we skip both hooks
        // — otherwise the loop's terminal-state listener would terminate the
        // user's session CLI when the loop ends.
        onAdapterReady: borrowedFromInstance
          ? (adapter) => {
              activeAdapterRef = adapter;
              const stopTracking = trackAdapter(borrowedLoopAdapters, p.loopRunId, adapter);
              return () => {
                activeAdapterRef = null;
                stopTracking();
              };
            }
          : (adapter, resolvedModel, cliType) => {
              activeAdapterRef = adapter;
              noteLoopAdapterAccountScope(p.loopRunId, adapter, cliType, resolvedModel,
                sameSession ? persistentLoopAdapterModels : undefined);
              const stopTracking = trackAdapter(activeLoopAdapters, p.loopRunId, adapter);
              const stopEventCapture = observeLoopProviderRuntimeEvents({
                adapter,
                instanceManager,
                instanceId: p.chatId,
                provider: p.provider,
              });
              return () => {
                stopEventCapture();
                activeAdapterRef = null;
                stopTracking();
              };
            },
        cleanupAdapter: borrowedFromInstance
          ? undefined
          : (adapter, graceful) => terminateTrackedAdapter(adapter, graceful, true),
        // A same-session adapter outlives its turn; if its loop ended or recycled it mid-turn, stop it now.
        reapReusedAdapter: borrowedFromInstance ? undefined : (adapter) => loopEnded() || shouldReapPersistent(persistentLoopAdapters.get(p.loopRunId), adapter),
      });
      if (sameSession && reusedAdapter) {
        enableAdapterResume(reusedAdapter);
      }

      const workspaceObservation = attemptObserver.observe();
      const filesChanged = workspaceObservation.changes;
      logger.info('Loop workspace observation completed', {
        loopRunId: p.loopRunId,
        seq: p.seq,
        coverage: workspaceObservation.coverage,
        sources: workspaceObservation.sources,
        changedPathCount: filesChanged.length,
        ...(workspaceObservation.reason ? { limitation: workspaceObservation.reason } : {}),
      });
      // FU-5: derive structured signals from the actual iteration output.
      // testPassCount/testFailCount feeds the D / D-prime signals;
      // errors feeds the E signal; toolCalls (collected via the activity
      // stream above) feeds G.
      // Parse structured signals from the FULL response first (so test-count /
      // error detection never miss content elided by externalization below).
      const { pass: testPassCount, fail: testFailCount } = parseTestCounts(result.response);
      const captureSnapshot = capture.finalize({ finishReason: result.finishReason });
      const toolRwLockConflicts = captureSnapshot.toolRwLockConflicts;
      const errors: LoopErrorRecord[] = [
        ...classifyIterationErrors(result.response),
        ...toolRwLockConflicts,
      ];
      // LF-1: when `clearToolResults` is enabled, offload an oversized full
      // response to the output cache (retrievable) and keep a compact
      // head+tail preview as the retained output — bounds peak memory + what
      // the loop persists/re-surfaces on chatty iterations. Completion markers
      // (the agent appends <promise>DONE</promise> at the END) survive in the
      // preserved tail. Best-effort; never blocks the loop.
      const ctxCompaction = p.config?.context?.compaction ?? defaultLoopContextConfig().compaction;
      const externalizeOptions = buildLoopOutputEvidenceOptions({
        provider: p.provider,
        loopRunId: p.loopRunId,
        seq: p.seq,
        idempotencyKey: p.idempotencyKey,
        delegateInspectionHint: p.config?.exploration?.enabled === true,
        instance: liveInstance,
      });
      const retainedOutput = await maybeExternalizeLoopOutput(
        result.response,
        ctxCompaction.clearToolResults,
        externalizeOptions,
      );
      const outputWithSafetyFailure = toolRwLockConflicts.length > 0
        ? [
            retainedOutput,
            '',
            '[phase4.toolRwLocks] Safety violation: overlapping write tool calls were observed. ' +
              'This iteration is failed closed to prevent silently accepting concurrent writes.',
          ].join('\n').trim()
        : retainedOutput;
      const threadCaps = snapshotLoopThreadCaps(activeAdapterRef ?? reusedAdapter, result.model);
      const childResult: LoopChildResult = {
        childInstanceId: null,
        output: outputWithSafetyFailure,
        tokens: result.tokens,
        ...(result.costKnown ? { costUsd: result.cost } : {}),
        // Carry the usage breakdown + model so the coordinator can price this
        // iteration with computeTokenCost when the provider reports no cost,
        // instead of the old flat $15/Mtok estimate over a cache-inclusive
        // token total.
        ...(result.usage ? { usage: result.usage } : {}),
        ...(result.model ? { model: result.model } : {}),
        filesChanged,
        ...captureFileEvidence(captureSnapshot),
        toolCalls: captureSnapshot.toolCalls,
        errors,
        testPassCount,
        testFailCount,
        ...(captureSnapshot.finishReason ? { finishReason: captureSnapshot.finishReason } : {}),
        unresolvedToolCalls: captureSnapshot.unresolvedToolCalls,
        exitedCleanly: toolRwLockConflicts.length === 0,
        ...(result.degradedReason ? { degradedReason: result.degradedReason } : {}),
        ...(result.providerQuotaExhausted ? { providerQuotaExhausted: true } : {}),
        // When the chat's live adapter is borrowed, the iteration's assistant
        // stream already flowed into the instance transcript as a normal turn,
        // so the iteration→ledger write must skip it to avoid a duplicate. The
        // forked-session path (fresh / persistent / non-borrowable provider)
        // produces no transcript turn and is written into the canonical thread.
        transcriptBound: borrowedFromInstance,
        // WS5: structured attempt evidence — the observed workspace effect
        // decides whether a degraded attempt may ever be replayed.
        attemptEvidence: buildObservedAttemptEvidence({
          outcome: result.degradedReason ? 'degraded' : 'completed',
          outputOrError: outputWithSafetyFailure,
          observation: workspaceObservation,
          providerThreadReusable: Boolean(sameSession && reusedAdapter),
          reason: result.degradedReason ?? attemptObserver.failureNote(),
        }),
        ...(threadCaps ? { threadCaps } : {}),
        ...loopCacheLifetimeFields(activeAdapterRef ?? reusedAdapter),
      };

      // LF-1: context discipline for the loop's OWN persistent same-session
      // adapter. Borrowed instance adapters are skipped — the instance owns its
      // compaction lifecycle and must never be recycled here. Accumulate
      // same-session tokens; when utilization crosses the configured reset
      // threshold, recycle to a fresh session so the NEXT iteration starts
      // clean (durable disk state re-anchors it).
      if (sameSession && !borrowedFromInstance && persistentLoopAdapters.has(p.loopRunId)) {
        const ctxCfg = p.config?.context?.compaction ?? defaultLoopContextConfig().compaction;
        const cumulative = (loopContextTokens.get(p.loopRunId) ?? 0) + (result.tokens || 0);
        loopContextTokens.set(p.loopRunId, cumulative);
        const iterationsSinceRecycle = (loopContextIterations.get(p.loopRunId) ?? 0) + 1;
        loopContextIterations.set(p.loopRunId, iterationsSinceRecycle);
        const { decision, notifyUnavailable, observation } = evaluateLoopContextDiscipline({
          adapter: persistentLoopAdapters.get(p.loopRunId),
          enabled: ctxCfg.enabled,
          resetAtUtilization: ctxCfg.resetAtUtilization,
          cumulativeTokens: cumulative,
          ...(typeof p.contextWindowTokens === 'number' ? { calibratedWindowTokens: p.contextWindowTokens } : {}),
          alreadyNotifiedUnavailable: loopOccupancyUnavailableNotified.has(p.loopRunId),
          iterationsSinceRecycle,
        });
        if (observation.status === 'known' && observation.windowTrusted !== false
          && Number.isFinite(observation.used) && observation.used > 0
          && Number.isFinite(observation.total) && observation.total > 0) {
          childResult.contextOccupancy = { used: observation.used, total: observation.total };
        }
        if (notifyUnavailable) {
          loopOccupancyUnavailableNotified.add(p.loopRunId);
          emitActivity({
            kind: 'status',
            message: `Context recycling inactive: ${decision.reason}`,
            detail: { loopRunId: p.loopRunId },
          });
        }
        if (decision.recycle) {
          await recyclePersistentLoopAdapter(p.loopRunId);
          childResult.contextCompacted = {
            previousUtilization: decision.utilization,
            newUtilization: 0,
            reason: decision.reason,
          };
          emitActivity({
            kind: 'status',
            message: `Context recycled to a fresh session (${decision.reason})`,
            detail: { previousUtilization: decision.utilization },
          });
        }
      }

      // B5a: one-shot resets (PLAN→IMPLEMENT, degraded retry) recycle at the
      // start of the iteration but do not cross the LF-1 utilization threshold.
      // Mark contextCompacted so the survival manager re-injects plan/ledger/files.
      if (oneShotContextReset && !childResult.contextCompacted) {
        childResult.contextCompacted = {
          previousUtilization: 0,
          newUtilization: 0,
          reason: 'one-shot context reset (fresh session)',
        };
      }

      // D6: If borrowing the parent instance and it was interrupted mid-iteration
      // by the user (not a normal completion), pause the loop rather than treating
      // the incomplete output as a degraded iteration and retrying.
      if (borrowedFromInstance) {
        const chatInstance = instanceManager.getInstance(p.chatId);
        const chatStatus = chatInstance?.status;
        const wasInterrupted = chatStatus === 'idle' && chatInstance?.lastTurnOutcome === 'interrupted';
        const isInterrupting = chatStatus === 'interrupting' || chatStatus === 'interrupt-escalating';
        if (borrowedTurn?.stoppedByPerson() || wasInterrupted || isInterrupting) {
          logger.info('Loop iteration completed via user interrupt on parent instance — pausing loop', {
            loopRunId: p.loopRunId,
            chatId: p.chatId,
            chatStatus,
          });
          // Signal the loop coordinator that this was a user-requested pause, not
          // a degraded iteration. Calling cancelLoop pauses it cleanly.
          const pauseLoop = (coordinator as { pauseLoop?: (id: string) => boolean }).pauseLoop;
          if (typeof pauseLoop === 'function') {
            pauseLoop.call(coordinator, p.loopRunId);
          }
          p.callback({ error: 'instance-interrupted' });
          return;
        }
      }
      p.callback(childResult);
    } catch (err) {
      const failure = buildLoopInvocationErrorPayload({
        correlationId: p.correlationId,
        invocation: 'Loop iteration invocation',
        error: err,
        provider: p.provider,
        model: p.model,
      });
      // WS5: even a thrown/timed-out attempt reports its observed workspace
      // effect. Observer failure yields `unknown` — never `none-observed`.
      failure.attemptEvidence = buildObservedAttemptEvidence({
        outcome: 'failed',
        outputOrError: failure.error,
        observation: attemptObserver.observe(),
        providerThreadReusable: Boolean(sameSession && reusedAdapter),
        reason: attemptObserver.failureNote(),
      });
      // D6 for a stopped turn that ended as an error: pause first, so the coordinator does not retry the step.
      if (borrowedTurn?.stoppedByPerson()) coordinator.pauseLoop(p.loopRunId);
      p.callback(failure);
    }
    } finally {
      // Release before the coordinator dispatches the next iteration, so a
      // queued runtime change gets its boundary. This outer `finally` also
      // covers adapter recycling/creation above, which can throw or return
      // early — a leaked loan would wedge the user's queued change forever.
      endAdapterLoan(adapterLoan);
      borrowedTurn?.end();
    }
  });
}

export interface LoopOutputEvidenceOptionsInput {
  provider: string;
  loopRunId: string;
  seq: number;
  idempotencyKey: string;
  delegateInspectionHint: boolean;
  instance?: {
    contextEvidence?: { conversationId?: string };
    providerSessionId?: string;
  };
}

/**
 * Builds the evidence identity for an oversized loop result. Only the
 * app-owned context-evidence conversation ID is accepted as ownership; a
 * provider thread is retained solely as provenance.
 */
export function buildLoopOutputEvidenceOptions(input: LoopOutputEvidenceOptionsInput) {
  return {
    ...(input.delegateInspectionHint ? { delegateInspectionHint: true } : {}),
    captureContext: {
      provider: input.provider,
      ...(input.instance?.contextEvidence?.conversationId
        ? { conversationId: input.instance.contextEvidence.conversationId }
        : {}),
      ...(input.instance?.providerSessionId
        ? { providerThreadRef: input.instance.providerSessionId }
        : {}),
      turnRef: `loop:${input.loopRunId}:iteration:${input.seq}`,
      logicalCallId: input.idempotencyKey,
      sourceKind: 'other' as const,
      captureMode: 'post-retention' as const,
      captureCompleteness: 'complete' as const,
      observedBoundary: 'after-provider-retention' as const,
    },
  };
}
