import { BROWSER_EXTENSION_CHANNEL_RECOVERY_WAIT_MS } from './browser-extension-command-store';

const EXTENSION_COMMAND_RESULT_GRACE_MS = 5_000;
const SHORT_EXTENSION_COMMAND_RESULT_GRACE_MS = 500;

/** The three waits of one extension command, from how long it may run in Chrome. */
export interface BrowserExtensionCommandWaits {
  /** How long the caller waits for a result: the run time plus a grace for the reply to travel back. */
  timeoutMs: number;
  executionTimeoutMs: number;
  undeliveredWaitMs: number;
}

/**
 * Short run times are deliberate cache-freshness probes (e.g. the 1s snapshot
 * probe backed by a cached copy), so they must stay fast. Everything else gets
 * an undelivered-wait long enough to ride out one extension service-worker
 * recovery cycle: while a command is still queued it has provably not run, so
 * waiting longer is safe even for mutations.
 */
export function browserExtensionCommandWaits(executionTimeoutMs: number): BrowserExtensionCommandWaits {
  const longCommand = executionTimeoutMs >= 5_000;
  const timeoutMs = executionTimeoutMs
    + (longCommand ? EXTENSION_COMMAND_RESULT_GRACE_MS : SHORT_EXTENSION_COMMAND_RESULT_GRACE_MS);
  return {
    timeoutMs,
    executionTimeoutMs,
    undeliveredWaitMs: longCommand ? Math.max(timeoutMs, BROWSER_EXTENSION_CHANNEL_RECOVERY_WAIT_MS) : timeoutMs,
  };
}
