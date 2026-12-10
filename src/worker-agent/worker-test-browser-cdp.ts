import { StringDecoder } from 'node:string_decoder';
import type { Readable, Writable } from 'node:stream';

/** One DevTools protocol event, as the browser sent it. */
export interface TestBrowserCdpEvent {
  method: string;
  params: Record<string, unknown>;
  sessionId?: string;
}

/** What the control actions need from a DevTools connection; the pipe client below is the real one. */
export interface TestBrowserCdpConnection {
  send<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<T>;
  onEvent(listener: (event: TestBrowserCdpEvent) => void): () => void;
  readonly isClosed: boolean;
  /** Rejects everything still waiting and refuses further commands. */
  close(): void;
}

const DEFAULT_COMMAND_TIMEOUT_MS = 5_000;
const MESSAGE_END = '\0';
const FIRST_COMMAND_ID = 1_000_000;

interface Pending {
  resolve: (value: never) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * A minimal DevTools protocol client over the browser's `--remote-debugging-pipe` (the browser reads fd 3 and writes
 * fd 4; every message is JSON ended by a NUL byte). A pipe belongs to the process that spawned the browser, so no
 * port is opened and no other process can attach. The browser ends when the pipe does, which is also what happens if
 * the worker dies, so a killed worker does not leave this browser running.
 */
export class TestBrowserCdp implements TestBrowserCdpConnection {
  // The shared-tab step reads the same pipe with its own client, whose ids count up from 1; keeping these apart means
  // neither client ever takes the other's reply for its own.
  private nextId = FIRST_COMMAND_ID;
  private closed = false;
  private buffered = '';
  private readonly decoder = new StringDecoder('utf8');
  private readonly pending = new Map<number, Pending>();
  private readonly listeners = new Set<(event: TestBrowserCdpEvent) => void>();

  /** `fromBrowser` is the browser's fd 4 (we read), `toBrowser` its fd 3 (we write). */
  constructor(
    private readonly fromBrowser: Readable,
    private readonly toBrowser: Writable,
    private readonly commandTimeoutMs = DEFAULT_COMMAND_TIMEOUT_MS,
  ) {
    fromBrowser.on('data', (chunk: Buffer | string) => this.onData(typeof chunk === 'string' ? chunk : this.decoder.write(chunk)));
    fromBrowser.once('end', () => this.close());
    fromBrowser.once('close', () => this.close());
    // A browser that exits mid-write must not become an unhandled stream error in the worker.
    fromBrowser.on('error', () => this.close());
    toBrowser.on('error', () => this.close());
  }

  get isClosed(): boolean {
    return this.closed;
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    if (this.closed) return Promise.reject(new Error('test_browser_pipe_closed'));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`test_browser_command_timeout:${method}`));
      }, this.commandTimeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve: resolve as (value: never) => void, reject, timer });
      const message = JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) });
      this.toBrowser.write(message + MESSAGE_END, (error) => {
        if (!error) return;
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new Error('test_browser_pipe_write_failed'));
      });
    });
  }

  onEvent(listener: (event: TestBrowserCdpEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error('test_browser_pipe_closed'));
      this.pending.delete(id);
    }
    this.listeners.clear();
  }

  private onData(text: string): void {
    this.buffered += text;
    let end = this.buffered.indexOf(MESSAGE_END);
    while (end !== -1) {
      const raw = this.buffered.slice(0, end);
      this.buffered = this.buffered.slice(end + 1);
      if (raw) this.onMessage(raw);
      end = this.buffered.indexOf(MESSAGE_END);
    }
  }

  private onMessage(raw: string): void {
    let message: { id?: number; result?: unknown; error?: { message?: string }; method?: string; params?: Record<string, unknown>; sessionId?: string };
    try {
      message = JSON.parse(raw) as typeof message;
    } catch {
      return;
    }
    if (typeof message.id === 'number') {
      const entry = this.pending.get(message.id);
      if (!entry) return;
      this.pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) entry.reject(new Error(`test_browser_command_failed:${message.error.message ?? 'error'}`.slice(0, 200)));
      else entry.resolve((message.result ?? {}) as never);
      return;
    }
    if (typeof message.method === 'string') {
      const event: TestBrowserCdpEvent = {
        method: message.method,
        params: message.params ?? {},
        ...(message.sessionId ? { sessionId: message.sessionId } : {}),
      };
      for (const listener of [...this.listeners]) listener(event);
    }
  }
}
