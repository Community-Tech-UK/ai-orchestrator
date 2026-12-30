import { z } from 'zod';
import type { MailEnvelope, MailFolderScope, MailPage, MailPosition } from '../../shared/types/mail-watch.types';
import { MailboxReaderError } from '../browser-gateway/browser-email-code-reader';
import { ImapMcpClient, type ImapMcpServerCommand } from '../browser-gateway/browser-imap-mailbox-reader';
import { MailSourceError, type MailSource } from './mail-source';

const PAGE_TOOL = 'read_mailbox_page';
const PAGE_VERSION = 1;
const PAGE_SIZE = 50;
/** Longer than the server gives itself (30 s), shorter than the runtime gives a page (45 s). */
const CALL_TIMEOUT_MS = 40_000;

export interface ImapMailSourceDeps {
  callTool(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
  /** The names of the tools the server offers. */
  listTools(signal: AbortSignal): Promise<string[]>;
  /** The last request failed, so the next one should ask a server that has just read its accounts. */
  failed(): void;
  /** Throws when the operator's approval for this folder no longer stands. Checked again just before each request. */
  assertGranted(scope: MailFolderScope): void;
}

const NextSchema = z.object({
  uidValidity: z.number().int().positive(),
  afterUid: z.number().int().nonnegative(),
  throughUid: z.number().int().positive().optional(),
});
type ServerPosition = z.infer<typeof NextSchema>;
type Start = { since: string } | { position: ServerPosition };

const SavedPositionSchema = z.union([NextSchema.extend({ since: z.number().optional() }), z.object({ since: z.number() })]);

const MessageSchema = z.object({
  uid: z.number().int().positive(),
  receivedAt: z.string().nullable(),
  from: z.array(z.string()),
  to: z.array(z.string()),
  cc: z.array(z.string()),
  subject: z.string().nullable(),
  messageId: z.string().nullable(),
  conversationKey: z.string().nullable(),
  isDraft: z.boolean(),
});
const VersionSchema = z.object({ mailPageVersion: z.number() });
const AnswerSchema = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('page'),
    account: z.string(),
    uidValidity: z.number().int().positive(),
    covered: z.object({ fromUid: z.number().int(), toUid: z.number().int() }).nullable(),
    complete: z.boolean(),
    next: NextSchema,
    messages: z.array(MessageSchema),
  }),
  z.object({ outcome: z.literal('position-invalid'), account: z.string() }),
  z.object({ outcome: z.literal('folder-missing'), account: z.string() }),
  z.object({ outcome: z.literal('sign-in-refused'), account: z.string() }),
]);
type PageAnswer = Extract<z.infer<typeof AnswerSchema>, { outcome: 'page' }>;

/**
 * Reads through the local mail server, which holds the sign-ins. `scope.accountKey` is an account's exact id there.
 * Position: `since` for the first round, then the folder's numbering, the last message read and where this round ends.
 */
export class ImapMailSource implements MailSource {
  private negotiated = false;

  constructor(private readonly deps: ImapMailSourceDeps) {}

  async readPage(scope: MailFolderScope, position: MailPosition, signal: AbortSignal): Promise<MailPage> {
    const saved = SavedPositionSchema.safeParse(position).data;
    if (!saved) throw new MailSourceError('position-lost', 'position-unreadable');
    const { since } = saved;
    const start: Start = 'afterUid' in saved ? { position: NextSchema.parse(saved) } : { since: new Date(saved.since).toISOString() };
    const answer = await this.ask(scope, start, PAGE_SIZE, signal);
    if (!answer) throw new MailSourceError('position-lost', 'folder-renumbered', { identitiesChanged: true });
    const { uidValidity, afterUid, throughUid } = answer.next;
    return {
      // The server starts a day or two early, and older mail moved into the folder can sit among the new.
      rows: answer.messages.map((message) => toEnvelope(message, answer.uidValidity))
        .filter((row) => since === undefined || row.receivedAt === null || row.receivedAt >= since),
      next: answer.complete ? { uidValidity, afterUid }
        : { uidValidity, afterUid, ...(throughUid === undefined ? {} : { throughUid }), ...(since === undefined ? {} : { since }) },
      complete: answer.complete,
    };
  }

  async readOne(scope: MailFolderScope, key: string, signal: AbortSignal): Promise<MailEnvelope | null> {
    const [, uidValidity, uid] = (/^([1-9]\d*):([1-9]\d*)$/.exec(key) ?? []).map(Number);
    if (!uid) return null;
    const answer = await this.ask(scope, { position: { uidValidity, afterUid: uid - 1, throughUid: uid } }, 1, signal);
    const message = answer?.messages.find((candidate) => candidate.uid === uid);
    return message ? toEnvelope(message, uidValidity) : null;
  }

  /** Null when the folder's numbering has changed since `start`. */
  private async ask(scope: MailFolderScope, start: Start, limit: number, signal: AbortSignal): Promise<PageAnswer | null> {
    try {
      this.deps.assertGranted(scope);
      if (!this.negotiated) {
        if (!(await this.deps.listTools(signal)).includes(PAGE_TOOL)) throw new MailSourceError('temporary', 'server-too-old');
        this.negotiated = true;
        this.deps.assertGranted(scope);
      }
      const raw = await this.deps.callTool(PAGE_TOOL, { account: scope.accountKey, mailbox: scope.folderId, ...start, limit }, signal);
      signal.throwIfAborted();
      return checkAnswer(raw, scope, start);
    } catch (error) {
      // The server may have been replaced, so ask what it can do before trusting it again.
      this.negotiated = false;
      if (!signal.aborted) this.deps.failed();
      throw toSourceError(error, signal);
    }
  }
}

function checkAnswer(raw: unknown, scope: MailFolderScope, start: Start): PageAnswer | null {
  const version = VersionSchema.safeParse(raw).data?.mailPageVersion;
  if (version !== undefined && version !== PAGE_VERSION) throw new MailSourceError('temporary', 'server-version-unsupported');
  const answer = AnswerSchema.safeParse(raw).data;
  if (version === undefined || !answer) throw new MailSourceError('temporary', 'unreadable-answer');
  // The server also accepts part of a name, so a removed account could otherwise turn into a similar one.
  if (answer.account !== scope.accountKey) throw new MailSourceError('temporary', 'wrong-account');
  switch (answer.outcome) {
    case 'position-invalid': return null;
    case 'folder-missing': throw new MailSourceError('folder-missing', 'folder-not-found');
    case 'sign-in-refused': throw new MailSourceError('permission-lost', 'sign-in-refused');
    case 'page': {
      const { covered, next, complete } = answer;
      const joinsUp = covered
        ? covered.toUid === next.afterUid && (!('position' in start) || covered.fromUid === start.position.afterUid + 1)
        : complete && (!('position' in start) || next.afterUid === start.position.afterUid);
      // Accepting a gap would lose the mail in it for good.
      if (!joinsUp || next.uidValidity !== answer.uidValidity) throw new MailSourceError('temporary', 'unexpected-range');
      return answer;
    }
  }
}

function toEnvelope(message: z.infer<typeof MessageSchema>, uidValidity: number): MailEnvelope {
  const received = Date.parse(message.receivedAt ?? '');
  const from = addresses(message.from);
  return {
    key: `${uidValidity}:${message.uid}`,
    change: 'arrival',
    receivedAt: Number.isNaN(received) ? null : received,
    // Two senders could pass one of them off as the other, so neither is taken.
    from: message.from.length === 1 ? from[0] ?? null : null,
    recipients: addresses([...message.to, ...message.cc]),
    subject: message.subject,
    internetMessageId: message.messageId,
    conversationId: message.conversationKey,
    isDraft: message.isDraft,
  };
}

function addresses(list: string[]): string[] {
  return list.map((entry) => entry.trim().toLowerCase()).filter((entry) => /^.+@.+$/.test(entry));
}

function toSourceError(error: unknown, signal: AbortSignal): unknown {
  if (signal.aborted) return signal.reason;
  if (error instanceof MailSourceError) return error;
  if (error instanceof MailboxReaderError) {
    if (error.code === 'mailbox_timeout') return new MailSourceError('temporary', 'timed-out');
    if (error.detail === 'tool_error') return new MailSourceError('temporary', 'server-refused');
  }
  return new MailSourceError('temporary', 'no-connection');
}

export interface ImapMailSourceOptions {
  /** The `imap` entry of the MCP server configuration. */
  server: ImapMcpServerCommand;
  assertGranted(scope: MailFolderScope): void;
  /** Injectable for tests. */
  callTimeoutMs?: number;
}

export interface ImapAccount { id: string; address: string }

const AccountsSchema = z.array(z.object({ id: z.string().min(1), user: z.string().min(1) }));

/** Starts its own copy of the mail server when first used, a new one after a failure, and none after `dispose`. */
export function createImapMailSource(options: ImapMailSourceOptions): { source: MailSource; accounts(): Promise<ImapAccount[]>; dispose(): void } {
  const newClient = () => new ImapMcpClient(options.server, options.callTimeoutMs ?? CALL_TIMEOUT_MS);
  const client = newClient();
  const listers = new Set<ImapMcpClient>();
  let disposed = false;
  const run = async <T>(call: () => Promise<T>): Promise<T> => {
    if (disposed) throw new MailSourceError('temporary', 'reader-stopped');
    try {
      return await call();
    } catch (error) {
      // The server stops a slow read itself, so silence means it is stuck. The next read starts a new one.
      if (error instanceof MailboxReaderError && error.code === 'mailbox_timeout') client.dispose();
      throw error;
    }
  };
  const source = new ImapMailSource({
    callTool: (name, args, signal) => run(() => client.callTool(name, args, signal)),
    listTools: (signal) => run(() => client.listTools(signal)),
    failed: () => client.replaceWhenIdle(),
    assertGranted: options.assertGranted,
  });
  const accounts = async (): Promise<ImapAccount[]> => {
    if (disposed) throw new MailSourceError('temporary', 'reader-stopped');
    // Its own server, so a mailbox added since the other one started is listed too.
    const lister = newClient();
    listers.add(lister);
    try {
      // An older server can't give a complete list of new mail, so none of its mailboxes can be offered.
      if (!(await lister.listTools()).includes(PAGE_TOOL)) return [];
      return AccountsSchema.parse(await lister.callTool('list_accounts', {})).map(({ id, user }) => ({ id, address: user }));
    } finally {
      listers.delete(lister);
      lister.dispose();
    }
  };
  return { source, accounts, dispose: () => { disposed = true; for (const running of [client, ...listers]) running.dispose(); } };
}
