import { describe, expect, it } from 'vitest';
import type { MailEnvelope } from '../../shared/types/mail-watch.types';
import { buildOutcomeOf, looksLikeSignInMessage, nextOpenTime, routeEnvelope, type MailRule } from './mail-matcher';

const T = Date.UTC(2027, 0, 11, 10, 0);

function envelope(overrides: Partial<MailEnvelope> = {}): MailEnvelope {
  return {
    key: 'message-1', change: 'arrival', receivedAt: T + 60_000, from: 'builds@ci.example.test',
    recipients: ['me@example.test'], subject: 'Build web-4821 failed', internetMessageId: '<1@ci.example.test>',
    conversationId: 'conversation-1', isDraft: false, ...overrides,
  };
}

function rule(overrides: Partial<MailRule> = {}): MailRule {
  return {
    watchId: 'watch-1', route: 'wait', purpose: 'build', ownerKey: 'thread-1', jobId: null,
    filters: { senders: ['builds@ci.example.test'], reference: 'web-4821' }, startsAt: T, expiresAt: T + 3_600_000,
    createdAt: T, ...overrides,
  };
}
const project = (overrides: Partial<MailRule> = {}) => rule({
  watchId: 'project-1', route: 'project', purpose: 'support', ownerKey: 'operator', jobId: 'job-1', expiresAt: null,
  filters: { recipients: ['support@example.test'] }, ...overrides,
});
const digest = (overrides: Partial<MailRule> = {}) => rule({
  watchId: 'digest-1', route: 'digest', purpose: 'digest', ownerKey: 'operator', jobId: 'daily', expiresAt: null, filters: {}, ...overrides,
});
const support = (overrides: Partial<MailEnvelope> = {}) => envelope({
  from: 'ann@customer.test', recipients: ['support@example.test'], subject: 'Printer trouble', ...overrides,
});

describe('routeEnvelope', () => {
  it('matches only the exact build reference', () => {
    expect(routeEnvelope(envelope(), [rule()]).winner?.watchId).toBe('watch-1');
    for (const subject of ['Build web-48210 failed', 'Build web-4821-retry failed', 'Build xweb-4821 failed', 'Build main failed']) {
      expect(routeEnvelope(envelope({ subject }), [rule()])).toEqual({ digests: [], waits: [] });
    }
  });

  it('doesn\'t find a version number inside a longer one', () => {
    const version = rule({ filters: { senders: ['builds@ci.example.test'], reference: '1.2.3' } });
    expect(routeEnvelope(envelope({ subject: 'Release 1.2.3 failed' }), [version]).winner).toBeDefined();
    for (const subject of ['Release 3.1.2.3 failed', 'Release 1.2.3.4 failed']) expect(routeEnvelope(envelope({ subject }), [version]).winner).toBeUndefined();
  });

  it('needs every field of a rule to match, and matches a domain exactly', () => {
    const byDomain = rule({ filters: { senderDomains: ['ci.example.test'], recipients: ['me@example.test'], subjectPhrase: 'BUILD WEB' } });
    expect(routeEnvelope(envelope(), [byDomain]).winner).toBeDefined();
    expect(routeEnvelope(envelope({ from: 'x@evil-ci.example.test' }), [byDomain]).winner).toBeUndefined();
    expect(routeEnvelope(envelope({ from: 'x@sub.ci.example.test' }), [byDomain]).winner).toBeUndefined();
    expect(routeEnvelope(envelope({ recipients: ['other@example.test'] }), [byDomain]).winner).toBeUndefined();
  });

  it('ignores mail from before the rule began or after it ended', () => {
    const anySender = rule({ purpose: 'reply', filters: { senders: ['builds@ci.example.test'] } });
    expect(routeEnvelope(envelope({ receivedAt: T - 1 }), [anySender]).winner).toBeUndefined();
    expect(routeEnvelope(envelope({ receivedAt: T + 3_600_001 }), [anySender]).winner).toBeUndefined();
    // The mail server's clock may be slightly behind; an exact reference is safe to accept.
    expect(routeEnvelope(envelope({ receivedAt: T - 20_000 }), [rule()]).winner).toBeDefined();
    expect(routeEnvelope(envelope({ receivedAt: T - 60_000 }), [rule()]).winner).toBeUndefined();
  });

  it('prefers a wait, then the project that already has the case, then a standing rule', () => {
    const wait = rule({ purpose: 'reply', filters: { senders: ['ann@customer.test'] } });
    const second = project({ watchId: 'project-2', jobId: 'job-2', filters: { recipients: ['support@example.test'], senders: ['ann@customer.test'] } });
    expect(routeEnvelope(support(), [project(), wait]).winner?.watchId).toBe('watch-1');
    expect(routeEnvelope(support(), [project(), second]).winner?.watchId).toBe('project-2');
    expect(routeEnvelope(support(), [project(), second], 'project-1').winner?.watchId).toBe('project-1');
  });

  it('sets a tie between two owners aside instead of choosing', () => {
    const other = project({ watchId: 'project-2', jobId: 'job-2' });
    const result = routeEnvelope(support(), [project(), other]);
    expect(result.winner).toBeUndefined();
    expect(result.review).toMatchObject({ reason: 'two-rules-match', rules: [{ watchId: 'project-1' }, { watchId: 'project-2' }] });
    const mine = rule({ watchId: 'watch-2', createdAt: T + 1 });
    expect(routeEnvelope(envelope(), [mine, rule()]).winner?.watchId).toBe('watch-1');
    expect(routeEnvelope(envelope(), [rule({ watchId: 'watch-2', ownerKey: 'thread-2' }), rule()]).review?.reason).toBe('two-rules-match');
  });

  it('still lists a message for a daily review when another rule owns the work', () => {
    const result = routeEnvelope(support(), [project(), digest()]);
    expect(result.winner?.watchId).toBe('project-1');
    expect(result.digests.map((entry) => entry.watchId)).toEqual(['digest-1']);
  });

  it('leaves automatic replies and bounces out of project work unless a rule asks for them', () => {
    for (const message of [
      support({ subject: 'Automatic reply: Printer trouble' }), support({ from: 'postmaster@customer.test' }),
      support({ from: 'no-reply@customer.test' }), support({ subject: 'Undeliverable: Printer trouble' }),
    ]) {
      expect(routeEnvelope(message, [project()]).winner).toBeUndefined();
      expect(routeEnvelope(message, [project({ filters: { recipients: ['support@example.test'], includeAutomated: true } })]).winner).toBeDefined();
    }
  });

  it('asks a person when the headers a rule needs are missing', () => {
    expect(routeEnvelope(envelope({ from: null }), [rule()]).review?.reason).toBe('headers-unclear');
    expect(routeEnvelope(envelope({ from: null, subject: 'Something else' }), [rule()])).toEqual({ digests: [], waits: [] });
  });

  it('keeps possible sign-in codes out of every ordinary route', () => {
    const code = support({ subject: 'Your verification code is 000000' });
    const result = routeEnvelope(code, [project(), digest()]);
    expect(result).toMatchObject({ digests: [], review: { reason: 'possible-sign-in-code' } });
    expect(result.winner).toBeUndefined();
    // A scheduled review is told that something came, so that it can't call the folder empty.
    expect(result.keptBack).toMatchObject({ reason: 'possible-sign-in-code', rules: [{ route: 'digest' }] });
    expect(routeEnvelope(code, [digest()])).toEqual({ digests: [], waits: [], keptBack: result.keptBack });
  });

  it('keeps other mail from a site being signed in to from everyone, and asks James about it', () => {
    const wait = rule({ filters: { recipients: ['support@example.test'] } });
    const result = routeEnvelope(support(), [project(), digest(), wait], null, true);
    expect(result).toMatchObject({ digests: [], waits: [wait], keptBack: { rules: [{ route: 'digest' }] }, review: { reason: 'possible-sign-in-code', rules: [{ route: 'project' }, { route: 'wait' }] } });
    // The code itself is the browser's business, so nobody is asked or told about it.
    expect(routeEnvelope(support({ subject: 'Your verification code is 000000' }), [project(), digest(), wait], null, true)).toEqual({ digests: [], waits: [wait] });
  });

  it('tells a scheduled review about an email whose sender it could not check', () => {
    expect(routeEnvelope(support({ from: null }), [digest({ filters: { senders: ['ann@a.test'] } })])).toMatchObject({ digests: [], keptBack: { reason: 'headers-unclear' } });
  });
});

describe('message wording', () => {
  it('recognises sign-in messages without catching ordinary subjects', () => {
    for (const subject of ['Your verification code', '123456 is your login code', 'One-time passcode', 'Sign in to Example with this magic link', 'Reset your password', 'Security code: 000 000', 'Verify your email address']) {
      expect(looksLikeSignInMessage(subject), subject).toBe(true);
    }
    for (const subject of ['Build web-4821 failed', 'Interview invitation', 'Code review for ticket 4821', 'Postcode change', null]) {
      expect(looksLikeSignInMessage(subject), String(subject)).toBe(false);
    }
  });

  it('reports a build outcome only when the wording is clear', () => {
    expect(buildOutcomeOf('Build web-4821 succeeded')).toBe('succeeded');
    expect(buildOutcomeOf('Run FAILED: web-4821')).toBe('failed');
    expect(buildOutcomeOf('Build web-4821 passed after a failed attempt')).toBe('unknown');
    expect(buildOutcomeOf('Build web-4821 was not successful')).toBe('unknown');
    expect(buildOutcomeOf('Build web-4821')).toBe('unknown');
    expect(buildOutcomeOf(null)).toBe('unknown');
  });

  it.each([
    '[Build partially succeeded] web-4821', 'Build web-4821 completed with errors', 'Build web-4821 completed with 3 failures', 'Build web-4821 completed with warnings',
    'Build web-4821 passed but deploy rejected', 'web-4821 success: false', 'web-4821 completed, status unstable',
  ])('never calls a build that only partly worked a success: %s', (subject) => { expect(buildOutcomeOf(subject)).toBe('unknown'); });
});

describe('nextOpenTime', () => {
  const hours = { timezone: 'Europe/London', start: '08:00', end: '22:00' };
  it('delivers now inside the hours and at the next opening outside them', () => {
    expect(nextOpenTime(undefined, T)).toBe(T);
    expect(nextOpenTime(hours, T)).toBe(T);
    expect(nextOpenTime(hours, Date.UTC(2027, 0, 11, 23, 30))).toBe(Date.UTC(2027, 0, 12, 8, 0));
  });
  it('follows the local clock over a daylight-saving change', () => {
    // UK clocks go forward on 28 March 2027, so 08:00 local is 07:00 UTC.
    expect(nextOpenTime(hours, Date.UTC(2027, 2, 27, 22, 30))).toBe(Date.UTC(2027, 2, 28, 7, 0));
  });
});
