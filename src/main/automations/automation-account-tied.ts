/**
 * Jobs tied to one provider account.
 *
 * Harness runs these itself, near an account's weekly reset (the Spare time list). The job's action carries
 * `accountProfileId`, which only main-process code sets: it is absent from the automation schemas and the automation
 * tool's arguments. A tied job runs on that one account and nothing else: no other account, no other provider, no
 * other computer, no retry, and no way to edit, postpone, delete or run it from the Automations page, the phone or an
 * agent. This file holds the rules that make that so; the runner only calls them.
 */
import type { AutomationAction, AutomationTrigger } from '../../shared/types/automation.types';
import type { InstanceCreateConfig } from '../../shared/types/instance.types';
import type { resolveCliType } from '../cli/adapters/adapter-factory';
import { getSettingsManager } from '../core/config/settings-manager';
import type { AutomationSpawnTarget } from './automation-model-defaults';

/** The trigger Harness itself uses to start a tied job. Any other trigger is skipped. */
export const TIED_JOB_TRIGGER: AutomationTrigger = 'providerRuntime';

/** Why a fire that did not come from Harness is skipped. */
export const TIED_JOB_RUN_BY_HARNESS = 'This job is run by Harness';

/** Why an edit, postpone or delete from the page, the phone or an agent is refused. */
export const TIED_JOB_EDIT_REFUSAL = `${TIED_JOB_RUN_BY_HARNESS}. Stop it from the Spare time list on the Plan Queue page.`;

/**
 * Why a tied job that never got a session is stopped when "Resume everything" reaches it, instead of being started then.
 * Its start rules are judged again, so a run that ends with this reason puts its ticket back with no attempt counted.
 */
export const TIED_JOB_NOT_STARTED_REASON = 'Stopped: everything was paused before the job got a session';

type TiedAction = Pick<AutomationAction, 'accountProfileId'>;

export function isAccountTied(action: TiedAction): boolean {
  return typeof action.accountProfileId === 'string' && action.accountProfileId !== '';
}

/** Throws the fixed refusal for an automation whose action is tied; does nothing for any other. */
export function assertNotAccountTied(automation: { action: TiedAction }): void {
  if (isAccountTied(automation.action)) throw new Error(TIED_JOB_EDIT_REFUSAL);
}

/** The skip reason for a fire of a tied job that Harness did not start; undefined for every other fire. */
export function tiedJobSkipReason(action: TiedAction, trigger: AutomationTrigger): string | undefined {
  return isAccountTied(action) && trigger !== TIED_JOB_TRIGGER ? TIED_JOB_RUN_BY_HARNESS : undefined;
}

/**
 * What the session of a tied job is created with: the one account, no other provider to fail over to, the automation
 * origin (so James's account rules apply), and the mark that fences the session in. Empty for an ordinary job.
 */
export function accountTiedSessionConfig(action: TiedAction): Pick<InstanceCreateConfig, 'allowedAccountProfileIds' | 'failoverProviders' | 'accountRouteOrigin' | 'accountTied'> | Record<string, never> {
  if (!isAccountTied(action)) return {};
  return { allowedAccountProfileIds: [action.accountProfileId!], failoverProviders: [], accountRouteOrigin: 'automation', accountTied: true };
}

function readDefaultCli(): Parameters<typeof resolveCliType>[1] {
  try {
    return getSettingsManager().get('defaultCli');
  } catch {
    return 'auto';
  }
}

/**
 * A job tied to an account is only meant for the provider that account belongs to. When that provider's command-line
 * tool is not available, session creation would quietly pick another one (and another provider's account), so the
 * provider the session would really get is looked up first. Returns the plain reason to fail the run with, or
 * undefined when the job may start (or is not tied).
 */
export async function tiedProviderRefusal(
  action: Pick<AutomationAction, 'accountProfileId' | 'provider'>,
  target: AutomationSpawnTarget,
): Promise<string | undefined> {
  if (!isAccountTied(action)) return undefined;
  const own = action.provider;
  if (!own || own === 'auto') return 'This job is tied to one account, so it has to name its provider.';
  // Loaded here, not at the top: the adapter code is heavy, and only a tied job needs the look-up.
  const { resolveCliType: resolve } = await import('../cli/adapters/adapter-factory');
  const real = await resolve(target.provider, readDefaultCli());
  return real === own ? undefined : `This job can only run on ${own}, and ${own} is not available now, so Harness did not start it on ${real}.`;
}
