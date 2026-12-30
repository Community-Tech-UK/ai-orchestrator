import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MailWatchRequestSchema } from '@contracts/schemas/mail-watch';
import type { SqliteDriver } from '../db/sqlite-driver';
import { useSqliteTemplate } from '../db/sqlite-template.test-helpers';
import { MAIL_WATCH_MIGRATION } from '../persistence/rlm/rlm-mail-watch';
import { EXPIRY_GRACE_MS, MAX_UNSETTLED_DELIVERIES, MailQueueFullError, SEEN_RETENTION_MS, SETTLED_RETENTION_MS, type MailWatchStore } from './mail-watch-store';
import {
  addLiveSource, buildMailWatchTemplate, fakeCipher, mail, MINUTE, openStore, operator, otherCipher, projectRequest, readPage, session, T0, waitRequest,
} from './mail-watch.test-helpers';

const template = useSqliteTemplate(buildMailWatchTemplate);

describe('MailWatchStore', () => {
  let db: SqliteDriver;
  let store: MailWatchStore;
  let source: string;
  beforeEach(() => { db = template.open(); store = openStore(db); source = addLiveSource(store); });
  afterEach(() => db.close());

  const deliveries = () => db.prepare('SELECT watch_id, purpose, state, reason, owned_elsewhere FROM mail_deliveries ORDER BY rowid')
    .all<{ watch_id: string; purpose: string; state: string; reason: string | null; owned_elsewhere: number }>();
  const position = () => db.prepare('SELECT position_rev, position_enc, covered_through FROM mail_sources WHERE id = ?').get(source);

  it('says a wait is watching only after the folder has been read once', () => {
    const receipt = store.register(session(), waitRequest(source), T0);
    expect(receipt.state).toBe('pending');
    expect(readPage(store, source, [], T0 + 1_000, { complete: false })).toBe(true);
    expect(store.receipt(receipt.watchId)?.state).toBe('pending');
    readPage(store, source, [], T0 + 2_000);
    expect(store.receipt(receipt.watchId)?.state).toBe('watching');
    expect(store.register(session('thread-2'), waitRequest(source), T0 + 3_000).state).toBe('watching');
  });

  it('hands one build result to the one conversation that waits for it', () => {
    const one = store.register(session(), waitRequest(source), T0);
    const two = store.register(session('thread-2'), waitRequest(source, { filters: { senders: ['builds@ci.example.test'], reference: 'web-4822' } }), T0);
    readPage(store, source, [
      mail({ key: 'b', subject: 'Build web-4822 failed' }), mail({ key: 'a' }), mail({ key: 'again', subject: 'Build web-4821 succeeded again' }),
    ], T0 + 2 * MINUTE);
    expect(deliveries().map((row) => row.watch_id)).toEqual([two.watchId, one.watchId]);
    expect(store.receipt(one.watchId)).toMatchObject({ state: 'matched', end: 'matched' });
  });

  it('never acts on mail from before the wait, nor on a repeated page', () => {
    store.register(session(), waitRequest(source), T0);
    readPage(store, source, [mail({ key: 'old', receivedAt: T0 - 60 * MINUTE })], T0 + MINUTE);
    expect(deliveries()).toEqual([]);
    store.register(operator, projectRequest(source, { filters: { senders: ['ann@customer.test'] } }), T0);
    const row = mail({ key: 'support', from: 'ann@customer.test' });
    readPage(store, source, [row], T0 + 2 * MINUTE);
    readPage(store, source, [row], T0 + 3 * MINUTE);
    expect(deliveries()).toHaveLength(1);
  });

  it('saves a page completely or not at all', () => {
    store.register(session(), waitRequest(source), T0);
    readPage(store, source, [], T0 + 1_000);
    const before = position();
    db.exec(`CREATE TRIGGER crash BEFORE UPDATE OF position_enc ON mail_sources BEGIN SELECT RAISE(ABORT, 'simulated crash'); END`);
    expect(() => readPage(store, source, [mail()], T0 + 2 * MINUTE)).toThrow('simulated crash');
    db.exec('DROP TRIGGER crash');
    expect(position()).toEqual(before);
    expect(deliveries()).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM mail_seen').get()).toEqual({ n: 0 });
    // The restarted app reads the same page again and loses nothing.
    readPage(openStore(db), source, [mail()], T0 + 3 * MINUTE);
    expect(deliveries()).toHaveLength(1);
  });

  it('discards answers that arrive after permission or the position changed', () => {
    store.register(operator, projectRequest(source), T0);
    const stale = store.beginRead(source, T0)!;
    const page = { rows: [mail({ recipients: ['support@example.test'] })], next: { cursor: 1 }, complete: true };
    readPage(store, source, [], T0 + 1_000);
    expect(store.commitPage({ scope: stale.scope, expectedRev: stale.rev, page, now: T0 + 2_000 })).toEqual({ advanced: false });
    const fresh = store.beginRead(source, T0 + 3_000)!;
    store.setMode(source, 'off', T0 + 4_000);
    expect(store.commitPage({ scope: fresh.scope, expectedRev: fresh.rev, page, now: T0 + 5_000 })).toEqual({ advanced: false });
    expect(deliveries()).toEqual([]);
  });

  it('gives a wait one ending when a match and its deadline meet', () => {
    const matched = store.register(session(), waitRequest(source, { expiresAt: T0 + 5 * MINUTE }), T0);
    readPage(store, source, [mail({ receivedAt: T0 + 5 * MINUTE })], T0 + 5 * MINUTE + 500);
    expect(store.expireDue(T0 + 6 * MINUTE)).toBe(0);
    expect(store.receipt(matched.watchId)?.end).toBe('matched');

    const missed = store.register(session(), waitRequest(source, { requestKey: 'build-request-2', expiresAt: T0 + 10 * MINUTE }), T0 + 6 * MINUTE);
    expect(store.expireDue(T0 + 10 * MINUTE)).toBe(0);
    readPage(store, source, [], T0 + 10 * MINUTE + 1);
    expect(store.expireDue(T0 + 10 * MINUTE + 2)).toBe(1);
    expect(store.receipt(missed.watchId)?.end).toBe('no-match');
    readPage(store, source, [mail({ key: 'late', receivedAt: T0 + 9 * MINUTE })], T0 + 11 * MINUTE);
    expect(deliveries().map((row) => row.purpose)).toEqual(['build', 'timeout']);
  });

  it('says a check was incomplete when the folder could not be read to the deadline', () => {
    const watch = store.register(session(), waitRequest(source, { expiresAt: T0 + 5 * MINUTE }), T0);
    readPage(store, source, [], T0 + MINUTE);
    expect(store.nextDeadline(T0 + MINUTE)).toBe(T0 + 5 * MINUTE);
    expect(store.expireDue(T0 + 5 * MINUTE + EXPIRY_GRACE_MS)).toBe(1);
    expect(store.receipt(watch.watchId)?.end).toBe('incomplete-check');
  });

  it('repeats the same receipt for a repeated request and refuses a changed one', () => {
    const first = store.register(session(), waitRequest(source), T0);
    const { requestKey, scopeRef, ...rest } = waitRequest(source);
    expect(store.register(session(), { ...rest, scopeRef, requestKey }, T0 + 1).watchId).toBe(first.watchId);
    expect(() => store.register(session(), waitRequest(source, { filters: { reference: 'web-9999' } }), T0 + 1)).toThrow('already used');
    expect(store.register(session('thread-2'), waitRequest(source), T0 + 1).watchId).not.toBe(first.watchId);
  });

  it('blocks anything not yet handed over when a wait is cancelled', () => {
    const watch = store.register(session(), waitRequest(source), T0);
    readPage(store, source, [mail()], T0 + 2 * MINUTE);
    store.cancelWatch(watch.watchId, T0 + 3 * MINUTE);
    expect(deliveries()).toMatchObject([{ state: 'cancelled' }]);
    expect(db.prepare('SELECT rule_enc FROM mail_watches').get()).toEqual({ rule_enc: null });
  });

  it('keeps each customer to one case and one claim', () => {
    store.register(operator, projectRequest(source), T0);
    const to = { recipients: ['support@example.test'], subject: 'Printer trouble' };
    readPage(store, source, [
      mail({ ...to, key: '1', from: 'ann@a.test', conversationId: 'c1' }), mail({ ...to, key: '2', from: 'bob@b.test', conversationId: 'c2' }),
      mail({ ...to, key: '3', from: 'ann@a.test', conversationId: 'c1', subject: 'RE: Printer trouble' }), mail({ ...to, key: '4', from: 'eve@c.test', conversationId: 'c1' }),
    ], T0 + 2 * MINUTE);
    expect(db.prepare('SELECT COUNT(*) AS n FROM mail_cases').get()).toEqual({ n: 3 });
    expect(db.prepare('SELECT COUNT(DISTINCT case_fp) AS n FROM mail_deliveries').get()).toEqual({ n: 3 });
  });

  it('does not repeat work for a copy in another folder, but asks about a reused message id', () => {
    const second = store.addSource({ provider: 'graph', connectorId: 'connector-dingley', accountKey: 'account-dingley', mailboxAddress: 'me@dingley.test', folderId: 'filed', label: 'Filed' }, T0);
    store.setMode(second, 'live', T0);
    store.register(operator, projectRequest(source), T0);
    store.register(operator, projectRequest(second, { requestKey: 'support-rule-2' }), T0);
    const message = { recipients: ['support@example.test'], from: 'ann@a.test', internetMessageId: '<same@a.test>' };
    readPage(store, source, [mail({ ...message, key: 'in-inbox' })], T0 + 2 * MINUTE);
    readPage(store, second, [mail({ ...message, key: 'in-folder' })], T0 + 2 * MINUTE);
    expect(deliveries()).toHaveLength(1);
    readPage(store, second, [mail({ ...message, key: 'reused', receivedAt: T0 + 40 * MINUTE })], T0 + 41 * MINUTE);
    expect(deliveries()[1]).toMatchObject({ state: 'review', reason: 'possible-copy' });
  });

  it('refuses to read one mailbox folder through two connections', () => {
    expect(() => store.addSource({ provider: 'imap', connectorId: 'other', accountKey: 'other', mailboxAddress: 'ME@dingley.test', folderId: 'inbox-dingley', label: 'x' }, T0))
      .toThrow('never read twice');
  });

  it('holds unknown older messages for a person after the provider loses our place', () => {
    store.register(operator, projectRequest(source), T0);
    readPage(store, source, [mail({ key: 'known', recipients: ['support@example.test'] })], T0 + 20 * MINUTE);
    const scope = store.beginRead(source, T0 + 30 * MINUTE)!.scope;
    store.beginResync(scope, T0 + 30 * MINUTE, false);
    expect(store.beginRead(source, T0 + 30 * MINUTE)!.position).toEqual({ since: T0 + 10 * MINUTE });
    const to = { recipients: ['support@example.test'] };
    readPage(store, source, [
      mail({ ...to, key: 'known' }), mail({ ...to, key: 'unknown', receivedAt: T0 + 15 * MINUTE }), mail({ ...to, key: 'new', receivedAt: T0 + 25 * MINUTE }),
    ], T0 + 31 * MINUTE);
    expect(deliveries().map((row) => [row.state, row.reason])).toEqual([['pending', null], ['review', 'found-after-reset'], ['pending', null]]);
  });

  it('counts matches in a trial without letting anything act or wait on them', () => {
    const trial = addLiveSource(store, 'comtech', 'trial');
    expect(() => store.register(session(), waitRequest(trial), T0)).toThrow('being tried out');
    store.register(operator, projectRequest(trial), T0);
    readPage(store, trial, [mail({ recipients: ['support@example.test'] })], T0 + 2 * MINUTE);
    expect(deliveries()).toMatchObject([{ state: 'observed' }]);
    expect(store.listSources().find((entry) => entry.scopeRef === trial)).toMatchObject({ mode: 'trial', observedMatches: 1 });
    expect(db.prepare('SELECT message_enc FROM mail_deliveries').get()).toEqual({ message_enc: null });
  });

  it('keeps two accounts with the same build reference apart', () => {
    const other = addLiveSource(store, 'comtech');
    const here = store.register(session(), waitRequest(source), T0);
    const there = store.register(session('thread-2'), waitRequest(other), T0);
    readPage(store, other, [mail()], T0 + 2 * MINUTE);
    expect(deliveries().map((row) => row.watch_id)).toEqual([there.watchId]);
    store.setMode(other, 'off', T0 + 3 * MINUTE);
    readPage(store, source, [mail()], T0 + 4 * MINUTE);
    expect(store.receipt(here.watchId)?.state).toBe('matched');
  });

  it('looks back only for the wait that asked', () => {
    readPage(store, source, [], T0);
    store.register(operator, projectRequest(source), T0);
    readPage(store, source, [mail()], T0 + 2 * MINUTE);
    const watch = store.register(session(), waitRequest(source, { lookBackSeconds: 600 }), T0 + 3 * MINUTE);
    readPage(store, source, [], T0 + 4 * MINUTE);
    expect(store.receipt(watch.watchId)?.state).toBe('pending');
    expect(store.pendingLookBacks(source)).toEqual([{ watchId: watch.watchId, since: T0 - 7 * MINUTE }]);
    const { scope } = store.beginRead(source, T0 + 5 * MINUTE)!;
    expect(store.commitLookBack(watch.watchId, [mail()], false, scope, T0 + 5 * MINUTE)).toBe(true);
    expect(store.receipt(watch.watchId)?.state).toBe('matched');
  });

  it('gives an email that a session looked back for to that session alone, and not to a job as well', () => {
    store.register(operator, projectRequest(source, { filters: { senders: ['builds@ci.example.test'] } }), T0);
    const digest = store.register(operator, projectRequest(source, { requestKey: 'review', route: 'digest', purpose: 'digest', groupingSeconds: undefined, filters: { senders: ['builds@ci.example.test'] } }), T0);
    readPage(store, source, [], T0 + 1_000);
    const wait = store.register(session(), waitRequest(source, { lookBackSeconds: 600 }), T0 + 2 * MINUTE);
    const { scope } = store.beginRead(source, T0 + 2 * MINUTE)!;
    expect(store.commitLookBack(wait.watchId, [mail()], true, scope, T0 + 2 * MINUTE)).toBe(true);
    readPage(store, source, [mail()], T0 + 2 * MINUTE);
    expect(deliveries().map(({ watch_id, owned_elsewhere }) => ({ watch_id, owned_elsewhere }))).toEqual([{ watch_id: wait.watchId, owned_elsewhere: 0 }, { watch_id: digest.watchId, owned_elsewhere: 1 }]);
  });

  it.each(['first', 'second'])('leaves an email two waits tie for with a person when the %s one then looks back at it, and still tells that session', (which) => {
    const lookBack = (looksBack: boolean) => ({ expiresAt: T0 + 10 * MINUTE, ...(looksBack ? { lookBackSeconds: 600 } : {}) });
    readPage(store, source, [], T0);
    const waits = [store.register(session(), waitRequest(source, lookBack(which === 'first')), T0 + 1_000), store.register(session('thread-2'), waitRequest(source, lookBack(which === 'second')), T0 + 2_000)];
    const looking = waits[which === 'first' ? 0 : 1];
    readPage(store, source, [mail()], T0 + 2 * MINUTE);
    const { scope } = store.beginRead(source, T0 + 3 * MINUTE)!;
    expect(store.commitLookBack(looking.watchId, [mail()], true, scope, T0 + 3 * MINUTE)).toBe(true);
    expect(deliveries()).toMatchObject([{ state: 'review', reason: 'two-rules-match' }]);
    readPage(store, source, [], T0 + 11 * MINUTE);
    store.expireDue(T0 + 11 * MINUTE);
    expect(store.receipt(looking.watchId)).toMatchObject({ state: 'expired', end: 'incomplete-check' });
  });

  it('asks a person about a customer\'s email that was claimed for a browser sign-in, and tells the daily review', () => {
    store.register(operator, projectRequest(source), T0);
    store.register(operator, projectRequest(source, { requestKey: 'daily-rule-1', route: 'digest', purpose: 'digest', jobId: 'job-daily', groupingSeconds: undefined }), T0);
    const { scope, rev } = store.beginRead(source, T0 + 2 * MINUTE)!;
    const rows = [mail({ from: 'jane@customer.test', recipients: ['support@example.test'], subject: 'Our boiler is broken' })];
    store.commitPage({ scope, expectedRev: rev, page: { rows, next: { n: 1 }, complete: true }, now: T0 + 2 * MINUTE, claimForSignIn: () => true });
    expect(deliveries()).toMatchObject([{ purpose: 'support', state: 'review', reason: 'possible-sign-in-code' }, { purpose: 'digest', state: 'pending', reason: 'possible-sign-in-code' }]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM mail_deliveries WHERE message_enc IS NOT NULL OR copy_fp IS NOT NULL OR case_fp IS NOT NULL').get()).toEqual({ n: 0 });
  });

  it.each(['the folder\'s own turn', 'a look back'])('never says nothing came when an email that fitted was kept back as a possible sign-in message in %s', (when) => {
    const lookBackSeconds = when === 'a look back' ? { lookBackSeconds: 600 } : {};
    const fitted = store.register(session(), waitRequest(source, { expiresAt: T0 + 10 * MINUTE, ...lookBackSeconds }), T0);
    const other = store.register(session('thread-2'), waitRequest(source, { expiresAt: T0 + 10 * MINUTE, filters: { senders: ['builds@ci.example.test'], reference: 'web-9999' } }), T0);
    readPage(store, source, [], T0 + 1_000);
    const { scope, rev } = store.beginRead(source, T0 + 2 * MINUTE)!;
    const claimForSignIn = () => true;
    const lookedBack = when === 'a look back';
    if (lookedBack) store.commitLookBack(fitted.watchId, [mail()], true, scope, T0 + 2 * MINUTE, claimForSignIn);
    store.commitPage({ scope, expectedRev: rev, page: { rows: lookedBack ? [] : [mail()], next: { n: 1 }, complete: true }, now: T0 + 2 * MINUTE, claimForSignIn });
    expect(deliveries()).toMatchObject([{ state: 'review', reason: 'possible-sign-in-code' }]);
    readPage(store, source, [], T0 + 11 * MINUTE);
    store.expireDue(T0 + 11 * MINUTE);
    expect(store.receipt(fitted.watchId)).toMatchObject({ state: 'expired', end: 'incomplete-check' });
    expect(store.receipt(other.watchId)).toMatchObject({ state: 'expired', end: 'no-match' });
  });

  it('stores no address, subject or message id in readable form', () => {
    store.register(session(), waitRequest(source), T0);
    store.register(operator, projectRequest(source), T0);
    readPage(store, source, [mail(), mail({ key: 'code', recipients: ['support@example.test'], subject: 'Your verification code is PLACEHOLDER-CODE' })], T0 + 2 * MINUTE);
    const dump = ['mail_sources', 'mail_watches', 'mail_seen', 'mail_deliveries', 'mail_cases']
      .map((table) => JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all())).join('\n');
    for (const text of ['ci.example.test', 'dingley.test', 'web-4821', 'message-1', 'verification', 'PLACEHOLDER-CODE', 'support@']) expect(dump).not.toContain(text);
    // The possible sign-in message keeps nothing that could lead back to it.
    expect(db.prepare(`SELECT message_enc, copy_fp, case_fp FROM mail_deliveries WHERE reason = 'possible-sign-in-code'`).get())
      .toEqual({ message_enc: null, copy_fp: null, case_fp: null });
  });

  it('refuses to save anything when secure storage is unavailable', () => {
    const locked = openStore(db, { encrypt: () => { throw new Error('SAFESTORAGE_UNAVAILABLE'); }, decrypt: fakeCipher.decrypt });
    expect(() => locked.register(session(), waitRequest(source), T0)).toThrow('secure storage is locked or missing');
    expect(store.listWatches()).toEqual([]);
  });

  it('can start again after this computer loses the key to what it saved, once every folder is removed', () => {
    const folder = { provider: 'graph' as const, connectorId: 'c1', accountKey: 'a1', mailboxAddress: 'me@example.test', folderId: 'inbox', label: 'Mail: Inbox' };
    const old = store.addSource(folder, T0);
    const after = openStore(db, otherCipher);
    expect(() => after.addSource({ ...folder, folderId: 'other' }, T0)).toThrow(/remove every folder here/);
    for (const { scopeRef } of after.listSources()) after.removeSource(scopeRef);
    const added = after.addSource(folder, T0);
    expect(added).not.toBe(old);
    expect(openStore(db, otherCipher).addSource(folder, T0)).toBe(added);
  });

  describe('when records of a handled email have been deleted', () => {
    const DAY = 24 * 60 * MINUTE;
    const to = { recipients: ['support@example.test'], from: 'ann@customer.test' };
    const handledThenForgotten = (after: number) => {
      store.register(operator, projectRequest(source), T0);
      readPage(store, source, [mail({ ...to, key: 'first' })], T0 + 2 * MINUTE);
      db.exec(`UPDATE mail_deliveries SET state = 'completed'`);
      readPage(store, source, [], T0 + after - MINUTE);
      store.trim(T0 + after);
      expect(deliveries()).toEqual([]);
    };

    it('asks a person when it is moved back into the folder, instead of starting its job again', () => {
      handledThenForgotten(SETTLED_RETENTION_MS + DAY);
      readPage(store, source, [mail({ ...to, key: 'moved-back', internetMessageId: '<first@ci.example.test>' })], T0 + SETTLED_RETENTION_MS + DAY + MINUTE);
      expect(deliveries()).toMatchObject([{ state: 'review', reason: 'arrived-long-ago' }]);
    });

    it('knows the same message for longer, and asks a person once that is forgotten too', () => {
      handledThenForgotten(SETTLED_RETENTION_MS + DAY);
      readPage(store, source, [mail({ ...to, key: 'first' })], T0 + SETTLED_RETENTION_MS + DAY + MINUTE);
      expect(deliveries()).toEqual([]);
      store.trim(T0 + SEEN_RETENTION_MS + DAY);
      readPage(store, source, [mail({ ...to, key: 'first' })], T0 + SEEN_RETENTION_MS + DAY + MINUTE);
      expect(deliveries()).toMatchObject([{ state: 'review', reason: 'arrived-long-ago' }]);
    });

    it('still starts jobs for old mail that came while Harness was off for a long time', () => {
      store.register(operator, projectRequest(source), T0);
      readPage(store, source, [], T0 + MINUTE);
      const back = T0 + SETTLED_RETENTION_MS + 10 * DAY;
      readPage(store, source, [mail({ ...to, key: 'one', receivedAt: T0 + DAY })], back, { complete: false });
      readPage(store, source, [mail({ ...to, key: 'two', receivedAt: T0 + 2 * DAY, conversationId: 'another' })], back + 1_000);
      expect(deliveries().map((row) => row.state)).toEqual(['pending', 'pending']);
    });
  });

  it('stops moving on when too much is waiting, and forgets only what is settled', () => {
    const watch = store.register(operator, projectRequest(source), T0);
    readPage(store, source, [mail({ recipients: ['support@example.test'] })], T0 + 2 * MINUTE);
    db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${MAX_UNSETTLED_DELIVERIES})
      INSERT INTO mail_deliveries (id, watch_id, message_fp, purpose, state, due_at, created_at, updated_at)
      SELECT 'filler-' || i, '${watch.watchId}', 'fp-' || i, 'support', 'pending', 0, 0, 0 FROM n`);
    const before = position();
    expect(() => readPage(store, source, [mail({ key: 'next' })], T0 + 3 * MINUTE)).toThrow(MailQueueFullError);
    expect(position()).toEqual(before);
    db.exec(`UPDATE mail_deliveries SET state = 'completed' WHERE id LIKE 'filler-%'`);
    store.trim(T0 + SEEN_RETENTION_MS + 3 * MINUTE);
    expect(deliveries()).toHaveLength(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM mail_seen').get()).toEqual({ n: 0 });
  });

  it('adds its tables to an existing database', () => {
    const old = template.open();
    old.exec(MAIL_WATCH_MIGRATION.down!);
    old.prepare('DELETE FROM _migrations WHERE name = ?').run(MAIL_WATCH_MIGRATION.name);
    buildMailWatchTemplate(old);
    expect(openStore(old).listSources()).toEqual([]);
    old.close();
  });

  describe('mail that nobody should lose', () => {
    const gap = () => store.getSource(source)!.gap_at;
    const states = () => deliveries().map(({ state, reason, purpose }) => ({ state, reason, purpose }));
    const support = (key: string, receivedAt = T0 + MINUTE) => mail({ key, receivedAt, from: 'ann@customer.test', recipients: ['support@example.test'], conversationId: 'same' });

    it('starts nothing from an email that came before the folder was turned on, even when a session looks back past it', () => {
      const trial = addLiveSource(store, 'comtech', 'trial');
      store.register(operator, projectRequest(trial), T0);
      readPage(store, trial, [], T0 + 1_000);
      store.setMode(trial, 'live', T0 + 10 * MINUTE);
      store.register(session(), waitRequest(trial, { lookBackSeconds: 600 }), T0 + 10 * MINUTE);
      readPage(store, trial, [support('early', T0 + 5 * MINUTE), support('later', T0 + 11 * MINUTE)], T0 + 12 * MINUTE);
      expect(states()).toEqual([{ state: 'pending', reason: null, purpose: 'support' }]);
    });

    it('sends an email found for a session to a person when that session closes first', () => {
      const wait = store.register(session(), waitRequest(source), T0);
      readPage(store, source, [mail()], T0 + 2 * MINUTE);
      store.cancelOwnedBy('thread-1', 'session-ended', T0 + 3 * MINUTE);
      expect(store.receipt(wait.watchId)).toMatchObject({ state: 'cancelled', end: 'session-ended' });
      expect(states()).toEqual([{ state: 'review', reason: 'recipient-gone', purpose: 'build' }]);
    });

    it('still drops the email when the session itself gave the wait up', () => {
      const wait = store.register(session(), waitRequest(source), T0);
      readPage(store, source, [mail()], T0 + 2 * MINUTE);
      store.cancelWatch(wait.watchId, T0 + 3 * MINUTE);
      expect(states()).toEqual([{ state: 'cancelled', reason: null, purpose: 'build' }]);
    });

    it('asks a person about emails a rule still held when its last day passed', () => {
      store.register(operator, projectRequest(source, { expiresAt: T0 + 10 * MINUTE }), T0);
      readPage(store, source, [support('a')], T0 + 2 * MINUTE);
      readPage(store, source, [], T0 + 11 * MINUTE);
      expect(store.expireDue(T0 + 11 * MINUTE)).toBe(1);
      expect(states()).toEqual([{ state: 'review', reason: 'rule-ended', purpose: 'support' }]);
      expect(store.expireDue(T0 + 12 * MINUTE)).toBe(0);
    });

    it('keeps a collecting rule\'s emails for the next review when its last day passes', () => {
      store.register(operator, projectRequest(source, { route: 'digest', purpose: 'digest', groupingSeconds: undefined, expiresAt: T0 + 10 * MINUTE }), T0);
      readPage(store, source, [support('a')], T0 + 2 * MINUTE);
      readPage(store, source, [], T0 + 11 * MINUTE);
      expect(store.expireDue(T0 + 11 * MINUTE)).toBe(1);
      expect(states()).toEqual([{ state: 'pending', reason: null, purpose: 'digest' }]);
    });

    it('keeps a rule past its last day until its folder has been read that far, and gives it only what came in time', () => {
      const rule = store.register(operator, projectRequest(source, { expiresAt: T0 + 10 * MINUTE }), T0);
      readPage(store, source, [], T0 + MINUTE);
      const back = T0 + 30 * 24 * 60 * MINUTE;
      expect(store.expireDue(back)).toBe(0);
      // Nothing is due by the clock, so the timer can rest until the folder's next read.
      expect(store.nextDeadline(back)).toBeNull();
      expect(store.uncheckedDeadline(source, back)).toBe(T0 + 10 * MINUTE);
      readPage(store, source, [support('in-time', T0 + 9 * MINUTE), support('too-late', T0 + 11 * MINUTE)], back);
      expect(store.uncheckedDeadline(source, back)).toBeNull();
      expect(store.expireDue(back)).toBe(1);
      expect(states()).toEqual([{ state: 'review', reason: 'rule-ended', purpose: 'support' }]);
      expect(store.receipt(rule.watchId)?.state).toBe('expired');
    });

    it('ends a rule on its last day at once when its folder is off, because nothing more will be read', () => {
      store.register(operator, projectRequest(source, { expiresAt: T0 + 10 * MINUTE }), T0);
      store.setMode(source, 'off', T0 + MINUTE);
      expect(store.expireDue(T0 + 11 * MINUTE)).toBe(1);
    });

    describe('when the same email is in two folders', () => {
      const other = (mode: 'live' | 'trial') => {
        const id = store.addSource({ provider: 'graph', connectorId: 'connector-dingley', accountKey: 'account-dingley', mailboxAddress: 'me@dingley.test', folderId: 'filed', label: 'Filed' }, T0);
        store.setMode(id, mode, T0);
        return id;
      };
      const copy = (key: string, extra: Parameters<typeof mail>[0] = {}) => mail({ key, internetMessageId: '<same@a.test>', ...extra });
      const toSupport = { from: 'ann@a.test', recipients: ['support@example.test'] };

      it('starts the job even though a folder on trial saw it first', () => {
        const trial = other('trial');
        store.register(operator, projectRequest(trial), T0);
        const live = store.register(operator, projectRequest(source, { requestKey: 'live-rule' }), T0);
        readPage(store, trial, [copy('filed', toSupport)], T0 + 2 * MINUTE);
        readPage(store, source, [copy('inbox', toSupport)], T0 + 3 * MINUTE);
        expect(deliveries()).toMatchObject([{ state: 'observed' }, { state: 'pending', watch_id: live.watchId }]);
      });

      it('wakes the session that waits, whoever else had the other copy', () => {
        const filed = other('live');
        store.register(operator, projectRequest(filed, { filters: { senders: ['builds@ci.example.test'] } }), T0);
        const wait = store.register(session(), waitRequest(source), T0);
        readPage(store, filed, [copy('filed')], T0 + 2 * MINUTE);
        readPage(store, source, [copy('inbox')], T0 + 3 * MINUTE);
        expect(store.receipt(wait.watchId)).toMatchObject({ state: 'matched' });
        expect(deliveries().map((row) => row.state)).toEqual(['pending', 'pending']);
      });

      it('does not give one session the same email twice', () => {
        const filed = other('live');
        store.register(session(), waitRequest(source), T0);
        readPage(store, source, [copy('inbox')], T0 + 2 * MINUTE);
        const next = store.register(session(), waitRequest(filed, { requestKey: 'next' }), T0);
        readPage(store, filed, [copy('filed')], T0 + 3 * MINUTE);
        expect(store.receipt(next.watchId)).toMatchObject({ state: 'watching' });
        expect(deliveries()).toHaveLength(1);
      });
    });

    it('looks again at emails held for the old hours when a rule\'s hours change', () => {
      const rule = store.register(operator, projectRequest(source), T0);
      readPage(store, source, [support('a')], T0 + 2 * MINUTE);
      db.prepare('UPDATE mail_deliveries SET due_at = ?').run(T0 + 600 * MINUTE);
      store.updateRule(rule.watchId, { secret: { filters: { recipients: ['support@example.test'] } }, purpose: 'support', expiresAt: null, skipWhenEmpty: false }, T0 + 5 * MINUTE);
      expect(db.prepare('SELECT due_at FROM mail_deliveries').get()).toEqual({ due_at: T0 + 5 * MINUTE });
    });

    it('gives a customer\'s case to the rule that replaced the one it began with', () => {
      const first = store.register(operator, projectRequest(source), T0);
      readPage(store, source, [support('a')], T0 + 2 * MINUTE);
      store.cancelWatch(first.watchId, T0 + 3 * MINUTE);
      const second = store.register(operator, projectRequest(source, { requestKey: 'support-rule-2' }), T0 + 3 * MINUTE);
      readPage(store, source, [support('b', T0 + 4 * MINUTE)], T0 + 5 * MINUTE);
      expect(db.prepare('SELECT watch_id FROM mail_cases').all()).toEqual([{ watch_id: second.watchId }]);
    });

    it('says that emails may have been missed, ends the waits as not known, and forgets it once James has looked', () => {
      const wait = store.register(session(), waitRequest(source), T0);
      readPage(store, source, [], T0 + 1_000);
      const late = T0 + 31 * 24 * 60 * MINUTE;
      store.beginResync(store.beginRead(source, late)!.scope, late, false);
      expect(gap()).toBe(late);
      expect(store.receipt(wait.watchId)).toMatchObject({ state: 'expired', end: 'incomplete-check' });
      expect(states()).toEqual([{ state: 'pending', reason: null, purpose: 'timeout' }]);
      store.clearGap(source);
      expect(gap()).toBeNull();
    });

    it('does the same when a folder holds more than can be read, and keeps the first time', () => {
      const wait = store.register(session(), waitRequest(source), T0);
      readPage(store, source, [], T0 + 1_000, { truncated: true });
      expect(gap()).toBe(T0 + 1_000);
      expect(store.receipt(wait.watchId)!.end).toBe('incomplete-check');
      store.register(session('thread-2'), waitRequest(source), T0 + 2_000);
      readPage(store, source, [], T0 + 3_000, { truncated: true });
      expect(gap()).toBe(T0 + 1_000);
    });

    it('says nothing about a gap after an ordinary change of place', () => {
      store.register(session(), waitRequest(source), T0);
      readPage(store, source, [], T0 + 1_000);
      store.beginResync(store.beginRead(source, T0 + MINUTE)!.scope, T0 + MINUTE, false);
      expect(gap()).toBeNull();
    });
  });
});

describe('MailWatchRequestSchema', () => {
  const valid = waitRequest('scope-1');
  it.each([
    ['an unknown field', { ...valid, prompt: 'do this' }],
    ['no narrowing at all', { ...valid, purpose: 'reply', filters: {} }],
    ['a build without its reference', { ...valid, filters: { senders: ['a@b.test'] } }],
    ['a wait without an end', { ...valid, expiresAt: undefined }],
    ['a project rule without a job', { ...valid, route: 'project' }],
    ['looking back without a reference', { ...valid, purpose: 'reply', filters: { senders: ['a@b.test'] }, lookBackSeconds: 60 }],
    ['a pattern in place of a reference', { ...valid, filters: { reference: 'web-.*' } }],
  ])('refuses %s', (_name, request) => { expect(MailWatchRequestSchema.safeParse(request).success).toBe(false); });
  it('accepts an exact wait', () => { expect(MailWatchRequestSchema.safeParse(valid).success).toBe(true); });
});
