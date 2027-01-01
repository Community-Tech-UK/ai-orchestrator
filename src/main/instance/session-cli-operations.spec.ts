import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesiredRuntime, Instance, OutputMessage, RuntimeChangeRequest } from '../../shared/types/instance.types';
import type { ProviderAccountProfile } from '../../shared/types/provider-account.types';
import { DesiredRuntimeQueue } from './lifecycle/desired-runtime-queue';
import { LINEAR_SESSION_PROVIDER_FIXED, assertSessionKeepsProvider } from './lifecycle/linear-session-provider-guard';
import {
  createSessionCliOperations, SESSION_CLI_ACCOUNT_NOT_YOURS, SESSION_CLI_ACCOUNT_QUEUE_SESSION, SESSION_CLI_CHANGE_WAITING, SESSION_CLI_LOCAL_MODEL, SESSION_CLI_NOT_FOUND,
  SESSION_CLI_NOT_POOLED, SESSION_CLI_NOT_YOURS, SESSION_CLI_QUEUE_SESSION, SESSION_CLI_ENDED, SESSION_CLI_NO_ACCOUNT, SESSION_CLI_STARTING,
} from './session-cli-operations';

function otherControls() {
  return { requestYoloModeToggle: vi.fn(), sendInput: vi.fn(), terminateInstance: vi.fn(), getAllInstances: vi.fn() };
}

function world(sessions: Record<string, Partial<Instance>>, apply: (instance: Instance) => Partial<Instance> = () => ({})) {
  sessions['caller'] ??= { id: 'caller', outputBuffer: [] };
  const getInstance = (id: string) => sessions[id] as Instance | undefined;
  const requestModelChange = vi.fn(async (id: string, request: { provider?: string }) => {
    const instance = getInstance(id)!;
    // The composer's own step refuses a Linear ticket session before anything changes.
    if (request.provider && request.provider !== instance.provider) assertSessionKeepsProvider(instance);
    return { ...instance, ...apply(instance) } as Instance;
  });
  return { operations: createSessionCliOperations({ ...otherControls(), getInstance, requestModelChange }, { listAccounts: () => [], getMessages: async () => [] }), requestModelChange };
}

describe('aio-mcp session set-provider, in the app', () => {
  it('moves a session the caller started through the composer\'s step and says it moved now', async () => {
    const { operations, requestModelChange } = world({ child: { id: 'child', parentId: 'caller', provider: 'claude' } });
    await expect(operations.setProvider('caller', { sessionId: 'child', provider: 'codex', model: 'gpt-5' }))
      .resolves.toEqual({ sessionId: 'child', provider: 'codex', waitsForTurn: false });
    expect(requestModelChange).toHaveBeenCalledWith('child', { provider: 'codex', model: 'gpt-5' });
  });

  it('says a busy session moves when its turn ends', async () => {
    const { operations } = world({ child: { id: 'child', parentId: 'caller', provider: 'claude' } }, () => ({ desiredRuntime: { provider: 'codex' } } as Partial<Instance>));
    await expect(operations.setProvider('caller', { sessionId: 'child', provider: 'codex' }))
      .resolves.toEqual({ sessionId: 'child', provider: 'codex', waitsForTurn: true });
  });

  it('refuses a session the caller did not start, and one that does not exist, without changing anything', async () => {
    const { operations, requestModelChange } = world({ other: { id: 'other', parentId: 'someone-else', provider: 'claude' }, root: { id: 'root', parentId: null, provider: 'claude' } });
    await expect(operations.setProvider('caller', { sessionId: 'other', provider: 'codex' })).rejects.toThrow(SESSION_CLI_NOT_YOURS);
    await expect(operations.setProvider('caller', { sessionId: 'root', provider: 'codex' })).rejects.toThrow(SESSION_CLI_NOT_YOURS);
    await expect(operations.setProvider('caller', { sessionId: 'gone', provider: 'codex' })).rejects.toThrow(SESSION_CLI_NOT_FOUND('gone'));
    expect(requestModelChange).not.toHaveBeenCalled();
  });

  it('passes the composer\'s refusal for a child working on a Linear ticket back word for word', async () => {
    const { operations } = world({ child: { id: 'child', parentId: 'caller', provider: 'claude', metadata: { linearRunSession: true } } });
    await expect(operations.setProvider('caller', { sessionId: 'child', provider: 'codex' })).rejects.toThrow(LINEAR_SESSION_PROVIDER_FIXED);
  });

  it('refuses a Plan Queue session, whose run chose its provider, without changing anything', async () => {
    const { operations, requestModelChange } = world({
      checker: { id: 'checker', parentId: 'caller', provider: 'codex', metadata: { planQueueRunId: 'run-1', planQueueRole: 'verifier' } },
    });
    await expect(operations.setProvider('caller', { sessionId: 'checker', provider: 'claude' })).rejects.toThrow(SESSION_CLI_QUEUE_SESSION);
    await expect(operations.setProvider('caller', { sessionId: 'checker', provider: 'codex', model: 'other' })).rejects.toThrow(SESSION_CLI_QUEUE_SESSION);
    expect(requestModelChange).not.toHaveBeenCalled();
  });

  it('gives a Plan Queue worker on a Linear ticket the Linear refusal, in the composer\'s words', async () => {
    const { operations, requestModelChange } = world({
      worker: { id: 'worker', parentId: 'caller', provider: 'claude', metadata: { planQueueRunId: 'run-1', planQueueRole: 'worker', linearRunSession: true } },
    });
    await expect(operations.setProvider('caller', { sessionId: 'worker', provider: 'codex' })).rejects.toThrow(LINEAR_SESSION_PROVIDER_FIXED);
    await expect(operations.setProvider('caller', { sessionId: 'worker', provider: 'claude', model: 'opus' })).rejects.toThrow(SESSION_CLI_QUEUE_SESSION);
    expect(requestModelChange).not.toHaveBeenCalled();
  });
});

describe('aio-mcp session set-account, in the app', () => {
  const account = (id: string, label: string, over: Partial<ProviderAccountProfile> = {}) =>
    ({ id, provider: 'codex', label, enabled: true, automationPolicy: 'allow-routed', ...over }) as ProviderAccountProfile;
  const accounts = [
    account('legacy', 'CodexSUAS'),
    account('comtech-1', 'ChatGPTComTech', { enabled: false }),
    account('mine-1', 'CodexMine', { automationPolicy: 'manual-only' }),
  ];
  const said = (content: string, person = true): OutputMessage => ({
    id: content, type: 'user', content, timestamp: 1, ...(person ? { metadata: { inputOrigin: { kind: 'person', typedAt: 1 } } } : {}),
  }) as OutputMessage;
  const chat: Partial<Instance> = { id: 'chat', parentId: null, provider: 'codex', status: 'error', accountProfileId: 'comtech-1' };

  /** The real step stamps the account the session was started on. */
  const moves = (target: Partial<Instance>, landsOn?: string) =>
    vi.fn(async (_id: string, request: RuntimeChangeRequest) => ({ ...target, accountProfileId: landsOn ?? request.accountProfileId ?? target.accountProfileId }) as Instance);

  function world(target: Partial<Instance>, messages: OutputMessage[] = [], requestModelChange = moves(target), listed = accounts) {
    const sessions: Record<string, Partial<Instance>> = { caller: { id: 'caller' }, chat: target };
    const operations = createSessionCliOperations(
      { ...otherControls(), getInstance: (id) => sessions[id] as Instance | undefined, requestModelChange },
      { listAccounts: () => listed, getMessages: async () => messages },
    );
    return { move: (name: string, sessionId = 'chat') => operations.setAccount('caller', { sessionId, account: name }), requestModelChange };
  }

  it.each(['project', 'trial'] as const)('accepts its own %s account move but keeps the manual-only rule', async kind => {
    const owned = { ...chat, agentOpenedBy: { kind, ownerId: 'caller' } };
    await Promise.all([
      expect(world(owned).move('CodexSUAS')).resolves.toMatchObject({ waits: false }),
      expect(world(owned).move('CodexMine')).rejects.toThrow('kept out of automatic work'),
      expect(world(owned, [said('move chat to CodexMine')]).move('CodexMine')).resolves.toMatchObject({ waits: false }),
    ]);
  });

  it('moves a failed chat the user named by its id, as the account picker does', async () => {
    const { move, requestModelChange } = world(chat, [said('chat - why wont codex start?')]);
    await expect(move('codexsuas')).resolves.toEqual({ sessionId: 'chat', account: 'CodexSUAS', waits: false });
    expect(requestModelChange).toHaveBeenCalledWith('chat', {
      provider: 'codex', accountProfileId: 'legacy', accountHandoffKind: 'explicit', accountHandoffConfirmed: true,
      accountHandoffReason: 'moved by another session',
    });
  });

  it('refuses a chat nobody named, or that only Harness or another agent named', async () => {
    for (const messages of [[], [said('look at chat', false)], [said('look at chat-2')]]) {
      const { move, requestModelChange } = world(chat, messages);
      await expect(move('CodexSUAS')).rejects.toThrow(SESSION_CLI_ACCOUNT_NOT_YOURS);
      expect(requestModelChange).not.toHaveBeenCalled();
    }
  });

  it('moves its own child, but to a manual-only account only when the user named the child', async () => {
    const child = { ...chat, parentId: 'caller' };
    await expect(world(child).move('CodexSUAS')).resolves.toMatchObject({ account: 'CodexSUAS' });
    const own = world(child);
    await expect(own.move('CodexMine')).rejects.toThrow('kept out of automatic work');
    expect(own.requestModelChange).not.toHaveBeenCalled();
    await expect(world(child, [said('move chat to CodexMine')]).move('CodexMine')).resolves.toMatchObject({ account: 'CodexMine' });
  });

  it('says why an account cannot be used, without changing anything', async () => {
    const { move, requestModelChange } = world(chat, [said('chat')]);
    await expect(move('ChatGPTComTech')).rejects.toThrow('The ChatGPTComTech account is switched off.');
    await expect(move('Nope')).rejects.toThrow('There is no Codex account called "Nope". Accounts that can be used: CodexSUAS, CodexMine.');
    await expect(move('CodexSUAS', 'gone')).rejects.toThrow(SESSION_CLI_NOT_FOUND('gone'));
    expect(requestModelChange).not.toHaveBeenCalled();
  });

  it('refuses a Plan Queue session and a provider without account pools', async () => {
    const named = [said('chat')];
    await expect(world({ ...chat, metadata: { planQueueRunId: 'run-1' } }, named).move('CodexSUAS')).rejects.toThrow(SESSION_CLI_ACCOUNT_QUEUE_SESSION);
    await expect(world({ ...chat, provider: 'copilot' }, named).move('CodexSUAS')).rejects.toThrow(SESSION_CLI_NOT_POOLED);
    await expect(world({ ...chat, provider: 'opencode', currentModel: 'opencode/free' }, named).move('CodexSUAS')).rejects.toThrow(SESSION_CLI_NOT_POOLED);
    await expect(world({ ...chat, provider: 'opencode', currentModel: 'xiaomi-token-plan-ams/mimo-v2.6-pro' }, named).move('CodexSUAS'))
      .resolves.toMatchObject({ waits: false });
  });

  it('never takes a chat off a local model', async () => {
    const local = { ...chat, modelRuntimeTarget: { kind: 'local-model', modelId: 'qwen' } } as unknown as Partial<Instance>;
    const { move, requestModelChange } = world(local, [said('chat')]);
    await expect(move('CodexSUAS')).rejects.toThrow(SESSION_CLI_LOCAL_MODEL);
    expect(requestModelChange).not.toHaveBeenCalled();
  });

  it.each(['error', 'busy'] as const)('refuses an account on the session\'s never-use list (%s)', async (status) => {
    const { move, requestModelChange } = world({ ...chat, status, accountPreferences: { avoid: ['legacy'], last: [] } }, [said('chat')]);
    await expect(move('CodexSUAS')).rejects.toThrow('is on your never-use list');
    expect(requestModelChange).not.toHaveBeenCalled();
  });

  it('does not blame another session when a chat moves itself', async () => {
    const own = { ...chat, id: 'caller', status: 'busy' } as Instance;
    const requestModelChange = moves(own);
    const operations = createSessionCliOperations(
      { ...otherControls(), getInstance: () => own, requestModelChange }, { listAccounts: () => accounts, getMessages: async () => [said('move caller to CodexSUAS')] },
    );
    await operations.setAccount('caller', { sessionId: 'caller', account: 'CodexSUAS' });
    expect(requestModelChange).toHaveBeenCalledWith('caller', expect.objectContaining({ accountHandoffReason: 'requested in this session' }));
  });

  it('does not claim an account for a chat that never started on one', async () => {
    const { move, requestModelChange } = world({ ...chat, accountProfileId: undefined }, [said('chat')]);
    await expect(move('CodexSUAS')).rejects.toThrow(SESSION_CLI_NO_ACCOUNT);
    expect(requestModelChange).not.toHaveBeenCalled();
    await expect(move('CodexMine')).resolves.toEqual({ sessionId: 'chat', account: 'CodexMine', waits: false });
    // Harness records no account at all while a provider has only its original one.
    const single = world({ ...chat, accountProfileId: undefined }, [said('chat')], undefined, accounts.slice(0, 1));
    await expect(single.move('CodexSUAS')).rejects.toThrow('CodexSUAS is the only Codex account, so there is nothing to change.');
  });

  it('says where the session landed when Harness started it on another account', async () => {
    await expect(world(chat, [said('chat')], moves(chat, 'mine-1')).move('CodexSUAS'))
      .rejects.toThrow('Harness could not use CodexSUAS for that session. It is on CodexMine.');
  });

  it('names only accounts it would accept when the name is wrong', async () => {
    accounts.push(account('off-1', 'CodexOff', { automationPolicy: 'disabled' }));
    try {
      await expect(world(chat, [said('chat')]).move('Nope')).rejects.toThrow(/Accounts that can be used: CodexSUAS, CodexMine\.$/);
      await expect(world(chat, [said('chat')]).move('CodexOff')).rejects.toThrow('The CodexOff account\'s automatic use is set to Never.');
    } finally {
      accounts.pop();
    }
    const usable = async (target: Partial<Instance>, messages: OutputMessage[]) => {
      const error: Error = await world(target, messages).move('Nope').then(() => { throw new Error('moved'); }, (reason: Error) => reason);
      return error.message.split('Accounts that can be used: ')[1];
    };
    expect(await usable({ ...chat, parentId: 'caller' }, [])).toBe('CodexSUAS.');
    expect(await usable({ ...chat, accountPreferences: { avoid: ['legacy'], last: [] } }, [said('chat')])).toBe('CodexMine.');
    expect(await usable({ ...chat, allowedAccountProfileIds: ['legacy'] }, [said('chat')])).toBe('CodexSUAS.');
  });

  describe('when the move cannot happen at once', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });
    const never = () => vi.fn((_id: string, _request: RuntimeChangeRequest) => new Promise<Instance>(() => undefined));

    it.each(['busy', 'hibernated'] as const)('says a %s chat moves later, without waiting for it', async (status) => {
      const answer = world({ ...chat, status }, [said('chat')], never()).move('CodexSUAS');
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(answer).resolves.toEqual({ sessionId: 'chat', account: 'CodexSUAS', waits: true });
    });

    it('says the same for an idle chat a loop is using, before the command gives up', async () => {
      const answer = world({ ...chat, status: 'idle' }, [said('chat')], never()).move('CodexSUAS');
      await vi.advanceTimersByTimeAsync(299_000);
      await expect(answer).resolves.toMatchObject({ waits: true });
    });

    it('does not leave a later failure of a waiting move unhandled', async () => {
      let fail!: (error: Error) => void;
      const later = vi.fn((_id: string, _request: RuntimeChangeRequest) => new Promise<Instance>((_resolve, reject) => { fail = reject; }));
      const answer = world({ ...chat, status: 'busy' }, [said('chat')], later).move('CodexSUAS');
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(answer).resolves.toMatchObject({ waits: true });
      fail(new Error('Signed out of CodexSUAS.'));
      await vi.advanceTimersByTimeAsync(0);
    });
  });

  it.each(['error', 'busy'] as const)('passes on a refusal for a chat in status %s', async (status) => {
    const refused = vi.fn(async (_id: string, _request: RuntimeChangeRequest): Promise<Instance> => { throw new Error('Signed out of CodexSUAS.'); });
    await expect(world({ ...chat, status }, [said('chat')], refused).move('CodexSUAS')).rejects.toThrow('Signed out of CodexSUAS.');
  });

  it('refuses an account outside the ones the session is limited to', async () => {
    const { move, requestModelChange } = world({ ...chat, allowedAccountProfileIds: ['mine-1'] }, [said('chat')]);
    await expect(move('CodexSUAS')).rejects.toThrow('limited to certain accounts, and CodexSUAS is not one of them');
    expect(requestModelChange).not.toHaveBeenCalled();
    await expect(move('CodexMine')).resolves.toMatchObject({ account: 'CodexMine' });
  });

  /** A session on the real queue that applies a runtime change waits in. */
  function queued(target: Instance) {
    const queue = new DesiredRuntimeQueue({
      getInstance: () => target, isAdapterOnLoan: () => false, applyChange: vi.fn(), publishPendingState: vi.fn(), notifyApplyFailure: vi.fn(),
    });
    return world(target, [said('chat')], vi.fn((id: string, change: RuntimeChangeRequest) => queue.requestChange(id, change as DesiredRuntime)));
  }

  describe('when another change is already waiting on a busy chat', () => {
    const newModel: DesiredRuntime = { provider: 'codex', model: 'gpt-new', reasoningEffort: 'high' };
    const busy = (desiredRuntime: DesiredRuntime): Instance => ({ ...chat, status: 'busy', desiredRuntime }) as Instance;

    it('keeps a waiting model change alongside the move', async () => {
      const target = busy(newModel);
      await expect(queued(target).move('CodexSUAS')).resolves.toMatchObject({ waits: true });
      expect(target.desiredRuntime).toMatchObject({ ...newModel, accountProfileId: 'legacy', accountHandoffConfirmed: true });
    });

    it('leaves it alone when the chat is already on that account', async () => {
      const target = { ...busy(newModel), accountProfileId: 'legacy' };
      await expect(queued(target).move('CodexSUAS')).resolves.toMatchObject({ waits: false });
      expect(target.desiredRuntime).toBe(newModel);
    });

    it.each<DesiredRuntime>([
      { provider: 'claude' },
      { ...newModel, accountProfileId: 'mine-1', accountHandoffConfirmed: true },
      { ...newModel, accountProfileId: 'legacy', accountHandoffConfirmed: true },
      { provider: 'codex', modelRuntimeTarget: { kind: 'local-model', modelId: 'qwen' } } as unknown as DesiredRuntime,
    ])('refuses rather than cancel a move to %j', async (change) => {
      const target = busy(change);
      await expect(queued(target).move('CodexSUAS')).rejects.toThrow(SESSION_CLI_CHANGE_WAITING);
      expect(target.desiredRuntime).toBe(change);
    });
  });

  it.each([undefined, 'legacy'])('refuses a chat that is not on a MiMo model yet, with account %s recorded', async (accountProfileId) => {
    const target = {
      ...chat, provider: 'opencode', currentModel: 'opencode/free', status: 'busy', accountProfileId,
      desiredRuntime: { provider: 'opencode', model: 'xiaomi-token-plan-ams/mimo-v2.6-pro' },
    } as Instance;
    await expect(queued(target).move('CodexSUAS')).rejects.toThrow(SESSION_CLI_NOT_POOLED);
  });

  it('refuses a MiMo chat that is waiting to change to a model without accounts', async () => {
    const target = {
      ...chat, provider: 'opencode', currentModel: 'xiaomi-token-plan-ams/mimo-v2.6-pro', status: 'busy',
      desiredRuntime: { provider: 'opencode', model: 'opencode/free' },
    } as Instance;
    await expect(queued(target).move('CodexSUAS')).rejects.toThrow(SESSION_CLI_NOT_POOLED);
    expect(target.desiredRuntime).toEqual({ provider: 'opencode', model: 'opencode/free' });
  });

  it.each(['legacy', 'comtech-1'])('gives no answer it cannot be sure of while the chat is starting (on %s)', async (accountProfileId) => {
    for (const status of ['initializing', 'respawning'] as const) {
      const { move, requestModelChange } = world({ ...chat, status, accountProfileId }, [said('chat')]);
      await expect(move('CodexSUAS')).rejects.toThrow(SESSION_CLI_STARTING);
      expect(requestModelChange).not.toHaveBeenCalled();
    }
  });

  it('refuses a second move while the first is being applied, then says where the first one landed', async () => {
    const target = { ...chat, status: 'idle', accountProfileId: 'legacy' } as Instance;
    let finish!: () => void;
    const queue = new DesiredRuntimeQueue({
      getInstance: () => target, isAdapterOnLoan: () => false, publishPendingState: vi.fn(), notifyApplyFailure: vi.fn(),
      applyChange: (_id, desired) => new Promise((resolve) => {
        finish = () => { target.accountProfileId = desired.accountProfileId; resolve(target); };
      }),
    });
    const { move } = world(target, [said('chat')], vi.fn((id: string, change: RuntimeChangeRequest) => queue.requestChange(id, change as DesiredRuntime)));
    const first = move('CodexMine');
    await vi.waitFor(() => expect(target.desiredRuntime?.accountProfileId).toBe('mine-1'));
    await expect(move('CodexSUAS')).rejects.toThrow(SESSION_CLI_CHANGE_WAITING);
    await expect(move('CodexMine')).rejects.toThrow(SESSION_CLI_CHANGE_WAITING);
    finish();
    await expect(first).resolves.toEqual({ sessionId: 'chat', account: 'CodexMine', waits: false });
  });

  it.each(['failed', 'terminated', 'superseded'] as const)('refuses a %s chat, even for the account it is already on', async (status) => {
    for (const accountProfileId of ['legacy', 'comtech-1']) {
      const { move, requestModelChange } = world({ ...chat, status, accountProfileId }, [said('chat')]);
      await expect(move('CodexSUAS')).rejects.toThrow(SESSION_CLI_ENDED);
      expect(requestModelChange).not.toHaveBeenCalled();
    }
  });
});

describe('ordinary sessions opened by an agent', () => {
  const person = { id: 'typed', timestamp: 1, type: 'user', content: 'move target to codex', metadata: { inputOrigin: { kind: 'person', typedAt: 1 } } } as OutputMessage;
  function setup(kind?: 'project' | 'trial', messages: OutputMessage[] = []) {
    const caller = { id: 'caller', yoloMode: true } as Instance;
    const target = { id: 'target', parentId: null, status: 'idle', provider: 'claude', yoloMode: false,
      childrenIds: [], outputBuffer: [], metadata: { automationHidden: true }, workingDirectory: '/tmp/check',
      agentOpenedBy: kind && { kind, ownerId: caller.id } } as unknown as Instance;
    const controls = otherControls();
    controls.getAllInstances.mockReturnValue([caller, target]);
    controls.requestYoloModeToggle.mockImplementation(async () => {
      target.desiredRuntime = { provider: 'codex', yoloMode: !(target.desiredRuntime?.yoloMode ?? target.yoloMode) };
      return target;
    });
    controls.sendInput.mockImplementation(async (_id, _message, _attachments, options: { beforeProviderDispatch(): void }) => {
      options.beforeProviderDispatch();
    });
    const requestModelChange = vi.fn(async () => target);
    const operations = createSessionCliOperations({
      ...controls, requestModelChange, getInstance: id => id === caller.id ? caller : id === target.id ? target : undefined,
    }, { listAccounts: () => [], getMessages: async instance => instance === caller ? messages : instance.outputBuffer });
    return { caller, target, controls, operations, requestModelChange,
      move: () => operations.setProvider('caller', { sessionId: 'target', provider: 'codex' }),
      set: (enabled: boolean) => operations.setAutoApprove('caller', { sessionId: 'target', enabled }),
      send: () => operations.send('caller', { sessionId: 'target', message: 'check' }),
      close: () => operations.closeCheck('caller', { sessionId: 'target' }) };
  }

  it.each(['trial', 'project'] as const)('moves a %s and uses the queued switch only when necessary', async kind => {
    const { move, set, controls, caller, target } = setup(kind);
    await expect(move()).resolves.toMatchObject({ provider: 'codex' });
    await expect(set(true)).resolves.toMatchObject({ enabled: true, waitsForTurn: true });
    await set(true);
    expect(controls.requestYoloModeToggle).toHaveBeenCalledExactlyOnceWith(target.id);
    caller.yoloMode = false;
    await set(false);
    await expect(set(true)).rejects.toThrow(/Auto-approve/);
    expect(controls.requestYoloModeToggle).toHaveBeenCalledTimes(2);
  });

  it('accepts a typed ID for a provider switch only', async () => {
    const { move, set, send, close, controls } = setup(undefined, [person]);
    await expect(move()).resolves.toMatchObject({ provider: 'codex' });
    await expect(set(true)).rejects.toThrow(/opened/);
    await expect(set(false)).rejects.toThrow(/opened/);
    await expect(send()).rejects.toThrow(/opened/);
    await expect(close()).rejects.toThrow(/opened/);
    expect(controls.requestYoloModeToggle).not.toHaveBeenCalled();
    expect(controls.sendInput).not.toHaveBeenCalled();
    expect(controls.terminateInstance).not.toHaveBeenCalled();
  });

  it('does not grant access through a different opener, forged metadata or an agent message', async () => {
    const { target, move, set, send } = setup('project', [{ ...person, metadata: {} }]);
    Object.assign(target, { agentOpenedBy: { kind: 'project', ownerId: 'other' } });
    target.metadata = { agentOpenedBy: { kind: 'project', ownerId: 'caller' } };
    await expect(move()).rejects.toThrow(SESSION_CLI_NOT_YOURS);
    await expect(set(true)).rejects.toThrow(/opened/);
    await expect(send()).rejects.toThrow(/opened/);
    target.parentId = 'caller';
    await expect(set(false)).rejects.toThrow(/opened/);
  });

  it('keeps the trial send lease-scoped and marks a project follow-up as agent input', async () => {
    await expect(setup('trial').send()).rejects.toThrow(/start_project_session/);
    const { send, controls } = setup('project');
    await send();
    expect(controls.sendInput).toHaveBeenCalledWith('target', 'check', undefined,
      expect.objectContaining({ internalSource: 'project-session-agent' }));
  });

  it('does not claim acceptance when a limit holds a follow-up before dispatch', async () => {
    const { send, controls } = setup('project');
    controls.sendInput.mockResolvedValueOnce(undefined);
    await expect(send()).rejects.toThrow(/before sending again/);
  });

  it('finds the live id of its own project after restore without listing named or unrelated sessions', async () => {
    const { operations, target, caller, move } = setup('project');
    Object.assign(caller, { sessionOriginId: 'before' });
    Object.assign(target, { sessionOriginId: 'original', agentOpenedBy: { ownerId: 'before', kind: 'project' } });
    await expect(operations.listOpened('caller')).resolves.toEqual([expect.objectContaining({ sessionId: target.id, openedId: 'original', provider: 'claude' })]);
    await expect(move()).resolves.toMatchObject({ provider: 'codex' });
    await expect(setup(undefined, [person]).operations.listOpened('caller')).resolves.toEqual([]);
  });

  it('closes only an idle temporary project check without human input or children', async () => {
    const { close, controls } = setup('project');
    await close();
    expect(controls.terminateInstance).toHaveBeenCalledOnce();
    for (const change of [{ status: 'busy' }, { workingDirectory: '/home/site' }, { outputBuffer: [person] },
      { childrenIds: ['child'] }, { metadata: { automationRevealed: true } }]) {
      const test = setup('project');
      Object.assign(test.target, change);
      await expect(test.close()).rejects.toThrow();
      expect(test.controls.terminateInstance).not.toHaveBeenCalled();
    }
  });
});
