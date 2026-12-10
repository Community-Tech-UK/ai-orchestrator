import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import type { WorkerNodeTestSharedTabSummary } from '../shared/types/worker-node.types';

const REQUEST_TIMEOUT_MS = 10_000;
const SHARE_DEADLINE_MS = 60_000;
const SHARE_RETRY_MS = 1_000;
/** Only our own stable codes (and a short browser error) may reach the capability report; an OS error message may hold a path. */
const STABLE_REASON = /^(?:cdp_[a-z_]+(?::[\w .-]{0,80})?|shared_tab_[a-z_]+)$/;

/** A page with a sign-in form so a saved-login request has something real to point at. It holds no secret and posts nowhere. */
const SIGN_IN_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Harness test sign-in</title></head>
<body><h1>Harness test sign-in</h1>
<form onsubmit="return false"><label>Username <input name="username" type="text" autocomplete="off"></label>
<label>Password <input name="password" type="password" autocomplete="off"></label></form></body></html>`;

/** Chrome derives an unpacked extension's id from its manifest key: the first 16 bytes of the key's SHA-256, as letters a to p. */
export function extensionIdFromManifestKey(key: string): string {
  const digest = crypto.createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32);
  return [...digest].map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16))).join('');
}

function extensionIdOf(extensionFolder: string): string | undefined {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(extensionFolder, 'manifest.json'), 'utf8')) as { key?: unknown };
    return typeof manifest.key === 'string' && manifest.key ? extensionIdFromManifestKey(manifest.key) : undefined;
  } catch {
    return undefined;
  }
}

/** Chrome's `--remote-debugging-pipe` transport: JSON messages ended by a NUL byte, over two inherited pipes. */
export class CdpPipe {
  private nextId = 1;
  private buffered = Buffer.alloc(0);
  private closed = false;
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();

  constructor(private readonly toBrowser: Writable, fromBrowser: Readable, private readonly timeoutMs = REQUEST_TIMEOUT_MS) {
    fromBrowser.on('data', (chunk: Buffer) => this.onData(chunk));
    fromBrowser.on('close', () => this.close());
    fromBrowser.on('error', () => this.close());
    toBrowser.on('error', () => this.close());
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> {
    if (this.closed) return Promise.reject(new Error('cdp_pipe_closed'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`cdp_timeout:${method}`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      this.toBrowser.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('cdp_pipe_closed'));
    }
    this.pending.clear();
  }

  private onData(chunk: Buffer): void {
    this.buffered = Buffer.concat([this.buffered, chunk]);
    for (let end = this.buffered.indexOf(0); end >= 0; end = this.buffered.indexOf(0)) {
      const raw = this.buffered.subarray(0, end).toString('utf8');
      this.buffered = this.buffered.subarray(end + 1);
      let message: { id?: number; result?: Record<string, unknown>; error?: { message?: string } };
      try {
        message = JSON.parse(raw) as typeof message;
      } catch {
        continue;
      }
      const entry = typeof message.id === 'number' ? this.pending.get(message.id) : undefined;
      if (!entry || typeof message.id !== 'number') continue; // an event, or a reply nobody waits for
      this.pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) entry.reject(new Error(`cdp_error:${(message.error.message ?? 'unknown').slice(0, 80)}`));
      else entry.resolve(message.result ?? {});
    }
  }
}

export interface WorkerTestSharedTabOptions {
  extensionFolder: string;
  sleep?: (ms: number) => Promise<void>;
  shareDeadlineMs?: number;
  shareRetryMs?: number;
  requestTimeoutMs?: number;
  logger?: Pick<Console, 'info' | 'warn'>;
}

/**
 * Gives a disposable worker's test browser one shared tab: a local sign-in page, shared through the extension's own
 * `share_active_tab` message, which is what its popup's Share button sends. Nothing here can name a page, an origin or a
 * computer: the page is this module's own, served on loopback by a server this object owns and closes, and the browser is
 * reached over inherited pipes, never a port. The share is retried until the worker's relay has a coordinator to receive it.
 */
export class WorkerTestSharedTab {
  private state: WorkerNodeTestSharedTabSummary = { state: 'pending' };
  private server: http.Server | undefined;
  private pipe: CdpPipe | undefined;
  private stopped = false;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly logger: Pick<Console, 'info' | 'warn'>;

  constructor(private readonly options: WorkerTestSharedTabOptions) {
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.logger = options.logger ?? console;
  }

  getState(): WorkerNodeTestSharedTabSummary {
    return this.state;
  }

  /** Runs to the end of the share attempt. Never rejects: the outcome is in {@link getState}. */
  async run(toBrowser: Writable, fromBrowser: Readable): Promise<void> {
    try {
      const extensionId = extensionIdOf(this.options.extensionFolder);
      if (!extensionId) return this.fail('shared_tab_extension_id_unreadable');
      const pageUrl = await this.serveSignInPage();
      if (this.stopped) {
        // stop() ran while the server was still starting, so it had nothing to close.
        await this.closeServer();
        return;
      }
      const pipe = new CdpPipe(toBrowser, fromBrowser, this.options.requestTimeoutMs);
      this.pipe = pipe;
      // The popup first, so the sign-in page is the last tab opened and the one the extension finds active.
      const popup = await pipe.send('Target.createTarget', { url: `chrome-extension://${extensionId}/popup.html` });
      const page = await pipe.send('Target.createTarget', { url: pageUrl });
      await pipe.send('Target.activateTarget', { targetId: String(page['targetId']) });
      const attached = await pipe.send('Target.attachToTarget', { targetId: String(popup['targetId']), flatten: true });
      const sessionId = String(attached['sessionId']);
      const deadline = Date.now() + (this.options.shareDeadlineMs ?? SHARE_DEADLINE_MS);
      let lastReason = 'shared_tab_not_accepted';
      while (!this.stopped) {
        lastReason = await this.shareOnce(pipe, sessionId);
        if (lastReason === 'shared') {
          this.state = { state: 'shared' };
          this.logger.info('[WorkerTestSharedTab] Sign-in tab shared');
          return;
        }
        if (Date.now() >= deadline) break;
        await this.sleep(this.options.shareRetryMs ?? SHARE_RETRY_MS);
      }
      if (!this.stopped) this.fail(lastReason);
    } catch (error) {
      if (!this.stopped) this.fail(error instanceof Error && STABLE_REASON.test(error.message) ? error.message : 'shared_tab_failed');
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.pipe?.close();
    this.pipe = undefined;
    await this.closeServer();
    if (this.state.state !== 'failed') this.state = { state: 'stopped' };
  }

  private async closeServer(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private fail(reason: string): void {
    this.logger.warn('[WorkerTestSharedTab] Could not share the sign-in tab', { reason });
    this.state = { state: 'failed', reason };
  }

  /** One attempt: `shared`, or the stable reason it was not accepted yet. */
  private async shareOnce(pipe: CdpPipe, sessionId: string): Promise<string> {
    const evaluated = await pipe.send('Runtime.evaluate', {
      expression: `(async () => JSON.stringify(await chrome.runtime.sendMessage({ type: 'share_active_tab' })))()`,
      awaitPromise: true,
      returnByValue: true,
    }, sessionId);
    const value = (evaluated['result'] as { value?: unknown } | undefined)?.value;
    if (typeof value !== 'string') return 'shared_tab_no_answer';
    let answer: { ok?: unknown; recipients?: unknown };
    try {
      answer = JSON.parse(value) as typeof answer;
    } catch {
      return 'shared_tab_unreadable_answer';
    }
    return answer.ok === true ? 'shared' : 'shared_tab_no_recipient';
  }

  private serveSignInPage(): Promise<string> {
    return new Promise((resolve, reject) => {
      const server = http.createServer((_request, response) => {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        response.end(SIGN_IN_PAGE);
      });
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        this.server = server;
        const address = server.address();
        if (address && typeof address === 'object') resolve(`http://127.0.0.1:${address.port}/`);
        else reject(new Error('shared_tab_server_unavailable'));
      });
    });
  }
}
