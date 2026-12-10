/**
 * Orchestrator automation MCP tools.
 *
 * The automation-management slice of the orchestrator-tools MCP surface:
 * `create_automation`, `list_automations`, `delete_automation`,
 * `update_automation`, and `postpone_automation`. Extracted from
 * `orchestrator-tools.ts` to keep that file under the LOC ceiling; the schemas
 * and types are re-exported from there so existing import sites stay stable.
 *
 * Every tool defers the actual work to an injected function (wired in
 * `orchestrator-tools-step.ts`) so this module never imports the automation
 * store/scheduler singletons directly.
 */

import { z } from 'zod';
import { AutomationResultSchema, AutomationActionSchema, type AutomationResult } from '@contracts/schemas/automation';
// LT-031 sibling: these MUST be the same bounds the entity/event schemas use.
// The MCP write path does NOT validate against AutomationCreatePayloadSchema
// (unlike the IPC path), so a looser arg cap here writes successfully and then
// fails `AutomationChangedEventSchema` — the event is dropped and the UI goes
// stale with no error. `workingDirectory` was 10_000 here against a 1_000 entity
// bound; a path that long exceeds PATH_MAX on every supported platform anyway.
import { ModelIdSchema, WorkingDirectorySchema } from '@contracts/schemas/common';
import type { McpServerToolDefinition } from './mcp-server-tools';
import type { SpawnRemoteInstanceMeta } from './orchestrator-tools';

/**
 * A built-in test that decides whether a scheduled run starts the AI: a folder or an https web page. It carries no
 * shell command, so an agent may set it; the shell form stays on the Automations page.
 */
const SkipWhenUnchangedSchema = z.object({
  kind: z.enum(['folder', 'page']),
  target: z.string().trim().min(1).max(2000),
}).strict();

const UNTIL_DESCRIPTION = "Last day this repeating job may run, in the job's time zone. Leave out for no end.";
const UntilDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'until must be a date like 2027-03-31.');

export const CreateAutomationArgsSchema = z
  .object({
    /** Short title for the automation (e.g. "Daily PR review"). */
    name: z.string().min(1).max(200),
    /** The instruction the scheduled agent runs each time it fires. */
    prompt: z.string().min(1).max(100_000),
    /**
     * Standard 5-field cron expression (minute hour day-of-month month
     * day-of-week) for a recurring automation. Provide this OR `runAt`.
     * Examples: daily at 8pm = "0 20 * * *"; weekdays at 9am = "0 9 * * 1-5".
     */
    cron: z.string().min(1).max(200).optional(),
    /** ISO-8601 timestamp for a one-time automation. Provide this OR `cron`. */
    runAt: z.string().min(1).max(100).optional(),
    /** IANA timezone (e.g. "America/New_York"). Defaults to the app's timezone. */
    timezone: z.string().min(1).max(100).optional(),
    /** Last day a repeating job may run (YYYY-MM-DD), in the job's time zone. */
    until: UntilDateSchema.optional(),
    /**
     * Absolute working directory the automation runs in. Optional — defaults to
     * the calling chat's project folder.
     */
    workingDirectory: WorkingDirectorySchema.optional(),
    /** Optional human-readable description. */
    description: z.string().max(2000).optional(),
    /** CLI provider to run with (defaults to standard Claude Opus latest). */
    provider: z.enum(['claude', 'codex', 'gemini', 'antigravity', 'copilot', 'cursor', 'grok', 'opencode']).optional(),
    /** Explicit choices are retained, subject to the calling session's limits. */
    model: ModelIdSchema.refine(value => value.length > 0, {
      message: 'String must contain at least 1 character(s)',
    }).optional(),
    reasoningEffort: AutomationActionSchema.shape.reasoningEffort,
    yoloMode: AutomationActionSchema.shape.yoloMode,
    agentId: AutomationActionSchema.shape.agentId,
    missedRunPolicy: z.enum(['skip', 'notify', 'runOnce']).optional(),
    concurrencyPolicy: z.enum(['skip', 'queue']).optional(),
    /** Whether the automation is active immediately. Defaults to true. */
    enabled: z.boolean().optional(),
    /**
     * Keep this automation's sessions out of the project rail. Set it for work
     * whose real output lands elsewhere — a health check that only matters when
     * it fails, or a run that delivers an email or a board card.
     *
     * Hidden is quiet, not invisible: the Automations page still shows the
     * automation and every run, and a run that fails or stops for permission is
     * shown in the rail anyway. Defaults to false (visible).
     */
    hidden: z.boolean().optional(),
    maxRunMinutes: AutomationActionSchema.shape.maxRunMinutes,
    maxProcessedTokens: AutomationActionSchema.shape.maxProcessedTokens,
    slowWhenUnchanged: AutomationActionSchema.shape.slowWhenUnchanged,
    skipWhenUnchanged: SkipWhenUnchangedSchema.optional(),
    confirmedByUser: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (!value.cron?.trim() && !value.runAt?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['cron'],
        message: 'Provide either "cron" (recurring) or "runAt" (one-time ISO-8601 timestamp).',
      });
    }
  });

export type CreateAutomationArgs = z.infer<typeof CreateAutomationArgsSchema>;

export interface CreateAutomationResult {
  id: string;
  name: string;
  /** Human-readable schedule summary, e.g. "cron 0 20 * * * (UTC)". */
  scheduleSummary: string;
  /** Epoch ms of the next scheduled run, or null when disabled/none. */
  nextRunAt: number | null;
  enabled: boolean;
  workingDirectory: string;
  /**
   * True when an equivalent active automation already existed and was reused
   * instead of creating a duplicate (same workspace + schedule + prompt +
   * provider). Absent/false on a genuine create.
   */
  reused?: boolean;
}

/**
 * Injected by the parent process (see orchestrator-tools-step.ts). Creates a
 * scheduled automation via the shared create+schedule service. Kept injected so
 * this module never imports the automation store/scheduler singletons directly.
 */
export type CreateAutomationFn = (
  args: CreateAutomationArgs,
  meta?: SpawnRemoteInstanceMeta,
) => Promise<CreateAutomationResult>;

export const ListAutomationsArgsSchema = z.object({}).strict();

export type ListAutomationsArgs = z.infer<typeof ListAutomationsArgsSchema>;

export interface AutomationSummaryToolInfo {
  id: string;
  name: string;
  description?: string;
  scheduleSummary: string;
  enabled: boolean;
  nextRunAt: number | null;
  lastRunAt: number | null;
  workingDirectory: string;
}

export interface ListAutomationsResult {
  count: number;
  automations: AutomationSummaryToolInfo[];
}

export type ListAutomationsFn = () => Promise<ListAutomationsResult>;

/**
 * Shared result shape for the automation-mutation tools (`update_automation`,
 * `postpone_automation`). Mirrors {@link CreateAutomationResult} so an agent
 * gets a consistent confirmation (id, schedule summary, next run) regardless of
 * which mutation it performed.
 */
export interface AutomationMutationResult {
  id: string;
  name: string;
  /** Human-readable schedule summary, e.g. "cron 0 20 * * * (UTC)". */
  scheduleSummary: string;
  /** Epoch ms of the next scheduled run, or null when disabled/none. */
  nextRunAt: number | null;
  enabled: boolean;
  workingDirectory: string;
}

export type UpdateAutomationResult = AutomationMutationResult;
export type PostponeAutomationResult = AutomationMutationResult;

export const DeleteAutomationArgsSchema = z
  .object({
    /** Id of the automation to delete (from list_automations). */
    id: z.string().min(1),
  })
  .strict();

export type DeleteAutomationArgs = z.infer<typeof DeleteAutomationArgsSchema>;

export interface DeleteAutomationResult {
  id: string;
  /** Name of the deleted automation (for confirmation). */
  name: string;
  deleted: true;
  /**
   * Ids of in-flight runs that were detached when the automation was deleted.
   * The runs' instances keep going; they're just no longer tracked as the
   * automation's runs. Empty when nothing was running.
   */
  detachedInstanceIds: string[];
}

/**
 * Injected by the parent process. Permanently deletes an automation and tears
 * down its schedule/retry timers. Kept injected for the same reason as
 * {@link CreateAutomationFn}.
 */
export type DeleteAutomationFn = (
  args: DeleteAutomationArgs,
) => Promise<DeleteAutomationResult>;

export const UpdateAutomationArgsSchema = z
  .object({
    /** Id of the automation to update (from list_automations). */
    id: z.string().min(1),
    /** New title. Omit to leave unchanged. */
    name: z.string().min(1).max(200).optional(),
    /** New instruction the scheduled agent runs each fire. Omit to leave unchanged. */
    prompt: z.string().min(1).max(100_000).optional(),
    /** New human-readable description. Omit to leave unchanged. */
    description: z.string().max(2000).optional(),
    /**
     * New recurring schedule (5-field cron). Provide this OR `runAt`, not both.
     * Omit both to leave the schedule unchanged.
     */
    cron: z.string().min(1).max(200).optional(),
    /** New one-time schedule (ISO-8601). Provide this OR `cron`, not both. */
    runAt: z.string().min(1).max(100).optional(),
    /** New IANA timezone. Omit to keep the existing timezone. */
    timezone: z.string().min(1).max(100).optional(),
    /** New last day a repeating job may run (YYYY-MM-DD), in the job's time zone. */
    until: UntilDateSchema.optional(),
    /** New absolute working directory. Omit to leave unchanged. */
    workingDirectory: WorkingDirectorySchema.optional(),
    /** New CLI provider. Omit to leave unchanged. */
    provider: z.enum(['claude', 'codex', 'gemini', 'antigravity', 'copilot', 'cursor', 'grok', 'opencode']).optional(),
    /** New model override for the spawned agent. Omit to leave unchanged. */
    model: ModelIdSchema.refine((value) => value.length > 0, {
      message: 'String must contain at least 1 character(s)',
    }).optional(),
    /** New reasoning-effort level for the spawned agent. Omit to leave unchanged. */
    reasoningEffort: z
      .enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'workflow'])
      .optional(),
    /** Whether each run executes with auto-approval (yolo) mode. Omit to leave unchanged. */
    yoloMode: z.boolean().optional(),
    /** What to do when a scheduled fire was missed (app/machine asleep). Omit to leave unchanged. */
    missedRunPolicy: z.enum(['skip', 'notify', 'runOnce']).optional(),
    /** What to do when a previous run is still in flight at the next fire. Omit to leave unchanged. */
    concurrencyPolicy: z.enum(['skip', 'queue']).optional(),
    /**
     * Enable (resume) or disable (pause) the automation. Disabling stops it
     * firing without deleting it; enabling resumes the schedule.
     */
    enabled: z.boolean().optional(),
    /**
     * Keep this automation's sessions out of the project rail. Use it for work
     * whose real output lands elsewhere — a health check that only matters when
     * it fails, or a run that delivers an email or a board card.
     *
     * Hidden is quiet, not invisible: the Automations page still shows the
     * automation and every run, and a run that fails or stops for permission is
     * shown in the rail anyway. Omit to leave unchanged.
     */
    hidden: z.boolean().optional(),
    maxRunMinutes: AutomationActionSchema.shape.maxRunMinutes,
    maxProcessedTokens: AutomationActionSchema.shape.maxProcessedTokens,
    slowWhenUnchanged: AutomationActionSchema.shape.slowWhenUnchanged,
    /** Set the test, or `null` to clear it. Omit to leave unchanged. */
    skipWhenUnchanged: SkipWhenUnchangedSchema.nullable().optional(),
    confirmedByUser: z.boolean().optional(),
    /** Only when you change the instructions of a job the user wrote without being asked: one short sentence on what you changed and why. Send it with a new prompt and nothing else. Harness shows it to the user once, with a button to put the job back. */
    decisionNote: z.string().min(1).max(200).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.cron?.trim() && value.runAt?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['cron'],
        message: 'Provide either "cron" or "runAt", not both.',
      });
    }
    if (value.decisionNote !== undefined
      && (value.prompt === undefined || Object.entries(value).some(([key, field]) => field !== undefined && !['id', 'prompt', 'decisionNote'].includes(key)))) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['decisionNote'], message: 'decisionNote goes with a new prompt and nothing else.' });
    }
  });

export type UpdateAutomationArgs = z.infer<typeof UpdateAutomationArgsSchema>;

/**
 * Injected by the parent process. Applies a partial update to an existing
 * automation and reschedules it. Kept injected for the same reason as
 * {@link CreateAutomationFn}.
 */
export type UpdateAutomationFn = (
  args: UpdateAutomationArgs,
  meta?: SpawnRemoteInstanceMeta,
) => Promise<UpdateAutomationResult>;

export const PostponeAutomationArgsSchema = z
  .object({
    /** Id of the automation to postpone (from list_automations). */
    id: z.string().min(1),
    /**
     * Absolute new next-run time (ISO-8601). Provide this OR `delayMinutes`.
     */
    untilIso: z.string().min(1).max(100).optional(),
    /**
     * Push the next run this many minutes later than its current scheduled
     * time (or later than now, whichever is later). Provide this OR `untilIso`.
     */
    delayMinutes: z.number().int().positive().max(525_600).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const hasUntil = Boolean(value.untilIso?.trim());
    const hasDelay = value.delayMinutes !== undefined;
    if (hasUntil === hasDelay) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['untilIso'],
        message: 'Provide exactly one of "untilIso" or "delayMinutes".',
      });
    }
  });

export type PostponeAutomationArgs = z.infer<typeof PostponeAutomationArgsSchema>;

/**
 * Injected by the parent process. Pushes an automation's next run to a later
 * time (a one-shot delay for recurring automations; a reschedule for one-time
 * ones). Kept injected for the same reason as {@link CreateAutomationFn}.
 */
export type PostponeAutomationFn = (
  args: PostponeAutomationArgs,
  meta?: SpawnRemoteInstanceMeta,
) => Promise<PostponeAutomationResult>;

/**
 * Narrow slice of the orchestrator-tool runtime context that the automation
 * tools need. {@link OrchestratorToolRuntimeContext} satisfies it structurally.
 */
export interface AutomationToolContext {
  instanceId?: string | null;
  automationResult?: (result: AutomationResult, meta: { callerInstanceId: string | null }) => Promise<unknown> | unknown;
  createAutomation?: CreateAutomationFn | null;
  listAutomations?: ListAutomationsFn | null;
  deleteAutomation?: DeleteAutomationFn | null;
  updateAutomation?: UpdateAutomationFn | null;
  postponeAutomation?: PostponeAutomationFn | null;
}

/**
 * Build the automation-management MCP tool definitions. Spread into the full
 * orchestrator tool list by `createOrchestratorToolDefinitions`.
 */
export function createAutomationToolDefinitions(
  context: AutomationToolContext,
): McpServerToolDefinition[] {
  return [
    {
      name: 'automation_result',
      description: 'Report the outcome of this scheduled job. Use no_change when nothing needs action, done for completed work, or needs_attention when a human should look. Set notify explicitly. Available from the first turn; do not infer failure from ordinary text.',
      inputSchema: { type: 'object', properties: {
        outcome: { type: 'string', enum: ['no_change', 'done', 'needs_attention'] }, notify: { type: 'boolean' },
      }, required: ['outcome', 'notify'], additionalProperties: false },
      handler: async (args) => {
        const result = AutomationResultSchema.parse(args);
        if (!context.automationResult) throw new Error('automation_result is unavailable in this process');
        return context.automationResult(result, { callerInstanceId: context.instanceId ?? null });
      },
    },
    {
      name: 'create_automation',
      description:
        'Schedule recurring or one-time work in Harness: reminders, scheduled checks and other later tasks. Each run starts a fresh agent on this machine with this chat\'s tools, including the Browser Gateway and signed-in Chrome. Harness and that browser must be available. Keep scheduling here rather than in CLI schedulers (/schedule, CronCreate): their cloud jobs lack these tools and sign-ins and cannot be managed in Harness. Supply cron or runAt; workingDirectory defaults to this chat\'s project. Returns id, schedule summary and next run time.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Short title for the automation.' },
          prompt: {
            type: 'string',
            description: 'The instruction the scheduled agent runs each time it fires.',
          },
          cron: {
            type: 'string',
            description:
              'Standard 5-field cron expression for a recurring schedule (minute hour day-of-month month day-of-week). Provide this OR runAt. E.g. daily at 8pm = "0 20 * * *"; weekdays at 9am = "0 9 * * 1-5".',
          },
          runAt: {
            type: 'string',
            description: 'ISO-8601 timestamp for a one-time automation. Provide this OR cron.',
          },
          timezone: {
            type: 'string',
            description: 'IANA timezone (e.g. "America/New_York"). Defaults to the app timezone.',
          },
          until: {
            type: 'string',
            description: UNTIL_DESCRIPTION,
          },
          workingDirectory: {
            type: 'string',
            description:
              "Absolute working directory the automation runs in. Optional — defaults to the calling chat's project folder.",
          },
          description: { type: 'string', description: 'Optional human-readable description.' },
          provider: {
            type: 'string',
            enum: ['claude', 'codex', 'gemini', 'antigravity', 'copilot', 'cursor', 'grok', 'opencode'],
            description:
              'Omit to inherit the calling provider. For default/Claude check jobs with no model, the default is Sonnet at low effort unless the caller uses a fast model.',
          },
          model: { type: 'string', description: 'Model for every run. An explicit choice is retained even for a check or monitor, within this session\'s model limits.' },
          reasoningEffort: { type: 'string', enum: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'workflow'],
            description: 'Reasoning effort for every run, within this session\'s effort limit. An explicit choice overrides the check-job default.' },
          yoloMode: { type: 'boolean', description: 'Auto-approve each run. Cannot be enabled if this session cannot auto-approve.' },
          agentId: { type: 'string', maxLength: 100, description: 'Agent to use for each run.' },
          missedRunPolicy: { type: 'string', enum: ['skip', 'notify', 'runOnce'], description: 'What to do when a scheduled run was missed.' },
          concurrencyPolicy: { type: 'string', enum: ['skip', 'queue'], description: 'What to do when the previous run is still going.' },
          enabled: {
            type: 'boolean',
            description: 'Whether the automation is active immediately. Defaults to true.',
          },
          maxRunMinutes: { type: 'integer', minimum: 1, description: 'Run time limit in minutes. New jobs default to 90.' },
          maxProcessedTokens: { type: 'integer', minimum: 1, maximum: 1000000000, description: 'Processed-token cap for input plus cache reads and writes. Output is counted separately.' },
          slowWhenUnchanged: { type: 'boolean', description: 'Opt in to checking up to four times less often while the job keeps ending with nothing to report.' },
          skipWhenUnchanged: {
            type: 'object',
            description: 'Before each scheduled run, look at this folder or web page; if nothing changed since the last successful run, do not start the AI.',
            properties: { kind: { type: 'string', enum: ['folder', 'page'] }, target: { type: 'string', description: 'A folder inside the job folder, or an https address.' } },
            required: ['kind', 'target'],
            additionalProperties: false,
          },
          hidden: {
            type: 'boolean',
            description:
              'Hide sessions from the project rail when their output lands elsewhere. Automations still shows all runs; failures and permission waits appear in the rail. Defaults to false.',
          },
          confirmedByUser: {
            type: 'boolean',
            description: 'Set true only after James has agreed in this chat to a schedule that starts a new AI session more than 24 times a day.',
          },
        },
        required: ['name', 'prompt'],
        additionalProperties: false,
      },
      handler: async (args) => {
        const parsed = CreateAutomationArgsSchema.parse(args);
        if (!context.createAutomation) {
          throw new Error(
            'create_automation is unavailable: automation creation is not wired in this process',
          );
        }
        return context.createAutomation(parsed, {
          callerInstanceId: context.instanceId ?? null,
        });
      },
    },
    {
      name: 'list_automations',
      description:
        'List the scheduled automations configured in Harness, with their schedule, enabled state, next/last run times, and working directory. Read-only. Use this to check what automations already exist before creating or describing them.',
      inputSchema: {
        type: 'object',
        properties: {},
        required: [],
        additionalProperties: false,
      },
      handler: async (args) => {
        ListAutomationsArgsSchema.parse(args);
        if (!context.listAutomations) {
          throw new Error(
            'list_automations is unavailable: automation listing is not wired in this process',
          );
        }
        return context.listAutomations();
      },
    },
    {
      name: 'delete_automation',
      description:
        'Permanently delete a scheduled automation in Harness by its id. Use this when the user asks to "delete", "remove", or "get rid of" an automation. This cannot be undone — the automation and its schedule are removed. Any run currently in flight keeps running but is detached. To temporarily stop an automation without deleting it, use update_automation with enabled:false instead. Call list_automations first to find the id. Returns the deleted automation\'s id and name.',
      inputSchema: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description: 'Id of the automation to delete (from list_automations).',
          },
        },
        required: ['id'],
        additionalProperties: false,
      },
      handler: async (args) => {
        const parsed = DeleteAutomationArgsSchema.parse(args);
        if (!context.deleteAutomation) {
          throw new Error(
            'delete_automation is unavailable: automation deletion is not wired in this process',
          );
        }
        return context.deleteAutomation(parsed);
      },
    },
    {
      name: 'update_automation',
      description:
        'Update an existing Harness automation by its id. Use this to change an automation\'s prompt, name, description, schedule (cron or one-time runAt), timezone, working directory, provider, or to pause/resume it (enabled:false disables without deleting, enabled:true resumes). Only the fields you provide change; omit the rest. Provide cron OR runAt (not both) to change the schedule. Call list_automations first to find the id. Returns the updated automation\'s schedule summary and next run time.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Id of the automation to update (from list_automations).' },
          name: { type: 'string', description: 'New title. Omit to leave unchanged.' },
          prompt: {
            type: 'string',
            description: 'New instruction the scheduled agent runs each fire. Omit to leave unchanged.',
          },
          description: { type: 'string', description: 'New human-readable description. Omit to leave unchanged.' },
          cron: {
            type: 'string',
            description:
              'New 5-field cron expression for a recurring schedule. Provide this OR runAt. Omit both to leave the schedule unchanged.',
          },
          runAt: {
            type: 'string',
            description: 'New ISO-8601 timestamp for a one-time schedule. Provide this OR cron.',
          },
          timezone: {
            type: 'string',
            description: 'New IANA timezone (e.g. "America/New_York"). Omit to keep the existing timezone.',
          },
          until: {
            type: 'string',
            description: UNTIL_DESCRIPTION,
          },
          workingDirectory: {
            type: 'string',
            description: 'New absolute working directory. Omit to leave unchanged.',
          },
          provider: {
            type: 'string',
            enum: ['claude', 'codex', 'gemini', 'antigravity', 'copilot', 'cursor', 'grok', 'opencode'],
            description: 'New CLI provider. Omit to leave unchanged.',
          },
          model: {
            type: 'string',
            description:
              'New model override for the spawned agent. Omit to leave unchanged. Leaving an automation with no pinned model is a supported state, not a trap: it then follows the user\'s favourite model for its provider, resolved at fire time (reordering favourites redirects it on its next run). Pin a model only when the user wants that exact model every run.',
          },
          reasoningEffort: {
            type: 'string',
            enum: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'workflow'],
            description: 'New reasoning-effort level for the spawned agent. Omit to leave unchanged.',
          },
          yoloMode: {
            type: 'boolean',
            description:
              'Whether each run executes with auto-approval (yolo) mode. Omit to leave unchanged.',
          },
          missedRunPolicy: {
            type: 'string',
            enum: ['skip', 'notify', 'runOnce'],
            description:
              'What to do when a scheduled fire was missed (app/machine asleep). Omit to leave unchanged.',
          },
          concurrencyPolicy: {
            type: 'string',
            enum: ['skip', 'queue'],
            description:
              'What to do when a previous run is still in flight at the next fire. Omit to leave unchanged.',
          },
          enabled: {
            type: 'boolean',
            description:
              'Enable (resume) or disable (pause) the automation without deleting it. Omit to leave unchanged.',
          },
          maxRunMinutes: { type: 'integer', minimum: 1, description: 'Run time limit in minutes. New jobs default to 90.' },
          maxProcessedTokens: { type: 'integer', minimum: 1, maximum: 1000000000, description: 'Processed-token cap for input plus cache reads and writes. Output is counted separately.' },
          slowWhenUnchanged: { type: 'boolean', description: 'Opt in to checking up to four times less often while the job keeps ending with nothing to report.' },
          skipWhenUnchanged: {
            type: ['object', 'null'],
            description: 'Before each scheduled run, look at this folder or web page; if nothing changed since the last successful run, do not start the AI. null clears it.',
            properties: { kind: { type: 'string', enum: ['folder', 'page'] }, target: { type: 'string', description: 'A folder inside the job folder, or an https address.' } },
            required: ['kind', 'target'],
            additionalProperties: false,
          },
          hidden: {
            type: 'boolean',
            description:
              'Hide sessions from the project rail when their output lands elsewhere. Automations still shows all runs; failures and permission waits appear in the rail. Omit to leave unchanged.',
          },
          confirmedByUser: {
            type: 'boolean',
            description: 'Set true only after James has agreed in this chat to this faster schedule.',
          },
          decisionNote: { type: 'string', minLength: 1, maxLength: 200, description: 'Only when you change the instructions of a job the user wrote without being asked: one short sentence on what you changed and why. Send it with a new prompt and nothing else. Harness shows it to the user once, with a button to put the job back.' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      handler: async (args) => {
        const parsed = UpdateAutomationArgsSchema.parse(args);
        if (!context.updateAutomation) {
          throw new Error(
            'update_automation is unavailable: automation updates are not wired in this process',
          );
        }
        return context.updateAutomation(parsed, { callerInstanceId: context.instanceId ?? null });
      },
    },
    {
      name: 'postpone_automation',
      description:
        'Postpone (delay/snooze) a Harness automation\'s next run to a later time. Use this when the user asks to "postpone", "delay", "snooze", or "push back" an automation. For a one-time automation this reschedules its single run; for a recurring automation it skips ahead to the new time once and then resumes its normal cadence. Provide exactly one of untilIso (an absolute ISO-8601 time) or delayMinutes (relative push). Call list_automations first to find the id. Returns the new next run time.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Id of the automation to postpone (from list_automations).' },
          untilIso: {
            type: 'string',
            description: 'Absolute new next-run time (ISO-8601). Provide this OR delayMinutes.',
          },
          delayMinutes: {
            type: 'integer',
            minimum: 1,
            maximum: 525600,
            description:
              'Push the next run this many minutes later than its current scheduled time (or later than now). Provide this OR untilIso.',
          },
        },
        required: ['id'],
        additionalProperties: false,
      },
      handler: async (args) => {
        const parsed = PostponeAutomationArgsSchema.parse(args);
        if (!context.postponeAutomation) {
          throw new Error(
            'postpone_automation is unavailable: automation postponement is not wired in this process',
          );
        }
        return context.postponeAutomation(parsed, { callerInstanceId: context.instanceId ?? null });
      },
    },
  ];
}
