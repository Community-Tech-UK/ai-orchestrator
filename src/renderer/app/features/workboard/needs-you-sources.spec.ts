import { describe, expect, it } from 'vitest';
import { NEEDS_YOU_RECENCY_MS, type NeedsYouEntry } from '../../../../shared/attention/needs-you';
import { needsYouReason, requestEntries, workboardEntry } from './needs-you-sources';
import type { NeedsYouSources } from './needs-you-sources';

const now = 30 * 86400_000;
const entry = (source: NeedsYouEntry['source'], extra: Partial<NeedsYouEntry> = {}): NeedsYouEntry =>
  ({ key: `${source}:x`, source, kind: 'answer', title: 'Session title', since: 1, version: '1', instanceId: 'i', ...extra });
const empty = (): NeedsYouSources => ({ permissions: [], browsers: [], fallbacks: [], plans: [], documents: [], memories: [], sidechats: [], outstanding: [], toolLoops: [], sessionQuestions: [], automationNotes: [], mail: { faults: [], reviews: 0, reviewsSince: null } });

describe('needs-you source mapping', () => {
  it('links a grouped Plan Queue card to its exact document, encoding punctuation and Unicode', () => {
    const sources = empty();
    const sourceRef = '/repo/space & hash # question ? ü_plan.md';
    sources.plans = [
      { id: 'first', sourceRef, updatedAt: 4 },
      { id: 'second', sourceRef, updatedAt: 5 },
      { id: 'other', sourceRef: '/other/space & hash # question ? ü_plan.md', updatedAt: 6 },
    ];
    const entries = requestEntries(sources, now);
    expect(entries).toHaveLength(2);
    expect(entries[0].title).toBe('Plan Queue has 2 questions for you');
    const target = new URL(entries[0].route!, 'http://localhost');
    expect(target.pathname).toBe('/plan-queue');
    expect(target.searchParams.get('document')).toBe(sourceRef);
    expect(target.hash).toBe('');
    expect(entries[1].route).not.toBe(entries[0].route);
  });
  it('excludes old document reviews, answered questions and all 293 pre-B5 rows', () => {
    const sources = empty();
    sources.documents = [
      { id: 'old', title: 'old', status: 'pending', createdAt: now - NEEDS_YOU_RECENCY_MS - 1 },
      { id: 'fresh', title: 'fresh', status: 'pending', createdAt: now - 1 },
    ];
    sources.outstanding = Array.from({ length: 293 }, (_, index) => ({
      id: String(index), kind: 'needs-human', status: 'open', firstSeenRound: null, riskClass: null,
      userResponse: null, text: 'legacy', createdAt: 1, updatedAt: now - 17 * 86400_000, chatId: 'a',
    }));
    expect(requestEntries(sources, now).map((item) => item.key)).toEqual(['doc-review:fresh']);
  });
  it('maps deadlines, groups plan documents, excludes unread sidechats and uses B5 applied rules', () => {
    const sources = empty();
    sources.permissions = [{ id: 'p', instanceId: 'a', description: 'Allow tool', createdAt: 1, expiresAt: now + 100 }];
    sources.browsers = [{ requestId: 'b', instanceId: 'a', createdAt: 2, expiresAt: now + 200 }];
    sources.fallbacks = [{ id: 'f', slot: 'summary', createdAt: 3, expiresAt: now + 300 }];
    sources.plans = [1, 2].map((id) => ({ id: String(id), sourceRef: '/plan/foo_plan.md', updatedAt: 4 }));
    sources.memories = [{ id: 'm', title: 'Memory', status: 'pending', createdAt: 5 }];
    sources.sidechats = [{ parent: { kind: 'chat', chatId: 'c' }, parentTitle: 'Parent', needsAttention: 0, attentionSince: null },
      { parent: { kind: 'chat', chatId: 'd' }, parentTitle: 'Other', needsAttention: 1, attentionSince: 50 }];
    sources.outstanding = [{ id: 'o', kind: 'decision-applied', status: 'open', riskClass: null, firstSeenRound: 1, userResponse: null, text: 'Choice', createdAt: 6, updatedAt: 6, chatId: 'a' }];
    sources.toolLoops = [{ instanceId: 't', detector: 'repeat-no-progress', toolName: 'Bash', count: 12, detectedAt: 7, sessionName: 'Fix login' }];
    const result = requestEntries(sources, now);
    expect(result).toHaveLength(8);
    // A possibly stuck session says what is asked and what it has been doing, not just a tool name.
    expect(result.find((item) => item.source === 'tool-loop')).toMatchObject({
      title: 'Fix login seems to be repeating itself: stop it or let it continue',
      detail: 'It has run Bash 12 times in a row and got the same result each time.',
      instanceId: 't',
    });
    expect(result.find((item) => item.source === 'browser-approval')?.deadlineAt).toBe(now + 200);
    expect(result.find((item) => item.source === 'plan-queue-question')?.title).toBe('Plan Queue has 2 questions for you');
    expect(result.find((item) => item.source === 'loop-decision')?.kind).toBe('applied');
    expect(result.find((item) => item.source === 'memory-review')?.kind).toBe('check');
  });
  it('says in plain words why a session needs you', () => {
    expect(needsYouReason(entry('session'), 'Needs your OK', { kind: 'permission', toolName: 'Bash', text: 'May I?' })).toBe('Wants permission to use Bash');
    expect(needsYouReason(entry('session'), 'Needs your answer', { kind: 'question', text: 'Which council first?' })).toBe('Asked you: Which council first?');
    expect(needsYouReason(entry('session'), 'Problem — the session hit an error')).toBe('Problem — the session hit an error');
    expect(needsYouReason(entry('session'), undefined, { kind: 'permission', toolName: 'mcp__browser-gateway__browser_navigate', text: '' }))
      .toBe('Wants permission to use browser_navigate (browser-gateway)');
    expect(needsYouReason(entry('session', { kind: 'check' }), 'Problem — x', { kind: 'question', text: '  ' })).toBe('Problem — x');
    // A stopped loop is named in plain words, never by its raw label ("cap", "running").
    expect(needsYouReason(entry('loop-run', { kind: 'check', title: 'Loop title' }))).toBe('Loop stopped with a problem');
    expect(needsYouReason(entry('automation-run'))).toBe('Automation is waiting for you');
    expect(needsYouReason(entry('permission-request', { title: 'Run npm install' }))).toBe('Wants permission: Run npm install');
    expect(needsYouReason(entry('browser-approval'))).toBe('Wants your OK for a browser step');
    expect(needsYouReason(entry('loop-question', { title: 'Waiting for you', detail: 'Ship it?' }))).toBe('Asked you: Ship it?');
    // The session list shows the name beside the reason, so the reason leaves it out.
    expect(needsYouReason(entry('tool-loop', { title: 'Fix login seems to be repeating itself: stop it or let it continue' }))).toBe('Repeating itself: stop it or let it continue');
  });
  it('maps a session the watcher handed back to an answer entry that carries the session and the agent\'s question', () => {
    const sources = empty();
    sources.sessionQuestions = [{ instanceId: 'inst-1', sessionName: 'Fix login', question: 'Shall I push it?', requestCount: 4, since: 500 }];
    expect(requestEntries(sources, now)).toEqual([{
      key: 'session-question:inst-1', source: 'session-question', kind: 'answer', instanceId: 'inst-1', title: 'Fix login',
      detail: 'Asked you: Shall I push it?', since: 500, version: '4',
    }]);
  });
  it('says the session asked only when the watcher\'s quoted words are a question; a question card always asked', () => {
    const sources = empty();
    sources.sessionQuestions = [
      { instanceId: 'a', question: 'Imagino que você vai ficar em Swindon hoje à noite', requestCount: 1, since: 1 },
      { instanceId: 'b', question: '¿Lo subo a GitHub？', requestCount: 1, since: 2 },
      { instanceId: 'c', question: 'Pick a database for the new project', questionCard: true, requestCount: 1, since: 3 },
    ];
    expect(requestEntries(sources, now).map((item) => item.detail)).toEqual([
      'Ended with: Imagino que você vai ficar em Swindon hoje à noite',
      'Asked you: ¿Lo subo a GitHub？',
      'Asked you: Pick a database for the new project',
    ]);
  });
  it('shows the watcher\'s own note instead of the question when it has one, and a plain title when the session has no name', () => {
    const sources = empty();
    sources.sessionQuestions = [{ instanceId: 'inst-2', question: 'Q?', note: 'The helper agent could not tell what to do next.', requestCount: 1, since: 9 }];
    const [item] = requestEntries(sources, now);
    expect(item?.title).toBe('A session');
    expect(item?.detail).toBe('The helper agent could not tell what to do next.');
  });
  it('renews the entry when the same session is flagged again, so an earlier answer or look never covers it', () => {
    const first = empty(); first.sessionQuestions = [{ instanceId: 'i', question: 'Q', requestCount: 1, since: 1 }];
    const next = empty(); next.sessionQuestions = [{ instanceId: 'i', question: 'Q', requestCount: 2, since: 5 }];
    expect(requestEntries(first, now)[0]?.version).not.toBe(requestEntries(next, now)[0]?.version);
  });
  it('gives the question as the reason a flagged session needs you', () => {
    expect(needsYouReason(entry('session-question', { detail: 'Asked you: Shall I push it?' }))).toBe('Asked you: Shall I push it?');
    expect(needsYouReason(entry('session-question', { detail: undefined, title: 'Fix login' }))).toBe('Fix login');
  });
  it('maps each correlated Workboard source once', () => {
    for (const kind of ['instance', 'loop-run', 'automation-run', 'repo-job'] as const) {
      const item = { id: `${kind}:a`, primary: { kind }, attentionLevel: 'failed', title: 'Failure', updatedAt: 42, instanceId: 'i' };
      expect(workboardEntry(item as never)).toMatchObject({ source: kind === 'instance' ? 'session' : kind, kind: 'check', instanceId: 'i' });
    }
  });
  it('sorts a sidechat by its real onset: after an older untimed prompt, before newer, behind timed deadlines', async () => {
    const { sortNeedsYou } = await import('../../../../shared/attention/needs-you');
    const sources = empty();
    sources.permissions = [{ id: 'p', instanceId: 'a', description: 'Allow', createdAt: 900, expiresAt: now + 100 }];
    sources.sidechats = [{ parent: { kind: 'chat', chatId: 'd' }, parentTitle: 'Side', needsAttention: 1, attentionSince: 500 }];
    sources.outstanding = [100, 800].map((at) => ({ id: `q${at}`, kind: 'needs-human', status: 'open', riskClass: null, firstSeenRound: 1, userResponse: null, text: 'Q', createdAt: at, updatedAt: at, chatId: 'a' }));
    const entries = requestEntries(sources, now);
    expect(entries.find((e) => e.source === 'sidechat')?.since).toBe(500);
    expect(sortNeedsYou(entries).map((e) => (e.source === 'sidechat' ? 'sidechat' : e.key))).toEqual(['permission-request:p', 'loop-question:q100', 'sidechat', 'loop-question:q800']);
  });
  it('keeps a sidechat entry stable when its attention state is unchanged and renews it for a new episode', () => {
    const sources = empty();
    sources.sidechats = [{ parent: { kind: 'chat', chatId: 'd' }, parentTitle: 'Side', needsAttention: 1, attentionSince: 500 }];
    const first = requestEntries(sources, now)[0];
    expect(requestEntries(sources, now + 60_000)[0]).toEqual(first);
    sources.sidechats = [{ ...sources.sidechats[0], attentionSince: 900 }];
    const reopened = requestEntries(sources, now)[0];
    expect(reopened.key).toBe(first.key);
    expect(reopened.since).toBe(900);
    expect(reopened.version).not.toBe(first.version);
  });
  it('keeps untimed sidechat waits stable so older untimed prompts stay ahead while deadlines still win', async () => {
    const { sortNeedsYou } = await import('../../../../shared/attention/needs-you');
    const sources = empty();
    sources.permissions = [{ id: 'p', instanceId: 'a', description: 'Allow', createdAt: 900, expiresAt: now + 100 }];
    sources.sidechats = [{ parent: { kind: 'chat', chatId: 'd' }, parentTitle: 'Side', needsAttention: 1, attentionSince: null }];
    sources.outstanding = [{ id: 'q-old', kind: 'needs-human', status: 'open', riskClass: null, firstSeenRound: 1, userResponse: null, text: 'Q', createdAt: 100, updatedAt: 100, chatId: 'a' }];
    const firstSidechat = requestEntries(sources, now).find((entry) => entry.source === 'sidechat')!;
    const secondSidechat = requestEntries(sources, now + 60_000).find((entry) => entry.source === 'sidechat')!;
    expect(firstSidechat.since).toBe(Number.MAX_SAFE_INTEGER);
    expect(secondSidechat.since).toBe(firstSidechat.since);
    expect(sortNeedsYou(requestEntries(sources, now)).map((entry) => (entry.source === 'sidechat' ? 'sidechat' : entry.key)))
      .toEqual(['permission-request:p', 'loop-question:q-old', 'sidechat']);
  });
  it('keeps session sidechat ownership stable across node changes and reopened episodes', () => {
    const sources = empty();
    sources.sidechats = [{ parent: { kind: 'session', historyThreadId: 'thread-1', originNodeId: 'node-a' }, parentTitle: 'Session', needsAttention: 1, attentionSince: 500 }];
    const first = requestEntries(sources, now)[0];
    sources.sidechats = [{ parent: { kind: 'session', historyThreadId: 'thread-1', originNodeId: 'node-b' }, parentTitle: 'Session', needsAttention: 0, attentionSince: null }];
    expect(requestEntries(sources, now)).toEqual([]);
    sources.sidechats = [{ parent: { kind: 'session', historyThreadId: 'thread-1', originNodeId: 'node-b' }, parentTitle: 'Session', needsAttention: 1, attentionSince: 900 }];
    const reopened = requestEntries(sources, now)[0];
    expect(reopened.key).toBe(first.key);
    expect(reopened.since).toBe(900);
    expect(reopened.version).not.toBe(first.version);
  });
  it('orders two sidechat parents by their own attention onset timestamps', async () => {
    const { sortNeedsYou } = await import('../../../../shared/attention/needs-you');
    const sources = empty();
    sources.sidechats = [
      { parent: { kind: 'chat', chatId: 'newer' }, parentTitle: 'Newer', needsAttention: 1, attentionSince: 700 },
      { parent: { kind: 'chat', chatId: 'older' }, parentTitle: 'Older', needsAttention: 1, attentionSince: 400 },
    ];
    expect(sortNeedsYou(requestEntries(sources, now)).map((entry) => entry.key))
      .toEqual(['sidechat:chat:older', 'sidechat:chat:newer']);
  });
  it('lists each problem with email once, and one entry for all the emails to place, both opening the Email section', () => {
    const sources = empty();
    sources.mail = { faults: [{ id: 'folder:1', kind: 'not-checked', message: 'Work mail: Inbox hasn\'t been checked for an hour.', since: 70 }], reviews: 1, reviewsSince: 60 };
    expect(requestEntries(sources, now)).toEqual([
      { key: 'mail-fault:folder:1', source: 'mail-fault', kind: 'applied', title: 'Work mail: Inbox hasn\'t been checked for an hour.', since: 70, version: '70', route: '/automations#email' },
      { key: 'mail-review:all', source: 'mail-review', kind: 'answer', title: '1 email needs you to choose where it goes', since: 60, version: '1', route: '/automations#email' },
    ]);
  });
  it('lists each note on a scheduled job once, as an applied entry that says what the note is about', () => {
    const sources = empty();
    sources.automationNotes = [
      { id: 'n1', automationId: 'job-1', kind: 'limit-hit', text: 'Research worker reached its token limit in 3 runs in a row.', createdAt: 70 },
      { id: 'n2', automationId: 'job-2', kind: 'model-moved', text: 'Leads check was moved to Sonnet.', createdAt: 71 },
      { id: 'n3', automationId: 'job-3', kind: 'instructions-changed', text: 'Harness changed the instructions of Backups.', createdAt: 72 },
    ];
    expect(requestEntries(sources, now)).toEqual([
      { key: 'automation-note:n1', source: 'automation-note', kind: 'applied', noteKind: 'limit-hit',
        title: 'Research worker reached its token limit in 3 runs in a row.', since: 70, version: 'n1' },
      { key: 'automation-note:n2', source: 'automation-note', kind: 'applied', noteKind: 'model-moved',
        title: 'Leads check was moved to Sonnet.', since: 71, version: 'n2' },
      { key: 'automation-note:n3', source: 'automation-note', kind: 'applied', noteKind: 'instructions-changed',
        title: 'Harness changed the instructions of Backups.', since: 72, version: 'n3' },
    ]);
  });
});
