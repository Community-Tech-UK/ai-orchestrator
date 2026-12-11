import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import type { spawn } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TestBrowserProbeParamsSchema } from '../main/remote-node/test-browser-probe-rpc';
import { TestBrowserCdp } from './worker-test-browser-cdp';
import { probeUnsharedTab } from './worker-test-browser-probe';
import { WorkerTestBrowser } from './worker-test-browser';

const TAB = 'AAAA1111BBBB2222';
const WORKER = 'WORKER00000001';
const EXTENSION_URL = `chrome-extension://${'a'.repeat(32)}/background.js`;

interface FakeBehaviour {
  /** Status of the main document; undefined sends no response at all. */
  status?: number;
  authHeader?: string;
  extensionWorker?: boolean;
  evaluateThrows?: boolean;
  facts?: Record<string, unknown>;
  /** The tab survives closeTarget. */
  tabStaysOpen?: boolean;
  /** createTarget never answers. */
  hangOnCreate?: boolean;
  /**
   * How the status arrives. 'response' is Network.responseReceived alone. 'extraInfo' is a document request, then
   * only responseReceivedExtraInfo. 'chrome401' is what headless Chrome for Testing 159 sent for a 401 (measured
   * 10 Dec 2026): request, extra info, response, then the navigation fails with net::ERR_INVALID_AUTH_CREDENTIALS.
   * 'extraInfoFirst' sends the extra info before the request event. 'redirectThenExtraInfo' puts a 302 hop first. 'subresourceOnly' challenges an image, not the page.
   */
  delivery?: 'response' | 'extraInfo' | 'extraInfoFirst' | 'redirectThenExtraInfo' | 'subresourceOnly' | 'chrome401';
  /** Page.navigate answers with this errorText (a failed navigation). */
  navigateError?: string;
  /** Chrome's own component extensions' `background.js` workers, listed before the Harness one. */
  componentWorkers?: number;
}

const UNSHARED_FACTS = {
  found: true,
  version: '0.2.64',
  tabId: 17,
  held: true,
  inShared: false,
  sharedCount: 0,
  controlled: false,
  observed: false,
  recorded: false,
  recordedCount: 0,
  reported: false,
};

let scratch: string;
let calls: Array<{ method: string; params: Record<string, unknown>; sessionId?: string }>;
let open: Set<string>;
let behaviour: FakeBehaviour;
let browser: FakeBrowser;

/**
 * The browser's side of `--remote-debugging-pipe`: it reads NUL-ended JSON commands and answers on the other stream,
 * so the probe runs against the real pipe client the worker uses.
 */
class FakeBrowser {
  readonly fromBrowser = new PassThrough();
  readonly toBrowser = new PassThrough();
  readonly cdp: TestBrowserCdp;
  private buffered = '';

  constructor(commandTimeoutMs?: number) {
    this.cdp = new TestBrowserCdp(this.fromBrowser, this.toBrowser, commandTimeoutMs);
    this.toBrowser.on('data', (chunk: Buffer) => {
      this.buffered += chunk.toString('utf8');
      let end = this.buffered.indexOf('\0');
      while (end !== -1) {
        const raw = this.buffered.slice(0, end);
        this.buffered = this.buffered.slice(end + 1);
        this.onCommand(JSON.parse(raw) as { id: number; method: string; params: Record<string, unknown>; sessionId?: string });
        end = this.buffered.indexOf('\0');
      }
    });
  }

  private write(message: Record<string, unknown>): void {
    this.fromBrowser.write(`${JSON.stringify(message)}\0`);
  }

  private reply(id: number, result: Record<string, unknown>): void {
    this.write({ id, result });
  }

  private onCommand(message: { id: number; method: string; params: Record<string, unknown>; sessionId?: string }): void {
    calls.push({ method: message.method, params: message.params, sessionId: message.sessionId });
    switch (message.method) {
      case 'Target.createTarget':
        if (behaviour.hangOnCreate) return;
        open.add(TAB);
        return this.reply(message.id, { targetId: TAB });
      case 'Target.attachToTarget': {
        const targetId = String(message.params['targetId']);
        const sessionId = targetId === TAB ? 'tab-session' : targetId === WORKER ? 'worker-session' : `component-session-${targetId}`;
        return this.reply(message.id, { sessionId });
      }
      case 'Network.enable':
        return this.reply(message.id, {});
      case 'Page.navigate': {
        // Chrome sends the response events before it answers the navigation, as measured.
        if (behaviour.status !== undefined) this.sendNavigationEvents(behaviour.status);
        const navigateError = behaviour.delivery === 'chrome401' ? 'net::ERR_INVALID_AUTH_CREDENTIALS' : behaviour.navigateError;
        return this.reply(message.id, { frameId: TAB, ...(navigateError ? { errorText: navigateError } : {}) });
      }
      case 'Target.getTargets':
        return this.reply(message.id, {
          targetInfos: [
            ...[...open].map((targetId) => ({ targetId, type: 'page', url: 'https://example.test/' })),
            ...Array.from({ length: behaviour.componentWorkers ?? 0 }, (_, index) => ({
              targetId: `COMPONENT${index}`, type: 'service_worker', url: `chrome-extension://${'b'.repeat(31)}${'cd'[index % 2]}/background.js`,
            })),
            ...(behaviour.extensionWorker ? [{ targetId: WORKER, type: 'service_worker', url: EXTENSION_URL }] : []),
          ],
        });
      case 'Runtime.evaluate':
        // Another extension's worker has none of the Harness extension's state, so the fixed script says so.
        if (message.sessionId?.startsWith('component-session-')) return this.reply(message.id, { result: { value: { ours: false } } });
        if (behaviour.evaluateThrows) return this.reply(message.id, { exceptionDetails: { text: 'boom' } });
        return this.reply(message.id, { result: { value: behaviour.facts } });
      case 'Target.closeTarget':
        if (!behaviour.tabStaysOpen) open.delete(String(message.params['targetId']));
        return this.reply(message.id, { success: true });
      default:
        return this.reply(message.id, {});
    }
  }

  private sendNavigationEvents(status: number): void {
    const send = (method: string, params: Record<string, unknown>) => this.write({ method, sessionId: 'tab-session', params });
    const headers: Record<string, string> = behaviour.authHeader ? { 'www-authenticate': behaviour.authHeader } : {};
    const requestWillBeSent = (requestId: string, type = 'Document') => send('Network.requestWillBeSent', { requestId, type });
    const extra = (requestId: string, statusCode: number, extraHeaders: Record<string, string>) =>
      send('Network.responseReceivedExtraInfo', { requestId, statusCode, headers: extraHeaders });
    switch (behaviour.delivery ?? 'response') {
      case 'response':
        send('Network.responseReceived', {
          type: 'Document',
          response: { status, headers: behaviour.authHeader ? { 'WWW-Authenticate': behaviour.authHeader } : {} },
        });
        break;
      case 'extraInfo':
        requestWillBeSent('R1');
        extra('R1', status, headers);
        break;
      case 'extraInfoFirst':
        extra('R1', status, headers);
        requestWillBeSent('R1');
        break;
      case 'subresourceOnly':
        requestWillBeSent('R2', 'Image');
        extra('R2', status, headers);
        break;
      case 'chrome401':
        requestWillBeSent('R1');
        extra('R1', status, headers);
        send('Network.responseReceived', { requestId: 'R1', type: 'Document', response: { status, headers } });
        send('Network.loadingFailed', { requestId: 'R1', type: 'Document', errorText: 'net::ERR_INVALID_AUTH_CREDENTIALS' });
        break;
      case 'redirectThenExtraInfo':
        requestWillBeSent('R1');
        extra('R1', 302, { location: '/next' });
        extra('R1', status, headers);
        break;
    }
  }
}

beforeEach(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-'));
  calls = [];
  open = new Set();
  behaviour = { status: 401, authHeader: 'Basic realm="x"', extensionWorker: true, facts: UNSHARED_FACTS };
  browser = new FakeBrowser();
});

afterEach(() => {
  browser.cdp.close();
  fs.rmSync(scratch, { recursive: true, force: true });
});

let clock = 0;
const deps = () => {
  clock = 0;
  return {
    cdp: browser.cdp,
    // Real (tiny) pauses so pipe messages are processed; the clock a probe sees moves by the requested amount.
    sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(() => { clock += ms; resolve(); }, 2)),
    now: () => clock,
  };
};

const closedTabs = () => calls.filter((call) => call.method === 'Target.closeTarget').map((call) => call.params['targetId']);

describe('probeUnsharedTab', () => {
  it('reports a challenge on a tab the extension neither shares, controls nor records, then closes the tab', async () => {
    const result = await probeUnsharedTab({ url: 'https://dev.example.test/wp-login.php?x=secret' }, deps());
    expect(result).toEqual({
      origin: 'https://dev.example.test',
      navigation: { status: 401, challengeScheme: 'Basic' },
      extension: {
        reached: true,
        version: '0.2.64',
        tabId: 17,
        tabHeldOnPromptPage: true,
        tabInSharedInventory: false,
        sharedTabCount: 0,
        tabControlledByGateway: false,
        tabObservedByGateway: false,
        challengeRecorded: false,
        recordedChallengeCount: 0,
        challengeReportedToGateway: false,
      },
      tabClosed: true,
    });
    expect(closedTabs()).toEqual([TAB]);
    expect(open.size).toBe(0);
    // The path, query and realm never come back.
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(JSON.stringify(result)).not.toContain('realm');
  });

  it('navigates the new tab itself, never an existing one', async () => {
    await probeUnsharedTab({ url: 'http://127.0.0.1:9/' }, deps());
    const create = calls.find((call) => call.method === 'Target.createTarget')!;
    expect(create.params).toEqual({ url: 'about:blank' });
    const navigate = calls.find((call) => call.method === 'Page.navigate')!;
    expect(navigate.sessionId).toBe('tab-session');
    expect(navigate.params).toEqual({ url: 'http://127.0.0.1:9/' });
  });

  it('evaluates exactly one fixed expression, in the extension worker, naming only the probe tab and origin', async () => {
    await probeUnsharedTab({ url: 'https://dev.example.test/a/b?c=d' }, deps());
    const evaluations = calls.filter((call) => call.method === 'Runtime.evaluate');
    expect(evaluations).toHaveLength(1);
    expect(evaluations[0]!.sessionId).toBe('worker-session');
    const expression = String(evaluations[0]!.params['expression']);
    expect(expression).toContain(JSON.stringify(TAB));
    expect(expression).toContain('isGatewayObservedTab(tabId)');
    expect(expression).toContain('getStatusPayload().sharedTabs');
    expect(expression).toContain('return { ours: false }');
    expect(expression).not.toContain('/a/b');
    expect(expression).not.toContain('c=d');
  });

  it.each(['extraInfo', 'extraInfoFirst', 'redirectThenExtraInfo'] as const)(
    'reads a 401 from Chrome\'s response details when no page response ever arrives (%s)',
    async (delivery) => {
      behaviour.delivery = delivery;
      const result = await probeUnsharedTab({ url: 'https://dev.example.test/' }, deps());
      expect(result.navigation).toEqual({ status: 401, challengeScheme: 'Basic' });
      expect(result.extension).toMatchObject({ reached: true, tabHeldOnPromptPage: true });
      expect(result.tabClosed).toBe(true);
    },
  );

  it('reports what headless Chrome sends for a 401: the status, the scheme and the failed navigation', async () => {
    behaviour.delivery = 'chrome401';
    const result = await probeUnsharedTab({ url: 'https://dev.example.test/' }, deps());
    expect(result.navigation).toEqual({ status: 401, challengeScheme: 'Basic', errorText: 'net::ERR_INVALID_AUTH_CREDENTIALS' });
    expect(result.tabClosed).toBe(true);
  });

  it('says the page was never reached when the connection is refused, and stops waiting at once', async () => {
    // Chrome's error page for a refused connection also passes the extension's prompt-page test.
    behaviour.status = undefined;
    behaviour.navigateError = 'net::ERR_CONNECTION_REFUSED';
    const probeDeps = deps();
    const result = await probeUnsharedTab({ url: 'http://127.0.0.1:9/', waitMs: 8000 }, probeDeps);
    expect(result.navigation).toEqual({ errorText: 'net::ERR_CONNECTION_REFUSED' });
    expect(result.extension).toMatchObject({ reached: true, tabHeldOnPromptPage: true });
    expect(result.tabClosed).toBe(true);
    expect(probeDeps.now()).toBeLessThan(8000);
  });

  it('never echoes a navigation error that is not one of Chrome\'s network codes', async () => {
    behaviour.status = undefined;
    behaviour.navigateError = 'Cannot navigate to <secret>';
    const result = await probeUnsharedTab({ url: 'https://dev.example.test/', waitMs: 1000 }, deps());
    expect(result.navigation).toEqual({});
    expect(JSON.stringify(result)).not.toContain('secret');
  });

  it('skips Chrome\'s own component extensions and reads the Harness extension\'s worker', async () => {
    behaviour.componentWorkers = 2;
    const result = await probeUnsharedTab({ url: 'https://dev.example.test/' }, deps());
    expect(result.extension).toMatchObject({ reached: true, tabId: 17 });
    const evaluated = calls.filter((call) => call.method === 'Runtime.evaluate').map((call) => call.sessionId);
    expect(evaluated).toEqual(['component-session-COMPONENT0', 'component-session-COMPONENT1', 'worker-session']);
    // Every worker it attached to is detached again.
    const detached = calls.filter((call) => call.method === 'Target.detachFromTarget').map((call) => call.params['sessionId']);
    expect(detached).toEqual(evaluated);
  });

  it('reports the extension as not reached when only other extensions\' workers run', async () => {
    behaviour.componentWorkers = 2;
    behaviour.extensionWorker = false;
    const result = await probeUnsharedTab({ url: 'https://dev.example.test/' }, deps());
    expect(result.extension).toEqual({ reached: false });
    // Each worker is asked once, not on every poll.
    expect(calls.filter((call) => call.method === 'Runtime.evaluate')).toHaveLength(2);
    expect(closedTabs()).toEqual([TAB]);
  });

  it('ignores response details for a request that is not the main document', async () => {
    behaviour.delivery = 'subresourceOnly';
    const result = await probeUnsharedTab({ url: 'https://dev.example.test/', waitMs: 500 }, deps());
    expect(result.navigation).toEqual({});
    expect(result.tabClosed).toBe(true);
  });

  it('says so when the page never challenged, instead of inventing a challenge', async () => {
    behaviour.status = 200;
    behaviour.authHeader = undefined;
    behaviour.facts = { ...UNSHARED_FACTS, held: false };
    const result = await probeUnsharedTab({ url: 'https://dev.example.test/' }, deps());
    expect(result.navigation).toEqual({ status: 200 });
    expect(result.extension).toMatchObject({ reached: true, tabHeldOnPromptPage: false });
  });

  it('reports no status when nothing arrives within the wait, and still closes the tab', async () => {
    behaviour.status = undefined;
    const result = await probeUnsharedTab({ url: 'https://dev.example.test/', waitMs: 1000 }, deps());
    expect(result.navigation).toEqual({});
    expect(result.tabClosed).toBe(true);
  });

  it('reports the extension as not reached when its service worker never appears, and closes the tab', async () => {
    behaviour.extensionWorker = false;
    const result = await probeUnsharedTab({ url: 'https://dev.example.test/' }, deps());
    expect(result.extension).toEqual({ reached: false });
    expect(result.navigation.status).toBe(401);
    expect(closedTabs()).toEqual([TAB]);
  });

  it('closes the tab and refuses when the extension throws', async () => {
    behaviour.evaluateThrows = true;
    await expect(probeUnsharedTab({ url: 'https://dev.example.test/' }, deps())).rejects.toMatchObject({ code: 'extension_state_unreadable' });
    expect(closedTabs()).toEqual([TAB]);
    expect(open.size).toBe(0);
  });

  it('reports tabClosed false when the browser keeps the tab', async () => {
    behaviour.tabStaysOpen = true;
    const result = await probeUnsharedTab({ url: 'https://dev.example.test/' }, deps());
    expect(result.tabClosed).toBe(false);
  });

  it('leaves the shared pipe open and stops listening to it once done', async () => {
    await probeUnsharedTab({ url: 'https://dev.example.test/' }, deps());
    expect(browser.cdp.isClosed).toBe(false);
    // An event for the old tab session after the probe must reach no probe listener (nothing throws, nothing recorded).
    browser.fromBrowser.write(`${JSON.stringify({ method: 'Network.responseReceived', sessionId: 'tab-session', params: { type: 'Document', response: { status: 500 } } })}\0`);
    await expect(probeUnsharedTab({ url: 'https://dev.example.test/' }, deps())).resolves.toMatchObject({ navigation: { status: 401 } });
  });

  it('closes the tab when a command fails part-way, and passes the failure on', async () => {
    const failing = new FakeBrowser(20);
    behaviour.status = undefined;
    const original = failing.cdp.send.bind(failing.cdp);
    failing.cdp.send = ((method: string, params?: Record<string, unknown>, sessionId?: string) =>
      method === 'Network.enable' ? Promise.reject(new Error('test_browser_command_timeout:Network.enable')) : original(method, params, sessionId)) as typeof failing.cdp.send;
    await expect(probeUnsharedTab({ url: 'https://dev.example.test/' }, { ...deps(), cdp: failing.cdp })).rejects.toThrow('test_browser_command_timeout');
    expect(closedTabs()).toEqual([TAB]);
    expect(open.size).toBe(0);
    failing.cdp.close();
  });

  it('refuses a URL that is not plain http(s) before touching the browser', async () => {
    for (const url of ['file:///etc/passwd', 'chrome://settings', 'javascript:alert(1)', 'https://user:pw@dev.example.test/', 'not a url']) {
      await expect(probeUnsharedTab({ url }, deps())).rejects.toMatchObject({ name: 'TestBrowserProbeRefusal' });
    }
    expect(calls).toEqual([]);
  });
});

describe('TestBrowserProbeParamsSchema', () => {
  it('accepts http(s) URLs and a bounded wait, and nothing else', () => {
    expect(TestBrowserProbeParamsSchema.safeParse({ url: 'https://dev.example.test/', waitMs: 5000 }).success).toBe(true);
    expect(TestBrowserProbeParamsSchema.safeParse({ url: 'ftp://dev.example.test/' }).success).toBe(false);
    expect(TestBrowserProbeParamsSchema.safeParse({ url: 'https://u:p@dev.example.test/' }).success).toBe(false);
    expect(TestBrowserProbeParamsSchema.safeParse({ url: 'https://dev.example.test/', waitMs: 10 }).success).toBe(false);
    expect(TestBrowserProbeParamsSchema.safeParse({ url: 'https://dev.example.test/', extra: 1 }).success).toBe(false);
  });
});

class FakeChild extends EventEmitter {
  constructor(public pid: number | undefined) { super(); }
}

describe('WorkerTestBrowser.probeUnsharedTab', () => {
  /** `cdp` null stands for a browser launched without a pipe. */
  function testBrowser(home: string, browserFile: string, extension: string, cdp: TestBrowserCdp | null): WorkerTestBrowser {
    return new WorkerTestBrowser({
      home,
      executablePath: browserFile,
      extensionFolder: extension,
      platform: 'darwin',
      spawnProcess: (() => new FakeChild(4321)) as unknown as typeof spawn,
      commandLineOf: () => undefined,
      signal: () => undefined,
      // A real (tiny) pause: pipe messages are only processed between timers.
      sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, Math.min(ms, 2))),
      logger: { info: () => undefined, warn: () => undefined },
      openCdp: () => cdp ?? undefined,
    });
  }

  function setup(cdp: TestBrowserCdp | null = browser.cdp): { instance: WorkerTestBrowser; home: string } {
    const home = path.join(scratch, 'worker-home');
    fs.mkdirSync(home);
    const browserFile = path.join(scratch, 'Chrome for Testing');
    fs.writeFileSync(browserFile, '');
    const extension = path.join(scratch, 'extension');
    fs.mkdirSync(extension);
    return { instance: testBrowser(home, browserFile, extension, cdp), home };
  }

  it('refuses when no browser was started', async () => {
    const { instance } = setup();
    await expect(instance.probeUnsharedTab({ url: 'https://dev.example.test/' })).rejects.toMatchObject({ code: 'test_browser_not_running' });
  });

  it('refuses when the browser was refused (for example on Windows)', async () => {
    const { home } = setup();
    const browserFile = path.join(scratch, 'Chrome for Testing');
    const instance = new WorkerTestBrowser({
      home, executablePath: browserFile, extensionFolder: path.join(scratch, 'extension'), platform: 'win32',
      logger: { info: () => undefined, warn: () => undefined },
    });
    await instance.start();
    await expect(instance.probeUnsharedTab({ url: 'https://dev.example.test/' })).rejects.toMatchObject({ code: 'test_browser_not_running' });
  });

  it('refuses after the browser was stopped', async () => {
    const { instance } = setup();
    await instance.start();
    await instance.stop();
    await expect(instance.probeUnsharedTab({ url: 'https://dev.example.test/' })).rejects.toMatchObject({ code: 'test_browser_not_running' });
  });

  it('refuses when the browser has no DevTools pipe', async () => {
    const { instance } = setup(null);
    await instance.start();
    await expect(instance.probeUnsharedTab({ url: 'https://dev.example.test/' })).rejects.toMatchObject({ code: 'test_browser_devtools_unavailable' });
  });

  it('refuses once the browser has closed its pipe, without sending anything', async () => {
    const { instance } = setup();
    await instance.start();
    browser.fromBrowser.end();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await expect(instance.probeUnsharedTab({ url: 'https://dev.example.test/' })).rejects.toMatchObject({ code: 'test_browser_devtools_unavailable' });
    expect(calls).toEqual([]);
  });

  it('probes over the worker\'s own pipe', async () => {
    const { instance } = setup();
    await instance.start();
    await expect(instance.probeUnsharedTab({ url: 'https://dev.example.test/' })).resolves.toMatchObject({ navigation: { status: 401 }, tabClosed: true });
    expect(calls.find((call) => call.method === 'Target.createTarget')).toBeDefined();
  });

  it('refuses a second probe while one is running, and allows another once it ends', async () => {
    // A short command deadline so the first probe's unanswered tab request fails on its own.
    browser = new FakeBrowser(100);
    const { instance } = setup();
    await instance.start();
    behaviour.hangOnCreate = true;
    const first = instance.probeUnsharedTab({ url: 'https://dev.example.test/' });
    const firstOutcome = first.then(() => 'ok', (error: Error) => error.message);
    await new Promise((resolve) => setTimeout(resolve, 10));
    await expect(instance.probeUnsharedTab({ url: 'https://dev.example.test/' })).rejects.toMatchObject({ code: 'test_browser_probe_busy' });
    expect(await firstOutcome).toContain('test_browser_command_timeout:Target.createTarget');
    behaviour.hangOnCreate = false;
    await expect(instance.probeUnsharedTab({ url: 'https://dev.example.test/' })).resolves.toMatchObject({ tabClosed: true });
  });
});
