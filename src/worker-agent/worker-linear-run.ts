/**
 * A session on this worker that must have none of Linear's tools (`SpawnParams.linearRun`).
 *
 * The controller cannot read this computer's Claude sign-in and configuration files, so it sends only a flag. Marking
 * the session in this process's registry before its adapter is built makes `createClaudeAdapter` deny every Linear
 * server those files give it, exactly as it does for a Linear run session on the controller's computer. The mark is
 * keyed by the controller's session id (`owningInstanceId`), which is what the adapter reads back, and lasts until the
 * session ends or its spawn fails.
 */
import { removeInstanceLinearRun, setInstanceLinearRun } from '../main/instance/lifecycle/linear-run-session-scoping';

interface LinearRunSpawn {
  linearRun?: true;
  cliType: string;
  owningInstanceId?: string;
}

/** Marks the session, or refuses a request this worker cannot honour; does nothing for an ordinary session. */
export function beginWorkerLinearRun(params: LinearRunSpawn): void {
  if (!params.linearRun) return;
  if (params.cliType !== 'claude' || !params.owningInstanceId) {
    throw new Error('Only a Claude session can have Linear\'s tools taken away on a worker.');
  }
  setInstanceLinearRun(params.owningInstanceId, true);
}

export function endWorkerLinearRun(params: LinearRunSpawn): void {
  if (params.linearRun && params.owningInstanceId) removeInstanceLinearRun(params.owningInstanceId);
}
