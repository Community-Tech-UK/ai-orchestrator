import {
  NET_ERROR_PATTERN,
  TestBrowserProbeRefusal,
  TestBrowserProbeResultSchema,
  TEST_BROWSER_PROBE_DEFAULT_WAIT_MS,
  assertProbeUrlAllowed,
  type TestBrowserProbeParams,
  type TestBrowserProbeResult,
} from '../main/remote-node/test-browser-probe-rpc';
import type { TestBrowserCdpConnection } from './worker-test-browser-cdp';

/**
 * The probe for one tab that is NOT shared with the Browser Gateway, in the worker's own test-owned browser.
 *
 * It drives that browser over the worker's private DevTools pipe (no port, so nothing else can attach), opens a new
 * tab, navigates it to the URL and reads what the Harness extension recorded about it through the extension's own
 * service worker, using ONE fixed expression: nothing the caller sends is ever evaluated. The pipe is shared with the
 * control action and the shared-tab step, so the probe only removes its own listener and never closes the pipe.
 */

const POLL_MS = 250;
/** Time for the extension's request listeners and Chrome's prompt page to settle once the challenge arrived. */
const SETTLE_AFTER_RESPONSE_MS = 1_000;
const SERVICE_WORKER_WAIT_MS = 5_000;
const CLOSE_WAIT_MS = 3_000;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const TARGET_ID_PATTERN = /^[0-9A-Fa-f]{8,64}$/;
const EXTENSION_WORKER_URL = /^chrome-extension:\/\/[a-p]{32}\/background\.js$/;

type CdpResult = Record<string, unknown>;

export interface TestBrowserProbeDeps {
  /** The worker's open DevTools pipe to its test-owned browser. */
  cdp: TestBrowserCdpConnection;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/**
 * The only script ever evaluated: it runs in an extension service worker, takes no input except the probe tab's
 * target id (already checked against TARGET_ID_PATTERN) and returns plain facts. The `held` test is the one
 * `confirmedHttpAuthChallenge` applies in background.js, without needing a recorded challenge. Chrome's own component
 * extensions also run a `background.js` worker, so a worker without the Harness extension's state answers
 * `{ ours: false }` and the next one is tried.
 */
function extensionStateExpression(targetId: string, origin: string): string {
  return `(async () => {
  if (typeof getStatusPayload !== 'function' || typeof controlledTabLeases === 'undefined'
    || typeof httpAuthChallenges === 'undefined' || !globalThis.chrome?.debugger) return { ours: false };
  const entry = (await chrome.debugger.getTargets()).find((target) => target.id === ${JSON.stringify(targetId)});
  if (!entry || typeof entry.tabId !== 'number') return { found: false };
  const tabId = entry.tabId;
  const frames = await chrome.webNavigation.getAllFrames({ tabId }).catch(() => null);
  const active = Array.isArray(frames)
    ? frames.filter((frame) => frame && (frame.documentLifecycle === undefined || frame.documentLifecycle === 'active'))
    : [];
  let held = false;
  try {
    held = active.length === 1 && active[0].frameId === 0 && active[0].errorOccurred === true
      && new URL(String(active[0].url)).origin === ${JSON.stringify(origin)};
  } catch {}
  const shared = getStatusPayload().sharedTabs;
  return {
    found: true,
    version: chrome.runtime.getManifest().version,
    tabId,
    held,
    inShared: shared.some((item) => item && item.tabId === tabId),
    sharedCount: shared.length,
    controlled: controlledTabLeases.has(tabId),
    observed: isGatewayObservedTab(tabId),
    recorded: httpAuthChallenges.has(tabId),
    recordedCount: httpAuthChallenges.size,
    reported: (await pendingHttpAuthChallenge(tabId)) !== undefined,
  };
})()`;
}

interface ExtensionFacts {
  ours?: false;
  found?: boolean;
  version?: string;
  tabId?: number;
  held?: boolean;
  inShared?: boolean;
  sharedCount?: number;
  controlled?: boolean;
  observed?: boolean;
  recorded?: boolean;
  recordedCount?: number;
  reported?: boolean;
}

function challengeScheme(headers: unknown): string | undefined {
  if (!headers || typeof headers !== 'object') return undefined;
  for (const [name, value] of Object.entries(headers as Record<string, unknown>)) {
    if (name.toLowerCase() !== 'www-authenticate' && name.toLowerCase() !== 'proxy-authenticate') continue;
    const first = String(value).trimStart().split(/[\s,]/)[0] ?? '';
    return /^[A-Za-z][A-Za-z0-9-]{0,39}$/.test(first) ? first : undefined;
  }
  return undefined;
}

export async function probeUnsharedTab(params: TestBrowserProbeParams, deps: TestBrowserProbeDeps): Promise<TestBrowserProbeResult> {
  const url = assertProbeUrlAllowed(params.url);
  const waitMs = params.waitMs ?? TEST_BROWSER_PROBE_DEFAULT_WAIT_MS;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = deps.now ?? Date.now;
  const cdp = deps.cdp;
  let targetId: string | undefined;
  let stopListening: (() => void) | undefined;
  try {
    const created = await cdp.send<CdpResult>('Target.createTarget', { url: 'about:blank' });
    targetId = typeof created['targetId'] === 'string' ? created['targetId'] : undefined;
    if (!targetId || !TARGET_ID_PATTERN.test(targetId)) {
      throw new TestBrowserProbeRefusal('test_browser_tab_not_created', 'The test-owned browser did not open a tab');
    }
    const attached = await cdp.send<CdpResult>('Target.attachToTarget', { targetId, flatten: true });
    const tabSession = String(attached['sessionId']);
    let status: number | undefined;
    let scheme: string | undefined;
    // The document's status and headers come on Network.responseReceived and on Network.responseReceivedExtraInfo
    // (headless Chrome for Testing 159 sends both for a 401, measured 10 Dec 2026); whichever arrives first is used.
    // Extra info has no resource type, so it is matched to the document request by id (either event can come first).
    const documentRequests = new Set<string>();
    const extraInfo = new Map<string, { status: number; headers: unknown }>();
    const settle = (requestId: string, code: unknown, headers: unknown): void => {
      // 3xx is a redirect hop: the status that matters is the one the final page answers with.
      if (status !== undefined || typeof code !== 'number' || REDIRECT_STATUSES.has(code)) return;
      status = code;
      scheme = challengeScheme(headers);
      documentRequests.delete(requestId);
      extraInfo.delete(requestId);
    };
    stopListening = cdp.onEvent((message) => {
      if (message.sessionId !== tabSession || status !== undefined) return;
      const event = message.params;
      const requestId = typeof event['requestId'] === 'string' ? event['requestId'] : '';
      if (message.method === 'Network.requestWillBeSent' && event['type'] === 'Document' && requestId) {
        documentRequests.add(requestId);
        const early = extraInfo.get(requestId);
        if (early) settle(requestId, early.status, early.headers);
      } else if (message.method === 'Network.responseReceivedExtraInfo' && requestId) {
        const code = event['statusCode'];
        if (documentRequests.has(requestId)) settle(requestId, code, event['headers']);
        else if (typeof code === 'number') extraInfo.set(requestId, { status: code, headers: event['headers'] });
      } else if (message.method === 'Network.responseReceived' && event['type'] === 'Document') {
        const response = (event['response'] ?? {}) as Record<string, unknown>;
        settle(requestId, response['status'], response['headers']);
      }
    });
    await cdp.send('Network.enable', {}, tabSession);
    // Not awaited: while a sign-in prompt waits, the navigation may not finish at all. When it fails (a refused
    // connection, an unknown host, or a challenge headless Chrome gives up on) Chrome answers with its error code.
    let errorText: string | undefined;
    void cdp.send<CdpResult>('Page.navigate', { url: url.href }, tabSession).then((navigated) => {
      const text = navigated['errorText'];
      if (typeof text === 'string' && NET_ERROR_PATTERN.test(text)) errorText = text;
    }, () => undefined);

    const deadline = now() + waitMs;
    while (status === undefined && errorText === undefined && now() < deadline) await sleep(POLL_MS);
    if (status !== undefined || errorText !== undefined) await sleep(SETTLE_AFTER_RESPONSE_MS);

    const facts = await readExtensionFacts(cdp, targetId, url.origin, sleep, now);
    const result: TestBrowserProbeResult = {
      origin: url.origin,
      navigation: {
        ...(status !== undefined ? { status } : {}),
        ...(scheme ? { challengeScheme: scheme } : {}),
        ...(errorText ? { errorText } : {}),
      },
      extension: facts?.found
        ? {
            reached: true,
            version: String(facts.version),
            tabId: Number(facts.tabId),
            tabHeldOnPromptPage: facts.held === true,
            tabInSharedInventory: facts.inShared === true,
            sharedTabCount: Number(facts.sharedCount),
            tabControlledByGateway: facts.controlled === true,
            tabObservedByGateway: facts.observed === true,
            challengeRecorded: facts.recorded === true,
            recordedChallengeCount: Number(facts.recordedCount),
            challengeReportedToGateway: facts.reported === true,
          }
        : { reached: false },
      tabClosed: false,
    };
    result.tabClosed = await closeTab(cdp, targetId, sleep, now);
    targetId = undefined;
    return TestBrowserProbeResultSchema.parse(result);
  } finally {
    // Every exit closes the probe tab and drops the listener; a failure here must not hide the real error.
    stopListening?.();
    if (targetId) await closeTab(cdp, targetId, sleep, now).catch(() => false);
  }
}

/**
 * Waits briefly for the extension service workers (a request wakes them), then reads the Harness extension's facts with
 * the fixed script, trying each `background.js` worker until one is the Harness extension.
 */
async function readExtensionFacts(
  cdp: TestBrowserCdpConnection,
  targetId: string,
  origin: string,
  sleep: (ms: number) => Promise<void>,
  now: () => number,
): Promise<ExtensionFacts | undefined> {
  const deadline = now() + SERVICE_WORKER_WAIT_MS;
  const tried = new Set<string>();
  do {
    const listed = await cdp.send<CdpResult>('Target.getTargets');
    const infos = Array.isArray(listed['targetInfos']) ? (listed['targetInfos'] as Array<Record<string, unknown>>) : [];
    const workerIds = infos
      .filter((info) => info['type'] === 'service_worker' && EXTENSION_WORKER_URL.test(String(info['url'])))
      .map((info) => String(info['targetId']))
      .filter((id) => !tried.has(id));
    for (const workerId of workerIds) {
      tried.add(workerId);
      const facts = await evaluateInWorker(cdp, workerId, targetId, origin);
      if (facts) return facts;
    }
    await sleep(POLL_MS);
  } while (now() < deadline);
  return undefined;
}

/** The Harness extension's facts from one worker; undefined when that worker belongs to another extension. */
async function evaluateInWorker(
  cdp: TestBrowserCdpConnection,
  workerId: string,
  targetId: string,
  origin: string,
): Promise<ExtensionFacts | undefined> {
  const attached = await cdp.send<CdpResult>('Target.attachToTarget', { targetId: workerId, flatten: true });
  const session = String(attached['sessionId']);
  try {
    const evaluated = await cdp.send<CdpResult>('Runtime.evaluate', {
      expression: extensionStateExpression(targetId, origin),
      awaitPromise: true,
      returnByValue: true,
    }, session);
    if (evaluated['exceptionDetails']) {
      throw new TestBrowserProbeRefusal('extension_state_unreadable', 'The extension did not return its tab state');
    }
    const value = (evaluated['result'] as { value?: unknown } | undefined)?.value;
    if (!value || typeof value !== 'object' || (value as ExtensionFacts).ours === false) return undefined;
    return value as ExtensionFacts;
  } finally {
    await cdp.send('Target.detachFromTarget', { sessionId: session }).catch(() => undefined);
  }
}

/** Closes the probe tab and returns whether the browser's target list no longer holds it. */
async function closeTab(
  cdp: TestBrowserCdpConnection,
  targetId: string,
  sleep: (ms: number) => Promise<void>,
  now: () => number,
): Promise<boolean> {
  await cdp.send('Target.closeTarget', { targetId }).catch(() => undefined);
  const deadline = now() + CLOSE_WAIT_MS;
  do {
    const listed = await cdp.send<CdpResult>('Target.getTargets').catch(() => undefined);
    const infos = Array.isArray(listed?.['targetInfos']) ? (listed!['targetInfos'] as Array<Record<string, unknown>>) : [];
    if (listed && !infos.some((info) => info['targetId'] === targetId)) return true;
    await sleep(POLL_MS);
  } while (now() < deadline);
  return false;
}
