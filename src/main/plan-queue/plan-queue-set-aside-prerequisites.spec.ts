import { beforeEach, describe, expect, it } from 'vitest';
import { NO_CHANGE_LANDED } from './plan-queue-history-store';
import { PASS_VERDICT, SetAsideWorld } from './plan-queue-set-aside.test-helpers';
import { planCorrectiveRun, resumeCorrectedRepair } from './plan-queue-set-aside-prerequisites';

const P = '/project';
const WINDOWS = { capabilityKey: 'windows-lease', platform: 'windows' as const, requiredAction: 'Build a shared Windows lease' };
let w: SetAsideWorld;
let agent: string;

/** A repair whose own job is set aside because it needs `WINDOWS` first. */
function blockedRepair(key: string, origins: string[], change: Partial<typeof WINDOWS> & { classification?: 'human-authority' } = {}): string {
  const job = w.job(`fix-${key}`, 'repairs', { parkReason: 'needs-setup' });
  const id = w.repair(key, origins, { job });
  const saved = w.store.capabilities.get(id)!;
  w.store.capabilities.save({ ...saved, state: 'waiting', furtherPrerequisite: WINDOWS.requiredAction, prerequisite: { itemId: job, reportedAt: w.now, gap: { ...saved.gap, ...WINDOWS, ...change } } });
  return id;
}
const correctiveRun = (id: string, repairId: string, folder = P): string => w.run(id, folder, { config: { ...w.store.getRun('repairs')!.config, correctsRepairId: repairId } });
const repair = (id: string) => w.store.capabilities.get(id)!;

beforeEach(async () => {
  w = new SetAsideWorld();
  w.run('run', P); w.run('repairs', P);
  w.job('a', 'run', { parkReason: 'needs-setup' }); w.job('b', 'run', { parkReason: 'needs-setup' });
  await w.followUp.press(P);
  agent = w.launched[0].id;
});

describe('building what a repair needs', () => {
  it('builds a prerequisite two repairs share once, then starts each of them again once and proves both checks separately', async () => {
    const one = blockedRepair('one', ['a']), two = blockedRepair('two', ['b']);
    const start = w.scope.prepareStart(agent, { glob: 'docs/plans/lease_plan.md', correctsItemId: 'fix-one' })!;
    expect(start.correctsRepairId).toBe(one);
    expect(() => w.scope.prepareStart(agent, { glob: 'docs/plans/lease_plan.md', correctsItemId: 'fix-one' })).toThrow('already being started');
    w.job('lease', correctiveRun('lease-run', one), { state: 'queued', parkReason: null });
    start.started('lease-run'); start.end();
    // The second repair joins the first one's run instead of starting its own.
    expect(w.scope.prepareStart(agent, { glob: 'docs/plans/lease_plan.md', correctsItemId: 'fix-two' })).toMatchObject({ sharedRunId: 'lease-run' });
    expect(() => planCorrectiveRun(w.store, 'fix-two')).toThrow('already building what that repair needs');
    await w.pass();
    expect(w.row(P, 'a')).toMatchObject({ status: 'blocked', next: 'That is waiting for a worker. The repair starts again when it lands.' });

    w.move('lease', 'working'); w.boot(); await w.pass();
    expect(w.resumed).toEqual([]);
    w.move('lease', 'landed', { verdict: PASS_VERDICT });
    w.boot(); await w.pass(); await w.pass(); w.boot(); await w.pass();
    expect(w.resumed.sort()).toEqual(['fix-one', 'fix-two']);
    expect([repair(one), repair(two)].map(({ state, usedCorrectiveRuns, prerequisite }) => [state, usedCorrectiveRuns, prerequisite])).toEqual([['running', ['lease-run'], undefined], ['running', ['lease-run'], undefined]]);
    // The prerequisite landing proves neither original check.
    expect(['a', 'b'].map((id) => w.row(P, id).status)).toEqual(['waiting-worker', 'waiting-worker']);
    expect(w.store.capabilities.origins(one).map((origin) => origin.state)).toEqual(['waiting']);
  });

  it('does not start a repair again while its corrective job failed its review or only merged unchecked', async () => {
    const one = blockedRepair('one', ['a']);
    w.job('lease', correctiveRun('lease-run', one), { state: 'working', parkReason: null });
    w.move('lease', 'landed');
    await w.pass();
    expect(w.resumed).toEqual([]);
  });

  it('counts corrective runs that failed too, so building the same thing again and again comes to an end', () => {
    const one = blockedRepair('one', ['a']);
    for (const id of ['first', 'second', 'third']) {
      expect(planCorrectiveRun(w.store, 'fix-one')).toMatchObject({ repairId: one });
      w.job(id, correctiveRun(`run-${id}`, one));
      w.discard(id);
    }
    expect(() => planCorrectiveRun(w.store, 'fix-one')).toThrow('3 corrective runs have been made');
  });

  it('takes a corrective job that found nothing to change as done', async () => {
    const one = blockedRepair('one', ['a']);
    w.job('lease', correctiveRun('lease-run', one), { state: 'landed', parkReason: null });
    w.store.history.recordEvent({ itemId: 'lease', runId: 'lease-run', fromState: 'verifying', toState: 'verifying', reason: NO_CHANGE_LANDED, detailHead: null, round: 0, tokens: 0 });
    w.followUp.noteRun('lease-run');
    await w.pass();
    expect(w.resumed).toEqual(['fix-one']);
  });

  it('starts a repair once although Harness stopped between starting it and noting that', async () => {
    const one = blockedRepair('one', ['a']);
    w.job('lease', correctiveRun('lease-run', one), { state: 'landed', parkReason: null, verdict: PASS_VERDICT });
    const act = { release: () => undefined, allowed: () => true };
    // The job started and has already come back, but the note that says so was lost.
    await resumeCorrectedRepair(w.store, one, 'lease-run', { ...act, resume: async (id) => { w.move(id, 'queued'); throw new Error('Harness stopped'); } }).catch(() => undefined);
    w.move('fix-one', 'parked', { parkReason: 'worker-error' });
    let again = 0;
    await resumeCorrectedRepair(w.store, one, 'lease-run', { ...act, resume: async () => { again += 1; } });
    expect(again).toBe(0);
    expect(repair(one).usedCorrectiveRuns).toEqual(['lease-run']);
  });

  it('leaves a repair a person paused or discarded for them', async () => {
    const one = blockedRepair('one', ['a']);
    w.job('lease', correctiveRun('lease-run', one), { state: 'landed', parkReason: null, verdict: PASS_VERDICT });
    w.store.capabilities.save({ ...repair(one), operatorPaused: true });
    await w.pass();
    expect(w.resumed).toEqual([]);
  });

  it('refuses a circle, a chain without end, a person\'s decision, a job that is no repair\'s and a repair still going', () => {
    const own = blockedRepair('windows-lease', ['a'], {});
    w.store.capabilities.save({ ...repair(own), gap: { ...repair(own).gap, platform: 'windows' } });
    expect(() => planCorrectiveRun(w.store, 'fix-windows-lease')).toThrow('go round in a circle');
    blockedRepair('sign-in', ['b'], { classification: 'human-authority' });
    expect(() => planCorrectiveRun(w.store, 'fix-sign-in')).toThrow('Only a person can give');
    expect(() => planCorrectiveRun(w.store, 'a')).toThrow('must be the own job of a repair');
    w.repair('going', ['a'], { job: w.job('fix-going', 'repairs', { state: 'working', parkReason: null }) });
    expect(() => planCorrectiveRun(w.store, 'fix-going')).toThrow('still going');
    const tried = blockedRepair('tried', ['a']);
    w.store.capabilities.save({ ...repair(tried), usedCorrectiveRuns: ['1', '2', '3'] });
    expect(() => planCorrectiveRun(w.store, 'fix-tried')).toThrow('3 corrective runs have been made');
  });

  it('uses its own corrective run when the one it shared came to nothing', async () => {
    const one = blockedRepair('one', ['a']), two = blockedRepair('two', ['b']);
    w.job('lease', correctiveRun('lease-run', one), { state: 'queued', parkReason: null });
    w.scope.prepareStart(agent, { glob: 'docs/plans/lease_plan.md', correctsItemId: 'fix-two' });
    expect(repair(two).sharedCorrectiveRunId).toBe('lease-run');
    w.move('lease', 'parked'); w.discard('lease', 'the Set aside agent (session agent-1)');
    const start = w.scope.prepareStart(agent, { glob: 'docs/plans/other_plan.md', correctsItemId: 'fix-two' })!;
    expect(start.correctsRepairId).toBe(two);
    w.job('own', correctiveRun('own-run', two), { state: 'queued', parkReason: null });
    start.started('own-run'); start.end();
    w.move('own', 'landed', { verdict: PASS_VERDICT });
    await w.pass(); await w.pass();
    expect(w.resumed).toEqual(['fix-two']);
    expect(repair(two).usedCorrectiveRuns).toEqual(['own-run']);
  });

  it('stops at the third repair for a repair', () => {
    let above = blockedRepair('level-0', ['a']);
    for (let level = 1; level <= 3; level += 1) {
      const job = w.job(`lease-${level}`, correctiveRun(`lease-run-${level}`, above), { parkReason: 'needs-setup' });
      above = blockedRepair(`level-${level}`, [job], { capabilityKey: `need-${level}` });
    }
    expect(() => planCorrectiveRun(w.store, 'fix-level-3')).toThrow('a repair for a repair for a repair');
  });

  it('sends a set-aside corrective job to the agent itself instead of letting it start a second one', async () => {
    const one = blockedRepair('one', ['a']);
    w.job('lease', correctiveRun('lease-run', one));
    expect(() => planCorrectiveRun(w.store, 'fix-one')).toThrow('its job is set aside');
    await w.pass();
    const followed = w.scope.followed(agent).facts!;
    const { needsAgent } = await import('./plan-queue-set-aside-progress');
    expect(followed.filter(needsAgent).map(({ member }) => member.itemId)).toEqual(['b', 'lease']);
  });

  it('gives a job with two repairs a pass from neither until both are proved', async () => {
    w.repair('x', ['a'], { job: w.job('fix-x', 'repairs', { state: 'landed', parkReason: null, verdict: PASS_VERDICT }), state: 'verifying-origin' });
    w.repair('y', ['a'], { job: w.job('fix-y', 'repairs', { state: 'queued', parkReason: null }) });
    await w.pass();
    expect(w.row(P, 'a')).toMatchObject({ status: 'waiting-worker', onList: true });
    expect(w.row(P, 'a').repairs.map(({ open }) => open)).toEqual([true, true]);
    w.status(agent, 'idle');
    await w.pass();
    // The second repair moves by itself, so the agent is asked only about the other original.
    expect(w.sent.map(({ text }) => /- a:/.test(text))).toEqual([false]);
  });

  it('shows a refused sign-in as James\'s, while the job\'s other repair carries on', async () => {
    w.repair('sign-in', ['a'], { state: 'waiting', gap: { classification: 'human-authority', requiredAction: 'Sign in to the test account' } });
    w.repair('y', ['a'], { job: w.job('fix-y', 'repairs', { state: 'working', parkReason: null }) });
    w.status(agent, 'idle');
    await w.pass();
    expect(w.row(P, 'a').status).toBe('needs-you');
    expect(w.sent.map(({ text }) => /- a:/.test(text))).toEqual([false]);
    expect(w.store.setAside.latest(P)!.state).toBe('open');
  });
});
