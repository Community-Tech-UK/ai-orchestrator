import { describe, expect, it, vi } from 'vitest';
import { runAboutCli, runCostHistoryCli } from './app-maintenance-cli';
import { OrchestratorToolsUnavailableError } from './orchestrator-tools-rpc-client';

const BUILD = {
  version: '0.1.0', dataFolder: '/fixture/data', builtAt: '2026-12-09T00:39:51.336Z', branch: 'main',
  commit: 'a'.repeat(40), dirty: true,
  migrations: [{ name: 'Memory database', level: '083_fixture' }, { name: 'Loops and queue', level: null }],
};

describe('aio-mcp about', () => {
  it('prints the About tab\'s copied lines, with Unverified for a missing level', async () => {
    const call = vi.fn(async () => BUILD);
    const stdout = vi.fn();
    await runAboutCli([], { client: { call }, stdout });
    expect(call).toHaveBeenCalledWith('orchestrator_tools.app.about', {});
    expect(stdout.mock.calls[0][0]).toBe([
      'Version: 0.1.0', 'Build: 2026-12-09T00:39:51.336Z', 'Branch: main', `Commit: ${'a'.repeat(40)}`,
      'Local changes at build: Yes', 'Data folder: /fixture/data',
      'Memory database: 083_fixture', 'Loops and queue: Unverified',
    ].join('\n') + '\n');
  });

  it('marks unknown provenance as Unverified, as the About tab does', async () => {
    const call = vi.fn(async () => ({ ...BUILD, builtAt: null, branch: null, commit: null, dirty: null }));
    const stdout = vi.fn();
    await runAboutCli([], { client: { call }, stdout });
    expect(stdout.mock.calls[0][0]).toContain('Commit: Unverified\nLocal changes at build: Unverified\n');
  });

  it('prints JSON and rejects other options before asking the app', async () => {
    const call = vi.fn(async () => BUILD);
    const stdout = vi.fn();
    await runAboutCli(['--json'], { client: { call }, stdout });
    expect(JSON.parse(stdout.mock.calls[0][0])).toEqual(BUILD);
    call.mockClear();
    await expect(runAboutCli(['--all'], { client: { call }, stdout })).rejects.toThrow('--json');
    expect(call).not.toHaveBeenCalled();
  });
});

describe('aio-mcp cost-history', () => {
  it('reports status in the card\'s words', async () => {
    const call = vi.fn(async () => ({ claudeCutoff: 1, scopedRows: 913, mismatchedRows: 338, originalUsd: 4477.681, currentUsd: 3801.443, unverifiedRows: 2 }));
    const stdout = vi.fn();
    await runCostHistoryCli(['status'], { client: { call }, stdout });
    expect(call).toHaveBeenCalledWith('orchestrator_tools.cost_history.status', {});
    expect(stdout).toHaveBeenCalledWith('338 of 913 checked rows differ from their originals: $3801.44 recorded versus $4477.68 original.\n'
      + '2 rows cannot be identified as affected Claude rows with confidence, so they stay as they are.\n');
  });

  it('says when restoration cannot run on this install', async () => {
    const call = vi.fn(async () => ({ claudeCutoff: null, scopedRows: 0, mismatchedRows: 0, originalUsd: 0, currentUsd: 0, unverifiedRows: 0 }));
    const stdout = vi.fn();
    await runCostHistoryCli(['status'], { client: { call }, stdout });
    expect(stdout.mock.calls[0][0]).toContain('cannot be resolved');
  });

  it('restores and reports the change, and nothing-to-do plainly', async () => {
    const call = vi.fn(async () => ({ status: 'restored', rows: 338, beforeUsd: 10, afterUsd: 686.24 }));
    const stdout = vi.fn();
    await runCostHistoryCli(['restore'], { client: { call }, stdout });
    expect(call).toHaveBeenCalledWith('orchestrator_tools.cost_history.restore', {});
    expect(stdout).toHaveBeenCalledWith('Restored 338 rows ($10.00 → $686.24).\n');
    call.mockResolvedValueOnce({ status: 'noop', rows: 0, beforeUsd: 0, afterUsd: 0 });
    await runCostHistoryCli(['restore'], { client: { call }, stdout });
    expect(stdout).toHaveBeenLastCalledWith('Nothing to restore: recorded history already matches its originals.\n');
  });

  it.each([
    ['restore', 'missing-cutoff', 'per-turn booking boundary is unavailable'],
    ['restore', 'failed', 'Restoration failed and was rolled back'],
    ['undo', 'failed', 'Undo failed and was rolled back'],
  ])('fails %s when the app reports %s', async (command, status, message) => {
    const call = vi.fn(async () => ({ status, rows: 0, beforeUsd: 0, afterUsd: 0 }));
    await expect(runCostHistoryCli([command], { client: { call }, stdout: vi.fn() })).rejects.toThrow(message);
  });

  it.each([['restore'], ['undo']])('says %s may have changed history when the answer is lost after sending', async command => {
    const call = vi.fn(async () => { throw new Error('orchestrator-tools RPC request timed out'); });
    await expect(runCostHistoryCli([command], { client: { call }, stdout: vi.fn() }))
      .rejects.toThrow('timed out. Recorded history may have changed; run aio-mcp cost-history status to check.');
  });

  it.each([
    ['outside a session', new OrchestratorToolsUnavailableError()],
    ['when Harness refuses the connection', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })],
  ])('passes a request that never reached Harness through unchanged (%s)', async (_case, error) => {
    const call = vi.fn(async () => { throw error; });
    await expect(runCostHistoryCli(['restore'], { client: { call }, stdout: vi.fn() })).rejects.toBe(error);
  });

  it('adds one full stop, not two, to an error that already ends with one', async () => {
    const call = vi.fn(async () => { throw new Error('Cache reload failed.'); });
    await expect(runCostHistoryCli(['undo'], { client: { call }, stdout: vi.fn() }))
      .rejects.toThrow(/^Cache reload failed\. Recorded history may have changed/);
  });

  it('undoes and reports the change', async () => {
    const call = vi.fn(async () => ({ status: 'rolled-back', rows: 338, beforeUsd: 686.24, afterUsd: 10 }));
    const stdout = vi.fn();
    await runCostHistoryCli(['undo', '--json'], { client: { call }, stdout });
    expect(call).toHaveBeenCalledWith('orchestrator_tools.cost_history.undo', {});
    expect(JSON.parse(stdout.mock.calls[0][0])).toEqual({ status: 'rolled-back', rows: 338, beforeUsd: 686.24, afterUsd: 10 });
  });

  it.each([['apply'], ['status', '--force']])('rejects %s before asking the app', async (...argv) => {
    const call = vi.fn();
    await expect(runCostHistoryCli(argv, { client: { call }, stdout: vi.fn() })).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
  });
});
