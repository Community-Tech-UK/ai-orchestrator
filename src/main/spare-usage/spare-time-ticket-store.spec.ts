import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SqliteDriver } from '../db/sqlite-driver';
import { runLoopMigrations } from '../orchestration/loop-schema';
import { SPARE_TICKET_MAX_ATTEMPTS, SPARE_TICKET_RESULT_MAX_CHARS } from './spare-usage-constants';
import { compareSpareTimeTickets, SpareTimeTicketStore, type ConfirmedSpareTimeTicket } from './spare-time-ticket-store';

let db: SqliteDriver;
let store: SpareTimeTicketStore;

function confirmed(linearId: string, over: Partial<ConfirmedSpareTimeTicket> = {}): ConfirmedSpareTimeTicket {
  return { linearId, identifier: `ORC-${linearId.replace(/\D/g, '') || '1'}`, address: `https://linear.app/x/issue/${linearId}`,
    teamId: 'team-1', projectId: 'proj-1', priority: 0, title: `Title ${linearId}`, brief: `Brief for ${linearId}`,
    hash: `hash-${linearId}`, at: 100, ...over };
}
const route = (automationId = 'auto-1', provider = 'claude', accountProfileId = 'acct-1', startedAt = 200) =>
  ({ automationId, provider, accountProfileId, startedAt });

/** Confirm a ticket and start it, so a test can begin from a running row. */
function start(linearId: string, over: Partial<ConfirmedSpareTimeTicket> = {}, r = route()): void {
  expect(store.confirm(confirmed(linearId, over))).toBe(true);
  expect(store.markRunning(linearId, r)).toBe(true);
}

beforeEach(() => {
  db = new Database(':memory:') as unknown as SqliteDriver;
  runLoopMigrations(db);
  store = new SpareTimeTicketStore(db);
});
afterEach(() => db.close());

describe('SpareTimeTicketStore confirming', () => {
  it('stores a confirmed ticket with exactly what James was shown, no attempts and no run', () => {
    expect(store.confirm(confirmed('lin-7', { identifier: 'ORC-7', priority: 2, projectId: null }))).toBe(true);
    expect(store.get('lin-7')).toEqual({
      linearId: 'lin-7', identifier: 'ORC-7', address: 'https://linear.app/x/issue/lin-7', teamId: 'team-1', projectId: null,
      priority: 2, state: 'confirmed', approvedTitle: 'Title lin-7', approvedBrief: 'Brief for lin-7', approvedHash: 'hash-lin-7',
      approvedAt: 100, attempts: 0, lastStopReason: null, automationId: null, runId: null, instanceId: null, provider: null,
      accountProfileId: null, startedAt: null, finishedAt: null, resultText: null, updatedAt: 100,
    });
  });

  it('re-confirms a stopped ticket: new text, attempts back to zero, the last run forgotten', () => {
    start('lin-1');
    store.recordRun('lin-1', { runId: 'run-1', instanceId: 'inst-1' }, 210);
    for (let n = 1; n < SPARE_TICKET_MAX_ATTEMPTS; n++) {
      store.recordStoppedAttempt('lin-1', 'Stopped: the week is nearly used up', 300 + n);
      store.markRunning('lin-1', route(`auto-${n + 1}`));
    }
    expect(store.recordStoppedAttempt('lin-1', 'Stopped: the week is nearly used up', 400)).toEqual({ state: 'stopped', attempts: 3 });
    expect(store.get('lin-1')).toMatchObject({ state: 'stopped', attempts: 3 });

    expect(store.confirm(confirmed('lin-1', { title: 'New title', brief: 'New brief', hash: 'hash-new', at: 500, priority: 1 }))).toBe(true);
    expect(store.get('lin-1')).toEqual(expect.objectContaining({
      state: 'confirmed', attempts: 0, lastStopReason: null, automationId: null, runId: null, instanceId: null, provider: null,
      accountProfileId: null, startedAt: null, finishedAt: null, approvedTitle: 'New title', approvedBrief: 'New brief',
      approvedHash: 'hash-new', approvedAt: 500, priority: 1, updatedAt: 500 }));
  });

  it('re-confirms a changed ticket with the new text', () => {
    store.confirm(confirmed('lin-2'));
    expect(store.markChanged('lin-2', 150)).toBe(true);
    expect(store.get('lin-2')?.state).toBe('changed');
    expect(store.confirm(confirmed('lin-2', { brief: 'Edited brief', hash: 'hash-edited', at: 160 }))).toBe(true);
    expect(store.get('lin-2')).toMatchObject({ state: 'confirmed', approvedBrief: 'Edited brief', approvedHash: 'hash-edited' });
  });

  it('brings a removed ticket back when it is confirmed again', () => {
    store.confirm(confirmed('lin-3'));
    store.markRemoved('lin-3', 120);
    expect(store.confirm(confirmed('lin-3', { at: 130 }))).toBe(true);
    expect(store.get('lin-3')).toMatchObject({ state: 'confirmed', approvedBrief: 'Brief for lin-3' });
  });

  it('refuses to re-confirm a running ticket and changes nothing', () => {
    start('lin-4');
    expect(store.confirm(confirmed('lin-4', { brief: 'Other brief', at: 999 }))).toBe(false);
    expect(store.get('lin-4')).toMatchObject({ state: 'running', approvedBrief: 'Brief for lin-4', automationId: 'auto-1', updatedAt: 200 });
  });
});

describe('SpareTimeTicketStore confirming a finished ticket', () => {
  it('refuses to re-confirm a done ticket and keeps its result', () => {
    start('lin-6');
    expect(store.recordResult('lin-6', 'The answer', 300)).toBe(true);
    expect(store.confirm(confirmed('lin-6', { brief: 'Other brief', at: 999 }))).toBe(false);
    expect(store.get('lin-6')).toMatchObject({ state: 'done', resultText: 'The answer', approvedBrief: null, finishedAt: 300 });
  });
});

describe('SpareTimeTicketStore a job going and ending', () => {
  it('marks a confirmed ticket running with the automation and the account, and only a confirmed one', () => {
    store.confirm(confirmed('lin-1'));
    expect(store.markRunning('lin-1', route('auto-9', 'codex', 'acct-2', 250))).toBe(true);
    expect(store.get('lin-1')).toMatchObject({ state: 'running', automationId: 'auto-9', provider: 'codex', accountProfileId: 'acct-2',
      startedAt: 250, finishedAt: null, runId: null, instanceId: null });
    expect(store.markRunning('lin-1', route('auto-10'))).toBe(false);
    expect(store.get('lin-1')?.automationId).toBe('auto-9');
    store.confirm(confirmed('lin-5'));
    store.markChanged('lin-5', 1);
    expect(store.markRunning('lin-5', route('auto-11'))).toBe(false);
    expect(store.markRunning('nope', route())).toBe(false);
  });

  it('keeps the run id and the session id as each becomes known, and only for a running ticket', () => {
    start('lin-1');
    expect(store.recordRun('lin-1', { runId: 'run-1' }, 210)).toBe(true);
    expect(store.get('lin-1')).toMatchObject({ runId: 'run-1', instanceId: null });
    expect(store.recordRun('lin-1', { instanceId: 'inst-1' }, 220)).toBe(true);
    expect(store.get('lin-1')).toMatchObject({ runId: 'run-1', instanceId: 'inst-1', updatedAt: 220 });
    store.confirm(confirmed('lin-2'));
    expect(store.recordRun('lin-2', { runId: 'run-x' }, 230)).toBe(false);
    expect(store.get('lin-2')?.runId).toBeNull();
  });

  it('puts a ticket back as confirmed with no attempt counted', () => {
    start('lin-1');
    store.recordRun('lin-1', { runId: 'run-1', instanceId: 'inst-1' }, 210);
    expect(store.putBack('lin-1', 300)).toBe(true);
    expect(store.get('lin-1')).toMatchObject({ state: 'confirmed', attempts: 0, automationId: null, runId: null, instanceId: null,
      provider: null, accountProfileId: null, startedAt: null, finishedAt: null, approvedBrief: 'Brief for lin-1' });
    expect(store.putBack('lin-1', 310)).toBe(false);
  });

  it('records the result: done, brief cleared in the same write, result and title kept, automation released', () => {
    start('lin-1');
    expect(store.recordResult('lin-1', 'The answer.', 400)).toBe(true);
    expect(store.get('lin-1')).toMatchObject({ state: 'done', approvedBrief: null, resultText: 'The answer.', finishedAt: 400,
      approvedTitle: 'Title lin-1', approvedHash: 'hash-lin-1', automationId: null, provider: 'claude', accountProfileId: 'acct-1' });
    expect(store.recordResult('lin-1', 'Again.', 410)).toBe(false);
    expect(store.get('lin-1')?.resultText).toBe('The answer.');
  });

  it('keeps no more than the result limit, and does not end on half of a two-part character', () => {
    start('lin-1');
    store.recordResult('lin-1', 'x'.repeat(SPARE_TICKET_RESULT_MAX_CHARS + 500), 400);
    expect(store.get('lin-1')?.resultText).toHaveLength(SPARE_TICKET_RESULT_MAX_CHARS);

    start('lin-2');
    store.recordResult('lin-2', `${'y'.repeat(SPARE_TICKET_RESULT_MAX_CHARS - 1)}\u{1F600}tail`, 400);
    const kept = store.get('lin-2')?.resultText ?? '';
    expect(kept).toBe('y'.repeat(SPARE_TICKET_RESULT_MAX_CHARS - 1));
    expect(Buffer.from(kept, 'utf8').toString('utf8')).toBe(kept);
  });

  it('counts a stopped attempt and goes back to confirmed until the third, then stops', () => {
    start('lin-1');
    expect(store.recordStoppedAttempt('lin-1', 'Stopped: the 5-hour window is nearly full', 300)).toEqual({ state: 'confirmed', attempts: 1 });
    expect(store.get('lin-1')).toMatchObject({ state: 'confirmed', attempts: 1, lastStopReason: 'Stopped: the 5-hour window is nearly full',
      automationId: null, finishedAt: 300, approvedBrief: 'Brief for lin-1' });
    store.markRunning('lin-1', route('auto-2'));
    expect(store.recordStoppedAttempt('lin-1', 'second', 310)).toEqual({ state: 'confirmed', attempts: 2 });
    store.markRunning('lin-1', route('auto-3'));
    expect(store.recordStoppedAttempt('lin-1', 'third', 320)).toEqual({ state: 'stopped', attempts: SPARE_TICKET_MAX_ATTEMPTS });
    expect(store.get('lin-1')).toMatchObject({ state: 'stopped', lastStopReason: 'third', approvedBrief: 'Brief for lin-1' });
    expect(store.markRunning('lin-1', route('auto-4'))).toBe(false);
    expect(store.nextConfirmed()).toBeUndefined();
  });

  it('counts a stopped attempt only for a running ticket', () => {
    store.confirm(confirmed('lin-1'));
    expect(store.recordStoppedAttempt('lin-1', 'x', 300)).toBeUndefined();
    expect(store.get('lin-1')?.attempts).toBe(0);
  });
});

describe('SpareTimeTicketStore changed and removed', () => {
  it('holds only a confirmed ticket as changed', () => {
    store.confirm(confirmed('lin-1'));
    expect(store.markChanged('lin-1', 150)).toBe(true);
    expect(store.get('lin-1')).toMatchObject({ state: 'changed', approvedBrief: 'Brief for lin-1' });
    expect(store.nextConfirmed()).toBeUndefined();
    start('lin-2');
    expect(store.markChanged('lin-2', 150)).toBe(false);
    expect(store.get('lin-2')?.state).toBe('running');
  });

  it('removes a confirmed, changed or stopped ticket and clears its brief in the same write', () => {
    store.confirm(confirmed('lin-1'));
    store.confirm(confirmed('lin-2'));
    store.markChanged('lin-2', 1);
    store.confirm(confirmed('lin-3'));
    store.markRunning('lin-3', route());
    for (let n = 0; n < SPARE_TICKET_MAX_ATTEMPTS; n++) {
      store.recordStoppedAttempt('lin-3', 'again', 2);
      if (n < SPARE_TICKET_MAX_ATTEMPTS - 1) store.markRunning('lin-3', route(`auto-${n}`));
    }
    expect(store.get('lin-3')?.state).toBe('stopped');
    for (const id of ['lin-1', 'lin-2', 'lin-3']) {
      expect(store.markRemoved(id, 600)).toBe(true);
      expect(store.get(id)).toMatchObject({ state: 'removed', approvedBrief: null, approvedTitle: `Title ${id}`, approvedHash: `hash-${id}`, updatedAt: 600 });
    }
    expect(store.markRemoved('lin-1', 610)).toBe(false);
  });

  it('leaves a running ticket to finish and keeps a done ticket and its result', () => {
    start('lin-1');
    expect(store.markRemoved('lin-1', 600)).toBe(false);
    expect(store.get('lin-1')?.state).toBe('running');
    store.recordResult('lin-1', 'The answer.', 700);
    expect(store.markRemoved('lin-1', 710)).toBe(false);
    expect(store.get('lin-1')).toMatchObject({ state: 'done', resultText: 'The answer.' });
  });
});

describe('SpareTimeTicketStore order', () => {
  const ids = (tickets: { identifier: string }[]) => tickets.map(ticket => ticket.identifier);

  it('runs priority 1 to 4 first, then no priority; then the lower ticket number; then the identifier', () => {
    store.confirm(confirmed('a', { identifier: 'ORC-12', priority: 0 }));
    store.confirm(confirmed('b', { identifier: 'ORC-3', priority: 0 }));
    store.confirm(confirmed('c', { identifier: 'ORC-40', priority: 4 }));
    store.confirm(confirmed('d', { identifier: 'ORC-99', priority: 1 }));
    store.confirm(confirmed('e', { identifier: 'ORC-9', priority: 2 }));
    store.confirm(confirmed('f', { identifier: 'ABC-9', priority: 2 }));
    store.confirm(confirmed('g', { identifier: 'ORC-10', priority: 2 }));
    expect(ids(store.list())).toEqual(['ORC-99', 'ABC-9', 'ORC-9', 'ORC-10', 'ORC-40', 'ORC-3', 'ORC-12']);
    expect(store.nextConfirmed()?.identifier).toBe('ORC-99');
  });

  it('compares ticket numbers as numbers, so ORC-9 comes before ORC-10', () => {
    expect(compareSpareTimeTickets({ priority: 0, identifier: 'ORC-9' }, { priority: 0, identifier: 'ORC-10' })).toBeLessThan(0);
    expect(compareSpareTimeTickets({ priority: 0, identifier: 'ORC-10' }, { priority: 0, identifier: 'ORC-9' })).toBeGreaterThan(0);
    expect(compareSpareTimeTickets({ priority: 3, identifier: 'ORC-1' }, { priority: 3, identifier: 'ORC-1' })).toBe(0);
  });

  it('takes the next confirmed ticket that the caller accepts, passing over the others', () => {
    store.confirm(confirmed('a', { identifier: 'ORC-1', teamId: 'client-team' }));
    store.confirm(confirmed('b', { identifier: 'ORC-2', teamId: 'own-team' }));
    expect(store.nextConfirmed(ticket => ticket.teamId === 'own-team')?.linearId).toBe('b');
    expect(store.nextConfirmed(() => false)).toBeUndefined();
  });

  it('never offers a ticket that is running, done, changed, stopped or removed', () => {
    start('lin-1', { identifier: 'ORC-1' });
    store.confirm(confirmed('lin-2', { identifier: 'ORC-2' }));
    store.markChanged('lin-2', 1);
    store.confirm(confirmed('lin-3', { identifier: 'ORC-3' }));
    store.markRemoved('lin-3', 1);
    start('lin-4', { identifier: 'ORC-4' }, route('auto-4'));
    store.recordResult('lin-4', 'done', 5);
    store.confirm(confirmed('lin-5', { identifier: 'ORC-5' }));
    expect(store.nextConfirmed()?.linearId).toBe('lin-5');
  });
});

describe('SpareTimeTicketStore lists', () => {
  it('lists without any brief, and returns the brief only from get and nextConfirmed', () => {
    store.confirm(confirmed('lin-1'));
    store.confirm(confirmed('lin-2', { identifier: 'ORC-2' }));
    start('lin-3', { identifier: 'ORC-3' });
    for (const row of [...store.list(), ...store.runningRows()]) expect(Object.keys(row)).not.toContain('approvedBrief');
    expect(JSON.stringify(store.list())).not.toContain('Brief for');
    expect(store.get('lin-1')?.approvedBrief).toBe('Brief for lin-1');
    expect(store.nextConfirmed()?.approvedBrief).toBe('Brief for lin-1');
  });

  it('lists the running rows and every automation id in use', () => {
    store.confirm(confirmed('lin-1'));
    start('lin-2', { identifier: 'ORC-2' }, route('auto-2'));
    start('lin-3', { identifier: 'ORC-3' }, route('auto-3'));
    start('lin-4', { identifier: 'ORC-4' }, route('auto-4'));
    store.recordResult('lin-4', 'done', 9);
    expect(store.runningRows().map(row => row.linearId)).toEqual(['lin-2', 'lin-3']);
    expect(store.automationIdsInUse().sort()).toEqual(['auto-2', 'auto-3']);
    store.recordStoppedAttempt('lin-2', 'Stopped by you', 10);
    expect(store.automationIdsInUse()).toEqual(['auto-3']);
  });

  it('keeps two accounts that share an id under different providers apart', () => {
    start('lin-1', { identifier: 'ORC-1' }, route('auto-1', 'claude', 'legacy'));
    start('lin-2', { identifier: 'ORC-2' }, route('auto-2', 'codex', 'legacy'));
    const running = store.runningRows();
    expect(running.map(row => [row.linearId, row.provider, row.accountProfileId])).toEqual([
      ['lin-1', 'claude', 'legacy'], ['lin-2', 'codex', 'legacy']]);
    expect(running.filter(row => row.provider === 'codex' && row.accountProfileId === 'legacy').map(row => row.linearId)).toEqual(['lin-2']);
    store.recordResult('lin-1', 'one', 10);
    expect(store.get('lin-2')).toMatchObject({ state: 'running', provider: 'codex', accountProfileId: 'legacy' });
    expect(store.get('lin-1')).toMatchObject({ state: 'done', provider: 'claude', accountProfileId: 'legacy' });
  });
});

describe('SpareTimeTicketStore taking a confirmation back', () => {
  it('deletes a confirmed, changed, stopped or removed row, brief and all', () => {
    store.confirm(confirmed('lin-1'));
    store.confirm(confirmed('lin-2'));
    store.markChanged('lin-2', 120);
    store.confirm(confirmed('lin-3'));
    store.markRemoved('lin-3', 120);
    for (const id of ['lin-1', 'lin-2', 'lin-3']) {
      expect(store.unconfirm(id)).toBe(true);
      expect(store.get(id)).toBeUndefined();
    }
  });

  it('leaves a running ticket and a finished one alone, and says false for an unknown id', () => {
    start('lin-1');
    expect(store.unconfirm('lin-1')).toBe(false);
    expect(store.get('lin-1')).toMatchObject({ state: 'running' });
    store.recordResult('lin-1', 'the answer', 300);
    expect(store.unconfirm('lin-1')).toBe(false);
    expect(store.get('lin-1')).toMatchObject({ state: 'done', resultText: 'the answer' });
    expect(store.unconfirm('nobody')).toBe(false);
  });
});
