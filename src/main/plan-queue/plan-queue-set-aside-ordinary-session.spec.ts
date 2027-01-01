/** An ordinary session of James's sorting out a project's Set aside list, through the agent tools and the real coordinator. */
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG } from '@contracts/schemas/plan-queue';
import { InputTurnRegistry } from '../instance/input-turn-registry';
import type { PlanQueueToolOperations } from '../mcp/plan-queue-tools';
import { WorkAdmission } from '../work-admission/work-admission';
import { SET_ASIDE_FOLDER_METADATA } from '../../shared/utils/plan-queue-set-aside-agent';
import { PlanQueueCoordinator, type PlanQueueInstanceManagerPort } from './plan-queue-coordinator';
import { jamesAnswersNote } from './plan-queue-james-answer';
import { LIVETEST_CHILD_OWNER_KEY } from './plan-queue-livetest-child';
import { SET_ASIDE_MOVED_NOTICE } from './plan-queue-set-aside-brief';
import { SetAsideWorld } from './plan-queue-set-aside.test-helpers';
import { createPlanQueueToolOperations } from './plan-queue-tool-operations';
import { planQueueBranchName } from './plan-queue-worktree';

// The app's own settings file, which only the app can open.
vi.mock('../core/config/settings-manager', () => ({
  getSettingsManager: () => ({ get: () => 'queue-page', getAll: () => ({ planQueueAccountRules: { never: [], last: [] }, providerAccountProfiles: [], copilotAccountProfiles: [] }) }),
}));

const P = realpathSync(mkdtempSync(join(tmpdir(), 'plan-queue-ordinary-')));
for (const args of [['init', '-q', '-b', 'main'], ['-c', 'user.name=Plan Queue Test', '-c', 'user.email=plan-queue@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'base']]) execFileSync('git', args, { cwd: P });
afterAll(() => { rmSync(P, { recursive: true, force: true }); });
const NEEDS = 'Approve using the shared test tablet for this check';
interface Session { id: string; status: string; workingDirectory: string; metadata?: Record<string, unknown>; historyThreadId: string; createdAt: number; outputBuffer: { id: string; type: string; content: string }[] }

/** Puts jobs, runs and repairs in the database the coordinator reads, and keeps the clock. */
let w: SetAsideWorld;
let coordinator: PlanQueueCoordinator;
let tools: PlanQueueToolOperations;
let personTurns: InputTurnRegistry;
let sessions: Record<string, Session>;
let sent: { to: string; text: string }[];
let messages = 0;
/** What the check of a finished run waits for, and how often it was asked. */
let checking: () => Promise<void>;
let checks: number;

const session = (id: string, metadata?: Record<string, unknown>): string => {
  sessions[id] = { id, status: 'idle', workingDirectory: P, metadata, historyThreadId: `thread-${id}`, createdAt: w.now, outputBuffer: [] };
  personTurns.setReportsTurnStarts(id, () => true);
  return id;
};
/** A message reaches the session and starts its turn: James's own, or (`by` null) a notice, another agent or an automation. */
function receive(id: string, text: string, typed: boolean): void {
  const messageId = `m${(messages += 1)}`;
  w.now += 1;
  sessions[id].outputBuffer.push({ id: messageId, type: typed ? 'user' : 'system', content: text });
  personTurns.noteInput(id, { messageId, personTypedAt: typed ? w.now : null });
  personTurns.noteTurnStarted(id, 'harness-send');
  w.now += 1;
}
const typed = (id: string, text = 'Sort out the set-aside jobs.'): void => { receive(id, text, true); };
const notice = (id: string): void => { receive(id, 'A run finished.', false); };
const item = (id: string) => w.store.getItem(id)!;
const takeOver = (id = 'mine', workspace?: string) => tools.takeOverSetAside(id, workspace ? { workspace } : {});
const answer = (words: string, extra: { question?: string; item_id?: string } = {}, id = 'mine') => (async () => tools.answerSetAside(id, { item_id: 'a', answer: words, question: NEEDS, ...extra }))();
/** `a` waits for something only James can give. */
const asksJames = (origins = ['a'], requiredAction = NEEDS): string => w.repair('tablet', origins, { gap: { classification: 'human-authority', requiredAction } });

beforeEach(async () => {
  vi.useRealTimers();
  w = new SetAsideWorld();
  personTurns = new InputTurnRegistry(() => w.now);
  sessions = {}; sent = []; checks = 0; checking = async () => undefined;
  session('parent'); session('mine'); session('agent', { [SET_ASIDE_FOLDER_METADATA]: P });
  coordinator = new PlanQueueCoordinator();
  const instances: PlanQueueInstanceManagerPort = Object.assign(new EventEmitter(), {
    createInstance: async () => { throw new Error('No session expected'); },
    sendInput: async (to: string, text: string) => { if (to !== 'parent') sent.push({ to, text }); }, terminateInstance: async () => undefined,
    restartFreshInstance: async () => undefined, getInstance: (id: string) => sessions[id] as never,
    getAllInstances: () => Object.values(sessions) as never[], adoptOrphanInstance: () => false, interruptInstance: () => true,
  });
  coordinator.initialize({ store: w.store, instances, personTurns, now: () => w.now,
    worktreeCreator: { getAllSessions: () => [], createWorktree: async () => { throw new Error('No checkout expected'); }, cleanupWorktree: async () => undefined },
    selectVerifier: async () => { checks += 1; await checking(); return { ok: true, choice: { provider: 'codex' } }; }, loadAverage: () => [0, 0, 0], pumpIntervalMs: null });
  tools = createPlanQueueToolOperations(() => coordinator);
  w.run('run', P, { status: 'paused', config: { ...DEFAULT_PLAN_QUEUE_CONFIG.plans, baseBranch: 'main', verifierGates: [], postMergeGate: [] } });
  for (const id of ['a', 'b']) w.job(id, 'run', { parkReason: 'needs-setup' });
  // The list as a press left it, with the project's agent on it.
  coordinator.setAside.followUp.takeOver(P, 'agent');
  sent = [];
});
afterEach(async () => {
  coordinator.shutdown(); await coordinator._whenSettledForTesting();
  vi.restoreAllMocks(); WorkAdmission._resetForTesting();
});

describe('taking over from a session James is talking to', () => {
  it('sorts out the list once James says so, in that reply and in the turns Harness starts later', async () => {
    typed('mine');
    await expect((async () => tools.setAside('mine', {}))()).rejects.toThrow('call plan_queue_set_aside_take_over first');
    expect(await takeOver()).toMatchObject({ folder: P, jobs: 2, notOnTheList: 0, previousSessionStopped: true });
    expect(sent).toEqual([{ to: 'agent', text: SET_ASIDE_MOVED_NOTICE }]);
    expect((await tools.setAside('mine', {}) as { jobs: { itemId: string }[] }).jobs.map(({ itemId }) => itemId).sort()).toEqual(['a', 'b']);
    await tools.control('mine', { action: 'resume-item', item_id: 'a' });
    expect(item('a').state).toBe('queued');

    notice('mine');
    await tools.control('mine', { action: 'resume-item', item_id: 'b' });
    expect(item('b').state).toBe('queued');
    expect(sessions['mine'].metadata).toBeUndefined();
  });

  it('refuses a turn James did not start, with the reason and what he can do, and changes nothing', async () => {
    for (const [begin, reason] of [
      [() => undefined, 'no message from James in this session since it started'],
      [() => { notice('mine'); }, 'wasn\'t a message James typed or spoke: it was a Harness notice, an automation or another agent'],
      [() => { typed('mine'); personTurns.noteTurnStarted('mine', 'provider'); }, 'Another turn has started since James\'s message'],
      [() => { w.now += 1; personTurns.noteInput('mine', { messageId: 'waiting', personTypedAt: w.now }); }, 'Harness didn\'t see James\'s last message start this reply'],
    ] as const) {
      begin();
      const refused = takeOver();
      await expect(refused).rejects.toThrow(reason);
      await expect(refused).rejects.toThrow('James can press Sort out on the Set aside tab of the Plan Queue page');
      await expect(answer('Sort out')).rejects.toThrow(reason);
    }
    expect(coordinator.setAside.scope.owned('agent')).toBeTruthy();
    expect(sent).toEqual([]);
  });

  it('refuses the queue\'s own workers and checkers and live-test children, whatever they were sent', async () => {
    session('worker', { planQueueRole: 'worker' }); session('child', { [LIVETEST_CHILD_OWNER_KEY]: 'worker' }); session('checker');
    coordinator.registerRole('checker', { role: 'verifier', runId: 'run', itemId: 'a' });
    for (const id of ['worker', 'checker', 'child']) {
      typed(id);
      await expect(takeOver(id)).rejects.toThrow('live-test children can\'t take over sorting');
      await expect(answer('Sort out', {}, id)).rejects.toThrow('live-test children can\'t record James\'s answers');
    }
    expect(coordinator.setAside.scope.owned('agent')).toBeTruthy();
  });

  it('refuses a list that James stopped, or gave to another session, after he typed the message', async () => {
    typed('mine');
    session('other'); typed('other');
    await takeOver('other');
    await expect(takeOver()).rejects.toThrow('James gave this list to another session after he typed the message');
    w.now += 1;
    coordinator.setAside.followUp.stop(P);
    await expect(takeOver()).rejects.toThrow('James pressed Stop for this project after he typed the message');
    typed('mine');
    await expect(takeOver()).resolves.toMatchObject({ jobs: 2, previousSessionStopped: false });
  });

  it('keeps one session to one project, and an agent started for a project to that one', async () => {
    w.run('elsewhere', '/other', { status: 'paused' }); w.job('c', 'elsewhere');
    typed('mine');
    await takeOver();
    await expect(takeOver('mine', '/other')).rejects.toThrow('one session sorts out one project at a time');
    typed('agent');
    await expect(takeOver('agent', '/other')).rejects.toThrow(`This session was started to sort out ${basename(P)}`);
    await expect(takeOver('mine', '/nowhere')).rejects.toThrow('The Plan Queue has never run in that folder');
  });

  it('leaves Land anyway to its own rules', async () => {
    typed('mine');
    await takeOver();
    notice('mine');
    await expect(tools.control('mine', { action: 'land-anyway', item_id: 'a' })).rejects.toThrow(/Land anyway|message/);
    expect(item('a').state).toBe('parked');
  });
});

describe('a call from the session before it', () => {
  const started = {
    'discard-item': () => undefined,
    'resume-item': () => undefined,
    'restore-discarded': () => { execFileSync('git', ['branch', '-f', planQueueBranchName(item('a'))], { cwd: P }); w.store.upsertItem({ ...item('a'), branchName: planQueueBranchName(item('a')), discardedAt: w.now, discardedBy: 'James' }); },
  } as const;
  for (const action of Object.keys(started) as (keyof typeof started)[]) {
    for (const own of [false, true]) {
      it(`changes nothing when a ${action} from ${own ? 'a reply to James' : 'a turn Harness started'} began before the handover`, async () => {
        started[action]();
        if (own) typed('agent'); else notice('agent');
        typed('mine');
        const before = item('a');
        const late = tools.control('agent', { action, item_id: 'a' });
        const refused = expect(late).rejects.toThrow(/James told another session to take over|Another session is now sorting out/);
        await takeOver();
        await refused;
        expect(item('a')).toEqual(before);
        // Nor does one that begins afterwards.
        await expect(tools.control('agent', { action, item_id: 'a' })).rejects.toThrow('Another session is now sorting out this project');
        expect(item('a')).toEqual(before);
      });
    }
  }

  it('changes nothing when the resume was waiting for its run to be checked, even once James types to that session again', async () => {
    w.store.upsertRun({ ...w.store.getRun('run')!, status: 'completed', endedAt: w.now });
    typed('agent'); typed('mine');
    let go = (): void => undefined;
    checking = () => new Promise<void>((resolve) => { go = resolve; });
    const refused = expect(tools.control('agent', { action: 'resume-item', item_id: 'a' })).rejects.toThrow('James told another session to take over');
    await vi.waitFor(() => expect(checks).toBe(1));
    await takeOver();
    typed('agent', 'What is the time?');
    go();
    await refused;
    expect(item('a').state).toBe('parked');
  });

  it('does not move a run when that was waiting behind another control', async () => {
    typed('agent'); typed('mine');
    const pause = tools.control('parent', { action: 'pause', run_id: 'run' });
    const refused = expect(tools.moveRun('agent', 'run', 'agent')).rejects.toThrow(/James told another session to take over|Another session is now sorting out/);
    await takeOver();
    await Promise.all([pause, refused]);
    expect(w.store.getRun('run')!.parentInstanceId).toBe('parent');
  });

  it('changes nothing with the other list tools or a whole run either', async () => {
    notice('agent'); typed('mine');
    const late = [tools.clearSetAside('agent'), tools.reportSetAside('agent', { reports: [{ outcome: 'cannot-observe', item_ids: ['a'], explanation: 'It waits.', changes_when: 'Later.' }] }),
      tools.control('agent', { action: 'cancel', run_id: 'run' }), tools.discardItems('agent', ['a', 'b'])].map((call) => Promise.resolve(call).then((value) => JSON.stringify(value), (error: Error) => error.message));
    await takeOver();
    await Promise.all(late);
    expect(w.store.getRun('run')!.status).not.toBe('cancelled');
    for (const id of ['a', 'b']) {
      expect(item(id)).toMatchObject({ state: 'parked' });
      expect(item(id).discardedAt ?? null).toBeNull();
      expect(w.store.setAside.member(w.store.setAside.latest(P)!.id, id)!.record.reason).toBeUndefined();
    }
    await expect((async () => tools.setAside('agent', {}))()).rejects.toThrow('Another session is now sorting out this project');
  });
});

describe('James\'s answer to what a repair is waiting for', () => {
  const dto = (id = 'a') => coordinator.getRunDto('run')!.items.find((row) => row.id === id)!;
  const standing = (id: string) => {
    const project = coordinator.setAside.followUp.list().find((entry) => entry.ok);
    return project?.ok ? project.progress.jobs.find((job) => job.itemId === id)! : undefined;
  };

  it('keeps his whole sentence, shows it on every job that waits for it, and stops listing them as waiting for him', async () => {
    asksJames(['a', 'b']);
    expect(['a', 'b'].map((id) => standing(id)!.status)).toEqual(['needs-you', 'needs-you']);
    typed('mine', 'Have a look at the list. Yes, use the shared test tablet, but not on Friday! And tidy up.');
    expect(await answer('use the shared test tablet')).toMatchObject({ recorded: true, question: NEEDS, words: 'Yes, use the shared test tablet, but not on Friday!', resume: 'a' });
    for (const id of ['a', 'b']) {
      expect(dto(id).jamesAnswers).toMatchObject([{ question: NEEDS, words: 'Yes, use the shared test tablet, but not on Friday!' }]);
      expect(standing(id)!.status).not.toBe('needs-you');
    }
    await expect(answer('use the shared test tablet')).rejects.toThrow('not waiting for an answer from James');
    // Nothing starts by itself, and the job can now be resumed.
    expect(item('a').state).toBe('parked');
    await tools.control('mine', { action: 'resume-item', item_id: 'a' });
    expect(item('a').state).toBe('queued');
  });

  it('refuses words he did not type, and a message typed before the job asked', async () => {
    typed('mine', 'Use the tablet. Use the tablet again.');
    asksJames();
    await expect(answer('Use the tablet again')).rejects.toThrow('James typed his message before the job asked this');
    w.now += 5; typed('mine', 'Use the tablet. Use the tablet again.');
    await expect(answer('Yes, approved')).rejects.toThrow('not words from the message James typed');
    await expect(answer('Use the tab')).rejects.toThrow('not words from the message James typed');
    await expect(answer('Use the tablet')).rejects.toThrow('more than once');
    expect(dto().jamesAnswers ?? []).toEqual([]);
  });

  it('refuses a sign-in or a payment, whatever he says about it', async () => {
    const needs = ['James signs in to the test account', 'Log on to the shared tablet', 'Approve the payment for the test plan', 'James has paid for the test plan', 'Enter the verification code',
      'Approve the £40 charge for the test device', 'Approve spending 40 pounds', 'Renew the certificate order', 'Enter the code sent to your phone', 'Type the PIN for the test phone',
      'Approve the Touch ID prompt', 'Unlock the Keychain when it asks', 'Verify your identity with Apple', 'Say whether the £40 charge is fine'];
    needs.forEach((need, index) => { w.job(`own-${index}`, 'run', { parkReason: 'needs-setup' }); w.repair(`need-${index}`, [`own-${index}`], { gap: { classification: 'human-authority', requiredAction: need } }); });
    w.now += 5; typed('mine', 'Yes, go ahead with that.');
    for (const [index, question] of needs.entries()) await expect(answer('go ahead with that', { item_id: `own-${index}`, question }), question).rejects.toThrow('looks like a sign-in, a payment');
  });

  it('takes his word that he has signed in, and then lets the job be resumed', async () => {
    const question = 'Sign in to the shared test account';
    asksJames(['a'], question);
    w.now += 5; typed('mine', 'Take over. I will sign in later.');
    await takeOver();
    await expect(answer('I will sign in later', { question })).rejects.toThrow('When he has typed here that he has done it');
    await expect(tools.control('mine', { action: 'resume-item', item_id: 'a' })).rejects.toThrow('needs a decision or information from James');
    typed('mine', 'I have signed in now, carry on.');
    await answer('I have signed in now', { question });
    await tools.control('mine', { action: 'resume-item', item_id: 'a' });
    expect(item('a').state).toBe('queued');
  });

  it('lets a job resumed since it asked be resumed again without an answer, until it asks again', async () => {
    asksJames();
    typed('mine');
    const resume = () => tools.control('mine', { action: 'resume-item', item_id: 'a' });
    await expect(resume()).rejects.toThrow('needs a decision or information from James');
    w.move('a', 'queued', { detail: 'Resumed by Harness.' }); w.move('a', 'parked', { parkReason: 'round-limit' });
    await expect(resume()).rejects.toThrow('needs a decision or information from James');
    w.move('a', 'queued', { detail: 'Resumed by James.' }); w.move('a', 'parked', { parkReason: 'round-limit' });
    await expect(answer('Sort out')).rejects.toThrow('not waiting for an answer from James');
    await resume();
    expect(item('a').state).toBe('queued');
    w.move('a', 'parked', { parkReason: 'needs-setup' });
    w.now += 1; asksJames();
    await expect(resume()).rejects.toThrow('needs a decision or information from James');
  });

  it('still waits for what the repair itself needs from him, however often the job is resumed', async () => {
    const job = w.job('fix-tablet', 'run', { parkReason: 'needs-setup' });
    const saved = w.store.capabilities.get(w.repair('tablet', ['a'], { job }))!, { gap } = saved;
    w.store.capabilities.save({ ...saved, state: 'waiting', prerequisite: { itemId: job, gap: { ...gap, classification: 'human-authority', requiredAction: NEEDS }, reportedAt: w.now } });
    w.move('a', 'queued', { detail: 'Resumed by James.' }); w.move('a', 'parked', { parkReason: 'round-limit' });
    typed('mine');
    await expect(tools.control('mine', { action: 'resume-item', item_id: 'a' })).rejects.toThrow('needs a decision or information from James');
  });

  it('takes a plain fact about a page that happens to be for signing in or paying', async () => {
    const question = 'Say which heading the payment page should use';
    asksJames(['a'], question);
    w.now += 5; typed('mine', 'Call it Your order.');
    expect(await answer('Call it Your order', { question })).toMatchObject({ words: 'Call it Your order.' });
  });

  it('stops asking for a job set aside for his answer, on the page and after Stop, and asks again if it comes back', async () => {
    const note = 'Say what colour the badge should be.';
    w.job('note', 'run', { parkReason: 'needs-james', detail: note });
    typed('mine', 'Make it blue.');
    await takeOver();
    expect(dto('note').jamesAnswered).toBeUndefined();
    await answer('Make it blue', { item_id: 'note', question: note });
    expect(dto('note').jamesAnswered).toBe(true);
    coordinator.setAside.followUp.stop(P);
    w.run('later', P, { status: 'paused' });
    await expect(answer('Make it blue', { item_id: 'note', question: note })).rejects.toThrow();
    w.now += 5; w.move('note', 'working'); w.move('note', 'parked', { parkReason: 'needs-james', detail: note });
    expect(dto('note').jamesAnswered).toBeUndefined();
  });

  it('does not count one job\'s answer for another that asked the same repair for something else', async () => {
    asksJames(['a']);
    asksJames(['b'], 'Say which tablet the check should use');
    w.now += 5; typed('mine', 'Yes, that is fine.');
    await answer('that is fine');
    expect(dto('a').jamesAnswers).toHaveLength(1);
    expect(dto('b').jamesAnswers ?? []).toEqual([]);
    expect([standing('a')!.status === 'needs-you', standing('b')!.status]).toEqual([false, 'needs-you']);
  });

  it('leaves out a job whose own check for the repair has already passed', async () => {
    asksJames(['a', 'b']);
    const [{ origins }] = w.store.capabilities.linkedTo(['b']);
    w.store.capabilities.setOriginState(origins.find(({ itemId }) => itemId === 'b')!, 'passed');
    w.now += 5; typed('mine', 'Yes, that is fine.');
    await answer('that is fine');
    expect(dto('a').jamesAnswers).toHaveLength(1);
    expect(dto('b').jamesAnswers ?? []).toEqual([]);
  });

  it('gives the next worker his newest answers when there are too many to give', () => {
    const answers = Array.from({ length: 8 }, (_, index) => ({ question: `Question ${index}`, words: `Answer ${index} ${'x'.repeat(1900)}` }));
    const note = jamesAnswersNote(answers);
    expect(note).toContain('Answer 7 ');
    expect(note).not.toContain('Answer 0 ');
    expect(note.trimEnd().endsWith('</james_answers>')).toBe(true);
    expect(jamesAnswersNote(answers.slice(0, 2))).toContain('Answer 0 ');
  });

  it('asks which question he answered when the job has more than one', async () => {
    asksJames();
    w.repair('colour', ['a'], { gap: { classification: 'human-authority', requiredAction: 'Say which colour the badge should be' } });
    w.now += 5; typed('mine', 'Make it blue.');
    await expect(answer('Make it blue', { question: 'Which colour?' })).rejects.toThrow('waits for him on 2 things');
    expect(await answer('Make it blue', { question: 'Say which colour the badge should be' })).toMatchObject({ question: 'Say which colour the badge should be' });
    expect(standing('a')!.status).toBe('needs-you');
  });

  it('refuses a job that asks him nothing, and one that is not set aside', async () => {
    typed('mine', 'Carry on.');
    await expect(answer('Carry on')).rejects.toThrow('not waiting for an answer from James');
    w.move('a', 'working');
    await expect(answer('Carry on')).rejects.toThrow('not set aside');
  });
});
