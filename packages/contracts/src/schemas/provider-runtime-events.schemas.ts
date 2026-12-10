import { z } from 'zod';
import { RequiredModelIdSchema } from './common.schemas';

export const BuiltInProviderNameSchema = z.enum([
  'claude',
  'codex',
  'gemini',
  'antigravity',
  'copilot',
  'anthropic-api',
  'cursor',
  'grok',
  'opencode',
]);

export const PluginProviderNameSchema = z
  .string()
  .regex(/^plugin:[a-z0-9][a-z0-9._-]{0,127}$/);

export const ProviderNameSchema = z.union([
  BuiltInProviderNameSchema,
  PluginProviderNameSchema,
]);

/** Adapter-layer degraded-output reasons (A3). Keep in sync with the `DegradedReason` type. */
export const DegradedReasonSchema = z.enum([
  'delayed',
  'synthetic',
  'cancelled',
  'duplicate-stale',
  'partial-replay',
]);

const ProviderRuntimeAttachmentSchema = z.object({
  name: z.string(),
  type: z.string(),
  size: z.number().int().nonnegative(),
  data: z.string(),
});

const ProviderRuntimeThinkingContentSchema = z.object({
  id: z.string(),
  content: z.string(),
  format: z.enum(['structured', 'xml', 'bracket', 'header', 'sdk', 'unknown']),
  timestamp: z.number().int().nonnegative().optional(),
  tokenCount: z.number().int().nonnegative().optional(),
});

const ProviderRateLimitSchema = z.object({
  limit: z.number().nonnegative().optional(),
  remaining: z.number().nonnegative().optional(),
  resetAt: z.number().int().nonnegative().optional(),
});

const ProviderQuotaDiagnosticsSchema = z.object({
  exhausted: z.boolean().optional(),
  resetAt: z.number().int().nonnegative().optional(),
  message: z.string().optional(),
});

const ProviderPromptWeightBreakdownSchema = z.object({
  systemPrompt: z.number().nonnegative().optional(),
  mcpToolDescriptions: z.number().nonnegative().optional(),
  skills: z.number().nonnegative().optional(),
  plugins: z.number().nonnegative().optional(),
  userPrompt: z.number().nonnegative().optional(),
  other: z.number().nonnegative().optional(),
});

export const TurnEndingClassificationSchema = z.object({
  reason: z.enum(['completed', 'max_output', 'content_filter', 'truncated_transport',
    'quota', 'auth', 'billing', 'context_overflow', 'retryable', 'doom_loop',
    'parent_silent', 'delegated_time_limit', 'crash', 'dangling_tool_result', 'empty_result', 'unknown_error']),
  evidence: z.string().min(1).max(100),
  reasoningCollapsed: z.boolean().optional(),
  visibleAnswerComplete: z.boolean().optional(),
  autoContinueSuppressed: z.boolean().optional(),
  contentFilterFromTool: z.boolean().optional(),
  providerRetrying: z.boolean().optional(),
});

const ProviderApiDiagnosticsSchema = {
  requestId: z.string().min(1).max(300).optional(),
  stopReason: z.string().min(1).max(300).optional(),
  finish: z.string().min(1).max(300).optional(),
  turnEnding: TurnEndingClassificationSchema.optional(),
  rateLimit: ProviderRateLimitSchema.optional(),
  quota: ProviderQuotaDiagnosticsSchema.optional(),
};

const ProviderOutputEventSchema = z.object({
  kind: z.literal('output'),
  content: z.string(),
  messageType: z.string().optional(),
  messageId: z.string().optional(),
  timestamp: z.number().int().nonnegative().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  attachments: z.array(ProviderRuntimeAttachmentSchema).optional(),
  thinking: z.array(ProviderRuntimeThinkingContentSchema).optional(),
  thinkingExtracted: z.boolean().optional(),
});

const ProviderToolUseEventSchema = z.object({
  kind: z.literal('tool_use'),
  toolName: z.string(),
  toolUseId: z.string().optional(),
  input: z.record(z.string(), z.unknown()).optional(),
});

const ProviderToolResultEventSchema = z.object({
  kind: z.literal('tool_result'),
  toolName: z.string(),
  toolUseId: z.string().optional(),
  argsHash: z.string().optional(),
  output: z.string().optional(),
  success: z.boolean(),
  error: z.string().optional(),
});

const ProviderStatusEventSchema = z.object({
  kind: z.literal('status'),
  status: z.string(),
});

const ProviderContextEventSchema = z.object({
  kind: z.literal('context'),
  used: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  percentage: z.number().optional(),
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  source: z.string().min(1).max(100).optional(),
  promptWeight: z.number().nonnegative().optional(),
  promptWeightBreakdown: ProviderPromptWeightBreakdownSchema.optional(),
  // LT-018: must mirror `ProviderContextEvent`. A plain `z.object()` strips
  // unrecognised keys, so omitting this silently dropped the flag from every
  // persisted ledger row — which would recreate the defect (real measurements
  // read back as unreported) the first time an export or replay trusted it.
  occupancyReported: z.boolean().optional(),
  // LT-034: same mirroring rule as the line above — this event is persisted to
  // the ledger, so a missing key here silently drops "these are spend, not
  // occupancy" from every replay and export.
  occupancyIsAggregate: z.boolean().optional(),
});

const ProviderErrorEventSchema = z.object({
  kind: z.literal('error'),
  message: z.string(),
  recoverable: z.boolean().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
  ...ProviderApiDiagnosticsSchema,
});

const ProviderExitEventSchema = z.object({
  kind: z.literal('exit'),
  code: z.number().int().nullable(),
  signal: z.string().nullable(),
  turnEnding: TurnEndingClassificationSchema.optional(),
});

const ProviderSpawnedEventSchema = z.object({
  kind: z.literal('spawned'),
  // -1 is the documented sentinel for remote instances that have no local pid —
  // see RemoteCliAdapter.spawn(). Local spawns emit a real non-negative pid.
  pid: z.number().int().min(-1),
});

const ProviderCompleteEventSchema = z.object({
  kind: z.literal('complete'),
  turnErrored: z.boolean().optional(),
  requestCountAtCompletion: z.number().int().nonnegative().optional(),
  tokensUsed: z.number().int().nonnegative().optional(),
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  cacheReadTokens: z.number().int().nonnegative().optional(),
  cacheWriteTokens: z.number().int().nonnegative().optional(),
  reasoningTokens: z.number().int().nonnegative().optional(),
  costUsd: z.number().nonnegative().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  degradedReason: DegradedReasonSchema.optional(),
  ...ProviderApiDiagnosticsSchema,
});

// WS-B10 (2026-07-30): mandatory unknown-item member — see ProviderUnknownEvent
// in packages/contracts/src/types/provider-runtime-events.ts for the rationale.
const ProviderUnknownEventSchema = z.object({
  kind: z.literal('unknown'),
  providerRef: ProviderNameSchema.optional(),
  rawType: z.string().min(1),
  payload: z.unknown(),
  receivedAt: z.number().int().nonnegative(),
});

// WS-B10: loop-guard seam. See ProviderToolUseObservedEvent/ProviderToolResultObservedEvent.
const ProviderToolUseObservedEventSchema = z.object({
  kind: z.literal('tool_use_observed'),
  toolName: z.string(),
  callId: z.string().optional(),
  argsHash: z.string().optional(),
  argsSummary: z.string(),
});

const ProviderToolResultObservedEventSchema = z.object({
  kind: z.literal('tool_result_observed'),
  callId: z.string().optional(),
  resultHash: z.string().optional(),
  resultSummary: z.string(),
  isError: z.boolean().optional(),
});

export const ProviderRuntimeEventSchema = z.discriminatedUnion('kind', [
  ProviderOutputEventSchema,
  ProviderToolUseEventSchema,
  ProviderToolResultEventSchema,
  ProviderStatusEventSchema,
  ProviderContextEventSchema,
  ProviderErrorEventSchema,
  ProviderExitEventSchema,
  ProviderSpawnedEventSchema,
  ProviderCompleteEventSchema,
  ProviderToolUseObservedEventSchema,
  ProviderToolResultObservedEventSchema,
  ProviderUnknownEventSchema,
]);

export const ProviderRuntimeEventEnvelopeSchema = z.object({
  eventId: z.string().uuid(),
  seq: z.number().int().nonnegative(),
  timestamp: z.number().int().nonnegative(),
  provider: ProviderNameSchema,
  instanceId: z.string().min(1),
  sessionId: z.string().optional(),
  model: RequiredModelIdSchema.optional(),
  adapterGeneration: z.number().int().nonnegative().optional(),
  turnId: z.string().optional(),
  raw: z.object({
    source: z.string().min(1).max(100),
    payload: z.unknown(),
  }).optional(),
  // WS-B10: must-not-persist marker honored by ProviderRuntimeEventBus.captureRawBackedEvent.
  ephemeral: z.boolean().optional(),
  // LT-728: Harness-published output marker; survives crash-recovery redaction.
  harnessPublished: z.literal(true).optional(),
  event: ProviderRuntimeEventSchema,
});
