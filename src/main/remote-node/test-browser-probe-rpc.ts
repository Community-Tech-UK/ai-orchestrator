import { z } from 'zod/v4';

/**
 * Wire contract for `browser.testBrowser.unsharedTabProbe`: open a URL in a NEW tab of a disposable worker's
 * test-owned browser (never shared with the Browser Gateway) and report what Chrome and the Harness extension
 * recorded about it. Shared by the coordinator (which refuses early) and the worker (which is the authority).
 */

export const TEST_BROWSER_PROBE_URL_MAX = 2048;
export const TEST_BROWSER_PROBE_DEFAULT_WAIT_MS = 8_000;
export const TEST_BROWSER_PROBE_MIN_WAIT_MS = 1_000;
export const TEST_BROWSER_PROBE_MAX_WAIT_MS = 30_000;
/** Navigation wait, one pass over the extension and cleanup, with room to spare. */
export const TEST_BROWSER_PROBE_RPC_TIMEOUT_MS = TEST_BROWSER_PROBE_MAX_WAIT_MS + 30_000;

export class TestBrowserProbeRefusal extends Error {
  constructor(readonly code: string, message: string) {
    super(`${message} (${code})`);
    this.name = 'TestBrowserProbeRefusal';
  }
}

/** Plain http(s) only, and never a URL that carries a user name or password. Throws TestBrowserProbeRefusal. */
export function assertProbeUrlAllowed(raw: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new TestBrowserProbeRefusal('probe_url_invalid', 'The probe URL is not a valid URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new TestBrowserProbeRefusal('probe_url_scheme_refused', 'The probe URL must be http or https');
  }
  if (parsed.username || parsed.password) {
    throw new TestBrowserProbeRefusal('probe_url_credentials_refused', 'The probe URL must not carry a user name or password');
  }
  return parsed;
}

export const TestBrowserProbeParamsSchema = z.object({
  url: z.string().trim().min(1).max(TEST_BROWSER_PROBE_URL_MAX).superRefine((value, context) => {
    try {
      assertProbeUrlAllowed(value);
    } catch (error) {
      context.addIssue({ code: 'custom', message: error instanceof Error ? error.message : 'invalid probe URL' });
    }
  }),
  waitMs: z.number().int().min(TEST_BROWSER_PROBE_MIN_WAIT_MS).max(TEST_BROWSER_PROBE_MAX_WAIT_MS).optional(),
}).strict();
export type TestBrowserProbeParams = z.infer<typeof TestBrowserProbeParamsSchema>;

/** Chrome's own network error codes only; nothing else from the navigation is echoed. */
export const NET_ERROR_PATTERN = /^net::ERR_[A-Z0-9_]{1,80}$/;

export const TestBrowserProbeResultSchema = z.object({
  /** Origin of the page requested (the path and query are not echoed). */
  origin: z.string().max(300),
  navigation: z.object({
    /** HTTP status of the main document, when one arrived. */
    status: z.number().int().optional(),
    /** `Basic`, `Digest` and so on, from the challenge header; never the realm or any credential. */
    challengeScheme: z.string().max(40).optional(),
    /**
     * Chrome's network error for the navigation (`net::ERR_CONNECTION_REFUSED` and so on), when it failed. With no
     * status, it says the page was never reached: a refused connection also leaves Chrome's error page, which passes
     * the extension's prompt-page test below.
     */
    errorText: z.string().regex(NET_ERROR_PATTERN).optional(),
  }).strict(),
  extension: z.discriminatedUnion('reached', [
    z.object({ reached: z.literal(false) }).strict(),
    z.object({
      reached: z.literal(true),
      version: z.string().max(128),
      /** The extension's own tab id for the probe tab. */
      tabId: z.number().int(),
      /** True when the tab's one active top frame is Chrome's error page at the requested origin: the page Chrome holds a tab on while its sign-in prompt waits (the extension's own test, which a network error page also passes; read it with `navigation`). */
      tabHeldOnPromptPage: z.boolean(),
      /** What the extension's tab inventory (getStatusPayload().sharedTabs) holds. */
      tabInSharedInventory: z.boolean(),
      sharedTabCount: z.number().int().nonnegative(),
      tabControlledByGateway: z.boolean(),
      /** The extension's own test for whether it records and answers challenges on this tab. */
      tabObservedByGateway: z.boolean(),
      /** True when the extension holds a recorded challenge for this tab. */
      challengeRecorded: z.boolean(),
      recordedChallengeCount: z.number().int().nonnegative(),
      /** True when a gateway tab read would report an `httpAuthChallenge` for this tab. */
      challengeReportedToGateway: z.boolean(),
    }).strict(),
  ]),
  /** The probe tab was closed and is gone from the browser's target list. */
  tabClosed: z.boolean(),
}).strict();
export type TestBrowserProbeResult = z.infer<typeof TestBrowserProbeResultSchema>;
