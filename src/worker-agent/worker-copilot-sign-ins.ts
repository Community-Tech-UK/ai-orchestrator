/**
 * Which GitHub Copilot accounts are signed in on this node, for the controller's sign-in repair loop.
 *
 * Claude and Codex accounts are checked by `worker-sign-ins.ts`; Copilot's check is a file read (its own `config.json`,
 * or a key handed in for the account), so it needs none of that file's background refresh and is simply made on each
 * report. The default sign-in is always checked, so a node that reports Copilot always sends at least one entry and the
 * controller can tell "reported nothing" from "not signed in". A profile with no home here is not listed: the controller
 * reads an account missing from a reported list as signed out.
 *
 * Display and repair only: the spawn-time binding check (`worker-instance-spawn-validation.ts`) still decides a session.
 */

import { readdirSync } from 'node:fs';
import { COPILOT_LEGACY_PROFILE_ID, COPILOT_PROFILE_ID_PATTERN, type CopilotAccountBindingStatus, type CopilotAccountProfile } from '../shared/types/copilot-account.types';
import type { WorkerNodeCopilotSignIn } from '../shared/types/worker-node.types';
import { getCopilotProfilesRoot } from '../main/cli/adapters/copilot/copilot-account-home-resolver';

const MAX_PROFILES = 16;

export interface WorkerCopilotSignInDeps {
  /** Profile ids that have a home here. */
  listHomes?: () => string[];
  checkBinding?: (profile: CopilotAccountProfile) => Promise<Pick<CopilotAccountBindingStatus, 'state'>>;
}

function listHomesOnDisk(): string[] {
  try {
    return readdirSync(getCopilotProfilesRoot(), { withFileTypes: true })
      .filter(entry => entry.isDirectory() && entry.name !== COPILOT_LEGACY_PROFILE_ID && COPILOT_PROFILE_ID_PATTERN.test(entry.name))
      .map(entry => entry.name)
      .sort()
      .slice(0, MAX_PROFILES);
  } catch {
    return [];
  }
}

async function checkWithBindingService(profile: CopilotAccountProfile): Promise<Pick<CopilotAccountBindingStatus, 'state'>> {
  // Loaded when first needed, as the spawn-time check does, so a worker that never has Copilot loads none of it.
  const { CopilotAccountBindingService } = await import('../main/providers/copilot/copilot-account-binding-service');
  return new CopilotAccountBindingService().checkBinding(profile, 'worker');
}

function bindingProfile(profileId: string): CopilotAccountProfile {
  // No identity is expected here, so a mismatch can't arise: this says whether the account is signed in, not as whom.
  return {
    id: profileId, label: profileId, expectedLogin: null, host: 'github.com', accountKind: 'personal',
    scopePolicy: 'default-eligible', automationPolicy: 'allow-routed', isDefault: false,
    ...(profileId === COPILOT_LEGACY_PROFILE_ID ? { isLegacy: true } : {}), createdAt: 0, updatedAt: 0,
  };
}

function toState(status: Pick<CopilotAccountBindingStatus, 'state'>): WorkerNodeCopilotSignIn['state'] {
  if (status.state === 'authenticated' || status.state === 'identity-mismatch') return 'signed-in';
  return status.state === 'unauthenticated' ? 'signed-out' : 'unknown';
}

/** Undefined when Copilot is not installed here: the node then reports nothing, which the controller reads as unknown. */
export async function listWorkerCopilotSignIns(
  supportedClis: readonly string[],
  deps: WorkerCopilotSignInDeps = {},
): Promise<WorkerNodeCopilotSignIn[] | undefined> {
  if (!supportedClis.includes('copilot')) return undefined;
  const check = deps.checkBinding ?? checkWithBindingService;
  const ids = [COPILOT_LEGACY_PROFILE_ID, ...(deps.listHomes ?? listHomesOnDisk)()
    .filter(id => id !== COPILOT_LEGACY_PROFILE_ID).slice(0, MAX_PROFILES)];
  const result: WorkerNodeCopilotSignIn[] = [];
  for (const profileId of ids) {
    try {
      result.push({ profileId, state: toState(await check(bindingProfile(profileId))) });
    } catch {
      result.push({ profileId, state: 'unknown' });
    }
  }
  return result;
}
