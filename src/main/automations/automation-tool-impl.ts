import { assertBoundedAutomationDestination, verifiedAutomationModel } from './automation-execution-authority';
import { enforceAutomationAuthority, type AutomationCallerAuthority } from './automation-agent-authority';
import { isDeepStrictEqual } from 'node:util';
import { CLAUDE_MODELS } from '../../shared/types/provider.types';
/**
 * Implementations backing the automation MCP tools (`create_automation`,
 * `list_automations`, `delete_automation`, `update_automation`,
 * `postpone_automation`).
 *
 * Extracted from `orchestrator-tools-step.ts` so the logic is unit/integration
 * testable against a real in-memory {@link AutomationStore} without booting the
 * RPC server. Dependencies are injected (store/scheduler/runner/events + a few
 * helper fns) so production wires the singletons while tests pass fakes.
 */

import {
  isShellPreCheck,
  type Automation,
  type AutomationPreCheck,
  type AutomationSchedule,
  type CreateAutomationInput,
  type UpdateAutomationInput,
} from '../../shared/types/automation.types';
import type {
  CreateAutomationFn,
  CreateAutomationArgs,
  DeleteAutomationFn,
  ListAutomationsFn,
  PostponeAutomationFn,
  UpdateAutomationFn,
  AutomationMutationResult,
} from '../mcp/orchestrator-automation-tools';
import { z } from 'zod';
import {
  AutomationCreatePayloadSchema,
  AutomationUpdatePayloadSchema,
} from '@contracts/schemas/automation';
import { computeNextFireAt } from './automation-schedule';
import { validateCronExpression } from './automation-schedule';
import { findEquivalentAutomation } from './automation-equivalence';
import type { AutomationStore } from './automation-store';
import type { AutomationEventMap } from './automation-events';
import { resolveNewAutomationModelSelection } from '../../shared/automations/new-automation-model-default';
import { assertAgentCadenceAllowed } from '../../shared/automations/automation-cadence';
import { assertCheckedJobStays } from './automation-pre-check-guard';
import { END_DATE_PASSED_MESSAGE, endOfDateInZone } from '../../shared/automations/automation-end-date';

/** Minimal scheduler surface the automation tools depend on. */
export interface AutomationToolScheduler {
  schedule(automation: Automation): void;
  deactivate(automationId: string): void;
}

/** Minimal runner surface the automation tools depend on. */
export interface AutomationToolRunner {
  untrackInstances(instanceIds: string[]): void;
}

/** Minimal events surface the automation tools depend on. */
export interface AutomationToolEvents {
  emitChanged(event: AutomationEventMap['changed']): void;
}

export interface AutomationToolImplDeps {
  store: AutomationStore;
  scheduler: AutomationToolScheduler;
  runner: AutomationToolRunner;
  events: AutomationToolEvents;
  /**
   * Creates an automation via the shared create+schedule service (so events fire
   * and the Automations UI updates live). Production passes
   * `createAutomationWithScheduling`.
   */
  createWithScheduling: (input: CreateAutomationInput) => Promise<Automation | null>;
  /**
   * Settles a now-past one-time automation per its missed-run policy. Production
   * passes `handlePastOneTimeAutomation`.
   */
  handlePastOneTime: (automation: Automation) => Promise<void>;
  /**
   * Resolves the working directory for a caller instance id (used to default the
   * automation's working directory when the agent omits it). Returns undefined
   * when the caller has no project folder.
   */
  resolveWorkingDirectory: (callerInstanceId: string | null) => string | undefined;
  /** Returns the local IANA timezone; defaults to the host timezone. */
  resolveTimezone?: () => string;
  /** Clock injection for deterministic tests. Defaults to `Date.now`. */
  now?: () => number;
  resolveCaller?: (id: string) => AutomationCallerAuthority | undefined;
}

export interface AutomationToolImplementations {
  createAutomation: CreateAutomationFn;
  listAutomations: ListAutomationsFn;
  deleteAutomation: DeleteAutomationFn;
  updateAutomation: UpdateAutomationFn;
  postponeAutomation: PostponeAutomationFn;
}

function scheduleSummaryOf(schedule: AutomationSchedule): string {
  return schedule.type === 'cron'
    ? `cron ${schedule.expression} (${schedule.timezone})${schedule.endsAt === undefined ? '' : ` until ${new Date(schedule.endsAt).toISOString()}`}`
    : `once at ${new Date(schedule.runAt).toISOString()}`;
}

/** The last moment of the `until` date in the job's time zone; a date already gone, or one that is not a date, is refused. */
function endsAtFromUntil(until: string, timezone: string, now: number): number {
  const endsAt = endOfDateInZone(until, timezone);
  if (endsAt === null) throw new Error(`until must be a real date like 2027-03-31 and the time zone "${timezone}" must exist.`);
  if (endsAt < now) throw new Error(END_DATE_PASSED_MESSAGE);
  return endsAt;
}

const ONE_TIME_HAS_AN_END = 'A one-time job already has an end.';

/**
 * Build the confirmation summary returned by the automation mutation tools
 * (update/postpone). Mirrors the shape produced by `create_automation` and
 * `list_automations` (enabled = enabled && active) so an agent gets a
 * consistent view regardless of which tool it called.
 */
/** A job that something else starts still stores a schedule, which must never be shown as real. */
function startSummaryOf({ trigger, schedule }: Automation): string {
  return trigger.kind === 'mail' ? 'When a matching email arrives' : trigger.kind === 'unsupported' ? 'Set by a newer version of Harness' : scheduleSummaryOf(schedule);
}

function summarizeAutomation(automation: Automation): AutomationMutationResult {
  return {
    id: automation.id,
    name: automation.name,
    scheduleSummary: startSummaryOf(automation),
    nextRunAt: automation.nextFireAt,
    enabled: automation.enabled && automation.active,
    workingDirectory: automation.action.workingDirectory,
  };
}


/**
 * LT-031: the MCP write path is the one automation entry point that does NOT
 * validate before writing — the IPC handler runs `AutomationCreatePayloadSchema`
 * / `AutomationUpdatePayloadSchema` first (`automation-handlers.ts`), this one
 * wrote straight to the store. That asymmetry is what let a value save
 * successfully and then fail `AutomationChangedEventSchema`, so
 * `validateRendererEventPayload` dropped the `automation:changed` event and the
 * Automations UI silently kept showing the stale automation.
 *
 * Two field-level instances of that were fixed by hand (`description`,
 * `workingDirectory`). This closes the CLASS: any future MCP arg looser than its
 * entity counterpart now fails loudly here, at the write, instead of silently
 * losing the UI update.
 *
 * Deliberately validates the **mapped input**, not the raw args: the MCP arg
 * shape is flat (`cron`/`runAt`/`workingDirectory`/`prompt`) while the payload
 * shape is nested (`schedule`/`action`), and the mapping above does real work
 * (cron validation, `Date.parse`, defaulting the working directory). Only after
 * that mapping is there a payload-shaped object to check.
 */
function assertWritablePayload(
  schema: z.ZodType,
  value: unknown,
  operation: 'create' | 'update' | 'postpone',
): void {
  const parsed = schema.safeParse(value);
  if (parsed.success) return;
  const detail = parsed.error.issues
    .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('; ');
  throw new Error(
    `Cannot ${operation} automation: the values are valid as tool arguments but would be `
    + `rejected when the app broadcasts the change, so the UI would silently go stale. ${detail}`,
  );
}

/** The test an agent asked for, as it is saved. A test James already set on the job keeps its "if the check fails" choice. */
function builtInPreCheck(requested: { kind: 'folder' | 'page'; target: string }, existing?: AutomationPreCheck): AutomationPreCheck {
  const onError = existing && !isShellPreCheck(existing) ? existing.onError : undefined;
  return { kind: requested.kind, target: requested.target, ...(onError ? { onError } : {}) };
}

/** Reuse may not silently discard an explicitly requested copy setting. */
function assertEquivalentCopyChoices(existing: Automation, input: CreateAutomationInput, args: CreateAutomationArgs, endsAt: number | undefined): void {
  // A shell check is page-only, so a copy cannot carry it; a built-in test can be copied.
  if (existing.destination.kind !== 'newInstance' || existing.action.attachments?.length
    || (existing.action.preCheck && isShellPreCheck(existing.action.preCheck))
    || (['loop', 'systemAction', 'executionProfile', 'containedFallback', 'forceNodeId'] as const)
      .some(key => existing.action[key] !== undefined)) {
    throw new Error('Cannot reuse this automation: it has settings this tool cannot copy. Review it in the Automations form.');
  }
  const different: string[] = [];
  for (const key of ['prompt', 'workingDirectory', 'model', 'reasoningEffort', 'yoloMode', 'agentId', 'maxRunMinutes', 'maxProcessedTokens', 'slowWhenUnchanged'] as const) {
    if (args[key] === undefined) continue;
    const actual = key === 'model'
      ? verifiedAutomationModel(existing.action.provider ?? '', existing.action.model)?.id ?? existing.action.model
      : existing.action[key];
    if (!isDeepStrictEqual(actual, input.action[key])) different.push(key);
  }
  if (endsAt !== undefined && (existing.schedule.type !== 'cron' || existing.schedule.endsAt !== endsAt)) different.push('until');
  if (args.skipWhenUnchanged !== undefined) {
    const existingTest = existing.action.preCheck && !isShellPreCheck(existing.action.preCheck)
      ? { kind: existing.action.preCheck.kind, target: existing.action.preCheck.target }
      : null;
    if (!isDeepStrictEqual(existingTest, args.skipWhenUnchanged)) different.push('skipWhenUnchanged');
  }
  for (const key of ['enabled', 'hidden', 'description', 'missedRunPolicy', 'concurrencyPolicy'] as const) {
    if (args[key] !== undefined && !isDeepStrictEqual(existing[key] ?? (key === 'hidden' ? false : undefined), input[key])) different.push(key);
  }
  if (different.length) {
    throw new Error(`An automation with this prompt and schedule already exists with different ${different.join(', ')}. Review that job before creating a copy.`);
  }
}

export function createAutomationToolImplementations(
  deps: AutomationToolImplDeps,
): AutomationToolImplementations {
  const { store, scheduler, runner, events } = deps;
  const now = deps.now ?? ((): number => Date.now());
  const resolveTimezone =
    deps.resolveTimezone ??
    ((): string => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');

  return {
    // Backs the `create_automation` MCP tool: build a CreateAutomationInput from
    // the agent-supplied args and route it through the same create+schedule
    // service the IPC handler uses. Working directory defaults to the calling
    // chat's project when the agent omits it.
    createAutomation: async (args, meta) => {
      const caller = meta?.callerInstanceId ? deps.resolveCaller?.(meta.callerInstanceId) : undefined;
      const workingDirectory =
        args.workingDirectory?.trim() ||
        deps.resolveWorkingDirectory(meta?.callerInstanceId ?? null)?.trim() ||
        '';
      if (!workingDirectory) {
        throw new Error(
          'create_automation requires a workingDirectory; this session has no project folder set.',
        );
      }
      const timezone = args.timezone?.trim() || resolveTimezone();
      const endsAt = args.until?.trim() && args.cron?.trim() ? endsAtFromUntil(args.until, timezone, now()) : undefined;

      let schedule: AutomationSchedule;
      if (args.cron?.trim()) {
        const expression = args.cron.trim();
        try {
          const next = validateCronExpression(expression, timezone);
          if (!next) {
            throw new Error('no upcoming run time');
          }
        } catch (error) {
          throw new Error(
            `Invalid cron expression "${expression}" (${timezone}): ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
        schedule = { type: 'cron', expression, timezone, ...(endsAt === undefined ? {} : { endsAt }) };
      } else {
        if (args.until?.trim()) throw new Error(ONE_TIME_HAS_AN_END);
        const runAt = Date.parse(args.runAt ?? '');
        if (Number.isNaN(runAt)) {
          throw new Error('runAt must be an ISO-8601 timestamp.');
        }
        schedule = { type: 'oneTime', runAt, timezone };
      }

      assertAgentCadenceAllowed(schedule, args.confirmedByUser);

      const input: CreateAutomationInput = {
        name: args.name,
        description: args.description,
        enabled: args.enabled ?? true,
        schedule,
        concurrencyPolicy: args.concurrencyPolicy ?? 'skip',
        ...(args.missedRunPolicy !== undefined ? { missedRunPolicy: args.missedRunPolicy } : {}),
        action: {
          prompt: args.prompt,
          workingDirectory,
          ...(meta ? { provider: args.provider, model: args.model } : resolveNewAutomationModelSelection({ provider: args.provider, model: args.model })),
          ...(!args.model && (!args.provider || args.provider === 'claude') && /\b(check|monitor|watch|poll)\b/i.test(`${args.name} ${args.prompt}`)
            && (!meta || verifiedAutomationModel(caller?.provider ?? '', caller?.currentModel)?.tier !== 'fast')
            ? { provider: 'claude' as const, model: CLAUDE_MODELS.SONNET, reasoningEffort: 'low' as const } : {}),
          ...(args.reasoningEffort !== undefined ? { reasoningEffort: args.reasoningEffort } : {}),
          ...(args.yoloMode !== undefined ? { yoloMode: args.yoloMode } : {}),
          ...(args.agentId !== undefined ? { agentId: args.agentId } : {}),
          ...(args.maxRunMinutes !== undefined ? { maxRunMinutes: args.maxRunMinutes } : {}),
          ...(args.maxProcessedTokens !== undefined ? { maxProcessedTokens: args.maxProcessedTokens } : {}),
          ...(args.slowWhenUnchanged !== undefined ? { slowWhenUnchanged: args.slowWhenUnchanged } : {}),
          ...(args.skipWhenUnchanged !== undefined ? { preCheck: builtInPreCheck(args.skipWhenUnchanged) } : {}),
        },
        ...(args.hidden !== undefined ? { hidden: args.hidden } : {}),
      };

      if (meta) input.action = enforceAutomationAuthority(input.action, caller);

      // Idempotency: agents re-issue create_automation for the same recurring
      // check with a reworded name, piling up near-identical shells. If an
      // equivalent active automation already exists (same workspace + schedule +
      // prompt + provider), reuse it so its run history keeps accumulating as one
      // running tally instead of fragmenting across duplicate shells.
      const existing = findEquivalentAutomation(await store.list(), input);
      if (existing) {
        const checked = meta
          ? enforceAutomationAuthority(existing.action, meta.callerInstanceId ? deps.resolveCaller?.(meta.callerInstanceId) : undefined)
          : undefined;
        if (checked) assertBoundedAutomationDestination(checked, existing.destination);
        assertEquivalentCopyChoices(existing, input, args, endsAt);
        if (checked) {
          // Pin inherited defaults before acknowledging reuse; never rewrite higher authority silently.
          await store.update(existing.id, { action: checked }, undefined);
        }
        return {
          id: existing.id,
          name: existing.name,
          scheduleSummary: scheduleSummaryOf(existing.schedule),
          nextRunAt: existing.nextFireAt,
          enabled: existing.enabled,
          workingDirectory: existing.action.workingDirectory,
          reused: true,
        };
      }

      assertWritablePayload(AutomationCreatePayloadSchema, input, 'create');

      const automation = await deps.createWithScheduling(input);
      if (!automation) {
        throw new Error('Failed to create automation.');
      }
      return {
        id: automation.id,
        name: automation.name,
        scheduleSummary: scheduleSummaryOf(schedule),
        nextRunAt: automation.nextFireAt,
        enabled: automation.enabled,
        workingDirectory,
      };
    },

    // Backs the read-only `list_automations` MCP tool.
    listAutomations: async () => {
      const automations = await store.list();
      return {
        count: automations.length,
        automations: automations.map((a) => ({
          id: a.id,
          name: a.name,
          ...(a.description ? { description: a.description } : {}),
          scheduleSummary: startSummaryOf(a),
          enabled: a.enabled && a.active,
          nextRunAt: a.nextFireAt,
          lastRunAt: a.lastFiredAt,
          workingDirectory: a.action.workingDirectory,
        })),
      };
    },

    // Backs the `delete_automation` MCP tool: mirror the IPC delete handler
    // (store.delete → untrack runs → deactivate scheduler/retry timers → emit a
    // `deleted` change so the Automations UI updates live).
    deleteAutomation: async (args) => {
      const existing = await store.get(args.id);
      if (!existing) {
        throw new Error(`Automation not found: ${args.id}`);
      }
      const { runningInstanceIds } = await store.delete(args.id);
      runner.untrackInstances(runningInstanceIds);
      scheduler.deactivate(args.id);
      events.emitChanged({ automation: null, automationId: args.id, type: 'deleted' });
      return {
        id: args.id,
        name: existing.name,
        deleted: true,
        detachedInstanceIds: runningInstanceIds,
      };
    },

    // Backs the `update_automation` MCP tool: apply a partial update and
    // reschedule, mirroring the IPC update handler (compute next fire from the
    // effective schedule, persist, reschedule, emit `updated`, then settle any
    // now-past one-time schedule).
    updateAutomation: async (args, meta) => {
      const existing = await store.get(args.id);
      if (!existing) {
        throw new Error(`Automation not found: ${args.id}`);
      }
      const { id: _id, enabled: _enabled, decisionNote: _note, ...otherEdits } = args;
      if (existing.trigger.kind === 'mail' && (args.enabled === true || Object.values(otherEdits).some((value) => value !== undefined))) {
        throw new Error('This job starts from an email, so only James can change it, on the Automations page. You can turn it off with { enabled: false }.');
      }

      const timezone = args.timezone?.trim() || existing.schedule.timezone || resolveTimezone();

      const scheduleProvided = Boolean(
        args.cron?.trim() || args.runAt?.trim() || args.timezone?.trim() || args.until?.trim(),
      );
      if (args.until?.trim() && (args.runAt?.trim() || (!args.cron?.trim() && existing.schedule.type !== 'cron'))) {
        throw new Error(ONE_TIME_HAS_AN_END);
      }
      const untilEndsAt = args.until?.trim() ? endsAtFromUntil(args.until, timezone, now()) : undefined;
      let schedule: AutomationSchedule = existing.schedule;
      if (args.cron?.trim()) {
        const expression = args.cron.trim();
        try {
          const next = validateCronExpression(expression, timezone);
          if (!next) {
            throw new Error('no upcoming run time');
          }
        } catch (error) {
          throw new Error(
            `Invalid cron expression "${expression}" (${timezone}): ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
        // A new cron keeps the job's end date unless a new one is given.
        const endsAt = untilEndsAt ?? (existing.schedule.type === 'cron' ? existing.schedule.endsAt : undefined);
        schedule = { type: 'cron', expression, timezone, ...(endsAt === undefined ? {} : { endsAt }) };
      } else if (args.runAt?.trim()) {
        const runAt = Date.parse(args.runAt);
        if (Number.isNaN(runAt)) {
          throw new Error('runAt must be an ISO-8601 timestamp.');
        }
        schedule = { type: 'oneTime', runAt, timezone };
      } else if (args.timezone?.trim() || args.until?.trim()) {
        // Timezone-only or end-date-only change: keep the same schedule kind/value.
        schedule = { ...existing.schedule, timezone, ...(untilEndsAt === undefined ? {} : { endsAt: untilEndsAt }) };
      }

      if (scheduleProvided) assertAgentCadenceAllowed(schedule, args.confirmedByUser);

      const enabled = args.enabled ?? existing.enabled;
      const scheduleChanged = scheduleProvided && !isDeepStrictEqual(schedule, existing.schedule);
      const enabling = enabled && !existing.enabled;
      // Scheduling and policy changes can dispatch the saved instructions just
      // as surely as replacing them. Reductions and disabled edits remain safe.
      const executionTransition = enabled && existing.active && (enabling || scheduleChanged
        || (args.missedRunPolicy === 'runOnce' && existing.missedRunPolicy !== 'runOnce')
        || (args.concurrencyPolicy === 'queue' && existing.concurrencyPolicy !== 'queue'));
      const actionChanged =
        args.maxRunMinutes !== undefined || args.maxProcessedTokens !== undefined || args.slowWhenUnchanged !== undefined ||
        args.skipWhenUnchanged !== undefined ||
        args.prompt !== undefined ||
        args.provider !== undefined ||
        args.model !== undefined ||
        args.reasoningEffort !== undefined ||
        args.yoloMode !== undefined ||
        Boolean(args.workingDirectory?.trim());
      let action = actionChanged || (meta && executionTransition)
        ? {
            ...existing.action,
            ...(args.maxRunMinutes !== undefined ? { maxRunMinutes: args.maxRunMinutes } : {}),
            ...(args.maxProcessedTokens !== undefined ? { maxProcessedTokens: args.maxProcessedTokens } : {}),
            ...(args.slowWhenUnchanged !== undefined ? { slowWhenUnchanged: args.slowWhenUnchanged } : {}),
            ...(args.skipWhenUnchanged !== undefined
              ? { preCheck: args.skipWhenUnchanged === null ? undefined : builtInPreCheck(args.skipWhenUnchanged, existing.action.preCheck) }
              : {}),
            ...(args.prompt !== undefined ? { prompt: args.prompt } : {}),
            ...(args.provider !== undefined ? { provider: args.provider } : {}),
            ...(args.model !== undefined ? { model: args.model } : {}),
            ...(args.reasoningEffort !== undefined
              ? { reasoningEffort: args.reasoningEffort }
              : {}),
            ...(args.yoloMode !== undefined ? { yoloMode: args.yoloMode } : {}),
            ...(args.workingDirectory?.trim()
              ? { workingDirectory: args.workingDirectory.trim() }
              : {}),
          }
        : undefined;

      if (action && !meta) action = { ...action, executionAuthority: undefined };
      if (action && meta) {
        action = enforceAutomationAuthority(action, meta.callerInstanceId ? deps.resolveCaller?.(meta.callerInstanceId) : undefined);
        assertBoundedAutomationDestination(action, existing.destination);
      }
      const updates: UpdateAutomationInput = {
        ...(args.name !== undefined ? { name: args.name } : {}),
        ...(args.description !== undefined ? { description: args.description } : {}),
        ...(args.enabled !== undefined ? { enabled: args.enabled } : {}),
        ...(args.missedRunPolicy !== undefined ? { missedRunPolicy: args.missedRunPolicy } : {}),
        ...(args.concurrencyPolicy !== undefined
          ? { concurrencyPolicy: args.concurrencyPolicy }
          : {}),
        ...(scheduleProvided ? { schedule } : {}),
        ...(action ? { action } : {}),
        ...(args.hidden !== undefined ? { hidden: args.hidden } : {}),
      };

      assertCheckedJobStays(existing, updates);

      const effectiveSchedule = scheduleProvided ? schedule : existing.schedule;
      // Metadata and action edits must not undo a deliberate postponement or
      // monitor backoff by recomputing its next fire from the base cadence.
      const nextFireAt =
        !enabled || !existing.active ? null
          : existing.trigger.kind !== 'schedule' ? null
          : scheduleChanged || enabling ? computeNextFireAt(effectiveSchedule, now()) : existing.nextFireAt;

      assertWritablePayload(
        AutomationUpdatePayloadSchema.shape.updates,
        updates,
        'update',
      );

      const updated = await store.update(args.id, { ...updates, ...(args.decisionNote ? { decisionNote: args.decisionNote } : {}) }, nextFireAt);
      scheduler.schedule(updated);
      events.emitChanged({ automation: updated, automationId: updated.id, type: 'updated' });
      if (enabled && existing.active && updated.trigger.kind === 'schedule' && (actionChanged || executionTransition)) {
        await deps.handlePastOneTime(updated);
      }
      const fresh = (await store.get(updated.id)) ?? updated;
      return summarizeAutomation(fresh);
    },

    // Backs the `postpone_automation` MCP tool: push the next run to a later
    // time. For one-time automations this rewrites the schedule's runAt; for
    // recurring ones it sets a one-shot next_fire_at (the cron cadence resumes
    // after that fire).
    postponeAutomation: async (args, meta) => {
      const existing = await store.get(args.id);
      if (!existing) {
        throw new Error(`Automation not found: ${args.id}`);
      }
      if (existing.trigger.kind !== 'schedule') throw new Error('Cannot postpone a job that has no schedule: something else starts it.');
      if (!existing.enabled || !existing.active) {
        throw new Error(
          'Cannot postpone a disabled/inactive automation. Enable it first with update_automation { enabled: true }.',
        );
      }

      const currentNow = now();
      let newFireAt: number;
      if (args.untilIso?.trim()) {
        const parsed = Date.parse(args.untilIso);
        if (Number.isNaN(parsed)) {
          throw new Error('untilIso must be an ISO-8601 timestamp.');
        }
        if (parsed <= currentNow) {
          throw new Error('untilIso must be in the future.');
        }
        newFireAt = parsed;
      } else {
        const base = Math.max(existing.nextFireAt ?? currentNow, currentNow);
        newFireAt = base + (args.delayMinutes ?? 0) * 60_000;
      }

      // An absolute "postpone" time can actually bring work forward or rearm
      // a consumed schedule. A genuine delay preserves the human's authority.
      const action = meta && (existing.nextFireAt === null || newFireAt < existing.nextFireAt)
        ? enforceAutomationAuthority(existing.action, meta.callerInstanceId ? deps.resolveCaller?.(meta.callerInstanceId) : undefined)
        : undefined;
      if (action) assertBoundedAutomationDestination(action, existing.destination);
      let automation: Automation;
      if (existing.schedule.type === 'oneTime') {
        const schedule: AutomationSchedule = {
          type: 'oneTime',
          runAt: newFireAt,
          timezone: existing.schedule.timezone,
        };
        assertWritablePayload(
          AutomationUpdatePayloadSchema.shape.updates,
          { schedule, ...(action ? { action } : {}) },
          'postpone',
        );
        automation = await store.update(args.id, { schedule, ...(action ? { action } : {}) }, newFireAt, currentNow);
      } else if (action) {
        automation = await store.update(args.id, { action }, newFireAt, currentNow);
      } else {
        store.setNextFireAt(args.id, newFireAt, currentNow);
        const fetched = await store.get(args.id);
        if (!fetched) {
          throw new Error(`Automation disappeared during postpone: ${args.id}`);
        }
        automation = fetched;
      }
      scheduler.schedule(automation);
      events.emitChanged({ automation, automationId: automation.id, type: 'updated' });
      return summarizeAutomation(automation);
    },
  };
}
