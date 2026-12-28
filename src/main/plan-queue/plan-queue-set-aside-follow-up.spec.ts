import { describe, expect, it, vi } from 'vitest';
import { PASS_VERDICT, SetAsideWorld } from './plan-queue-set-aside.test-helpers';

const P = '/project';

/** A project with these jobs set aside, pressed once, its agent's first turn over. */
async function pressed(jobs = ['a'], finishTurn = true): Promise<SetAsideWorld> {
  const w = new SetAsideWorld();
  w.run('run', P);
  for (const id of jobs) w.job(id, 'run');
  await w.followUp.press(P);
  if (finishTurn) w.status(w.launched[0].id, 'idle');
  return w;
}
const record = (w: SetAsideWorld, id: string) => w.store.setAside.member(w.store.setAside.latest(P)!.id, id)!.record;
const request = (w: SetAsideWorld) => w.store.setAside.latest(P)!;
const settle = (w: SetAsideWorld, id: string, explanation = 'It waits for a file.') => {
  const facts = w.scope.followed(request(w).ownerInstanceId!).facts!.find(({ member }) => member.itemId === id)!;
  return import('./plan-queue-set-aside-progress').then(({ setAsideKey }) => w.store.setAside.patchMember(request(w).id, id, (current) =>
    ({ ...current, reason: { outcome: 'cannot-observe', key: setAsideKey(facts), at: w.now, explanation, evidence: null, changesWhen: 'The file is saved' } })));
};

describe('pressing the button', () => {
  it('starts one agent per project, reuses a busy one and reports a failed start without hiding the others', async () => {
    const w = new SetAsideWorld();
    for (const folder of ['/busy', '/fails', '/fine']) w.job(`job${folder}`, w.run(`run${folder}`, folder));
    const busy = w.addSession('/busy', 'busy');
    w.onLaunch = async (folder) => { if (folder === '/fails') throw new Error('no usage left'); };
    const results = await w.followUp.press();
    expect(results.map(({ workspaceCwd, outcome, jobs }) => [workspaceCwd, outcome, jobs])).toEqual(expect.arrayContaining([['/busy', 'started', 1], ['/fails', 'failed', 1], ['/fine', 'started', 1]]));
    expect(results.find((result) => result.workspaceCwd === '/busy')!.instanceId).toBe(busy.id);
    expect(w.launched.map(({ folder }) => folder)).toEqual(['/fine']);
    // Every job is accounted for, the failed project's included, and its row still says nothing was tried.
    expect(w.progress('/fails')).toMatchObject({ state: 'open', agent: { problem: 'The agent could not be started: no usage left' }, counts: { 'not-attempted': 1 } });
    // Nothing restarts it by itself; another press does.
    await w.pass(60);
    expect(w.launched).toHaveLength(1);
    w.onLaunch = null;
    expect((await w.followUp.press('/fails'))[0]).toMatchObject({ outcome: 'already-active' });
    expect(w.launched.map(({ folder }) => folder)).toEqual(['/fine', '/fails']);
  });

  it('gives two presses at once the same session', async () => {
    const w = new SetAsideWorld();
    w.job('a', w.run('run', P));
    let open = (): void => undefined;
    w.onLaunch = () => new Promise<void>((resolve) => { open = resolve; });
    const both = Promise.all([w.followUp.press(P), w.followUp.press(P)]);
    await w.settle();
    open();
    const [[first], [second]] = await both;
    expect(second.instanceId).toBe(first.instanceId);
    expect(w.launched).toHaveLength(1);
  });

  it('answers a press at once while a message to the agent is still being answered', async () => {
    const w = await pressed(['a']);
    w.job('other', w.run('second', '/second'));
    w.turnsBeginLate = true;
    let end = (): void => undefined;
    const send = vi.fn(() => new Promise<void>((resolve) => { end = resolve; }));
    w.onSend = send;
    await w.pass();
    expect(send).toHaveBeenCalledTimes(1);
    w.job('b', 'run');
    let results: Awaited<ReturnType<typeof w.followUp.press>> | null = null;
    const press = w.followUp.press().then((found) => { results = found; });
    await w.settle();
    const agent = w.launched[0].id;
    expect(results).toEqual(expect.arrayContaining([expect.objectContaining({ workspaceCwd: P, outcome: 'joined', added: 1, instanceId: agent }), expect.objectContaining({ workspaceCwd: '/second', outcome: 'started' })]));
    // The job just added may be repaired without waiting for that turn to end, and nobody else was started or messaged for it.
    expect(w.authorised.some(({ jobs, agent: allowed }) => allowed === agent && jobs.includes('b'))).toBe(true);
    expect([send.mock.calls.length, w.launched.filter(({ folder }) => folder === P).length]).toEqual([1, 1]);
    end();
    await press;
  });

  it('adds a newly parked job to the agent already at work', async () => {
    const w = await pressed(['a'], false);
    w.job('b', 'run');
    expect(await w.followUp.press(P)).toMatchObject([{ outcome: 'joined', added: 1, instanceId: w.launched[0].id }]);
    expect(w.launched).toHaveLength(1);
    // The agent reads it as one of its own, and is asked about it if its turn ends first.
    expect(w.scope.followed(w.launched[0].id).facts!.map(({ member }) => member.itemId).sort()).toEqual(['a', 'b']);
  });

  it('keeps the session when only the permission to repair failed, and completes that on the next press', async () => {
    const w = new SetAsideWorld();
    w.job('a', w.run('run', P));
    w.onAuthorise = async () => { throw new Error('repository not found'); };
    const [result] = await w.followUp.press(P);
    expect(result).toMatchObject({ outcome: 'started', instanceId: w.launched[0].id });
    const problem = 'The agent is running, but repairs could not be allowed yet: repository not found';
    expect(w.progress(P).agent.problem).toBe(problem);
    await w.pass();
    expect(w.progress(P).agent.problem).toBe(problem);
    w.onAuthorise = null;
    await w.followUp.press(P);
    expect(w.authorised).toEqual([{ jobs: ['a'], agent: w.launched[0].id }]);
    expect(w.progress(P).agent.problem).toBeNull();
    expect(w.launched).toHaveLength(1);
  });

  it('starts no agent when every job is only paused', async () => {
    const w = new SetAsideWorld();
    w.job('a', w.run('run', P, { status: 'paused' }));
    expect(await w.followUp.press(P)).toMatchObject([{ outcome: 'paused', instanceId: null }]);
    expect(w.launched).toEqual([]);
  });
});

describe('after the agent finishes', () => {
  it('hands jobs it left undone back twice, then to one other session, then stops and says so', async () => {
    const w = await pressed(['a', 'b', 'c']);
    await w.pass();
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0].text).toContain('You ended your turn without an outcome');
    for (const id of ['a', 'b', 'c']) expect(w.sent[0].text).toContain(`- ${id}:`);
    w.status(w.launched[0].id, 'idle');
    await w.pass();
    expect(w.launched).toHaveLength(2);
    expect(w.launched[1].note).toContain('taking over from an earlier session');
    w.status(w.launched[1].id, 'idle');
    for (let i = 0; i < 10; i += 1) await w.pass(30);
    expect([w.sent.length, w.launched.length]).toEqual([1, 2]);
    expect(w.progress(P).agent.problem).toContain('did not deal with 3 jobs');
    expect(w.row(P, 'a')).toMatchObject({ status: 'not-attempted', canCheckAgain: true });
    // The press is still open: nothing here counts as finished.
    expect(request(w).state).toBe('open');

    w.followUp.checkAgain(P, 'a');
    await w.pass();
    expect(w.sent).toHaveLength(2);
    expect(w.sent[1].text).not.toContain('- b:');
  });

  it('does not take the gap before a messaged agent starts for a turn that did nothing', async () => {
    const w = await pressed(['a']);
    w.turnsBeginLate = true;
    await w.pass();
    expect(w.sent).toHaveLength(1);
    await w.pass(); await w.pass(1);
    expect(w.progress(P).agent.status).toBe('working');
    expect([w.sent.length, w.launched.length]).toEqual([1, 1]);
    w.status(w.launched[0].id, 'busy');
    await w.pass(30);
    expect([w.sent.length, w.launched.length]).toEqual([1, 1]);
    w.status(w.launched[0].id, 'idle');
    await w.pass();
    expect(w.launched).toHaveLength(2);
  });

  it('waits for an agent that stopped for James\'s permission, and says so', async () => {
    const w = await pressed(['a'], false);
    w.status(w.launched[0].id, 'waiting_for_permission');
    for (let i = 0; i < 5; i += 1) await w.pass(30);
    expect(w.progress(P).agent.status).toBe('asking');
    expect([w.sent.length, w.launched.length]).toEqual([0, 1]);
    // A press meanwhile joins it.
    expect((await w.followUp.press(P))[0]).toMatchObject({ outcome: 'already-active', instanceId: w.launched[0].id });
    expect(w.launched).toHaveLength(1);
  });

  it('takes an approved permission as the same turn going on, although the session restarts and looks idle in between', async () => {
    const w = await pressed(['a']);
    const agent = w.launched[0].id;
    w.status(agent, 'waiting_for_permission');
    await w.pass(10);
    for (const status of ['respawning', 'idle'] as const) { w.status(agent, status); await w.pass(); }
    expect([w.sent.length, w.launched.length, w.progress(P).agent.status]).toEqual([0, 1, 'working']);
    w.status(agent, 'busy');
    await w.pass(10);
    expect([w.sent.length, w.launched.length]).toEqual([0, 1]);
    w.status(agent, 'idle');
    await w.pass();
    expect(w.sent).toHaveLength(1);
  });

  it('takes a session a person stopped as stopped, although it restarts afterwards', async () => {
    const w = await pressed(['a'], false);
    w.interrupt(w.launched[0].id);
    for (const status of ['respawning', 'idle'] as const) w.status(w.launched[0].id, status);
    await w.pass();
    expect(w.sent).toEqual([]);
    expect(w.progress(P).agent.problem).toContain('was stopped part-way');
    expect(w.row(P, 'a')).toMatchObject({ next: 'Harness waits for you to press Check again.', canCheckAgain: true, actor: 'you' });
  });

  it('carries on when a messaged agent is never seen to start', async () => {
    const w = await pressed(['a']);
    w.turnsBeginLate = true;
    await w.pass();
    await w.pass(3);
    expect([w.sent.length, w.launched.length]).toEqual([1, 2]);
  });

  it('does not message an agent that is idle only because its first prompt has not gone yet', async () => {
    const w = new SetAsideWorld();
    w.job('a', w.run('run', P));
    let sent = (): void => undefined;
    w.ready = new Promise<void>((resolve) => { sent = resolve; });
    await w.followUp.press(P);
    const id = w.launched[0].id;
    w.status(id, 'idle');
    await w.pass(); await w.pass(5);
    expect(w.progress(P).agent.status).toBe('starting');
    expect(w.sent).toEqual([]);
    w.status(id, 'busy');
    sent();
    await w.pass(5);
    expect(w.sent).toEqual([]);
    w.status(id, 'idle');
    await w.pass();
    expect(w.sent).toHaveLength(1);
  });

  it('gives a job that comes back hours later one new decision, with no press', async () => {
    const w = await pressed(['a']);
    w.move('a', 'queued');
    await w.pass();
    expect(w.sent).toEqual([]);
    w.move('a', 'working');
    await w.pass(180);
    w.move('a', 'parked', { parkReason: 'worker-error', detail: 'The worker stopped.' });
    await w.pass();
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0]).toMatchObject({ to: w.launched[0].id });
    expect(w.sent[0].text).toContain('The jobs below need you now.');
    expect(w.sent[0].text).toContain('- a: a. It came back to Set aside. The worker stopped.');
    expect(w.launched).toHaveLength(1);
  });

  it('leaves alone a job whose review left only what James was already asked for, and takes one that failed for another reason', async () => {
    const w = await pressed(['a']);
    w.move('a', 'verifying');
    w.repair('tool', ['a'], { state: 'verifying-origin' });
    w.repair('sign-in', ['a'], { state: 'waiting', gap: { classification: 'human-authority', requiredAction: 'Sign the test account in' } });
    w.move('a', 'parked', { parkReason: 'needs-james', detail: 'Only you can provide the sign-in.' });
    await w.pass(5);
    expect(w.sent).toEqual([]);
    expect(w.row(P, 'a')).toMatchObject({ status: 'needs-you' });
    w.move('a', 'verifying');
    w.move('a', 'parked', { parkReason: 'round-limit', detail: 'Its checks failed.' });
    await w.pass(5);
    expect(w.sent).toHaveLength(1);
  });

  it('spends no turn, write or full read on an unchanged wait', async () => {
    const w = await pressed(['a']);
    await settle(w, 'a');
    await w.pass();
    const patch = vi.spyOn(w.store.setAside, 'patchMember'), members = vi.spyOn(w.store.setAside, 'members'), patchRequest = vi.spyOn(w.store.setAside, 'patchRecord');
    w.followUp.takeChanged();
    members.mockClear();
    for (let i = 0; i < 50; i += 1) { await w.pass(10); expect(w.followUp.takeChanged()).toEqual([]); }
    expect([patch, members, patchRequest].map((spy) => spy.mock.calls.length)).toEqual([0, 0, 0]);
    expect(w.sent).toEqual([]);
  });

  it('asks once more when what a job was waiting for has changed, and not when only its note was rewritten', async () => {
    const w = await pressed(['a']);
    await settle(w, 'a');
    w.store.upsertItem({ ...w.store.getItem('a')!, detail: 'Reworded note', updatedAt: w.now + 5 });
    w.followUp.noteRun('run');
    await w.pass(5);
    expect(w.sent).toEqual([]);
    w.repair('tool', ['a'], { state: 'waiting' });
    await w.pass(5);
    expect(w.sent).toHaveLength(1);
  });

  it('waits for one job of another run and looks again when that one ends', async () => {
    const w = await pressed(['a']);
    w.job('other', w.run('elsewhere', P), { state: 'working', parkReason: null });
    const { setAsideKey } = await import('./plan-queue-set-aside-progress');
    const facts = w.scope.followed(w.launched[0].id).facts![0];
    // The key covers the wait itself, so it is worked out with the wait in place, as the report does.
    w.store.setAside.patchMember(request(w).id, 'a', (current) => ({ ...current, reason: { outcome: 'waiting-for-job', waitsFor: 'other', key: setAsideKey(facts), at: 1, explanation: 'It needs the other one first', evidence: null } }));
    w.followUp.touch(request(w).id);
    await w.pass();
    expect(w.sent).toEqual([]);
    expect(w.row(P, 'a')).toMatchObject({ status: 'held-up', next: 'Harness looks again when other finishes.' });
    w.move('other', 'landed');
    await w.pass();
    expect(w.sent).toHaveLength(1);
  });

  it('leaves a job James paused, cancelled or discarded alone', async () => {
    const w = await pressed(['a', 'b', 'c']);
    for (const id of ['a', 'b', 'c']) await settle(w, id);
    await w.pass();
    w.move('a', 'queued'); w.move('a', 'parked', { parkReason: 'cancelled' });
    w.discard('b');
    w.move('c', 'working'); w.store.upsertRun({ ...w.store.getRun('run')!, status: 'paused' }); w.followUp.noteRun('run');
    for (let i = 0; i < 5; i += 1) await w.pass(30);
    expect([w.sent, w.launched.length, w.resumed]).toEqual([[], 1, []]);
    expect(w.progress(P).counts).toEqual({ stopped: 2, paused: 1 });
  });

  it('leaves a job alone once James cancels its run, although it was already set aside, until he presses again', async () => {
    const w = await pressed(['a']);
    w.cancelRun('run');
    for (let i = 0; i < 3; i += 1) await w.pass(30);
    expect([w.sent.length, w.launched.length]).toEqual([0, 1]);
    expect(w.row(P, 'a')).toMatchObject({ status: 'stopped', reason: 'Its run was cancelled after you pressed the button.' });
    await w.followUp.press(P);
    expect(w.row(P, 'a').status).toBe('not-attempted');
    expect(w.launched).toHaveLength(2);
  });

  it('never acts while Harness is paused, shutting down or still recovering, or while the session has work of its own', async () => {
    const w = await pressed(['a']);
    w.dispatching = false;
    await w.pass();
    w.dispatching = true;
    w.background.add(w.launched[0].id);
    await w.pass(30);
    expect(w.sent).toEqual([]);
    w.background.clear();
    await w.pass();
    expect(w.sent).toHaveLength(1);
  });

  it('finishes once every job has an outcome, keeps the report readable and ends the agent\'s right to act', async () => {
    const w = await pressed(['a', 'b']);
    w.move('a', 'landed', { verdict: PASS_VERDICT });
    w.discard('b');
    await w.pass();
    expect(request(w).state).toBe('finished');
    expect(w.store.listParkedInFolder(P).filter(({ item }) => !item.discardedAt)).toEqual([]);
    expect(w.progress(P)).toMatchObject({ state: 'finished', counts: { finished: 1, stopped: 1 } });
    expect(() => w.scope.requestOf(w.launched[0].id)).toThrow('Every job from James\'s press has an outcome');
  });

  it('does not finish while a repair or its corrective job is still going', async () => {
    const w = await pressed(['a']);
    w.repair('tool', ['a'], { job: w.job('fix', w.run('repairs', P), { state: 'working', parkReason: null }) });
    await w.pass();
    expect(w.store.setAside.member(request(w).id, 'fix')).toMatchObject({ role: 'linked' });
    w.discard('a');
    await w.pass();
    expect(request(w).state).toBe('open');
    expect(w.progress(P).linked.jobs).toBe(1);
  });
});

describe('failed messages, restarts and vanished agents', () => {
  it('retries an undelivered message after five minutes, counting it so it cannot go on for ever', async () => {
    const w = await pressed(['a']);
    w.onSend = async () => { throw new Error('the session is not answering'); };
    await w.pass();
    expect(w.progress(P).agent.problem).toBe('The project agent could not be reached: the session is not answering');
    await w.pass(1);
    expect(record(w, 'a').asked?.times).toBe(2);
    for (let i = 0; i < 10; i += 1) { await w.pass(6); if (w.launched[1]) w.status(w.launched[1].id, 'idle'); }
    expect(record(w, 'a').asked?.times).toBe(3);
    expect(w.launched).toHaveLength(2);
  });

  it('carries on after a restart in the restored session, without a second agent or message', async () => {
    const w = await pressed(['a', 'b'], false);
    const old = w.sessions.get(w.launched[0].id)!;
    w.move('a', 'queued');
    w.boot([]);
    await w.pass();
    expect(w.progress(P).agent.status).toBe('gone');
    // Not back yet: Harness waits rather than starting another.
    await w.pass(2);
    expect(w.launched).toHaveLength(1);
    const restored = w.addSession(P, 'idle', { historyThreadId: old.historyThreadId });
    await w.pass(1);
    expect(request(w).ownerInstanceId).toBe(restored.id);
    expect(w.sent.map(({ to }) => to)).toEqual([restored.id]);
    expect(w.sent[0].text).not.toContain('- a:');
    expect(w.launched).toHaveLength(1);
  });

  it('starts one replacement when the agent stays away', async () => {
    const w = await pressed(['a']);
    w.boot([]);
    await w.pass(); await w.pass(4);
    expect(w.launched).toHaveLength(1);
    await w.pass(2);
    expect(w.launched).toHaveLength(2);
    await w.pass(2);
    expect(w.launched).toHaveLength(2);
  });

  it('finds the session Harness had started when it stopped before recording it', async () => {
    const w = new SetAsideWorld();
    w.job('a', w.run('run', P));
    w.onLaunch = () => new Promise<void>(() => undefined);
    void w.followUp.press(P);
    await w.settle();
    expect(request(w)).toMatchObject({ ownerInstanceId: null, record: { turn: { kind: 'start', delivered: false } } });
    const started = w.addSession(P, 'busy');
    w.onLaunch = null;
    w.boot();
    await w.pass(10);
    expect(request(w).ownerInstanceId).toBe(started.id);
    expect(w.launched).toEqual([]);
  });

  it('counts a resume a crash cut short only if the job really moved', async () => {
    const w = await pressed(['a', 'b'], false);
    const agent = w.launched[0].id;
    for (const id of ['a', 'b']) w.scope.begin(agent, 'resume-item', w.store.getItem(id)!);
    w.move('a', 'queued');
    w.boot();
    await w.pass();
    expect(Object.values(record(w, 'a').tries ?? {})).toEqual([1]);
    expect(record(w, 'b').tries).toBeUndefined();
    expect(record(w, 'b').pending).toBeUndefined();
  });

  it('holds after a person stops the agent, until they ask for another look', async () => {
    const w = await pressed(['a'], false);
    w.interrupt(w.launched[0].id);
    w.status(w.launched[0].id, 'idle');
    for (let i = 0; i < 4; i += 1) await w.pass(30);
    expect([w.sent.length, w.launched.length]).toEqual([0, 1]);
    expect(w.progress(P).agent.problem).toBe('The project agent was stopped part-way. Press Check again to carry on.');
    w.followUp.checkAgain(P);
    await w.pass();
    expect(w.sent).toHaveLength(1);
  });

  it.each(['pause', 'tool-loop-auto', 'usage-overage', 'steer', 'unknown'] as const)('carries on after a turn that ended for %s, which is no one\'s Stop', async (origin) => {
    const w = await pressed(['a'], false);
    w.interrupt(w.launched[0].id, origin);
    w.status(w.launched[0].id, 'idle');
    await w.pass();
    expect(w.sent).toHaveLength(1);
    expect(w.progress(P).agent.problem).toBeNull();
  });

  it('counts a person\'s Stop of a turn Harness was already ending', async () => {
    const w = await pressed(['a'], false);
    w.interrupt(w.launched[0].id, 'pause');
    w.interrupt(w.launched[0].id, 'mobile-gateway', 'interrupt-escalating');
    w.status(w.launched[0].id, 'cancelled');
    w.status(w.launched[0].id, 'idle');
    await w.pass();
    expect([w.sent.length, w.progress(P).agent.problem]).toEqual([0, expect.stringContaining('was stopped part-way')]);
  });

  it.each([false, true])('goes on by itself once a person sets the stopped agent going again (after a restart: %s)', async (restarted) => {
    const w = await pressed(['a'], false);
    const agent = w.launched[0].id;
    w.interrupt(agent);
    w.status(agent, 'idle');
    await w.pass();
    if (restarted) { w.boot(); await w.pass(); }
    expect(w.progress(P).agent.problem).toContain('was stopped part-way');
    w.status(agent, 'busy');
    expect(w.progress(P).agent.problem).toBeNull();
    await w.pass(10);
    expect(w.sent).toEqual([]);
    w.status(agent, 'idle');
    await w.pass();
    expect(w.sent).toHaveLength(1);
  });

  it('keeps holding a stopped agent when a repair then fails to start again', async () => {
    const w = await pressed(['a', 'b'], false);
    w.run('repairs', P);
    const repairId = w.repair('tool', ['a'], { job: w.job('fix', 'repairs'), state: 'waiting' });
    w.interrupt(w.launched[0].id);
    w.status(w.launched[0].id, 'idle');
    await w.pass();
    w.job('lease', w.run('lease-run', P, { config: { ...w.store.getRun('repairs')!.config, correctsRepairId: repairId } }), { state: 'landed', parkReason: null, verdict: PASS_VERDICT });
    let tries = 0;
    w.onResumeRepair = async () => { tries += 1; throw new Error('its folder is missing'); };
    for (let i = 0; i < 4; i += 1) await w.pass(6);
    expect(tries).toBeGreaterThan(1);
    expect(w.progress(P).agent.problem).toBe('The project agent was stopped part-way. Press Check again to carry on.');
    expect([w.sent.length, w.launched.length]).toEqual([0, 1]);
  });

  it('hands a job back to the agent when it stops again after James resumed it with what it asked for', async () => {
    const w = await pressed(['a']);
    w.repair('sign-in', ['a'], { state: 'waiting', gap: { classification: 'human-authority', requiredAction: 'Sign the test account in' } });
    w.move('a', 'parked', { parkReason: 'needs-setup' });
    await w.pass(5);
    expect(w.sent).toEqual([]);
    w.move('a', 'queued', { detail: 'Resumed by James.' });
    w.move('a', 'working'); w.move('a', 'parked', { parkReason: 'round-limit', detail: 'Its checks failed.' });
    await w.pass();
    expect(w.sent).toHaveLength(1);
    expect(w.progress(P).questions).toEqual([]);
  });

  it('tries a repair that would not start again only every five minutes, says so, and clears that once it starts', async () => {
    const w = await pressed(['a'], false);
    w.run('repairs', P);
    const repairId = w.repair('tool', ['a'], { job: w.job('fix', 'repairs'), state: 'waiting' });
    w.run('lease-run', P, { config: { ...w.store.getRun('repairs')!.config, correctsRepairId: repairId } });
    w.job('lease', 'lease-run', { state: 'landed', parkReason: null, verdict: PASS_VERDICT });
    let tries = 0;
    w.onResumeRepair = async () => { tries += 1; throw new Error('its folder is missing'); };
    await w.pass();
    for (let i = 0; i < 20; i += 1) await w.pass();
    expect(tries).toBe(1);
    expect(w.progress(P).agent.problem).toBe('A repair could not be started again after what it needed had landed. Harness tries again every few minutes. its folder is missing');
    await w.pass(6);
    expect(tries).toBe(2);
    w.onResumeRepair = null;
    await w.pass(1);
    expect(w.resumed).toEqual([]);
    await w.pass(5);
    expect(w.resumed).toEqual(['fix']);
    // The pass its start asks for.
    await w.pass();
    expect(w.progress(P).agent.problem).toBeNull();
  });

  it('stops reporting a repair that would not start once James has started it himself', async () => {
    const w = await pressed(['a'], false);
    w.run('repairs', P);
    const repairId = w.repair('tool', ['a'], { job: w.job('fix', 'repairs'), state: 'waiting' });
    w.job('lease', w.run('lease-run', P, { config: { ...w.store.getRun('repairs')!.config, correctsRepairId: repairId } }), { state: 'landed', parkReason: null, verdict: PASS_VERDICT });
    w.onResumeRepair = async () => { throw new Error('its folder is missing'); };
    await w.pass();
    expect(w.progress(P).agent.problem).toContain('its folder is missing');
    w.move('fix', 'working');
    w.store.capabilities.save({ ...w.store.capabilities.get(repairId)!, state: 'running', usedCorrectiveRuns: ['lease-run'] });
    await w.pass(); await w.pass();
    expect(w.progress(P).agent.problem).toBeNull();
  });

  it('asks for no further pass while a repair that is ready to start again is paused', async () => {
    const w = await pressed(['a'], false);
    w.run('repairs', P, { status: 'paused' });
    const repairId = w.repair('tool', ['a'], { job: w.job('fix', 'repairs'), state: 'waiting' });
    w.job('lease', w.run('lease-run', P, { config: { ...w.store.getRun('repairs')!.config, correctsRepairId: repairId } }), { state: 'landed', parkReason: null, verdict: PASS_VERDICT });
    await w.pass(); await w.pass();
    const before = w.pumps;
    for (let i = 0; i < 10; i += 1) { w.followUp.noteRun('repairs'); await w.pass(); }
    expect([w.pumps - before, w.resumed]).toEqual([0, []]);
    w.store.upsertRun({ ...w.store.getRun('repairs')!, status: 'running' });
    w.followUp.noteRun('repairs');
    await w.pass();
    expect(w.resumed).toEqual(['fix']);
  });

  it('replaces an agent that failed, and hands the jobs on only once more', async () => {
    const w = await pressed(['a'], false);
    w.status(w.launched[0].id, 'failed');
    await w.pass();
    expect(w.launched).toHaveLength(2);
    w.status(w.launched[1].id, 'failed');
    for (let i = 0; i < 6; i += 1) await w.pass(30);
    expect(w.launched).toHaveLength(2);
  });
});

describe('Stop following', () => {
  it('ends the agent\'s turn and its rights, starts nothing more and leaves running work alone', async () => {
    const w = await pressed(['a', 'b'], false);
    w.move('b', 'working');
    w.followUp.stop(P);
    expect(w.interrupted).toEqual([w.launched[0].id]);
    expect(w.withdrawn).toEqual([expect.arrayContaining(['a', 'b'])]);
    expect(w.store.getItem('b')!.state).toBe('working');
    expect(() => w.scope.assertItem(w.launched[0].id, w.store.getItem('a')!)).toThrow('James stopped Harness following this project');
    w.status(w.launched[0].id, 'idle');
    w.move('b', 'parked', { parkReason: 'worker-error' });
    for (let i = 0; i < 5; i += 1) await w.pass(30);
    w.boot();
    await w.pass(30);
    expect([w.sent.length, w.launched.length]).toEqual([0, 1]);
    expect(w.progress(P)).toMatchObject({ state: 'stopped', counts: { 'held-up': 1, 'not-attempted': 1 } });
    expect(() => w.followUp.stop(P)).toThrow('Harness is not following that project');
  });

  it('gives a delayed start no rights when Stop came first', async () => {
    const w = new SetAsideWorld();
    w.job('a', w.run('run', P));
    let open = (): void => undefined;
    w.onLaunch = () => new Promise<void>((resolve) => { open = resolve; });
    const pressing = w.followUp.press(P);
    await w.settle();
    w.followUp.stop(P);
    open();
    expect((await pressing)[0]).toMatchObject({ outcome: 'failed', message: 'Follow-up was stopped while the agent was starting.' });
    expect(w.interrupted).toEqual([w.launched[0].id]);
    expect(w.authorised).toEqual([]);
    expect(() => w.scope.requestOf(w.launched[0].id)).toThrow('James stopped');
  });

  it('leaves the turn of a delayed start alone when a new press has already taken that session on', async () => {
    const w = new SetAsideWorld();
    w.job('a', w.run('run', P));
    let release = (): void => undefined;
    const launched = new Promise<void>((resolve) => { release = resolve; });
    w.onLaunch = () => launched;
    const first = w.followUp.press(P);
    await w.settle();
    // The session exists, and works, before its own start has returned.
    const session = w.addSession(P, 'busy');
    w.addSession = () => session;
    w.followUp.stop(P);
    await w.followUp.press(P);
    release();
    await first;
    expect(w.interrupted).toEqual([]);
    expect(w.store.setAside.latest(P)).toMatchObject({ state: 'open', ownerInstanceId: session.id });
  });

  it('ends a turn that had not begun when Stop was pressed as soon as it begins, and gives up on a session that cannot be', async () => {
    for (const ends of [true, false]) {
      const w = new SetAsideWorld();
      w.job('a', w.run('run', P));
      w.ready = new Promise<void>(() => undefined);
      await w.followUp.press(P);
      const id = w.launched[0].id;
      w.status(id, 'idle');
      w.refusesInterrupt.add(id);
      w.followUp.stop(P);
      expect(w.interrupted).toHaveLength(1);
      await w.pass(); await w.pass();
      expect(w.interrupted).toHaveLength(1);
      if (ends) w.refusesInterrupt.clear();
      w.status(id, 'busy');
      for (let i = 0; i < 12; i += 1) await w.pass();
      expect(w.interrupted).toHaveLength(ends ? 2 : 6);
    }
  });

  it('messages the agent again when James stops and presses again while its turn is still ending', async () => {
    const w = await pressed(['a'], false);
    const id = w.launched[0].id;
    w.followUp.stop(P);
    w.interrupt(id, 'plan-queue-stop');
    expect((await w.followUp.press(P))[0]).toMatchObject({ outcome: 'started', instanceId: id });
    w.status(id, 'idle');
    await w.pass();
    expect(w.sent.map(({ to }) => to)).toEqual([id]);
    expect(w.progress(P).agent.problem).toBeNull();
  });

  it('ends the turn a new press joined, when that press is stopped too', async () => {
    const w = await pressed(['a'], false);
    const id = w.launched[0].id;
    w.refusesInterrupt.add(id);
    w.followUp.stop(P);
    w.refusesInterrupt.clear();
    // The new press finds the agent still at work, so it joins that turn without a message of its own.
    expect((await w.followUp.press(P))[0]).toMatchObject({ instanceId: id });
    expect(w.sent).toEqual([]);
    w.followUp.stop(P);
    expect(w.interrupted).toEqual([id, id]);
  });

  it('does not read a project whose agent has gone again and again while nothing in it needs one', async () => {
    const w = await pressed(['a']);
    await settle(w, 'a');
    w.sessions.delete(w.launched[0].id);
    await w.pass(); await w.pass();
    const members = vi.spyOn(w.store.setAside, 'members');
    for (let i = 0; i < 10; i += 1) await w.pass(10);
    expect(members).not.toHaveBeenCalled();
    expect(w.launched).toHaveLength(1);
  });

  it('tells the page when the agent\'s turn ends after James stopped the follow-up', async () => {
    const w = await pressed(['a'], false);
    const id = w.launched[0].id;
    w.followUp.stop(P);
    w.interrupt(id, 'plan-queue-stop');
    await w.pass(); await w.pass();
    const announced = () => w.followUp.takeChanged().map((project) => project.ok && [project.progress.state, project.progress.agent.status]);
    expect(announced()).toEqual([['stopped', 'working']]);
    w.status(id, 'idle');
    await w.pass();
    expect(announced()).toEqual([['stopped', 'idle']]);
    for (let i = 0; i < 3; i += 1) await w.pass();
    expect(announced()).toEqual([]);
  });

  it('never interrupts a turn James\'s own message started', async () => {
    const w = await pressed(['a'], false);
    w.personTurn.set(w.launched[0].id, w.now);
    w.followUp.stop(P);
    expect(w.interrupted).toEqual([]);
  });

  it('a new press starts a new generation, and the old session cannot act for it', async () => {
    const w = await pressed(['a']);
    const old = w.launched[0].id;
    w.followUp.stop(P);
    const [again] = await w.followUp.press(P);
    expect(again).toMatchObject({ outcome: 'started' });
    expect(request(w)).toMatchObject({ generation: 2, ownerInstanceId: w.launched[1].id });
    expect(() => w.scope.requestOf(old)).toThrow('Another session is now sorting out this project');
  });
});

describe('what the page is told', () => {
  it('announces a project once per batch, only when what it shows has changed, with rising revisions', async () => {
    const w = await pressed(['a', 'b', 'c'], false);
    const [first] = w.followUp.takeChanged();
    expect(first).toMatchObject({ ok: true, progress: { workspaceCwd: P } });
    for (const id of ['a', 'b', 'c']) w.move(id, 'queued');
    const batch = w.followUp.takeChanged();
    expect(batch).toHaveLength(1);
    const revision = (entry: typeof first): number => entry.ok ? entry.progress.revision : -1;
    expect(revision(batch[0])).toBeGreaterThan(revision(first));
    w.followUp.noteRun('run');
    expect(w.followUp.takeChanged()).toEqual([]);
    // Someone reading the page in between must not swallow the change for the others.
    w.move('a', 'working');
    w.followUp.list();
    expect(w.followUp.takeChanged()).toHaveLength(1);
  });

  it('announces a project again after a read that failed, although nothing else has changed', async () => {
    const w = await pressed(['a'], false);
    w.followUp.takeChanged();
    const members = w.store.setAside.members.bind(w.store.setAside);
    w.store.setAside.members = () => { throw new Error('corrupt row'); };
    w.followUp.touch(request(w).id);
    expect(w.followUp.takeChanged()).toMatchObject([{ ok: false }]);
    w.store.setAside.members = members;
    w.followUp.touch(request(w).id);
    expect(w.followUp.takeChanged()).toMatchObject([{ ok: true }]);
  });

  it('says nothing about projects nobody pressed for', () => {
    const w = new SetAsideWorld();
    w.job('a', w.run('run', P));
    expect(w.followUp.takeChanged()).toEqual([]);
    expect(w.followUp.list()).toEqual([]);
  });
});

