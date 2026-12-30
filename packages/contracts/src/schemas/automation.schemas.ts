import { z } from 'zod';
import {
  FileAttachmentSchema,
  ModelIdSchema,
  WorkingDirectorySchema,
} from './common.schemas';

export const AutomationIdSchema = z.string().min(1).max(100);
export const AutomationRunIdSchema = z.string().min(1).max(100);
export const AutomationTriggerSchema = z.enum([
  'scheduled',
  'catchUp',
  'manual',
  'webhook',
  'channel',
  'providerRuntime',
  'orchestrationEvent',
]);
export const AutomationDeliveryModeSchema = z.enum(['notify', 'silent', 'localOnly']);
export const AutomationTriggerSourceSchema = z.object({
  type: AutomationTriggerSchema,
  id: z.string().max(200).optional(),
  eventType: z.string().max(200).optional(),
  deliveryId: z.string().max(500).optional(),
  instanceId: z.string().max(200).optional(),
  provider: z.string().max(100).optional(),
  channel: z.string().max(100).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const AutomationMissedRunPolicySchema = z.enum(['skip', 'notify', 'runOnce']);
export const AutomationReasoningEffortSchema = z.enum([
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'workflow',
]);

const AutomationFileAttachmentSchema = FileAttachmentSchema.extend({
  data: z.string().min(1),
});

export const AutomationScheduleSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('cron'),
    expression: z.string().min(1).max(200),
    timezone: z.string().min(1).max(100),
    endsAt: z.number().int().min(0).optional(),
  }),
  z.object({
    type: z.literal('oneTime'),
    runAt: z.number().int().min(0),
    timezone: z.string().min(1).max(100).optional(),
  }),
]);

export const AutomationWebhookFilterSchema = z.object({
  path: z.string().min(1).max(120).regex(/^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/),
  operator: z.enum(['equals', 'contains']),
  value: z.string().min(1).max(1_000),
});

export const AutomationConfiguredTriggerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('schedule') }),
  z.object({
    kind: z.literal('webhook'),
    routeId: z.string().min(1).max(100),
    filters: z.array(AutomationWebhookFilterSchema).max(10).default([]),
  }),
  // These two are accepted so an edit can send back what it was given. The store refuses to add, change or remove one.
  z.object({ kind: z.literal('mail'), watchId: z.string().min(1).max(100) }),
  z.object({ kind: z.literal('unsupported') }),
]);

export const AutomationExecutionAuthoritySchema = z.object({
  provider: z.enum(['claude', 'codex']), model: ModelIdSchema,
  modelTier: z.enum(['fast', 'balanced', 'powerful']),
  reasoningEffort: AutomationReasoningEffortSchema, yoloMode: z.boolean(),
}).strict();

export const AutomationActionSchema = z.object({
  executionAuthority: AutomationExecutionAuthoritySchema.optional(),
  prompt: z.string().min(1).max(500000),
  workingDirectory: WorkingDirectorySchema,
  provider: z.enum(['auto', 'claude', 'codex', 'antigravity', 'copilot', 'cursor', 'grok', 'opencode']).optional(),
  model: ModelIdSchema.optional(),
  agentId: z.string().max(100).optional(),
  yoloMode: z.boolean().optional(),
  reasoningEffort: AutomationReasoningEffortSchema.optional(),
  forceNodeId: z.string().uuid().optional(),
  attachments: z.array(AutomationFileAttachmentSchema).max(10).optional(),
  maxRunMinutes: z.number().int().min(1).optional(),
  maxProcessedTokens: z.number().int().min(1).max(1_000_000_000).optional(),
  slowWhenUnchanged: z.boolean().optional(),
  // WS5: spawn-loop action — the prompt becomes an autonomous loop goal.
  // verifyCommand may be blank: the WS6 verification-authority policy is
  // enforced at dispatch, where `prepareLoopStartConfig` adopts the working
  // directory's own verifier. A workspace with no verifier at all still fails
  // the run with that policy error rather than being blocked at save time.
  loop: z.object({
    verifyCommand: z.string().max(2000),
    isolateWorkspace: z.boolean().optional(),
    maxIterations: z.number().int().min(1).max(1000).optional(),
    maxCostCents: z.number().int().min(1).max(1_000_000).optional(),
    loopRecipe: z.string().min(1).max(100).optional(),
  }).optional(),
  systemAction: z.discriminatedUnion('type', [
    z.object({
      type: z.literal('loopProviderLimitResume'),
      loopRunId: z.string().min(1).max(200),
    }),
    z.object({
      type: z.literal('instanceProviderLimitResume'),
      instanceId: z.string().min(1).max(200),
      quotaBlind: z.boolean().optional(),
      resumePrompt: z.string().max(500000).optional(),
    }),
  ]).optional(),
  // LT-139: WS-C7's execution profile / contained-fallback fields existed on
  // the shared `AutomationAction` type and the renderer form
  // (`automations-page.component.ts`) but were never added here. Because
  // `z.object()` strips unknown keys by default, `validateIpcPayload()`
  // silently dropped both fields on every create/update, so an automation
  // built with "Contained" selected in the UI persisted and ran as
  // 'standard' (full host access) with no error — the exact silent
  // downgrade `AutomationExecutionProfile`'s own doc comment says must never
  // happen.
  executionProfile: z.enum(['standard', 'contained']).optional(),
  containedFallback: z.literal('fail').optional(),
  preCheck: z.union([
    z.object({
      command: z.string().trim().min(1).max(4000),
      onError: z.enum(['run-anyway', 'stop']).optional(),
    }),
    z.object({
      kind: z.enum(['folder', 'page']),
      target: z.string().trim().min(1).max(2000),
      onError: z.enum(['run-anyway', 'stop']).optional(),
    }).superRefine((check, ctx) => {
      if (check.kind !== 'page') return;
      let isHttps = false;
      try {
        isHttps = new URL(check.target).protocol === 'https:';
      } catch {
        // not an address at all
      }
      if (!isHttps) {
        ctx.addIssue({ code: 'custom', path: ['target'], message: 'A web page check needs an https:// address.' });
      }
    }),
  ]).optional(),
});

function validatePreCheck(
  value: { action?: Pick<z.infer<typeof AutomationActionSchema>, 'preCheck' | 'executionProfile' | 'forceNodeId'>; schedule?: z.infer<typeof AutomationScheduleSchema> },
  ctx: z.RefinementCtx,
): void {
  const preCheck = value.action?.preCheck;
  if (!preCheck) return;
  // A page test is a plain web request this app makes itself: it reads nothing on this computer, so the two rules
  // about this computer and the sandbox are for the shell and folder forms only.
  const readsThisComputer = !('kind' in preCheck && preCheck.kind === 'page');
  if (readsThisComputer && value.action?.forceNodeId) {
    ctx.addIssue({
      code: 'custom', path: ['action', 'preCheck'],
      message: 'Checks run on this computer only, so jobs pinned to another computer cannot have one.',
    });
  }
  if (readsThisComputer && value.action?.executionProfile === 'contained') {
    ctx.addIssue({
      code: 'custom', path: ['action', 'preCheck'],
      message: 'A check runs outside the sandbox, so contained jobs cannot have one.',
    });
  }
  if (value.schedule?.type === 'oneTime') {
    ctx.addIssue({
      code: 'custom', path: ['action', 'preCheck'],
      message: 'A check compares against the previous successful run, so it needs a recurring schedule.',
    });
  }
}

/** Reusable at persistence and dispatch, including hydrated attachment shapes. */
export const AutomationPreCheckPolicySchema = z.object({
  // Persisted placement may use a worker name; this policy needs its presence, not wire-format validation.
  action: AutomationActionSchema.pick({ preCheck: true, executionProfile: true }).extend({ forceNodeId: z.string().optional() }),
  schedule: AutomationScheduleSchema,
}).superRefine(validatePreCheck);

export const AutomationDestinationSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('newInstance'),
  }),
  z.object({
    kind: z.literal('thread'),
    instanceId: z.string().min(1).max(200),
    sessionId: z.string().min(1).max(200).optional(),
    historyEntryId: z.string().min(1).max(200).optional(),
    reviveIfArchived: z.boolean().default(true),
  }),
]);

/**
 * Automation descriptions are operational notes, not labels — the real ones in
 * use run to well over a thousand characters ("PAUSED 2026-08-01 because …,
 * original description: …"). The previous 1000 cap was below real usage AND
 * disagreed with the write path: the MCP tools cap `description` at **2000**
 * (`orchestrator-automation-tools.ts`) and do NOT validate against
 * `AutomationCreatePayloadSchema` the way the IPC path does. So a 1001–2000
 * char description saved successfully and then failed THIS schema on the
 * `automation:changed` renderer event, which `validateRendererEventPayload`
 * drops — the automation changed on disk while the Automations UI silently kept
 * showing the old one. Observed live on 2026-08-01.
 *
 * Raised rather than truncated: clipping the write would destroy the note.
 * Bounded, not unbounded — this still rejects a runaway payload, and 8000 sits
 * clear of the 2000 write cap so the two cannot disagree again.
 */
const AUTOMATION_DESCRIPTION_MAX = 8_000;

export const AutomationCreatePayloadSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(AUTOMATION_DESCRIPTION_MAX).optional(),
  enabled: z.boolean().optional(),
  schedule: AutomationScheduleSchema,
  trigger: AutomationConfiguredTriggerSchema.optional(),
  missedRunPolicy: AutomationMissedRunPolicySchema.optional(),
  concurrencyPolicy: z.enum(['skip', 'queue']).optional(),
  destination: AutomationDestinationSchema.default({ kind: 'newInstance' }),
  action: AutomationActionSchema.omit({ executionAuthority: true }),
  hidden: z.boolean().optional(),
}).superRefine(validatePreCheck);

export const AutomationUpdatePayloadSchema = z.object({
  id: AutomationIdSchema,
  updates: z.object({
    name: z.string().min(1).max(200).optional(),
    description: z.string().max(AUTOMATION_DESCRIPTION_MAX).optional(),
    enabled: z.boolean().optional(),
    schedule: AutomationScheduleSchema.optional(),
    trigger: AutomationConfiguredTriggerSchema.optional(),
    missedRunPolicy: AutomationMissedRunPolicySchema.optional(),
    concurrencyPolicy: z.enum(['skip', 'queue']).optional(),
    destination: AutomationDestinationSchema.optional(),
    // Explicit undefined also clears a saved ceiling when the store merges human form edits.
    action: AutomationActionSchema.omit({ executionAuthority: true })
      .transform(action => ({ ...action, executionAuthority: undefined })).optional(),
    active: z.boolean().optional(),
    hidden: z.boolean().optional(),
    dismissModelHint: z.literal(true).optional(),
    resolveNote: z.object({ id: z.string().min(1).max(200), putBack: z.literal(true).optional() }).optional(),
  }).superRefine(validatePreCheck),
});

export const AutomationGetPayloadSchema = z.object({
  id: AutomationIdSchema,
});

export const AutomationDeletePayloadSchema = z.object({
  id: AutomationIdSchema,
});

export const AutomationRunNowPayloadSchema = z.object({
  id: AutomationIdSchema,
  idempotencyKey: z.string().max(500).optional(),
  triggerSource: AutomationTriggerSourceSchema.optional(),
  deliveryMode: AutomationDeliveryModeSchema.optional(),
});

export const AutomationCancelPendingPayloadSchema = z.object({
  id: AutomationIdSchema,
});

export const AutomationListRunsPayloadSchema = z.object({
  automationId: AutomationIdSchema.optional(),
  limit: z.number().int().min(1).max(500).optional(),
});

export const AutomationMarkSeenPayloadSchema = z.object({
  automationId: AutomationIdSchema.optional(),
  runId: AutomationRunIdSchema.optional(),
  all: z.literal(true).optional(),
}).refine((value) => value.automationId || value.runId || value.all, {
  message: 'automationId, runId, or all is required',
});

export const AutomationPreflightPayloadSchema = z.object({
  workingDirectory: WorkingDirectorySchema,
  prompt: z.string().min(1).max(500000),
  provider: z.enum(['auto', 'claude', 'codex', 'antigravity', 'copilot', 'cursor', 'grok', 'opencode']).optional(),
  model: ModelIdSchema.optional(),
  yoloMode: z.boolean().optional(),
  expectedUnattended: z.boolean().optional(),
  forceNodeId: z.string().uuid().optional(),
});

export const AutomationMonitorStateSchema = z.object({
  intervalMultiplier: z.number().int().min(1).max(4),
  quietRuns: z.number().int().nonnegative(),
  modelHintDismissed: z.boolean(),
  quietTokens: z.number().int().nonnegative().optional(),
  modelMove: z.enum(['moved', 'returned']).optional(),
});

export const AutomationNoteSchema = z.object({
  id: z.string().min(1).max(200),
  kind: z.enum(['limit-hit', 'model-moved', 'instructions-changed', 'email-rule-ended']),
  text: z.string().min(1).max(2000),
  createdAt: z.number().int().nonnegative(),
});

export const AutomationSchema = z.object({
  id: AutomationIdSchema,
  name: z.string().min(1).max(200),
  description: z.string().max(AUTOMATION_DESCRIPTION_MAX).optional(),
  enabled: z.boolean(),
  active: z.boolean(),
  workspaceId: z.string().min(1).max(1000),
  schedule: AutomationScheduleSchema,
  trigger: AutomationConfiguredTriggerSchema,
  missedRunPolicy: AutomationMissedRunPolicySchema,
  concurrencyPolicy: z.enum(['skip', 'queue']),
  destination: AutomationDestinationSchema,
  action: AutomationActionSchema,
  nextFireAt: z.number().int().nonnegative().nullable(),
  lastFiredAt: z.number().int().nonnegative().nullable(),
  lastRunId: AutomationRunIdSchema.nullable(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  unreadRunCount: z.number().int().nonnegative().optional(),
  consecutiveFailures: z.number().int().nonnegative().optional(),
  lastFailureAt: z.number().int().nonnegative().nullable().optional(),
  lastFailureReason: z.string().nullable().optional(),
  failureGraceStartedAt: z.number().int().nonnegative().nullable().optional(),
  hidden: z.boolean().optional(),
  monitorState: AutomationMonitorStateSchema.optional(),
  notes: z.array(AutomationNoteSchema).optional(),
});

const AutomationConfigSnapshotSchema = z.object({
  name: z.string().min(1).max(200),
  schedule: AutomationScheduleSchema,
  trigger: AutomationConfiguredTriggerSchema,
  missedRunPolicy: AutomationMissedRunPolicySchema,
  concurrencyPolicy: z.enum(['skip', 'queue']),
  destination: AutomationDestinationSchema,
  // Run snapshots include runtime check notes and are copied intact on retry.
  // Generated notes have no total authoring bound; this read-side field keeps
  // their complete persisted text. AutomationActionSchema still bounds writes.
  action: AutomationActionSchema.extend({ prompt: z.string().min(1) }),
  hidden: z.boolean().optional(),
});

export const AutomationResultSchema = z.object({
  outcome: z.enum(['no_change', 'done', 'needs_attention']),
  notify: z.boolean(),
}).strict();
export type AutomationResult = z.infer<typeof AutomationResultSchema>;



export const AutomationRunSchema = z.object({
  nextRetryAt: z.number().int().nonnegative().nullable().optional(),
  id: AutomationRunIdSchema,
  automationId: AutomationIdSchema,
  status: z.enum(['pending', 'running', 'succeeded', 'failed', 'skipped', 'cancelled', 'needs-attention']),
  trigger: AutomationTriggerSchema,
  scheduledAt: z.number().int().nonnegative(),
  startedAt: z.number().int().nonnegative().nullable(),
  finishedAt: z.number().int().nonnegative().nullable(),
  instanceId: z.string().min(1).max(200).nullable(),
  threadPromptDelivered: z.boolean().nullable().optional(),
  loopRunId: z.string().min(1).max(200).nullable(),
  error: z.string().nullable(),
  outputSummary: z.string().nullable(),
  outputFullRef: z.string().nullable(),
  idempotencyKey: z.string().nullable(),
  triggerSource: AutomationTriggerSourceSchema.nullable(),
  deliveryMode: AutomationDeliveryModeSchema,
  seenAt: z.number().int().nonnegative().nullable(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  configSnapshot: AutomationConfigSnapshotSchema.nullable(),
  outcome: z.enum(['no-change', 'changed', 'first-check', 'check-failed', 'quiet', 'partial']).nullable().optional(),
  attempt: z.number().int().positive(),
  maxAttempts: z.number().int().positive(),
  result: AutomationResultSchema.nullable().optional(),
  processedTokens: z.number().nonnegative().optional(),
});

export const AutomationChangedEventSchema = z.object({
  automation: AutomationSchema.nullable(),
  automationId: AutomationIdSchema,
  type: z.enum(['created', 'updated', 'deleted']),
}).strict();

export const AutomationRunChangedEventSchema = z.object({
  run: AutomationRunSchema,
  automationId: AutomationIdSchema,
  updateKind: z.literal('delivery-evidence').optional(),
}).strict();

export type AutomationCreatePayload = z.infer<typeof AutomationCreatePayloadSchema>;
export type AutomationUpdatePayload = z.infer<typeof AutomationUpdatePayloadSchema>;
export type AutomationGetPayload = z.infer<typeof AutomationGetPayloadSchema>;
export type AutomationDeletePayload = z.infer<typeof AutomationDeletePayloadSchema>;
export type AutomationRunNowPayload = z.infer<typeof AutomationRunNowPayloadSchema>;
export type AutomationListRunsPayload = z.infer<typeof AutomationListRunsPayloadSchema>;
export type AutomationMarkSeenPayload = z.infer<typeof AutomationMarkSeenPayloadSchema>;
export type AutomationPreflightPayload = z.infer<typeof AutomationPreflightPayloadSchema>;
