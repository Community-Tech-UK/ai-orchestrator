/**
 * The refusals `AutomationRunner` makes before it creates a session: a run that is failed or skipped with a plain
 * reason instead of starting. Split out of `automation-runner.ts` so the runner stays inside its line limit; behaviour
 * is unchanged. The functions take the little of the runner they need (its store, clock and terminal handler).
 */
import { getLogger } from '../logging/logger';
import type { AutomationAction, AutomationRun, ClaimedAutomationRun } from '../../shared/types/automation.types';
import type { AutomationStore } from './automation-store';
import { resolveAutomationSpawnTarget, type AutomationModelDefaults, type AutomationSpawnTarget } from './automation-model-defaults';
import { checkContainedExecutionGate } from './automation-execution-profile-gate';
import { isWaitingForNetwork } from './automation-network-gate';
import { MISSED_WHILE_OFFLINE } from '../../shared/copy/automation-failure-copy';

const logger = getLogger('AutomationRunner');

export interface AutomationRefusalHost {
  store: Pick<AutomationStore, 'terminalizeRun'>;
  now(): number;
  handleTerminalRun(run: AutomationRun, options?: { retryable?: boolean }): void;
}

/** WS-C7: contained has no enforcement path for a thread wakeup or a loop action — refuse rather than silently ignore the profile. Returns true when refused. */
export function refuseUnsupportedContainedShape(host: AutomationRefusalHost, snapshot: ClaimedAutomationRun['snapshot'], runId: string): boolean {
  if (snapshot.action.executionProfile !== 'contained') {
    return false;
  }
  if (snapshot.destination.kind !== 'thread' && !snapshot.action.loop) {
    return false;
  }
  const reason = 'Contained runs only support a fresh one-shot instance today — thread-wakeup and loop actions cannot be sandboxed, so the run is refused instead of running unsandboxed.';
  const failed = host.store.terminalizeRun(runId, 'failed', reason, undefined, host.now());
  if (failed) {
    host.handleTerminalRun(failed, { retryable: false });
  }
  return true;
}

/** WS-C7: resolves + enforces the `contained` gate together so they can never diverge; null = refused (terminalized), do not spawn. */
export function resolveSpawnTargetOrRefuse(host: AutomationRefusalHost, action: AutomationAction, runId: string, defaults: AutomationModelDefaults): AutomationSpawnTarget | null {
  const spawnTarget = resolveAutomationSpawnTarget(action, defaults);
  const gate = checkContainedExecutionGate(action.executionProfile, spawnTarget.provider);
  if (gate.ok) {
    return spawnTarget;
  }
  logger.warn('Automation run refused by contained-execution gate', { runId, reason: gate.reason });
  const failed = host.store.terminalizeRun(runId, 'failed', gate.reason, undefined, host.now());
  if (failed) {
    host.handleTerminalRun(failed, { retryable: false }); // deterministic refusal — never retry
  }
  return null;
}

export function automaticProviderExclusionReason(
  action: AutomationAction,
  destinationKind: ClaimedAutomationRun['snapshot']['destination']['kind'],
  defaults: AutomationModelDefaults,
  isProviderExcluded: (provider: string) => boolean,
): string | undefined {
  if (destinationKind !== 'newInstance' || action.systemAction) return undefined;
  if (action.provider && action.provider !== 'auto') return undefined;
  const resolved = resolveAutomationSpawnTarget(action, defaults).provider;
  if (!resolved || resolved === 'auto' || !isProviderExcluded(resolved)) return undefined;
  return `Resolved provider ${resolved} is excluded from automation`;
}

export function refuseExcludedAutomaticProvider(
  host: AutomationRefusalHost,
  action: AutomationAction,
  runId: string,
  defaults: AutomationModelDefaults,
  isProviderExcluded: (provider: string) => boolean,
): boolean {
  const reason = automaticProviderExclusionReason(action, 'newInstance', defaults, isProviderExcluded);
  if (!reason) return false;
  const skipped = host.store.terminalizeRun(runId, 'skipped', reason, undefined, host.now());
  if (skipped) host.handleTerminalRun(skipped, { retryable: false });
  return true;
}

/**
 * Ends a run whose time limit passed before it had a session. One still waiting for the network never started, so it is
 * recorded as missed and does not count as a failure.
 */
export function endRunAtTimeLimit(host: AutomationRefusalHost, run: AutomationRun, reason: string): void {
  if (!isWaitingForNetwork(run)) return failRunWithoutRetry(host, run.id, reason);
  const missed = host.store.terminalizeRun(run.id, 'skipped', MISSED_WHILE_OFFLINE, undefined, host.now());
  if (missed) host.handleTerminalRun(missed, { retryable: false });
}

/** Fails a run with a plain reason and no retry. Used by `AutomationRunner.stopRun`. */
export function failRunWithoutRetry(host: AutomationRefusalHost, runId: string, reason: string): void {
  const failed = host.store.terminalizeRun(runId, 'failed', reason, undefined, host.now());
  if (failed) host.handleTerminalRun(failed, { retryable: false });
}
