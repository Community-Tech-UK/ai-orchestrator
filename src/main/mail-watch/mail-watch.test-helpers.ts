import type { SqliteDriver } from '../db/sqlite-driver';
import type { MailCaller, MailEnvelope, MailPage, MailWatchRequest } from '../../shared/types/mail-watch.types';
import { createMigrationsTable, createTables, runMigrations } from '../persistence/rlm/rlm-schema';
import { MailWatchStore } from './mail-watch-store';
import { MailWatchVault, type MailWatchCipher } from './mail-watch-vault';

/** Tests only: invented mail, a reversible stand-in for secure storage, and stores that share one database. */
export const T0 = Date.UTC(2027, 0, 11, 10, 0);
export const MINUTE = 60_000;

export const fakeCipher: MailWatchCipher = {
  encrypt: (plain) => `sealed:${Buffer.from(plain).toString('base64')}`,
  decrypt: (stored) => Buffer.from(stored.slice('sealed:'.length), 'base64').toString(),
};

/** Secure storage after a new computer or a reset keychain: what was saved before can't be read, and new things can. */
export const otherCipher: MailWatchCipher = {
  encrypt: (plain) => `new:${plain}`,
  decrypt: (stored) => { if (!stored.startsWith('new:')) throw new Error('unreadable'); return stored.slice('new:'.length); },
};

export function buildMailWatchTemplate(db: SqliteDriver): void {
  db.pragma('foreign_keys = ON');
  createTables(db);
  createMigrationsTable(db);
  runMigrations(db);
}

export function openStore(db: SqliteDriver, cipher: MailWatchCipher = fakeCipher): MailWatchStore {
  db.pragma('foreign_keys = ON');
  return new MailWatchStore(db, new MailWatchVault(db, cipher));
}

export function addLiveSource(store: MailWatchStore, name = 'dingley', mode: 'live' | 'trial' = 'live', now = T0): string {
  const scopeRef = store.addSource({
    provider: 'graph', connectorId: `connector-${name}`, accountKey: `account-${name}`, mailboxAddress: `me@${name}.test`, folderId: `inbox-${name}`, label: `${name} Inbox`,
  }, now);
  store.setMode(scopeRef, mode, now);
  return scopeRef;
}

export function mail(overrides: Partial<MailEnvelope> = {}): MailEnvelope {
  const key = overrides.key ?? 'message-1';
  return {
    key, change: 'arrival', receivedAt: T0 + MINUTE, from: 'builds@ci.example.test', recipients: ['me@dingley.test'],
    subject: 'Build web-4821 succeeded', internetMessageId: `<${key}@ci.example.test>`, conversationId: `conversation-${key}`, isDraft: false, ...overrides,
  };
}

export const session = (id = 'thread-1'): MailCaller => ({ kind: 'session', ownerKey: id, instanceId: `instance-${id}` });
export const operator: MailCaller = { kind: 'operator', ownerKey: 'operator' };

export function waitRequest(scopeRef: string, overrides: Partial<MailWatchRequest> = {}): MailWatchRequest {
  return {
    requestKey: 'build-request-1', scopeRef, route: 'wait', purpose: 'build',
    filters: { senders: ['builds@ci.example.test'], reference: 'web-4821' }, expiresAt: T0 + 60 * MINUTE, ...overrides,
  };
}

export function projectRequest(scopeRef: string, overrides: Partial<MailWatchRequest> = {}): MailWatchRequest {
  return {
    requestKey: 'support-rule-1', scopeRef, route: 'project', purpose: 'support', jobId: 'job-1',
    filters: { recipients: ['support@example.test'] }, groupingSeconds: 0, ...overrides,
  };
}

/** Reads one page of invented mail into a folder. Returns false when the store refused it as out of date. */
export function readPage(store: MailWatchStore, scopeRef: string, rows: MailEnvelope[], now: number, page: Partial<MailPage> = {}): boolean {
  const target = store.beginRead(scopeRef, now);
  if (!target) return false;
  return store.commitPage({ scope: target.scope, expectedRev: target.rev, now, page: { rows, next: { cursor: now }, complete: true, ...page } }).advanced;
}
