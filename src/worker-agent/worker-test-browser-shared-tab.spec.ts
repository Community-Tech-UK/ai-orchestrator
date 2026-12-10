import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CdpPipe, WorkerTestSharedTab, extensionIdFromManifestKey } from './worker-test-browser-shared-tab';

const quiet = { info: () => undefined, warn: () => undefined };
const realManifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'resources', 'browser-extension', 'manifest.json'), 'utf8')) as { key: string };

interface Sent { id: number; method: string; params: Record<string, unknown>; sessionId?: string }

/** A stand-in for Chrome's end of the debugging pipes: records what it is asked and answers from a script. */
function fakeBrowser(answer: (message: Sent) => Record<string, unknown> | { error: string } | undefined) {
  const toBrowser = new PassThrough();
  const fromBrowser = new PassThrough();
  const received: Sent[] = [];
  let buffered = '';
  toBrowser.on('data', (chunk: Buffer) => {
    buffered += chunk.toString('utf8');
    for (let end = buffered.indexOf('\0'); end >= 0; end = buffered.indexOf('\0')) {
      const message = JSON.parse(buffered.slice(0, end)) as Sent;
      buffered = buffered.slice(end + 1);
      received.push(message);
      const reply = answer(message);
      if (reply === undefined) continue;
      const body = 'error' in reply && typeof reply['error'] === 'string' ? { id: message.id, error: { message: reply['error'] } } : { id: message.id, result: reply };
      fromBrowser.write(`${JSON.stringify(body)}\0`);
    }
  });
  return { toBrowser, fromBrowser, received };
}

function get(url: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    http.get(url, (response) => {
      let body = '';
      response.on('data', (chunk: Buffer) => { body += chunk.toString('utf8'); });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body }));
    }).on('error', reject);
  });
}

describe('extensionIdFromManifestKey', () => {
  it('derives the id Harness registers its native host for', () => {
    expect(extensionIdFromManifestKey(realManifest.key)).toBe('jbkobgefdoglecnehdhfpgjamiginjfo');
  });
});

describe('CdpPipe', () => {
  it('reads a reply split across chunks, ignores events, and sends a session id only when given one', async () => {
    const toBrowser = new PassThrough();
    const fromBrowser = new PassThrough();
    const pipe = new CdpPipe(toBrowser, fromBrowser, 1_000);
    const sent: string[] = [];
    toBrowser.on('data', (chunk: Buffer) => sent.push(chunk.toString('utf8')));
    const first = pipe.send('Target.getTargets');
    const second = pipe.send('Runtime.evaluate', { expression: '1' }, 'session-1');
    fromBrowser.write('{"method":"Target.targetCreated","params":{}}\0{"id":1,"res');
    fromBrowser.write('ult":{"ok":true}}\0{"id":2,"result":{"two":2}}\0');
    await expect(first).resolves.toEqual({ ok: true });
    await expect(second).resolves.toEqual({ two: 2 });
    const [one, two] = sent.join('').split('\0').filter(Boolean).map((line) => JSON.parse(line) as Sent);
    expect(one).toEqual({ id: 1, method: 'Target.getTargets', params: {} });
    expect(two?.sessionId).toBe('session-1');
  });

  it('rejects with a stable code when the browser answers with an error, never answers, or goes away', async () => {
    const toBrowser = new PassThrough();
    const fromBrowser = new PassThrough();
    const pipe = new CdpPipe(toBrowser, fromBrowser, 20);
    const refused = pipe.send('Target.createTarget');
    fromBrowser.write('{"id":1,"error":{"message":"No target"}}\0');
    await expect(refused).rejects.toThrow('cdp_error:No target');
    await expect(pipe.send('Target.getTargets')).rejects.toThrow('cdp_timeout:Target.getTargets');
    const abandoned = pipe.send('Target.getTargets');
    fromBrowser.destroy();
    await expect(abandoned).rejects.toThrow('cdp_pipe_closed');
    await expect(pipe.send('Target.getTargets')).rejects.toThrow('cdp_pipe_closed');
  });
});

describe('WorkerTestSharedTab', () => {
  let folder: string;
  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-tab-'));
    fs.writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify({ key: realManifest.key }));
  });
  afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

  const create = (overrides: Partial<ConstructorParameters<typeof WorkerTestSharedTab>[0]> = {}) =>
    new WorkerTestSharedTab({ extensionFolder: folder, sleep: async () => undefined, logger: quiet, shareRetryMs: 0, ...overrides });

  function script(sharesOnAttempt: number) {
    let attempts = 0;
    return (message: Sent) => {
      switch (message.method) {
        case 'Target.createTarget': return { targetId: String(message.params['url']).startsWith('chrome-extension://') ? 'popup' : 'page' };
        case 'Target.activateTarget': return {};
        case 'Target.attachToTarget': return { sessionId: 'popup-session' };
        case 'Runtime.evaluate':
          attempts += 1;
          return { result: { value: JSON.stringify(attempts >= sharesOnAttempt ? { ok: true, recipients: ['bridge'] } : { ok: false, recipients: [] }) } };
        default: return {};
      }
    };
  }

  it('serves its own sign-in page on loopback, shares it through the extension\'s own message, and retries until a recipient accepts', async () => {
    const browser = fakeBrowser(script(3));
    const sharer = create();
    expect(sharer.getState()).toEqual({ state: 'pending' });
    await sharer.run(browser.toBrowser, browser.fromBrowser);
    expect(sharer.getState()).toEqual({ state: 'shared' });

    const methods = browser.received.map((message) => message.method);
    expect(methods).toEqual([
      'Target.createTarget', 'Target.createTarget', 'Target.activateTarget', 'Target.attachToTarget',
      'Runtime.evaluate', 'Runtime.evaluate', 'Runtime.evaluate',
    ]);
    const [popup, page] = browser.received;
    expect(popup?.params['url']).toBe('chrome-extension://jbkobgefdoglecnehdhfpgjamiginjfo/popup.html');
    const pageUrl = String(page?.params['url']);
    expect(pageUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    const served = await get(pageUrl);
    expect(served.status).toBe(200);
    expect(served.body).toContain('type="password"');
    // The only thing ever run in the extension page is its own share message, in the popup's session.
    const evaluations = browser.received.filter((message) => message.method === 'Runtime.evaluate');
    for (const evaluation of evaluations) {
      expect(evaluation.sessionId).toBe('popup-session');
      expect(String(evaluation.params['expression'])).toContain("{ type: 'share_active_tab' }");
    }

    await sharer.stop();
    expect(sharer.getState()).toEqual({ state: 'stopped' });
    await expect(get(pageUrl)).rejects.toThrow();
  });

  it('reports a stable reason when nothing accepts the tab before the deadline', async () => {
    const browser = fakeBrowser(script(Number.MAX_SAFE_INTEGER));
    const sharer = create({ shareDeadlineMs: 0 });
    await sharer.run(browser.toBrowser, browser.fromBrowser);
    expect(sharer.getState()).toEqual({ state: 'failed', reason: 'shared_tab_no_recipient' });
    await sharer.stop();
    expect(sharer.getState().state).toBe('failed');
  });

  it('reports a browser that goes away, without leaking an operating-system message', async () => {
    const browser = fakeBrowser((message) => {
      if (message.method === 'Target.createTarget') { browser.fromBrowser.destroy(); return undefined; }
      return {};
    });
    const sharer = create();
    await sharer.run(browser.toBrowser, browser.fromBrowser);
    expect(sharer.getState()).toEqual({ state: 'failed', reason: 'cdp_pipe_closed' });
    await sharer.stop();
  });

  it('refuses when the extension\'s id cannot be worked out, before opening any page', async () => {
    fs.writeFileSync(path.join(folder, 'manifest.json'), '{}');
    const browser = fakeBrowser(script(1));
    const sharer = create();
    await sharer.run(browser.toBrowser, browser.fromBrowser);
    expect(sharer.getState()).toEqual({ state: 'failed', reason: 'shared_tab_extension_id_unreadable' });
    expect(browser.received).toEqual([]);
  });

  it('does not call an ordered stop a failure and shares nothing once stopped', async () => {
    let sharer: WorkerTestSharedTab | undefined;
    let stopping: Promise<void> | undefined;
    const browser = fakeBrowser((message) => {
      if (message.method === 'Runtime.evaluate') {
        stopping = sharer?.stop();
        return { result: { value: JSON.stringify({ ok: false }) } };
      }
      return script(99)(message);
    });
    sharer = create();
    await sharer.run(browser.toBrowser, browser.fromBrowser);
    await stopping;
    expect(sharer.getState()).toEqual({ state: 'stopped' });
    expect(browser.received.filter((message) => message.method === 'Runtime.evaluate')).toHaveLength(1);
  });
});
