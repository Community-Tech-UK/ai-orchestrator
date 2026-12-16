import type { BrowserExtensionCommandReceipt } from './browser-extension-command-delivery';

/**
 * A read backed by a cached copy waits this long for the extension's receipt, which says whether another session
 * holds the tab (a relay round trip took about 2 s on 13 December 2026). Under 5 s, so a stalled channel fails
 * the read rather than waiting out a channel recovery.
 */
export const HOLD_CHECK_WAIT_MS = 4_000;
/** After that receipt, how long the live read has before the cached copy answers instead. */
const CACHED_READ_PROBE_MS = 1_000;

/**
 * The live read, or 'cached' when the cached copy may answer instead: only once the extension's receipt has
 * confirmed that no other session holds the tab and the live read has then taken longer than the probe. Every
 * Harness holds every tab's cached copy, so without that receipt (an older extension, a slow relay, a channel that
 * is down) the read waits for its live answer or fails.
 *
 * `sendLive` starts the live command with the given wait and receipt callback.
 */
export async function liveReadOrCachedCopy(
  sendLive: (timeoutMs: number, onReceived: (receipt: BrowserExtensionCommandReceipt) => void) => Promise<unknown>,
): Promise<{ live: unknown } | 'cached'> {
  let probe: ReturnType<typeof setTimeout> | undefined;
  let allowCachedCopy: () => void = () => undefined;
  const cachedCopyAllowed = new Promise<'cached'>((resolve) => {
    allowCachedCopy = () => resolve('cached');
  });
  const live = sendLive(HOLD_CHECK_WAIT_MS, (receipt) => {
    if (receipt.holdChecked) probe = setTimeout(allowCachedCopy, CACHED_READ_PROBE_MS);
  });
  try {
    return await Promise.race([live.then((result) => ({ live: result })), cachedCopyAllowed]);
  } finally {
    clearTimeout(probe);
    // The live read may still settle after the cached copy answered.
    live.catch(() => undefined);
  }
}
