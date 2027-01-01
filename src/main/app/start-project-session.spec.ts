import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Instance, InstanceCreateConfig } from '../../shared/types/instance.types';
import { InstanceStateManager } from '../instance/instance-state';
import { getDefaultAgent } from '../../shared/types/agent.types';
import { buildInstanceRecord } from '../instance/lifecycle/instance-create-builder';
import { getInputTurnRegistry, InputTurnRegistry } from '../instance/input-turn-registry';
import { addAllowedRoot } from '../security/path-validator';
import { getWorkAdmission, WorkAdmission } from '../work-admission/work-admission';
import { createProjectSessionStarter, rehideProjectSession } from './start-project-session';
import { createInitialUserMessage } from '../instance/lifecycle/initial-user-message';
import { getHiddenAutomationSessionIds } from '../../shared/utils/hidden-automation-sessions';
import { revealHiddenAutomationSession } from '../automations/automation-hidden-outcome';

const continuity = vi.hoisted(() => ({ updateState: vi.fn(async () => undefined), getSessionState: vi.fn(() => ({})) }));
vi.mock('../session/session-continuity', () => ({ getSessionContinuityManagerIfInitialized: () => continuity }));
const complete = vi.hoisted(() => vi.fn(async (instance: Instance) => [...instance.outputBuffer]));
vi.mock('../history/complete-instance-messages', () => ({ getCompleteInstanceMessages: complete }));
const policy = vi.hoisted(() => ({ paused: false, limit: 0, deny: false, sessionDeny: false, temporary: false }));
// These folders are all made in the computer's temporary folder, so each test says which kind it means.
vi.mock('../../shared/utils/throwaway-chat', () => ({ isInTemporaryFolder: () => policy.temporary }));
vi.mock('../core/config/settings-manager', () => ({
  getSettingsManager: () => ({ get: () => policy.limit }),
}));
vi.mock('../plan-queue/plan-queue-coordinator', () => ({ getPlanQueueCoordinator: () => ({ isQueueInstance: () => false }) }));
vi.mock('../observation/active-loop-chat', () => ({ isActiveLoopChat: () => false }));
vi.mock('../pause/pause-coordinator', () => ({ getPauseCoordinator: () => ({ isPaused: () => policy.paused }) }));
vi.mock('../security/permission-manager', () => ({ getPermissionManager: () => ({
  getSessionDenyRules: () => policy.sessionDeny ? [{}] : [],
  checkPermission: () => ({ action: policy.deny ? 'deny' : 'ask' }),
}) }));

let root: string;
let folder: string;
const prompt = 'Read both plans in order.\nReport the marker.\n';
const request = () => ({ workingDirectory: folder, requestId: 'site-1', title: 'Offers', prompt });

function fixture() {
  const options = { defaultYoloMode: true, getParent: () => undefined };
  const caller = buildInstanceRecord({ workingDirectory: join(root, 'requester') }, getDefaultAgent(), options);
  caller.id = 'caller';
  caller.status = 'busy';
  caller.outputBuffer.push({ id: 'private', timestamp: Date.now(), type: 'user', content: 'private' });
  const instances = new Map<string, Instance>([[caller.id, caller]]);
  const turns = getInputTurnRegistry();
  turns.setReportsTurnStarts(caller.id, () => true);
  turns.noteInput(caller.id, { messageId: 'm', personTypedAt: Date.now() });
  turns.noteTurnStarted(caller.id, 'harness-send');
  let serial = 0;
  const createInstance = vi.fn(async (config: InstanceCreateConfig) => {
    const instance = buildInstanceRecord(config, getDefaultAgent(), options);
    instance.id = 'project-' + ++serial;
    instances.set(instance.id, instance);
    config.agentOpeningPrompt!.beforeDispatch();
    config.agentOpeningPrompt!.onDelivery('accepted');
    return instance;
  });
  const terminateInstance = vi.fn(async (id: string) => { instances.delete(id); });
  const start = createProjectSessionStarter({
    createInstance, terminateInstance, getInstance: id => instances.get(id), getInstanceCount: () => instances.size,
  });
  return { caller, turns, start, createInstance, terminateInstance, instances };
}

beforeEach(() => {
  vi.clearAllMocks();
  root = realpathSync(mkdtempSync(join(tmpdir(), 'project-session-')));
  folder = join(root, 'allowed', 'site');
  mkdirSync(folder, { recursive: true });
  addAllowedRoot(join(root, 'allowed'));
  Object.assign(policy, { paused: false, limit: 0, deny: false, sessionDeny: false, temporary: false });
  getWorkAdmission().setWorkloadLevel(5);
});

describe('session rehide', () => {
  async function review() {
    const { caller, turns, instances, start, createInstance } = fixture();
    policy.temporary = true;
    await start('caller', request());
    const check = instances.get('project-1')!;
    check.status = 'busy';
    check.metadata = { keep: true }; // A resume lost the temporary session mark.
    check.outputBuffer = [createInitialUserMessage(createInstance.mock.calls[0]![0])!];
    const manager = { getInstance: (id: string) => instances.get(id), queueInstanceUpdate: vi.fn() };
    const rehide = () => rehideProjectSession(manager, caller.id, check.id);
    return { caller, check, instances, turns, manager, rehide };
  }

  it('updates the running check and autosave without changing its work, and still allows takeover', async () => {
    const { check, manager, rehide } = await review();
    const before = { ...check };
    const hidden = () => getHiddenAutomationSessionIds([check], false, null).has(check.id);
    expect(hidden()).toBe(false);
    await expect(rehide()).resolves.toEqual({ sessionId: check.id, changed: true });
    expect(check).toEqual({ ...before, metadata: { keep: true, automationHidden: true } });
    expect(manager.queueInstanceUpdate).toHaveBeenCalledExactlyOnceWith(check.id, {});
    expect(continuity.updateState).toHaveBeenCalledWith(check.id, { automation: { throwaway: true } });
    expect(hidden()).toBe(true);
    await expect(rehide()).resolves.toMatchObject({ changed: false });
    expect(manager.queueInstanceUpdate).toHaveBeenCalledOnce();
    revealHiddenAutomationSession(manager, check.id);
    expect(hidden()).toBe(false);
    await expect(rehide()).rejects.toThrow();
    expect(hidden()).toBe(false);
  });

  it.each([
    { status: 'waiting_for_input' }, { status: 'waiting_for_permission' }, { status: 'error' },
    { metadata: { planQueueRole: 'worker' } }, { metadata: { automationId: 'job' } },
    { metadata: { mobileProfileId: 'member' } }, { parentId: 'other' }, { outputBuffer: [] },
  ])('leaves an ineligible session alone (%j)', async patch => {
    const { check, manager, rehide } = await review();
    Object.assign(check, patch);
    await expect(rehide()).rejects.toThrow();
    expect(manager.queueInstanceUpdate).not.toHaveBeenCalled();
    expect(continuity.updateState).not.toHaveBeenCalled();
  });

  it('refuses ordinary folders and calls outside a person’s turn', async () => {
    const { turns, rehide, manager } = await review();
    policy.temporary = false;
    await expect(rehide()).rejects.toThrow();
    policy.temporary = true;
    turns.noteInput('caller', { messageId: 'notice', personTypedAt: null });
    await expect(rehide()).rejects.toThrow();
    expect(manager.queueInstanceUpdate).not.toHaveBeenCalled();
  });

  it('checks archived input and a takeover during the transcript read', async () => {
    const { check, rehide, manager } = await review();
    const user = { id: 'person', type: 'user' as const, timestamp: 2, content: 'Continue' };
    complete.mockResolvedValueOnce([...check.outputBuffer, user]);
    await expect(rehide()).rejects.toThrow();
    complete.mockImplementationOnce(async () => {
      const old = [...check.outputBuffer];
      check.outputBuffer.push(user);
      return old;
    });
    await expect(rehide()).rejects.toThrow();
    expect(manager.queueInstanceUpdate).not.toHaveBeenCalled();
  });
});
afterEach(() => {
  vi.useRealTimers();
  InputTurnRegistry._resetForTesting();
  WorkAdmission._resetForTesting();
  rmSync(root, { recursive: true, force: true });
});

describe('start_project_session', () => {
  it('opens on the chosen provider and model without an account or a parent and binds retries to both', async () => {
    const { start, createInstance } = fixture();
    const input = { ...request(), provider: 'codex' as const, model: 'gpt-5' };
    await start('caller', input);
    const [config] = createInstance.mock.calls[0]!;
    expect(config).toMatchObject({ provider: 'codex', modelOverride: 'gpt-5',
      agentOpenedBy: { kind: 'project', ownerId: 'caller' }, yoloMode: false });
    expect(config.parentId).toBeFalsy();
    expect(config.accountProfileId).toBeUndefined();
    for (const change of [{ provider: 'claude' as const }, { model: 'other' }]) {
      await expect(start('caller', { ...input, ...change })).rejects.toThrow(/request ID/);
    }
  });

  it('opens the resolved project with its own defaults and no caller state, even on a simultaneous replay', async () => {
    const { start, createInstance, instances } = fixture();
    const link = join(root, 'allowed', 'alias');
    symlinkSync(folder, link, 'dir');
    const input = { ...request(), workingDirectory: link };
    const result = await Promise.all([start('caller', input), start('caller', input)]);
    expect(result[0]).toMatchObject({ status: 'started', instanceId: 'project-1', title: 'Offers',
      workingDirectory: folder, navigation: expect.stringContaining('Find session') });
    expect(result[1]).toEqual(result[0]);
    instances.delete('project-1');
    expect(await start('caller', input)).toEqual(result[0]);
    expect(createInstance).toHaveBeenCalledExactlyOnceWith({
      displayName: 'Offers', workingDirectory: folder, isRenamed: true, yoloMode: false,
      agentOpenedBy: { kind: 'project', ownerId: 'caller' },
      agentOpeningPrompt: { text: prompt, beforeDispatch: expect.any(Function), onDelivery: expect.any(Function) },
    });
    for (const changed of [{ title: 'New' }, { prompt: 'New' }, { workingDirectory: folder }]) {
      await expect(start('caller', { ...input, ...changed })).rejects.toThrow(/request/i);
    }
  });

  it('keeps a chat in a temporary folder out of the project list', async () => {
    const { start, instances } = fixture();
    policy.temporary = true;
    await expect(start('caller', request())).resolves.toMatchObject({ status: 'started' });
    expect(instances.get('project-1')?.metadata).toMatchObject({ automationHidden: true });
  });

  it('waits for acceptance, keeps a delayed call pending and never replays an uncertain send', async () => {
    const { start, createInstance } = fixture();
    vi.useFakeTimers();
    let acknowledge!: NonNullable<InstanceCreateConfig['agentOpeningPrompt']>['onDelivery'];
    let finish!: () => void;
    createInstance.mockImplementationOnce(async config => {
      config.agentOpeningPrompt!.beforeDispatch();
      acknowledge = config.agentOpeningPrompt!.onDelivery;
      return { id: 'slow', readyPromise: new Promise<void>(resolve => { finish = resolve; }) } as Instance;
    });
    const first = start('caller', request());
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(first).resolves.toMatchObject({ instanceId: 'slow', status: 'pending' });
    acknowledge('accepted');
    await expect(start('caller', request())).resolves.toMatchObject({ instanceId: 'slow', status: 'started' });
    finish();
    createInstance.mockImplementationOnce(async config => {
      config.agentOpeningPrompt!.beforeDispatch();
      config.agentOpeningPrompt!.onDelivery('uncertain');
      return { id: 'maybe' } as Instance;
    });
    const uncertain = { ...request(), requestId: 'uncertain' };
    for (let i = 0; i < 2; i++) {
      await expect(start('caller', uncertain)).resolves.toMatchObject({ status: 'pending', instanceId: 'maybe' });
    }
    expect(createInstance).toHaveBeenCalledTimes(2);
  });

  it('allows a retry after a definite provider startup failure, leaving the successful sibling alone', async () => {
    const { start, createInstance, terminateInstance } = fixture();
    const sibling = await start('caller', request());
    const second = { ...request(), requestId: 'site-2' };
    createInstance.mockImplementationOnce(async () => {
      const readyPromise = Promise.reject<void>(new Error(prompt));
      // As in InstanceLifecycle, observe startup immediately but return the original rejection.
      void readyPromise.catch(() => undefined);
      return { id: 'broken', readyPromise } as Instance;
    });
    const failed = await start('caller', second);
    expect(failed.status).toBe('failed');
    expect(JSON.stringify(failed)).not.toContain('Report the marker');
    expect(terminateInstance).toHaveBeenCalledExactlyOnceWith('broken', false);
    await expect(start('caller', { ...second, prompt: 'different' })).rejects.toThrow(/request/i);
    await expect(start('caller', second)).resolves.toMatchObject({ status: 'started' });
    expect(await start('caller', request())).toEqual(sibling);
    expect(createInstance).toHaveBeenCalledTimes(3);
  });

  it('does not permanently cache a rejected cleanup or create a duplicate while the failed chat is open', async () => {
    const { start, instances, createInstance, terminateInstance } = fixture();
    createInstance.mockImplementationOnce(async config => {
      const instance = buildInstanceRecord(config, getDefaultAgent(), { defaultYoloMode: false, getParent: () => undefined });
      instances.set(instance.id, instance);
      config.agentOpeningPrompt!.onDelivery('failed');
      return instance;
    });
    terminateInstance.mockRejectedValueOnce(new Error('Stop refused'));
    const failed = await start('caller', request());
    expect(failed).toMatchObject({ status: 'failed', message: expect.stringMatching(/close/i) });
    expect(failed.instanceId).toBeTruthy();
    await expect(start('caller', request())).resolves.toEqual(failed);
    expect(createInstance).toHaveBeenCalledOnce();
    instances.delete(failed.instanceId!);
    await expect(start('caller', request())).resolves.toMatchObject({ status: 'started' });
    expect(createInstance).toHaveBeenCalledTimes(2);
  });

  it('checks the exact folder before creation and again at dispatch', async () => {
    const { start, createInstance } = fixture();
    const file = join(folder, 'file');
    writeFileSync(file, 'test');
    const escape = join(folder, 'outside');
    symlinkSync(root, escape, 'dir');
    for (const workingDirectory of ['', 'site', folder + '/../site', join(folder, 'missing'), file, root, escape]) {
      await expect(start('caller', { ...request(), workingDirectory })).rejects.toThrow(/folder/);
    }
    await expect(start('caller', { ...request(), prompt: '   ' })).rejects.toThrow(/prompt/);
    expect(createInstance).not.toHaveBeenCalled();
    let check!: () => void;
    createInstance.mockImplementationOnce(async config => {
      rmSync(folder, { recursive: true });
      symlinkSync(root, folder, 'dir');
      check = config.agentOpeningPrompt!.beforeDispatch;
      return { id: 'changed' } as Instance;
    });
    expect((await start('caller', request())).status).toBe('failed');
    expect(check).toThrow(/folder/);
  });

  it('keeps the same request ID independent in two different sessions', async () => {
    const { start, turns, instances, caller, createInstance } = fixture();
    instances.set('other', { ...caller, id: 'other' });
    turns.setReportsTurnStarts('other', () => true);
    turns.noteInput('other', { messageId: 'new-message', personTypedAt: Date.now() });
    turns.noteTurnStarted('other', 'harness-send');
    const a = await start('caller', request());
    const b = await start('other', request());
    expect(a.instanceId).not.toBe(b.instanceId);
    expect(createInstance).toHaveBeenCalledTimes(2);
  });

  it('requires a person turn from an ordinary local session', async () => {
    const { start, turns, createInstance } = fixture();
    await expect(start('unknown', request())).rejects.toThrow();
    turns.noteInput('caller', { messageId: 'automatic', personTypedAt: null });
    await expect(start('caller', request())).rejects.toThrow(/James/);
    expect(createInstance).not.toHaveBeenCalled();
  });

  it.each([
    { parentId: 'another' }, { metadata: { linearRunSession: true } }, { metadata: { mobileProfileId: 'member' } },
    { metadata: { planQueueRole: 'worker' } }, { metadata: { livetestChildApprovedTools: ['install_test_browser_extension'] } },
    { agentMode: 'plan' }, { planMode: { enabled: true } }, { hardened: true }, { containedExecution: true },
    { executionLocation: { type: 'remote' } }, { toolPermissionsOverride: { task: 'deny' } },
  ])('refuses a restricted caller %j', async patch => {
    const { caller, start, createInstance } = fixture();
    Object.assign(caller, patch);
    await expect(start('caller', request())).rejects.toThrow();
    expect(createInstance).not.toHaveBeenCalled();
  });

  it('starts while retained sleepers outnumber the session limit', async () => {
    const { createInstance, terminateInstance, caller } = fixture();
    const state = new InstanceStateManager();
    try {
      policy.limit = 2;
      state.setInstance(caller);
      for (const id of ['sleep1', 'sleep2']) state.setInstance({ ...caller, id, status: 'hibernated' });
      const start = createProjectSessionStarter({
        createInstance, terminateInstance, getInstance: id => state.getInstance(id), getInstanceCount: () => state.getInstanceCount(),
      });
      await expect(start('caller', request())).resolves.toMatchObject({ status: 'started' });
    } finally { state.destroy(); }
  });

  it('honours permission denials, Pause and the session limit even across simultaneous calls', async () => {
    const { start, createInstance } = fixture();
    for (const key of ['paused', 'deny', 'sessionDeny'] as const) {
      policy[key] = true;
      await expect(start('caller', request())).rejects.toThrow();
      policy[key] = false;
    }
    getWorkAdmission().setGlobalPhase('holding');
    await expect(start('caller', request())).rejects.toThrow();
    getWorkAdmission().setGlobalPhase('none');
    policy.limit = 2;
    const results = await Promise.allSettled([start('caller', request()), start('caller', { ...request(), requestId: 'two' })]);
    expect(results.map(result => result.status)).toEqual(['fulfilled', 'rejected']);
    expect(createInstance).toHaveBeenCalledTimes(1);
  });
});
