import type { MailEnvelope, MailFolderScope, MailPage, MailPosition } from '../../shared/types/mail-watch.types';
import { GraphMailWatchError, type GraphClient, type GraphRequestContext } from '../graph/graph-client';
import { MailSourceError, type MailSource } from './mail-source';

/** Microsoft leaves messages out of a filtered change list past this many. */
const FILTERED_LIMIT = 5_000;
/** Start a fresh list well before that, overlapping the old one so nothing falls between them. */
const RENEW_AFTER = 4_000;
const RENEW_OVERLAP_MS = 10 * 60_000;

export type GraphMailReader = Pick<GraphClient, 'readMailDelta' | 'readMailHeaders'>;

export interface GraphMailSourceDeps {
  client(context: GraphRequestContext): GraphMailReader;
  /** Throws when the operator's approval for this folder no longer stands. Checked again just before each request. */
  assertGranted(scope: MailFolderScope): void;
  now?: () => number;
}

/** Position: `since` until Graph gives a link, then `link`, plus how many rows this list has returned so far. */
export class GraphMailSource implements MailSource {
  constructor(private readonly deps: GraphMailSourceDeps) {}

  async readPage(scope: MailFolderScope, position: MailPosition, signal: AbortSignal): Promise<MailPage> {
    const { link, since } = position;
    const from = typeof link === 'string' ? { link } : typeof since === 'number' ? { since } : null;
    if (!from) throw new MailSourceError('position-lost', 'position-unreadable');
    const now = this.deps.now?.() ?? Date.now();
    const page = await this.client(scope, signal).readMailDelta(scope.accountKey, scope.folderId, from).catch((error: unknown) => { throw toSourceError(error, signal); });

    const count = (typeof position['rows'] === 'number' ? position['rows'] : 0) + page.rows.length;
    const rows = page.rows.map(toEnvelope);
    if (page.nextLink) return { rows, next: { link: page.nextLink, rows: count }, complete: false };
    return {
      rows, complete: true, next: count >= RENEW_AFTER ? { since: now - RENEW_OVERLAP_MS } : { link: page.deltaLink!, rows: count },
      ...(count >= FILTERED_LIMIT ? { truncated: true } : {}),
    };
  }

  async readOne(scope: MailFolderScope, key: string, signal: AbortSignal): Promise<MailEnvelope | null> {
    try {
      const row = await this.client(scope, signal).readMailHeaders(scope.accountKey, key);
      return row['parentFolderId'] === scope.folderId ? toEnvelope(row) : null;
    } catch (error) {
      if (error instanceof GraphMailWatchError && error.status === 404) return null;
      throw toSourceError(error, signal);
    }
  }

  private client(scope: MailFolderScope, signal: AbortSignal): GraphMailReader {
    return this.deps.client({ signal, assertActive: () => this.deps.assertGranted(scope) });
  }
}

function toEnvelope(row: Record<string, unknown>): MailEnvelope {
  const text = (value: unknown) => (typeof value === 'string' && value ? value : null);
  const received = Date.parse(text(row['receivedDateTime']) ?? '');
  const key = text(row['id']);
  if (!key) throw new MailSourceError('temporary', 'message-without-id');
  return {
    key,
    // Only a full record is a message arriving. A partial one is an older message being read, flagged or edited.
    change: row['@removed'] ? 'removed' : 'internetMessageId' in row || 'receivedDateTime' in row ? 'arrival' : 'changed',
    receivedAt: Number.isNaN(received) ? null : received,
    from: address(row['from']),
    recipients: [row['toRecipients'], row['ccRecipients']].flatMap((list) => (Array.isArray(list) ? list.map(address) : []))
      .filter((entry): entry is string => entry !== null),
    subject: typeof row['subject'] === 'string' ? row['subject'] : null,
    internetMessageId: text(row['internetMessageId']),
    conversationId: text(row['conversationId']),
    isDraft: row['isDraft'] === true,
  };
}

function address(recipient: unknown): string | null {
  const value = (recipient as { emailAddress?: { address?: unknown } } | null)?.emailAddress?.address;
  return typeof value === 'string' && value.includes('@') ? value.trim().toLowerCase() : null;
}

function toSourceError(error: unknown, signal: AbortSignal): unknown {
  if (signal.aborted || error instanceof MailSourceError) return error;
  if (error instanceof GraphMailWatchError) {
    const { status, code, retryAfterMs } = error;
    if (status === 410 || /syncState|resync/i.test(code)) return new MailSourceError('position-lost', 'position-expired');
    if (status === 401 || status === 403) return new MailSourceError('permission-lost', `refused-${status}`);
    if (status === 404) return new MailSourceError('folder-missing', 'folder-not-found');
    return new MailSourceError('temporary', status === 429 ? 'asked-to-wait' : `server-${status}`, { retryAfterMs });
  }
  const message = error instanceof Error ? error.message : '';
  if (/reauth_required|invalid_grant|interaction_required|login_required/i.test(message)) return new MailSourceError('permission-lost', 'sign-in-needed');
  if (/invalid_delta_link|invalid_url_origin/.test(message)) return new MailSourceError('position-lost', 'link-refused');
  return new MailSourceError('temporary', 'no-connection');
}
