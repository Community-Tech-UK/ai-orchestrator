import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG } from '@contracts/schemas/plan-queue';
import { evaluateOrchestrationCapability, inferRoleFromContext } from '../orchestration/role-capability-policy';
import type { SpawnChildCommand } from '../orchestration/orchestration-protocol.types';
import { machineSessionReasonOf } from '../../shared/utils/machine-session';
import { linearRunSessionMark } from '../../shared/utils/linear-run-session';
import { LIVETEST_CHILD_LIMIT, LIVETEST_CHILD_OWNER_KEY, LivetestChildService } from './plan-queue-livetest-child';
import { approvedBrowserToolsOf, approvedToolsOf, LIVETEST_CHILD_APPROVED_BROWSER_TOOLS_KEY, LIVETEST_CHILD_APPROVED_TOOLS_KEY } from '../mcp/livetest-child-tool-approval';
import type { PlanQueueInstanceRecord } from './plan-queue-host';
import type { PlanQueueRun } from './plan-queue.types';
import type { LivetestChildWorker } from './plan-queue-livetest-child';

const OWNER = 'worker-1';
type RunLike = Pick<PlanQueueRun, 'kind' | 'status' | 'config'>;

function record(id: string, over: Partial<PlanQueueInstanceRecord> = {}): PlanQueueInstanceRecord {
  return { id, status: 'idle', outputBuffer: [], ...over };
}

const PC: LivetestChildWorker = { id: 'node-pc', name: 'windows-pc', removesLinearTools: true, workingDirectory: 'C:\\aio-work' };

function setup(options: {
  owner?: Partial<PlanQueueInstanceRecord>; run?: RunLike | null; platform?: NodeJS.Platform;
  workers?: Record<string, LivetestChildWorker>;
} = {}) {
  const instances = new Map<string, PlanQueueInstanceRecord>();
  instances.set(OWNER, record(OWNER, {
    provider: 'claude', workingDirectory: '/work/tree', executionLocation: { type: 'local' },
    metadata: { planQueueRole: 'worker', planQueueRunId: 'run-1' }, ...options.owner,
  }));
  let created = 0;
  const host = {
    instances: {
      getInstance: (id: string) => instances.get(id),
      getAllInstances: () => [...instances.values()],
      createInstance: vi.fn(async (config: { metadata?: Record<string, unknown>; hardened?: boolean }) => {
        const id = `child-${++created}`;
        instances.set(id, record(id, { status: 'initializing', provider: 'codex', hardened: config.hardened, metadata: config.metadata }));
        return { id };
      }),
      sendInput: vi.fn(async (): Promise<void> => undefined),
      terminateInstance: vi.fn(async (id: string) => { const child = instances.get(id); if (child) child.status = 'terminated'; }),
    },
    isProviderExcluded: vi.fn((provider: string) => provider === 'excluded-cli'),
    resolveWorker: vi.fn((requested: string) => (options.workers ?? { 'windows-pc': PC })[requested] ?? { error: `No connected worker node matching "${requested}".` }),
    getRun: vi.fn((): RunLike | null => (options.run === undefined
      ? { kind: 'livetests', status: 'running', config: DEFAULT_PLAN_QUEUE_CONFIG.livetests }
      : options.run)),
  };
  return { host, instances, service: new LivetestChildService(host) };
}

const START = { provider: 'codex', task: 'Say hello, then run a failing command.' };

describe('LivetestChildService', () => {
  // Hardening is Mac-only (hardenedChildRefusal reads the platform), so the suite behaves the same on any computer.
  const platform = vi.spyOn(process, 'platform', 'get');
  beforeEach(() => { platform.mockReturnValue('darwin'); });
  afterEach(() => { platform.mockReset(); });

  it('reproduces the gap: the worker role still cannot spawn_child in band', () => {
    const command: SpawnChildCommand = { action: 'spawn_child', task: 'x', provider: 'codex', hardened: true };
    const decision = evaluateOrchestrationCapability(inferRoleFromContext('a-parent'), command);
    expect(decision).toMatchObject({ allowed: false, reason: 'worker cannot spawn child instances' });
  });

  describe('who may ask', () => {
    it.each([
      ['an ordinary session', { metadata: {} }],
      ['a triage agent', { metadata: { planQueueRole: 'triage', planQueueRunId: 'run-1' } }],
    ])('refuses %s', async (_name, owner) => {
      const { service, host } = setup({ owner });
      await expect(service.start(OWNER, START)).rejects.toThrow('Only a Plan Queue live-test worker or checker');
      expect(host.instances.createInstance).not.toHaveBeenCalled();
    });

    it('refuses an unknown caller', async () => {
      await expect(setup().service.start('nobody', START)).rejects.toThrow('Only a Plan Queue live-test worker or checker');
    });

    it('refuses an ordinary plan run, a paused run and a missing run', async () => {
      const plans = setup({ run: { kind: 'plans', status: 'running', config: DEFAULT_PLAN_QUEUE_CONFIG.plans } });
      await expect(plans.service.start(OWNER, START)).rejects.toThrow('running live-test run or capability repair');
      const paused = setup({ run: { kind: 'livetests', status: 'paused', config: DEFAULT_PLAN_QUEUE_CONFIG.livetests } });
      await expect(paused.service.start(OWNER, START)).rejects.toThrow('running live-test run or capability repair');
      const gone = setup({ run: null });
      await expect(gone.service.start(OWNER, START)).rejects.toThrow('running live-test run or capability repair');
    });

    it('accepts a running capability repair, for its checker too', async () => {
      const repair = setup({
        owner: { metadata: { planQueueRole: 'verifier', planQueueRunId: 'run-1' } },
        run: { kind: 'plans', status: 'running', config: { ...DEFAULT_PLAN_QUEUE_CONFIG.plans, capabilityRepairId: 'repair-1' } },
      });
      await expect(repair.service.start(OWNER, START)).resolves.toMatchObject({ hardened: true });
    });
  });

  describe('start', () => {
    it('creates a parentless, hardened, never-yolo child in the caller folder, marked with its owner', async () => {
      const { service, host } = setup();
      const result = await service.start(OWNER, { ...START, name: 'progress prompt', model: 'gpt-x' });
      expect(result).toEqual({ childId: 'child-1', provider: 'codex', hardened: true, status: 'initializing', workingDirectory: '/work/tree' });
      const config = host.instances.createInstance.mock.calls[0]![0] as Record<string, unknown>;
      expect(config).toMatchObject({
        workingDirectory: '/work/tree', initialPrompt: START.task, provider: 'codex', modelOverride: 'gpt-x',
        hardened: true, yoloMode: false, accountRouteOrigin: 'automation', failoverProviders: [], displayName: 'Live test child: progress prompt',
        metadata: { [LIVETEST_CHILD_OWNER_KEY]: OWNER },
      });
      expect(config).not.toHaveProperty('parentId');
      // Machine work for the Copilot account policy, but not a queue run member (no run mark, so never nested under the run).
      expect(machineSessionReasonOf({ metadata: config['metadata'] as Record<string, unknown> })).toBe('plan-queue');
      expect(config['metadata']).not.toHaveProperty('planQueueRunId');
    });

    it('records the tools a child may call without approval on the child, once each, and nothing when none are asked', async () => {
      const asked = setup();
      await asked.service.start(OWNER, { ...START, approve_tools: ['install_test_browser_extension', 'restore_test_browser_extension', 'install_test_browser_extension'] });
      expect(asked.host.instances.createInstance.mock.calls[0]![0].metadata).toMatchObject({
        [LIVETEST_CHILD_OWNER_KEY]: OWNER,
        [LIVETEST_CHILD_APPROVED_TOOLS_KEY]: ['install_test_browser_extension', 'restore_test_browser_extension'],
      });
      expect(approvedToolsOf(asked.instances.get('child-1')?.metadata)).toEqual(['install_test_browser_extension', 'restore_test_browser_extension']);

      const none = setup();
      await none.service.start(OWNER, START);
      expect(none.host.instances.createInstance.mock.calls[0]![0].metadata).not.toHaveProperty(LIVETEST_CHILD_APPROVED_TOOLS_KEY);
    });

    it('records Browser Gateway tools on a Claude child under their own mark, apart from the orchestrator tools', async () => {
      const { service, host, instances } = setup();
      await service.start(OWNER, { provider: 'claude', task: 'Open the sign-in.', approve_tools: ['browser.find_or_open', 'install_test_browser_extension', 'browser.fill_credential', 'browser.find_or_open'] });
      const { metadata } = host.instances.createInstance.mock.calls[0]![0];
      expect(metadata).toMatchObject({
        [LIVETEST_CHILD_APPROVED_BROWSER_TOOLS_KEY]: ['browser.find_or_open', 'browser.fill_credential'],
        [LIVETEST_CHILD_APPROVED_TOOLS_KEY]: ['install_test_browser_extension'],
      });
      expect(approvedBrowserToolsOf(instances.get('child-1')?.metadata)).toEqual(['browser.find_or_open', 'browser.fill_credential']);
      expect(host.instances.createInstance.mock.calls[0]![0]).toMatchObject({ hardened: true, yoloMode: false });
    });

    it('gives a child with no browser tools asked no browser mark, and refuses them for a provider that cannot take them', async () => {
      const none = setup();
      await none.service.start(OWNER, START);
      expect(none.host.instances.createInstance.mock.calls[0]![0].metadata).not.toHaveProperty(LIVETEST_CHILD_APPROVED_BROWSER_TOOLS_KEY);
      const codex = setup();
      await expect(codex.service.start(OWNER, { ...START, approve_tools: ['browser.find_or_open'] })).rejects.toThrow('Claude child only');
      expect(codex.host.instances.createInstance).not.toHaveBeenCalled();
    });

    it('refuses browser tools for a child of a Linear ticket session, which would have no browser server', async () => {
      const { service, host } = setup({ owner: { metadata: { planQueueRole: 'worker', planQueueRunId: 'run-1', ...linearRunSessionMark(true) } } });
      await expect(service.start(OWNER, { provider: 'claude', task: 'x', approve_tools: ['browser.find_or_open'] })).rejects.toThrow('Linear ticket');
      expect(host.instances.createInstance).not.toHaveBeenCalled();
    });

    it('drops a tool that cannot be approved even if the schema were bypassed', async () => {
      const { service, host } = setup();
      await service.start(OWNER, { provider: 'claude', task: 'x', approve_tools: ['run_on_node' as never, 'browser.evaluate' as never] });
      expect(host.instances.createInstance.mock.calls[0]![0].metadata).not.toHaveProperty(LIVETEST_CHILD_APPROVED_TOOLS_KEY);
      expect(host.instances.createInstance.mock.calls[0]![0].metadata).not.toHaveProperty(LIVETEST_CHILD_APPROVED_BROWSER_TOOLS_KEY);
    });

    it('does not let an approval start a child for a caller that may not start one', async () => {
      const { service, host } = setup({ owner: { metadata: {} } });
      await expect(service.start(OWNER, { ...START, approve_tools: ['install_test_browser_extension'] })).rejects.toThrow('Only a Plan Queue live-test worker or checker');
      expect(host.instances.createInstance).not.toHaveBeenCalled();
    });

    it('gives the child the Linear run mark from a marked caller, and none from an unmarked one', async () => {
      const marked = setup({ owner: { metadata: { planQueueRole: 'worker', planQueueRunId: 'run-1', linearRunSession: true } } });
      await marked.service.start(OWNER, START);
      expect(marked.host.instances.createInstance.mock.calls[0]![0].metadata).toMatchObject({ linearRunSession: true });

      const plain = setup();
      await plain.service.start(OWNER, START);
      expect(plain.host.instances.createInstance.mock.calls[0]![0].metadata).not.toHaveProperty('linearRunSession');
    });

    it('refuses a child on a provider Linear tools cannot be taken from when the caller works on a Linear ticket', async () => {
      const { service, host } = setup({ owner: { metadata: { planQueueRole: 'worker', planQueueRunId: 'run-1', linearRunSession: true } } });
      await expect(service.start(OWNER, { ...START, provider: 'cursor' }))
        .rejects.toThrow("Cannot start a hardened test child: Cursor can't be used for Linear tickets");
      expect(host.instances.createInstance).not.toHaveBeenCalled();
    });

    it.each([
      ['auto', /must name its provider/],
      ['not-a-provider', /not supported/],
    ])('refuses provider %s with a plain reason and creates nothing', async (provider, reason) => {
      const { service, host } = setup();
      await expect(service.start(OWNER, { ...START, provider })).rejects.toThrow(reason);
      expect(host.instances.createInstance).not.toHaveBeenCalled();
    });

    it('refuses a caller on a worker computer', async () => {
      const { service, host } = setup({ owner: { executionLocation: { type: 'remote' } } });
      await expect(service.start(OWNER, START)).rejects.toThrow('not supported for remote instances');
      expect(host.instances.createInstance).not.toHaveBeenCalled();
    });

    it('refuses a provider James keeps out of automatic work, or a repair keeps out of its own', async () => {
      const global = setup();
      global.host.isProviderExcluded.mockReturnValueOnce(true);
      await expect(global.service.start(OWNER, START)).rejects.toThrow('never auto-pick');
      const repair = setup({ run: { kind: 'plans', status: 'running', config: { ...DEFAULT_PLAN_QUEUE_CONFIG.plans, capabilityRepairId: 'r1', capabilityRepairExcludedProviders: ['codex'] } } });
      await expect(repair.service.start(OWNER, START)).rejects.toThrow('never auto-pick');
      expect(global.host.instances.createInstance).not.toHaveBeenCalled();
      expect(repair.host.instances.createInstance).not.toHaveBeenCalled();
    });

    it('refuses on a computer that is not a Mac', async () => {
      platform.mockReturnValue('linux');
      const { service, host } = setup();
      await expect(service.start(OWNER, START)).rejects.toThrow('needs macOS');
      expect(host.instances.createInstance).not.toHaveBeenCalled();
    });

    it('refuses a caller with no working folder', async () => {
      const { service } = setup({ owner: { workingDirectory: undefined } });
      await expect(service.start(OWNER, START)).rejects.toThrow('no working folder');
    });

    it('allows at most two live children per owner, counting starts in flight, and frees a slot on remove', async () => {
      const { service, host } = setup();
      const starts = await Promise.allSettled([service.start(OWNER, START), service.start(OWNER, START), service.start(OWNER, START)]);
      expect(starts.filter((s) => s.status === 'fulfilled')).toHaveLength(LIVETEST_CHILD_LIMIT);
      expect(starts.filter((s) => s.status === 'rejected')).toHaveLength(1);
      expect(host.instances.createInstance).toHaveBeenCalledTimes(LIVETEST_CHILD_LIMIT);
      await service.remove(OWNER, 'child-1');
      await expect(service.start(OWNER, START)).resolves.toMatchObject({ childId: 'child-3' });
    });

    it('releases the slot when creation fails', async () => {
      const { service, host } = setup();
      host.instances.createInstance.mockRejectedValueOnce(new Error('provider not signed in'));
      await expect(service.start(OWNER, START)).rejects.toThrow('provider not signed in');
      await expect(service.start(OWNER, START)).resolves.toMatchObject({ hardened: true });
      await expect(service.start(OWNER, START)).resolves.toMatchObject({ hardened: true });
    });
  });

  describe('read, message, remove', () => {
    /** A child this owner started, seeded directly. */
    function withChild() {
      const ctx = setup();
      ctx.instances.set('child-9', record('child-9', { status: 'busy', provider: 'codex', hardened: true, metadata: { [LIVETEST_CHILD_OWNER_KEY]: OWNER } }));
      return ctx;
    }

    it('reads status, hardened and the last visible lines, without the miner-only outcome record', async () => {
      const { service, instances } = withChild();
      instances.get('child-9')!.outputBuffer = [
        { type: 'assistant', content: 'Starting' },
        { type: 'tool_outcome', content: 'RAW FAILURE TEXT' },
        { type: 'tool_result', content: 'exit 1' },
      ];
      expect(service.read(OWNER, 'child-9')).toEqual({
        childId: 'child-9', status: 'busy', hardened: true, provider: 'codex', totalLines: 2,
        output: ['[assistant] Starting', '[tool_result] exit 1'],
      });
      expect(service.read(OWNER, 'child-9', 1).output).toEqual(['[tool_result] exit 1']);
    });

    it('caps long lines and the line count', async () => {
      const { service, instances } = withChild();
      instances.get('child-9')!.outputBuffer = Array.from({ length: 300 }, (_, i) => (
        { type: 'assistant', content: 'x'.repeat(5_000) }));
      const read = service.read(OWNER, 'child-9', 10_000);
      expect(read.output).toHaveLength(200);
      expect(read.output[0]!.length).toBeLessThan(4_100);
      expect(read.output[0]).toContain('[truncated]');
      expect(read.totalLines).toBe(300);
    });

    it('refuses children it does not own: another owner, the caller itself and a user session', async () => {
      const { service, instances } = withChild();
      instances.set('other-child', record('other-child', { metadata: { [LIVETEST_CHILD_OWNER_KEY]: 'worker-2' } }));
      instances.set('user-session', record('user-session'));
      for (const id of ['other-child', OWNER, 'user-session', 'missing']) {
        expect(() => service.read(OWNER, id)).toThrow('No live-test child with that id');
        expect(() => service.message(OWNER, id, 'hi')).toThrow('No live-test child with that id');
        await expect(service.remove(OWNER, id)).rejects.toThrow('No live-test child with that id');
      }
    });

    it('queues a message without waiting for the turn, marked as from the parent agent', async () => {
      const { service, host } = withChild();
      let finish: () => void = () => undefined;
      host.instances.sendInput.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
      expect(service.message(OWNER, 'child-9', 'run a failing command')).toEqual({ childId: 'child-9', queued: true });
      expect(host.instances.sendInput).toHaveBeenCalledWith('child-9', 'run a failing command', undefined, { internalSource: 'parent-agent-message' });
      finish();
    });

    it('does not let a failed send escape as an unhandled rejection', async () => {
      const { service, host } = withChild();
      host.instances.sendInput.mockRejectedValueOnce(new Error('adapter gone'));
      expect(() => service.message(OWNER, 'child-9', 'hi')).not.toThrow();
      await Promise.resolve();
    });

    it('refuses to message a child that has ended', async () => {
      const { service, instances } = withChild();
      instances.get('child-9')!.status = 'failed';
      expect(() => service.message(OWNER, 'child-9', 'hi')).toThrow('has ended (failed)');
    });

    it('lets the owner read and remove after the run is no longer running (cleanup), but not start or message', async () => {
      const { service, instances, host } = setup({ run: { kind: 'livetests', status: 'cancelled', config: DEFAULT_PLAN_QUEUE_CONFIG.livetests } });
      instances.set('child-9', record('child-9', { status: 'idle', metadata: { [LIVETEST_CHILD_OWNER_KEY]: OWNER } }));
      expect(service.read(OWNER, 'child-9').status).toBe('idle');
      expect(() => service.message(OWNER, 'child-9', 'hi')).toThrow('running live-test run');
      await expect(service.start(OWNER, START)).rejects.toThrow('running live-test run');
      await expect(service.remove(OWNER, 'child-9')).resolves.toEqual({ childId: 'child-9', removed: true });
      expect(host.instances.terminateInstance).toHaveBeenCalledWith('child-9', true);
    });

    it('lets a non-queue caller do none of it', async () => {
      const { service } = setup({ owner: { metadata: {} } });
      expect(() => service.read(OWNER, 'child-9')).toThrow('Only a Plan Queue live-test worker or checker');
      await expect(service.remove(OWNER, 'child-9')).rejects.toThrow('Only a Plan Queue live-test worker or checker');
    });
  });

  describe('cleanup and stale ownership', () => {
    it('removes every live child of an owner when it is removed, and nobody else\'s', async () => {
      const { service, instances, host } = setup();
      instances.set('mine-1', record('mine-1', { metadata: { [LIVETEST_CHILD_OWNER_KEY]: OWNER } }));
      instances.set('mine-2', record('mine-2', { status: 'busy', metadata: { [LIVETEST_CHILD_OWNER_KEY]: OWNER } }));
      instances.set('done', record('done', { status: 'terminated', metadata: { [LIVETEST_CHILD_OWNER_KEY]: OWNER } }));
      instances.set('theirs', record('theirs', { metadata: { [LIVETEST_CHILD_OWNER_KEY]: 'worker-2' } }));
      await service.removeOwnedBy(OWNER);
      expect(host.instances.terminateInstance.mock.calls.map((call) => call[0]).sort()).toEqual(['mine-1', 'mine-2']);
    });

    it('keeps going when one removal fails', async () => {
      const { service, instances, host } = setup();
      instances.set('a', record('a', { metadata: { [LIVETEST_CHILD_OWNER_KEY]: OWNER } }));
      instances.set('b', record('b', { metadata: { [LIVETEST_CHILD_OWNER_KEY]: OWNER } }));
      host.instances.terminateInstance.mockRejectedValueOnce(new Error('busy'));
      await expect(service.removeOwnedBy(OWNER)).resolves.toBeUndefined();
      expect(host.instances.terminateInstance).toHaveBeenCalledTimes(2);
    });

    it('reaps a child whose owner is gone or ended at the next start (after a restart)', async () => {
      const { service, instances, host } = setup();
      instances.set('stale-gone', record('stale-gone', { metadata: { [LIVETEST_CHILD_OWNER_KEY]: 'worker-from-before-restart' } }));
      instances.set('worker-ended', record('worker-ended', { status: 'terminated', metadata: { planQueueRole: 'worker' } }));
      instances.set('stale-ended', record('stale-ended', { metadata: { [LIVETEST_CHILD_OWNER_KEY]: 'worker-ended' } }));
      await service.start(OWNER, START);
      expect(host.instances.terminateInstance.mock.calls.map((call) => call[0]).sort()).toEqual(['stale-ended', 'stale-gone']);
    });

    it('does not let a stale child count against a new owner or be read by it', async () => {
      const { service, instances } = setup();
      instances.set('stale', record('stale', { metadata: { [LIVETEST_CHILD_OWNER_KEY]: 'worker-from-before-restart' } }));
      expect(() => service.read(OWNER, 'stale')).toThrow('No live-test child with that id');
    });
  });

  describe('on a worker computer (node)', () => {
    const LINEAR_OWNER = { metadata: { planQueueRole: 'worker', planQueueRunId: 'run-1', linearRunSession: true } };
    const REMOTE = { ...START, provider: 'claude', node: 'windows-pc' };

    it('starts an unjailed, never-yolo Claude child there, with no shell, write, web or subagent tools and no Linear tools, owned by the caller', async () => {
      const { service, host } = setup({ owner: LINEAR_OWNER });
      const result = await service.start(OWNER, REMOTE);
      expect(result).toEqual({
        childId: 'child-1', provider: 'claude', hardened: false, status: 'initializing', workingDirectory: 'C:\\aio-work',
        node: { id: 'node-pc', name: 'windows-pc' },
      });
      const config = host.instances.createInstance.mock.calls[0]![0] as Record<string, unknown>;
      expect(config).toMatchObject({
        workingDirectory: 'C:\\aio-work', provider: 'claude', forceNodeId: 'node-pc', hardened: false, yoloMode: false,
        accountRouteOrigin: 'automation', failoverProviders: [],
        toolPermissionsOverride: { read: 'allow', write: 'deny', bash: 'deny', web: 'deny', task: 'deny' },
        metadata: { [LIVETEST_CHILD_OWNER_KEY]: OWNER, linearRunSession: true },
      });
      expect(config).not.toHaveProperty('parentId');
    });

    it('marks the child as a Linear run session even when its owner is not one', async () => {
      const { service, host } = setup();
      await service.start(OWNER, REMOTE);
      expect(host.instances.createInstance.mock.calls[0]![0].metadata).toMatchObject({ linearRunSession: true });
    });

    it('does not reach for this Mac\'s folder, platform or jail', async () => {
      platform.mockReturnValue('linux');
      const { service, host } = setup({ owner: { workingDirectory: undefined } });
      await expect(service.start(OWNER, REMOTE)).resolves.toMatchObject({ hardened: false });
      expect(host.instances.createInstance.mock.calls[0]![0]).toMatchObject({ hardened: false, workingDirectory: 'C:\\aio-work' });
    });

    it.each([
      ['another provider', { ...REMOTE, provider: 'codex' }, /only a Claude session can run there/],
      ['a caller that is itself on another computer', REMOTE, /itself on another computer/],
      ['a tool approval', { ...REMOTE, approve_tools: ['install_test_browser_extension' as const] }, /cannot be given Harness tools/],
      ['a browser tool approval', { ...REMOTE, approve_tools: ['browser.find_or_open' as const] }, /cannot be given Harness tools/],
      ['an unknown or disconnected computer', { ...REMOTE, node: 'ghost' }, /No connected worker node matching "ghost"/],
    ])('refuses %s and creates nothing', async (name, args, message) => {
      const { service, host } = setup(name.startsWith('a caller') ? { owner: { executionLocation: { type: 'remote', nodeId: 'node-pc' } } } : {});
      await expect(service.start(OWNER, args)).rejects.toThrow(message);
      expect(host.instances.createInstance).not.toHaveBeenCalled();
    });

    it('refuses a worker that cannot take Linear\'s tools away, and one with no working folder', async () => {
      const old = setup({ workers: { 'windows-pc': { ...PC, removesLinearTools: false } } });
      await expect(old.service.start(OWNER, REMOTE)).rejects.toThrow('windows-pc needs its worker updated');
      expect(old.host.instances.createInstance).not.toHaveBeenCalled();
      const bare = setup({ workers: { 'windows-pc': { ...PC, workingDirectory: undefined } } });
      await expect(bare.service.start(OWNER, REMOTE)).rejects.toThrow('windows-pc has no working folder');
      expect(bare.host.instances.createInstance).not.toHaveBeenCalled();
    });

    it('keeps the caller rules: only a live worker or checker, never a listed provider, never more than two', async () => {
      const ordinary = setup({ owner: { metadata: {} } });
      await expect(ordinary.service.start(OWNER, REMOTE)).rejects.toThrow('Only a Plan Queue live-test worker or checker');
      const excluded = setup();
      excluded.host.isProviderExcluded.mockReturnValue(true);
      await expect(excluded.service.start(OWNER, REMOTE)).rejects.toThrow('never auto-pick');
      const full = setup();
      for (let i = 0; i < LIVETEST_CHILD_LIMIT; i += 1) await full.service.start(OWNER, REMOTE);
      await expect(full.service.start(OWNER, REMOTE)).rejects.toThrow('already has 2');
      expect(full.host.instances.createInstance).toHaveBeenCalledTimes(LIVETEST_CHILD_LIMIT);
    });

    it('counts it with the hardened ones, and read, message and remove stay with the owner', async () => {
      const { service, instances, host } = setup();
      await service.start(OWNER, START);
      await service.start(OWNER, REMOTE);
      await expect(service.start(OWNER, REMOTE)).rejects.toThrow('already has 2');
      instances.set('other', record('other', { metadata: { planQueueRole: 'worker', planQueueRunId: 'run-1' } }));
      expect(() => service.read('other', 'child-2')).toThrow('No live-test child with that id');
      expect(() => service.message('other', 'child-2', 'hi')).toThrow('No live-test child with that id');
      await expect(service.remove('other', 'child-2')).rejects.toThrow('No live-test child with that id');
      await service.remove(OWNER, 'child-2');
      expect(host.instances.terminateInstance).toHaveBeenCalledWith('child-2', true);
    });

    it('is removed with its owner, and reaped when its owner is gone', async () => {
      const { service, instances, host } = setup();
      await service.start(OWNER, REMOTE);
      await service.removeOwnedBy(OWNER);
      expect(host.instances.terminateInstance).toHaveBeenCalledWith('child-1', true);
      instances.set('stale', record('stale', { metadata: { [LIVETEST_CHILD_OWNER_KEY]: 'gone', linearRunSession: true }, executionLocation: { type: 'remote', nodeId: 'node-pc' } }));
      await service.start(OWNER, REMOTE);
      expect(host.instances.terminateInstance).toHaveBeenCalledWith('stale', true);
    });

    it('does not leave a folder or a child behind when the start is refused by the app', async () => {
      const { service, host, instances } = setup();
      host.instances.createInstance.mockRejectedValueOnce(new Error('This worker is out of date'));
      await expect(service.start(OWNER, REMOTE)).rejects.toThrow('This worker is out of date');
      expect([...instances.values()].filter((i) => i.metadata?.[LIVETEST_CHILD_OWNER_KEY])).toEqual([]);
    });
  });

  it('knows which sessions are its own children, so they are offered no queue controls', () => {
    const { service, instances } = setup();
    instances.set('child-9', record('child-9', { metadata: { [LIVETEST_CHILD_OWNER_KEY]: OWNER } }));
    expect(service.isChild('child-9')).toBe(true);
    expect(service.isChild(OWNER)).toBe(false);
    expect(service.isChild('missing')).toBe(false);
  });
});
