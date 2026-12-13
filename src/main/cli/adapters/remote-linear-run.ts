/**
 * Linear run sessions on a worker node.
 *
 * A session that works on a Linear ticket, or is a test child of one, must have none of Linear's tools
 * (`linear-run-session.ts`). Linear's tools reach a Claude session from the computer's own Claude sign-in and
 * configuration files, which this machine cannot read, so a remote session carries only a flag and the node builds the
 * deny rules itself when it starts the session (`LocalInstanceManager.spawn`). Only Claude has that on a node, and
 * only a worker that advertises `claudeLinearRun: 1`: an older worker would drop the flag and start the session with
 * Linear's tools, so it is refused there instead.
 */
import { LINEAR_RUN_REMOTE_REFUSAL } from '../../../shared/utils/linear-run-session';
import type { WorkerNodeCapabilities } from '../../../shared/types/worker-node.types';
import type { CliType } from '../cli-detection';
import type { UnifiedSpawnOptions } from './adapter-factory.types';

/** The `claudeLinearRun` capability value whose wire shape this coordinator sends. */
export const REMOTE_LINEAR_RUN_PROTOCOL = 1;

export const REMOTE_LINEAR_RUN_UNSUPPORTED =
  "This worker is out of date, so Harness can't take Linear's tools away from a Claude session on it. Update the worker, or run the session on this computer.";

/**
 * Fail closed: a Linear run session must never reach a worker that would start it with Linear's tools.
 * Called when the adapter is created and again when it spawns, because the node may have re-registered
 * on an older build in between.
 */
export function assertRemoteLinearRunSupported(
  cliType: CliType,
  options: Pick<UnifiedSpawnOptions, 'linearRun'>,
  capabilities: Pick<WorkerNodeCapabilities, 'claudeLinearRun'> | undefined,
): void {
  if (!options.linearRun) return;
  if (cliType !== 'claude') throw new Error(LINEAR_RUN_REMOTE_REFUSAL);
  // Registration capabilities reach the registry unparsed: accept only the exact value.
  if (capabilities?.claudeLinearRun !== REMOTE_LINEAR_RUN_PROTOCOL) throw new Error(REMOTE_LINEAR_RUN_UNSUPPORTED);
}
