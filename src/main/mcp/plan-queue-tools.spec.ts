import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir() } }));
vi.mock('../operator/operator-database', () => ({ defaultOperatorDbPath: () => '/tmp/never-opened.db' }));
import { DEFAULT_PLAN_QUEUE_CONFIG, type PlanQueueReportVerdictArgs } from '@contracts/schemas/plan-queue';
import { createSqliteWasmDatabase, initSqliteWasm } from '../db/sqlite-wasm-driver';
import { runLoopMigrations } from '../orchestration/loop-schema';
import { newPlanQueueItem } from '../plan-queue/plan-queue-state';
import { PlanQueueStore } from '../plan-queue/plan-queue-store';
import { CAPABILITY_TOOL_SPECS } from './plan-queue-capability-tools';
import { capabilityRules } from '../plan-queue/plan-queue-capability-prompts';
import { OrchestratorToolsRpcServer } from './orchestrator-tools-rpc-server';
import {
  createPlanQueueToolDefinitions,
  isPlanQueueRpcMethod,
  PLAN_QUEUE_TOOL_NAMES,
  type PlanQueueToolOperations,
} from './plan-queue-tools';

const PARENT = 'parent-session';
const WORKER = 'queue-worker';

function fakeOps(): PlanQueueToolOperations & { calls: unknown[][] } {
  const calls: unknown[][] = [];
  const record = (name: string) => (...args: unknown[]) => {
    calls.push([name, ...args]);
    return { ok: name };
  };
  return {
    calls,
    reportCapabilityGap: vi.fn(async (...args: unknown[]) => record('reportCapabilityGap')(...args)),
    reportCapabilityProbe: vi.fn(async (...args: unknown[]) => record('reportCapabilityProbe')(...args)),
    reportCapabilityCheck: record('reportCapabilityCheck'),
    authorizeCapabilityRepairs: vi.fn(async (...args: unknown[]) => record('authorizeCapabilityRepairs')(...args)),
    livetestChildStart: vi.fn(async (...args: unknown[]) => record('livetestChildStart')(...args)),
    livetestChildRead: record('livetestChildRead'),
    livetestChildMessage: record('livetestChildMessage'),
    livetestChildRemove: vi.fn(async (...args: unknown[]) => record('livetestChildRemove')(...args)),
    start: vi.fn(async (...args: unknown[]) => record('start')(...args)),
    status: record('status'),
    answer: vi.fn(async (...args: unknown[]) => record('answer')(...args)),
    control: vi.fn(async (...args: unknown[]) => record('control')(...args)),
    reportVerdict: record('reportVerdict'),
    reportTriage: record('reportTriage'),
    reportReady: record('reportReady'),
    setAside: vi.fn(async (...args: unknown[]) => record('setAside')(...args)),
    clearSetAside: vi.fn(async (...args: unknown[]) => record('clearSetAside')(...args)),
    takeOverSetAside: vi.fn(async (...args: unknown[]) => record('takeOverSetAside')(...args)),
    answerSetAside: vi.fn(async (...args: unknown[]) => record('answerSetAside')(...args)),
    reportSetAside: vi.fn(async (...args: unknown[]) => record('reportSetAside')(...args)),
    discardItems: vi.fn(async () => ({ discarded: [], leftInPlace: [], failed: [] })),
    moveRun: vi.fn(async (_caller: string, _runId: string, targetInstanceId: string) => ({ ownerInstanceId: targetInstanceId })),
    isQueueInstance: (id) => id === WORKER,
  };
}

function server(ops: PlanQueueToolOperations): OrchestratorToolsRpcServer {
  return new OrchestratorToolsRpcServer({
    userDataPath: fs.mkdtempSync(path.join(os.tmpdir(), 'pq-rpc-test-')),
    isKnownLocalInstance: (id) => id === PARENT || id === WORKER,
    planQueueTools: ops,
    toolFactory: (deps) => createPlanQueueToolDefinitions(deps),
    registerCleanup: () => undefined,
  });
}

const call = (s: OrchestratorToolsRpcServer, instanceId: string, tool: string, payload: Record<string, unknown>) =>
  s.handleRequest({ jsonrpc: '2.0', id: 1, method: `orchestrator_tools.${tool}`, params: { instanceId, payload } });

describe('plan queue MCP tools', () => {
  it('passes the Set aside tools to the coordinator and hides them from queue sessions', async () => {
    const ops = fakeOps();
    const tools = createPlanQueueToolDefinitions({ instanceId: PARENT, planQueueTools: ops });
    await tools.find((tool) => tool.name === 'plan_queue_set_aside')!.handler({ offset: 40 });
    await tools.find((tool) => tool.name === 'plan_queue_set_aside')!.handler({});
    await tools.find((tool) => tool.name === 'plan_queue_set_aside_clear')!.handler({});
    await tools.find((tool) => tool.name === 'plan_queue_set_aside')!.handler({ item_ids: ['a'] });
    const report = { item_ids: ['a'], outcome: 'needs-james', need: 'decision', explanation: 'Two answers fit.', question: 'Which one?', recommendation: 'The first.', tried: 'Both.', unlocks: 'The merge.' };
    await tools.find((tool) => tool.name === 'plan_queue_set_aside_report')!.handler({ reports: [report] });
    await tools.find((tool) => tool.name === 'plan_queue_set_aside_take_over')!.handler({ workspace: '/repo' });
    await tools.find((tool) => tool.name === 'plan_queue_set_aside_answer')!.handler({ item_id: 'a', answer: 'Use the first one.', question: 'Which name?' });
    expect(ops.calls).toEqual([['setAside', PARENT, { offset: 40 }], ['setAside', PARENT, {}], ['clearSetAside', PARENT], ['setAside', PARENT, { item_ids: ['a'] }],
      ['reportSetAside', PARENT, { reports: [report] }], ['takeOverSetAside', PARENT, { workspace: '/repo' }], ['answerSetAside', PARENT, { item_id: 'a', answer: 'Use the first one.', question: 'Which name?' }]]);
    const queueTools = createPlanQueueToolDefinitions({ instanceId: WORKER, planQueueTools: ops }).map((tool) => tool.name);
    expect(queueTools).not.toContain('plan_queue_set_aside');
    expect(queueTools).not.toContain('plan_queue_set_aside_clear');
    expect(queueTools).not.toContain('plan_queue_set_aside_report');
    expect(queueTools).not.toContain('plan_queue_set_aside_take_over');
    expect(queueTools).not.toContain('plan_queue_set_aside_answer');
  });

  it('offers the live-test child tools only to queue sessions and passes the authenticated caller', async () => {
    const ops = fakeOps();
    const names = (id: string) => createPlanQueueToolDefinitions({ instanceId: id, planQueueTools: ops }).map((tool) => tool.name);
    const childTools = ['plan_queue_livetest_child_start', 'plan_queue_livetest_child_read', 'plan_queue_livetest_child_message', 'plan_queue_livetest_child_remove'];
    expect(names(WORKER)).toEqual(expect.arrayContaining(childTools));
    for (const name of childTools) expect(names(PARENT)).not.toContain(name);
    const rpc = server(ops);
    await call(rpc, WORKER, 'plan_queue_livetest_child_start', { provider: 'codex', task: 'say hi', name: 'probe' });
    await call(rpc, WORKER, 'plan_queue_livetest_child_read', { child_id: 'c1', last_n: 5 });
    await call(rpc, WORKER, 'plan_queue_livetest_child_message', { child_id: 'c1', message: 'run false' });
    await call(rpc, WORKER, 'plan_queue_livetest_child_remove', { child_id: 'c1' });
    expect(ops.calls).toEqual([
      ['livetestChildStart', WORKER, { provider: 'codex', task: 'say hi', name: 'probe' }],
      ['livetestChildRead', WORKER, { child_id: 'c1', last_n: 5 }],
      ['livetestChildMessage', WORKER, { child_id: 'c1', message: 'run false' }],
      ['livetestChildRemove', WORKER, { child_id: 'c1' }],
    ]);
  });

  it('rejects live-test child arguments that ask for anything beyond the bounds', async () => {
    const ops = fakeOps();
    const rpc = server(ops);
    // "auto" is refused; a hardened or yolo flag is not an argument at all (the child is always hardened and never yolo).
    await expect(call(rpc, WORKER, 'plan_queue_livetest_child_start', { provider: 'auto', task: 'x' })).rejects.toThrow();
    await expect(call(rpc, WORKER, 'plan_queue_livetest_child_start', { provider: 'codex', task: 'x', yoloMode: true })).rejects.toThrow();
    await expect(call(rpc, WORKER, 'plan_queue_livetest_child_start', { provider: 'codex', task: 'x', hardened: false })).rejects.toThrow();
    await expect(call(rpc, WORKER, 'plan_queue_livetest_child_read', { child_id: 'c1', last_n: 500 })).rejects.toThrow();
    expect(ops.livetestChildStart).not.toHaveBeenCalled();
  });

  it('advertises batch limits and forwards a validated batch size from the authenticated caller', async () => {
    const ops = fakeOps();
    const start = createPlanQueueToolDefinitions({ instanceId: PARENT, planQueueTools: ops }).find(tool => tool.name === 'plan_queue_start')!;
    const properties = start.inputSchema['properties'] as Record<string, unknown>;
    expect(properties['check_batch_size']).toMatchObject({ type: 'integer', minimum: 1, maximum: 8 });
    const rpc = server(ops);
    await call(rpc, PARENT, 'plan_queue_start', { kind: 'plans', check_batch_size: 3 });
    expect(ops.calls).toEqual([['start', PARENT, { kind: 'plans', check_batch_size: 3 }]]);
    await expect(call(rpc, PARENT, 'plan_queue_start', { kind: 'plans', check_batch_size: 9 })).rejects.toThrow();
    expect(ops.start).toHaveBeenCalledTimes(1);
  });

  it('advertises keep_on_this_mac and forwards it from the authenticated caller', async () => {
    const ops = fakeOps();
    const start = createPlanQueueToolDefinitions({ instanceId: PARENT, planQueueTools: ops }).find(tool => tool.name === 'plan_queue_start')!;
    expect((start.inputSchema['properties'] as Record<string, unknown>)['keep_on_this_mac']).toMatchObject({ type: 'boolean' });
    const rpc = server(ops);
    await call(rpc, PARENT, 'plan_queue_start', { kind: 'plans', keep_on_this_mac: true });
    expect(ops.calls).toEqual([['start', PARENT, { kind: 'plans', keep_on_this_mac: true }]]);
    await expect(call(rpc, PARENT, 'plan_queue_start', { kind: 'plans', keep_on_this_mac: 'yes' })).rejects.toThrow();
    expect(ops.start).toHaveBeenCalledTimes(1);
  });

  it('advertises window_ends_at, forwards a good time and refuses a malformed one', async () => {
    const ops = fakeOps();
    const start = createPlanQueueToolDefinitions({ instanceId: PARENT, planQueueTools: ops }).find(tool => tool.name === 'plan_queue_start')!;
    expect((start.inputSchema['properties'] as Record<string, unknown>)['window_ends_at']).toMatchObject({ type: 'string', description: expect.stringContaining('Clock time (24-hour, HH:MM), in the scheduled job\'s time zone') });
    const rpc = server(ops);
    await call(rpc, PARENT, 'plan_queue_start', { kind: 'livetests', window_ends_at: '01:30' });
    expect(ops.calls).toEqual([['start', PARENT, { kind: 'livetests', window_ends_at: '01:30' }]]);
    for (const bad of ['1:30', '24:00', '01:60', '01:30pm', 130]) {
      await expect(call(rpc, PARENT, 'plan_queue_start', { kind: 'livetests', window_ends_at: bad })).rejects.toThrow();
    }
    expect(ops.start).toHaveBeenCalledTimes(1);
  });

  it('returns a small unchanged status only while the current scoped result matches', async () => {
    const ops = fakeOps();
    let state = 'working';
    ops.status = (_caller, runId) => ({ runId: runId ?? 'all', state });
    const s = server(ops);
    const first = await call(s, PARENT, 'plan_queue_status', { run_id: 'r1' }) as { version: string };
    expect(first).toMatchObject({ version: expect.any(String), state: 'working' });
    expect(await call(s, PARENT, 'plan_queue_status', { run_id: 'r1', sinceVersion: first.version }))
      .toEqual({ unchanged: true, version: first.version });
    expect(await call(s, PARENT, 'plan_queue_status', { run_id: 'r2', sinceVersion: first.version }))
      .toMatchObject({ runId: 'r2', state: 'working' });
    state = 'verifying';
    const changed = await call(s, PARENT, 'plan_queue_status', { run_id: 'r1', sinceVersion: first.version }) as { version: string };
    expect(changed).toMatchObject({ state: 'verifying' });
    expect(changed.version).not.toBe(first.version);
    await expect(call(s, PARENT, 'plan_queue_status', { sinceVersion: 12 })).rejects.toThrow();
    const schema = createPlanQueueToolDefinitions({ instanceId: PARENT, planQueueTools: ops })
      .find(tool => tool.name === 'plan_queue_status')!.inputSchema;
    expect(JSON.stringify(schema)).toContain('sinceVersion');
  });
  it('advertises and accepts authenticated adoption of a stranded run', async () => {
    const ops = fakeOps();
    const tool = createPlanQueueToolDefinitions({ instanceId: PARENT, planQueueTools: ops }).find((tool) => tool.name === 'plan_queue_control')!;
    expect(tool.description).toContain('No adoption or handover needed');
    expect(tool.description).toContain('adopt to receive questions and summaries, or cancel only when James asked');
    expect(JSON.stringify(tool.inputSchema)).toContain('adopt');
    await call(server(ops), PARENT, 'plan_queue_control', { action: 'adopt', run_id: 'run-1' });
    expect(ops.calls).toEqual([['control', PARENT, { action: 'adopt', run_id: 'run-1' }]]);
  });
  it('accepts retry-landing as an authenticated item control action', async () => {
    const ops = fakeOps();
    await call(server(ops), PARENT, 'plan_queue_control', { action: 'retry-landing', item_id: 'item-1' });
    expect(ops.calls).toEqual([['control', PARENT, { action: 'retry-landing', item_id: 'item-1' }]]);
  });
  it('recognises exactly its own RPC methods', () => {
    expect(PLAN_QUEUE_TOOL_NAMES.every((name) => isPlanQueueRpcMethod(`orchestrator_tools.${name}`))).toBe(true);
    expect(isPlanQueueRpcMethod('orchestrator_tools.request_doc_review')).toBe(false);
    expect(isPlanQueueRpcMethod('plan_queue_start')).toBe(false);
  });

  it('hides plan_queue_start from queue-spawned instances and keeps the role tools', () => {
    const ops = fakeOps();
    const forWorker = createPlanQueueToolDefinitions({ instanceId: WORKER, planQueueTools: ops }).map((t) => t.name);
    expect(forWorker).not.toContain('plan_queue_start');
    expect(forWorker).toContain('plan_queue_report_verdict');
    expect(forWorker).toContain('plan_queue_report_ready');
    // The live-test child tools are for queue-spawned sessions only; every other tool is open to the parent.
    expect(createPlanQueueToolDefinitions({ instanceId: PARENT, planQueueTools: ops }).map((t) => t.name))
      .toEqual(PLAN_QUEUE_TOOL_NAMES.filter((name) => !name.startsWith('plan_queue_livetest_child_')));
    expect(createPlanQueueToolDefinitions({ instanceId: PARENT, planQueueTools: null })).toEqual([]);
  });

  it('passes the RPC-authenticated caller, never an argument, as the caller identity', async () => {
    const ops = fakeOps();
    const s = server(ops);
    await call(s, WORKER, 'plan_queue_report_verdict', { item_id: 'item-1', verdict: 'PASS', instanceId: PARENT, not_checked: [] });
    expect(ops.calls[0]).toEqual(['reportVerdict', WORKER, {
      item_id: 'item-1', verdict: 'PASS', findings: [], gates_run: [], document_complete: true, need_james: [], not_checked: [],
    }]);
  });

  it('passes a worker\'s report to the coordinator under the authenticated caller, and rejects an incomplete one', async () => {
    const ops = fakeOps();
    const s = server(ops);
    const report = { item_id: 'item-1', summary: 'Done.', as_built: 'Built it.', checks_run: [{ command: 'npm run lint', exitCode: 0 }], deferred_checks: [], follow_ups: [] };
    await call(s, WORKER, 'plan_queue_report_ready', { ...report, instanceId: PARENT });
    expect(ops.calls).toEqual([['reportReady', WORKER, report]]);
    await expect(call(s, WORKER, 'plan_queue_report_ready', { ...report, as_built: undefined })).rejects.toThrow();
    await expect(call(s, WORKER, 'plan_queue_report_ready', { ...report, summary: '  ' })).rejects.toThrow();
    expect(ops.calls).toHaveLength(1);
    const tool = createPlanQueueToolDefinitions({ instanceId: WORKER, planQueueTools: ops }).find((t) => t.name === 'plan_queue_report_ready')!;
    expect(tool.inputSchema['required']).toEqual(['item_id', 'summary', 'as_built', 'checks_run', 'deferred_checks', 'follow_ups']);
  });

  it('takes rerun_specs naming spec files inside the project, and refuses anything else', async () => {
    const ops = fakeOps();
    const s = server(ops);
    const report = { item_id: 'item-1', summary: 'Done.', as_built: 'Built it.', checks_run: [], deferred_checks: [], follow_ups: [] };
    const specs = ['src/main/a.spec.ts', 'scripts/b.test.mjs', 'src/a..b.spec.tsx'];
    await call(s, WORKER, 'plan_queue_report_ready', { ...report, rerun_specs: specs });
    expect(ops.calls).toEqual([['reportReady', WORKER, { ...report, rerun_specs: specs }]]);
    for (const refused of ['/etc/a.spec.ts', '../a.spec.ts', 'src/../../a.spec.ts', '-u', '--shard=1.spec.ts', 'src\\a.spec.ts',
      'C:/a.spec.ts', 'src/a.ts', 'a.spec.ts\nrm -rf x.spec.ts', 'src/main',
      // Tidied up, these would become other text than what was checked here: the first an option.
      './--config=a.spec.ts', 'src/./a.spec.ts', 'src//a.spec.ts']) {
      await expect(call(s, WORKER, 'plan_queue_report_ready', { ...report, rerun_specs: [refused] }), refused).rejects.toThrow();
    }
    await expect(call(s, WORKER, 'plan_queue_report_ready', { ...report, rerun_specs: Array.from({ length: 21 }, (_, at) => `${at}.spec.ts`) })).rejects.toThrow();
    expect(ops.calls).toHaveLength(1);
    const tool = createPlanQueueToolDefinitions({ instanceId: WORKER, planQueueTools: ops }).find((t) => t.name === 'plan_queue_report_ready')!;
    expect(tool.inputSchema['properties']).toHaveProperty('rerun_specs');
  });

  it('accepts nothing_to_change on a worker\'s report, advertises it as optional, and still takes a report without it', async () => {
    const ops = fakeOps();
    const s = server(ops);
    const report = { item_id: 'item-1', summary: 'Done.', as_built: 'Already there.', checks_run: [], deferred_checks: [], follow_ups: [] };
    await call(s, WORKER, 'plan_queue_report_ready', { ...report, nothing_to_change: true });
    await call(s, WORKER, 'plan_queue_report_ready', report);
    expect(ops.calls).toEqual([['reportReady', WORKER, { ...report, nothing_to_change: true }], ['reportReady', WORKER, report]]);
    await expect(call(s, WORKER, 'plan_queue_report_ready', { ...report, nothing_to_change: 'yes' })).rejects.toThrow();
    const tool = createPlanQueueToolDefinitions({ instanceId: WORKER, planQueueTools: ops }).find((t) => t.name === 'plan_queue_report_ready')!;
    expect(tool.inputSchema['properties']).toHaveProperty('nothing_to_change');
    expect(tool.inputSchema['required']).not.toContain('nothing_to_change');
  });

  it('advertises finding kinds and deferred checks, and passes them to the coordinator', async () => {
    const ops = fakeOps();
    const s = server(ops);
    const tool = createPlanQueueToolDefinitions({ instanceId: WORKER, planQueueTools: ops }).find((t) => t.name === 'plan_queue_report_verdict')!;
    const properties = tool.inputSchema['properties'] as Record<string, { items?: { properties?: Record<string, { enum?: string[] }> } }>;
    expect(properties['findings'].items!.properties!['kind'].enum).toEqual(['code', 'environment', 'needs-human']);
    expect(properties['findings'].items!.properties).toHaveProperty('missing');
    expect(properties).toHaveProperty('deferred_checks');
    expect(properties).toHaveProperty('criteria_total');
    await call(s, WORKER, 'plan_queue_report_verdict', {
      item_id: 'item-1', verdict: 'PASS', not_checked: [], criteria_total: 4,
      findings: [{ severity: 'low', confidence: 80, summary: 'No Node 22 here.', kind: 'environment', missing: 'Node 22 on the PATH' }],
      deferred_checks: [{ title: 'Each provider calls the tool', whyDeferred: 'Needs a rebuilt app.' }],
    });
    expect(ops.calls[0][2]).toMatchObject({ criteria_total: 4, deferred_checks: [{ title: 'Each provider calls the tool' }], findings: [{ kind: 'environment', missing: 'Node 22 on the PATH' }] });
    await expect(call(s, WORKER, 'plan_queue_report_verdict', { item_id: 'item-1', verdict: 'PASS', not_checked: [], findings: [{ severity: 'low', confidence: 80, summary: 'x', kind: 'maybe' }] })).rejects.toThrow();
  });

  it('advertises a finding\'s kind of fault and lesson, and both are read back from the stored verdict', async () => {
    await initSqliteWasm();
    const db = createSqliteWasmDatabase(':memory:');
    runLoopMigrations(db);
    const store = new PlanQueueStore(db);
    store.upsertRun({
      id: 'run', parentInstanceId: PARENT, parentHistoryThreadId: null, kind: 'plans', workspaceCwd: '/repo',
      status: 'running', config: DEFAULT_PLAN_QUEUE_CONFIG.plans, relaxation: null,
      workerProvider: 'claude', workerModel: null, startedAt: 1, endedAt: null,
    });
    store.upsertItem(newPlanQueueItem('item-1', 'run', '/repo/item_plan.md', 1));
    const ops = fakeOps();
    ops.reportVerdict = (_caller: string, args: PlanQueueReportVerdictArgs) => {
      store.history.recordVerdict({ itemId: args.item_id, runId: 'run', round: 1, verdict: args.verdict, findings: args.findings,
        gatesRun: args.gates_run, notChecked: args.not_checked, worktreeHead: null, documentSha256: null });
      return { accepted: true };
    };

    const tool = createPlanQueueToolDefinitions({ instanceId: WORKER, planQueueTools: ops }).find((t) => t.name === 'plan_queue_report_verdict')!;
    const findings = (tool.inputSchema['properties'] as Record<string, { items?: { properties?: Record<string, unknown> } }>)['findings'];
    expect(findings.items!.properties).toMatchObject({ fault: { type: 'string' }, lesson: { type: 'string' } });
    await call(server(ops), WORKER, 'plan_queue_report_verdict', {
      item_id: 'item-1', verdict: 'FAIL', not_checked: [],
      findings: [{ severity: 'high', confidence: 90, summary: 'No test covers the retry.', fault: 'missing test', lesson: 'Add a test for every retry path.' }],
    });

    expect(store.history.listVerdicts('item-1')[0].findings).toMatchObject([{ fault: 'missing test', lesson: 'Add a test for every retry path.' }]);
    db.close();
  });

  it('refuses plan_queue_start from a queue-spawned instance at dispatch', async () => {
    const ops = fakeOps();
    await expect(call(server(ops), WORKER, 'plan_queue_start', { kind: 'plans' })).rejects.toThrow(/plan_queue_start tool unavailable/);
    expect(ops.start).not.toHaveBeenCalled();
  });

  it('validates arguments before reaching the coordinator', async () => {
    const ops = fakeOps();
    const s = server(ops);
    await expect(call(s, PARENT, 'plan_queue_start', { kind: 'everything' })).rejects.toThrow();
    await expect(call(s, PARENT, 'plan_queue_answer', { item_id: 'x' })).rejects.toThrow();
    await expect(call(s, WORKER, 'plan_queue_report_verdict', { item_id: 'x', verdict: 'MAYBE' })).rejects.toThrow();
    expect(ops.calls).toEqual([]);
    await call(s, PARENT, 'plan_queue_start', { kind: 'livetests', glob: 'docs/plans/*', relax_settings: true });
    expect(ops.calls[0]).toEqual(['start', PARENT, { kind: 'livetests', glob: 'docs/plans/*', relax_settings: true }]);
  });

  it('advertises decision metadata and forwards validated technical evidence to the coordinator', async () => {
    const ops = fakeOps();
    const definitions = createPlanQueueToolDefinitions({ instanceId: WORKER, planQueueTools: ops });
    const triage = definitions.find((tool) => tool.name === 'plan_queue_report_triage')!;
    const decision = { kind: 'technical', recommendedOptionId: 'quiet', reason: 'Use project conventions.', evidence: 'AGENTS.md specifies the quiet runner.' };
    await triage.handler({
      run_id: 'run-1', records: [{ documentPath: '/repo/a_plan.md', disposition: 'needs-answer', question: {
        question: 'Which runner?', options: [{ id: 'quiet', label: 'Use the quiet runner' }, { id: 'skip', label: 'Leave it alone' }], decision,
      } }],
    });
    expect(ops.calls[0]).toMatchObject(['reportTriage', WORKER, { records: [{ question: { decision } }] }]);
    expect(JSON.stringify(triage.inputSchema)).toContain('recommendedOptionId');
    expect(JSON.stringify(triage.inputSchema)).toContain('human-authority');
    expect(JSON.stringify(triage.inputSchema)).toContain('human-input');
    expect(definitions.find((tool) => tool.name === 'plan_queue_answer')!.description).not.toContain('Ask James first');
  });

  it('rejects invalid automatic recommendations before invoking triage operations', async () => {
    const ops = fakeOps();
    const triage = createPlanQueueToolDefinitions({ instanceId: WORKER, planQueueTools: ops }).find((tool) => tool.name === 'plan_queue_report_triage')!;
    await expect(triage.handler({ run_id: 'run-1', records: [{ documentPath: '/repo/a_plan.md', disposition: 'needs-answer', question: {
      question: 'Which runner?', options: [{ id: 'quiet', label: 'Use quiet' }, { id: 'skip', label: 'Leave it alone' }],
      decision: { kind: 'technical', recommendedOptionId: 'skip', reason: 'Routine choice.', evidence: 'Some evidence.' },
    } }] })).rejects.toThrow();
    expect(ops.calls).toEqual([]);
  });
});


it('advertises routing edits, validates them, and keeps bulk controls off MCP', async () => {
  const ops = fakeOps();
  const tool = createPlanQueueToolDefinitions({ instanceId: PARENT, planQueueTools: ops }).find((tool) => tool.name === 'plan_queue_control')!;
  expect(JSON.stringify(tool.inputSchema)).toContain('set-routing');
  expect(JSON.stringify(tool.inputSchema)).toContain('move_in_progress');
  await tool.handler({ action: 'set-routing', run_id: 'run', routing: { workers: [{ provider: 'claude', account_ids: ['account'] }], verifiers: [] }, move_in_progress: false });
  expect(ops.calls[0]).toMatchObject(['control', PARENT, { action: 'set-routing', move_in_progress: false }]);
  await expect(tool.handler({ action: 'pause-all' })).rejects.toThrow();
  await expect(tool.handler({ action: 'set-routing', run_id: 'run', routing: { workers: [{ provider: 'claude', accountIds: ['typo'] }], verifiers: [] } })).rejects.toThrow();
  expect(ops.calls).toHaveLength(1);
});

describe('plan queue tool replies say what to do next', () => {
  const ACCEPTED = 'Accepted. Do not send this again.';
  const definition = (ops: PlanQueueToolOperations, id: string, name: string) =>
    createPlanQueueToolDefinitions({ instanceId: id, planQueueTools: ops }).find((tool) => tool.name === name)!;

  it('adds the accepted message to an answer and a control reply, keeping their fields', async () => {
    const ops = fakeOps();
    ops.answer = vi.fn(async () => ({ recorded: true }));
    ops.control = vi.fn(async () => ({ done: true }));
    expect(await definition(ops, PARENT, 'plan_queue_answer').handler({ item_id: 'item-1', option_id: 'quiet' }))
      .toEqual({ recorded: true, message: ACCEPTED });
    expect(await definition(ops, PARENT, 'plan_queue_control').handler({ action: 'adopt', run_id: 'run-1' }))
      .toEqual({ done: true, message: ACCEPTED });
  });

  it('adds it to a live-check child message and remove reply too', async () => {
    const ops = fakeOps();
    expect(await definition(ops, WORKER, 'plan_queue_livetest_child_remove').handler({ child_id: 'c1' }))
      .toEqual({ ok: 'livetestChildRemove', message: ACCEPTED });
  });

  it('leaves a reply that already has a message untouched', async () => {
    const ops = fakeOps();
    ops.start = vi.fn(async () => ({ runId: 'run-1', message: 'Run started.' }));
    expect(await definition(ops, PARENT, 'plan_queue_start').handler({ kind: 'plans' }))
      .toEqual({ runId: 'run-1', message: 'Run started.' });
  });

  it('turns a thrown error into a refusal that ends with a next step', async () => {
    const ops = fakeOps();
    ops.answer = vi.fn(async () => { throw new Error('Item item-1 is not waiting for an answer.'); });
    await expect(definition(ops, PARENT, 'plan_queue_answer').handler({ item_id: 'item-1', option_id: 'quiet' }))
      .rejects.toThrow('Refused: Item item-1 is not waiting for an answer. Do not retry unless the reason above has changed.');
    // Argument-validation errors get the same ending.
    await expect(definition(ops, PARENT, 'plan_queue_answer').handler({ item_id: 'item-1' }))
      .rejects.toThrow(/^Refused: [\s\S]*Do not retry unless the reason above has changed\.$/);
  });

  it('never adds the message to the reads or to the two replies that can mean "call again"', async () => {
    const ops = fakeOps();
    for (const more of [true, false]) {
      ops.clearSetAside = vi.fn(async () => ({ cleared: 1, left: 2, more, failed: [] }));
      expect(await definition(ops, PARENT, 'plan_queue_set_aside_clear').handler({}))
        .toEqual({ cleared: 1, left: 2, more, failed: [] });
    }
    for (const unmatched of [['/repo/a_plan.md'], []]) {
      ops.reportTriage = vi.fn(async () => ({ applied: 1, unmatched }));
      expect(await definition(ops, WORKER, 'plan_queue_report_triage').handler({ run_id: 'run-1', records: [{ documentPath: '/repo/a_plan.md', disposition: 'ready' }] }))
        .toEqual({ applied: 1, unmatched });
    }
    expect(await definition(ops, PARENT, 'plan_queue_set_aside').handler({})).toEqual({ ok: 'setAside' });
    expect(await definition(ops, WORKER, 'plan_queue_livetest_child_read').handler({ child_id: 'c1' })).toEqual({ ok: 'livetestChildRead' });
  });
});

describe('the missing-tool rules the queue prompts point to', () => {
  const gap = CAPABILITY_TOOL_SPECS.plan_queue_report_capability_gap.description;

  it('keeps every capability tool description within the 2,048 characters Claude Code keeps', () => {
    for (const [name, spec] of Object.entries(CAPABILITY_TOOL_SPECS)) {
      expect(spec.description.length, name).toBeLessThanOrEqual(2048);
    }
  });

  it('points a local job at the tool, whose description holds the report, authority and cross-project rules', () => {
    const pointer = capabilityRules('/workspace').join('\n');
    expect(pointer).toContain('plan_queue_report_capability_gap');
    expect(pointer).not.toContain('capabilityKey');
    expect(gap).toMatch(/item_id, or run_id and document_path for triage/);
    expect(gap).toContain('keep the original check open and end your turn');
    expect(gap).toContain('capabilityKey and provider stable lowercase');
    expect(gap).toContain('human-authority');
    expect(gap).toContain('"capabilityKey":"owned-test-session"');
    expect(gap).toContain('A report grants no authority');
    expect(gap).toContain('plan_queue_authorize_capability_repairs');
    expect(gap).toContain('cannot create another repair');
    expect(gap).toContain('repairRepository (other paths are refused)');
    expect(gap).toContain('Never work around a missing Harness control by changing the blocked application');
  });

  it('keeps the whole text in the prompt of a computer that has no Harness tools', () => {
    const remote = capabilityRules('/workspace', true).join('\n');
    expect(remote).toContain('capability_gaps');
    expect(remote).toContain('Follow the gap schema below');
    expect(remote).toContain('Complete gap example');
    expect(remote).toContain('Capture grants no authority');
    expect(remote).toContain('repairRepository');
  });
});
