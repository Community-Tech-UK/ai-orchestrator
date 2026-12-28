import { beforeEach, describe, expect, it } from 'vitest';
import { PlanQueueSetAsideReportArgsSchema } from '@contracts/schemas/plan-queue';
import { SET_ASIDE_FOLDER_METADATA } from '../../shared/utils/plan-queue-set-aside-agent';
import { SET_ASIDE_MOVED_NOTICE } from './plan-queue-set-aside-brief';
import { recordSetAsideReport } from './plan-queue-set-aside-report';
import { SetAsideWorld } from './plan-queue-set-aside.test-helpers';

const P = '/project';
let w: SetAsideWorld;
let agent: string;
/** An ordinary session of James's, with no folder marker. */
let mine: string;

const item = (id: string) => w.store.getItem(id)!;
const request = () => w.store.setAside.latest(P)!;
const ordinary = (status: 'idle' | 'busy' = 'busy') => w.addSession(P, status, { metadata: {} }).id;
const takeOver = async (session = mine) => { w.now += 1; const moved = w.followUp.takeOver(P, session); w.now += 1; await moved.ready; return moved; };
const report = (caller: string, id = 'a') => recordSetAsideReport({ store: w.store, scope: w.scope, followUp: w.followUp, now: () => w.now }, caller, PlanQueueSetAsideReportArgsSchema.parse({
  reports: [{ item_ids: [id], outcome: 'cannot-observe', explanation: 'Another person is editing the file.', changes_when: 'They commit it.' }] }));

beforeEach(async () => {
  w = new SetAsideWorld();
  w.run('run', P);
  for (const id of ['a', 'b']) w.job(id, 'run');
  await w.followUp.press(P);
  agent = w.launched[0].id;
  mine = ordinary();
});

describe('taking over a project\'s list', () => {
  it('moves the open list as it is, tells the session before it that it has stopped and ends that turn', async () => {
    const before = request();
    const { previous } = await takeOver();
    expect(previous).toBe(agent);
    expect(request()).toMatchObject({ id: before.id, state: 'open', ownerInstanceId: mine });
    expect(w.store.setAside.members(before.id).map(({ itemId }) => itemId).sort()).toEqual(['a', 'b']);
    expect(w.interrupted).toEqual([agent]);
    expect(w.sent).toEqual([{ to: agent, text: SET_ASIDE_MOVED_NOTICE }]);
    expect(w.authorised.at(-1)).toEqual({ jobs: expect.arrayContaining(['a', 'b']), agent: mine });
    expect(w.launched).toHaveLength(1);
  });

  it('leaves a turn James\'s own message started in the session before it', async () => {
    w.personTurn.set(agent, w.now);
    await takeOver();
    expect(w.interrupted).toEqual([]);
    expect(w.sent).toEqual([{ to: agent, text: SET_ASIDE_MOVED_NOTICE }]);
  });

  it('ends only a turn its own message started in an ordinary session, not other work James gave it', async () => {
    const other = ordinary();
    await takeOver();
    // James's report, then something Harness reports in the same turn: no longer his by the turn rule, but his work.
    w.status(mine, 'idle'); w.status(mine, 'busy');
    await takeOver(other);
    expect(w.interrupted).toEqual([agent]);
    expect(w.sent.at(-1)!.text).toContain('carry on with anything else James asked you to do');
    w.followUp.stop(P);
    expect(w.interrupted).toEqual([agent]);

    await takeOver();
    w.status(mine, 'idle');
    await w.pass();
    expect(w.sent.at(-1)!.to).toBe(mine);
    await takeOver(other);
    expect(w.interrupted).toEqual([agent, mine]);
  });

  it('makes a list of what is set aside now when none is open', async () => {
    w.followUp.stop(P);
    w.job('c', 'run');
    const { request: made, previous } = await takeOver();
    expect(previous).toBeNull();
    expect(w.store.setAside.members(made.id).map(({ itemId }) => itemId).sort()).toEqual(['a', 'b', 'c']);
    expect(() => w.followUp.takeOver('/never-run', mine)).toThrow('The Plan Queue has never run in that folder');
  });

  it('sends the follow-up messages to the new session, and takes its reasons, in any turn', async () => {
    await takeOver();
    w.status(mine, 'idle');
    await w.pass();
    expect(w.sent.at(-1)).toMatchObject({ to: mine });
    expect(w.sent.at(-1)!.text).toContain('- a:');
    w.scope.noteRead(mine, w.scope.followed(mine).facts!);
    expect(await report(mine)).toMatchObject({ recorded: ['a'], unhandled: ['b'] });
    w.personTurn.set(mine, w.now);
    expect(await report(mine, 'b')).toMatchObject({ recorded: ['b'], unhandled: [] });
  });

  it('has one owner at a time, and gives the list back when James asks the first session again', async () => {
    const other = ordinary();
    await takeOver();
    await takeOver(other);
    expect(w.scope.owned(other)).toBeTruthy();
    for (const session of [agent, mine]) {
      expect(w.scope.owned(session)).toBeNull();
      expect(() => w.scope.assertItem(session, item('a'))).toThrow('Another session is now sorting out this project');
      await expect(report(session)).rejects.toThrow('Another session is now sorting out this project');
    }
    await takeOver();
    expect(w.scope.owned(mine)).toBeTruthy();
    expect(w.scope.owned(other)).toBeNull();
  });

  it('keeps the new owner across a restart and when its conversation comes back under another id', async () => {
    await takeOver();
    w.boot();
    expect(w.scope.owned(mine)).toBeTruthy();
    w.boot([agent]);
    const back = w.addSession(P, 'idle', { metadata: {}, historyThreadId: `thread-${mine}` }).id;
    expect(w.scope.owned(back)).toBeTruthy();
    expect(w.scope.owned(agent)).toBeNull();
    expect(() => w.scope.assertItem(agent, item('a'))).toThrow('Another session is now sorting out this project');
  });

  it('limits the new owner on the list\'s own jobs only', async () => {
    await takeOver();
    w.job('unrelated', w.run('other', '/other'));
    expect(w.scope.assertItem(mine, item('unrelated'))).toBeNull();
    expect(() => w.scope.assertRun(mine, w.store.getRun('other')!, 'cancel')).not.toThrow();
    expect(w.scope.assertItem(mine, item('a'))).toBeTruthy();
    expect(() => w.scope.assertRun(mine, w.store.getRun('run')!, 'cancel')).toThrow('only James pauses, resumes');
    w.followUp.stop(P);
    expect(() => w.scope.assertItem(mine, item('a'))).toThrow('James stopped Harness following this project');
    expect(w.scope.assertItem(mine, item('unrelated'))).toBeNull();
  });

  it('starts a fresh agent for the list once it holds a Linear ticket\'s job the new owner may not read', async () => {
    await takeOver();
    w.job('ticket', 'run', { sourceKind: 'linear', sourceRef: 'linear:one' });
    await w.followUp.press(P);
    w.status(mine, 'idle');
    await w.pass();
    expect(w.sent.filter(({ to }) => to === mine)).toEqual([]);
    expect(w.launched).toHaveLength(2);
    expect(request().ownerInstanceId).toBe(w.launched[1].id);
  });

  it.each(['finished', 'stopped'] as const)('gives a session its second project\'s list once its first has %s', async (state) => {
    await takeOver();
    if (state === 'stopped') w.followUp.stop(P);
    else w.store.setAside.end(request().id, 'finished', w.now);
    w.job('c', w.run('second', '/a-second'));
    w.now += 1;
    const second = w.followUp.takeOver('/a-second', mine);
    w.now += 1;
    await second.ready;
    expect(w.scope.owned(mine)?.folder).toBe('/a-second');
    expect(w.scope.folderFor(mine)).toBe('/a-second');
    expect(w.scope.assertItem(mine, item('c'))).toMatchObject({ folder: '/a-second' });
    expect(await report(mine, 'c')).toBeTruthy();
    if (state === 'stopped') expect(() => w.scope.assertItem(mine, item('a'))).toThrow('James stopped Harness following this project');
  });

  it('keeps a session that has another list, or lost two, off the jobs of a list it lost', async () => {
    const refused = (id: string, runId: string): void => {
      const why = 'Another session is now sorting out this project';
      expect(() => w.scope.assertItem(mine, item(id))).toThrow(why);
      for (const action of ['adopt', 'cancel'] as const) expect(() => w.scope.assertRun(mine, w.store.getRun(runId)!, action)).toThrow(why);
      expect(() => w.scope.repairableIn(mine, w.store.getRun(runId)!)).toThrow(why);
    };
    const takeSecond = async (session: string): Promise<void> => { w.now += 1; await w.followUp.takeOver('/a-second', session).ready; w.now += 1; };
    w.job('c', w.run('second', '/a-second'));
    await takeOver();
    await takeOver(ordinary());
    await takeSecond(mine);
    refused('a', 'run');
    expect(w.scope.assertItem(mine, item('c'))).toBeTruthy();

    await takeSecond(ordinary());
    refused('a', 'run');
    refused('c', 'second');
  });

  it('holds James\'s Stop against the session that had the list when another one makes the next', async () => {
    await takeOver();
    w.followUp.stop(P);
    await takeOver(ordinary());
    expect(() => w.scope.assertItem(mine, item('a'))).toThrow('Another session is now sorting out this project');
    w.now += 1;
    w.personTurn.set(mine, w.now);
    expect(w.scope.assertItem(mine, item('a'))).toBeNull();
    await takeOver();
    w.personTurn.delete(mine);
    expect(w.scope.assertItem(mine, item('a'))).toBeTruthy();
  });

  it('holds his Stop against the project\'s own agent too, in a reply it was still giving him', async () => {
    w.personTurn.set(agent, w.now);
    w.now += 1;
    const attempt = w.scope.begin(agent, 'discard-item', item('a'))!;
    expect(attempt.allowed()).toBe(true);
    w.now += 1;
    w.followUp.stop(P);
    await takeOver();
    expect(attempt.allowed()).toBe(false);
    expect(() => w.scope.assertItem(agent, item('a'))).toThrow('Another session is now sorting out this project');
    expect(() => w.scope.assertRun(agent, w.store.getRun('run')!, 'cancel')).toThrow('Another session is now sorting out this project');
    w.now += 1;
    w.personTurn.set(agent, w.now);
    expect(w.scope.assertItem(agent, item('a'))).toBeNull();
  });

  it('allows no repairs for a run whose list moved away since the call began', async () => {
    await takeOver();
    const since = w.now;
    await takeOver(ordinary());
    w.now += 1;
    w.personTurn.set(mine, w.now);
    expect(() => w.scope.repairableIn(mine, w.store.getRun('run')!, since)).toThrow('while this call was under way');
    expect(w.scope.repairableIn(mine, w.store.getRun('run')!, w.now)).toBeUndefined();
  });

  it('says whether the session before it could be told', async () => {
    expect((await takeOver()).told).toBe(true);
    w.status(mine, 'hibernated');
    const sent = w.sent.length;
    expect(await takeOver(ordinary())).toMatchObject({ told: false });
    expect(w.sent).toHaveLength(sent);
  });

  it('joins the new owner on the next press, and adds what was set aside since', async () => {
    await takeOver();
    w.job('c', 'run');
    expect(await w.followUp.press(P)).toMatchObject([{ outcome: 'joined', added: 1, instanceId: mine }]);
    expect(w.launched).toHaveLength(1);
  });
});

describe('what the session before it still had under way', () => {
  it('changes nothing in a call that began before the handover, whoever started that turn', async () => {
    for (const typed of [false, true]) {
      if (typed) { await w.followUp.press(P); w.followUp.takeOver(P, agent); w.personTurn.set(agent, w.now); }
      const attempt = w.scope.begin(agent, 'discard-item', item('a'))!;
      expect(attempt).toMatchObject({ limited: !typed });
      expect(attempt.allowed()).toBe(true);
      await takeOver();
      expect(attempt.allowed()).toBe(false);
      expect(() => attempt.assertMoved()).toThrow(typed ? 'James told another session to take over' : 'Another session is now sorting out this project');
      attempt.end();
    }
  });

  it('changes nothing in such a call even when James types to that session again before it ends', async () => {
    w.personTurn.set(agent, w.now);
    const attempt = w.scope.begin(agent, 'resume-item', item('a'))!;
    const start = w.scope.prepareStart(agent, { glob: 'docs/plans/new_plan.md' })!;
    const since = w.now;
    await takeOver();
    w.personTurn.set(agent, w.now + 1);
    expect(attempt.allowed()).toBe(false);
    expect(() => start.recheck()).toThrow('James told another session to take over');
    expect(() => w.scope.assertRun(agent, w.store.getRun('run')!, 'resume', since)).toThrow('James told another session to take over');
    // His new message is his own instruction, so a call made after it is an ordinary one.
    w.now += 2;
    expect(w.scope.begin(agent, 'resume-item', item('a'))!.allowed()).toBe(true);
  });

  it('does not take a message typed before the handover as his instruction', async () => {
    w.personTurn.set(agent, w.now);
    await takeOver();
    expect(() => w.scope.assertItem(agent, item('a'))).toThrow('He did that after he typed the message this reply answers');
  });

  it('stops a report that was being checked when the list moved', async () => {
    w.scope.noteRead(agent, w.scope.followed(agent).facts!);
    await takeOver();
    await expect(report(agent)).rejects.toThrow('Another session is now sorting out this project');
    expect(w.store.setAside.member(request().id, 'a')!.record.reason).toBeUndefined();
  });

  it('drops a start and a message Harness had under way for the session before it', async () => {
    w = new SetAsideWorld();
    w.job('a', w.run('run', P));
    mine = ordinary();
    let go = (): void => undefined;
    w.onLaunch = () => new Promise((resolve) => { go = resolve; });
    const pressed = w.followUp.press(P);
    await w.settle();
    await takeOver();
    go();
    await pressed;
    const late = w.launched[0].id;
    expect(request().ownerInstanceId).toBe(mine);
    expect(w.interrupted).toContain(late);
    expect(w.scope.owned(late)).toBeNull();

    w.onLaunch = null;
    w.status(mine, 'idle');
    w.onSend = () => new Promise((resolve) => { go = resolve; });
    await w.pass();
    const other = ordinary();
    await takeOver(other);
    expect(request().record.turn).toBeUndefined();
    go();
    await w.settle();
    expect(request()).toMatchObject({ ownerInstanceId: other });
    expect(request().record.turn).toBeUndefined();
  });

  it('refuses a run controlled by a session that has lost the list, even one it started itself', async () => {
    const other = ordinary();
    w.run('own', P, { parentInstanceId: mine });
    w.job('c', 'own');
    w.followUp.stop(P);
    await takeOver();
    expect(() => w.scope.assertRun(mine, w.store.getRun('own')!, 'cancel')).not.toThrow();
    await takeOver(other);
    expect(() => w.scope.assertRun(mine, w.store.getRun('own')!, 'cancel')).toThrow('Another session is now sorting out this project');
  });
});

describe('why a call was refused', () => {
  it('says what Harness saw in place of James\'s message, and what he can do', async () => {
    await takeOver();
    expect(() => w.scope.assertItem(agent, item('a'))).toThrow('The last thing this session received wasn\'t a message James typed or spoke');
    expect(() => w.scope.assertItem(agent, item('a'))).toThrow('telling this session to take over sorting the list');
    expect(() => w.scope.folderFor(ordinary())).toThrow('This session is not sorting out a Set aside list. The last thing this session received');
    const typed = ordinary();
    w.personTurn.set(typed, w.now);
    expect(() => w.scope.folderFor(typed)).toThrow('call plan_queue_set_aside_take_over first');
  });

  it('never treats a session as the folder\'s agent because of who took the list', () => {
    expect(w.sessions.get(mine)!.metadata?.[SET_ASIDE_FOLDER_METADATA]).toBeUndefined();
  });
});
