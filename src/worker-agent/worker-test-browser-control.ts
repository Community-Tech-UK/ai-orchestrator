import {
  TestBrowserControlRefusal,
  type TestBrowserControlParams,
  type TestBrowserControlResult,
} from '../main/remote-node/test-browser-control-rpc';
import type { TestBrowserCdpConnection } from './worker-test-browser-cdp';

const WORKER_VERSION_WAIT_MS = 3_000;
const STOP_WAIT_MS = 5_000;

export interface TestBrowserControlWaits {
  /** How long to wait for the browser to list the extension's worker after DevTools is enabled. */
  workerVersionWaitMs?: number;
  /** How long to wait for the worker to report stopped. */
  stopWaitMs?: number;
}
/** The extension's own worker script; the test browser loads nothing else, and a version for any other script is ignored. */
const EXTENSION_WORKER_SCRIPT = /^chrome-extension:\/\/[a-p]{32}\/background\.js$/;

interface TargetInfo {
  targetId: string;
  type: string;
  url: string;
}

interface WorkerVersion {
  versionId: string;
  scriptURL: string;
  runningStatus: string;
}

function sameAddress(a: string, b: string): boolean {
  try {
    return new URL(a).href === new URL(b).href;
  } catch {
    return false;
  }
}

async function pageTargets(cdp: TestBrowserCdpConnection): Promise<TargetInfo[]> {
  const { targetInfos } = await cdp.send<{ targetInfos: TargetInfo[] }>('Target.getTargets');
  return targetInfos.filter((target) => target.type === 'page');
}

/** True when the address is a bare origin: the form the gateway keeps for a tab under secret protection (LT-1306). */
function isBareOrigin(address: string): boolean {
  try {
    const parsed = new URL(address);
    return parsed.pathname === '/' && parsed.search === '' && parsed.hash === '';
  } catch {
    return false;
  }
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

/**
 * Closes the one page with this exact address, as a person closing its tab does. A bare origin (what the gateway keeps
 * for a protected tab, whose full address it hides) with no exact match falls back to the one page on that origin;
 * several pages on it are ambiguous and nothing is closed.
 */
export async function closeTestBrowserPage(cdp: TestBrowserCdpConnection, url: string): Promise<TestBrowserControlResult> {
  const pages = await pageTargets(cdp);
  let matches = pages.filter((target) => sameAddress(target.url, url));
  if (matches.length === 0 && isBareOrigin(url)) matches = pages.filter((target) => sameOrigin(target.url, url));
  if (matches.length === 0) throw new TestBrowserControlRefusal('test_browser_page_not_found');
  if (matches.length > 1) throw new TestBrowserControlRefusal('test_browser_page_ambiguous');
  const { success } = await cdp.send<{ success?: boolean }>('Target.closeTarget', { targetId: matches[0]!.targetId });
  if (success === false) throw new TestBrowserControlRefusal('test_browser_page_not_found');
  return { action: 'close_tab', closed: true };
}

/**
 * Stops the extension's service worker the way Chrome does when it idles one out: storage the extension keeps for the
 * browser session (`chrome.storage.session`) survives, and the worker starts again on its next event (the 30 second
 * inventory alarm). Needs a page to attach to; the test browser always holds its opening about:blank page.
 */
export async function stopTestBrowserServiceWorker(
  cdp: TestBrowserCdpConnection,
  waits: TestBrowserControlWaits = {},
): Promise<TestBrowserControlResult> {
  const pages = await pageTargets(cdp);
  if (pages.length === 0) throw new TestBrowserControlRefusal('test_browser_control_unavailable');
  const { sessionId } = await cdp.send<{ sessionId: string }>('Target.attachToTarget', {
    targetId: pages[0]!.targetId,
    flatten: true,
  });
  const versions = new Map<string, WorkerVersion>();
  const waiters = new Set<() => void>();
  const off = cdp.onEvent((event) => {
    if (event.sessionId !== sessionId || event.method !== 'ServiceWorker.workerVersionUpdated') return;
    for (const version of (event.params['versions'] as WorkerVersion[] | undefined) ?? []) {
      if (EXTENSION_WORKER_SCRIPT.test(version.scriptURL)) versions.set(version.versionId, version);
    }
    for (const wake of [...waiters]) wake();
  });
  const waitFor = (ready: () => boolean, timeoutMs: number): Promise<boolean> => new Promise((resolve) => {
    if (ready()) return resolve(true);
    const finish = (value: boolean): void => {
      clearTimeout(timer);
      waiters.delete(check);
      resolve(value);
    };
    const check = (): void => { if (ready()) finish(true); };
    const timer = setTimeout(() => finish(false), timeoutMs);
    timer.unref?.();
    waiters.add(check);
  });
  try {
    await cdp.send('ServiceWorker.enable', {}, sessionId);
    await waitFor(() => versions.size > 0, waits.workerVersionWaitMs ?? WORKER_VERSION_WAIT_MS);
    if (versions.size === 0) throw new TestBrowserControlRefusal('test_browser_service_worker_not_found');
    const running = [...versions.values()].filter((version) => version.runningStatus === 'running');
    if (running.length === 0) throw new TestBrowserControlRefusal('test_browser_service_worker_not_running');
    if (running.length > 1) throw new TestBrowserControlRefusal('test_browser_service_worker_not_found');
    const target = running[0]!;
    await cdp.send('ServiceWorker.stopWorker', { versionId: target.versionId }, sessionId);
    const stopped = await waitFor(() => versions.get(target.versionId)?.runningStatus === 'stopped', waits.stopWaitMs ?? STOP_WAIT_MS);
    if (!stopped) throw new TestBrowserControlRefusal('test_browser_service_worker_not_stopped');
    return { action: 'stop_service_worker', stopped: true, runningStatus: 'stopped' };
  } finally {
    off();
    // Best effort: the session is ours alone, and a closed pipe has nothing left to clean.
    await cdp.send('ServiceWorker.disable', {}, sessionId).catch(() => undefined);
    await cdp.send('Target.detachFromTarget', { sessionId }).catch(() => undefined);
  }
}

export function runTestBrowserControl(
  cdp: TestBrowserCdpConnection,
  params: TestBrowserControlParams,
  waits?: TestBrowserControlWaits,
): Promise<TestBrowserControlResult> {
  return params.action === 'close_tab' ? closeTestBrowserPage(cdp, params.url) : stopTestBrowserServiceWorker(cdp, waits);
}
