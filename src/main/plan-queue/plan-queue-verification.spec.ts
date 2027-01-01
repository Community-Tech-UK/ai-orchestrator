import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG, type PlanQueueVerdict } from '@contracts/schemas/plan-queue';
import type { SqliteDriver } from '../db/sqlite-driver';
import { createSqliteWasmDatabase, initSqliteWasm } from '../db/sqlite-wasm-driver';
import { runLoopMigrations } from '../orchestration/loop-schema';
import { gitExec } from '../workspace/git/git-exec';
import { branchHoldsNoChange } from './plan-queue-git';
import { NOT_RUN_RETRY_MS, PlanQueueGateRunner } from './plan-queue-gate-receipts';
import { ChecklistTurns } from './plan-queue-checklist-turns';
import type { PlanQueueFlowHost } from './plan-queue-host';
import { newPlanQueueItem } from './plan-queue-state';
import { documentContentSha256, recordRepeatedFindingObservation } from './plan-queue-progress';
import { PlanQueueStore } from './plan-queue-store';
import { PlanQueueVerification } from './plan-queue-verification';
import { PlanQueueWorkerSessions } from './plan-queue-worker-sessions';
import type { PlanQueueItem } from './plan-queue.types';

/** What the mocked branch changed against its base (`describeChangeScope` reads these three diffs); `deleted` are removed paths. */
const branch = vi.hoisted(() => {
  const state = { files: [] as string[], deleted: [] as string[] };
  const git = async (args: string[]): Promise<string> => {
    if (args[0] === 'status') return '';
    if (args[0] === 'diff' && args.includes('--numstat')) return state.files.map(file => `1\t0\t${file}`).join('\n');
    if (args[0] === 'diff' && args.includes('--name-only')) return state.deleted.join('\n');
    if (args[0] === 'diff' && args.includes('-U0')) return '';
    return args.some(arg => arg.startsWith('refs/heads/')) ? 'base' : 'head';
  };
  return Object.assign(state, { git });
});
vi.mock('../workspace/git/git-exec', async original => ({ ...await original<typeof import('../workspace/git/git-exec')>(),
  gitExec: vi.fn(branch.git) }));
vi.mock('./plan-queue-git', () => ({ branchHoldsNoChange: vi.fn(async () => false) }));
let root: string;
let db: SqliteDriver;
let store: PlanQueueStore;
let host: PlanQueueFlowHost;
const pass: PlanQueueVerdict = { verdict: 'PASS', findings: [], gatesRun: [], documentComplete: true, needJames: [], notChecked: [] };
beforeAll(() => initSqliteWasm());
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'queue-check-policy-'));
  const sourceRef = join(root, 'work_plan.md'); writeFileSync(sourceRef, '# Work\n- [ ] Keep this criterion\n');
  db = createSqliteWasmDatabase(':memory:'); runLoopMigrations(db); store = new PlanQueueStore(db);
  store.upsertRun({ id: 'run', parentInstanceId: 'parent', parentHistoryThreadId: null, kind: 'plans', workspaceCwd: root,
    status: 'running', config: { ...DEFAULT_PLAN_QUEUE_CONFIG.plans, verifierGates: ['check'], baseBranch: 'main' },
    workerProvider: 'claude', workerModel: null, relaxation: null, startedAt: 1, endedAt: null });
  store.upsertItem(newPlanQueueItem('item', 'run', sourceRef, 1, { state: 'verifying', branchName: 'queue/test',
    checkpointCommit: 'head', worktreePath: root, workerInstanceId: 'worker' }));
  host = { store, history: store.history, getRun: (id: string) => store.getRun(id)!, getItem: (id: string) => store.getItem(id)!,
    save: (item: PlanQueueItem) => { store.upsertItem(item); return item; }, checksAdmitted: () => true,
    tracker: { isShuttingDown: () => false }, worktrees: {
      withBaseline: async (_repo: string, _sha: string, action: (cwd: string) => Promise<unknown>) => action('/baseline') },
  } as unknown as PlanQueueFlowHost;
});
afterEach(() => { db.close(); rmSync(root, { recursive: true, force: true }); });

describe('queue verification policy', () => {
  it('runs the portable prefix once, waits for the approved Mac and invalidates a changed document', async () => {
    const lint = 'npm run lint', full = 'npm run test:quiet', custom = 'check-project';
    const run = host.getRun('run');
    const commands = [lint, full, custom];
    store.upsertRun({ ...run, config: { ...run.config, verifierGates: commands } });
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { 'test:quiet': 'node scripts/run-tests-quiet.js' } }));
    let macReady = false, localReady = false;
    const remote = {
      strictPlacement: () => true, checking: new Map<string, string>(),
      checkPlacement: (_item: PlanQueueItem, _run: typeof run, parts = commands) => {
        if (parts.length === 1 && parts[0] === lint) return { kind: 'there', nodeName: 'pc' };
        if (parts.length === 1 && parts[0] === full && macReady) return { kind: 'there', nodeName: 'mac' };
        if (parts.length === 1 && parts[0] === custom && localReady) return { kind: 'here' };
        return { kind: 'wait', reason: 'Waiting for permission.' };
      },
    };
    Object.assign(host, { remote });
    const routes: string[] = [];
    const policy = createPolicy(createGates(async (program, _dir, _signal, env, args) => {
      const where = env?.['AIO_QUEUE_CHECK_NODE'];
      if (where === 'pc') {
        expect(args?.slice(4)).toEqual([lint]);
        writeFileSync(args![2]!, JSON.stringify({ ranOn: 'Windows', ranOnNode: where,
          checks: [{ command: lint, exitCode: 0, durationMs: 1, output: 'ok' }] }));
      } else if (where === 'mac') {
        expect(args?.[0]).toContain('run-tests-quiet.js');
      } else {
        expect(program).toBe(custom);
        expect(env?.['AIO_REMOTE_CHECKS']).toBe('off');
      }
      routes.push(where ?? 'local');
      return { exitCode: 0, output: where === 'mac' ? '1 test passed\nAIO_QUEUE_RAN_ON_NODE="mac"\nRan on test Mac in 1s.' : 'ok' };
    }));
    const prepare = () => policy.prepare(host.getItem('item'));
    expect((await prepare()).kind).toBe('wait');
    expect(routes).toEqual(['pc']);
    expect(policy.hasSavedChecks('item')).toBe(false);
    expect((await prepare()).kind).toBe('wait');
    expect(routes).toEqual(['pc']);
    writeFileSync(host.getItem('item').sourceRef, '# Work\n- [ ] A different check\n');
    macReady = true;
    expect((await prepare()).kind).toBe('wait');
    expect(routes).toEqual(['pc', 'pc', 'mac']);
    expect(host.getItem('item').round).toBe(0);
    localReady = true;
    expect((await prepare()).kind).toBe('ready');
    expect(routes).toEqual(['pc', 'pc', 'mac', 'local']);
    expect(policy.reviewInput('item').receipts.map(r => r.command)).toEqual(commands);
  });

  it.each([
    ['the PC had no free slot', false, undefined],
    ['the connection to the PC was lost during the run', false, undefined],
    ['this work has no snapshot', true, NOT_RUN_RETRY_MS],
  ])('runs on the computer the scheduler chose and, when that says "%s", leaves the right one of the two waiting', async (reason, pcStillFree, retryMs) => {
    const run = host.getRun('run');
    store.upsertRun({ ...run, config: { ...run.config, verifierGates: ['npm run test:quiet'] } });
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { 'test:quiet': 'node scripts/run-tests-quiet.js' } }));
    Object.assign(host, { remote: { strictPlacement: () => false, checking: new Map<string, string>() } });
    const turns = new ChecklistTurns();
    turns.take('item', { kind: 'there', nodeName: 'pc' });
    const nodes: (string | undefined)[] = [];
    const gates = createGates(async (_program, _dir, _signal, env) => { nodes.push(env?.['AIO_QUEUE_CHECK_NODE']); return { exitCode: 69, output: `Not run: ${reason}` }; });
    const policy = new PlanQueueVerification(host, gates, { lock: async (_id, action) => action(), waiting: () => false }, turns);
    const outcome = await policy.prepare(host.getItem('item'));
    expect(nodes).toEqual(['pc']);
    expect(outcome).toMatchObject({ kind: 'wait', detail: expect.stringContaining(reason) });
    expect((outcome as { retryMs?: number }).retryMs).toBe(retryMs);
    expect(turns.hasRoom('another', { nodeName: 'pc', platform: 'linux', slots: 3 })).toBe(pcStillFree);
  });

  it.each([['there', ['pc']], ['here', []]] as const)('while this Mac is too busy, runs only a checklist the scheduler sent elsewhere (%s)', async (kind, expected) => {
    const run = host.getRun('run');
    store.upsertRun({ ...run, config: { ...run.config, verifierGates: ['npm run test:quiet'] } });
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { 'test:quiet': 'node scripts/run-tests-quiet.js' } }));
    Object.assign(host, { checksAdmitted: (_run: unknown, otherComputer?: boolean) => otherComputer === true,
      remote: { strictPlacement: () => false, checking: new Map<string, string>() } });
    const turns = new ChecklistTurns();
    turns.take('item', kind === 'there' ? { kind, nodeName: 'pc' } : { kind });
    const nodes: (string | undefined)[] = [];
    const gates = createGates(async (_program, _dir, _signal, env) => { nodes.push(env?.['AIO_QUEUE_CHECK_NODE']); return { exitCode: 69, output: 'Not run: the PC had no free slot' }; });
    await new PlanQueueVerification(host, gates, { lock: async (_id, action) => action(), waiting: () => false }, turns).prepare(host.getItem('item'));
    expect(nodes).toEqual(expected);
  });

  describe('a job sent to another computer, which checks the saved commit only', () => {
    function sent(output: string, exitCode = 69) {
      const run = host.getRun('run');
      store.upsertRun({ ...run, config: { ...run.config, verifierGates: ['npm run test:quiet'] } });
      writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { 'test:quiet': 'node scripts/run-tests-quiet.js' } }));
      Object.assign(host, { remote: { strictPlacement: () => false, checking: new Map<string, string>() } });
      const turns = new ChecklistTurns();
      turns.start('item', { kind: 'there', nodeName: 'pc' });
      const execute = vi.fn(async () => ({ exitCode, output }));
      return { execute, turns, policy: new PlanQueueVerification(host, createGates(execute), { lock: async (_id, action) => action(), waiting: () => false }, turns) };
    }
    /** A folder with a file left in it, which a save takes in or leaves. */
    function leftover(saves: boolean) {
      let saved = false;
      vi.mocked(gitExec).mockImplementation(async args => args[0] === 'status' ? saved && saves ? '' : '?? docs/plans/late_plan.md'
        : saved && saves && args[1] === 'HEAD' ? 'saved-head' : branch.git(args));
      const checkpoint = vi.fn(async (item: PlanQueueItem) => { saved = true; return host.save({ ...item, planningNote: 'late_plan.md could not be moved.' }); });
      Object.assign(host.worktrees, { checkpoint });
      return checkpoint;
    }
    afterEach(() => { vi.mocked(gitExec).mockImplementation(branch.git); });

    it('saves a file left behind first, and checks the commit that has it', async () => {
      const checkpoint = leftover(true);
      const { policy } = sent('1 test passed\nAIO_QUEUE_RAN_ON_NODE="pc"\nRan on the PC in 1s.', 0);
      expect(await policy.prepare(host.getItem('item'))).toEqual({ kind: 'ready' });
      expect(checkpoint).toHaveBeenCalledOnce();
      expect(policy.reviewInput('item').receipts).toMatchObject([{ head: 'saved-head' }]);
    });

    it('suspects the job once computers have broken off its checks five times, however often it waits', async () => {
      const { policy } = sent('Not run: the PC could not set up: npm ci failed');
      for (let fault = 1; fault < 5; fault += 1) expect(await policy.prepare(host.getItem('item'))).toMatchObject({ kind: 'wait' });
      await expect(policy.prepare(host.getItem('item'))).rejects.toThrow('npm ci failed');
      host.history.recordEvent({ itemId: 'item', runId: 'run', fromState: 'verifying', toState: 'fixing', reason: null, detailHead: null, round: 1, tokens: 0 });
      expect(await policy.prepare(host.getItem('item'))).toMatchObject({ kind: 'wait' });
    });

    it('says what could not be saved rather than waiting for ever', async () => {
      leftover(false);
      const { policy, execute } = sent('');
      await expect(policy.prepare(host.getItem('item'))).rejects.toThrow('files that could not be saved. late_plan.md could not be moved.');
      expect(execute).not.toHaveBeenCalled();
    });

    it.each(['the project changed before it could be checked', 'the snapshot was refused: vendor/lib is a separate git repository'])(
      'counts "%s" as checks that could not start, and does not blame the computer', async reason => {
        const { policy, turns } = sent(`Not run: ${reason}`);
        await expect(policy.prepare(host.getItem('item'))).rejects.toThrow(reason);
        expect(turns.hasRoom('another', { nodeName: 'pc', platform: 'linux', slots: 3 })).toBe(true);
      });
  });

  it('waits before trying again when the work folder has unsaved changes', async () => {
    Object.assign(host, { remote: { strictPlacement: () => true, checkPlacement: () => ({ kind: 'here' }) } });
    vi.mocked(gitExec).mockImplementation(async args => args[0] === 'status' ? ' M src/generated.ts' : branch.git(args));
    try {
      const execute = vi.fn(async () => ({ exitCode: 0, output: '' }));
      expect(await createPolicy(createGates(execute)).prepare(host.getItem('item'))).toMatchObject({ kind: 'wait',
        detail: expect.stringContaining('unsaved changes'), retryMs: NOT_RUN_RETRY_MS });
      expect(execute).not.toHaveBeenCalled();
    } finally { vi.mocked(gitExec).mockImplementation(branch.git); }
  });

  it('returns to pump admission when checks are paused or load has changed', async () => {
    host.checksAdmitted = () => false;
    const execute = vi.fn(async () => ({ exitCode: 0, output: '' }));
    const policy = createPolicy(createGates(execute));
    expect(await policy.prepare(host.getItem('item'))).toEqual({ kind: 'wait', detail: 'Checks are paused or the computer is busy.' });
    expect(execute).not.toHaveBeenCalled();
    host.checksAdmitted = () => true;
    expect(await policy.prepare(host.getItem('item'))).toEqual({ kind: 'ready' });
    expect(host.getItem('item').detail).toBe('Running checks');
    expect(await policy.prepare(host.getItem('item'))).toEqual({ kind: 'ready' });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('cancels one concurrent preparation while the other writes its receipts', async () => {
    const sourceRef = join(root, 'other_plan.md'); writeFileSync(sourceRef, '# Other work');
    store.upsertItem({ ...host.getItem('item'), id: 'other', sourceRef, worktreePath: `${root}/other` });
    const releases = new Map<string, () => void>();
    const execute = vi.fn((_command: string, cwd: string, signal?: AbortSignal) => new Promise<{ exitCode: number; output: string }>((resolve, reject) => {
      const abort = () => { signal?.removeEventListener('abort', abort); reject(signal?.reason); };
      signal?.addEventListener('abort', abort, { once: true });
      releases.set(cwd, () => { signal?.removeEventListener('abort', abort); resolve({ exitCode: 0, output: '' }); });
    }));
    const policy = createPolicy(createGates(execute));
    const first = policy.prepare(host.getItem('item'));
    const other = policy.prepare(host.getItem('other'));
    try {
      await vi.waitFor(() => expect(releases.size).toBe(2));
      policy.cancel('item');
      expect(await first).toEqual({ kind: 'wait', detail: 'Checks were stopped.' });
      releases.get(`${root}/other`)!();
      expect(await other).toEqual({ kind: 'ready' });
      await policy.prompt(host.getItem('other'), host.getRun('run'), 'main');
      expect((await policy.record(host.getItem('other'), pass)).verdict).toMatchObject({ verdict: 'PASS', gatesRun: [{ head: 'head', exitCode: 0 }] });
    } finally {
      policy.cancelAll(); for (const release of releases.values()) release();
      await Promise.all([first, other]);
    }
  });

  it.each(['x', 'X'])('keeps a pinned criterion present when its checkbox is marked [%s]', async mark => {
    const policy = createPolicy(createGates(async () => ({ exitCode: 0, output: '' })));
    await policy.pin(host.getItem('item'));
    writeFileSync(host.getItem('item').sourceRef, `# Work\n- [${mark}] Keep this criterion\n`);
    expect(await policy.prompt(host.getItem('item'), host.getRun('run'), 'main')).toContain('"changes":[]');
    writeFileSync(host.getItem('item').sourceRef, `# Work\n- [${mark}] Keep this criterion only for one case\n`);
    expect(await policy.prompt(host.getItem('item'), host.getRun('run'), 'main')).toContain('"status":"reworded"');
  });
  it('hands the checker the plan Status, open work and a change summary instead of the whole document', async () => {
    const policy = createPolicy(createGates(async () => ({ exitCode: 0, output: '' })));
    await policy.pin(host.getItem('item'));
    writeFileSync(host.getItem('item').sourceRef, '# Work\n\n## Status\nNext: Step 9\n\n## Open\n- [ ] Keep this criterion\n');
    const prompt = await policy.prompt(host.getItem('item'), host.getRun('run'), 'main');
    expect(prompt).toContain('<plan_status>\nNext: Step 9\n</plan_status>');
    expect(prompt).toContain('- [ ] Keep this criterion');
    expect(prompt).toContain('<diff_stat>');
  });

  it('caps the change summary handed to the checker at about 4 KB, with a truncation marker', async () => {
    const policy = createPolicy(createGates(async () => ({ exitCode: 0, output: '' })));
    await policy.pin(host.getItem('item'));
    const stat = Array.from({ length: 400 }, (_, index) => ` src/some/long/path/file-${index}.ts | 12 ++++++------`).join('\n');
    vi.mocked(gitExec).mockImplementation(async (args: string[]) => args.includes('--stat') && args.includes('main...HEAD') ? stat
      : args.some(arg => arg.startsWith('refs/heads/')) ? 'base' : 'head');
    try {
      const prompt = await policy.prompt(host.getItem('item'), host.getRun('run'), 'main');
      const block = /<diff_stat>\n([\s\S]*?)\n<\/diff_stat>/.exec(prompt)![1];
      expect(Buffer.byteLength(block)).toBeLessThanOrEqual(4096);
      expect(block).toContain('[Change summary truncated.');
    } finally {
      vi.mocked(gitExec).mockImplementation(branch.git);
    }
  });

  it('records red gates before spawning a checker and refuses an unbacked PASS afterward', async () => {
    const gates = createGates(async (_command, cwd) => cwd === '/baseline'
      ? { exitCode: 0, output: '' } : { exitCode: 1, output: 'src/work.ts(1,1): error TS2322: New failure' });
    const policy = createPolicy(gates);
    expect(await policy.prepare(host.getItem('item'))).toMatchObject({ kind: 'fix' });
    expect((await policy.record(host.getItem('item'), pass)).verdict).toMatchObject({ verdict: 'FAIL', documentComplete: false });
    expect(store.history.listVerdicts('item').map(row => row.verdict)).toEqual(['FAIL', 'FAIL']);
  });

  describe('checks that run out of time', () => {
    const timedOut = (progress = '') => async () => ({ exitCode: 1, timedOut: true, output: progress });
    const timeouts = () => store.history.listEvents('item').filter(event => event.reason === 'check-timeout');

    it('uses no round, reaches no worker and records no verdict, because no code was judged', async () => {
      const prepared = await createPolicy(createGates(timedOut())).prepare(host.getItem('item'));
      expect(prepared).toMatchObject({ kind: 'wait' });
      expect(host.getItem('item')).toMatchObject({ round: 0, verdict: null });
      expect(store.history.listVerdicts('item')).toEqual([]);
    });

    it('keeps how far the run got, so a stopped job can say', async () => {
      await createPolicy(createGates(timedOut('  … 1209 test file(s) done, 1 test worker(s) (full log: x)\n\n[plan queue] timed out'))).prepare(host.getItem('item'));
      expect(JSON.parse(timeouts()[0].detailHead!)).toMatchObject({ command: 'check', progress: '… 1209 test file(s) done, 1 test worker(s) (full log: x)' });
    });

    it('stops the job after two in a row, which points to a real hang', async () => {
      const execute = vi.fn(timedOut());
      const policy = createPolicy(createGates(execute));
      await policy.prepare(host.getItem('item'));
      expect(await policy.prepare(host.getItem('item'))).toMatchObject({ kind: 'park', reason: 'check-hung' });
      expect(execute).toHaveBeenCalledTimes(2);
    });

    it('starts counting again once a worker has changed the job', async () => {
      const policy = createPolicy(createGates(timedOut()));
      await policy.prepare(host.getItem('item'));
      store.history.recordEvent({ itemId: 'item', runId: 'run', fromState: 'verifying', toState: 'fixing', reason: null, detailHead: null, round: 0, tokens: 0 });
      expect(await policy.prepare(host.getItem('item'))).toMatchObject({ kind: 'wait' });
    });

    it('reports only the real failure when one sits beside a timeout', async () => {
      store.upsertRun({ ...store.getRun('run')!, config: { ...store.getRun('run')!.config, verifierGates: ['bad', 'slow'] } });
      const gates = createGates(async (command, cwd) => cwd === '/baseline' ? { exitCode: 0, output: '' }
        : command === 'slow' ? { exitCode: 1, timedOut: true, output: '' } : { exitCode: 1, output: 'src/a.ts(1,1): error TS2322: Failure' });
      expect(await createPolicy(gates).prepare(host.getItem('item'))).toMatchObject({ kind: 'fix' });
      expect(host.getItem('item').verdict?.findings.map(finding => finding.summary)).toEqual(["Harness's own gate run failed: bad"]);
    });
  });

  describe('checks no test machine could take', () => {
    it('holds the job to try again later: no round, no verdict, no worker sent to fix anything', async () => {
      const execute = vi.fn(async (..._args: unknown[]) => ({ exitCode: 69, output: 'Not run: both test machines are paused.\n' }));
      const policy = createPolicy(createGates(execute));
      expect(await policy.prepare(host.getItem('item'))).toEqual({ kind: 'wait',
        detail: 'Waiting for a test machine: both test machines are paused.', retryMs: NOT_RUN_RETRY_MS });
      expect(host.getItem('item')).toMatchObject({ round: 0, verdict: null });
      expect(store.history.listVerdicts('item')).toEqual([]);
      expect(store.history.listEvents('item').filter(event => event.reason === 'check-timeout')).toEqual([]);
      expect(execute.mock.calls.map(call => call[1])).toEqual([root]);
      // Tried again, it runs for real rather than replaying the wait.
      execute.mockResolvedValue({ exitCode: 0, output: '' });
      expect(await policy.prepare(host.getItem('item'))).toEqual({ kind: 'ready' });
      expect(execute).toHaveBeenCalledTimes(2);
    });

    it('still sends a real failure back to be fixed', async () => {
      const gates = createGates(async (_command, cwd) => cwd === '/baseline'
        ? { exitCode: 0, output: '' } : { exitCode: 1, output: 'Not run: a line a test printed\nsrc/work.ts(1,1): error TS2322: New failure' });
      expect(await createPolicy(gates).prepare(host.getItem('item'))).toMatchObject({ kind: 'fix' });
      expect(host.getItem('item')).toMatchObject({ round: 1 });
    });
  });

  it('allows only a proven existing base failure and gives its machine receipts to the checker', async () => {
    const gates = createGates(async () => ({ exitCode: 1, output: 'src/work.ts(1,1): error TS2322: Existing failure' }));
    const policy = createPolicy(gates);
    expect(await policy.prepare(host.getItem('item'))).toEqual({ kind: 'ready' });
    const prompt = await policy.prompt(host.getItem('item'), host.getRun('run'), 'main');
    expect((await policy.record(host.getItem('item'), pass)).verdict).toMatchObject({ verdict: 'PASS', gatesRun: [{ baseline: 'also-failing-on-base', head: 'head' }] });
    expect(prompt).toContain('gate_receipts');
    expect(prompt).toContain('Harness marked it also-failing-on-base');
    expect(prompt).not.toContain('every gate exited 0');
  });

  it('runs the checks again after a worker finds the failure was not its own and changes no code', async () => {
    const execute = vi.fn()
      .mockResolvedValueOnce({ exitCode: 1, output: 'FAIL a.spec.ts > hangs' })
      .mockResolvedValue({ exitCode: 0, output: '' });
    const policy = createPolicy(createGates(execute));
    await policy.pin(host.getItem('item'));
    expect((await policy.prepare(host.getItem('item'))).kind).toBe('fix');
    // The worker only wrote down what it found, so the commit is the one that failed.
    writeFileSync(host.getItem('item').sourceRef, '# Work\n- [ ] Keep this criterion\nThe failed test hung once and passes now.\n');
    expect(await policy.prepare(host.getItem('item'))).toEqual({ kind: 'ready' });
    expect(host.getItem('item').round).toBe(1);
  });

  it('runs split checks again once a stronger worker has been handed the job and changed nothing', async () => {
    const lint = 'npm run lint', custom = 'check-project';
    const run = host.getRun('run');
    store.upsertRun({ ...run, config: { ...run.config, verifierGates: [lint, custom] } });
    Object.assign(host, { remote: { strictPlacement: () => true, checking: new Map<string, string>(),
      checkPlacement: (_item: PlanQueueItem, _run: typeof run, parts = [lint, custom]) => parts.length === 1
        ? { kind: 'here' } : { kind: 'wait', reason: 'No one computer can run them all.' } } });
    let hangs = true;
    const ran: string[] = [];
    const policy = createPolicy(createGates(async (command, cwd) => {
      if (cwd !== '/baseline') ran.push(command);
      return { exitCode: hangs && command === custom && cwd !== '/baseline' ? 1 : 0, output: hangs ? 'FAIL a.spec.ts > hangs' : 'ok' };
    }));
    await policy.pin(host.getItem('item'));
    expect((await policy.prepare(host.getItem('item'))).kind).toBe('fix');
    hangs = false;
    // The hand-over starts the rounds again, so this check looks the same as the first.
    store.upsertItem({ ...host.getItem('item'), round: 0 });
    expect(await policy.prepare(host.getItem('item'))).toEqual({ kind: 'ready' });
    expect(ran).toEqual([lint, custom, lint, custom]);
  });

  it('warns once for an unchanged fix, then parks even after a new policy instance', async () => {
    const gates = createGates(async (_command, cwd) => ({ exitCode: cwd === '/baseline' ? 0 : 1, output: 'src/work.ts(1,1): error TS2322: Failure' }));
    const policy = createPolicy(gates);
    await policy.prepare(host.getItem('item'));
    expect(await policy.prepare(host.getItem('item'))).toMatchObject({ kind: 'fix', prompt: expect.stringContaining('Nothing changed') });
    expect(await createPolicy(gates).prepare(host.getItem('item'))).toMatchObject({ kind: 'park', reason: 'no-progress' });
  });

  it('gives a round-2 checker the earlier findings, the worker claim and the diff since the last check', async () => {
    const policy = createPolicy(createGates(async () => ({ exitCode: 0, output: '' })));
    store.history.recordVerdict({ itemId: 'item', runId: 'run', round: 1, verdict: 'FAIL', worktreeHead: 'old', documentSha256: 'doc',
      findings: [{ severity: 'high', kind: 'code', confidence: 90, summary: 'Missing guard on empty input', file: 'src/work.ts:4' }],
      gatesRun: [], notChecked: [] });
    policy.rememberWorkerClaim({ ...host.getItem('item'), round: 1 }, 'Added the guard');
    await policy.prepare(host.getItem('item'));
    const prompt = await policy.prompt(host.getItem('item'), host.getRun('run'), 'main');
    expect(prompt).toContain('<earlier_rounds>');
    expect(prompt).toContain('Missing guard on empty input');
    expect(prompt).toContain('Added the guard');
    expect(prompt).toContain('unconfirmed, re-check');
    expect(prompt).toContain('diffSinceLastCheck');
    const block = prompt.slice(prompt.indexOf('<earlier_rounds>'), prompt.indexOf('</earlier_rounds>'));
    expect(block.length).toBeLessThanOrEqual(12_000 + '<earlier_rounds>\n'.length);
  });

  it('adds no earlier-rounds block in round 1', async () => {
    const policy = createPolicy(createGates(async () => ({ exitCode: 0, output: '' })));
    await policy.prepare(host.getItem('item'));
    expect(await policy.prompt(host.getItem('item'), host.getRun('run'), 'main')).not.toContain('<earlier_rounds>');
  });

  it('adds the step-back note only once the same finding has failed twice, and only logs a third failure', async () => {
    const policy = createPolicy(createGates(async () => ({ exitCode: 0, output: '' })));
    const failure = (round: number) => store.history.recordVerdict({ itemId: 'item', runId: 'run', round, verdict: 'FAIL', worktreeHead: `h${round}`,
      documentSha256: 'doc', gatesRun: [], notChecked: [],
      findings: [{ severity: 'high', kind: 'code', confidence: 90, summary: 'Same defect', file: 'src/work.ts:4' }] });
    failure(1);
    expect(policy.stepBack(host.getItem('item'))).toBe('');
    failure(2);
    expect(policy.stepBack(host.getItem('item')).trim().split('\n')).toEqual([
      'The same finding failed twice.',
      'Reproduce it and find the cause before another fix.',
      'If the finding is wrong, explain why with file:line evidence.']);
    expect(store.history.listEvents('item').some(event => event.reason === 'stuck-on-same-finding')).toBe(false);
    failure(3);
    recordRepeatedFindingObservation(store.history, host.getItem('item'), 3);
    expect(store.history.listEvents('item').filter(event => event.reason === 'stuck-on-same-finding')).toHaveLength(1);
    expect(host.getItem('item').state).toBe('verifying');
  });

  it('tells the checker an item with no capability repair link needs no runtime probe', async () => {
    const policy = createPolicy(createGates(async () => ({ exitCode: 0, output: '' })));
    expect(await policy.prepare(host.getItem('item'))).toEqual({ kind: 'ready' });
    expect(await policy.prompt(host.getItem('item'), host.getRun('run'), 'main')).toContain('not a Queue-linked capability repair');
  });

  it.each([false, true])('rechecks a changed source after invalidating a PASS (new policy: %s)', async restart => {
    const gates = createGates(async () => ({ exitCode: 0, output: '' }));
    const policy = createPolicy(gates);
    expect(await policy.prepare(host.getItem('item'))).toEqual({ kind: 'ready' });
    await policy.prompt(host.getItem('item'), host.getRun('run'), 'main');
    const reviewedHash = await documentContentSha256(host.getItem('item').sourceRef);
    writeFileSync(host.getItem('item').sourceRef, '# Work\n- [ ] Keep this criterion\n- [ ] Added while reviewing\n');
    expect((await policy.record(host.getItem('item'), pass)).verdict).toMatchObject({ verdict: 'FAIL', findings: [
      { summary: 'The source document changed while the checker was reviewing it.' },
    ] });
    expect(store.history.listVerdicts('item')[0].documentSha256).toBe(reviewedHash);
    const next = restart ? createPolicy(gates) : policy;
    expect(await next.prepare(host.getItem('item'))).toEqual({ kind: 'ready' });
    expect(store.history.listEvents('item').some(event => event.reason === 'no-progress-warning')).toBe(false);
    await next.prompt(host.getItem('item'), host.getRun('run'), 'main');
    expect((await next.record(host.getItem('item'), pass)).verdict).toMatchObject({ verdict: 'PASS' });
  });

  it('records fresh gate evidence against the current document after an interrupted checker', async () => {
    const gates = createGates(async (_command, cwd) => ({ exitCode: cwd === '/baseline' ? 0 : 1,
      output: 'src/work.ts(1,1): error TS2322: Failure' }));
    const policy = createPolicy(gates);
    await policy.prompt(host.getItem('item'), host.getRun('run'), 'main');
    writeFileSync(host.getItem('item').sourceRef, '# Updated after the checker was closed\n');
    expect(await policy.prepare(host.getItem('item'))).toMatchObject({ kind: 'fix' });
    expect(store.history.listVerdicts('item')[0].documentSha256).toBe(await documentContentSha256(host.getItem('item').sourceRef));
    expect(await policy.prepare(host.getItem('item'))).toMatchObject({ kind: 'fix', prompt: expect.stringContaining('Nothing changed') });
  });

  it('refuses a PASS without a recorded checker document identity', async () => {
    const policy = createPolicy(createGates(async () => ({ exitCode: 0, output: '' })));
    await policy.prepare(host.getItem('item'));
    expect((await policy.record(host.getItem('item'), pass)).verdict).toMatchObject({ verdict: 'FAIL', documentComplete: false,
      findings: [{ summary: 'The checker did not record which source document it reviewed.' }] });
  });

  it.each([false, true])('keeps prepared check evidence while other jobs are admitted (checker prompted: %s)', async prompted => {
    const policy = createPolicy(createGates(async () => ({ exitCode: 0, output: '' })));
    await policy.prepare(host.getItem('item'));
    if (prompted) await policy.prompt(host.getItem('item'), host.getRun('run'), 'main');
    for (let index = 0; index < 100; index++) {
      const later = { ...host.getItem('item'), id: `later-${index}`, sourceRef: join(root, `later-${index}_plan.md`) };
      writeFileSync(later.sourceRef, '# Another plan\n');
      store.upsertItem(later);
      expect(await policy.prepare(later)).toEqual({ kind: 'ready' });
    }
    if (!prompted) await policy.prompt(host.getItem('item'), host.getRun('run'), 'main');
    expect((await policy.record(host.getItem('item'), pass)).verdict).toMatchObject({ verdict: 'PASS' });
  });

  it('does not erase an in-flight review identity when a hold cancels checks before acquiring the item lock', async () => {
    const policy = createPolicy(createGates(async () => ({ exitCode: 0, output: '' })));
    await policy.prepare(host.getItem('item'));
    await policy.prompt(host.getItem('item'), host.getRun('run'), 'main');
    const recording = policy.record(host.getItem('item'), pass);
    policy.cancel('item');
    expect((await recording).verdict).toMatchObject({ verdict: 'PASS' });
  });

  it('runs base checks without removing the queue folder or stopping its worker', async () => {
    const order: string[] = [];
    const item = host.getItem('item');
    Object.assign(host.worktrees, {
      checkpoint: async () => { order.push('checkpoint'); return host.getItem('item'); },
      removeWithProof: async () => { order.push('remove'); host.save({ ...host.getItem('item'), worktreePath: null }); return { removed: true }; },
      withBaseline: async (_repo: string, _sha: string, action: (cwd: string) => Promise<unknown>) => { order.push('base'); return action('/baseline'); },
      reattach: async () => { order.push('reattach'); return host.save({ ...host.getItem('item'), worktreePath: root }); },
    });
    const gates = createGates(async (_command, cwd) => ({ exitCode: cwd === '/baseline' ? 0 : 1, output: 'src/work.ts(1,1): error TS2322: Failure' }));
    const policy = createPolicy(gates);
    expect(await policy.prepare(item)).toMatchObject({ kind: 'fix' });
    expect(order).toEqual(['base']);
    expect(host.getItem('item').worktreePath).toBe(root);
    expect(host.getItem('item').workerInstanceId).toBe('worker');
  });
});

describe('a whole-plan job whose branch changed nothing', () => {
  const unchanged = () => vi.mocked(branchHoldsNoChange).mockResolvedValue(true);
  afterEach(() => { vi.mocked(branchHoldsNoChange).mockResolvedValue(false); });
  const checkerCommands = () => { const execute = vi.fn(async () => ({ exitCode: 0, output: '' })); return { execute, policy: createPolicy(createGates(execute)) }; };

  it('runs no checks and goes to its reviewer', async () => {
    unchanged();
    const { execute, policy } = checkerCommands();
    expect(await policy.prepare(host.getItem('item'))).toEqual({ kind: 'ready' });
    expect(execute).not.toHaveBeenCalled();
    expect(policy.checkedBase('item')).toBe('base');
  });

  it('keeps its reviewer\'s PASS even though the folder has a checklist and no receipts were stored', async () => {
    unchanged();
    const { policy } = checkerCommands();
    await policy.prepare(host.getItem('item'));
    await policy.prompt(host.getItem('item'), host.getRun('run'), 'main');
    expect((await policy.record(host.getItem('item'), pass)).verdict).toMatchObject({ verdict: 'PASS', documentComplete: true });
  });

  it('forgets the leave-out once the round is recorded, so a later PASS with no receipts is turned into a FAIL', async () => {
    unchanged();
    const { policy } = checkerCommands();
    await policy.prepare(host.getItem('item'));
    await policy.prompt(host.getItem('item'), host.getRun('run'), 'main');
    await policy.record(host.getItem('item'), pass);
    await policy.prompt(host.getItem('item'), host.getRun('run'), 'main');
    expect((await policy.record(host.getItem('item'), pass)).verdict).toMatchObject({ verdict: 'FAIL', documentComplete: false });
  });

  it('is still turned from PASS to FAIL when its checks were not left out and no receipts exist', async () => {
    const { policy } = checkerCommands();
    await policy.prompt(host.getItem('item'), host.getRun('run'), 'main');
    expect((await policy.record(host.getItem('item'), pass)).verdict).toMatchObject({ verdict: 'FAIL', documentComplete: false });
  });

  const setupFail: PlanQueueVerdict = { verdict: 'FAIL', findings: [{ severity: 'high', kind: 'environment', confidence: 90, summary: 'No test computer.', missing: 'A test computer' }],
    gatesRun: [{ command: 'npm test', exitCode: 0 }], documentComplete: true, needJames: [], notChecked: [] };

  it('hands back that the checks were left out, with no machine problem, and leaves the reviewer\'s FAIL as it was', async () => {
    unchanged();
    const { policy } = checkerCommands();
    await policy.prepare(host.getItem('item'));
    await policy.prompt(host.getItem('item'), host.getRun('run'), 'main');
    const recorded = await policy.record(host.getItem('item'), setupFail);
    expect(recorded).toMatchObject({ machineProblem: null, checksLeftOut: true });
    expect(recorded.verdict).toMatchObject({ verdict: 'FAIL', findings: setupFail.findings });
  });

  it('hands back the machine problem for a FAIL (a FAIL used to skip these tests) without changing that FAIL', async () => {
    const { policy } = checkerCommands();
    await policy.prompt(host.getItem('item'), host.getRun('run'), 'main');
    const recorded = await policy.record(host.getItem('item'), setupFail);
    expect(recorded.machineProblem).toContain('missing checks for the current commit');
    expect(recorded.checksLeftOut).toBe(false);
    expect(recorded.verdict).toMatchObject({ verdict: 'FAIL', findings: setupFail.findings });
  });

  it('hands back no machine problem when the checks ran for this commit and none blocks', async () => {
    const { policy } = checkerCommands();
    expect(await policy.prepare(host.getItem('item'))).toEqual({ kind: 'ready' });
    await policy.prompt(host.getItem('item'), host.getRun('run'), 'main');
    expect(await policy.record(host.getItem('item'), setupFail)).toMatchObject({ machineProblem: null, checksLeftOut: false });
  });

  it('runs the full set once the job owes it (a "full-checks-owed" event), even though its branch changed nothing', async () => {
    unchanged();
    store.history.recordEvent({ itemId: 'item', runId: 'run', fromState: 'verifying', toState: 'verifying', reason: 'full-checks-owed', detailHead: null, round: 1, tokens: 0 });
    const { execute, policy } = checkerCommands();
    expect(await policy.prepare(host.getItem('item'))).toEqual({ kind: 'ready' });
    expect(execute).toHaveBeenCalled();
    await policy.prompt(host.getItem('item'), host.getRun('run'), 'main');
    expect(await policy.record(host.getItem('item'), setupFail)).toMatchObject({ machineProblem: null, checksLeftOut: false });
  });

  it.each([
    ['a close-out job', { closeIt: true }],
    ['a job on another computer', { remote: { nodeId: 'windows-pc', label: 'the Windows PC', branch: 'queue/test', lastExchangedCommit: null, turnStartCommit: null, turnId: null } }],
  ])('runs its checks for %s', async (_name, patch) => {
    unchanged();
    store.upsertItem({ ...host.getItem('item'), ...patch } as PlanQueueItem);
    const { execute, policy } = checkerCommands();
    expect(await policy.prepare(host.getItem('item'))).toEqual({ kind: 'ready' });
    expect(execute).toHaveBeenCalled();
  });

  it('is not a whole-plan job when it is a step: its checks run whatever the branch holds', async () => {
    unchanged();
    store.upsertItem(newPlanQueueItem('step', 'run', host.getItem('item').sourceRef, 2, { state: 'verifying', branchName: 'queue/step',
      checkpointCommit: 'head', worktreePath: root, workerInstanceId: 'worker', section: 2 }));
    expect(host.getItem('step').section).toBe(2);
    const { execute, policy } = checkerCommands();
    expect(await policy.prepare(host.getItem('step'))).toEqual({ kind: 'ready' });
    expect(execute).toHaveBeenCalled();
  });

  it('runs its checks when the branch changed something', async () => {
    const { execute, policy } = checkerCommands();
    await policy.prepare(host.getItem('item'));
    expect(execute).toHaveBeenCalled();
  });
});

describe('a plan job whose branch changed documents only', () => {
  afterEach(() => { branch.files = []; branch.deleted = []; });
  const changed = (files: string[], deleted: string[] = []) => { branch.files = files; branch.deleted = deleted; };
  const checkerCommands = () => { const execute = vi.fn(async () => ({ exitCode: 0, output: '' })); return { execute, policy: createPolicy(createGates(execute)) }; };
  const PLAN = 'docs/plans/work_plan.md';

  it('runs no checks and goes to its reviewer, whether it is a whole-plan job or a step', async () => {
    changed([PLAN, 'README.md']);
    store.upsertItem(newPlanQueueItem('step', 'run', host.getItem('item').sourceRef, 2, { state: 'verifying', branchName: 'queue/step',
      checkpointCommit: 'head', worktreePath: root, workerInstanceId: 'worker', section: 2 }));
    for (const id of ['item', 'step']) {
      const { execute, policy } = checkerCommands();
      expect(await policy.prepare(host.getItem(id))).toEqual({ kind: 'ready' });
      expect(execute).not.toHaveBeenCalled();
      expect(policy.checkedBase(id)).toBe('base');
    }
  });

  it('keeps its reviewer\'s PASS even though the folder has a checklist and no receipts were stored', async () => {
    changed([PLAN]);
    const { policy } = checkerCommands();
    await policy.prepare(host.getItem('item'));
    await policy.prompt(host.getItem('item'), host.getRun('run'), 'main');
    expect((await policy.record(host.getItem('item'), pass)).verdict).toMatchObject({ verdict: 'PASS', documentComplete: true });
  });

  it.each([
    ['documents and a source file', [PLAN, 'src/main/plan-queue/plan-queue-git.ts'], []],
    ['only a loop-recipe stage file', ['resources/loop-recipes/coding/stages/plan.md'], []],
    ['only AGENTS.md', ['AGENTS.md'], []],
    ['only a document the app ships', ['docs/runbooks/doctor-updates-and-artifacts.md'], []],
    ['a deleted document', [PLAN], [PLAN]],
    ['a document moved inside docs/', [PLAN, 'docs/plans/moved_plan.md'], [PLAN]],
  ])('runs its checks for %s', async (_name, files, deleted) => {
    changed(files, deleted);
    const { execute, policy } = checkerCommands();
    expect(await policy.prepare(host.getItem('item'))).toEqual({ kind: 'ready' });
    expect(execute).toHaveBeenCalled();
  });

  it('is still turned from PASS to FAIL when its checks ran for other changes and no receipts exist', async () => {
    changed([PLAN, 'src/a.ts']);
    const { policy } = checkerCommands();
    await policy.prompt(host.getItem('item'), host.getRun('run'), 'main');
    expect((await policy.record(host.getItem('item'), pass)).verdict).toMatchObject({ verdict: 'FAIL', documentComplete: false });
  });

  it.each([
    ['a close-out job', { closeIt: true }],
    ['a job on another computer', { remote: { nodeId: 'windows-pc', label: 'the Windows PC', branch: 'queue/test', lastExchangedCommit: null, turnStartCommit: null, turnId: null } }],
  ])('runs its checks for %s', async (_name, patch) => {
    changed([PLAN]);
    store.upsertItem({ ...host.getItem('item'), ...patch } as PlanQueueItem);
    const { execute, policy } = checkerCommands();
    expect(await policy.prepare(host.getItem('item'))).toEqual({ kind: 'ready' });
    expect(execute).toHaveBeenCalled();
  });

  it('runs its checks in a livetest run', async () => {
    changed([PLAN]);
    store.upsertRun({ ...host.getRun('run'), id: 'livetest-run', kind: 'livetests' });
    store.upsertItem(newPlanQueueItem('livetest-item', 'livetest-run', host.getItem('item').sourceRef, 1, { state: 'verifying', branchName: 'queue/livetest',
      checkpointCommit: 'head', worktreePath: root, workerInstanceId: 'worker' }));
    const { execute, policy } = checkerCommands();
    expect(await policy.prepare(host.getItem('livetest-item'))).toEqual({ kind: 'ready' });
    expect(execute).toHaveBeenCalled();
  });

  it('does not tell the reviewer no checks ran when the job was checked after all', async () => {
    changed([PLAN]);
    const { policy } = checkerCommands();
    const text = await policy.prompt(host.getItem('item'), host.getRun('run'), 'main');
    expect(text).not.toContain('only documents changed');
    expect(text).toContain('gate_receipts');
  });

  it('hands the reviewer the scope of the change', async () => {
    changed([PLAN]);
    const { policy } = checkerCommands();
    await policy.prepare(host.getItem('item'));
    expect(await policy.prompt(host.getItem('item'), host.getRun('run'), 'main')).toContain('only documents changed');
    changed([PLAN, 'src/a.ts']);
    expect(await policy.prompt(host.getItem('item'), host.getRun('run'), 'main')).not.toContain('only documents changed');
  });

  it('hands the reviewer of a job on another computer the same scope wording, but never says no checks ran', async () => {
    const remote = { nodeId: 'windows-pc', label: 'the Windows PC', branch: 'queue/test', lastExchangedCommit: null, turnStartCommit: null, turnId: null };
    store.upsertItem({ ...host.getItem('item'), remote } as PlanQueueItem);
    const { policy } = checkerCommands();
    changed([PLAN, 'src/a.ts']);
    await policy.prepare(host.getItem('item'));
    expect(await policy.prompt(host.getItem('item'), host.getRun('run'), 'main')).toContain('do not audit code the change does not touch');
    changed([PLAN]);
    await policy.prepare(host.getItem('item'));
    const text = await policy.prompt(host.getItem('item'), host.getRun('run'), 'main');
    expect(text).toContain('do not audit code the change does not touch');
    expect(text).not.toContain('only documents changed');
    expect(text).toContain('gate_receipts');
  });
});

function createGates(execute: ConstructorParameters<typeof PlanQueueGateRunner>[0]) {
  return new PlanQueueGateRunner(execute, () => 'verification-test-tree');
}
function createPolicy(gates: PlanQueueGateRunner) {
  return new PlanQueueVerification(host, gates, { lock: async (_id, action) => action(), waiting: () => false });
}

describe('advice from earlier reviews, filled from the stored verdicts', () => {
  const slip = { severity: 'high' as const, confidence: 90, summary: 'The retry path has no test.', fault: 'missing test' };
  const sessions = () => new PlanQueueWorkerSessions({ host, lock: async () => undefined, stop: async () => undefined, spawn: async () => undefined, failed: async () => undefined });
  const fail = () => store.history.recordVerdict({ itemId: 'item', runId: 'run', round: 1, verdict: 'FAIL', findings: [slip, slip, slip],
    gatesRun: [], notChecked: [], worktreeHead: 'head', documentSha256: 'hash' });

  it('gives a new worker the commonest kinds and the Reviewer the labels in use', async () => {
    fail();
    const run = host.getRun('run');
    expect(await sessions().firstPrompt(run, host.getItem('item'))).toContain('1. missing test (3 findings in 30 days). Example: "The retry path has no test."');
    expect(await createPolicy(createGates(async () => ({ exitCode: 0, output: '' }))).prompt(host.getItem('item'), run, 'main'))
      .toContain('<fault_labels>\nmissing test\n</fault_labels>');
  });

  it('gives a live-check run neither', async () => {
    fail();
    const run = { ...host.getRun('run'), kind: 'livetests' as const };
    expect(await sessions().firstPrompt(run, host.getItem('item'))).not.toContain('review_advice');
    expect(await createPolicy(createGates(async () => ({ exitCode: 0, output: '' }))).prompt(host.getItem('item'), run, 'main')).not.toContain('fault_labels');
  });
});
