import type { AutomationAction, AutomationReasoningEffort } from '../../shared/types/automation.types';
import { isModelTier, REASONING_EFFORTS as EFFORTS } from '../../shared/types/provider.types';
import { getModelDefaultReasoningEffort } from '../../shared/types/model-reasoning';
import { getUnifiedModelCatalog } from '../providers/unified-model-catalog-service';
import { boundAutomationSpawnOptions, verifiedAutomationModel, verifiedRuntimeModel } from './automation-execution-authority';
import { assertAutomationLoopShape } from './automation-loop-authority';
import { isLinearRunSession } from '../../shared/utils/linear-run-session';

export interface AutomationCallerAuthority {
  provider: string;
  currentModel?: string;
  reasoningEffort?: AutomationReasoningEffort;
  yoloMode: boolean;
  metadata?: Record<string, unknown>;
}
/** Said to a session working on a Linear ticket that tries to create or change a scheduled job, by either route. */
export const LINEAR_SESSION_NO_SCHEDULED_JOBS = 'This session works on a Linear ticket, so it can\'t create or change scheduled jobs: their sessions have Linear\'s tools.';
const TIERS = { fast: 0, balanced: 1, powerful: 2 };

function missingTier(owner: 'this session' | 'the job', provider: string, model?: string): never {
  if (!model?.trim()) throw new Error(`Harness cannot check the tier without a model. Select a ${provider} model for ${owner} and retry.`);
  if (isModelTier(model.trim())) {
    throw new Error(`Harness needs a specific ${provider} model for ${owner}. Choose a listed model with a verified ${model.trim()} tier and retry.`);
  }
  if (getUnifiedModelCatalog().hasListedModel(provider, model.trim())) {
    throw new Error(`Harness lists ${owner}'s model "${model}" for ${provider} but has no verified tier for it. `
      + 'Choose a model with a verified tier or ask the user to set the job in Automations.');
  }
  if (provider === 'claude') {
    throw new Error(`Harness cannot verify ${owner}'s model "${model}" against its built-in Claude list. `
      + 'Choose a listed Claude model within this session’s limits or ask the user to set the job in Automations.');
  }
  throw new Error(`The tier of ${owner}'s model "${model}" is not in Harness's model list for ${provider}. `
    + 'Check that the provider lists this model and retry after the model list refreshes, or ask the user to set the job in Automations.');
}

/** Rebuild every executable dimension from the authenticated caller, never an incoming snapshot. */
export function enforceAutomationAuthority(action: AutomationAction, caller: AutomationCallerAuthority | undefined): AutomationAction {
  const refuse = (field: string): never => {
    throw new Error(`Cannot raise scheduled job ${field} above the calling session. Use this session's model, effort and auto-approval limits, or ask the user to change the job in the Automations form.`);
  };
  if (!caller) throw new Error('The calling session could not be resolved. Retry from an active session or use Automations.');
  // A scheduled job's sessions keep Linear's tools, so a session working on a Linear ticket may not write one
  // (`linear-run-session.ts`).
  if (isLinearRunSession(caller.metadata)) {
    throw new Error(LINEAR_SESSION_NO_SCHEDULED_JOBS);
  }
  if (action.yoloMode && !caller.yoloMode) refuse('auto-approval');
  const callerModel = verifiedRuntimeModel(caller.provider, caller.currentModel);
  if (!callerModel) return missingTier('this session', caller.provider, caller.currentModel);
  // The session already records any effort Harness explicitly sent. When the
  // provider chose it, only its native default can attest to the actual effort.
  const ceilingEffort = caller.reasoningEffort ?? (callerModel.reasoning
    ? callerModel.reasoning.defaultEffort : getModelDefaultReasoningEffort(caller.provider, undefined, callerModel.id));
  if (!ceilingEffort || !EFFORTS.includes(ceilingEffort)
    || (callerModel.reasoning && !callerModel.reasoning.supportedEfforts.includes(ceilingEffort))) {
    throw new Error(`Harness cannot verify the calling session's effort for "${callerModel.id}". Select an effort the model supports and retry.`);
  }
  const inheritedEffort = EFFORTS.indexOf(ceilingEffort) > EFFORTS.indexOf('max') ? 'max' : ceilingEffort;
  const reasoningEffort = action.reasoningEffort ?? inheritedEffort;
  if (EFFORTS.indexOf(reasoningEffort) > EFFORTS.indexOf('max')) {
    throw new Error(`Agents cannot schedule "${reasoningEffort}" effort. Choose Max or lower within the calling session's limit.`);
  }
  if (!EFFORTS.includes(reasoningEffort) || EFFORTS.indexOf(reasoningEffort) > EFFORTS.indexOf(ceilingEffort)) refuse('effort');
  const provider = action.provider && action.provider !== 'auto' ? action.provider : caller.provider;
  if (provider !== 'claude' && provider !== 'codex') {
    throw new Error(`Harness cannot enforce this session's limits with ${provider}. Choose Claude or Codex, or ask the user to set the job in Automations.`);
  }
  const requestedModel = action.model || (provider === caller.provider ? caller.currentModel : undefined);
  const model = verifiedAutomationModel(provider, requestedModel);
  if (!model) return missingTier('the job', provider, requestedModel);
  if (TIERS[model.tier] > TIERS[callerModel.tier]) return refuse('model');
  // Like model and effort, an unset auto-approval inherits the caller's own value.
  const yoloMode = action.yoloMode ?? caller.yoloMode;
  const next: AutomationAction = { ...action, provider, model: model.id, reasoningEffort, yoloMode,
    executionAuthority: Object.freeze({ provider, model: model.id, modelTier: model.tier, reasoningEffort, yoloMode }) };
  assertAutomationLoopShape(next);
  boundAutomationSpawnOptions(next.executionAuthority, provider, next);
  return next;
}
