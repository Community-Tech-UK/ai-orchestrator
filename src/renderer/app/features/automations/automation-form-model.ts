import {
  isShellPreCheck,
  type AutomationAction,
  type AutomationConcurrencyPolicy,
  type AutomationConfiguredTrigger,
  type AutomationExecutionProfile,
  type AutomationMissedRunPolicy,
  type AutomationWebhookFilter,
} from '../../../../shared/types/automation.types';
import type { FileAttachment } from '../../../../shared/types/instance.types';
import { CLAUDE_MODELS } from '../../../../shared/types/provider.types';
import { resolveNewAutomationModelSelection } from '../../../../shared/automations/new-automation-model-default';
import { END_DATE_PASSED_MESSAGE, endOfDateInZone } from '../../../../shared/automations/automation-end-date';

export type AutomationPreCheckFormKind = 'never' | 'folder' | 'page' | 'command';

export interface AutomationFormModel {
  id?: string;
  name: string;
  description: string;
  enabled: boolean;
  scheduleType: 'cron' | 'oneTime';
  cronExpression: string;
  timezone: string;
  runAtLocal: string;
  /** Last day a repeating job may run, as `YYYY-MM-DD` in the job's time zone; empty for no end. */
  endsOnLocal: string;
  missedRunPolicy: AutomationMissedRunPolicy;
  concurrencyPolicy: AutomationConcurrencyPolicy;
  /** What starts this automation. Only `schedule` and `webhook` can be chosen here. */
  triggerKind: AutomationConfiguredTrigger['kind'];
  /** Set where this form can't set it (an email rule, or a newer Harness), so it is saved back exactly as it came. */
  keptTrigger?: Extract<AutomationConfiguredTrigger, { kind: 'mail' | 'unsupported' }>;
  webhookRouteId: string;
  webhookFilters: AutomationWebhookFilter[];
  prompt: string;
  workingDirectory: string;
  provider: AutomationAction['provider'];
  model: string;
  agentId: string;
  yoloMode: boolean;
  reasoningEffort: AutomationAction['reasoningEffort'] | '';
  forceNodeId: string;
  attachments: FileAttachment[];
  /** WS5: run the prompt as an autonomous loop instead of a one-shot turn. */
  loopEnabled: boolean;
  loopVerifyCommand: string;
  loopIsolateWorkspace: boolean;
  loopMaxIterations: string;
  loopMaxCostCents: string;
  /** WS-C7 — 'standard' (default) preserves current behaviour unchanged. */
  executionProfile: AutomationExecutionProfile;
  /** Keep this automation's sessions out of the project rail. See `Automation.hidden`. */
  hidden: boolean;
  modelExplicitlyChosen: boolean;
  maxRunMinutes: number;
  maxProcessedTokens: number;
  slowWhenUnchanged: boolean;
  /** What decides whether a scheduled run starts the AI: `never` means no test. */
  preCheckKind: AutomationPreCheckFormKind;
  /** The folder, web address or shell command, depending on `preCheckKind`. */
  preCheckTarget: string;
  preCheckOnError: 'run-anyway' | 'stop';
  /**
   * Form-only (never saved): the automatic model choice that was in place when a
   * new check job was switched to Sonnet, so clearing the check can put it back.
   */
  modelBeforeCheckSuggestion?: Pick<AutomationFormModel, 'provider' | 'model'>;
}

export function newAutomationFormModelSelection(
  provider?: AutomationAction['provider'],
): Pick<AutomationFormModel, 'provider' | 'model'> {
  const selection = resolveNewAutomationModelSelection({ provider });
  return { provider: selection.provider, model: selection.model ?? '' };
}

export function emptyForm(): AutomationFormModel {
  return {
    name: '',
    description: '',
    enabled: true,
    scheduleType: 'cron',
    cronExpression: '0 9 * * *',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    runAtLocal: toLocalDateInput(Date.now() + 60 * 60 * 1000),
    endsOnLocal: '',
    missedRunPolicy: 'runOnce',
    concurrencyPolicy: 'skip',
    triggerKind: 'schedule',
    webhookRouteId: '',
    webhookFilters: [],
    prompt: '',
    workingDirectory: '',
    ...newAutomationFormModelSelection(),
    agentId: 'build',
    yoloMode: false,
    reasoningEffort: '',
    forceNodeId: '',
    attachments: [],
    loopEnabled: false,
    loopVerifyCommand: '',
    loopIsolateWorkspace: true,
    loopMaxIterations: '',
    loopMaxCostCents: '',
    executionProfile: 'standard',
    hidden: false,
    modelExplicitlyChosen: false,
    maxRunMinutes: 90,
    maxProcessedTokens: 30_000_000,
    slowWhenUnchanged: false,
    preCheckKind: 'never',
    preCheckTarget: '',
    preCheckOnError: 'run-anyway',
  };
}

/** The form's end date as a moment (the last of that day in the job's time zone), or undefined for none. */
export function formEndsAt(model: AutomationFormModel): number | undefined {
  if (model.scheduleType !== 'cron' || !model.endsOnLocal) return undefined;
  return endOfDateInZone(model.endsOnLocal, model.timezone || 'UTC') ?? undefined;
}

/** Why the end date cannot be saved, or null when it can. */
export function endsOnError(model: AutomationFormModel, now = Date.now()): string | null {
  const endsAt = formEndsAt(model);
  return endsAt !== undefined && endsAt < now ? END_DATE_PASSED_MESSAGE : null;
}

export function formToPreCheck(model: AutomationFormModel): AutomationAction['preCheck'] {
  if (model.triggerKind !== 'schedule' || model.preCheckKind === 'never') return undefined;
  const target = model.preCheckTarget.trim();
  if (!target) return undefined;
  return model.preCheckKind === 'command'
    ? { command: target, onError: model.preCheckOnError }
    : { kind: model.preCheckKind, target, onError: model.preCheckOnError };
}

export function preCheckToFormFields(
  check: AutomationAction['preCheck'],
): Pick<AutomationFormModel, 'preCheckKind' | 'preCheckTarget' | 'preCheckOnError'> {
  if (!check) return { preCheckKind: 'never', preCheckTarget: '', preCheckOnError: 'run-anyway' };
  const preCheckOnError = check.onError ?? 'run-anyway';
  return isShellPreCheck(check)
    ? { preCheckKind: 'command', preCheckTarget: check.command, preCheckOnError }
    : { preCheckKind: check.kind, preCheckTarget: check.target, preCheckOnError };
}

/** The test is chosen but its folder, address or command is still empty, so there is nothing to save yet. */
export function preCheckTargetMissing(model: AutomationFormModel): boolean {
  return model.triggerKind === 'schedule' && model.preCheckKind !== 'never' && !model.preCheckTarget.trim();
}

/**
 * Suggest the smaller default only while creating an untouched check job, and
 * put the automatic choice back if the check is cleared before the user picks
 * a model themselves. Changing the kind clears the text, which means something
 * different for each kind.
 */
export function checkKindPatch(model: AutomationFormModel, kind: AutomationPreCheckFormKind, modelChosenByUser = false): Partial<AutomationFormModel> {
  const patch: Partial<AutomationFormModel> = { preCheckKind: kind, preCheckTarget: kind === model.preCheckKind ? model.preCheckTarget : '' };
  if (model.id || modelChosenByUser || model.triggerKind !== 'schedule') {
    return patch;
  }
  if (kind !== 'never') {
    if (model.model === '' || (model.provider === 'claude' && model.model === CLAUDE_MODELS.OPUS)) {
      patch.modelBeforeCheckSuggestion = { provider: model.provider, model: model.model };
      patch.provider = 'claude';
      patch.model = CLAUDE_MODELS.SONNET;
    }
  } else if (model.modelBeforeCheckSuggestion && model.provider === 'claude' && model.model === CLAUDE_MODELS.SONNET) {
    patch.provider = model.modelBeforeCheckSuggestion.provider;
    patch.model = model.modelBeforeCheckSuggestion.model;
    patch.modelBeforeCheckSuggestion = undefined;
  }
  return patch;
}

export function showsCheckModelSuggestion(model: AutomationFormModel, modelChosenByUser = false): boolean {
  return Boolean(model.triggerKind === 'schedule' && !model.id && !modelChosenByUser && model.preCheckKind !== 'never' &&
    model.provider === 'claude' && model.model === CLAUDE_MODELS.SONNET);
}

/** Build the persisted trigger from the form (WS5). */
export function formToTrigger(model: AutomationFormModel): AutomationConfiguredTrigger {
  if (model.keptTrigger) return model.keptTrigger;
  if (model.triggerKind === 'webhook' && model.webhookRouteId.trim()) {
    return {
      kind: 'webhook',
      routeId: model.webhookRouteId.trim(),
      filters: model.webhookFilters
        .map((filter) => ({
          path: filter.path.trim(),
          operator: filter.operator,
          value: filter.value,
        }))
        .filter((filter) => filter.path.length > 0),
    };
  }
  return { kind: 'schedule' };
}

/**
 * Build the persisted loop action from the form, or undefined (WS5).
 *
 * Keys off `loopEnabled` alone. Blank verify command means "auto-detect at
 * dispatch" — treating it as "not a loop" silently downgraded the automation to
 * a one-shot turn with the loop toggle still lit.
 */
export function formToLoopAction(model: AutomationFormModel): AutomationAction['loop'] {
  if (!model.loopEnabled) {
    return undefined;
  }
  const maxIterations = Number.parseInt(model.loopMaxIterations, 10);
  const maxCostCents = Number.parseInt(model.loopMaxCostCents, 10);
  return {
    verifyCommand: model.loopVerifyCommand.trim(),
    isolateWorkspace: model.loopIsolateWorkspace,
    ...(Number.isFinite(maxIterations) && maxIterations > 0 ? { maxIterations } : {}),
    ...(Number.isFinite(maxCostCents) && maxCostCents > 0 ? { maxCostCents } : {}),
  };
}

export function toLocalDateInput(timestamp: number): string {
  const date = new Date(timestamp);
  const offsetMs = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offsetMs).toISOString().slice(0, 16);
}

export function fromLocalDateInput(value: string): number {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? Date.now() : parsed.getTime();
}

export function formToAction(model: AutomationFormModel): AutomationAction & { maxRunMinutes: number; maxProcessedTokens: number; slowWhenUnchanged: boolean } {
  return {
    maxRunMinutes: model.maxRunMinutes, maxProcessedTokens: model.maxProcessedTokens, slowWhenUnchanged: model.slowWhenUnchanged,
    prompt: model.prompt,
    workingDirectory: model.workingDirectory,
    provider: model.provider,
    model: model.model || undefined,
    agentId: model.agentId || undefined,
    yoloMode: model.yoloMode,
    reasoningEffort: model.reasoningEffort || undefined,
    forceNodeId: model.forceNodeId || undefined,
    attachments: model.attachments,
    loop: formToLoopAction(model),
    // WS-C7: absent means 'standard' (current behaviour) — never persist the
    // default explicitly so older/other-worktree readers see no field at all.
    executionProfile: model.executionProfile === 'standard' ? undefined : model.executionProfile,
    preCheck: formToPreCheck(model),
  };
}

export function patchAutomationForm(current: AutomationFormModel, patch: Partial<AutomationFormModel>): AutomationFormModel {
  const next = { ...current, ...patch,
    ...(patch.scheduleType && !current.id ? { maxProcessedTokens: patch.scheduleType === 'oneTime' ? 100_000_000 : 30_000_000 } : {}),
  };
  // A saved-check job already has its model suggestion (`checkCommandPatch`); name and prompt wording must not undo it.
  if (!next.id && !next.modelExplicitlyChosen && next.preCheckKind === 'never' && (patch.name !== undefined || patch.prompt !== undefined)
    && (!next.provider || next.provider === 'auto' || next.provider === 'claude')) {
    const check = /\b(check|monitor|watch|poll)\b/i.test(`${next.name} ${next.prompt}`);
    return { ...next, provider: 'claude', model: check ? CLAUDE_MODELS.SONNET : CLAUDE_MODELS.OPUS, reasoningEffort: check ? 'low' : '' };
  }
  return next;
}
