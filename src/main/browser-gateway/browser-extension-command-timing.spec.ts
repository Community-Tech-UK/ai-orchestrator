import { describe, expect, it } from 'vitest';
import { browserExtensionCommandWaits } from './browser-extension-command-timing';
import { BROWSER_EXTENSION_CHANNEL_RECOVERY_WAIT_MS } from './browser-extension-command-store';

describe('browserExtensionCommandWaits', () => {
  it('gives an ordinary command a reply grace and rides out one channel recovery while undelivered', () => {
    expect(browserExtensionCommandWaits(30_000)).toEqual({
      timeoutMs: 35_000,
      executionTimeoutMs: 30_000,
      undeliveredWaitMs: BROWSER_EXTENSION_CHANNEL_RECOVERY_WAIT_MS,
    });
  });

  it('keeps a short freshness probe fast', () => {
    expect(browserExtensionCommandWaits(1_000)).toEqual({
      timeoutMs: 1_500,
      executionTimeoutMs: 1_000,
      undeliveredWaitMs: 1_500,
    });
  });

  it('treats five seconds as the first ordinary run time', () => {
    expect(browserExtensionCommandWaits(4_999).undeliveredWaitMs).toBe(5_499);
    expect(browserExtensionCommandWaits(5_000).undeliveredWaitMs).toBe(BROWSER_EXTENSION_CHANNEL_RECOVERY_WAIT_MS);
  });

  it('never waits less for delivery than for the reply', () => {
    const waits = browserExtensionCommandWaits(120_000);
    expect(waits.timeoutMs).toBe(125_000);
    expect(waits.undeliveredWaitMs).toBe(125_000);
  });
});
