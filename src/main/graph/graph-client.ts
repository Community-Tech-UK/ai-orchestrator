import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { replyDraftUpdate, type GraphMailReplyInput } from './graph-mail-reply';

const GRAPH_BASE_URL = 'https://graph.microsoft.com/v1.0';
const GRAPH_TIME_ZONE_PREFERENCE = 'outlook.timezone="Europe/London"';
const GRAPH_MAX_RETRY_ATTEMPTS = 3;
const GRAPH_RETRY_BACKOFF_BASE_MS = 1_000;
const GRAPH_REQUEST_TIMEOUT_MS = 30_000;
/**
 * A large attachment on a slow line needs longer than an ordinary JSON request, but this must end
 * before the orchestrator-tools RPC client's own five-minute limit so the agent gets this error.
 */
const GRAPH_DOWNLOAD_TIMEOUT_MS = 4 * 60_000;
/** Headers only. A folder watch never asks for a body or a preview of one. */
const MAIL_HEADER_SELECT = 'id,parentFolderId,receivedDateTime,from,toRecipients,ccRecipients,subject,internetMessageId,conversationId,isDraft';
const MAIL_DELTA_PAGE_SIZE = 50;
/** Ids that stay the same when a message moves between folders of its mailbox. */
const IMMUTABLE_IDS = 'IdType="ImmutableId"';
const ATTACHMENT_METADATA_SELECT = 'id,name,contentType,size,isInline';

type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;
type GraphRecord = Record<string, unknown>;

export interface GraphAccessTokenProvider {
  getAccessToken(accountKey: string): Promise<string>;
}

export interface GraphClientOptions {
  tokenProvider: GraphAccessTokenProvider;
  fetch?: FetchLike;
  baseUrl?: string;
  now?: () => number;
  sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  requestTimeoutMs?: number;
  requestContext?: GraphRequestContext;
}

export interface GraphRequestContext {
  /** Durable delivery intent immediately before a non-read request leaves the process. */
  beforeMutation?: () => void;
  signal?: AbortSignal;
  /** Synchronous ownership/policy check, including immediately before fetch. */
  assertActive?: () => void;
}

export interface GraphListEventsInput {
  calendarId?: string;
  start: string;
  end: string;
  top?: number;
  filter?: string;
  /** Case-sensitive subject search translated to an escaped OData contains filter. */
  search?: string;
}

export interface GraphEventTarget {
  calendarId?: string;
}

export interface GraphSearchMailInput {
  search: string;
  folderId?: string;
  top?: number;
}

export type GraphMailAttachmentKind = 'file' | 'item' | 'reference' | 'unknown';

/** What an agent may see about an attachment before saving it: never its contents. */
export interface GraphMailAttachmentSummary {
  id: string;
  name: string;
  contentType: string;
  size: number;
  isInline: boolean;
  kind: GraphMailAttachmentKind;
}

export interface GraphMailAttachmentFile {
  name: string;
  contentType: string;
  bytes: Buffer;
}

interface GraphCollectionResponse {
  value?: unknown;
  '@odata.nextLink'?: unknown;
}

/** One page of changes to a folder. Exactly one link is present: more pages now, or where to start next time. */
export interface GraphMailDeltaPage {
  rows: GraphRecord[];
  nextLink?: string;
  deltaLink?: string;
}

/** Microsoft 365 refused a folder read. Its own wording is left out, because it can quote an address or folder name. */
export class GraphMailWatchError extends Error {
  constructor(readonly status: number, readonly code: string, readonly retryAfterMs: number | null) { super(`graph_api_error:${status}`); }
}

export class GraphClient {
  private readonly tokenProvider: GraphAccessTokenProvider;
  private readonly fetchImpl: FetchLike;
  private readonly baseUrl: string;
  private readonly now: () => number;
  private readonly sleep: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  private readonly requestTimeoutMs: number;
  private readonly requestContext: GraphRequestContext;

  constructor(options: GraphClientOptions) {
    this.tokenProvider = options.tokenProvider;
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
    this.baseUrl = (options.baseUrl ?? GRAPH_BASE_URL).replace(/\/$/, '');
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? defaultSleep;
    this.requestTimeoutMs = options.requestTimeoutMs ?? GRAPH_REQUEST_TIMEOUT_MS;
    this.requestContext = options.requestContext ?? {};
  }

  async listCalendars(accountKey: string): Promise<GraphRecord[]> {
    return this.listCollection(accountKey, '/me/calendars');
  }

  async listEvents(accountKey: string, input: GraphListEventsInput): Promise<GraphRecord[]> {
    const url = new URL(`${this.baseUrl}${this.pathForCalendar(input.calendarId, 'calendarView')}`);
    url.searchParams.set('startDateTime', input.start);
    url.searchParams.set('endDateTime', input.end);
    if (input.top !== undefined) {
      url.searchParams.set('$top', String(input.top));
    }
    const filters: string[] = [];
    if (input.filter) {
      filters.push(input.search ? `(${input.filter})` : input.filter);
    }
    if (input.search) {
      filters.push(`contains(subject,'${escapeODataString(input.search)}')`);
    }
    if (filters.length > 0) {
      url.searchParams.set('$filter', filters.join(' and '));
    }

    return this.listCollection(accountKey, url.toString());
  }

  async searchMail(accountKey: string, input: GraphSearchMailInput): Promise<GraphRecord[]> {
    const path = input.folderId ? `/me/mailFolders/${encode(input.folderId)}/messages` : '/me/messages';
    const url = new URL(`${this.baseUrl}${path}`);
    const limit = input.top ?? 25;
    url.searchParams.set('$search', JSON.stringify(input.search));
    url.searchParams.set('$top', String(limit));
    url.searchParams.set('$select', 'id,subject,from,toRecipients,receivedDateTime,isRead,bodyPreview,hasAttachments');
    return this.listCollection(accountKey, url.toString(), limit);
  }

  readMail(accountKey: string, messageId: string): Promise<GraphRecord> {
    return this.request(accountKey, 'GET', `/me/messages/${encode(messageId)}`);
  }

  listMailFolders(accountKey: string, folderId?: string): Promise<GraphRecord[]> {
    return this.listCollection(accountKey, folderId
      ? `/me/mailFolders/${encode(folderId)}/childFolders` : '/me/mailFolders');
  }

  /** A well-known folder's lasting id, so a watch keeps to one folder even if it is renamed. */
  async mailFolderId(accountKey: string, folder: string): Promise<string> {
    const { response, token } = await this.send(accountKey, 'GET', `/me/mailFolders/${encode(folder)}?$select=id`, {
      accept: 'application/json', prefer: IMMUTABLE_IDS,
    });
    if (!response.ok) throw await this.mailWatchError(response);
    const id = (await parseGraphResponse<GraphRecord>(response, token))['id'];
    if (typeof id !== 'string' || !id) throw new Error('graph_api_error:folder_id_missing');
    return id;
  }

  async readMailHeaders(accountKey: string, messageId: string): Promise<GraphRecord> {
    const { response, token } = await this.send(accountKey, 'GET', `/me/messages/${encode(messageId)}?$select=${MAIL_HEADER_SELECT}`, {
      accept: 'application/json', prefer: IMMUTABLE_IDS,
    });
    if (!response.ok) throw await this.mailWatchError(response);
    return parseGraphResponse<GraphRecord>(response, token);
  }

  /**
   * One page of a folder's changes, from `since` or from a link Graph gave earlier. A saved link is followed only when it
   * still points at this folder. Nothing is retried here: the folder watch keeps its own timetable.
   */
  async readMailDelta(accountKey: string, folderId: string, from: { since: number } | { link: string }): Promise<GraphMailDeltaPage> {
    let target: string;
    if ('link' in from) {
      target = this.mailDeltaLink(from.link, folderId);
    } else {
      const url = new URL(`${this.baseUrl}/me/mailFolders/${encode(folderId)}/messages/delta`);
      url.searchParams.set('$select', MAIL_HEADER_SELECT);
      url.searchParams.set('$filter', `receivedDateTime ge ${new Date(from.since).toISOString()}`);
      target = url.toString();
    }
    const { response, token } = await this.send(accountKey, 'GET', target, {
      accept: 'application/json', prefer: `${IMMUTABLE_IDS}, odata.maxpagesize=${MAIL_DELTA_PAGE_SIZE}`, singleAttempt: true,
    });
    if (!response.ok) throw await this.mailWatchError(response);
    const page = await parseGraphResponse<GraphCollectionResponse & { '@odata.deltaLink'?: unknown }>(response, token);
    const [nextLink, deltaLink] = [page['@odata.nextLink'], page['@odata.deltaLink']];
    if (!Array.isArray(page.value) || (typeof nextLink === 'string') === (typeof deltaLink === 'string')) {
      throw new Error('graph_api_error:incomplete_delta_page');
    }
    return {
      rows: collectionValues(page),
      ...(typeof nextLink === 'string' ? { nextLink: this.mailDeltaLink(nextLink, folderId) } : { deltaLink: this.mailDeltaLink(deltaLink as string, folderId) }),
    };
  }

  private async mailWatchError(response: Response): Promise<GraphMailWatchError> {
    const retryAfter = response.headers.get('retry-after');
    const body = parseJson(await response.text()) as { error?: { code?: unknown } } | null;
    const code = body?.error?.code;
    return new GraphMailWatchError(response.status, typeof code === 'string' ? code : '', retryAfter ? retryDelay(retryAfter, 0, this.now()) : null);
  }

  /** Graph writes the folder as `/mailFolders/ID` or `/mailFolders('ID')`. Anything else is not our folder. */
  private mailDeltaLink(link: string, folderId: string): string {
    const url = URL.canParse(link) ? new URL(link) : null;
    const base = new URL(this.baseUrl);
    const folder = url && url.origin === base.origin && url.pathname.startsWith(`${base.pathname.replace(/\/$/, '')}/`)
      ? /^\/(?:me|users(?:\/[^/]+|\('[^/]+'\)))\/mailfolders(?:\/([^/]+)|\('([^/]+)'\))\/messages\/(?:microsoft\.graph\.)?delta(?:\(\))?$/i
        .exec(url.pathname.slice(base.pathname.replace(/\/$/, '').length)) : null;
    if (!folder || decodeURIComponent(folder[1] ?? folder[2]) !== folderId) throw new Error('graph_api_error:invalid_delta_link');
    return link;
  }

  async listMailAttachments(accountKey: string, messageId: string): Promise<GraphMailAttachmentSummary[]> {
    const url = new URL(`${this.baseUrl}${attachmentsPath(messageId)}`);
    url.searchParams.set('$select', ATTACHMENT_METADATA_SELECT);
    return (await this.listCollection(accountKey, url.toString())).map(summarizeAttachment);
  }

  /**
   * Fetches one file attachment's bytes through `$value`, which streams the raw file, rather than
   * `contentBytes`, which would hold a base64 copy a third larger in memory before the size check.
   * Attached emails and OneDrive links are not files, so they are refused before any download.
   */
  async getMailAttachment(
    accountKey: string,
    messageId: string,
    attachmentId: string,
    maxBytes: number,
  ): Promise<GraphMailAttachmentFile> {
    const path = `${attachmentsPath(messageId)}/${encode(attachmentId)}`;
    const url = new URL(`${this.baseUrl}${path}`);
    url.searchParams.set('$select', ATTACHMENT_METADATA_SELECT);
    const attachment = summarizeAttachment(await this.request<GraphRecord>(accountKey, 'GET', url.toString()));
    if (attachment.kind === 'item') {
      throw new Error("That attachment is an attached email, calendar item or contact, not a file, so it can't be saved.");
    }
    if (attachment.kind === 'reference') {
      throw new Error("That attachment is a link to a file stored online (for example in OneDrive), not a file in the email, so it can't be saved.");
    }
    if (attachment.kind !== 'file') {
      throw new Error("Microsoft 365 didn't say what kind of attachment that is, so it wasn't saved.");
    }
    if (attachment.size > maxBytes) throw attachmentTooLarge(maxBytes);
    const bytes = await this.download(accountKey, `${path}/$value`, maxBytes);
    return { name: attachment.name, contentType: attachment.contentType, bytes };
  }

  createMailDraft(accountKey: string, message: GraphRecord): Promise<GraphRecord> {
    return this.request(accountKey, 'POST', '/me/messages', { json: message });
  }

  /**
   * Makes an unsent reply in the original conversation, with the earlier messages quoted underneath.
   * The one-step /reply and /replyAll send at once, skipping the send approval, so are never used.
   */
  async createMailReply(accountKey: string, messageId: string, input: GraphMailReplyInput): Promise<GraphRecord> {
    const action = input.replyAll ? 'createReplyAll' : 'createReply';
    const draft = await this.request<GraphRecord>(accountKey, 'POST', `/me/messages/${encode(messageId)}/${action}`);
    const draftId = String(draft['id']);
    try {
      return await this.request(accountKey, 'PATCH', `/me/messages/${encode(draftId)}`, {
        json: replyDraftUpdate(draft, input),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(
        `The reply draft was created but couldn't be completed, so don't send it. `
        + `Delete it with graph_mail_delete_draft (messageId ${draftId}). ${reason}`,
        { cause: error },
      );
    }
  }

  async sendMailDraft(accountKey: string, messageId: string): Promise<void> {
    await this.request(accountKey, 'POST', `/me/messages/${encode(messageId)}/send`);
  }

  /**
   * Moves a draft to Deleted Items, where Outlook shows it and it can be restored. A plain DELETE skips that folder
   * and puts it in the hidden Recoverable Items (seen live on 9 December 2026); permanentDelete is never used.
   */
  async deleteMailDraft(accountKey: string, messageId: string): Promise<void> {
    await this.request(accountKey, 'POST', `/me/messages/${encode(messageId)}/move`, {
      json: { destinationId: 'deleteditems' },
    });
  }

  private async listCollection(accountKey: string, initialUrl: string, limit = Infinity): Promise<GraphRecord[]> {
    const values: GraphRecord[] = [];
    let nextUrl: string | undefined = initialUrl;
    while (nextUrl && values.length < limit) {
      const response: GraphCollectionResponse = await this.request(accountKey, 'GET', nextUrl);
      values.push(...collectionValues(response));
      nextUrl = typeof response['@odata.nextLink'] === 'string'
        ? response['@odata.nextLink']
        : undefined;
    }
    return values.slice(0, limit);
  }

  getEvent(accountKey: string, eventId: string, target: GraphEventTarget = {}): Promise<GraphRecord> {
    return this.request(accountKey, 'GET', this.pathForCalendar(target.calendarId, `events/${encode(eventId)}`));
  }

  createEvent(accountKey: string, event: GraphRecord, target: GraphEventTarget = {}): Promise<GraphRecord> {
    return this.request(accountKey, 'POST', this.pathForCalendar(target.calendarId, 'events'), {
      // Graph de-duplicates retried client submissions carrying the same
      // transactionId. Calendar RPC calls still send POST exactly once.
      json: { ...event, transactionId: randomUUID() },
    });
  }

  updateEvent(
    accountKey: string,
    eventId: string,
    event: GraphRecord,
    target: GraphEventTarget = {},
  ): Promise<GraphRecord> {
    return this.request(accountKey, 'PATCH', this.pathForCalendar(target.calendarId, `events/${encode(eventId)}`), {
      json: event,
    });
  }

  async deleteEvent(accountKey: string, eventId: string, target: GraphEventTarget = {}): Promise<void> {
    await this.request(accountKey, 'DELETE', this.pathForCalendar(target.calendarId, `events/${encode(eventId)}`));
  }

  private async request<T>(
    accountKey: string,
    method: string,
    pathOrUrl: string,
    options: { json?: unknown } = {},
  ): Promise<T> {
    const { response, token } = await this.send(accountKey, method, pathOrUrl, { ...options, accept: 'application/json' });
    return parseGraphResponse<T>(response, token);
  }

  /** Reads a binary body, stopping as soon as it passes maxBytes so an oversized file is never held whole. */
  private async download(accountKey: string, path: string, maxBytes: number): Promise<Buffer> {
    const { response, token } = await this.send(accountKey, 'GET', path, {
      accept: '*/*', timeoutMs: GRAPH_DOWNLOAD_TIMEOUT_MS,
    });
    if (!response.ok) await throwGraphError(response, token);
    if (Number(response.headers.get('content-length')) > maxBytes) {
      await response.body?.cancel();
      throw attachmentTooLarge(maxBytes);
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    if (response.body) {
      const reader = response.body.getReader();
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
        total += chunk.value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw attachmentTooLarge(maxBytes);
        }
        chunks.push(chunk.value);
      }
    }
    return Buffer.concat(chunks, total);
  }

  private async send(
    accountKey: string,
    method: string,
    pathOrUrl: string,
    options: { json?: unknown; accept: string; timeoutMs?: number; prefer?: string; singleAttempt?: boolean },
  ): Promise<{ response: Response; token: string }> {
    const deadline = AbortSignal.timeout(options.timeoutMs ?? this.requestTimeoutMs);
    const signal = this.requestContext.signal
      ? AbortSignal.any([this.requestContext.signal, deadline]) : deadline;
    signal.throwIfAborted();
    this.requestContext.assertActive?.();
    const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${this.baseUrl}${pathOrUrl}`;
    if (new URL(url).origin !== new URL(this.baseUrl).origin) {
      throw new Error('graph_api_error:invalid_url_origin');
    }
    const token = await this.tokenProvider.getAccessToken(accountKey);
    const headers = {
      accept: options.accept,
      authorization: `Bearer ${token}`,
      prefer: options.prefer ?? GRAPH_TIME_ZONE_PREFERENCE,
      ...(options.json === undefined ? {} : { 'content-type': 'application/json' }),
    };

    const attempts = options.singleAttempt ? 1 : GRAPH_MAX_RETRY_ATTEMPTS;
    for (let attempt = 0; attempt < attempts; attempt++) {
      signal.throwIfAborted();
      this.requestContext.assertActive?.();
      if (method !== 'GET') this.requestContext.beforeMutation?.();
      const response = await this.fetchImpl(url, {
        method,
        headers,
        signal,
        ...(options.singleAttempt ? { redirect: 'error' as const } : {}),
        ...(options.json === undefined ? {} : { body: JSON.stringify(options.json) }),
      });
      if (
        method === 'GET' &&
        (response.status === 429 || response.status === 503) &&
        attempt < attempts - 1
      ) {
        await this.sleep(retryDelay(response.headers.get('retry-after'), attempt, this.now()), signal);
        continue;
      }
      return { response, token };
    }

    throw new Error('graph_api_error:retry_exhausted');
  }

  private pathForCalendar(calendarId: string | undefined, suffix: string): string {
    return calendarId
      ? `/me/calendars/${encode(calendarId)}/${suffix}`
      : `/me/${suffix}`;
  }
}

function collectionValues(response: GraphCollectionResponse): GraphRecord[] {
  return Array.isArray(response.value)
    ? response.value.filter(isGraphRecord)
    : [];
}

async function parseGraphResponse<T>(response: Response, token: string): Promise<T> {
  if (response.status === 204) {
    return undefined as T;
  }
  if (!response.ok) return throwGraphError(response, token);
  return parseJson(await response.text()) as T;
}

async function throwGraphError(response: Response, token: string): Promise<never> {
  const text = await response.text();
  throw new Error(`graph_api_error:${response.status}:${redactToken(summarizeGraphError(parseJson(text), text), token)}`);
}

function attachmentsPath(messageId: string): string {
  return `/me/messages/${encode(messageId)}/attachments`;
}

const ATTACHMENT_KINDS: Record<string, GraphMailAttachmentKind> = {
  'microsoft.graph.fileAttachment': 'file',
  'microsoft.graph.itemAttachment': 'item',
  'microsoft.graph.referenceAttachment': 'reference',
};

function summarizeAttachment(record: GraphRecord): GraphMailAttachmentSummary {
  const type = record['@odata.type'];
  return {
    id: String(record['id'] ?? ''),
    name: String(record['name'] ?? ''),
    contentType: String(record['contentType'] ?? 'application/octet-stream'),
    size: typeof record['size'] === 'number' ? record['size'] : 0,
    isInline: record['isInline'] === true,
    // Graph sends "#microsoft.graph.fileAttachment"; some of its documentation shows it without the "#".
    kind: (typeof type === 'string' && ATTACHMENT_KINDS[type.replace(/^#/, '')]) || 'unknown',
  };
}

function attachmentTooLarge(maxBytes: number): Error {
  return new Error(`That attachment is larger than ${Math.round(maxBytes / (1024 * 1024))} MB, so it wasn't saved.`);
}

function retryDelay(retryAfter: string | null, attempt: number, now: number): number {
  if (retryAfter && /^\d+$/.test(retryAfter)) {
    return Number(retryAfter) * 1_000;
  }
  if (retryAfter) {
    const retryAt = Date.parse(retryAfter);
    if (!Number.isNaN(retryAt)) {
      return Math.max(0, retryAt - now);
    }
  }
  return GRAPH_RETRY_BACKOFF_BASE_MS * 2 ** attempt;
}

function parseJson(text: string): unknown {
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function summarizeGraphError(parsed: unknown, fallback: string): string {
  if (isGraphRecord(parsed) && isGraphRecord(parsed['error'])) {
    const message = parsed['error']['message'];
    if (typeof message === 'string') {
      return message;
    }
  }
  return fallback.slice(0, 500);
}

function redactToken(value: string, token: string): string {
  return value
    .split(token).join('[REDACTED]')
    .replace(/Bearer\s+[^\s"']+/gi, 'Bearer [REDACTED]')
    .replace(/\beyJ[^\s"']*/g, '[REDACTED-JWT]');
}

function isGraphRecord(value: unknown): value is GraphRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function encode(value: string): string {
  return encodeURIComponent(value);
}

function escapeODataString(value: string): string {
  return value.replace(/'/g, "''");
}

function defaultSleep(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return sleep(milliseconds, undefined, { signal, ref: false });
}
