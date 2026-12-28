import { LAND_ANYWAY_AUTHORISED, NO_CHANGE_LANDED } from './plan-queue-history-store';
import { usageWaitNote } from './plan-queue-run-hold';
import { describe, expect, it } from 'vitest';
import { setAsideCountsTotal, setAsideSummaryLine } from '../../shared/utils/plan-queue-set-aside-status';
import { loadSetAsideFacts } from './plan-queue-set-aside-facts';
import { failureCause, setAsideKey } from './plan-queue-set-aside-progress';
import { PASS_VERDICT, SetAsideWorld } from './plan-queue-set-aside.test-helpers';

const P = '/project';

function world(): SetAsideWorld {
  const w = new SetAsideWorld();
  w.run('run', P);
  w.run('repairs', P);
  return w;
}

describe('how the jobs of a press stand', () => {
  it('counts the shape James saw exactly: 41 jobs, 40 documents, eight fixes queued for five of them and one running', () => {
    const w = new SetAsideWorld();
    const folders = ['/one', '/two', '/three'];
    for (const folder of folders) { w.run(`run-${folder}`, folder); w.run(`repairs-${folder}`, folder); }
    const jobs = Array.from({ length: 40 }, (_, i) => w.job(`job-${i}`, `run-${folders[i < 25 ? 0 : i < 35 ? 1 : 2]}`, { parkReason: i < 21 ? 'needs-setup' : 'round-limit' }));
    // The 41st job is an older attempt at the first document.
    w.job('older', w.run('older-run', '/one'), { sourceRef: w.store.getItem('job-0')!.sourceRef, createdAt: 1 });
    w.followUp.begin(folders, w.now);
    const fixes: [string, string[]][] = [['f1', ['job-0']], ['f2', ['job-0', 'job-1']], ['f3', ['job-1']], ['f4', ['job-2']], ['f5', ['job-3']], ['f6', ['job-3']], ['f7', ['job-4']], ['f8', ['job-4']]];
    for (const [key, origins] of fixes) w.repair(key, origins, { job: w.job(`fix-${key}`, 'repairs-/one', { state: key === 'f4' ? 'working' : 'queued', parkReason: null }) });

    const all = folders.map((folder) => w.progress(folder));
    expect(all.reduce((sum, project) => sum + project.jobs.filter((job) => job.role === 'original').length, 0)).toBe(41);
    expect(all.reduce((sum, project) => sum + setAsideCountsTotal(project.counts), 0)).toBe(40);
    // Five documents show linked work; exactly one reads as being repaired, and nothing queued does.
    const one = w.progress('/one');
    expect(one.documents.filter((document) => document.status === 'repairing').map((document) => document.itemIds)).toEqual([['job-2']]);
    expect(one.counts).toEqual({ 'in-progress': 1, waiting: 4, 'not-attempted': 20 });
    expect(w.row('/one', 'job-4').repairs).toHaveLength(2);
    expect(one.jobs.filter((job) => jobs.includes(job.itemId) && job.status === 'not-attempted')).toHaveLength(20);
    // The repairs' own jobs are followed too, but never swell the documents' total.
    w.followUp.recover();
    w.followUp.reconcile(w.now);
    const after = w.progress('/one');
    expect(after.linked).toEqual({ jobs: 8, counts: { 'in-progress': 1, waiting: 7 } });
    expect(setAsideCountsTotal(after.counts)).toBe(25);
  });

  it('says a job nobody has acted on has not been attempted, even while the agent is reading its list', async () => {
    const w = world();
    w.job('a', 'run'); w.job('b', 'run');
    await w.followUp.press(P);
    expect(w.progress(P).agent.status).toBe('working');
    expect(w.progress(P).jobs.map((job) => job.status)).toEqual(['not-attempted', 'not-attempted']);
  });

  it.each([
    ['queued', 'waiting-worker', {}], ['working', 'working', {}], ['verifying', 'reviewing', {}], ['landing', 'merging', {}],
    ['queued', 'waiting-worker', { heldAt: 5, detail: 'Paused' }],
  ] as const)('reads a job in state %s as %s', (state, status, patch) => {
    const w = world();
    w.job('a', 'run');
    w.followUp.begin([P], w.now);
    w.move('a', state, patch);
    expect(w.row(P, 'a').status).toBe(status);
  });

  it('never calls a merged job checked unless its reviewer passed everything', () => {
    const w = world();
    const cases = { passed: { verdict: PASS_VERDICT }, unchecked: {}, live: { verdict: { ...PASS_VERDICT!, documentComplete: false } }, left: { verdict: { ...PASS_VERDICT!, deferredChecks: [{ title: 'Restart the app' }] } as never } };
    for (const id of Object.keys(cases)) w.job(id, 'run');
    w.followUp.begin([P], w.now);
    for (const [id, patch] of Object.entries(cases)) w.move(id, 'landed', patch);
    const byId = Object.fromEntries(w.progress(P).jobs.map((job) => [job.itemId, [job.status, job.reason]]));
    expect(byId).toEqual({
      passed: ['landed', 'It was merged after passing its checks.'], unchecked: ['merged-open-checks', 'It was merged without passing its final check.'],
      live: ['merged-open-checks', 'Some checks in its document are still open.'], left: ['merged-open-checks', 'Still to check: Restart the app'],
    });
    expect(setAsideSummaryLine(w.progress(P).counts)).toBe('Of 4 documents, 1 finished and 3 merged with checks still open.');
  });

  it('counts a plan run one job per step as finished once every step passed, although no step closes the plan', () => {
    const w = world();
    const sourceRef = `${P}/docs/plans/steps_plan.md`, passed = { verdict: { ...PASS_VERDICT!, documentComplete: false } };
    for (const [id, section] of [['one', 1], ['two', 2]] as const) w.job(id, 'run', { sourceRef, section });
    w.followUp.begin([P], w.now);
    for (const id of ['one', 'two']) w.move(id, 'landed', passed);
    expect(setAsideSummaryLine(w.progress(P).counts)).toBe('Of 1 document, 1 finished.');
    w.move('two', 'landed', { verdict: { ...passed.verdict, deferredChecks: [{ title: 'Restart the app' }] } as never });
    expect(w.row(P, 'two')).toMatchObject({ status: 'merged-open-checks', reason: 'Still to check: Restart the app' });
  });

  it('gives the queue\'s own reason for a job no computer can take yet', () => {
    const w = world();
    w.job('a', 'run');
    w.followUp.begin([P], w.now);
    w.move('a', 'queued', { detail: 'Waiting for computer settings. Check the saved choices in Settings, Computers.' });
    expect(w.row(P, 'a')).toMatchObject({ status: 'waiting-worker', actor: 'harness', reason: 'Waiting for computer settings. Check the saved choices in Settings, Computers.', next: 'It starts by itself once that is settled.' });
    w.move('a', 'queued', { detail: 'Resumed by James.' });
    expect(w.row(P, 'a').reason).toBe('It is in the queue.');
  });

  it('sends James to the paused run that needs a repair, not to the repair Harness paused with it', () => {
    const w = world();
    w.job('a', 'run', { parkReason: 'needs-setup' });
    w.followUp.begin([P], w.now);
    const id = w.repair('tool', ['a'], { job: w.job('fix', 'repairs', { state: 'queued', parkReason: null }), autoPaused: true });
    w.followUp.followLinked(w.store.setAside.latest(P)!);
    for (const run of ['run', 'repairs']) w.store.upsertRun({ ...w.store.getRun(run)!, status: 'paused' });
    const next = 'Resume one of those runs on this page to carry on.';
    expect(w.row(P, 'fix')).toMatchObject({ status: 'paused', next });
    expect(w.row(P, 'a').repairs[0]!.text).toContain(next);
    w.store.capabilities.save({ ...w.store.capabilities.get(id)!, autoPaused: false, operatorPaused: true });
    expect(w.row(P, 'fix').next).toBe('Resume the run on this page to carry on.');
  });

  it('stops asking for a spare-time ticket to be approved again once it was, and once that attempt merged', () => {
    const w = world();
    w.store.upsertRun({ ...w.store.getRun('run')!, config: { ...w.store.getRun('run')!.config, linear: { spareTime: true } } as never });
    w.job('old', 'run', { sourceRef: 'linear:ticket', sourceKind: 'linear' });
    w.followUp.begin([P], w.now);
    expect(w.row(P, 'old')).toMatchObject({ status: 'needs-you', next: expect.stringContaining('Approve it again in Linear') });
    w.followUp.takeChanged();
    w.job('new', w.run('later', P), { sourceRef: 'linear:ticket', sourceKind: 'linear', state: 'working', parkReason: null });
    // The newer attempt's own run is what changed, so the page hears of it from there.
    expect(w.followUp.takeChanged()).toHaveLength(1);
    expect(w.row(P, 'old')).toMatchObject({ status: 'held-up', actor: 'harness', next: 'Nothing is needed until that ends.' });
    w.move('new', 'landed', { verdict: PASS_VERDICT });
    expect(w.row(P, 'old')).toMatchObject({ status: 'held-up', reason: 'A newer attempt at this ticket has merged.', next: 'Discard this one on this page once you need nothing from it.' });
    expect(w.progress(P).questions).toEqual([]);
  });

  it('keeps discarded and cancelled jobs apart from finished ones', () => {
    const w = world();
    w.job('a', 'run'); w.job('b', 'run'); w.job('c', 'run'); w.job('d', 'run');
    w.followUp.begin([P], w.now);
    // Nothing was ever built for this one, so its document is not finished by clearing it.
    w.store.setAside.patchMember(w.store.setAside.latest(P)!.id, 'd', (record) => ({ ...record, cleared: 'nothing' }));
    w.discard('d');
    w.discard('a', 'the Set aside agent (session agent-1)');
    w.store.setAside.patchMember(w.store.setAside.latest(P)!.id, 'b', (record) => ({ ...record, cleared: 'nothing-new' }));
    w.discard('b');
    w.move('c', 'queued'); w.move('c', 'parked', { parkReason: 'cancelled' });
    expect(w.progress(P).jobs.map((job) => [job.itemId, job.status, job.reason])).toEqual(expect.arrayContaining([
      ['a', 'stopped', 'It was discarded by the Set aside agent.'], ['b', 'already-included', 'It held nothing the main branch lacked, so it was cleared.'],
      ['c', 'stopped', 'It was stopped after you pressed the button.'], ['d', 'stopped', 'It held no work and its document needed nothing more from it, so it was cleared.'],
    ]));
  });

  it('says who skipped or discarded a job without the id of their session', () => {
    const w = world();
    w.job('a', 'run'); w.job('b', 'run'); w.job('c', 'run');
    w.followUp.begin([P], w.now);
    w.discard('a', 'session 9f8e-1');
    w.move('b', 'skipped', { detail: 'Skipped by the Set aside agent (session agent-1).' });
    w.move('c', 'skipped', { detail: 'Skipped by session 9f8e-1.' });
    expect(w.progress(P).jobs.map((job) => [job.itemId, job.reason])).toEqual(expect.arrayContaining([
      ['a', 'It was discarded by another session.'], ['b', 'Skipped by the Set aside agent.'], ['c', 'Skipped by another session.'],
    ]));
  });

  it('takes a job already cancelled at the press as work to do, not as a stop', () => {
    const w = world();
    w.job('a', 'run', { parkReason: 'cancelled' });
    w.followUp.begin([P], w.now);
    expect(w.row(P, 'a').status).toBe('not-attempted');
  });

  it('gives a document with an active and a blocked attempt the more urgent status and lists the other', () => {
    const w = world();
    w.job('old', w.run('older-run', P)); w.job('new', 'run', { sourceRef: w.store.getItem('old')!.sourceRef, parkReason: 'needs-setup' });
    w.followUp.begin([P], w.now);
    w.repair('tool', ['new'], { state: 'waiting', furtherPrerequisite: 'A shared device lease', job: w.job('fix', 'repairs') });
    w.move('old', 'working');
    const [document] = w.progress(P).documents;
    expect(document).toMatchObject({ status: 'working', itemIds: expect.arrayContaining(['old', 'new']) });
    expect(w.row(P, 'new')).toMatchObject({ status: 'blocked', attempt: 'latest', reason: 'The repair needs something else first: A shared device lease.' });
    expect(w.row(P, 'old').attempt).toBe('earlier');
  });

  it('shows every repair a job waits for, the one that needs James first', () => {
    const w = world();
    w.job('a', 'run', { parkReason: 'needs-setup' });
    w.followUp.begin([P], w.now);
    w.repair('build', ['a'], { job: w.job('fix', 'repairs', { state: 'working', parkReason: null }) });
    w.repair('sign-in', ['a'], { state: 'waiting', gap: { classification: 'human-authority', requiredAction: 'Sign the test account in' } });
    const row = w.row(P, 'a');
    expect(row).toMatchObject({ status: 'needs-you', actor: 'you', reason: 'Needs: Sign the test account in.' });
    expect(row.others).toEqual(['Repair in progress: Needs: Build build. A worker is building it on this computer. The check runs again when it lands.']);
    expect(w.progress(P).questions).toMatchObject([{ need: 'approval', question: 'Sign the test account in', itemIds: ['a'] }]);
  });

  it('says why a job that holds a place cannot start, who acts next and, for its repair, the same', () => {
    const w = world();
    for (const id of ['away', 'plan', 'usage', 'waits']) w.job(id, 'run', { parkReason: 'needs-setup' });
    w.followUp.begin([P], w.now);
    const remote = { nodeId: 'pc', label: 'the Windows PC', branch: 'b', lastExchangedCommit: null, turnStartCommit: null, turnId: null };
    w.move('away', 'queued', { heldAt: 1, detail: 'the Windows PC went away; waiting for it', remote: { ...remote, awaySince: 1 } } as never);
    w.move('plan', 'queued', { heldAt: 1, detail: 'the plan changed here while the job was on the Windows PC' });
    w.move('usage', 'queued', { heldAt: 1, detail: usageWaitNote('Claude has none left', false, new Date(2026, 0, 1, 3, 56).getTime()) });
    w.repair('tool', ['waits'], { job: w.job('fix', 'repairs', { state: 'queued', parkReason: null }) });
    const hold = (text: string | null) => { w.store.upsertRun({ ...w.store.getRun('repairs')!, holdReason: text }); };
    expect(w.row(P, 'away')).toMatchObject({ status: 'waiting-worker', actor: 'harness', reason: 'The Windows PC went away while the job was on it.', next: expect.stringContaining('It carries on by itself') });
    expect(w.row(P, 'plan')).toMatchObject({ status: 'needs-you', actor: 'you', reason: 'The plan changed here while the job was on the Windows PC.', next: expect.stringContaining('cancel its run on this page and press Resume') });
    expect(w.row(P, 'usage')).toMatchObject({ status: 'waiting-worker', reason: 'Its provider has no usage left. Next try at 03:56.' });
    expect(w.row(P, 'waits')).toMatchObject({ status: 'waiting-worker', next: 'The repair is waiting for a worker.' });
    hold('No new work is starting, because three jobs failed the same way. Work in progress carries on, and Harness will try one job again shortly. Last error: no space left');
    expect(w.row(P, 'waits')).toMatchObject({ status: 'waiting-worker', actor: 'harness', reason: 'The repair is held up. No new work is starting in its run, because three jobs failed the same way.' });
    hold('No new work is starting, because three jobs failed the same way. Harness has stopped trying, so fix the fault and press Resume. Last error: no space left');
    expect(w.row(P, 'waits')).toMatchObject({ status: 'needs-you', actor: 'you', reason: expect.stringContaining('The last error was: No space left.'), next: 'Harness has stopped trying. Fix the fault, then press Resume on its run.' });
  });

  it('shows a set-aside job\'s question only James may answer at once, and spends no turn on it', async () => {
    const w = world();
    w.job('a', 'run', { question: { question: 'The ticket changed. Which text?', jamesOnly: true } as never });
    await w.followUp.press(P);
    expect(w.launched).toEqual([]);
    expect(w.row(P, 'a')).toMatchObject({ status: 'needs-you', next: 'Answer it on this page.', actor: 'you' });
    expect(w.progress(P).questions).toMatchObject([{ question: 'The ticket changed. Which text?', itemIds: ['a'] }]);
  });

  it('gives an ordinary question a job was set aside with to the agent, and does not call it James\'s', async () => {
    const w = world();
    w.job('a', 'run', { parkReason: 'worker-error', detail: 'The worker stopped.', question: { question: 'Blue or green?' } as never });
    await w.followUp.press(P);
    expect(w.launched.map(({ jobs }) => jobs)).toEqual([['a']]);
    expect(w.row(P, 'a')).toMatchObject({ status: 'not-attempted', actor: 'agent' });
    expect(w.progress(P).questions).toEqual([]);
  });

  it('never calls a job merged without the final checks checked, although an older review passed it', () => {
    const w = world();
    const left = { ...PASS_VERDICT!, deferredChecks: [{ title: 'Restart the app' }] } as never;
    w.job('a', 'run', { verdict: PASS_VERDICT }); w.job('b', 'run', { verdict: left });
    w.followUp.begin([P], w.now);
    for (const id of ['a', 'b']) {
      w.store.history.recordEvent({ itemId: id, runId: 'run', fromState: 'parked', toState: 'landing', reason: LAND_ANYWAY_AUTHORISED, detailHead: null, round: 0, tokens: 0 });
      w.move(id, 'landed');
    }
    expect(w.row(P, 'a')).toMatchObject({ status: 'merged-open-checks', reason: 'It was merged without the final checks.' });
    expect(w.row(P, 'b')).toMatchObject({ status: 'merged-open-checks', reason: 'It was merged without the final checks. Still to check: Restart the app' });
  });

  it('calls a job merged after its checks when a merge without them was sent back and then reviewed', () => {
    const w = world();
    w.job('a', 'run');
    w.followUp.begin([P], w.now);
    const note = (fromState: 'parked' | 'verifying', reason: string) => w.store.history.recordEvent({ itemId: 'a', runId: 'run', fromState, toState: fromState, reason, detailHead: null, round: 0, tokens: 0 });
    note('parked', LAND_ANYWAY_AUTHORISED);
    for (const state of ['landing', 'fixing', 'awaiting-slot', 'verifying', 'landing'] as const) w.move('a', state);
    w.move('a', 'landed', { verdict: PASS_VERDICT });
    expect(w.row(P, 'a')).toMatchObject({ status: 'landed', reason: 'It was merged after passing its checks.' });
  });

  it('gives the own reason of a repair that is set aside, and hands it to the agent with it', async () => {
    const w = world();
    w.job('a', 'run', { parkReason: 'needs-setup' });
    const fix = w.job('fix', 'repairs', { detail: 'Three rounds used. The login test still fails.' });
    const repair = w.repair('tool', ['a'], { job: fix });
    w.followUp.begin([P], w.now);
    w.followUp.followLinked(w.store.setAside.latest(P)!);
    expect(w.row(P, 'fix')).toMatchObject({ status: 'held-up', reason: 'Three rounds used. The login test still fails.' });
    expect(w.row(P, 'a')).toMatchObject({ status: 'blocked', reason: 'The repair is itself set aside.' });
    w.store.capabilities.save({ ...w.store.capabilities.get(repair)!, state: 'waiting', furtherPrerequisite: 'A shared lease' });
    expect(w.row(P, 'fix')).toMatchObject({ status: 'blocked', reason: 'The repair needs something else first: A shared lease.' });
  });

  it.each([
    ['its run is paused', { state: 'queued' }, 'paused', { status: 'paused', actor: 'you', reason: 'What the repair needs first is paused.', next: 'Resume its run on this page to carry on.' }],
    ['it has a question', { state: 'needs-answer', question: { question: 'Blue or green?', options: [] } }, 'running', { status: 'needs-you', actor: 'you', reason: 'What the repair needs first has a question.', next: 'Answer it on this page.' }],
    ['a busy computer holds it', { state: 'queued', detail: 'Waiting for a computer: the PC is busy' }, 'running', { status: 'waiting-worker', reason: 'What the repair needs first is held up. Waiting for a computer: the PC is busy.' }],
    ['uncommitted changes are in its way', { state: 'landing', landingWaitPaths: ['a.ts'] }, 'running', { status: 'held-up', reason: 'What the repair needs first is ready, but uncommitted changes are in its way.' }],
    ['a worker is on it', { state: 'working' }, 'running', { status: 'blocked', next: 'That is being built now. The repair starts again when it lands.' }],
    ['it waits its turn', { state: 'queued' }, 'running', { status: 'blocked', next: 'That is waiting for a worker. The repair starts again when it lands.' }],
  ] as const)('says how what a repair needs first stands when %s', (_name, patch, runStatus, expected) => {
    const w = world();
    w.job('a', 'run', { parkReason: 'needs-setup' });
    const repair = w.repair('tool', ['a'], { job: w.job('fix', 'repairs', { parkReason: 'needs-setup' }), state: 'waiting', furtherPrerequisite: 'A shared lease' });
    w.job('lease', w.run('lease-run', P, { config: { ...w.store.getRun('repairs')!.config, correctsRepairId: repair } }), { parkReason: null, ...patch } as never);
    w.store.upsertRun({ ...w.store.getRun('lease-run')!, status: runStatus });
    w.followUp.begin([P], w.now);
    w.followUp.followLinked(w.store.setAside.latest(P)!);
    for (const id of ['a', 'fix']) expect(w.row(P, id)).toMatchObject(expected);
    // With another part of it under way, only what needs James is worth saying instead.
    if (expected.status !== 'held-up' && expected.status !== 'waiting-worker') return;
    w.job('second', 'lease-run', { state: 'working', parkReason: null });
    expect(w.row(P, 'a')).toMatchObject({ status: 'blocked', next: 'That is being built now. The repair starts again when it lands.' });
  });

  it('does not tell James to resume an attempt the queue would refuse to, because a newer one has merged', () => {
    const w = world();
    for (const id of ['empty', 'holds']) {
      w.job(id, 'run', { parkReason: 'needs-james', detail: 'What is the yearly price?', createdAt: 1, branchName: id === 'holds' ? 'queue/holds' : null });
      w.job(`${id}-newer`, w.run(`${id}-run`, P), { sourceRef: w.store.getItem(id)!.sourceRef, state: 'landed', parkReason: null, verdict: PASS_VERDICT });
    }
    w.followUp.begin([P], w.now);
    w.followUp.stop(P);
    expect(w.row(P, 'empty').next).toBe('A newer attempt has merged, so this one can\'t be resumed. Discard it on this page.');
    expect(w.row(P, 'holds').next).toBe('A newer attempt has merged, so this one can\'t be resumed. Merge it without checks or discard it on this page.');
    expect(w.progress(P).questions).toMatchObject([{ unlocks: null }]);
  });

  it('does not take a run Harness ended itself, such as at its end time, for James\'s stop', () => {
    const w = world();
    w.job('a', 'run'); w.job('b', 'run', { parkReason: 'needs-setup' });
    w.followUp.begin([P], w.now);
    const repair = w.repair('tool', ['b'], { job: w.job('fix', 'repairs'), state: 'waiting' });
    w.move('a', 'working'); w.move('a', 'parked', { parkReason: 'cancelled', detail: 'Run cancelled by the end time.' });
    for (const id of ['run', 'repairs']) w.store.upsertRun({ ...w.store.getRun(id)!, config: { ...w.store.getRun(id)!.config, cancelledByHarness: true } });
    w.cancelRun('run'); w.cancelRun('repairs');
    expect(w.row(P, 'a')).toMatchObject({ status: 'held-up', reason: 'It came back to Set aside. Run cancelled by the end time.', actor: 'agent' });
    expect(w.row(P, 'b')).toMatchObject({ status: 'blocked', actor: 'agent' });
    expect(w.row(P, 'b').repairs).toMatchObject([{ repairId: repair, open: true }]);
    // The same two runs, cancelled by James instead.
    for (const id of ['run', 'repairs']) w.store.upsertRun({ ...w.store.getRun(id)!, config: { ...w.store.getRun(id)!.config, cancelledByHarness: undefined } });
    expect(['a', 'b'].map((id) => w.row(P, id).status)).toEqual(['stopped', 'stopped']);
  });

  it('takes a job James stops for his, although Harness cancelled its run earlier and another job reopened it', () => {
    const w = world();
    w.job('a', 'run'); w.job('b', 'run');
    w.followUp.begin([P], w.now);
    for (const id of ['a', 'b']) { w.move(id, 'working'); w.move(id, 'parked', { parkReason: 'cancelled', detail: 'Run cancelled by the end time.' }); }
    // As the queue leaves it when one job of the cancelled run is resumed.
    w.store.upsertRun({ ...w.store.getRun('run')!, status: 'running', config: { ...w.store.getRun('run')!.config, cancelledByHarness: true } });
    w.move('a', 'working'); w.move('a', 'parked', { parkReason: 'cancelled', detail: 'Stopped: you closed its session. Resume carries on from the same branch.' });
    expect(w.row(P, 'a')).toMatchObject({ status: 'stopped', reason: 'It was stopped after you pressed the button.' });
    expect(w.row(P, 'b')).toMatchObject({ status: 'held-up', actor: 'agent' });
  });

  it('asks James for what a job needs until it is resumed, and again only when it is reported again', () => {
    const w = world();
    const gap = { classification: 'human-authority', requiredAction: 'Sign the test account in' } as const;
    w.job('a', 'run', { parkReason: 'needs-setup' });
    w.followUp.begin([P], w.now);
    w.repair('sign-in', ['a'], { state: 'waiting', gap });
    expect(w.row(P, 'a')).toMatchObject({ status: 'needs-you', next: 'Give what it asks for, then Resume the job.' });
    w.move('a', 'queued', { detail: 'Resumed by Harness.' }); w.move('a', 'parked', { parkReason: 'needs-setup' });
    expect(w.row(P, 'a').status).toBe('needs-you');
    w.move('a', 'queued', { detail: 'Resumed by James.' });
    expect(w.row(P, 'a').repairs).toMatchObject([{ status: 'waiting-worker', text: 'Needs: Sign the test account in. Its next check says whether it has that now.' }]);
    w.move('a', 'parked', { parkReason: 'round-limit' });
    expect(w.row(P, 'a')).toMatchObject({ status: 'held-up', actor: 'agent' });
    expect(w.progress(P).questions).toEqual([]);
    w.now += 1;
    w.repair('sign-in', ['a'], { state: 'waiting', gap });
    expect(w.row(P, 'a')).toMatchObject({ status: 'needs-you', actor: 'you' });
  });

  it('tells James to give what a job at work asks for, and to resume it only if it comes back', () => {
    const w = world();
    w.job('a', 'run', { parkReason: 'needs-setup' });
    w.followUp.begin([P], w.now);
    w.move('a', 'working');
    w.repair('sign-in', ['a'], { state: 'waiting', gap: { classification: 'human-authority', requiredAction: 'Sign the test account in' } });
    expect(w.row(P, 'a').repairs).toMatchObject([{ status: 'needs-you', text: 'Needs: Sign the test account in. Give what it asks for. If the job comes back to Set aside, Resume it then.' }]);
  });

  it('names the repair, not the job, when it is the repair that needs James', () => {
    const w = world();
    w.job('a', 'run', { parkReason: 'needs-setup' });
    w.followUp.begin([P], w.now);
    const id = w.repair('tool', ['a'], { state: 'waiting', job: w.job('fix', 'repairs', { parkReason: 'needs-setup' }), planPath: `${P}/docs/plans/fix_plan.md` });
    const repair = w.store.capabilities.get(id)!;
    w.store.capabilities.save({ ...repair, furtherPrerequisite: 'A signing key', prerequisite: { gap: { ...repair.gap, capabilityKey: 'key', classification: 'human-authority', requiredAction: 'Create the signing key' } } as never });
    w.followUp.followLinked(w.store.setAside.latest(P)!);
    expect(w.row(P, 'a')).toMatchObject({ status: 'needs-you', reason: 'The repair needs something only you can give: Create the signing key.', next: 'Give what it asks for, then Resume the repair, fix.' });
    expect(w.row(P, 'fix')).toMatchObject({ status: 'needs-you', next: 'Give what it asks for, then Resume the job.' });
  });

  it('leaves the agent an attempt that needs James once a newer one has merged, since it can\'t be resumed', () => {
    const w = world();
    w.job('old', 'run', { parkReason: 'needs-setup' });
    w.followUp.begin([P], w.now);
    w.repair('sign-in', ['old'], { state: 'waiting', gap: { classification: 'human-authority', requiredAction: 'Sign the test account in' } });
    w.job('new', w.run('later', P), { sourceRef: w.store.getItem('old')!.sourceRef, state: 'landed', parkReason: null, verdict: PASS_VERDICT });
    expect(w.row(P, 'old').actor).toBe('agent');
    expect(w.progress(P).questions).toEqual([]);
  });

  it('says a queued step waits for the step before it, not for a worker', () => {
    const w = world();
    const sourceRef = `${P}/docs/plans/steps_plan.md`;
    w.job('one', 'run', { sourceRef, section: 1 }); w.job('two', 'run', { sourceRef, section: 2 });
    w.followUp.begin([P], w.now);
    w.move('two', 'queued');
    expect(w.row(P, 'two')).toMatchObject({ status: 'held-up', actor: 'harness', reason: 'Step 1 of its plan has to merge first.', next: 'It starts by itself after that.' });
    w.move('one', 'landed', { verdict: PASS_VERDICT });
    expect(w.row(P, 'two')).toMatchObject({ status: 'waiting-worker', reason: 'It is in the queue.' });
  });

  it('says a step whose worker found nothing to change was already there, not merged unchecked', () => {
    const w = world();
    w.job('a', 'run');
    w.followUp.begin([P], w.now);
    w.store.history.recordEvent({ itemId: 'a', runId: 'run', fromState: 'verifying', toState: 'verifying', reason: NO_CHANGE_LANDED, detailHead: null, round: 0, tokens: 0 });
    w.move('a', 'landed');
    expect(w.row(P, 'a')).toMatchObject({ status: 'already-included', reason: 'Its worker found the work already done, so there was nothing to merge.' });
  });

  it('says a repair is done only when it is, not when this job stopped waiting for it', () => {
    const w = world();
    w.job('a', 'run', { parkReason: 'needs-setup' });
    w.followUp.begin([P], w.now);
    const repair = w.repair('tool', ['a'], { job: w.job('fix', 'repairs', { state: 'working', parkReason: null }) });
    w.store.capabilities.setOriginState(w.store.capabilities.origins(repair)[0]!, 'withdrawn');
    expect(w.row(P, 'a').repairs).toMatchObject([{ open: false, text: 'This job no longer waits for the repair.' }]);
    w.move('fix', 'landed', { verdict: PASS_VERDICT });
    expect(w.row(P, 'a').repairs).toMatchObject([{ open: false, text: 'The repair is done.' }]);
  });

  it('counts the same failing place as one cause however a reviewer writes its line', () => {
    const w = world();
    const cause = (file: string) => failureCause({ item: { ...w.store.getItem(w.job('x', 'run'))!, verdict: { ...PASS_VERDICT, verdict: 'FAIL', findings: [{ kind: 'code', file }] } as never }, member: { record: {} } as never, links: [], answers: [] });
    const [first, ...rest] = ['src/a.ts', 'src/a.ts:12', 'src/a.ts:12-20', 'src/a.ts:12:5', 'src/a.ts:12, 30', 'src/a.ts#L12', 'src/a.ts#L12-L20'].map(cause);
    expect(new Set(rest)).toEqual(new Set([first]));
    expect(cause('src/b2.ts')).not.toBe(first);
  });

  it('asks James only once the agent has had its look at a job set aside for him', () => {
    const w = world();
    w.job('a', 'run', { parkReason: 'needs-james', detail: 'What is the yearly price?' });
    w.followUp.begin([P], w.now);
    expect(w.row(P, 'a')).toMatchObject({ status: 'not-attempted', reason: 'What is the yearly price?', actor: 'agent' });
    expect(w.progress(P).questions).toEqual([]);
    w.followUp.stop(P);
    expect(w.row(P, 'a')).toMatchObject({ status: 'needs-you', actor: 'you' });
    expect(w.progress(P).questions).toMatchObject([{ need: 'approval', question: 'What is the yearly price?', itemIds: ['a'] }]);
  });

  it('once James stops the follow-up, promises nothing that only the follow-up would have done', () => {
    const w = world();
    for (const id of ['agent', 'corrected', 'building', 'waits', 'unseen']) w.job(id, 'run', { parkReason: 'needs-setup' });
    w.job('other', 'repairs', { state: 'working', parkReason: null });
    w.followUp.begin([P], w.now);
    w.repair('one', ['agent'], { state: 'waiting' });
    const two = w.repair('two', ['corrected'], { job: w.job('fix-two', 'repairs'), state: 'waiting' });
    w.job('lease', w.run('lease-run', P, { config: { ...w.store.getRun('repairs')!.config, correctsRepairId: two } }), { state: 'working', parkReason: null });
    w.repair('three', ['building'], { job: w.job('fix-three', 'repairs', { state: 'working', parkReason: null }) });
    const id = w.store.setAside.latest(P)!.id, facts = loadSetAsideFacts(w.store, id);
    const reason = (itemId: string, rest: object) => w.store.setAside.patchMember(id, itemId, (record) => ({ ...record,
      reason: { key: setAsideKey(facts.find(({ member }) => member.itemId === itemId)!), at: 1, explanation: 'It comes first.', evidence: null, ...rest } as never }));
    reason('waits', { outcome: 'waiting-for-job', waitsFor: 'other' });
    reason('unseen', { outcome: 'cannot-observe', changesWhen: 'The file is saved' });
    const shown = () => Object.fromEntries(['agent', 'corrected', 'building', 'waits', 'unseen'].map((job) => { const { actor, next, canCheckAgain } = w.row(P, job); return [job, [actor, next, canCheckAgain]]; }));
    const building = ['harness', 'A worker is building it on this computer. The check runs again when it lands.', false];
    expect(shown()).toEqual({
      agent: ['agent', expect.stringContaining('The project agent'), false], corrected: ['harness', 'That is being built now. The repair starts again when it lands.', false], building,
      waits: ['harness', 'Harness looks again when other finishes.', false], unseen: ['you', 'Harness can\'t see when this changes: The file is saved. Press Check again once it has.', true],
    });
    w.followUp.stop(P);
    const stopped = 'Follow-up has stopped. Press Sort out again to go on.';
    // The repair already under way carries on, and so does what it says.
    expect(shown()).toEqual({ agent: ['you', stopped, false], corrected: ['you', stopped, false], building, waits: ['you', stopped, false],
      unseen: ['you', `Harness can't see when this changes: The file is saved. ${stopped}`, false] });
  });

  it('asks one shared question once, for every job it holds up', () => {
    const w = world();
    w.job('a', 'run'); w.job('b', 'run');
    w.followUp.begin([P], w.now);
    w.repair('sign-in', ['a', 'b'], { state: 'waiting', gap: { classification: 'human-authority', requiredAction: 'Sign the test account in' } });
    expect(w.progress(P).questions).toHaveLength(1);
    expect(w.progress(P).questions[0].itemIds.sort()).toEqual(['a', 'b']);
  });

  it('separates jobs paused, held for a question and waiting for someone\'s uncommitted changes', () => {
    const w = world();
    for (const id of ['asks', 'edits']) w.job(id, 'run');
    w.run('stopped', P, { status: 'paused' });
    w.job('in-paused-run', 'stopped');
    w.followUp.begin([P], w.now);
    w.move('asks', 'needs-answer', { question: { question: 'Blue or green?' } as never });
    w.move('edits', 'landing', { landingWaitPaths: ['src/a.ts'], detail: 'Waiting for uncommitted changes' } as never);
    const status = Object.fromEntries(w.progress(P).jobs.map((job) => [job.itemId, job.status]));
    expect(status).toMatchObject({ asks: 'needs-you', edits: 'held-up', 'in-paused-run': 'paused' });
  });

  it('keeps a project whose progress cannot be read apart from the others', () => {
    const w = world();
    w.job('a', 'run'); w.job('b', w.run('other', '/broken'));
    w.followUp.begin([P, '/broken'], w.now);
    const broken = w.store.setAside.latest('/broken')!.id;
    const members = w.store.setAside.members.bind(w.store.setAside);
    w.store.setAside.members = (id) => { if (id === broken) throw new Error('corrupt row'); return members(id); };
    expect(w.followUp.list()).toMatchObject([{ ok: false, workspaceCwd: '/broken', message: 'Could not check progress.' }, { ok: true, progress: { workspaceCwd: P } }]);
  });

  it('reads the same number of rows from the database however many jobs a press covered', () => {
    const reads = (jobs: number): number => {
      const w = world();
      for (let i = 0; i < jobs; i += 1) w.job(`job-${i}`, 'run');
      w.followUp.begin([P], w.now);
      let count = 0;
      const prepare = w.db.prepare.bind(w.db);
      w.db.prepare = ((sql: string) => { count += 1; return prepare(sql); }) as typeof w.db.prepare;
      w.followUp.list();
      return count;
    };
    expect(reads(120)).toBe(reads(3));
  });

  it('reads no more for many jobs that each wait for a repair with work of its own', () => {
    const reads = (jobs: number): number => {
      const w = world();
      for (let i = 0; i < jobs; i += 1) {
        const repair = w.repair(`tool-${i}`, [w.job(`job-${i}`, 'run', { parkReason: 'needs-setup' })], { job: w.job(`fix-${i}`, 'repairs'), state: 'waiting' });
        w.job(`lease-${i}`, w.run(`lease-run-${i}`, P, { config: { ...w.store.getRun('repairs')!.config, correctsRepairId: repair } }), { state: 'working', parkReason: null });
      }
      w.followUp.begin([P], w.now);
      let count = 0;
      const prepare = w.db.prepare.bind(w.db);
      w.db.prepare = ((sql: string) => { count += 1; return prepare(sql); }) as typeof w.db.prepare;
      expect(w.progress(P).jobs[0]).toMatchObject({ status: 'blocked' });
      return count;
    };
    expect(reads(40)).toBe(reads(2));
  });
});
