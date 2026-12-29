import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ChatStore } from '../chats/chat-store';
import { ContextEvidenceCoordinator } from '../context-evidence/context-evidence-coordinator';
import { wrapOrchestratorToolsWithEvidence } from './orchestrator-tool-evidence-wrapper';
import { OrchestratorToolsRpcClient } from './orchestrator-tools-rpc-client';
import { OrchestratorToolsRpcServer } from './orchestrator-tools-rpc-server';
import { runPlanQueueCli } from './plan-queue-cli';
import { createPlanQueueToolDefinitions, type PlanQueueToolOperations } from './plan-queue-tools';

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }));

function fixture(userDataPath = '/tmp') {
  const queueHealth = { heading: 'Queue health', notice: 'Some tests moved', Attempts: '42' };
  const parked = { itemId: 'later-job', state: 'parked', document: 'café_plan.md' };
  const run = { parentInstanceId: 'owner', kind: 'plans', workspace: '/elsewhere', status: 'completed' };
  const status = vi.fn(() => ({
    runs: [
      { ...run, runId: 'first', items: [{ ...parked, itemId: 'discarded', discardedAt: 1, detail: 'x'.repeat(32_000) }] },
      { ...run, runId: 'later-run', status: 'paused', items: [] },
      { ...run, runId: 'finished', items: [parked] },
    ],
    queueHealth,
  }));
  const control = vi.fn(async () => ({ done: true }));
  const captured: string[] = [];
  const evidence = new ContextEvidenceCoordinator({
    captureService: { capture: async input => {
      captured.push(new TextDecoder().decode(input.content));
      return { status: 'captured', record: { id: 'report', status: 'complete', conversationId: input.conversationId } } as never;
    } },
    cardService: { build: vi.fn() }, retrievalService: {} as never,
  });
  const server = new OrchestratorToolsRpcServer({
    userDataPath, operatorDbPath: join(userDataPath, 'unused-queue-status.db'), registerCleanup: () => undefined,
    isKnownLocalInstance: id => id === 'reader' || id === 'restricted',
    restrictedTools: id => id === 'restricted' ? ['list_remote_nodes'] : undefined,
    planQueueTools: { status, control, isQueueInstance: () => false } as unknown as PlanQueueToolOperations,
    resolveContextEvidence: () => ({ conversationId: 'thread', mode: 'enforce', coordinator: evidence }),
    toolFactory: context => wrapOrchestratorToolsWithEvidence(createPlanQueueToolDefinitions(context), {
      ...context, ledger: { getLatestInputSource: async () => ({ id: 'turn', threadId: 'thread', role: 'user' }) } as never,
    }, { getByInstanceId: () => null } as unknown as ChatStore),
  });
  const call = (method: string, payload: Record<string, unknown>, instanceId = 'reader') =>
    server.handleRequest({ method, params: { instanceId, payload } });
  const cli = async (...args: string[]) => {
    let output = '';
    await runPlanQueueCli(args, { client: { call: (method, payload) => call(method, payload) },
      env: { AI_ORCHESTRATOR_INSTANCE_ID: 'reader' }, cwd: '/here', stdout: text => { output += text; } });
    return output;
  };
  return { cli, call, status, captured, control, evidence, server };
}

describe('Plan Queue command-line reads with evidence capture', () => {
  it('delivers a job list larger than a socket packet with every file name intact', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'queue-list-'));
    const { server, status, captured } = fixture(dir);
    const snapshot = status();
    const jobs = Array.from({ length: 800 }, (_, i) => ({
      itemId: String(i), state: 'parked', document: `${i}-${'資料🎯'.repeat(12)}_plan.md`,
    }));
    snapshot.runs[2]!.items = jobs;
    status.mockReturnValue(snapshot);
    try {
      await server.start();
      const env = {
        AI_ORCHESTRATOR_INSTANCE_ID: 'reader',
        AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_SOCKET: server.getSocketPath()!,
        AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_CAPABILITY: server.getInstanceCapability('reader')!,
      };
      let output = '';
      await runPlanQueueCli(['jobs', '--all', '--json'], {
        env, client: new OrchestratorToolsRpcClient({ env }), stdout: text => { output += text; },
      });
      expect(JSON.parse(output).jobs.map((job: { document: string }) => job.document)).toEqual(jobs.map(job => job.document));
      expect(captured).toHaveLength(1);
    } finally {
      await server.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('finds work beyond the preview and keeps ordinary tool previews, folder filters and caller checks', async () => {
    const { cli, call, status, captured, control } = fixture();
    const report = await call('orchestrator_tools.plan_queue_status', {});
    expect(report).toMatchObject({ truncated: true });
    expect(JSON.stringify(report)).not.toContain('later-run');
    expect(await cli('list')).toContain('later-run | paused');
    expect(await cli('jobs')).toContain('No set-aside jobs here');
    expect(await cli('list', '--all')).toContain('finished | completed');
    expect(await cli('jobs', '--all')).toBe('later-job | no reason recorded | café_plan.md\n');
    expect(await cli('health')).toBe('Queue health\nSome tests moved\nAttempts: 42\n');
    const { runs } = JSON.parse(await cli('list', '--all', '--json'));
    const { jobs } = JSON.parse(await cli('jobs', '--all', '--json'));
    expect(runs.map((run: { runId: string }) => run.runId)).toEqual(['later-run', 'finished']);
    expect(jobs).toEqual([{ itemId: 'later-job', runId: 'finished', document: 'café_plan.md', reason: null }]);
    expect(JSON.parse(await cli('health', '--json'))).toEqual({ heading: 'Queue health', notice: 'Some tests moved', lines: { Attempts: '42' } });
    expect(status).toHaveBeenCalledTimes(9);
    expect(captured).toHaveLength(9);
    expect(captured.every(text => text.includes('later-job') && text.includes('detail'))).toBe(true);
    expect(control).not.toHaveBeenCalled();
    await cli('resume-item', jobs[0].itemId);
    await cli('resume', runs[0].runId);
    expect(control.mock.calls).toEqual([['reader', { action: 'resume-item', item_id: 'later-job' }],
      ['reader', { action: 'resume', run_id: 'later-run' }]]);
  });

  it('returns nothing when enforced capture fails after the status read', async () => {
    const { cli, evidence, status } = fixture();
    vi.spyOn(evidence, 'captureAioMcpResult').mockRejectedValueOnce(new Error('disk full'));
    await expect(cli('list')).rejects.toThrow('CAPTURE_EXCEPTION');
    expect(status).toHaveBeenCalledOnce();
  });

  it('restricts the read like status and returns only the selected fields', async () => {
    const { call, status } = fixture();
    const method = 'orchestrator_tools.plan_queue_cli.status';
    await expect(call(method, { view: 'list' }, 'restricted')).rejects.toThrow('may call only');
    await expect(call(method, { view: 'jobs' }, 'unknown')).rejects.toThrow('unknown orchestrator-tools instance');
    await expect(call(method, { view: 'jobs', run_id: 'first' })).rejects.toThrow();
    await expect(call(method, { view: 'control' })).rejects.toThrow();
    expect(status).not.toHaveBeenCalled();
    const [list, jobs, health] = await Promise.all(['list', 'jobs', 'health'].map(view => call(method, { view })));
    expect(JSON.stringify(list)).not.toMatch(/detail|document|queueHealth/);
    expect(JSON.stringify(jobs)).not.toMatch(/detail|parentInstanceId|queueHealth/);
    expect(Object.keys(health as object)).toEqual(['queueHealth']);
    expect(status).toHaveBeenCalledWith('reader');
  });
});
