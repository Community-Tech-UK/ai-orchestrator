import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  inspect: vi.fn(), apply: vi.fn(), undo: vi.fn(), buildInfo: vi.fn(),
}));
vi.mock('../core/system/cost-history-restore-actions', () => ({
  inspectCostHistoryRestore: state.inspect,
  applyCostHistoryRestore: state.apply,
  undoCostHistoryRestore: state.undo,
}));
vi.mock('../app/running-build-info', () => ({ readRunningBuildInfo: state.buildInfo }));
vi.mock('../logging/logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock('electron', () => ({ app: { getVersion: () => '0.1.0', getPath: () => '/fixture/data' } }));

import { dispatchAppMaintenanceCliRpc, isAppMaintenanceCliRpcMethod } from './orchestrator-tools-rpc-app-maintenance';

describe('app maintenance RPC', () => {
  beforeEach(() => { for (const fn of Object.values(state)) fn.mockReset(); });

  it('recognises only its own methods', () => {
    expect(isAppMaintenanceCliRpcMethod('orchestrator_tools.cost_history.restore')).toBe(true);
    expect(isAppMaintenanceCliRpcMethod('orchestrator_tools.pause.status')).toBe(false);
  });

  it('serves the About card\'s data for the running app', async () => {
    const info = { version: '0.1.0', dataFolder: '/fixture/data', builtAt: null, branch: null, commit: null, dirty: null, migrations: [] };
    state.buildInfo.mockReturnValue(info);
    await expect(dispatchAppMaintenanceCliRpc('orchestrator_tools.app.about', {}, 'caller')).resolves.toEqual(info);
    expect(state.buildInfo).toHaveBeenCalledWith('0.1.0', '/fixture/data');
  });

  it('runs the same restoration actions the Costs card runs', async () => {
    state.inspect.mockReturnValue({ claudeCutoff: 1, scopedRows: 2, mismatchedRows: 1, originalUsd: 3, currentUsd: 2, unverifiedRows: 0 });
    state.apply.mockReturnValue({ status: 'restored', rows: 1, beforeUsd: 2, afterUsd: 3 });
    state.undo.mockReturnValue({ status: 'rolled-back', rows: 1, beforeUsd: 3, afterUsd: 2 });
    await expect(dispatchAppMaintenanceCliRpc('orchestrator_tools.cost_history.status', {}, 'caller')).resolves.toMatchObject({ mismatchedRows: 1 });
    await expect(dispatchAppMaintenanceCliRpc('orchestrator_tools.cost_history.restore', {}, 'caller')).resolves.toMatchObject({ status: 'restored' });
    await expect(dispatchAppMaintenanceCliRpc('orchestrator_tools.cost_history.undo', {}, 'caller')).resolves.toMatchObject({ status: 'rolled-back' });
    expect(state.apply).toHaveBeenCalledOnce();
    expect(state.undo).toHaveBeenCalledOnce();
  });

  it('accepts no payload and runs nothing when given one', async () => {
    await expect(dispatchAppMaintenanceCliRpc('orchestrator_tools.cost_history.restore', { force: true }, 'caller')).rejects.toThrow();
    expect(state.apply).not.toHaveBeenCalled();
  });
});
