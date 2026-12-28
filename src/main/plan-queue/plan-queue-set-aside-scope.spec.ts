import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PlanQueueSetAsideReportArgsSchema } from '@contracts/schemas/plan-queue';
import { QUEUE_LANDING_MARK } from './plan-queue-direct-changes';
import { recordSetAsideReport } from './plan-queue-set-aside-report';
import { PASS_VERDICT, SetAsideWorld } from './plan-queue-set-aside.test-helpers';

const P = '/project';
let w: SetAsideWorld;
let agent: string;

async function press(folder: string, ...jobs: string[]): Promise<void> {
  w = new SetAsideWorld();
  w.run('run', folder);
  for (const id of jobs) w.job(id, 'run');
  await w.followUp.press(folder);
  agent = w.launched[0].id;
}
const item = (id: string) => w.store.getItem(id)!;
const read = () => w.scope.noteRead(agent, w.scope.followed(agent).facts!);
const report = (reports: unknown[], caller = agent) => recordSetAsideReport({ store: w.store, scope: w.scope, followUp: w.followUp, now: () => w.now }, caller, PlanQueueSetAsideReportArgsSchema.parse({ reports }));
const heldBy = { outcome: 'cannot-observe', explanation: 'Another person is editing the file.', changes_when: 'They commit it.' };

describe('what the agent may act on', () => {
  beforeEach(() => press(P, 'a'));

  it('covers the press\'s jobs, their repairs and other attempts at the same document, and nothing else', () => {
    w.job('unrelated', 'run');
    w.job('elsewhere', w.run('other', '/other'));
    w.job('retry', w.run('again', P), { sourceRef: item('a').sourceRef });
    w.repair('tool', ['a'], { job: w.job('fix', w.run('repairs', P)) });
    for (const id of ['a', 'retry', 'fix']) expect(w.scope.assertItem(agent, item(id))).toBeTruthy();
    for (const id of ['unrelated', 'elsewhere']) expect(() => w.scope.assertItem(agent, item(id))).toThrow('This job is not one James\'s press covered');
  });

  it('refuses a copy of the conversation, a forged folder marker and an agent another has replaced', () => {
    const fork = w.addSession(P, 'busy');
    expect(() => w.scope.assertItem(fork.id, item('a'))).toThrow('Another session is now sorting out this project');
    expect(w.store.setAside.latest(P)!.ownerInstanceId).toBe(agent);
  });

  it('leaves ordinary sessions, James\'s own typed turns and agents from before presses were recorded as they were', () => {
    w.job('unrelated', 'run');
    expect(w.scope.assertItem(undefined, item('unrelated'))).toBeNull();
    expect(w.scope.assertItem('some-session', item('unrelated'))).toBeNull();
    const legacy = w.addSession('/never-pressed', 'busy');
    expect(w.scope.requestOf(legacy.id)).toBeNull();
    w.personTurn.set(agent, w.now);
    expect(w.scope.assertItem(agent, item('unrelated'))).toBeNull();
  });

  it('keeps whole-run controls with James, and lets it take over only runs that hold its work', () => {
    w.job('elsewhere', w.run('other', P));
    const run = (id: string) => w.store.getRun(id)!;
    for (const action of ['pause', 'resume', 'cancel', 'handover', 'set-routing'] as const) expect(() => w.scope.assertRun(agent, run('run'), action)).toThrow('only James pauses, resumes');
    expect(() => w.scope.assertRun(agent, run('run'), 'adopt')).not.toThrow();
    expect(() => w.scope.assertRun(agent, run('other'), 'adopt')).toThrow('That run holds none of the jobs');
  });

  it('allows repairs only for the covered jobs of a run, not their neighbours', () => {
    w.job('neighbour', 'run');
    expect(w.scope.repairableIn(agent, w.store.getRun('run')!)).toEqual(['a']);
  });

  it('accepts two restarts of the same failure across turns, sessions and presses, then only a proved fix', async () => {
    const fail = { parkReason: 'worker-error' as const, detail: 'The same thing.' };
    w.store.upsertItem({ ...item('a'), ...fail });
    const restart = (): void => { const attempt = w.scope.begin(agent, 'resume-item', item('a'))!; w.move('a', 'queued'); attempt.assertMoved(); attempt.end(); w.move('a', 'parked', fail); };
    restart(); restart();
    expect(() => w.scope.begin(agent, 'resume-item', item('a'))).toThrow('This job has been restarted 2 times and the same thing still fails');
    await w.followUp.press(P);
    w.boot();
    expect(() => w.scope.begin(agent, 'retry-landing', item('a'))).toThrow('restarted 2 times');
    // Merging without the final checks is one more way out, once.
    const last = w.scope.begin(agent, 'land-anyway', item('a'))!;
    w.move('a', 'landing'); last.end(); w.move('a', 'parked', fail);
    expect(() => w.scope.begin(agent, 'land-anyway', item('a'))).toThrow('restarted 3 times');
    // A different failure is a different question.
    w.move('a', 'queued'); w.move('a', 'parked', { parkReason: 'timeout' as never });
    expect(w.scope.begin(agent, 'resume-item', item('a'))).toBeTruthy();
  });

  it('does not count a restart that never took effect, and says so', () => {
    const attempt = w.scope.begin(agent, 'resume-item', item('a'))!;
    expect(() => attempt.assertMoved()).toThrow('Nothing was done to the job');
    attempt.end();
    expect(w.store.setAside.member(w.store.setAside.latest(P)!.id, 'a')!.record.tries).toBeUndefined();
  });

  it('withdraws a restart that is being prepared when James stops the follow-up', () => {
    const attempt = w.scope.begin(agent, 'resume-item', item('a'))!;
    expect(attempt.allowed()).toBe(true);
    w.followUp.stop(P);
    expect(attempt.allowed()).toBe(false);
    expect(() => attempt.assertMoved()).toThrow('James stopped');
    attempt.end();
  });

  it('takes Stop as the last word over a message James typed before it, not one he types after', () => {
    w.personTurn.set(agent, w.now);
    w.now += 10;
    w.followUp.stop(P);
    expect(() => w.scope.assertItem(agent, item('a'))).toThrow('James stopped Harness following this project');
    w.personTurn.set(agent, w.now + 1);
    expect(w.scope.assertItem(agent, item('a'))).toBeNull();
  });

  it('may not bring back a job whose run James cancelled after the press, until he presses again', async () => {
    const attempt = w.scope.begin(agent, 'resume-item', item('a'))!;
    w.cancelRun('run');
    expect(attempt.allowed()).toBe(false);
    attempt.end();
    for (const action of ['resume-item', 'discard-item', 'land-anyway'] as const) expect(() => w.scope.begin(agent, action, item('a'))).toThrow('James stopped this job, or work it was waiting for, after he pressed the button');
    expect(w.scope.stoppedByJames(agent, item('a'))).toBe(true);
    await w.followUp.press(P);
    expect(w.scope.stoppedByJames(agent, item('a'))).toBe(false);
    expect(w.scope.begin(agent, 'resume-item', item('a'))).toBeTruthy();
  });

  it('starts runs only for one named document, in this project or a repository its repairs name', () => {
    expect(() => w.scope.prepareStart(agent, { glob: 'docs/plans/*_plan.md' })).toThrow('must name one document');
    expect(() => w.scope.prepareStart(agent, {})).toThrow('must name one document');
    expect(() => w.scope.prepareStart(agent, { glob: 'docs/plans/x_plan.md', workspaceCwd: '/elsewhere' })).toThrow('only in this project or in a repository named by a repair');
    w.repair('tool', ['a'], { gap: { repairRepository: '/elsewhere' } });
    const start = w.scope.prepareStart(agent, { glob: 'docs/plans/x_plan.md', workspaceCwd: '/elsewhere' })!;
    w.job('built', w.run('new-run', '/elsewhere'));
    start.started('new-run');
    expect(w.scope.assertItem(agent, item('built'))).toBeTruthy();
    w.followUp.stop(P);
    expect(() => start.recheck()).toThrow('James stopped');
    expect(() => w.scope.prepareStart('ordinary', { correctsItemId: 'a' })).toThrow('This session is not sorting out a Set aside list');
  });
});

describe('work James cancels after the press', () => {
  beforeEach(async () => {
    // The second job keeps the follow-up open throughout.
    await press(P, 'a', 'b');
    w.move('a', 'parked', { parkReason: 'needs-setup' }); w.move('b', 'working');
  });
  const cancelRepair = (id: string) => {
    w.cancelRun('repairs');
    w.store.capabilities.save({ ...w.store.capabilities.get(id)!, state: 'cancelled' });
    for (const origin of w.store.capabilities.origins(id)) w.store.capabilities.setOriginState(origin, 'withdrawn');
  };

  it('a repair stays cancelled: its job asks for no agent and may not be restarted, until he presses again', async () => {
    const repair = w.repair('tool', ['a'], { job: w.job('fix', w.run('repairs', P), { state: 'working', parkReason: null }) });
    w.status(agent, 'idle');
    await w.pass();
    cancelRepair(repair);
    for (let i = 0; i < 3; i += 1) await w.pass(30);
    expect([w.sent.length, w.launched.length]).toEqual([0, 1]);
    expect(w.row(P, 'a')).toMatchObject({ status: 'stopped', reason: 'You stopped what it was waiting for.', next: 'Press Sort out again to have that built after all.', actor: 'you' });
    expect(() => w.scope.begin(agent, 'resume-item', item('a'))).toThrow('James stopped');
    await w.followUp.press(P);
    await w.pass();
    expect(w.row(P, 'a').status).not.toBe('stopped');
    expect(w.sent.length + w.launched.length).toBe(2);
  });

  it('a job that finds the cancelled repair missing again waits for him, while its other repairs carry on', async () => {
    const other = w.repair('other', ['a'], { job: w.job('fix-other', w.run('more', P), { state: 'working', parkReason: null }) });
    const repair = w.repair('tool', ['a'], { job: w.job('fix', w.run('repairs', P), { state: 'working', parkReason: null }) });
    w.status(agent, 'idle');
    await w.pass();
    cancelRepair(repair);
    await w.pass(30);
    expect(w.row(P, 'a')).toMatchObject({ status: 'repairing', actor: 'harness' });
    w.move('fix-other', 'landed', { verdict: PASS_VERDICT });
    w.store.capabilities.save({ ...w.store.capabilities.get(other)!, state: 'resolved' });
    w.move('a', 'queued'); w.move('a', 'parked', { parkReason: 'needs-setup' });
    await w.pass(30);
    expect(w.row(P, 'a')).toMatchObject({ status: 'stopped', reason: 'You stopped what it was waiting for.' });
    expect(w.sent).toEqual([]);
  });

  it('what a repair needed first is not built again, by a corrective run or an ordinary one', async () => {
    const repair = w.repair('tool', ['a'], { job: w.job('fix', w.run('repairs', P), { parkReason: 'needs-setup' }), state: 'waiting', furtherPrerequisite: 'A shared lease' });
    const start = { glob: 'docs/plans/lease_plan.md', correctsItemId: 'fix' };
    const attempt = w.scope.prepareStart(agent, start)!;
    w.run('lease-run', P, { config: { ...w.store.getRun('repairs')!.config, correctsRepairId: repair } });
    w.job('lease', 'lease-run', { state: 'queued', parkReason: null });
    attempt.started('lease-run'); attempt.end();
    w.status(agent, 'idle');
    await w.pass();
    w.cancelRun('lease-run'); w.move('lease', 'parked', { parkReason: 'cancelled' });
    for (let i = 0; i < 3; i += 1) await w.pass(30);
    expect([w.sent.length, w.launched.length]).toEqual([0, 1]);
    for (const id of ['a', 'fix']) expect(w.row(P, id)).toMatchObject({ status: 'stopped', reason: 'You stopped what it was waiting for.' });
    expect(() => w.scope.prepareStart(agent, start)).toThrow('James stopped');
    expect(() => attempt.recheck()).toThrow('James stopped');
    expect(() => w.scope.prepareStart(agent, { glob: 'docs/plans/lease_plan.md' })).toThrow('James stopped the job for that document');
    expect(() => w.scope.begin(agent, 'resume-item', item('fix'))).toThrow('James stopped');
    w.now += 1;
    await w.followUp.press(P);
    expect(w.scope.prepareStart(agent, start)).toMatchObject({ correctsRepairId: repair });
  });

  const CLOSED = { parkReason: 'cancelled', detail: 'Stopped: you closed its session. Resume carries on from the same branch.' } as const;

  it.each(['fix', 'lease'])('leaves what waits for a job James stopped by closing its session (%s) until he presses again', async (closed) => {
    const repair = w.repair('tool', ['a'], { job: w.job('fix', w.run('repairs', P), { parkReason: 'needs-setup' }), state: 'waiting', furtherPrerequisite: 'A shared lease' });
    w.job('lease', w.run('lease-run', P, { config: { ...w.store.getRun('repairs')!.config, correctsRepairId: repair } }), { state: 'queued', parkReason: null });
    await w.pass();
    w.move(closed, 'working'); w.move(closed, 'parked', CLOSED);
    w.status(agent, 'idle');
    for (let i = 0; i < 3; i += 1) await w.pass(30);
    expect([w.sent.length, w.launched.length]).toEqual([0, 1]);
    expect(w.row(P, 'a')).toMatchObject({ status: 'stopped', reason: 'You stopped what it was waiting for.', next: 'Press Sort out again to have that built after all.' });
    w.now += 1;
    await w.followUp.press(P);
    expect(w.row(P, 'a').status).not.toBe('stopped');
    expect(w.scope.stoppedByJames(agent, item(closed))).toBe(false);
  });

  it.each([['fix', 'skips'], ['fix', 'discards'], ['lease', 'skips'], ['lease', 'discards'], ['lease', 'leaves']] as const)('has %s built no second time once James %s it, until he presses again', async (job, how) => {
    const repair = w.repair('tool', ['a'], { job: w.job('fix', w.run('repairs', P), { parkReason: 'needs-setup' }), state: 'waiting', furtherPrerequisite: 'A shared lease' });
    w.job('lease', w.run('lease-run', P, { config: { ...w.store.getRun('repairs')!.config, correctsRepairId: repair } }), job === 'fix' ? { state: 'queued', parkReason: null } : {});
    await w.pass();
    w.now += 1;
    if (how === 'discards') w.discard(job); else { w.move(job, 'queued'); w.move(job, 'skipped', { detail: how === 'skips' ? 'Skipped by James.' : 'James chose to leave this document for now.' }); }
    // As the repair service leaves a repair whose own job is gone.
    if (job === 'fix') w.store.capabilities.save({ ...w.store.capabilities.get(repair)!, state: 'cancelled' });
    w.status(agent, 'idle');
    for (let i = 0; i < 3; i += 1) await w.pass(30);
    expect([w.sent.length, w.launched.length]).toEqual([0, 1]);
    expect(w.row(P, 'a')).toMatchObject({ status: 'stopped', reason: 'You stopped what it was waiting for.' });
    expect(() => w.scope.begin(agent, 'resume-item', item('a'))).toThrow('James stopped');
    expect(() => w.scope.prepareStart(agent, { glob: `docs/plans/${job}_plan.md` })).toThrow('James stopped the job for that document');
    w.now += 1;
    await w.followUp.press(P);
    expect(w.scope.begin(agent, 'resume-item', item('a'))).toBeTruthy();
  });

  it('lets the agent have a repair built afresh after it discarded the old one itself, or James cleared one that had done its work', async () => {
    const repair = w.repair('tool', ['a'], { job: w.job('fix', w.run('repairs', P), { parkReason: 'needs-setup' }), state: 'cancelled' });
    w.now += 1;
    w.discard('fix', `the Set aside agent (session ${agent})`);
    const attempt = w.scope.begin(agent, 'resume-item', item('a'))!;
    expect(attempt.allowed()).toBe(true);
    attempt.end();
    w.store.capabilities.save({ ...w.store.capabilities.get(repair)!, state: 'resolved' });
    w.discard('fix');
    expect(w.row(P, 'a').status).not.toBe('stopped');
  });

  it('leaves a ticket he answered "Stop work on this ticket" for, under way or already set aside, until he presses again', async () => {
    const question = { question: 'ORC-12 changed in Linear.', options: [], jamesOnly: true } as never;
    w.move('a', 'working'); w.move('a', 'parked', { parkReason: 'needs-james', detail: 'James chose to stop work on this ticket. Worktree kept.' });
    w.move('b', 'parked', { parkReason: 'round-limit', question });
    w.now += 1;
    for (const id of ['a', 'b']) w.store.history.noteStop(item(id), 'ORC-12 changed in Linear → Stop work on this ticket');
    w.store.upsertItem({ ...item('b'), question: null });
    w.followUp.noteRun('run');
    w.status(agent, 'idle');
    for (const id of ['a', 'b']) {
      expect(w.row(P, id)).toMatchObject({ status: 'stopped', reason: 'It was stopped after you pressed the button.' });
      for (const action of ['resume-item', 'land-anyway', 'discard-item'] as const) expect(() => w.scope.begin(agent, action, item(id))).toThrow('James stopped');
    }
    for (let i = 0; i < 3; i += 1) await w.pass(30);
    expect([w.sent.length, w.launched.length]).toEqual([0, 1]);
    w.now += 1;
    await w.followUp.press(P);
    expect(w.scope.stoppedByJames(w.launched.at(-1)!.id, item('b'))).toBe(false);
  });

  it('does not take James clearing away a repair the press had already given up on as stopping the job', async () => {
    w.repair('tool', ['a'], { job: w.job('fix', w.run('repairs', P)), state: 'cancelled' });
    w.now += 1;
    w.discard('fix');
    expect(w.row(P, 'a').status).not.toBe('stopped');
    expect(w.scope.stoppedByJames(agent, item('a'))).toBe(false);
    expect(w.scope.begin(agent, 'resume-item', item('a'))).toBeTruthy();
  });

  it('does not take the end of a repair Harness cut off for James\'s stop', async () => {
    w.repair('tool', ['a'], { job: w.job('fix', w.run('repairs', P), { parkReason: 'needs-setup' }) });
    await w.pass();
    w.move('fix', 'working'); w.move('fix', 'parked', { parkReason: 'cancelled', detail: 'Run cancelled by the end time.' });
    expect(w.row(P, 'a')).toMatchObject({ status: 'blocked', actor: 'agent' });
  });

  it('starts no fresh run of a document James stopped while that run was being prepared', () => {
    const start = w.scope.prepareStart(agent, { glob: 'docs/plans/a_plan.md' })!;
    start.recheck();
    w.move('a', 'working'); w.move('a', 'parked', CLOSED);
    expect(() => start.recheck()).toThrow('James stopped the job for that document');
  });

  it('lets only one of two starts for the same missing thing go ahead, and the other repair waits for that run', () => {
    const gap = { capabilityKey: 'lease', check: 'Lease', requiredAction: 'Build a lease', platform: 'macos', classification: 'capability', attempts: [], alternative: 'None', expectedResult: 'It runs', implementation: 'Build it' };
    w.run('repairs', P);
    const [one, two] = ['one', 'two'].map((key) => w.repair(key, ['a'], { job: w.job(`fix-${key}`, 'repairs', { parkReason: 'needs-setup' }), state: 'waiting', furtherPrerequisite: 'A lease', prerequisite: { gap } as never }));
    const [first, second] = ['fix-one', 'fix-two'].map((id) => w.scope.prepareStart(agent, { glob: `docs/plans/lease-${id}_plan.md`, correctsItemId: id })!);
    first!.recheck();
    w.run('lease-run', P, { config: { ...w.store.getRun('repairs')!.config, correctsRepairId: one } });
    w.job('lease', 'lease-run', { state: 'queued', parkReason: null });
    first!.started('lease-run'); first!.end();
    expect(() => second!.recheck()).toThrow('Run lease-run started building the same thing for another repair meanwhile');
    second!.end();
    expect(w.store.capabilities.get(two!)!.sharedCorrectiveRunId).toBe('lease-run');
  });

  it('counts a stop that came before the work was linked', () => {
    w.job('retry', w.run('again', P), { sourceRef: item('a').sourceRef });
    w.cancelRun('again');
    w.now += 1;
    expect(() => w.scope.assertItem(agent, item('retry'))).toThrow('James stopped');
  });
});

it('starts the same document again only twice, so a fresh run is no way round the limit on restarts', async () => {
  await press(P, 'a');
  for (const id of ['second', 'third']) {
    const start = w.scope.prepareStart(agent, { glob: 'docs/plans/a_plan.md' })!;
    w.job(id, w.run(`run-${id}`, P), { sourceRef: item('a').sourceRef });
    start.started(`run-${id}`); start.end();
  }
  expect(() => w.scope.prepareStart(agent, { glob: `${P}/docs/plans/a_plan.md` })).toThrow('started again 2 times');
  expect(w.scope.prepareStart(agent, { glob: 'docs/plans/other_plan.md' })).toBeTruthy();
});

describe('a repair two projects share', () => {
  it('is acted on by the agent of the project it runs in, and shown in both', async () => {
    w = new SetAsideWorld();
    w.job('a', w.run('run-a', '/a')); w.job('b', w.run('run-b', '/b'));
    const fix = w.job('fix', w.run('repairs', '/a'));
    await w.followUp.press();
    w.repair('tool', ['a'], { job: fix });
    const second = w.repair('tool-b', ['b'], { state: 'waiting' });
    w.store.capabilities.save({ ...w.store.capabilities.get(second)!, sharedCorrectiveRunId: 'repairs' });
    await w.pass();
    const [one, two] = ['/a', '/b'].map((folder) => w.launched.find((launch) => launch.folder === folder)!.id);
    expect(w.scope.followed(one).facts!.map(({ member }) => member.itemId)).toContain('fix');
    expect(w.scope.followed(two).facts!.map(({ member }) => member.itemId)).toEqual(['b']);
    expect(() => w.scope.assertItem(two, item('fix'))).toThrow('Another project\'s agent is dealing with this shared job');
    expect(w.progress('/b').linked.jobs).toBe(1);
  });

  it('is taken over by the project James presses again after he stopped the shared job', async () => {
    w = new SetAsideWorld();
    w.job('a', w.run('run-a', '/a'), { parkReason: 'needs-setup' }); w.job('b', w.run('run-b', '/b'), { parkReason: 'needs-setup' });
    w.job('other', 'run-a', { parkReason: 'needs-setup' });
    w.repair('own', ['other'], { job: w.job('own-fix', w.run('own-repairs', '/a'), { state: 'working', parkReason: null }) });
    w.repair('tool', ['a', 'b'], { job: w.job('fix', w.run('repairs', '/a'), { state: 'working', parkReason: null }) });
    await w.followUp.press();
    for (const { id } of w.launched) w.status(id, 'idle');
    await w.pass();
    w.move('fix', 'parked', { parkReason: 'cancelled', detail: 'Stopped: you closed its session. Resume carries on from the same branch.' });
    await w.pass();
    expect(w.row('/b', 'b').reason).toBe('You stopped what it was waiting for.');
    const turns = (): number => w.sent.length + w.launched.length, before = turns();
    w.now += 1;
    await w.followUp.press('/b');
    await w.pass(1);
    expect(turns()).toBe(before + 1);
    const two = w.followUp.list().flatMap((project) => project.ok && project.progress.workspaceCwd === '/b' ? project.progress.agent.instanceId ?? [] : [])[0];
    expect(w.scope.begin(two, 'resume-item', item('fix'))).toBeTruthy();
    expect(w.progress('/a').state).toBe('open');
  });

  it('is taken over by the other project once James stops the first', async () => {
    w = new SetAsideWorld();
    w.job('a', w.run('run-a', '/a'), { parkReason: 'needs-setup' }); w.job('b', w.run('run-b', '/b'), { parkReason: 'needs-setup' });
    w.repair('tool', ['a', 'b'], { job: w.job('fix', w.run('repairs', '/a'), { state: 'working', parkReason: null }) });
    await w.followUp.press();
    for (const { id } of w.launched) w.status(id, 'idle');
    await w.pass();
    const before = w.launched.length;
    w.move('fix', 'parked', { parkReason: 'round-limit' });
    w.dispatching = false; await w.pass(); w.dispatching = true;
    w.followUp.stop('/a');
    await w.pass();
    expect(w.sent.length + w.launched.length - before).toBe(1);
    expect((w.sent.at(-1) ?? w.launched.at(-1))).toBeTruthy();
    expect(w.scope.followed(w.store.setAside.latest('/b')!.ownerInstanceId!).facts!.map(({ member }) => member.itemId)).toContain('fix');
  });
});

describe('reporting a reason', () => {
  beforeEach(() => press(P, 'a', 'b'));

  it('records reasons for jobs it has read as they stand, refuses the rest one by one, and names what is left', async () => {
    expect(await report([{ item_ids: ['a'], ...heldBy }])).toMatchObject({ recorded: [], refused: [{ itemId: 'a', error: expect.stringContaining('you have not read it') }] });
    read();
    w.job('stranger', 'run');
    const result = await report([{ item_ids: ['a', 'stranger'], ...heldBy }]);
    expect(result).toMatchObject({ recorded: ['a'], refused: [{ itemId: 'stranger', error: 'This is not one of the jobs you were given' }], unhandled: ['b'] });
    expect(w.row(P, 'a')).toMatchObject({ status: 'held-up', canCheckAgain: true, reason: 'Another person is editing the file.' });
    w.move('b', 'queued'); w.move('b', 'parked', { parkReason: 'worker-error' });
    expect((await report([{ item_ids: ['b'], ...heldBy }])).refused[0].error).toContain('has changed since you read it');
  });

  it('shows a question for James with what was tried, and lets the reason lapse once the job moves', async () => {
    read();
    await report([{ item_ids: ['a'], outcome: 'needs-james', explanation: 'Two designs fit.', need: 'decision', question: 'Which design?', recommendation: 'The first.', tried: 'Built both.', unlocks: 'The merge.' }]);
    expect(w.progress(P).questions).toEqual([{ need: 'decision', question: 'Which design?', recommendation: 'The first.', tried: 'Built both.', unlocks: 'The merge.', itemIds: ['a'] }]);
    w.move('a', 'queued'); w.move('a', 'parked', { parkReason: 'round-limit' });
    expect(w.progress(P).questions).toEqual([]);
  });

  it('refuses to wait for a job that is not moving, or one of another project', async () => {
    read();
    w.job('still', w.run('two', P)); w.job('far', w.run('three', '/far'), { state: 'working', parkReason: null });
    const wait = (id: string) => report([{ item_ids: ['a'], outcome: 'waiting-for-job', explanation: 'It comes first.', waits_for_item_id: id }]).then(({ refused }) => refused[0]?.error);
    expect(await wait('still')).toContain('is not under way');
    expect(await wait('far')).toContain('must be a job of this project');
    expect(await wait('a')).toContain('must be another Plan Queue job');
    w.move('still', 'working');
    expect(await wait('still')).toBeUndefined();
  });

  it('keeps a question about a job whose wait has just ended, without a second read', async () => {
    read();
    w.job('other', w.run('two', P), { state: 'working', parkReason: null });
    await report([{ item_ids: ['a'], outcome: 'waiting-for-job', explanation: 'It comes first.', waits_for_item_id: 'other' }]);
    w.move('other', 'landed', { verdict: PASS_VERDICT });
    read();
    const ask = () => report([{ item_ids: ['a'], outcome: 'needs-james', explanation: 'Two designs fit.', need: 'decision', question: 'Which design?', recommendation: 'The first.', tried: 'Built both.', unlocks: 'The merge.' }]);
    expect(await ask()).toMatchObject({ recorded: ['a'], unhandled: ['b'] });
    expect(w.progress(P).questions).toMatchObject([{ question: 'Which design?', itemIds: ['a'] }]);
    expect(await ask()).toMatchObject({ recorded: ['a'], refused: [] });
  });

  it('refuses a report that holds a credential, and one from a session that is not following a press', async () => {
    read();
    const secret = `Bearer ${'x'.repeat(40)}`;
    await expect(report([{ item_ids: ['a'], ...heldBy, evidence: `Authorization: ${secret}` }])).rejects.toThrow('must not hold a password, key or token');
    await expect(report([{ item_ids: ['a'], ...heldBy }], 'ordinary')).rejects.toThrow('This session is not sorting out a Set aside list');
    w.followUp.stop(P);
    await expect(report([{ item_ids: ['a'], ...heldBy }])).rejects.toThrow('James stopped');
  });
});

describe('a fix that lets a job be tried again', () => {
  let repo: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_COMMITTER_DATE: `@${Math.floor(w.now / 1000) + 5} +0000` } }).trim();
  const commit = (message: string): string => { writeFileSync(join(repo, 'a.txt'), message); git('add', '-A'); git('commit', '-qm', message); return git('rev-parse', 'HEAD'); };
  afterEach(() => { rmSync(repo, { recursive: true, force: true }); });
  beforeEach(async () => {
    repo = mkdtempSync(join(tmpdir(), 'pq-set-aside-fix-'));
    await press(repo, 'a');
    git('init', '-q', '-b', 'main'); git('config', 'user.email', 'test@example.com'); git('config', 'user.name', 'Test'); git('config', 'commit.gpgsign', 'false');
  });
  const fixed = (hash: string) => report([{ item_ids: ['a'], outcome: 'cause-fixed', explanation: 'The build was broken.', fix_commit: hash }]).then(({ refused }) => refused[0]?.error);

  it('must be a real, direct, newer commit on the base branch, and is counted once', async () => {
    const real = commit('Fix the build');
    const landed = commit(`Queue job\n\n${QUEUE_LANDING_MARK}`);
    git('checkout', '-qb', 'side'); const side = commit('Side work'); git('checkout', '-q', 'main');
    read();
    expect(await fixed('f'.repeat(40))).toBe('That commit is not in this project');
    expect(await fixed(side)).toBe('That commit is not on main');
    expect(await fixed(landed)).toContain('a job the queue merged');
    const fail = (): void => { const attempt = w.scope.begin(agent, 'resume-item', item('a'))!; w.move('a', 'queued'); attempt.end(); w.move('a', 'parked', { parkReason: 'round-limit' }); };
    w.now -= 10; fail(); fail();
    expect(() => w.scope.begin(agent, 'resume-item', item('a'))).toThrow('restarted 2 times');
    read();
    expect(await fixed(real)).toBeUndefined();
    expect(w.scope.begin(agent, 'resume-item', item('a'))).toBeTruthy();
    expect(await fixed(real)).toBe('That fix has already been counted');
    w.now += 3_600_000;
    w.followUp.attempts.clear(); w.move('a', 'queued'); w.move('a', 'parked', { parkReason: 'round-limit' });
    read();
    expect(await fixed(commit('Unrelated').replace(/.*/, real))).toContain('older than the failure');
  });
});
