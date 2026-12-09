/**
 * A15 / 8b item 9 — default-deny for who may set a check.
 *
 * A shell check is a command Harness runs on a schedule, on this Mac, outside
 * the sandbox. Only the Automations page may set one. Every create caller that
 * does not say otherwise counts as an agent and is refused; an agent's
 * `update_automation` also cannot move a checked job to another folder (a
 * relative check would then read from a folder the agent chose) or change the
 * check itself.
 *
 * The built-in tests (a folder changed, a web page changed) carry no command.
 * An agent may set one when it creates a job or edits one at James's request.
 * A folder test an agent sets must be inside the job's own folder, so a session
 * cannot list file names elsewhere on this Mac through it.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  isShellPreCheck,
  type Automation,
  type AutomationAction,
  type AutomationPreCheck,
  type UpdateAutomationInput,
} from '../../shared/types/automation.types';
import { resolveWatchedFolder } from './automation-builtin-checks';

export type AutomationCheckOrigin = 'automations-page' | 'agent';

const FOLDER_OUTSIDE_ERROR =
  "An agent can only watch a folder inside the job's own folder. Set other folders on the Automations page.";

/** The real path of a place that may not exist yet: the nearest folder that does, resolved, plus the rest. */
function realPathOfPlannedPath(target: string): string {
  const missing: string[] = [];
  let probe = path.resolve(target);
  for (;;) {
    try {
      return path.join(fs.realpathSync(probe), ...missing.reverse());
    } catch {
      const parent = path.dirname(probe);
      if (parent === probe) return path.join(probe, ...missing.reverse());
      missing.push(path.basename(probe));
      probe = parent;
    }
  }
}

function isInsideJobFolder(target: string, workingDirectory: string): boolean {
  const base = realPathOfPlannedPath(workingDirectory);
  const watched = realPathOfPlannedPath(resolveWatchedFolder(target, workingDirectory));
  return watched === base || watched.startsWith(base.endsWith(path.sep) ? base : base + path.sep);
}

function sameBuiltInTest(a: AutomationPreCheck, b: AutomationPreCheck): boolean {
  return !isShellPreCheck(a) && !isShellPreCheck(b) && a.kind === b.kind && a.target === b.target;
}

/** A built-in test an agent sets: a folder test must name a folder inside the job's own folder. */
function assertAgentBuiltInAllowed(check: AutomationPreCheck, workingDirectory: string): void {
  if (isShellPreCheck(check) || check.kind !== 'folder') return;
  if (!isInsideJobFolder(check.target, workingDirectory)) throw new Error(FOLDER_OUTSIDE_ERROR);
}

export function assertCheckOriginAllowed(action: AutomationAction, origin: AutomationCheckOrigin): void {
  const check = action.preCheck;
  if (!check || origin === 'automations-page') return;
  if (isShellPreCheck(check)) {
    throw new Error('A check command can only be added on the Automations page.');
  }
  assertAgentBuiltInAllowed(check, action.workingDirectory);
}

export function assertCheckedJobStays(existing: Automation, updates: UpdateAutomationInput): void {
  const nextDirectory = updates.action?.workingDirectory;
  const nextCheck = updates.action?.preCheck;
  const existingCheck = existing.action.preCheck;
  // The tool sends the whole merged action, so a key that is present with no value is a request to clear the check.
  const clearsCheck = updates.action !== undefined && 'preCheck' in updates.action && nextCheck === undefined;

  if (existingCheck && isShellPreCheck(existingCheck)) {
    // A shell check James set stays page-only, including clearing it.
    if (nextDirectory && nextDirectory !== existing.action.workingDirectory) {
      throw new Error(
        'A job with a check cannot be moved to another folder from here — its check command would run there. Edit it on the Automations page.',
      );
    }
    const unchanged = nextCheck !== undefined && isShellPreCheck(nextCheck)
      && nextCheck.command === existingCheck.command
      && (nextCheck.onError ?? 'run-anyway') === (existingCheck.onError ?? 'run-anyway');
    if ((nextCheck !== undefined || clearsCheck) && !unchanged) {
      throw new Error('A check command can only be changed on the Automations page.');
    }
    return;
  }

  if (nextCheck && isShellPreCheck(nextCheck)) {
    throw new Error('A check command can only be added on the Automations page.');
  }
  if (existingCheck && nextDirectory && nextDirectory !== existing.action.workingDirectory) {
    throw new Error(
      'A job with a check cannot be moved to another folder from here — its check would look there. Edit it on the Automations page.',
    );
  }
  // A built-in test that is new or differs from the job's own is held to the rule; one James set on the page
  // passes unchanged, so a prompt edit of such a job still works.
  if (nextCheck && !(existingCheck && sameBuiltInTest(nextCheck, existingCheck))) {
    assertAgentBuiltInAllowed(nextCheck, nextDirectory ?? existing.action.workingDirectory);
  }
}
