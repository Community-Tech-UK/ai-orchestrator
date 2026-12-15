import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const logged = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock('../logging/logger', () => ({
  getLogger: () => ({
    info: (...args: unknown[]) => { logged.calls.push(args); },
    warn: vi.fn(), error: vi.fn(), debug: vi.fn(),
  }),
}));

import { runAdminActionCli } from './admin-action-cli';
import { dispatchAdminActionCliRpc, isAdminActionCliRpcMethod } from './orchestrator-tools-rpc-admin-action';
import { isAioMcpSubcommand } from './aio-mcp-dispatcher';
import { PermissionRegistry, getPermissionRegistry } from '../orchestration/permission-registry';
import type { PermissionDecision, PermissionRequest } from '../../shared/types/permission-registry.types';
import type { AdminActionOperations } from '../admin-actions/admin-action-service';

const METHOD = 'orchestrator_tools.admin_action.run';
const OFF = { node: 'ct-test-mac', action: 'macos-auto-updates-off' };
const RESULT = { node: 'ct-test-mac', action: 'macos-auto-updates-off', summary: 'Automatic macOS update installation is now off on the test Mac.' };

describe('aio-mcp admin-action', () => {
  it('is a registered subcommand', () => {
    expect(isAioMcpSubcommand('admin-action')).toBe(true);
  });

  it.each([
    [['ct-test-mac']],
    [['ct-test-mac', 'macos-auto-updates-off', '/Users/suas/work', 'extra']],
    [['ct-test-mac', 'macos-auto-updates-off', '--force']],
    [['--node', 'ct-test-mac']],
  ])('rejects %j before making a request', async (argv) => {
    const call = vi.fn();
    await expect(runAdminActionCli(argv, { client: { call }, stdout: vi.fn() })).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
  });

  it('passes the words through, and prints the plain result or JSON', async () => {
    const call = vi.fn(async () => RESULT);
    const stdout = vi.fn();
    await runAdminActionCli(['ct-test-mac', 'macos-spotlight-exclude-path', '/Users/suas/work', '--json'], { client: { call }, stdout });
    expect(call).toHaveBeenCalledWith(METHOD, { node: 'ct-test-mac', action: 'macos-spotlight-exclude-path', path: '/Users/suas/work' }, { signal: expect.any(AbortSignal) });
    expect(JSON.parse(stdout.mock.calls[0][0])).toEqual(RESULT);
    const plain = vi.fn();
    await runAdminActionCli(['ct-test-mac', 'macos-auto-updates-off'], { client: { call }, stdout: plain });
    expect(plain.mock.calls[0][0]).toBe(`${RESULT.summary}\n`);
  });

  it('prints what a read-only action found after the summary', async () => {
    const call = vi.fn(async () => ({ ...RESULT, action: 'macos-restart-log', output: 'line a\nline b' }));
    const stdout = vi.fn();
    await runAdminActionCli(['ct-test-mac', 'macos-restart-log'], { client: { call }, stdout });
    expect(stdout.mock.calls[0][0]).toBe(`${RESULT.summary}\nline a\nline b\n`);
  });

  it('sends even a disallowed action to the app, so the refusal is logged there', async () => {
    const call = vi.fn(async () => { throw new Error('Refused: nope'); });
    await expect(runAdminActionCli(['ct-test-mac', 'erase-disk'], { client: { call }, stdout: vi.fn() })).rejects.toThrow('Refused');
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('explains a long wait plainly', async () => {
    const deadline = new AbortController();
    const call = vi.fn(async () => { deadline.abort(); throw new Error('cancelled'); });
    await expect(runAdminActionCli(['ct-test-mac', 'macos-auto-updates-off'], { client: { call }, stdout: vi.fn(), deadline: deadline.signal })).rejects.toThrow('Stopped waiting after 10 minutes');
  });

  it('prints the allow-list as help', async () => {
    const stdout = vi.fn();
    await runAdminActionCli(['--help'], { stdout });
    expect(stdout.mock.calls[0][0]).toContain('ct-test-mac: macos-auto-updates-off, macos-auto-updates-on, macos-spotlight-exclude-path');
    expect(stdout.mock.calls[0][0]).toContain('windows-pc: windows-create-harnessmonitor, windows-remove-harnessmonitor');
  });
});

describe('admin-action RPC', () => {
  it('recognises only its own method', () => {
    expect(isAdminActionCliRpcMethod(METHOD)).toBe(true);
    expect(isAdminActionCliRpcMethod('orchestrator_tools.pause.hold')).toBe(false);
  });

  it('refuses a payload with extra fields, as a logged refusal and without asking James', async () => {
    logged.calls.length = 0;
    const requestApproval = vi.fn(async () => true);
    const ops: AdminActionOperations = { isEnabled: () => true, requestApproval, run: vi.fn(async () => ({ ok: true as const })) };
    await expect(dispatchAdminActionCliRpc(METHOD, 'session-1', { ...OFF, command: 'id' }, undefined, ops)).rejects.toThrow(/^Refused/);
    expect(requestApproval).not.toHaveBeenCalled();
    expect(logged.calls.some(call => call[0] === 'Administrator action' && (call[1] as { event: string }).event === 'refused')).toBe(true);
  });

  it('rejects an unknown method', async () => {
    await expect(dispatchAdminActionCliRpc('orchestrator_tools.admin_action.other', 'session-1', OFF)).rejects.toThrow('Unknown admin-action command');
  });
});

describe('admin-action approval through the real approval queue', () => {
  function answerNextRequest(granted: boolean, decidedBy: PermissionDecision['decidedBy']): Promise<PermissionRequest> {
    return new Promise((resolve) => {
      getPermissionRegistry().once('permission:requested', (request: PermissionRequest) => {
        getPermissionRegistry().resolve(request.id, granted, decidedBy);
        resolve(request);
      });
    });
  }
  const run = vi.fn();

  /** Real approval, real setting check shape; only the machine step is a fake. */
  async function approvalOps(enabled = true): Promise<AdminActionOperations> {
    const { defaultAdminActionOperations } = await import('../admin-actions/admin-action-service');
    const real = await defaultAdminActionOperations();
    return { ...real, isEnabled: () => enabled, run };
  }

  beforeEach(() => { PermissionRegistry._resetForTesting(); run.mockReset().mockResolvedValue({ ok: true }); });
  afterEach(() => { PermissionRegistry._resetForTesting(); });

  it('runs after James approves, with a plain card that names the action', async () => {
    const asked = answerNextRequest(true, 'user');
    await expect(dispatchAdminActionCliRpc(METHOD, 'session-1', OFF, undefined, await approvalOps())).resolves.toEqual(RESULT);
    const request = await asked;
    expect(request).toMatchObject({ instanceId: 'session-1', action: 'admin_action_run', details: OFF });
    expect(request.description).toContain('Turn off automatic macOS update installation on the test Mac');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each<[boolean, PermissionDecision['decidedBy']]>([
    [true, 'auto_approve'],
    [false, 'user'],
    [false, 'timeout'],
    [false, 'parent_deny'],
    [false, 'cancelled'],
  ])('runs nothing when the decision is granted=%s by %s', async (granted, decidedBy) => {
    void answerNextRequest(granted, decidedBy);
    await expect(dispatchAdminActionCliRpc(METHOD, 'session-1', OFF, undefined, await approvalOps())).rejects.toThrow('not approved');
    expect(run).not.toHaveBeenCalled();
  });

  it('withdraws the pending request when the agent disconnects', async () => {
    const controller = new AbortController();
    getPermissionRegistry().once('permission:requested', () => { controller.abort(); });
    await expect(dispatchAdminActionCliRpc(METHOD, 'session-1', OFF, controller.signal, await approvalOps())).rejects.toThrow();
    expect(getPermissionRegistry().getPendingCount()).toBe(0);
    expect(run).not.toHaveBeenCalled();
  });

  it('does not even ask James while the switch is off', async () => {
    const requested = vi.fn();
    getPermissionRegistry().on('permission:requested', requested);
    await expect(dispatchAdminActionCliRpc(METHOD, 'session-1', OFF, undefined, await approvalOps(false))).rejects.toThrow('Administrator actions are off');
    expect(requested).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });
});
