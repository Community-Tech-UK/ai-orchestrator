import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MailEnvelope } from '../../shared/types/mail-watch.types';
import type { SqliteDriver } from '../db/sqlite-driver';
import { useSqliteTemplate } from '../db/sqlite-template.test-helpers';
import { MailWatchRuntime } from '../mail-watch/mail-watch-runtime';
import type { MailWatchStore } from '../mail-watch/mail-watch-store';
import {
  addLiveSource, buildMailWatchTemplate, fakeCipher, mail, MINUTE, openStore, operator, projectRequest, session, T0, waitRequest,
} from '../mail-watch/mail-watch.test-helpers';
import {
  CredentialAuthorizationService, InMemoryCredentialAuthorizationStore, type CredentialAuthorization,
} from './browser-credential-authorization-store';
import { BrowserEmailCodeReader, senderMatchesDomains, type MailboxMessage, type MailboxReader, type MailboxSearchCriteria } from './browser-email-code-reader';
import { BrowserEmailWaits, SIGN_IN_GRACE_MS, SIGN_IN_WAIT_MS } from './browser-email-wait';
import { fillCredentialOperation, type FillOperationDeps } from './browser-form-fill-operations';
import { BrowserGatewayResultRecorder } from './browser-gateway-result';

const logged = vi.hoisted(() => vi.fn());
vi.mock('../logging/logger', () => ({ getLogger: () => ({ debug: logged, error: logged, info: logged, warn: logged }) }));

const template = useSqliteTemplate(buildMailWatchTemplate);
const SITE = 'https://portal.site.test';
const SENDER = 'no-reply@site.test';
/** Letters and digits, so nothing else in a record can match it by accident. */
const CODE = 'FAKE0000';
const OTHER_CODE = 'FAKE1111';
const SUBJECT = `Hello from the portal: code ${CODE}`;
const AGENT = 'agent@example.test';
const TENDERS = 'tenders@example.test';
const SECOND = 1_000;

interface Tab { page: string; frame: string; instanceId: string; targetId: string; item: string }

/** The real fill, waits, code reader, approvals and mail watcher. Only the browser, the mailbox and the clock are invented. */
describe('sign-ins waiting for an emailed code', () => {
  let db: SqliteDriver;
  let store: MailWatchStore;
  let watcher: MailWatchRuntime;
  let waits: BrowserEmailWaits;
  let approvals: CredentialAuthorizationService;
  let inbox: (MailEnvelope & { mailbox: string; body: string })[];
  let typed: string[];
  let audit: unknown[];
  let results: unknown[];
  let handedOver: ReturnType<typeof vi.fn>;
  let folder: Record<string, string>;
  let mailboxDown: boolean;
  let looks: MailboxSearchCriteria[];

  const mailbox: MailboxReader = {
    search: async (criteria): Promise<MailboxMessage[]> => {
      looks.push(criteria);
      return inbox
        .filter((row) => (criteria.mailboxes ?? [AGENT, TENDERS]).includes(row.mailbox) && row.receivedAt! >= criteria.sinceMs
          && senderMatchesDomains(row.from!, criteria.senderDomains))
        .map((row) => ({ id: row.key, from: row.from!, subject: row.subject!, textBody: row.body, receivedAt: row.receivedAt! }));
    },
  };

  const tab = (overrides: Partial<Tab> = {}): Tab => ({
    page: `${SITE}/verify`, frame: SITE, instanceId: 'session-one', targetId: 'tab-one', item: 'login-one', ...overrides,
  });

  const fill = async (on: Tab, kinds: ('username' | 'password' | 'email_code')[], extra: Partial<FillOperationDeps> = {}, loginName = AGENT) => {
    const recorder = new BrowserGatewayResultRecorder({ record: (entry) => { audit.push(entry); return { id: 'audit' } as never; } });
    const result = await fillCredentialOperation({
      result: (input) => recorder.record(input),
      hasExistingTab: () => false,
      resolveCredentialComputerId: () => 'computer-one',
      type: vi.fn(), select: vi.fn(), click: vi.fn(), readControl: vi.fn(), httpAuthNavigate: vi.fn(),
      resolveFieldFrameOrigin: async () => on.frame,
      refreshTargetOrigin: async () => new URL(on.page).origin,
      readTargetUrl: async () => on.page,
      driverType: async (_profile, _target, selector, value, _origin, _protection, beforeDispatch) => {
        beforeDispatch?.();
        if (selector === '#email_code') typed.push(value);
      },
      credentialVault: {
        getSecretForFill: async ({ kind }: { kind: string }) => (kind === 'username' ? loginName : 'NOT-A-PASSWORD'),
      } as unknown as FillOperationDeps['credentialVault'],
      credentialAuthorizations: approvals,
      emailCodeReader: new BrowserEmailCodeReader({ reader: mailbox }),
      emailWaits: waits,
      ...extra,
    }, {
      instanceId: on.instanceId, provider: 'claude', profileId: 'profile-one', targetId: on.targetId, vaultItemRef: on.item,
      fields: kinds.map((kind) => ({ selector: `#${kind}`, kind })),
    });
    results.push(result);
    return result;
  };
  const signIn = async (on: Tab, loginName = AGENT) => {
    expect(await fill({ ...on, page: `${SITE}/login` }, ['username', 'password'], {}, loginName)).toMatchObject({ outcome: 'succeeded' });
  };
  const fillCode = (on: Tab, extra?: Partial<FillOperationDeps>) => fill(on, ['email_code'], extra);

  const arrive = (overrides: Partial<MailEnvelope & { mailbox: string; body: string }> = {}) => {
    inbox.push({
      ...mail({ key: `code-mail-${inbox.length}`, from: SENDER, subject: SUBJECT, receivedAt: Date.now() }), mailbox: AGENT, body: '', ...overrides,
    });
  };
  const approve = (overrides: Partial<CredentialAuthorization> = {}, id = 'approval-one') => approvals.create({
    profileId: 'profile-one', allowedOrigins: [{ scheme: 'https', hostPattern: 'portal.site.test', includeSubdomains: false }],
    purposes: ['login', 'email_code'], vaultFolder: 'folder', expiresAt: T0 + 24 * 60 * MINUTE, ...overrides,
  }, id);
  const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const connect = () => waits.connectWatcher({ foldersOf: (address) => (folder[address] ? [folder[address]] : []), wake: () => watcher.wake() });
  /** Messages handed to a rule. A rule that ran out of time also leaves a row, without a message. */
  const deliveries = () => db.prepare("SELECT * FROM mail_deliveries WHERE purpose != 'timeout'").all();
  /** James, about a session's wait, and the daily review are told that something was kept back, with nothing that leads to it. */
  const expectKeptOut = (told: object[] = [{ purpose: 'reply', state: 'review' }, { purpose: 'digest', state: 'pending' }]) =>
    expect(deliveries()).toMatchObject(told.map((row) => ({ ...row, reason: 'possible-sign-in-code', message_enc: null, copy_fp: null, case_fp: null })));
  /** Rules that would take any mail from the site, and one that takes the whole folder. */
  const addOrdinaryRules = (scopeRef = folder[AGENT]) => {
    store.register(session(), waitRequest(scopeRef, { purpose: 'reply', filters: { senders: [SENDER] } }), Date.now());
    store.register(operator, projectRequest(scopeRef, { filters: { senders: [SENDER] } }), Date.now());
    store.register(operator, projectRequest(scopeRef, { requestKey: 'daily', route: 'digest', purpose: 'digest', filters: { senderDomains: ['site.test'] } }), Date.now());
  };

  /** Everything saved, unsealed, plus everything an agent, a log or the audit trail was given. */
  const everythingRecorded = (): string => {
    const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'mail\\_%' ESCAPE '\\'`).all<{ name: string }>();
    expect(tables.length).toBeGreaterThan(5);
    const saved = JSON.stringify(tables.map(({ name }) => db.prepare(`SELECT * FROM ${name}`).all()))
      .replace(/sealed:[A-Za-z0-9+/=]*/g, (sealed) => fakeCipher.decrypt(sealed));
    return [saved, JSON.stringify([results, audit, logged.mock.calls, handedOver.mock.calls, waits.signInScopes()])].join('\n');
  };
  const expectNothingLeaked = () => {
    const recorded = everythingRecorded();
    for (const secret of [CODE, OTHER_CODE, SUBJECT, 'Hello from the portal', 'code-mail-']) expect(recorded).not.toContain(secret);
  };

  beforeEach(() => {
    vi.useFakeTimers({ now: T0 });
    db = template.open();
    store = openStore(db);
    folder = { [AGENT]: addLiveSource(store, 'agent'), [TENDERS]: addLiveSource(store, 'tenders') };
    inbox = []; typed = []; audit = []; results = []; looks = [];
    mailboxDown = false;
    logged.mockReset();
    handedOver = vi.fn(async () => null);
    approvals = new CredentialAuthorizationService(new InMemoryCredentialAuthorizationStore());
    approve();
    waits = new BrowserEmailWaits(() => Date.now(), T0 - 24 * 60 * MINUTE);
    waits.setMailboxes([AGENT, TENDERS]);
    watcher = new MailWatchRuntime({
      store, isPaused: () => false, deliver: handedOver as unknown as (now: number) => Promise<number | null>,
      claimForSignIn: waits.claimForSignIn, signInScopes: waits.signInScopes,
      sources: { graph: {
        readPage: async (scope, position) => {
          if (mailboxDown) throw new Error('no connection');
          const all = inbox.filter((row) => folder[row.mailbox] === scope.scopeRef);
          return { rows: all.slice(typeof position['seen'] === 'number' ? position['seen'] : 0), next: { seen: all.length }, complete: true };
        },
        readOne: async () => null,
      } },
    });
    connect();
    watcher.start();
  });
  afterEach(async () => { await watcher.stop(); db.close(); vi.useRealTimers(); });

  it('fills a code that arrives while the call waits, and leaves no trace of it anywhere', async () => {
    addOrdinaryRules();
    await signIn(tab());
    await later(5 * SECOND);
    const filling = fillCode(tab());
    await later(8 * SECOND);
    expect(typed).toEqual([]);
    arrive();
    await later(6 * SECOND);

    expect(await filling).toMatchObject({ decision: 'allowed', outcome: 'succeeded', data: { filled: 1 } });
    expect(typed).toEqual([CODE]);
    expectKeptOut();
    expectNothingLeaked();
  });

  it('tells nobody about the code itself when its subject says what it is', async () => {
    addOrdinaryRules();
    await signIn(tab());
    const filling = fillCode(tab());
    await later(5 * SECOND);
    arrive({ subject: `Your verification code is ${CODE}` });
    await later(MINUTE);
    expect(await filling).toMatchObject({ decision: 'allowed', outcome: 'succeeded' });
    expect(deliveries()).toEqual([]);
    expectNothingLeaked();
  });

  it('would have handed that same message to ordinary rules without a sign-in, so the check above means something', async () => {
    addOrdinaryRules();
    await later(SECOND);
    arrive({ subject: 'An ordinary update' });
    await later(MINUTE + SECOND);
    expect(deliveries().length).toBeGreaterThan(0);
    // Subjects are never saved, so the unsealed message id is what shows that the search finds things.
    expect(everythingRecorded()).toContain('code-mail-0');
  });

  it('checks only the sign-in\'s own mailbox quickly, for two minutes at most', async () => {
    addOrdinaryRules(folder[TENDERS]);
    await signIn(tab());
    expect(waits.signInScopes()).toEqual([]);
    const filling = fillCode(tab());
    await later(SECOND);
    expect(waits.signInScopes()).toEqual([folder[AGENT]]);
    await later(MINUTE);
    expect(await filling).toMatchObject({ outcome: 'failed', reason: 'vault_resolve:email_code_no_matching_message' });
    expect(store.getSource(folder[AGENT])!.last_attempt_at).toBeGreaterThan(Date.now() - 6 * SECOND);
    await later(2 * MINUTE);
    expect(waits.signInScopes()).toEqual([]);
  });

  it('keeps code mail out of every ordinary use after the sign-in is over, however late the folder is read', async () => {
    addOrdinaryRules();
    await signIn(tab());
    waits.endSession('session-one');
    arrive({ receivedAt: Date.now() + 9 * MINUTE });
    arrive({ from: 'someone@other.test', subject: 'Your sign-in code', receivedAt: Date.now() + 9 * MINUTE });
    mailboxDown = true;
    await later(3 * 60 * MINUTE);
    mailboxDown = false;
    watcher.wake({ retryNow: true });
    await later(16 * MINUTE);
    expectKeptOut([{ purpose: 'digest', state: 'pending' }]); // The session's wait ended while the mailbox was down.
    expectNothingLeaked();

    arrive({ subject: 'An ordinary update', receivedAt: T0 + 10 * MINUTE + SIGN_IN_GRACE_MS });
    await later(2 * MINUTE);
    expect(deliveries().length).toBeGreaterThan(0);
  });

  it('keeps code mail from a wait that asked to look back', async () => {
    await signIn(tab());
    arrive();
    await later(SECOND);
    store.register(session(), waitRequest(folder[AGENT], { purpose: 'reply', filters: { senders: [SENDER] }, lookBackSeconds: 600 }), Date.now());
    watcher.wake();
    await later(2 * MINUTE);
    expectKeptOut([{ purpose: 'reply', state: 'review' }]);
  });

  it('leaves other mailboxes, and mail nobody approved codes for, to the ordinary rules', async () => {
    addOrdinaryRules(folder[TENDERS]);
    await signIn(tab());
    arrive({ mailbox: TENDERS, subject: 'An ordinary update' });
    await later(MINUTE + SECOND);
    expect(deliveries().length).toBeGreaterThan(0);

    approvals.revoke('approval-one');
    approve({ purposes: ['login'] }, 'login-only');
    waits = new BrowserEmailWaits(() => Date.now(), T0 - MINUTE);
    waits.setMailboxes([AGENT]);
    connect();
    await signIn(tab());
    expect(waits.claimForSignIn(mail({ from: SENDER, receivedAt: Date.now() }), store.beginRead(folder[AGENT], Date.now(), true)!.scope)).toBe(false);
  });

  it('never uses a code from another mailbox, another sender or before the sign-in', async () => {
    arrive({ receivedAt: Date.now() - SECOND });
    arrive({ mailbox: TENDERS, receivedAt: Date.now() + SECOND });
    arrive({ from: 'no-reply@other.test', receivedAt: Date.now() + SECOND });
    await signIn(tab());
    const filling = fillCode(tab());
    await later(MINUTE);
    expect(await filling).toMatchObject({ outcome: 'failed', reason: 'vault_resolve:email_code_no_matching_message' });
    expect(looks.every((look) => look.mailboxes?.length === 1 && look.mailboxes[0] === AGENT)).toBe(true);
    expect(typed).toEqual([]);
  });

  it('refuses two codes, a resend included, and then accepts only a fresh one', async () => {
    await signIn(tab());
    arrive();
    arrive({ subject: `Your code is ${OTHER_CODE}` });
    const refused = await fillCode(tab());
    expect(refused).toMatchObject({ outcome: 'failed', reason: expect.stringMatching(/^vault_resolve:email_code_several_messages\. .*Ask the site to send a new code/) });
    await later(5 * SECOND);
    arrive({ subject: `Your code is ${OTHER_CODE}` });
    expect(await fillCode(tab())).toMatchObject({ outcome: 'succeeded' });
    expect(typed).toEqual([OTHER_CODE]);
    expectNothingLeaked();
  });

  it('uses a code once', async () => {
    await signIn(tab());
    arrive();
    expect(await fillCode(tab())).toMatchObject({ outcome: 'succeeded' });
    await later(2 * SECOND);
    const again = fillCode(tab());
    await later(MINUTE);
    expect(await again).toMatchObject({ outcome: 'failed' });
    expect(typed).toEqual([CODE]);
  });

  it('lets only one of two calls for the same sign-in type the code', async () => {
    await signIn(tab());
    arrive();
    const both = await Promise.all([fillCode(tab()), fillCode(tab())]);
    expect(both.filter(({ outcome }) => outcome === 'succeeded').length).toBeLessThanOrEqual(1);
    expect(typed.length).toBeLessThanOrEqual(1);
  });

  it('refuses both of two sign-ins that expect mail from one site in one mailbox', async () => {
    const other = tab({ instanceId: 'session-two', targetId: 'tab-two' });
    await signIn(tab());
    await signIn(other);
    arrive();
    expect((await fillCode(tab())).reason).toContain('email_code_two_sign_ins');
    await later(2 * SECOND);
    const second = fillCode(other);
    await later(MINUTE);
    expect(await second).toMatchObject({ outcome: 'failed' });
    expect(typed).toEqual([]);
  });

  it('refuses when a second sign-in starts while the first is still waiting', async () => {
    await signIn(tab());
    const filling = fillCode(tab());
    await later(5 * SECOND);
    await signIn(tab({ instanceId: 'session-two', targetId: 'tab-two' }));
    arrive();
    await later(MINUTE);
    expect((await filling).reason).toContain('email_code_two_sign_ins');
    expect(typed).toEqual([]);
  });

  it('allows two sign-ins at once when each has its own mailbox', async () => {
    const other = tab({ instanceId: 'session-two', targetId: 'tab-two' });
    await signIn(tab());
    await signIn(other, TENDERS);
    arrive();
    arrive({ mailbox: TENDERS, subject: `Your code is ${OTHER_CODE}` });
    expect(await fillCode(other)).toMatchObject({ outcome: 'succeeded' });
    expect(await fillCode(tab())).toMatchObject({ outcome: 'succeeded' });
    expect(typed).toEqual([OTHER_CODE, CODE]);
  });

  it.each([
    ['the page moved on', { page: `${SITE}/account` }],
    ['the code box is now in another site\'s frame', { frame: 'https://frames.other.test' }],
    ['the tab went to another site', { page: 'https://elsewhere.test/verify' }],
  ])('refuses when %s while waiting', async (_name, change) => {
    await signIn(tab());
    const on = tab();
    const filling = fillCode(on);
    await later(5 * SECOND);
    Object.assign(on, change);
    arrive();
    await later(MINUTE);
    expect(await filling).toMatchObject({ decision: 'denied' });
    expect(typed).toEqual([]);

    // The same message stays unusable once the page is back.
    const again = fillCode(tab());
    await later(MINUTE);
    expect(await again).toMatchObject({ outcome: 'failed' });
    expect(typed).toEqual([]);
  });

  it('refuses a different tab, session or saved login than the one that signed in', async () => {
    await signIn(tab());
    arrive();
    expect((await fillCode(tab({ instanceId: 'session-two' }))).reason).toContain('email_code_sign_in_changed');
    await signIn(tab());
    expect((await fillCode(tab({ item: 'login-two' }))).reason).toContain('email_code_sign_in_changed');
    await signIn(tab());
    arrive();
    expect((await fillCode(tab({ targetId: 'tab-two' }))).reason).toContain('email_code_two_sign_ins');
    expect(typed).toEqual([]);
  });

  it('refuses when the approval is withdrawn while waiting, and still keeps the mail out', async () => {
    addOrdinaryRules();
    await signIn(tab());
    const filling = fillCode(tab());
    await later(5 * SECOND);
    approvals.revoke('approval-one');
    arrive();
    await later(MINUTE);
    expect((await filling).reason).toContain('email_code_sign_in_ended');
    expect(typed).toEqual([]);
    expectKeptOut();
  });

  it('refuses when the approval goes, or the session ends, at the last moment before typing', async () => {
    for (const stop of [() => approvals.revoke('approval-one'), () => { approve({}, 'approval-two'); waits.endSession('session-one'); }]) {
      await signIn(tab()).catch(() => undefined);
      arrive();
      const result = await fillCode(tab(), {
        driverType: async (_profile, _target, _selector, value, _origin, _protection, beforeDispatch) => { stop(); beforeDispatch?.(); typed.push(value); },
      });
      expect(result).toMatchObject({ decision: 'denied' });
    }
    expect(typed).toEqual([]);
  });

  it('stops waiting when the session ends', async () => {
    await signIn(tab());
    const filling = fillCode(tab());
    await later(5 * SECOND);
    waits.endSession('session-one');
    await later(1);
    expect((await filling).reason).toContain('email_code_sign_in_ended');
  });

  it('needs a fresh code once the time allowed has passed', async () => {
    await signIn(tab());
    await later(MINUTE);
    arrive();
    await later(SIGN_IN_WAIT_MS);
    const filling = fillCode(tab());
    await later(MINUTE);
    expect(await filling).toMatchObject({ outcome: 'failed' });
    expect(typed).toEqual([]);
  });

  it('needs a fresh code after a restart', async () => {
    await signIn(tab());
    arrive();
    await later(5 * SECOND);
    waits = new BrowserEmailWaits(() => Date.now(), Date.now());
    waits.setMailboxes([AGENT, TENDERS]);
    const filling = fillCode(tab());
    await later(MINUTE);
    expect(await filling).toMatchObject({ outcome: 'failed' });
    arrive({ subject: `Your code is ${OTHER_CODE}` });
    expect(await fillCode(tab())).toMatchObject({ outcome: 'succeeded' });
    expect(typed).toEqual([OTHER_CODE]);
  });

  describe('without the central watcher', () => {
    beforeEach(() => waits.connectWatcher(null));

    it('fills a unique code and answers at once when there is none yet', async () => {
      await signIn(tab());
      expect(await fillCode(tab())).toMatchObject({ reason: 'vault_resolve:email_code_no_matching_message' });
      arrive();
      expect(await fillCode(tab())).toMatchObject({ outcome: 'succeeded' });
      expect(typed).toEqual([CODE]);
    });

    it('looks in every mailbox when the login names none, and refuses if two have a code', async () => {
      arrive({ mailbox: TENDERS });
      expect(await fillCode(tab())).toMatchObject({ outcome: 'succeeded' });
      await later(5 * SECOND);
      arrive();
      arrive({ mailbox: TENDERS });
      expect((await fillCode(tab())).reason).toContain('email_code_several_messages');
      expect(typed).toEqual([CODE]);
    });
  });

  it('still says there is no code yet when email watching can\'t read what it saved', async () => {
    waits.connectWatcher({ foldersOf: () => { throw new Error('locked'); }, wake: () => undefined });
    await signIn(tab());
    expect(await fillCode(tab())).toMatchObject({ reason: 'vault_resolve:email_code_no_matching_message' });
    arrive();
    expect(await fillCode(tab())).toMatchObject({ outcome: 'succeeded' });
  });

  it('still answers when the watcher has stopped reading, by looking for itself', async () => {
    mailboxDown = true;
    await signIn(tab());
    const filling = fillCode(tab());
    await later(5 * SECOND);
    arrive();
    await later(MINUTE);
    expect(await filling).toMatchObject({ outcome: 'succeeded' });
    expect(typed).toEqual([CODE]);
  });
});
