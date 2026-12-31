/**
 * One press followed to its end through the real queue: its coordinator, store, repair service, agent tools and Git, with
 * stand-in sessions. The jobs have the shape James saw (three projects, 41 jobs, 40 documents) and none of their text.
 */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG, PlanQueueSetAsideProjectSchema, type PlanQueueCapabilityGap, type PlanQueueSetAsideProject, type PlanQueueSetAsideReportArgs } from '@contracts/schemas/plan-queue';
import { SET_ASIDE_FOLDER_METADATA } from '../../shared/utils/plan-queue-set-aside-agent';
import { addSetAsideCounts, setAsideCountsTotal } from '../../shared/utils/plan-queue-set-aside-status';
import type { PlanQueueToolOperations } from '../mcp/plan-queue-tools';
import { coordinator, fake, git, implement, itemIdOf, personTurns, repo, restart, store, type FakeInstance, type FakeInstances, type Script } from './plan-queue-coordinator.test-helpers';
import { newPlanQueueItem } from './plan-queue-state';
import { createPlanQueueToolOperations } from './plan-queue-tool-operations';
import type { PlanQueueItem } from './plan-queue.types';

// The app's own settings file, which only the app can open: a repair's run reads the saved checks and account rules.
vi.mock('../core/config/settings-manager', () => ({
  getSettingsManager: () => ({ get: () => 'queue-page', getAll: () => ({ planQueueAccountRules: { never: [], last: [] }, providerAccountProfiles: [], copilotAccountProfiles: [] }) }),
}));

type Turn = (agent: FakeInstance, tools: PlanQueueToolOperations, message: string) => Promise<void>;
type Report = PlanQueueSetAsideReportArgs['reports'][number];

const tools = createPlanQueueToolOperations(() => coordinator);
const folders: string[] = [];
/** What each project's agent does, turn by turn; with none left it ends its turn having done nothing. */
let turns: Map<string, Turn[]>;
let agentTurns: { folder: string; message: string }[];
/** A test can finish while a stand-in agent's turn is still going: its late report must not reach the next test. */
const unfinishedTurns: Promise<void>[] = [];
let told: PlanQueueSetAsideProject[];
/** A stand-in agent's failed expectation or refused call, which its session would otherwise swallow. */
let agentFaults: unknown[];

const folderOf = (instance: FakeInstance): string | undefined => instance.metadata?.[SET_ASIDE_FOLDER_METADATA] as string | undefined;

/** The project agent has no queue role, so the stand-in runs it as a worker would be: sort the two apart by its marker. */
function scripts(sessions: FakeInstances, worker: Script): void {
  sessions.scripts.worker = async (instance, message, all) => {
    const folder = folderOf(instance);
    if (folder === undefined) return worker(instance, message, all);
    // The shared stand-ins number their sessions; Harness stamps them with the time.
    if (instance.createdAt! < 1_000_000) instance.createdAt = Date.now();
    agentTurns.push({ folder, message });
    const turn = (async () => {
      try { await turns.get(folder)?.shift()?.(instance, tools, message); }
      catch (error) { agentFaults.push(error); }
    })();
    unfinishedTurns.push(turn);
    return turn;
  };
  // Judges the work, and proves each original check a repair was for.
  sessions.scripts.verifier = (instance) => {
    const itemId = itemIdOf(instance);
    for (const repair of store.capabilities.forOrigin(itemId)) for (const origin of store.capabilities.origins(repair.id)) {
      if (origin.itemId === itemId && origin.state === 'retrying') {
        coordinator.capabilities.reportCheck(instance.id, { item_id: itemId, repair_id: repair.id, check: origin.gap.check, evidence: 'The check ran on this build and passed.' });
      }
    }
    const person = store.capabilities.forOrigin(itemId).find((repair) => repair.gap.classification === 'human-authority');
    if (person) {
      coordinator.reportVerdict(instance.id, { item_id: itemId, verdict: 'FAIL', findings: [{ severity: 'high', confidence: 1, kind: 'needs-human', missing: person.gap.requiredAction, summary: 'Its last check could not be run.' }],
        gates_run: [], document_complete: false, need_james: [], not_checked: [] });
      return;
    }
    coordinator.reportVerdict(instance.id, { item_id: itemId, verdict: 'PASS', findings: [], gates_run: [], document_complete: true, need_james: [], not_checked: [] });
  };
}

function otherProject(name: string): string {
  const folder = join(realpathSync(mkdtempSync(join(tmpdir(), 'plan-queue-journey-'))), name);
  folders.push(folder);
  mkdirSync(folder);
  for (const args of [['init', '-q', '-b', 'main'], ['config', 'user.name', 'Plan Queue Test'], ['config', 'user.email', 'plan-queue@example.invalid'], ['config', 'commit.gpgsign', 'false']]) git(args, folder);
  writeFileSync(join(folder, '.gitignore'), '.worktrees/\n');
  git(['add', '-A'], folder); git(['commit', '-qm', 'base'], folder);
  return folder;
}

let made = 0;
/** A finished run in the folder that left these jobs set aside, each with its own small plan. */
function setAside(folder: string, names: readonly string[], patch: Partial<PlanQueueItem> = {}, runId = `run-${(made += 1)}`): string[] {
  const owner = fake.created.find((instance) => instance.role === 'parent') ?? fake.addParent();
  store.upsertRun({ id: runId, parentInstanceId: owner.id, parentHistoryThreadId: owner.historyThreadId ?? null, kind: 'plans', workspaceCwd: folder, status: 'completed',
    config: { ...DEFAULT_PLAN_QUEUE_CONFIG.plans, baseBranch: 'main', workerSlots: 6, verifierGates: [], postMergeGate: [] }, relaxation: null, workerProvider: 'claude', workerModel: null, startedAt: Date.now() - 1000, endedAt: Date.now() });
  mkdirSync(join(folder, 'docs/plans'), { recursive: true });
  return names.map((name) => {
    const document = join(folder, `docs/plans/${name}_plan.md`);
    writeFileSync(document, `# ${name}\n\n- [ ] build it\n`);
    const id = `${runId}-${name}`;
    store.upsertItem(newPlanQueueItem(id, runId, document, Date.now() - 1000, { state: 'parked', parkReason: 'round-limit', detail: 'Its checks failed.', ...patch }));
    return id;
  });
}

/** The missing setup these jobs reported while they were being worked on, through the queue's own reporting. */
async function missing(capabilityKey: string, itemIds: readonly string[], change: Partial<PlanQueueCapabilityGap> = {}): Promise<string> {
  let repairId = '';
  const run = store.getRun(store.getItem(itemIds[0]!)!.runId)!;
  store.upsertRun({ ...run, status: 'running', endedAt: null });
  for (const itemId of itemIds) {
    const item = store.getItem(itemId)!, reporter = `reporter-${itemId}`;
    store.upsertItem({ ...item, state: 'working', workerInstanceId: reporter });
    coordinator.registerRole(reporter, { role: 'worker', runId: item.runId, itemId });
    ({ repairId } = await coordinator.capabilities.reportGap(reporter, { item_id: itemId, gap: { capabilityKey, check: `${capabilityKey} for ${itemId}`, requiredAction: `Build ${capabilityKey}`,
      platform: 'macos', provider: 'codex', classification: 'capability', attempts: [{ operation: 'Looked for it', observedAt: Date.now(), result: 'It is missing.' }],
      alternative: 'No other route is allowed.', expectedResult: 'The check runs.', implementation: 'Add it with tests.', ...change } }));
    store.upsertItem({ ...item, state: 'parked', parkReason: 'needs-setup', detail: `Needs ${capabilityKey}.`, workerInstanceId: null });
  }
  store.upsertRun(run);
  return repairId;
}

const list = (): PlanQueueSetAsideProject[] => coordinator.setAside.followUp.list();
const progress = (folder: string) => {
  const found = list().find((project) => project.ok && project.progress.workspaceCwd === folder);
  if (!found?.ok) throw new Error(`No progress for ${folder}`);
  return found.progress;
};
const totals = () => addSetAsideCounts(list().flatMap((project) => project.ok ? project.progress.counts : []));
const statusOf = (folder: string, itemId: string) => progress(folder).jobs.find((job) => job.itemId === itemId)!.status;
const until = async (check: () => void): Promise<void> => {
  await vi.waitFor(() => { if (!agentFaults.length) check(); }, { timeout: 80_000, interval: 50 });
  if (agentFaults.length) throw agentFaults[0];
};
const quiet = async (): Promise<void> => { coordinator.requestPump(); await coordinator._whenSettledForTesting(); };
const cannotSee = (item_ids: string[]): Report => ({ outcome: 'cannot-observe', item_ids, explanation: 'It waits for an outside service.', changes_when: 'The service is back.' });
const readAll = async (agent: FakeInstance): Promise<string[]> => {
  const ids: string[] = [];
  for (let offset: number | null = 0; offset !== null;) {
    const page = await tools.setAside(agent.id, { offset }) as { jobs: { itemId: string }[]; nextOffset?: number | null };
    ids.push(...page.jobs.map((job) => job.itemId));
    offset = page.nextOffset ?? null;
  }
  return ids;
};

beforeEach(async () => {
  // As at every start of Harness: nothing is followed until the queue has recovered.
  await coordinator.recover();
  turns = new Map(); agentTurns = []; told = []; agentFaults = [];
  scripts(fake, implement);
  coordinator.on('set-aside-changed', (project: PlanQueueSetAsideProject) => told.push(project));
});
afterEach(async () => {
  await Promise.all(unfinishedTurns.splice(0));
  for (const folder of folders.splice(0)) rmSync(join(folder, '..'), { recursive: true, force: true });
  // A turn that ended after the test's last wait has nobody else to tell. Soft, so the shared teardown still runs.
  expect.soft(agentFaults).toEqual([]);
});

describe('one press, from start to finish', () => {
  it('accounts for all 40 documents through a failed start, a shared repair, a late failure, a restart and the last job', async () => {
    const second = otherProject('second'), third = otherProject('third');
    const setup = setAside(repo, Array.from({ length: 21 }, (_, index) => `setup-${index}`), { parkReason: 'needs-setup', detail: 'Something is missing.' });
    git(['checkout', '-qb', 'plan-queue/older', 'main']);
    writeFileSync(join(repo, 'only-here.txt'), 'work of its own\n'); git(['add', 'only-here.txt']); git(['commit', '-qm', 'older work']);
    git(['checkout', '-q', 'main']);
    const [older] = setAside(repo, ['setup-0'], { createdAt: Date.now() - 5000, branchName: 'plan-queue/older', parkReason: 'round-limit' }, 'run-older');
    const rounds = setAside(second, Array.from({ length: 15 }, (_, index) => `rounds-${index}`));
    const early = setAside(third, ['early-0', 'early-1'], { parkReason: 'worker-error', detail: 'It stopped early.' });
    const asking = setAside(third, ['asking-0', 'asking-1'], { parkReason: 'needs-james', detail: 'Which name should it use?' });
    const shared = await missing('windows-command', setup.slice(0, 2));
    const login = await missing('test-login', [setup[1]!], { classification: 'human-authority', requiredAction: 'Sign in to the test account' });

    // The third project's session cannot be started the first time.
    const create = fake.createInstance.bind(fake);
    let refuse = true;
    fake.createInstance = async (config) => {
      if (refuse && config.metadata?.[SET_ASIDE_FOLDER_METADATA] === third) throw new Error('No provider is available.');
      return create(config);
    };
    turns.set(repo, [async (agent) => {
      expect((await readAll(agent)).sort()).toEqual([...setup, older].sort());
      await tools.reportSetAside(agent.id, { reports: [cannotSee([...setup.slice(2), older!])] });
    }]);
    let lateFails = true;
    turns.set(second, [async (agent) => {
      await readAll(agent);
      await tools.control(agent.id, { action: 'resume-item', item_id: rounds[1]! });
      await tools.reportSetAside(agent.id, { reports: [cannotSee(rounds.filter((itemId) => itemId !== rounds[1]))] });
    }, async (agent, _tools, message) => {
      // The late failure: this turn is about that one job only.
      expect(message).toContain('rounds-1');
      expect(message).not.toContain('rounds-2');
      lateFails = false;
      await tools.setAside(agent.id, { item_ids: [rounds[1]!] });
      await tools.control(agent.id, { action: 'resume-item', item_id: rounds[1]! });
    }]);
    const judge = fake.scripts.verifier!;
    fake.scripts.verifier = async (instance, message, all) => {
      if (itemIdOf(instance) !== rounds[1] || !lateFails) return judge(instance, message, all);
      // The reviewer itself breaks: the job comes back to Set aside after the agent's turn has ended.
      store.upsertItem({ ...store.getItem(rounds[1]!)!, state: 'parked', parkReason: 'round-limit', detail: 'It failed again.', verifierInstanceId: null });
      coordinator.announceRun(store.getItem(rounds[1]!)!.runId);
    };

    const results = await coordinator.setAside.followUp.press();
    expect(results.map(({ workspaceCwd, outcome, jobs }) => [basename(workspaceCwd), outcome, jobs]).sort()).toEqual([[basename(repo), 'started', 22], ['second', 'started', 15], ['third', 'failed', 4]].sort());
    expect(setAsideCountsTotal(totals())).toBe(40);
    expect(progress(third).agent.problem).toContain('No provider is available.');
    expect(progress(third).jobs.map((job) => job.status).filter((status) => status === 'not-attempted')).toHaveLength(4);

    // The shared repair is built once, lands, and each job it held is checked again for itself.
    await until(() => { expect(store.getItem(setup[0]!)!.state).toBe('landed'); expect(store.getItem(setup[1]!)!.parkReason).toBe('needs-james'); });
    await until(() => expect(store.getItem(rounds[1]!)!.state).toBe('landed'));
    expect(store.capabilities.origins(shared)).toHaveLength(2);
    const repairRuns = store.listRuns(500).filter((run) => run.config.capabilityRepairId === shared);
    expect(repairRuns).toHaveLength(1);
    // The job that also needs a sign-in is not passed by the other repair, and only it asks James.
    expect(store.getItem(setup[1]!)!.state).toBe('parked');
    expect(statusOf(repo, setup[1]!)).toBe('needs-you');
    expect(progress(repo).questions.map((question) => [question.need, question.itemIds])).toEqual([['approval', [setup[1]]]]);
    expect(store.capabilities.get(login)!.state).not.toBe('resolved');
    // The older attempt still holds its own work, so its document is not finished.
    expect(progress(repo).documents.find((document) => document.itemIds.includes(older!))!.group).not.toBe('finished');
    expect(setAsideCountsTotal(totals())).toBe(40);

    // Both agents have ended their turns; nothing else changes, so nothing is spent.
    await quiet();
    expect(agentTurns.map(({ folder }) => basename(folder)).sort()).toEqual([basename(repo), 'second', 'second'].sort());
    const launched = fake.created.length;
    for (let pass = 0; pass < 5; pass += 1) await quiet();
    expect(fake.created).toHaveLength(launched);
    expect(agentTurns).toHaveLength(3);
    for (const project of told) expect(PlanQueueSetAsideProjectSchema.safeParse(project).success).toBe(true);

    // Harness restarts. The report is still open, and the third project starts on Check again.
    refuse = false;
    turns.set(third, [async (agent) => {
      await readAll(agent);
      await tools.control(agent.id, { action: 'resume-item', item_id: early[0]! });
      await tools.control(agent.id, { action: 'discard-item', item_id: early[1]! });
      await tools.reportSetAside(agent.id, { reports: [{ outcome: 'needs-james', item_ids: asking, explanation: 'Two names fit.', need: 'decision', question: 'Which name should both use?',
        recommendation: 'The shorter one.', tried: 'Read both callers.', unlocks: 'Both jobs.' }] });
    }]);
    const before = { counts: totals(), revision: progress(second).revision };
    const next = await restart(null, {});
    scripts(next, implement);
    expect(totals()).toEqual(before.counts);
    expect(progress(second).revision).toBeGreaterThanOrEqual(before.revision);
    coordinator.setAside.followUp.checkAgain(third);
    await until(() => expect(store.getItem(early[0]!)!.state).toBe('landed'));
    await quiet();
    const last = progress(third);
    expect(last.counts).toEqual({ finished: 1, stopped: 1, 'needs-you': 2 });
    expect(last.questions).toHaveLength(1);
    expect(last.questions[0]).toMatchObject({ question: 'Which name should both use?', itemIds: expect.arrayContaining(asking) });
    expect(setAsideCountsTotal(totals())).toBe(40);

    // James answers by resuming one job, and discards what is left: the report stays, and counts nothing as passed that was not.
    await coordinator.control({ action: 'resume-item', itemId: asking[0]! });
    await until(() => expect(store.getItem(asking[0]!)!.state).toBe('landed'));
    await coordinator.control({ action: 'discard-item', itemId: asking[1]! });
    await until(() => expect(progress(third).state).toBe('finished'));
    expect(progress(third).counts).toEqual({ finished: 2, stopped: 2 });
    expect(store.listParkedInFolder(third).filter(({ item }) => !item.discardedAt)).toEqual([]);
  }, 180_000);

  it('builds one thing two repairs both need once, starts each repair again by itself, and finishes both jobs', async () => {
    const [first, second] = setAside(repo, ['lease-a', 'lease-b'], { parkReason: 'needs-setup' });
    const repairs = [await missing('fixture-a', [first!]), await missing('fixture-b', [second!])];
    const own = (repairId: string) => store.capabilities.get(repairId)!;
    const lease: PlanQueueCapabilityGap = { capabilityKey: 'device-lease', check: 'Hold the device', requiredAction: 'Build a shared device lease', platform: 'macos', provider: 'codex', classification: 'capability',
      attempts: [{ operation: 'Looked for a lease', observedAt: Date.now(), result: 'There is none.' }], alternative: 'No other route is allowed.', expectedResult: 'One user at a time.', implementation: 'Add it with tests.' };
    // Each repair's worker finds the lease missing until it has merged.
    scripts(fake, async (instance, message, all) => {
      const itemId = itemIdOf(instance), repair = store.capabilities.forRepairItem(itemId);
      if (repair && !existsSync(join(repo, 'lease_plan.feature.txt'))) { await coordinator.capabilities.reportGap(instance.id, { item_id: itemId, gap: lease }); return; }
      await implement(instance, message, all);
    });
    const started = new Map<string, string>();
    const arrange: Turn = async (agent) => {
      for (const { repairItemId } of repairs.map(own)) {
        if (!repairItemId || started.has(repairItemId) || store.getItem(repairItemId)?.state !== 'parked' || !own(store.capabilities.forRepairItem(repairItemId)!.id).furtherPrerequisite) continue;
        await tools.setAside(agent.id, { item_ids: [repairItemId] });
        const plan = join(repo, 'docs/plans/lease_plan.md');
        if (!existsSync(plan)) writeFileSync(plan, '# Device lease\n\n- [ ] build it\n');
        started.set(repairItemId, (await tools.start(agent.id, { kind: 'plans', glob: 'docs/plans/lease_plan.md', corrects_item_id: repairItemId }) as { runId: string }).runId);
      }
    };
    turns.set(repo, [async (agent) => { await readAll(agent); }, arrange, arrange, arrange]);
    await coordinator.setAside.followUp.press(repo);
    await until(() => { for (const id of [first!, second!]) expect(store.getItem(id)!.state).toBe('landed'); });
    await quiet();

    // One run built the lease, for both repairs, and each repair was started again for it once.
    expect(started.size).toBe(2);
    const [leaseRun, ...others] = [...new Set(started.values())];
    expect(others).toEqual([]);
    expect(store.listRuns(500).filter((run) => run.config.correctsRepairId)).toMatchObject([{ id: leaseRun }]);
    expect(store.listRuns(500).filter((run) => run.config.capabilityRepairId)).toHaveLength(2);
    expect(repairs.map((id) => own(id).usedCorrectiveRuns)).toEqual([[leaseRun], [leaseRun]]);
    // The lease landing proved neither job: each one's own check was run again.
    expect(repairs.flatMap((id) => store.capabilities.origins(id).map((origin) => [origin.itemId, origin.verification?.evidence]))).toEqual([first, second].map((id) => [id, 'The check ran on this build and passed.']));
    expect([first, second].map((id) => progress(repo).jobs.find((job) => job.itemId === id)!.repairs.map((repair) => [repair.open, repair.text]))).toEqual([[[false, 'The repair is done.']], [[false, 'The repair is done.']]]);
    expect(progress(repo)).toMatchObject({ state: 'finished', counts: { finished: 2 }, questions: [] });
  }, 90_000);

  it('gives the next worker and reviewer what James answered, after their own instructions', async () => {
    const [job] = setAside(repo, ['tablet'], { parkReason: 'needs-setup' });
    await missing('tablet', [job!], { classification: 'human-authority', requiredAction: 'Approve using the shared test tablet' });
    const mine = fake.addParent(), typedAt = Date.now() + 1;
    personTurns.setReportsTurnStarts(mine.id, () => true);
    mine.outputBuffer.push({ id: 'typed', type: 'user', content: 'Yes, use the shared test tablet.' } as never);
    personTurns.noteInput(mine.id, { messageId: 'typed', personTypedAt: typedAt });
    personTurns.noteTurnStarted(mine.id, 'harness-send');
    await tools.takeOverSetAside(mine.id, { workspace: repo });
    await tools.answerSetAside(mine.id, { item_id: job!, answer: 'use the shared test tablet', question: 'Approve using the shared test tablet' });
    const seen: Partial<Record<'worker' | 'verifier', string>> = {}, { worker, verifier } = fake.scripts;
    fake.scripts.worker = (instance, message, all) => { seen.worker ??= instance.config.initialPrompt; return worker!(instance, message, all); };
    fake.scripts.verifier = (instance, message, all) => { seen.verifier ??= instance.config.initialPrompt; return verifier!(instance, message, all); };
    await tools.control(mine.id, { action: 'resume-item', item_id: job! });
    await until(() => expect(seen.verifier).toBeDefined());
    for (const prompt of [seen.worker, seen.verifier]) {
      expect(prompt).toContain('tablet_plan.md');
      expect(prompt).toContain('James: Yes, use the shared test tablet.');
      expect(prompt).toContain('They approve no sign-in, payment, purchase');
    }
  }, 90_000);

  it('builds what a job of a nightly run needs although that run\'s end time has passed', async () => {
    const [job] = setAside(repo, ['nightly'], { parkReason: 'needs-setup' });
    const repairId = await missing('fixture', [job!]);
    // The pass that finds nobody has allowed the repair yet.
    await quiet();
    const window = { scheduledWindow: { endsAt: Date.now() - 60_000 } }, run = store.getRun(store.getItem(job!)!.runId)!, repair = store.capabilities.get(repairId)!;
    store.upsertRun({ ...run, config: { ...run.config, ...window } });
    store.capabilities.save({ ...repair, config: { ...repair.config, ...window } });
    turns.set(repo, [async (agent) => { await readAll(agent); }]);
    await coordinator.setAside.followUp.press(repo);
    await until(() => expect(store.getItem(job!)!.state).toBe('landed'));
    await quiet();
    const repairRuns = store.listRuns(500).filter((entry) => entry.config.capabilityRepairId === repairId);
    expect(repairRuns).toMatchObject([{ status: 'completed' }]);
    expect(repairRuns[0]!.config.scheduledWindow).toBeUndefined();
    expect(progress(repo)).toMatchObject({ state: 'finished', counts: { finished: 1 } });
  }, 60_000);

  it('hands jobs an agent skipped on a long list back by name, without missing or repeating one', async () => {
    const jobs = setAside(repo, Array.from({ length: 45 }, (_, index) => `many-${String(index).padStart(2, '0')}`), { branchName: null });
    const handed: string[][] = [];
    turns.set(repo, [async (agent) => {
      const page = await tools.setAside(agent.id, {}) as { jobs: { itemId: string }[] };
      expect(page.jobs).toHaveLength(40);
      handed.push(page.jobs.map((job) => job.itemId));
      await tools.reportSetAside(agent.id, { reports: [cannotSee(handed[0]!)] });
    }, async (agent, _tools, message) => {
      const named = jobs.filter((_, index) => message.includes(`many-${String(index).padStart(2, '0')}`));
      handed.push(named);
      await tools.setAside(agent.id, { item_ids: named });
      await tools.reportSetAside(agent.id, { reports: [cannotSee(named)] });
    }]);
    const [first, repeat] = await Promise.all([coordinator.setAside.followUp.press(repo), coordinator.setAside.followUp.press(repo)]);
    expect(repeat[0]!.instanceId).toBe(first[0]!.instanceId);
    await until(() => expect(handed).toHaveLength(2));
    // The second turn names its jobs before it reports them, and the queue settling does not wait for a stand-in's turn.
    await Promise.all(unfinishedTurns);
    await quiet(); await quiet();
    expect(handed[1]).toHaveLength(5);
    expect(new Set(handed.flat()).size).toBe(45);
    expect(agentTurns).toHaveLength(2);
    expect(fake.created.filter((instance) => folderOf(instance) !== undefined)).toHaveLength(1);
    expect(progress(repo).counts).toEqual({ 'held-up': 45 });
  }, 60_000);

  it.each([['pause', 2], ['renderer-ipc', 1]] as const)('after its turn is ended by %s, has started %d agent turns', async (origin, expected) => {
    const jobs = setAside(repo, ['cut']);
    turns.set(repo, [async (agent) => { await until(() => expect(progress(repo).agent.instanceId).toBe(agent.id)); fake.interruptInstance(agent.id, origin); },
      async (agent) => { await tools.setAside(agent.id, { item_ids: jobs }); await tools.reportSetAside(agent.id, { reports: [cannotSee(jobs)] }); }]);
    await coordinator.setAside.followUp.press(repo);
    await until(() => expect(fake.interrupted).toHaveLength(1));
    await quiet(); await quiet();
    expect(agentTurns).toHaveLength(expected);
    expect(progress(repo).agent.problem).toEqual(expected === 2 ? null : expect.stringContaining('was stopped part-way'));
  }, 60_000);

  it('stops for good: a late start, a replayed action and a restored session can do nothing more, and queued work carries on', async () => {
    const [running, waiting] = setAside(repo, ['running', 'waiting']);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    scripts(fake, async (instance, message, all) => { await held; return implement(instance, message, all); });
    let agent!: FakeInstance;
    turns.set(repo, [async (instance) => {
      agent = instance;
      await readAll(instance);
      await tools.control(instance.id, { action: 'resume-item', item_id: running! });
      await held;
    }]);
    await coordinator.setAside.followUp.press(repo);
    await until(() => expect(store.getItem(running!)!.state).toBe('working'));
    coordinator.setAside.followUp.stop(repo);
    expect(fake.interrupted).toEqual([{ instanceId: agent.id, origin: 'plan-queue-stop' }]);
    await expect(tools.control(agent.id, { action: 'resume-item', item_id: waiting! })).rejects.toThrow(/stopped|not following|Sort out/i);
    await expect(tools.clearSetAside(agent.id)).rejects.toThrow();
    release();
    await until(() => expect(store.getItem(running!)!.state).toBe('landed'));
    await quiet();
    expect(store.getItem(waiting!)!).toMatchObject({ state: 'parked' });
    expect(progress(repo)).toMatchObject({ state: 'stopped', counts: { finished: 1, 'not-attempted': 1 } });
    expect(agentTurns).toHaveLength(1);
  }, 60_000);
});
