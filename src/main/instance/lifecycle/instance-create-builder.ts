import { tmpdir } from 'node:os';
import { posix, win32 } from 'node:path';
import type { AgentProfile } from '../../../shared/types/agent.types';
import { LIMITS } from '../../../shared/constants/limits';
import type { Instance, InstanceCreateConfig } from '../../../shared/types/instance.types';
import type {
  InstanceRuntimeSummary,
  ModelRuntimeTarget,
} from '../../../shared/types/local-model-runtime.types';
import {
  createDefaultContextInheritance,
  type ContextInheritanceConfig,
} from '../../../shared/types/supervision.types';
import { getSeededInitialUserMessage } from './initial-user-message';
import { markFreshInitialSubmission } from './initial-submission-capture';
import { crossPlatformBasename } from '../../../shared/utils/cross-platform-path';
import { isInTemporaryFolder } from '../../../shared/utils/throwaway-chat';
import { normalizeOpenCodeAdditionalDirectories } from '../../../shared/utils/opencode-additional-directories';
import { isLinearRunSession, linearRunSessionMark } from '../../../shared/utils/linear-run-session';
import { isMailTriageSession, mailTriageMark } from '../../mail-watch/mail-triage-tools';
import {
  generateId,
  generateInstanceId,
  INSTANCE_ID_PREFIXES,
  type InstanceProvider,
} from '../../../shared/utils/id-generator';

interface BuildInstanceRecordOptions {
  defaultYoloMode: boolean;
  /** WS7 Phase B — global fallback-provider list seeded onto new instances. */
  defaultFailoverProviders?: string[];
  getParent: (id: string) => Instance | undefined;
  now?: () => number;
}

export function buildInstanceRecord(
  config: InstanceCreateConfig,
  resolvedAgent: AgentProfile,
  options: BuildInstanceRecordOptions,
): Instance {
  const sessionId = config.sessionId || generateId();
  const historyThreadId = config.historyThreadId || generateId();
  // A genuinely fresh session (not a resume, no restored transcript) has not
  // been persisted to disk by the provider CLI yet. Mark it so an interrupt /
  // steer during the first turn replays into a fresh session instead of
  // attempting a doomed `--resume` that the CLI rejects with "No conversation
  // found with session ID". Restored/resumed sessions stay `undefined`
  // (resume allowed) because they demonstrably existed in a prior run.
  const currentSubmission = config.provider === 'opencode' && config.initialUserMessageSource === 'current-submission'
    && config.initialOutputBuffer?.length === 1 ? getSeededInitialUserMessage(config) : undefined;
  const isFreshSession =
    !config.resume && (!(config.initialOutputBuffer && config.initialOutputBuffer.length > 0) || Boolean(currentSubmission))
    && (config.provider !== 'opencode' || (!config.isRestoredSession && !config.sessionId && !config.historyThreadId
      && !config.metadata?.['openCodeForkSessionId'] && !config.initialRetainedPrompts?.length));
  const contextInheritance = resolveContextInheritance(config);
  const parentContext = resolveParentContext(config, resolvedAgent, contextInheritance, options);
  const now = options.now?.() ?? Date.now();
  const providerKey = config.provider && config.provider in INSTANCE_ID_PREFIXES
    ? config.provider as InstanceProvider
    : 'generic';
  const localModelTarget = getLocalModelRuntimeTarget(config.modelRuntimeTarget);
  const runtimeSummary = localModelTarget
    ? buildLocalModelRuntimeSummary(localModelTarget)
    : config.runtimeSummary;

  const metadata = initialMetadata(config, options);
  const failoverProviders = isMailTriageSession(metadata) ? undefined : config.failoverProviders ?? options.defaultFailoverProviders;
  const instance: Instance = {
    id: generateInstanceId(providerKey),
    displayName: config.displayName
      || crossPlatformBasename(parentContext.workingDirectory)
      || `Instance ${now}`,
    isRenamed: config.isRenamed,
    ...(config.watcherMuted ? { watcherMuted: true } : {}),
    createdAt: now,
    historyThreadId,
    evidenceConversationOwner: config.evidenceConversationOwner,

    parentId: config.parentId || null,
    childrenIds: [],
    supervisorNodeId: '',
    workerNodeId: undefined,
    depth: parentContext.depth,

    terminationPolicy: config.terminationPolicy || 'terminate-children',
    contextInheritance,

    agentId: parentContext.agentId,
    agentMode: resolvedAgent.mode,

    planMode: {
      enabled: false,
      state: 'off',
    },

    status: 'initializing',
    contextUsage: {
      used: 0,
      total: LIMITS.DEFAULT_MAX_CONTEXT_TOKENS,
      percentage: 0,
    },
    lastActivity: now,

    processId: null,
    providerSessionId: sessionId,
    sessionId,
    providerSessionPersisted: isFreshSession ? false : undefined,
    restartEpoch: 0,
    adapterGeneration: 0,
    workingDirectory: parentContext.workingDirectory,
    additionalDirectories: normalizeOpenCodeAdditionalDirectories(config.additionalDirectories, localModelTarget ? 'local-model' : config.provider),
    yoloMode: !isMailTriageSession(metadata) && parentContext.yoloMode,
    ...(config.toolPermissionsOverride ? { toolPermissionsOverride: config.toolPermissionsOverride } : {}),
    ...(config.computerUseMode ? { computerUseMode: config.computerUseMode } : {}),
    launchMode: config.launchMode ?? 'orchestrated',
    provider: config.provider || 'auto',
    bareMode: config.bareMode ?? false,
    ...(config.browserToolsMode ? { browserToolsMode: config.browserToolsMode } : {}),
    ...(config.hardened ? { hardened: true } : {}),
    ...(config.signalFence === false ? { signalFence: false } : {}),
    ...(config.containedExecution ? { containedExecution: true } : {}),
    // Copilot account profile carried from the create config. This is the
    // pre-spawn seed (a user override, or the profile a restore was archived
    // under); the resolved route stamps the authoritative value in
    // `stampCopilotRouteOnInstance` once preflight has run.
    ...(config.copilotAccountProfileId
      ? { copilotAccountProfileId: config.copilotAccountProfileId }
      : {}),
    // Account-pool seed; `stampAccountRouteOnInstance` records the resolved value.
    ...(config.accountProfileId ? { accountProfileId: config.accountProfileId } : {}),
    ...(config.accountRouteOrigin ? { accountRouteOrigin: config.accountRouteOrigin } : {}),
    ...(config.allowedAccountProfileIds?.length ? { allowedAccountProfileIds: [...config.allowedAccountProfileIds] } : {}),
    ...(config.accountPreferences
      ? { accountPreferences: { avoid: [...config.accountPreferences.avoid], last: [...config.accountPreferences.last] } }
      : {}),
    // WS7 Phase B: per-instance override wins; else seed from the global list.
    // A session an email started has none, because only Claude can be held to reading.
    ...(failoverProviders?.length ? { failoverProviders } : {}),
    // Seed from the caller's explicit pick so the renderer chip matches the
    // draft composer before Phase-2 async init resolves settings fallbacks.
    ...(localModelTarget
      ? { currentModel: localModelTarget.modelId }
      : config.modelOverride?.trim()
        ? { currentModel: config.modelOverride.trim() }
        : {}),
    // Same for an explicit effort pick (e.g. Max), which Phase 2 keeps verbatim;
    // otherwise the chip reads "Provider default" until init resolves it. `null`
    // (provider decides) and unset (app default) are left for Phase 2, as are
    // local-model runtimes, which never carry an effort.
    ...(!localModelTarget && config.reasoningEffort
      ? { reasoningEffort: config.reasoningEffort }
      : {}),
    ...(runtimeSummary
      ? { runtimeSummary }
      : {}),
    ...(localModelTarget
      ? { modelRuntimeTarget: localModelTarget }
      : {}),
    ...(typeof config.fastModeOverride === 'boolean'
      ? { fastMode: config.fastModeOverride }
      : {}),
    executionLocation: { type: 'local' },
    ...(config.nodePlacement ? { nodePlacement: structuredClone(config.nodePlacement) } : {}),
    diffStats: undefined,

    // Copy: the instance owns its buffer from here on. Aliasing the caller's
    // array let later pushes (e.g. a restore-fallback notice) leak back into
    // the array the caller still reads from, duplicating messages.
    outputBuffer: config.initialOutputBuffer ? [...config.initialOutputBuffer] : [],
    ...(config.initialRetainedPrompts?.length
      ? { retainedPrompts: [...config.initialRetainedPrompts] }
      : {}),
    outputBufferMaxSize: LIMITS.OUTPUT_BUFFER_MAX_SIZE,

    communicationTokens: new Map(),
    subscribedTo: [],

    abortController: new AbortController(),

    totalTokensUsed: 0,
    requestCount: 0,
    errorCount: 0,
    restartCount: 0,
    ...(config.automationAuthority ? { automationAuthority: Object.freeze({ ...config.automationAuthority }) } : {}),
    metadata,
  };
  if (isFreshSession && currentSubmission) markFreshInitialSubmission(instance, currentSubmission);
  return instance;
}

/**
 * A session a Linear run session starts is one too, at any depth (`linear-run-session.ts`). So is one that a session
 * held to reading an email starts (`mail-triage-tools.ts`): its task can repeat what the email said.
 */
function initialMetadata(
  config: InstanceCreateConfig,
  options: BuildInstanceRecordOptions,
): InstanceCreateConfig['metadata'] {
  const parent = config.parentId ? options.getParent(config.parentId) : undefined;
  const paths = config.workingDirectory.startsWith('/') ? posix : win32;
  const marks = {
    ...linearRunSessionMark(isLinearRunSession(parent?.metadata)),
    ...mailTriageMark(isMailTriageSession(parent?.metadata)),
    // Both project checks and account trials have an agent opening prompt. A person
    // opening the same folder or explicitly restoring a saved chat does not.
    ...(config.agentOpeningPrompt && isInTemporaryFolder(paths.normalize(config.workingDirectory), tmpdir())
      ? { automationHidden: true } : {}),
  };
  return Object.keys(marks).length > 0 ? { ...config.metadata, ...marks } : config.metadata;
}

function getLocalModelRuntimeTarget(
  target: ModelRuntimeTarget | undefined,
): Extract<ModelRuntimeTarget, { kind: 'local-model' }> | null {
  return target?.kind === 'local-model' ? target : null;
}

export function buildLocalModelRuntimeSummary(
  target: Extract<ModelRuntimeTarget, { kind: 'local-model' }>,
): InstanceRuntimeSummary {
  const nodeLabel = target.nodeName ?? target.nodeId;
  const label = nodeLabel
    ? `${target.modelId} on ${nodeLabel}`
    : `${target.modelId} on this device`;
  return {
    kind: 'local-model',
    label,
    source: target.source,
    ...(target.nodeId ? { nodeId: target.nodeId } : {}),
    ...(target.nodeName ? { nodeName: target.nodeName } : {}),
    endpointProvider: target.endpointProvider,
    endpointId: target.endpointId,
    modelId: target.modelId,
    selectorId: target.selectorId,
  };
}

function resolveContextInheritance(config: InstanceCreateConfig): ContextInheritanceConfig {
  return {
    ...createDefaultContextInheritance(),
    ...config.contextInheritance,
  };
}

function resolveParentContext(
  config: InstanceCreateConfig,
  resolvedAgent: AgentProfile,
  contextInheritance: ContextInheritanceConfig,
  options: BuildInstanceRecordOptions,
): {
  agentId: string;
  depth: number;
  workingDirectory: string;
  yoloMode: boolean;
} {
  let depth = 0;
  let workingDirectory = config.workingDirectory;
  let yoloMode = config.yoloMode ?? options.defaultYoloMode;
  let agentId = resolvedAgent.id;

  if (config.parentId) {
    const parent = options.getParent(config.parentId);
    if (parent) {
      depth = parent.depth + 1;

      if (contextInheritance.inheritWorkingDirectory && !config.workingDirectory) {
        workingDirectory = parent.workingDirectory;
      }
      if (contextInheritance.inheritYoloMode && config.yoloMode === undefined) {
        yoloMode = parent.yoloMode;
      }
      if (contextInheritance.inheritAgentSettings && !config.agentId) {
        agentId = parent.agentId;
      }
    }
  }

  return {
    agentId,
    depth,
    workingDirectory,
    yoloMode,
  };
}
