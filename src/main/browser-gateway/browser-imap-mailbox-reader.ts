import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface, type Interface } from 'node:readline';
import type { MailFolderScope } from '../../shared/types/mail-watch.types';
import { MailSourceError, type MailSource } from '../mail-watch/mail-source';
import {
  EmailCodeReaderError,
  MailboxReaderError,
  senderMatchesDomains,
  type MailboxMessage,
  type MailboxReader,
  type MailboxSearchCriteria,
} from './browser-email-code-reader';
import { buildCliEnv } from '../cli/cli-environment';
import { getLogger } from '../logging/logger';

/**
 * Production MailboxReader over the local imap-mcp-server (stdio MCP).
 *
 * The IMAP credentials live entirely inside the imap-mcp-server's own config
 * (its accounts.json / IMAP_* env) — this module never sees or stores a mail
 * password. The child server is spawned lazily on first use, reused across
 * calls, and respawned transparently if it dies.
 *
 * Receipt times come from the server's header pages, never the sender's Date
 * header. A server too old to offer them is refused, by name.
 *
 * Never logs message subjects, bodies, or senders — 2FA/verification mails are
 * one-time secrets. Logs are limited to counts and error categories.
 *
 * Every failure is thrown as a `MailboxReaderError` with a fixed category and
 * a fixed detail, never the server's own message text, so the credential fill
 * boundary can report WHY a code could not be read without risking a leak.
 */

const logger = getLogger('BrowserImapMailboxReader');

const DEFAULT_CALL_TIMEOUT_MS = 25_000;
const DEFAULT_BODY_FETCH_LIMIT = 10;

export interface ImapMcpServerCommand {
  command: string;
  args: string[];
}

interface JsonRpcResponse {
  jsonrpc?: '2.0';
  id?: number | string | null;
  result?: unknown;
  error?: { code?: number; message?: string };
}

interface McpToolCallResult {
  content?: { type: string; text?: string }[];
  isError?: boolean;
}

/**
 * Minimal MCP stdio client: newline-delimited JSON-RPC over a spawned child
 * process, with the standard initialize handshake. Only tools/list and tools/call.
 */
export class ImapMcpClient {
  private child: ChildProcess | null = null;
  private reader: Interface | null = null;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (value: JsonRpcResponse) => void; reject: (error: Error) => void }
  >();
  private initializing: Promise<void> | null = null;
  private calls = 0;
  private outOfDate = false;

  constructor(
    private readonly server: ImapMcpServerCommand,
    private readonly callTimeoutMs = DEFAULT_CALL_TIMEOUT_MS,
  ) {}

  /** The names of the tools the server offers. */
  async listTools(signal?: AbortSignal): Promise<string[]> {
    const response = await this.ask('tools/list', {}, 'tools/list', signal);
    const tools = (response.result as { tools?: { name: string }[] } | undefined)?.tools;
    if (response.error || !Array.isArray(tools)) {
      throw new MailboxReaderError('mailbox_unavailable', 'rpc_error');
    }
    return tools.map((tool) => tool.name);
  }

  async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const response = await this.ask('tools/call', { name, arguments: args }, `tools/call:${name}`, signal);
    if (response.error) {
      throw new MailboxReaderError('mailbox_unavailable', 'rpc_error');
    }
    const result = response.result as McpToolCallResult | undefined;
    const text = result?.content?.find((block) => block.type === 'text')?.text;
    if (result?.isError) {
      throw new MailboxReaderError('mailbox_unavailable', 'tool_error');
    }
    if (text === undefined) {
      throw new MailboxReaderError('mailbox_unavailable', 'no_text_content');
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new MailboxReaderError('mailbox_unavailable', 'invalid_json');
    }
  }

  /**
   * The server reads its accounts only when it starts, so a corrected password needs a new one. The next request
   * starts it, once those already under way have finished.
   */
  replaceWhenIdle(): void {
    this.outOfDate = this.calls > 0;
    if (!this.outOfDate) this.dispose();
  }

  dispose(): void {
    const child = this.child;
    this.child = null;
    this.initializing = null;
    this.reader?.close();
    this.reader = null;
    for (const entry of this.pending.values()) {
      entry.reject(new MailboxReaderError('mailbox_unavailable', 'client_disposed'));
    }
    this.pending.clear();
    child?.kill();
  }

  private async ask(method: string, params: Record<string, unknown>, label: string, signal?: AbortSignal): Promise<JsonRpcResponse> {
    this.calls += 1;
    try {
      await untilAborted(this.ensureStarted(), signal);
      return await this.request(method, params, label, signal);
    } finally {
      this.calls -= 1;
      if (this.outOfDate) this.replaceWhenIdle();
    }
  }

  private async ensureStarted(): Promise<void> {
    if (this.child && this.child.exitCode === null && this.initializing) {
      return this.initializing;
    }
    this.disposeChildOnly();

    // The configured command is a bare `node`. Packaged Electron launched from
    // Finder/Dock inherits launchd's PATH (/usr/bin:/bin:/usr/sbin:/sbin), which
    // has no node, so the spawn failed with ENOENT on every email_code fill.
    // Use the same tool PATH every other Harness CLI spawn gets.
    const child = spawn(this.server.command, this.server.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: buildCliEnv(),
    });
    this.child = child;
    child.on('error', (error: NodeJS.ErrnoException) => {
      const errno = typeof error.code === 'string' && /^E[A-Z0-9]+$/.test(error.code) ? `:${error.code}` : '';
      this.failAllPending(new MailboxReaderError('mailbox_unavailable', `process_error${errno}`));
    });
    child.on('exit', (code, signal) => {
      // A replaced server's exit says nothing about requests to the new one.
      if (this.child !== child) return;
      this.child = null;
      this.initializing = null;
      this.failAllPending(
        new MailboxReaderError('mailbox_unavailable', `server_exited:${code ?? signal ?? 'unknown'}`),
      );
    });
    // Writing to a server that has just died fails here too; 'exit' already reports it.
    child.stdin?.on('error', () => undefined);
    // Surface startup problems (missing accounts.json etc.) without leaking mail.
    // The server names its accounts when it starts, and those can be addresses.
    child.stderr?.on('data', (chunk: Buffer) => {
      const line = chunk.toString('utf-8').replace(/[^\s,<>"']+@[^\s,<>"']+/g, '[address]').slice(0, 300);
      logger.warn('imap MCP server stderr', { line });
    });

    this.reader = createInterface({ input: child.stdout! });
    this.reader.on('line', (line) => this.handleLine(line));

    this.initializing = (async () => {
      const init = await this.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'aio-browser-gateway', version: '1.0.0' },
      });
      if (init.error) {
        throw new MailboxReaderError('mailbox_unavailable', 'initialize_failed');
      }
      this.notify('notifications/initialized');
    })().catch((error: unknown) => {
      // A failed handshake must not poison every later call — drop the child
      // so the next call respawns cleanly.
      if (this.child === child) this.disposeChildOnly();
      throw error;
    });
    return this.initializing;
  }

  private disposeChildOnly(): void {
    if (this.child) {
      this.child.removeAllListeners();
      this.child.kill();
      this.child = null;
    }
    this.reader?.close();
    this.reader = null;
    this.initializing = null;
  }

  private handleLine(line: string): void {
    let message: JsonRpcResponse;
    try {
      message = JSON.parse(line) as JsonRpcResponse;
    } catch {
      return; // Non-JSON noise on stdout is ignored.
    }
    if (typeof message.id !== 'number') {
      return; // Server notification — nothing pending on it.
    }
    const entry = this.pending.get(message.id);
    if (entry) {
      this.pending.delete(message.id);
      entry.resolve(message);
    }
  }

  private failAllPending(error: Error): void {
    for (const entry of this.pending.values()) {
      entry.reject(error);
    }
    this.pending.clear();
  }

  /** `label` names the request in a timeout; it must be a fixed string, never page or mail data. */
  private request(
    method: string,
    params: Record<string, unknown>,
    label: string = method,
    signal?: AbortSignal,
  ): Promise<JsonRpcResponse> {
    signal?.throwIfAborted();
    const id = this.nextId++;
    const child = this.child;
    if (!child?.stdin?.writable) {
      return Promise.reject(new MailboxReaderError('mailbox_unavailable', 'not_running'));
    }
    return new Promise<JsonRpcResponse>((resolve, reject) => {
      const settle = () => {
        this.pending.delete(id);
        clearTimeout(timeout);
        signal?.removeEventListener('abort', cancel);
      };
      const cancel = () => {
        settle();
        this.notify('notifications/cancelled', { requestId: id });
        reject(signal?.reason as Error);
      };
      const timeout = setTimeout(() => {
        settle();
        reject(new MailboxReaderError('mailbox_timeout', label));
      }, this.callTimeoutMs);
      timeout.unref?.();
      signal?.addEventListener('abort', cancel, { once: true });
      this.pending.set(id, {
        resolve: (value) => {
          settle();
          resolve(value);
        },
        reject: (error) => {
          settle();
          reject(error);
        },
      });
      child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  private notify(method: string, params?: Record<string, unknown>): void {
    this.child?.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }
}

/** Stops waiting for shared work without stopping the work, which other callers may still need. */
async function untilAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  let stop = (): void => undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    stop = () => reject(signal.reason as Error);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

interface ImapSearchSummary {
  uid: number;
  from?: string;
  snippet?: string;
}

interface ImapReadMessage {
  text?: string;
  html?: string;
}

export interface ImapMcpMailboxReaderOptions {
  client: Pick<ImapMcpClient, 'callTool' | 'replaceWhenIdle'>;
  /** Reads headers with the time the mailbox received each message, which a search does not give. */
  headers: MailSource;
  /** The agent mailboxes by address or account id. A code can reach any of them. */
  accounts: string[];
  mailbox?: string;
  /** Max messages considered per mailbox. More recent mail than this from one site is refused, not cut short. */
  bodyFetchLimit?: number;
  now?: () => number;
}

export class ImapMcpMailboxReader implements MailboxReader {
  private readonly client: Pick<ImapMcpClient, 'callTool' | 'replaceWhenIdle'>;
  private readonly headers: MailSource;
  private readonly accounts: string[];
  private readonly mailbox: string;
  private readonly bodyFetchLimit: number;
  private readonly now: () => number;

  constructor(options: ImapMcpMailboxReaderOptions) {
    this.client = options.client;
    this.headers = options.headers;
    this.accounts = options.accounts;
    this.mailbox = options.mailbox ?? 'INBOX';
    this.bodyFetchLimit = options.bodyFetchLimit ?? DEFAULT_BODY_FETCH_LIMIT;
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * A mailbox that cannot be read fails the whole search: a second code could be in it, and then nobody could say which
   * one belongs to this sign-in.
   */
  async search(criteria: MailboxSearchCriteria): Promise<MailboxMessage[]> {
    const senderDomains = [...new Set(criteria.senderDomains.map((domain) => domain.toLowerCase()))];
    if (senderDomains.length === 0) return [];
    const accounts = await this.accountIds(criteria.mailboxes ?? this.accounts);
    const messages: MailboxMessage[] = [];
    for (const account of accounts) {
      messages.push(...(await this.searchAccount(account, criteria.sinceMs, senderDomains)));
    }
    logger.info('Mailbox search completed', {
      accounts: accounts.length,
      senderDomains: senderDomains.length,
      withinWindow: messages.length,
    });
    return messages.sort((a, b) => b.receivedAt - a.receivedAt);
  }

  /** The mail server's own ids, so two names for one mailbox are read once. */
  private async accountIds(selectors: string[]): Promise<string[]> {
    const listed = await this.client.callTool('list_accounts', {});
    if (!Array.isArray(listed)) throw new MailboxReaderError('mailbox_unavailable', 'invalid_account_list');
    const known = listed as { id: string; user: string }[];
    return [...new Set(selectors.map((selector) => {
      const wanted = selector.trim().toLowerCase();
      const account = known.find(({ id }) => id.toLowerCase() === wanted) ?? known.find(({ user }) => user.toLowerCase() === wanted);
      if (!account) {
        // It may have been added since the server started.
        this.client.replaceWhenIdle();
        throw new MailboxReaderError('mailbox_unavailable', 'unknown_account');
      }
      return account.id;
    }))];
  }

  private async searchAccount(account: string, sinceMs: number, senderDomains: string[]): Promise<MailboxMessage[]> {
    const signal = new AbortController().signal; // The client puts its own time limit on every call.
    const scope: MailFolderScope = {
      scopeRef: 'sign-in-code', provider: 'imap', connectorId: 'imap', accountKey: account, folderId: this.mailbox, grantVersion: 0,
    };
    // Asked first: a server too old to give receipt times must say so rather than look like an empty mailbox.
    const { next } = await this.headers.readPage(scope, { since: this.now() }, signal).catch(toReaderError);
    const hits = await this.searchSenders(account, sinceMs, senderDomains);
    const newest = [...hits.values()].sort((a, b) => b.uid - a.uid).slice(0, this.bodyFetchLimit);
    const messages: MailboxMessage[] = [];
    for (const { uid, snippet } of newest) {
      const header = await this.headers.readOne(scope, `${next['uidValidity']}:${uid}`, signal).catch(toReaderError);
      if (!header?.from || !senderMatchesDomains(header.from, senderDomains)) continue;
      if (header.receivedAt === null) throw new MailboxReaderError('receipt_time_unavailable', 'no_receipt_time');
      if (header.receivedAt < sinceMs || header.receivedAt > this.now()) continue;
      messages.push({
        // UIDs are per mailbox, so name the account when several are searched.
        id: this.accounts.length > 1 ? `${account}#${uid}` : String(uid),
        from: header.from,
        subject: header.subject ?? '',
        textBody: await this.readBody(account, uid, snippet ?? ''),
        receivedAt: header.receivedAt,
      });
    }
    if (hits.size > newest.length && messages.length === newest.length) {
      throw new EmailCodeReaderError('Too much recent mail from this site to be sure of one message', 'several_messages');
    }
    return messages;
  }

  /** One server-side search per sender domain, so a busy inbox cannot push the code out of the results. */
  private async searchSenders(account: string, sinceMs: number, senderDomains: string[]): Promise<Map<number, ImapSearchSummary>> {
    const byUid = new Map<number, ImapSearchSummary>();
    for (const domain of senderDomains) {
      const summaries = await this.client.callTool('search_messages', {
        account,
        mailbox: this.mailbox,
        // IMAP FROM is a substring match on the whole header, so it is only a
        // pre-filter: the exact domain check decides.
        from: domain,
        // IMAP SINCE is date-granular; the receipt time decides.
        since: new Date(sinceMs).toISOString().slice(0, 10),
        limit: Math.min(Math.max(this.bodyFetchLimit * 2, 10), 100),
      });
      if (!Array.isArray(summaries)) {
        throw new MailboxReaderError('mailbox_unavailable', 'invalid_search_result');
      }
      for (const summary of summaries as ImapSearchSummary[]) {
        if (senderMatchesDomains(summary.from ?? '', senderDomains)) byUid.set(summary.uid, summary);
      }
    }
    return byUid;
  }

  private async readBody(account: string, uid: number, snippet: string): Promise<string> {
    try {
      const full = (await this.client.callTool('read_message', { account, mailbox: this.mailbox, uid })) as ImapReadMessage;
      return full.text?.trim() || stripHtml(full.html) || snippet;
    } catch (error) {
      // A per-message tool error (the message moved, a parse problem) falls
      // back to the search snippet; the code may still be extractable there. A
      // dead or wedged server is not per-message: every later read would fail
      // the same way, one timeout at a time, so stop and report it.
      if (!(error instanceof MailboxReaderError && error.detail === 'tool_error')) {
        throw error;
      }
      logger.warn('Failed to read full message body; using snippet', { failure: error.detail });
      return snippet;
    }
  }
}

/** The header reader's fixed reasons, as this reader's own fixed categories. */
function toReaderError(error: unknown): never {
  if (!(error instanceof MailSourceError)) throw error;
  if (error.reason === 'server-too-old' || error.reason === 'server-version-unsupported') {
    throw new MailboxReaderError('receipt_time_unavailable', error.reason);
  }
  throw new MailboxReaderError(error.reason === 'timed-out' ? 'mailbox_timeout' : 'mailbox_unavailable', error.reason);
}

function stripHtml(html: string | undefined): string {
  if (!html) {
    return '';
  }
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}
