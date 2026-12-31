import { z } from 'zod';
import {
  InstanceIdSchema, SessionIdSchema, DisplayNameSchema, WorkingDirectorySchema,
  FileAttachmentSchema, ModelIdSchema, RequiredModelIdSchema, PersonInputOriginSchema,
} from './common.schemas';
import { CopilotProfileIdSchema } from './copilot-account.schemas';
import { ProviderAccountProfileIdSchema } from './provider-account.schemas';

const ReasoningEffortSchema = z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'workflow']);
export const InstanceLaunchModeSchema = z.enum(['orchestrated', 'interactive']);
export const InstanceStatusSchema = z.enum([
  'initializing',
  'ready',
  'idle',
  'busy',
  'processing',
  'thinking_deeply',
  'waiting_for_input',
  'waiting_for_permission',
  'interrupting',
  'cancelling',
  'interrupt-escalating',
  'cancelled',
  'superseded',
  'respawning',
  'hibernating',
  'hibernated',
  'waking',
  'degraded',
  'error',
  'failed',
  'terminated',
]);
const InstanceCreateProviderSchema = z.enum(['auto', 'claude', 'codex', 'antigravity', 'copilot', 'cursor', 'grok', 'opencode']);
const NodePlacementPrefsSchema = z.object({
  requiresBrowser: z.boolean().optional(),
  requiresAndroid: z.boolean().optional(),
  androidDeviceKind: z.enum(['emulator', 'physical', 'any']).optional(),
  requiresIos: z.boolean().optional(),
  requiresGpu: z.boolean().optional(),
  preferPlatform: z.enum(['darwin', 'win32', 'linux']).optional(),
  preferNodeId: z.string().optional(),
  requiresCli: z.enum(['claude', 'codex', 'antigravity', 'copilot', 'cursor', 'grok', 'opencode']).optional(),
  requiresOpenCodeMajor: z.union([z.literal(1), z.literal(2)]).optional(),
  requiresWorkingDirectory: z.string().min(1).max(4096).optional(),
});
export const ModelRuntimeTargetSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('cli'),
    provider: InstanceCreateProviderSchema.optional(),
  }),
  z.object({
    kind: z.literal('local-model'),
    source: z.enum(['this-device', 'worker-node']),
    endpointProvider: z.enum(['ollama', 'openai-compatible']),
    endpointId: z.string().min(1).max(200),
    modelId: ModelIdSchema,
    selectorId: z.string().min(1).max(2048),
    nodeId: z.string().min(1).max(200).optional(),
    nodeName: z.string().min(1).max(200).optional(),
  }).superRefine((target, ctx) => {
    const decoded = decodeLocalModelSelectorForSchema(target.selectorId);
    if (!decoded) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['selectorId'],
        message: 'Invalid local model selector',
      });
      return;
    }

    if (
      decoded.source !== target.source ||
      decoded.endpointProvider !== target.endpointProvider ||
      decoded.endpointId !== target.endpointId ||
      decoded.modelId !== target.modelId
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['selectorId'],
        message: 'local-model selector does not match target fields',
      });
    }

    const nodeId = target.nodeId?.trim();
    if (target.source === 'worker-node' && !nodeId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['nodeId'],
        message: 'worker-node local-model runtime targets require nodeId',
      });
    }
    if (target.source === 'worker-node' && nodeId && decoded.nodeId !== nodeId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['nodeId'],
        message: 'worker-node local-model nodeId must match selector',
      });
    }
    if (target.source === 'this-device' && target.nodeId !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['nodeId'],
        message: 'this-device local-model runtime targets cannot include nodeId',
      });
    }
  }),
]);

function decodeLocalModelSelectorForSchema(value: string): {
  source: 'this-device' | 'worker-node';
  nodeId?: string;
  endpointProvider: 'ollama' | 'openai-compatible';
  endpointId: string;
  modelId: string;
} | null {
  try {
    const parts = value.split('/');
    if (parts[0] !== 'lm:' || parts[1] !== '') {
      return null;
    }
    if (parts[2] === 'worker-node' && parts.length === 7) {
      const nodeId = decodeURIComponent(parts[3]);
      const endpointProvider = parseLocalModelEndpointProvider(parts[4]);
      if (!nodeId || !endpointProvider) {
        return null;
      }
      return {
        source: 'worker-node',
        nodeId,
        endpointProvider,
        endpointId: decodeURIComponent(parts[5]),
        modelId: decodeURIComponent(parts[6]),
      };
    }
    if (parts[2] === 'this-device' && parts.length === 6) {
      const endpointProvider = parseLocalModelEndpointProvider(parts[3]);
      if (!endpointProvider) {
        return null;
      }
      return {
        source: 'this-device',
        endpointProvider,
        endpointId: decodeURIComponent(parts[4]),
        modelId: decodeURIComponent(parts[5]),
      };
    }
    return null;
  } catch {
    return null;
  }
}

function parseLocalModelEndpointProvider(
  value: string,
): 'ollama' | 'openai-compatible' | null {
  return value === 'ollama' || value === 'openai-compatible' ? value : null;
}

// ============ Instance Creation ============

/** Keep in sync with the runtime OpenCode additional-directory validator. */
const AdditionalDirectoriesSchema = z.array(z.string().min(1).max(4096).refine((value) => {
  if (value.includes('\0') || /[*?]/.test(value)) return false;
  return value.startsWith('/') || /^[a-z]:[\\/]/i.test(value) || /^\\\\[^\\/]+[\\/][^\\/]+(?:[\\/]|$)/.test(value);
}, 'Additional directories must be absolute paths without wildcards')).max(64);
const openCodeAdditionalDirectoriesOnly = (payload: { provider?: string; additionalDirectories?: string[] }): boolean =>
  !payload.additionalDirectories?.length || payload.provider === 'opencode';
const additionalDirectoriesProviderError = {
  message: 'Additional directories require the OpenCode provider', path: ['additionalDirectories'],
};

export const InstanceCreatePayloadSchema = z.object({
  workingDirectory: WorkingDirectorySchema,
  additionalDirectories: AdditionalDirectoriesSchema.optional(),
  sessionId: SessionIdSchema.optional(),
  parentInstanceId: InstanceIdSchema.optional(),
  displayName: DisplayNameSchema.optional(),
  initialPrompt: z.string().max(500000).optional(),
  attachments: z.array(FileAttachmentSchema).max(10).optional(),
  yoloMode: z.boolean().optional(),
  launchMode: InstanceLaunchModeSchema.optional(),
  agentId: z.string().max(100).optional(),
  provider: InstanceCreateProviderSchema.optional(),
  model: ModelIdSchema.optional(),
  /**
   * Omitted/null uses the app's per-provider `getDefaultReasoningEffort`.
   * A provided value preserves the picker's selection on a fresh session.
   */
  reasoningEffort: ReasoningEffortSchema.nullable().optional(),
  modelRuntimeTarget: ModelRuntimeTargetSchema.optional(),
  bareMode: z.boolean().optional(),
  fastMode: z.boolean().optional(),
  forceNodeId: z.string().uuid().optional(),
  nodePlacement: NodePlacementPrefsSchema.optional(),
  browserToolsMode: z.enum(['eager', 'deferred', 'off']).optional(),
  hardened: z.boolean().optional(),
  /** `false` turns the macOS signal fence off for this session only. */
  signalFence: z.boolean().optional(),
  /**
   * Explicit GitHub Copilot account for this session. A validated safe slug,
   * never a path — main derives that profile's Copilot home itself.
   */
  copilotAccountProfileId: CopilotProfileIdSchema.optional(),
  /** The user confirmed an override that leaves a protected Copilot scope. */
  copilotConfirmProtectedOverride: z.boolean().optional(),
  /** Explicit Claude/Codex account-pool profile for this session. A safe slug, never a path. */
  accountProfileId: ProviderAccountProfileIdSchema.optional(),
}).refine(openCodeAdditionalDirectoriesOnly, additionalDirectoriesProviderError);

export type ValidatedInstanceCreatePayload = z.infer<typeof InstanceCreatePayloadSchema>;

export const InstanceCreateWithMessagePayloadSchema = z.object({
  workingDirectory: WorkingDirectorySchema,
  additionalDirectories: AdditionalDirectoriesSchema.optional(),
  message: z.string().min(0).max(500000),
  attachments: z.array(FileAttachmentSchema).max(10).optional(),
  launchMode: InstanceLaunchModeSchema.optional(),
  agentId: z.string().max(100).optional(),
  provider: InstanceCreateProviderSchema.optional(),
  model: ModelIdSchema.optional(),
  /** See `InstanceCreatePayloadSchema.reasoningEffort`. */
  reasoningEffort: ReasoningEffortSchema.nullable().optional(),
  modelRuntimeTarget: ModelRuntimeTargetSchema.optional(),
  yoloMode: z.boolean().optional(),
  bareMode: z.boolean().optional(),
  fastMode: z.boolean().optional(),
  forceNodeId: z.string().uuid().optional(),
  /** Start on a computer that takes agent sessions when one can run it; this Mac otherwise. */
  preferOtherComputer: z.boolean().optional(),
  nodePlacement: NodePlacementPrefsSchema.optional(),
  browserToolsMode: z.enum(['eager', 'deferred', 'off']).optional(),
  hardened: z.boolean().optional(),
  /** `false` turns the macOS signal fence off for this session only. */
  signalFence: z.boolean().optional(),
  /**
   * Explicit GitHub Copilot account for this session. A validated safe slug,
   * never a path — main derives that profile's Copilot home itself.
   */
  copilotAccountProfileId: CopilotProfileIdSchema.optional(),
  /** The user confirmed an override that leaves a protected Copilot scope. */
  copilotConfirmProtectedOverride: z.boolean().optional(),
  /** Explicit Claude/Codex account-pool profile for this session. A safe slug, never a path. */
  accountProfileId: ProviderAccountProfileIdSchema.optional(),
  /**
   * Stable per-submission key. A retry carrying the same key must return the
   * original instance rather than spawning a second session — see
   * `instance-create-idempotency.ts`.
   */
  idempotencyKey: z.string().min(1).max(200).optional(),
  /** Set when a person typed `message` in the new-session composer. */
  origin: PersonInputOriginSchema.optional(),
}).refine(openCodeAdditionalDirectoriesOnly, additionalDirectoriesProviderError);

// ============ Instance Input ============

const InstanceInputAttachmentSchema = z.object({
  name: z.string().max(500),
  type: z.string().max(100),
  size: z.number().int().min(0).max(50 * 1024 * 1024),
  data: z.string().optional(),
});

export const InstanceSendInputPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
  message: z.string().max(500000),
  attachments: z.array(InstanceInputAttachmentSchema).max(10).optional(),
  isRetry: z.boolean().optional(),
  /** Explicit user continuation; main attaches the saved interrupted context, never replays the old prompt. */
  continueInterrupted: z.boolean().optional(),
  userMessageId: z.string().min(1).max(200).optional(),
  /** A queued user message being drained automatically, rather than a fresh submission. */
  automatedInput: z.boolean().optional(),
  origin: PersonInputOriginSchema.optional(),
  /** Explicit durable queue ownership; validated again at provider dispatch. */
  queuedAdmissionId: z.string().min(1).max(200).optional(),
  /** Optional stable key for at-most-once delivery (B2); repeated keys skip dispatch. */
  idempotencyKey: z.string().min(1).max(200).optional(),
}).refine(
  (data) => data.message.trim().length > 0 || (data.attachments && data.attachments.length > 0),
  { message: 'Either message must be non-empty or attachments must be provided' }
);
export type InstanceSendInputPayload = z.infer<typeof InstanceSendInputPayloadSchema>;

export const InstanceSteerInputPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
  message: z.string().max(500000),
  attachments: z.array(InstanceInputAttachmentSchema).max(10).optional(),
  origin: PersonInputOriginSchema.optional(),
}).refine(
  (data) => data.message.trim().length > 0 || (data.attachments && data.attachments.length > 0),
  { message: 'Either message must be non-empty or attachments must be provided' }
);

export type InstanceSteerInputPayload = z.infer<typeof InstanceSteerInputPayloadSchema>;

// ============ Output History ============

export const InstanceLoadOlderMessagesPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
  beforeOffset: z.number().int().min(0).optional(), // Load messages stored before this offset
  limit: z.number().int().min(1).max(500).optional().default(200),
});

export type InstanceLoadOlderMessagesPayload = z.infer<typeof InstanceLoadOlderMessagesPayloadSchema>;

export const InstanceGetPromptIndexPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
});

export type InstanceGetPromptIndexPayload = z.infer<typeof InstanceGetPromptIndexPayloadSchema>;

// ============ Instance Operations ============

export const InstanceTerminatePayloadSchema = z.object({
  instanceId: InstanceIdSchema,
  childPolicy: z.enum(['terminate-children', 'orphan-children', 'reparent-to-root']).optional(),
  graceful: z.boolean().optional().default(true),
});

export type InstanceTerminatePayload = z.infer<typeof InstanceTerminatePayloadSchema>;

export const InstanceRenamePayloadSchema = z.object({
  instanceId: InstanceIdSchema,
  displayName: DisplayNameSchema,
});

export type InstanceRenamePayload = z.infer<typeof InstanceRenamePayloadSchema>;

export const InstanceChangeAgentPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
  agentId: z.string().min(1).max(100),
});

export type InstanceChangeAgentPayload = z.infer<typeof InstanceChangeAgentPayloadSchema>;

/** Concrete provider targets for a cross-provider swap (no 'auto' sentinel). */
export const InstanceChangeProviderSchema = z.enum(['claude', 'codex', 'antigravity', 'copilot', 'cursor', 'grok', 'opencode']);

export const InstanceChangeModelPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
  /**
   * Optional only when `provider` is set (cross-provider swap without an
   * explicit model falls back to the remembered per-provider default).
   */
  model: RequiredModelIdSchema.optional(),
  reasoningEffort: ReasoningEffortSchema.nullable().optional(),
  modelRuntimeTarget: ModelRuntimeTargetSchema.optional(),
  /**
   * Target CLI provider for a cross-provider swap of an existing session.
   * Omitted (or equal to the instance's current provider) means a plain
   * model change within the current provider.
   */
  provider: InstanceChangeProviderSchema.optional(),
}).refine(
  (data) => data.model !== undefined || data.provider !== undefined,
  { message: 'model is required unless provider is provided', path: ['model'] },
);

export type InstanceChangeModelPayload = z.infer<typeof InstanceChangeModelPayloadSchema>;

export const InstanceToggleFastModePayloadSchema = z.object({
  instanceId: InstanceIdSchema,
  /** Explicit target state. Omit to flip the current value. */
  fastMode: z.boolean().optional(),
});

export type InstanceToggleFastModePayload = z.infer<typeof InstanceToggleFastModePayloadSchema>;

export const InstanceSetComputerUseModePayloadSchema = z.object({
  instanceId: InstanceIdSchema,
  mode: z.enum(['guarded', 'trusted', 'unrestricted']).nullable(),
  /** Added by the preload bridge; sender trust remains the authority boundary. */
  ipcAuthToken: z.string().optional(),
}).strict();

export type InstanceSetComputerUseModePayload = z.infer<
  typeof InstanceSetComputerUseModePayloadSchema
>;

// ============ Live-test question sessions ============

export const LiveTestQuestionSessionCreatePayloadSchema = z.object({
  /** Added by the preload bridge; sender trust remains the authority boundary. */
  ipcAuthToken: z.string().optional(),
}).strict();

export const LiveTestQuestionSessionRemovePayloadSchema = z.object({
  instanceId: InstanceIdSchema,
  ipcAuthToken: z.string().optional(),
}).strict();

// ============ Live-test page zoom ============

/** Chromium's own page zoom range (25% to 500%). */
export const LIVE_TEST_PAGE_ZOOM_MIN = 0.25;
export const LIVE_TEST_PAGE_ZOOM_MAX = 5;

export const LiveTestPageZoomPayloadSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('set'),
    factor: z.number().min(LIVE_TEST_PAGE_ZOOM_MIN).max(LIVE_TEST_PAGE_ZOOM_MAX),
    ipcAuthToken: z.string().optional(),
  }).strict(),
  z.object({ action: z.literal('get'), ipcAuthToken: z.string().optional() }).strict(),
  z.object({ action: z.literal('reset'), ipcAuthToken: z.string().optional() }).strict(),
]);

export type LiveTestPageZoomPayload = z.infer<typeof LiveTestPageZoomPayloadSchema>;

// ============ Live-test native UI ============

/**
 * Live-test app only (see live-test-native-ui-handlers.ts): what an agent cannot reach over CDP. `path` is
 * menu labels from the top level down. `ipcAuthToken` is added by the preload bridge.
 */
export const LiveTestNativeUiPayloadSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list'), ipcAuthToken: z.string().optional() }).strict(),
  z.object({
    action: z.literal('menu-click'),
    menu: z.enum(['app', 'dock']),
    path: z.array(z.string().min(1).max(200)).min(1).max(6),
    ipcAuthToken: z.string().optional(),
  }).strict(),
  z.object({
    action: z.literal('dialog-answer'),
    dialogId: z.string().min(1).max(100),
    button: z.number().int().min(0).max(20),
    ipcAuthToken: z.string().optional(),
  }).strict(),
  z.object({
    action: z.literal('notification-click'),
    notificationId: z.string().min(1).max(100),
    ipcAuthToken: z.string().optional(),
  }).strict(),
  z.object({
    action: z.literal('window'),
    operation: z.enum(['minimize', 'restore', 'hide', 'show', 'close']),
    ipcAuthToken: z.string().optional(),
  }).strict(),
]);

export type LiveTestNativeUiPayload = z.infer<typeof LiveTestNativeUiPayloadSchema>;

/**
 * Live-test app only (see browser-live-test-chrome-control.ts): close one fixture tab inside a disposable worker's
 * own test browser, stop that browser's extension service worker, write a stand-in sign-in value, or request, poll and
 * probe a read for a browser access recovery of a fixture tab. `ipcAuthToken` is added by the preload bridge.
 */
const liveTestFixtureTab = {
  profileId: z.string().min(1).max(300),
  targetId: z.string().min(1).max(300),
  ipcAuthToken: z.string().optional(),
};

export const LiveTestBrowserChromeControlPayloadSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('close-tab'), ...liveTestFixtureTab }).strict(),
  z.object({
    action: z.literal('stop-service-worker'),
    nodeId: z.string().min(1).max(200),
    ipcAuthToken: z.string().optional(),
  }).strict(),
  z.object({ action: z.literal('stand-in-fill'), ...liveTestFixtureTab, selector: z.string().min(1).max(500) }).strict(),
  z.object({ action: z.literal('recovery-request'), ...liveTestFixtureTab }).strict(),
  z.object({ action: z.literal('recovery-poll'), ...liveTestFixtureTab, requestId: z.string().min(1).max(200) }).strict(),
  z.object({ action: z.literal('sample-read'), ...liveTestFixtureTab }).strict(),
]);

export type LiveTestBrowserChromeControlPayload = z.infer<typeof LiveTestBrowserChromeControlPayloadSchema>;

// ============ Live-test Codex stand-in provider ============

/** Codex retries a dropped stream 5 times by itself: up to 5 drops recover, more make it stop retrying. */
export const LIVE_TEST_CODEX_MAX_DROPS = 10;

export const LiveTestCodexStandInPayloadSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('start'),
    /** How many of the first requests have their stream cut after the opening event (default 1). */
    dropStreams: z.number().int().min(0).max(LIVE_TEST_CODEX_MAX_DROPS).optional(),
    /** The session's first typed send is refused once before Codex accepts it (a known refusal, so the renderer retries it). */
    refuseFirstSend: z.boolean().optional(),
    /** Codex records a fixed three-step to-do list (step 2 active) during the session's first answered turn. */
    todoList: z.boolean().optional(),
    ipcAuthToken: z.string().optional(),
  }).strict(),
  z.object({ action: z.literal('status'), instanceId: InstanceIdSchema, ipcAuthToken: z.string().optional() }).strict(),
  z.object({ action: z.literal('remove'), instanceId: InstanceIdSchema, ipcAuthToken: z.string().optional() }).strict(),
]);

export type LiveTestCodexStandInPayload = z.infer<typeof LiveTestCodexStandInPayloadSchema>;

// ============ Input Required Response ============

export const InputRequiredResponsePayloadSchema = z.object({
  instanceId: InstanceIdSchema,
  requestId: z.string().min(1).max(100),
  response: z.string().min(1).max(10000),
  permissionKey: z.string().max(200).optional(),
  /**
   * 'modify' indicates the user approves the tool call but wants to replace the
   * tool input with `updatedInput`.  When action is 'modify', `updatedInput` MUST
   * be present and non-empty; the handler will reject the payload with an explicit
   * error rather than silently falling back to a plain allow of the original input.
   *
   * NOTE: whether the installed Claude CLI actually honours `updatedInput` in a
   * PreToolUse hook reply is version-dependent.  The orchestrator writes the field
   * into the decision file and the hook emits it, but end-to-end modify support
   * requires live-CLI validation before it can be considered reliable.
   */
  decisionAction: z.enum(['allow', 'deny', 'modify']).optional(),
  decisionScope: z.enum(['once', 'session', 'always']).optional(),
  /**
   * Replacement tool input for a 'modify' decision.  Must be a non-empty plain
   * object (at least one key).  Ignored when decisionAction is 'allow' or 'deny'.
   */
  updatedInput: z.record(z.string(), z.unknown()).refine(
    (obj) => Object.keys(obj).length > 0,
    { message: 'updatedInput must be a non-empty object' },
  ).optional(),
  /** Optional metadata for routing — e.g. type: 'deferred_permission' for defer flow. */
  metadata: z.record(z.string(), z.unknown()).optional(),
  /** Question receipt wording only; approval wording comes from the decision main actually applied. */
  receipt: z.object({
    kind: z.enum(['answered', 'skipped']),
    summary: z.string().max(2000).optional(),
  }).strict().optional(),
}).refine(
  (data) => {
    // If decisionAction is 'modify', updatedInput must be present and non-empty.
    if (data.decisionAction === 'modify') {
      return data.updatedInput !== undefined && Object.keys(data.updatedInput).length > 0;
    }
    return true;
  },
  {
    message: "updatedInput (non-empty object) is required when decisionAction is 'modify'",
    path: ['updatedInput'],
  },
);

export type InputRequiredResponsePayload = z.infer<typeof InputRequiredResponsePayloadSchema>;

// ============ Instance Additional Payloads ============

export const InstanceInterruptPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
});

export const InstanceInterruptRequestPayloadSchema = InstanceInterruptPayloadSchema.extend({
  /** Makes way for a queued message, so it isn't Stop. */
  toSendQueued: z.boolean().optional(),
});

export const InstanceFailoverNowPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
});

/** WS13 slice 3 — session-scoped Seatbelt grant: allow a path and restart into the rebuilt jail. */
export const InstanceHardenedAllowPathPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
  path: z.string().min(1).max(4096),
});

export const InstanceProviderLimitResumeNowPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
});

export const InstanceProviderLimitCancelPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
});

/** In-session auth repair: re-probe the provider and resume if signed back in. */
export const InstanceAuthRepairRetryPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
});

/** In-session auth repair: dismiss the banner and stop watching for sign-in. */
export const InstanceAuthRepairCancelPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
});

export const InstanceRestartPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
});

export const InstanceRestartFreshPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
});

// ============ Context Compaction ============

export const InstanceCompactPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
});

export type ValidatedInstanceCompactPayload = z.infer<typeof InstanceCompactPayloadSchema>;

/** A side question for a live Claude session; never saved to the conversation. */
export const InstanceQuickAskPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
  question: z.string().trim().min(1).max(4000),
});
export type ValidatedInstanceQuickAskPayload = z.infer<typeof InstanceQuickAskPayloadSchema>;

export const InstanceRecoverCompactionContextPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
  markerId: z.string().min(1).max(200),
});

export type InstanceRecoverCompactionContextPayload = z.infer<typeof InstanceRecoverCompactionContextPayloadSchema>;

// WS-B7 manual compaction preview + boundary-aware apply. `keepLatestExchanges`
// is optional in both — omitting it previews/applies the pre-WS-B7 default.
const CompactionKeepLatestExchangesSchema = z.number().int().min(0).max(1000);

export const InstanceCompactionPreviewPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
  keepLatestExchanges: CompactionKeepLatestExchangesSchema.optional(),
});

export type InstanceCompactionPreviewPayload = z.infer<typeof InstanceCompactionPreviewPayloadSchema>;

export const InstanceCompactionApplyPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
  keepLatestExchanges: CompactionKeepLatestExchangesSchema.optional(),
});

export type InstanceCompactionApplyPayload = z.infer<typeof InstanceCompactionApplyPayloadSchema>;

const ContextUsageEventSchema = z.object({
  used: z.number().nonnegative().finite(),
  total: z.number().nonnegative().finite(),
  percentage: z.number().min(0).max(100).finite(),
  cumulativeTokens: z.number().nonnegative().finite().optional(),
  inputTokens: z.number().nonnegative().finite().optional(),
  outputTokens: z.number().nonnegative().finite().optional(),
  source: z.string().min(1).max(200).optional(),
  promptWeight: z.number().nonnegative().finite().optional(),
  promptWeightBreakdown: z.object({
    systemPrompt: z.number().nonnegative().finite().optional(),
    mcpToolDescriptions: z.number().nonnegative().finite().optional(),
    skills: z.number().nonnegative().finite().optional(),
    plugins: z.number().nonnegative().finite().optional(),
    userPrompt: z.number().nonnegative().finite().optional(),
    other: z.number().nonnegative().finite().optional(),
  }).strict().optional(),
  costEstimate: z.number().nonnegative().finite().optional(),
  isEstimated: z.boolean().optional(),
  // LT-018. MUST mirror `ContextUsage` — `.strict()` REJECTS the whole event
  // on an unknown key, so omitting this blocked every compact-status completed.
  occupancyReported: z.boolean().optional(),
  // LT-034. MUST mirror `ContextUsage` for the same reason as the line above:
  // `.strict()` rejects the whole event on an unknown key, so omitting this
  // would fail every compact-status completed on an aggregate-only provider.
  occupancyIsAggregate: z.boolean().optional(),
  // Per-call cache accounting the Claude adapter attaches to the live usage object (see instance-cache-usage.ts).
  // Same rule as above: an unmirrored key made every Claude `compact-status` `completed` fail validation (seen 11 Nov 2026).
  uncachedInput: z.number().nonnegative().finite().optional(),
  cacheRead: z.number().nonnegative().finite().optional(),
  cacheWrite: z.number().nonnegative().finite().optional(),
  mainThread: z.boolean().optional(),
  callId: z.string().min(1).max(500).optional(),
}).strict();

export const ContextWarningEventSchema = z.union([
  z.object({
    instanceId: InstanceIdSchema,
    percentage: z.number().min(0).max(100).finite(),
    level: z.enum(['warning', 'critical', 'emergency']),
    deprecated: z.boolean().optional(),
    legacyThreshold: z.union([z.literal(75), z.literal(80), z.literal(95)]).optional(),
    decisionOwner: z.literal('ContextSafetyPolicy').optional(),
  }).strict(),
  z.object({
    instanceId: InstanceIdSchema,
    allowed: z.boolean(),
    shouldWarn: z.boolean(),
    remainingTokens: z.number().finite(),
    source: z.enum(['config', 'model', 'default']),
    message: z.string().min(1).max(10_000).optional(),
  }).strict(),
]);

export const InstanceCompactStatusEventSchema = z.discriminatedUnion('status', [
  z.object({
    instanceId: InstanceIdSchema,
    status: z.literal('started'),
  }).strict(),
  z.object({
    instanceId: InstanceIdSchema,
    status: z.literal('completed'),
    success: z.boolean(),
    method: z.enum(['native', 'restart-with-summary']),
    blocking: z.boolean(),
    previousUsage: ContextUsageEventSchema.optional(),
    newUsage: ContextUsageEventSchema.optional(),
    summary: z.string().max(500_000).optional(),
    error: z.string().max(10_000).optional(),
  }).strict(),
  z.object({
    instanceId: InstanceIdSchema,
    status: z.literal('error'),
    error: z.string().min(1).max(10_000),
  }).strict(),
]);

// ============ User Action Response ============

export const UserActionResponsePayloadSchema = z.object({
  requestId: z.string().min(1).max(100),
  action: z.enum(['approve', 'reject', 'custom']),
  customValue: z.string().max(10000).optional(),
});

export type UserActionResponsePayload = z.infer<typeof UserActionResponsePayloadSchema>;

// Raw payload from renderer for USER_ACTION_RESPOND (uses approved boolean, not action enum)
export const UserActionRespondRawPayloadSchema = z.object({
  requestId: z.string().min(1).max(100),
  approved: z.boolean(),
  selectedOption: z.string().max(10000).optional(),
});

// ============ Plan Mode ============

export const PlanModeEnterPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
});

export const PlanModeExitPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
  force: z.boolean().optional(),
});

export const PlanModeApprovePayloadSchema = z.object({
  instanceId: InstanceIdSchema,
  planContent: z.string().max(500000),
});

export const PlanModeUpdatePayloadSchema = z.object({
  instanceId: InstanceIdSchema,
  planContent: z.string().max(500000),
});

export const PlanModeGetStatePayloadSchema = z.object({
  instanceId: InstanceIdSchema,
});

export const PlanHandoffPreviewPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
});
export const PlanHandoffStartPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
  requestId: z.string().min(1).max(200).optional(),
  planText: z.string().max(60000).optional(),
  model: ModelIdSchema.optional(),
  idempotencyKey: z.string().min(1).max(200).optional(),
});

// ============ Memory Load History ============

export const MemoryLoadHistoryPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
  limit: z.number().int().min(1).max(10000).optional(),
});

// ============ Queue Persistence ============

export const PersistedQueuedMessageSchema = z.object({
  message: z.string(),
  hadAttachmentsDropped: z.boolean(),
  retryCount: z.number().int().min(0).max(10).optional(),
  seededAlready: z.boolean().optional(),
  kind: z.enum(['queue', 'steer']).optional(),
});

export const InstanceQueueSavePayloadSchema = z.object({
  instanceId: z.string(),
  queue: z.array(PersistedQueuedMessageSchema),
});

export const InstanceQueueLoadAllResponseSchema = z.object({
  queues: z.record(z.string(), z.array(PersistedQueuedMessageSchema)),
});

export const InstanceQueueInitialPromptPayloadSchema = z.object({
  instanceId: z.string(),
  message: z.string(),
  attachments: z.array(FileAttachmentSchema).optional(),
  seededAlready: z.literal(true),
});

export type PersistedQueuedMessage = z.infer<typeof PersistedQueuedMessageSchema>;
export type InstanceQueueSavePayload = z.infer<typeof InstanceQueueSavePayloadSchema>;
export type InstanceQueueLoadAllResponse = z.infer<typeof InstanceQueueLoadAllResponseSchema>;
export type InstanceQueueInitialPromptPayload = z.infer<typeof InstanceQueueInitialPromptPayloadSchema>;

// ============ Main → Renderer Lifecycle Events ============

export const InstanceCreatedEventPayloadSchema = z.object({
  id: InstanceIdSchema,
  status: InstanceStatusSchema,
  workingDirectory: WorkingDirectorySchema,
}).passthrough();

export const InstanceRemovedEventPayloadSchema = InstanceIdSchema;

export const InstanceStateUpdateEventPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
  status: InstanceStatusSchema,
}).passthrough();

export const InstanceBatchUpdateEventPayloadSchema = z.object({
  updates: z.array(InstanceStateUpdateEventPayloadSchema),
  timestamp: z.number().int().nonnegative(),
}).passthrough();

export const InstanceYoloToggledEventPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
  yoloMode: z.boolean(),
  pendingYoloMode: z.boolean().optional(),
}).strict();

export const InstanceFastToggledEventPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
  fastMode: z.boolean(),
  reason: z.enum(['user', 'unavailable']).optional(),
}).strict();

export * from './instance-renderer-events.schemas';

// ============================================
// Cross-session messaging (one instance addressing another by name)
// ============================================

/** Why a cross-session delivery attempt was rejected before reaching the target. */
export const CrossSessionMessageRejectionReasonSchema = z.enum([
  'feature-disabled',
  'consent-disabled',
  'cross-project-not-allowed',
  /** A session working on a Linear ticket may message only another one: every other session has Linear's tools. */
  'linear-run-session',
  'self-send',
  'target-terminated',
  'rate-limited',
  'hop-cap-exceeded',
]);
export type CrossSessionMessageRejectionReason = z.infer<
  typeof CrossSessionMessageRejectionReasonSchema
>;

export const CrossSessionMessageSendPayloadSchema = z.object({
  sourceInstanceId: InstanceIdSchema,
  /** Exact instance id, or a case-insensitive unique display name/AI title. */
  targetNameOrId: z.string().min(1).max(200),
  message: z.string().min(1).max(10_000),
}).strict();
export type CrossSessionMessageSendPayload = z.infer<
  typeof CrossSessionMessageSendPayloadSchema
>;

/** Discriminated outcome of one delivery attempt, for both MCP and IPC callers. */
export const CrossSessionMessageResultSchema = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('delivered'),
    targetInstanceId: InstanceIdSchema,
    targetDisplayName: z.string(),
    hopCount: z.number().int().min(0),
  }).strict(),
  z.object({
    outcome: z.literal('rejected'),
    reason: CrossSessionMessageRejectionReasonSchema,
    targetInstanceId: InstanceIdSchema.optional(),
    targetDisplayName: z.string().optional(),
  }).strict(),
  z.object({
    outcome: z.literal('not-found'),
    targetNameOrId: z.string(),
  }).strict(),
  z.object({
    outcome: z.literal('ambiguous'),
    targetNameOrId: z.string(),
    candidates: z.array(z.object({ id: InstanceIdSchema, displayName: z.string() })),
  }).strict(),
]);
export type CrossSessionMessageResult = z.infer<typeof CrossSessionMessageResultSchema>;

export const InstanceListMessageableSessionsPayloadSchema = z.object({
  sourceInstanceId: InstanceIdSchema,
}).strict();
export type InstanceListMessageableSessionsPayload = z.infer<
  typeof InstanceListMessageableSessionsPayloadSchema
>;

/** Why a live instance is or isn't currently addressable, surfaced for diagnosis. */
export const MessageableSessionReasonSchema = z.enum([
  'reachable',
  'feature-disabled',
  'consent-disabled',
  'cross-project-not-allowed',
  'linear-run-session',
  'self',
]);
export type MessageableSessionReason = z.infer<typeof MessageableSessionReasonSchema>;

export const MessageableSessionSchema = z.object({
  instanceId: InstanceIdSchema,
  displayName: z.string(),
  reachable: z.boolean(),
  reason: MessageableSessionReasonSchema,
}).strict();
export type MessageableSession = z.infer<typeof MessageableSessionSchema>;

export const InstanceToggleAllowIncomingSessionMessagesPayloadSchema = z.object({
  instanceId: InstanceIdSchema,
  allow: z.boolean(),
}).strict();
export type InstanceToggleAllowIncomingSessionMessagesPayload = z.infer<
  typeof InstanceToggleAllowIncomingSessionMessagesPayloadSchema
>;
