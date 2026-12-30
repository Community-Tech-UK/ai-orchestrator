import { describe, expect, it, vi } from 'vitest';

import type { CliAdapter, UnifiedSpawnOptions } from '../../../cli/adapters/adapter-factory';
import { InstanceSpawnPreflightChain } from '../instance-spawn-preflight-chain';
import { _resetLinearRunScopingForTesting, setInstanceLinearRun } from '../linear-run-session-scoping';
import { removeInstanceTaskTools, setInstanceTaskTools } from '../task-tools-scoping';
import { _setSignalFenceSettingForTesting } from '../../../sandbox/signal-fence-setting';
import {
  _resetProviderAccountRoutingServiceForTesting,
  type ProviderAccountRoutingService,
} from '../../../providers/account-pool/provider-account-routing-service';

function makeSpawnOptions(overrides: Partial<UnifiedSpawnOptions> = {}): UnifiedSpawnOptions {
  return {
    sessionId: 'session-1',
    workingDirectory: '/tmp/project',
    // Production always passes a resolved effort now (see
    // `resolveSpawnReasoningEffort`); 'high' is the app default for claude and
    // codex, i.e. what a warm adapter was pre-spawned with.
    reasoningEffort: 'high',
    mcpConfig: ['local-mcp.json'],
    browserGatewayMcp: {
      aioMcpCliPath: '/tmp/aio-mcp',
      socketPath: '/tmp/browser.sock',
      instanceId: 'instance-1',
    },
    ...overrides,
  };
}

function makeDeps() {
  return {
    consumeWarmAdapter: vi.fn(),
    assertLocalModelRuntimeAvailable: vi.fn().mockResolvedValue(undefined),
    warmCodememWorkspace: vi.fn().mockResolvedValue(undefined),
  };
}

describe('InstanceSpawnPreflightChain', () => {
  it('spawns a task-enabled chat fresh because a warm process cannot acquire its environment flag', async () => {
    setInstanceTaskTools('task-chat', true);
    const deps = makeDeps();
    deps.consumeWarmAdapter.mockReturnValue({ getName: () => 'claude' } as CliAdapter);
    try {
      const result = await new InstanceSpawnPreflightChain(deps).prepare({
        config: { workingDirectory: '/tmp/project', provider: 'claude' },
        instance: { workingDirectory: '/tmp/project', bareMode: false },
        provider: 'claude',
        spawnOptions: makeSpawnOptions({ instanceId: 'task-chat', browserGatewayMcp: undefined }),
      });
      expect(result.kind).toBe('fresh');
      expect(deps.consumeWarmAdapter).not.toHaveBeenCalled();
    } finally {
      removeInstanceTaskTools('task-chat');
    }
  });

  it.each([
    { allowedTools: ['Read'] },
    { disallowedTools: ['Write', 'Edit'] },
    { permissionHookPath: '/tmp/permission-hook.mjs' },
    { readOnlyReview: true },
    { filterEnv: true },
  ])('keeps launch-bound authority when a warm adapter is available: %j', async (authority) => {
    const deps = makeDeps();
    deps.consumeWarmAdapter.mockReturnValue({ getName: () => 'claude' } as CliAdapter);
    const spawnOptions = makeSpawnOptions({ browserGatewayMcp: undefined, ...authority });
    const result = await new InstanceSpawnPreflightChain(deps).prepare({
      config: { workingDirectory: '/tmp/project', provider: 'claude' },
      instance: { workingDirectory: '/tmp/project', bareMode: false },
      provider: 'claude', spawnOptions,
    });
    expect(result).toEqual({ kind: 'fresh', executionLocation: { type: 'local' }, spawnOptions });
    expect(deps.consumeWarmAdapter).not.toHaveBeenCalled();
  });

  it('never adopts a warm process for a session an email started', async () => {
    const deps = makeDeps();
    deps.consumeWarmAdapter.mockReturnValue({ getName: () => 'claude' } as CliAdapter);
    const result = await new InstanceSpawnPreflightChain(deps).prepare({
      config: { workingDirectory: '/tmp/project', provider: 'claude' },
      instance: { workingDirectory: '/tmp/project', metadata: { mailTriage: true } }, provider: 'claude',
      spawnOptions: makeSpawnOptions({ browserGatewayMcp: undefined }),
    });
    expect(result.kind).toBe('fresh');
    expect(deps.consumeWarmAdapter).not.toHaveBeenCalled();
  });

  it('does not adopt an unfiltered warm process for contained execution', async () => {
    const deps = makeDeps();
    deps.consumeWarmAdapter.mockReturnValue({ getName: () => 'claude' } as CliAdapter);
    const result = await new InstanceSpawnPreflightChain(deps).prepare({
      config: { workingDirectory: '/tmp/project', provider: 'claude', containedExecution: true },
      instance: { workingDirectory: '/tmp/project' }, provider: 'claude',
      spawnOptions: makeSpawnOptions({ browserGatewayMcp: undefined }),
    });
    expect(result.kind).toBe('fresh');
    expect(deps.consumeWarmAdapter).not.toHaveBeenCalled();
  });

  it('refuses an OpenCode warm adapter without the tracked session checkpoint hook', async () => {
    const deps = makeDeps();
    deps.consumeWarmAdapter.mockReturnValue({ getName: () => 'opencode' } as CliAdapter);
    const result = await new InstanceSpawnPreflightChain(deps).prepare({
      config: { workingDirectory: '/tmp/project', provider: 'opencode' },
      instance: { workingDirectory: '/tmp/project', bareMode: false },
      provider: 'opencode',
      spawnOptions: makeSpawnOptions({ browserGatewayMcp: undefined, reasoningEffort: undefined }),
    });
    expect(result.kind).toBe('fresh');
    expect(deps.consumeWarmAdapter).not.toHaveBeenCalled();
  });
  it('spawns fresh for a named account even without a pool, because a warm process is on the ordinary sign-in', async () => {
    const deps = makeDeps();
    deps.consumeWarmAdapter.mockReturnValue({ getName: () => 'claude' } as CliAdapter);
    // The named account exists (a live-test one does not make a pool).
    _resetProviderAccountRoutingServiceForTesting({
      resolveRouteForSpawn: async () => ({ ok: true, route: { provider: 'claude', profileId: 'named-account', source: 'explicit', executionNodeId: 'local' } }),
    } as unknown as ProviderAccountRoutingService);
    try {
      const result = await new InstanceSpawnPreflightChain(deps).prepare({
        config: { workingDirectory: '/tmp/project', provider: 'claude', accountProfileId: 'named-account' },
        instance: { workingDirectory: '/tmp/project', bareMode: false }, provider: 'claude',
        spawnOptions: makeSpawnOptions({ browserGatewayMcp: undefined }),
      });
      expect(result.kind).toBe('fresh');
      expect(deps.consumeWarmAdapter).not.toHaveBeenCalled();
    } finally {
      _resetProviderAccountRoutingServiceForTesting();
    }
  });

  it('returns an eligible warm adapter without running fresh-spawn preparation', async () => {
    const deps = makeDeps();
    const adapter = { getName: () => 'claude' } as CliAdapter;
    deps.consumeWarmAdapter.mockReturnValue(adapter);
    const chain = new InstanceSpawnPreflightChain(deps);

    const result = await chain.prepare({
      config: { workingDirectory: '/tmp/project', provider: 'claude' },
      instance: { workingDirectory: '/tmp/project', bareMode: false },
      provider: 'claude',
      spawnOptions: makeSpawnOptions({ browserGatewayMcp: undefined }),
    });

    expect(result).toEqual({ kind: 'warm', adapter });
    expect(deps.consumeWarmAdapter).toHaveBeenCalledWith('claude', '/tmp/project');
    expect(deps.assertLocalModelRuntimeAvailable).not.toHaveBeenCalled();
    expect(deps.warmCodememWorkspace).not.toHaveBeenCalled();
  });

  it.each([false, true])('keeps the per-instance Claude permission hook when a warm adapter is available: %s', async (warmAvailable) => {
    const deps = makeDeps();
    deps.consumeWarmAdapter.mockReturnValue(
      warmAvailable ? { getName: () => 'claude' } as CliAdapter : null,
    );
    const spawnOptions = makeSpawnOptions({
      browserGatewayMcp: undefined,
      yoloMode: false,
      permissionHookPath: '/tmp/defer-permission-hook.mjs',
    });

    const result = await new InstanceSpawnPreflightChain(deps).prepare({
      config: { workingDirectory: '/tmp/project', provider: 'claude', yoloMode: false },
      instance: { workingDirectory: '/tmp/project', bareMode: false },
      provider: 'claude',
      spawnOptions,
    });

    expect(result).toEqual({ kind: 'fresh', executionLocation: { type: 'local' }, spawnOptions });
    expect(deps.consumeWarmAdapter).not.toHaveBeenCalled();
    expect(deps.assertLocalModelRuntimeAvailable).toHaveBeenCalledWith(undefined);
    expect(deps.warmCodememWorkspace).toHaveBeenCalledWith('/tmp/project');
  });

  it('refuses the warm adapter when the create wants a different reasoning effort', async () => {
    // The warm adapter was spawned with the app default and its spawn options
    // can no longer be changed, so an explicit picker level must spawn fresh
    // rather than silently inherit 'high'.
    const deps = makeDeps();
    deps.consumeWarmAdapter.mockReturnValue({ getName: () => 'claude' } as CliAdapter);
    const chain = new InstanceSpawnPreflightChain(deps);

    const result = await chain.prepare({
      config: { workingDirectory: '/tmp/project', provider: 'claude', reasoningEffort: 'low' },
      instance: { workingDirectory: '/tmp/project', bareMode: false },
      provider: 'claude',
      spawnOptions: makeSpawnOptions({ browserGatewayMcp: undefined, reasoningEffort: 'low' }),
    });

    expect(result.kind).toBe('fresh');
    expect(deps.consumeWarmAdapter).not.toHaveBeenCalled();
  });

  it('fresh-spawns Claude with its permission hook instead of adopting an unconfigured warm adapter', async () => {
    const deps = makeDeps();
    deps.consumeWarmAdapter.mockReturnValue({ getName: () => 'claude' } as CliAdapter);
    const spawnOptions = makeSpawnOptions({
      browserGatewayMcp: undefined,
      permissionHookPath: '/tmp/defer-permission-hook.mjs',
      yoloMode: false,
    });

    const result = await new InstanceSpawnPreflightChain(deps).prepare({
      config: { workingDirectory: '/tmp/project', provider: 'claude', yoloMode: false },
      instance: { workingDirectory: '/tmp/project', bareMode: false },
      provider: 'claude',
      spawnOptions,
    });

    expect(result).toEqual({ kind: 'fresh', executionLocation: { type: 'local' }, spawnOptions });
    expect(deps.consumeWarmAdapter).not.toHaveBeenCalled();
    expect(deps.warmCodememWorkspace).toHaveBeenCalledWith('/tmp/project');
  });

  it('refuses the warm adapter for an explicit provider-decide effort', async () => {
    const deps = makeDeps();
    deps.consumeWarmAdapter.mockReturnValue({ getName: () => 'claude' } as CliAdapter);
    const chain = new InstanceSpawnPreflightChain(deps);

    const result = await chain.prepare({
      config: { workingDirectory: '/tmp/project', provider: 'claude', reasoningEffort: null },
      instance: { workingDirectory: '/tmp/project', bareMode: false },
      provider: 'claude',
      spawnOptions: makeSpawnOptions({ browserGatewayMcp: undefined, reasoningEffort: undefined }),
    });

    expect(result.kind).toBe('fresh');
    expect(deps.consumeWarmAdapter).not.toHaveBeenCalled();
  });

  it('refuses the warm adapter for a Linear run session, whose denials are fixed at its own process start', async () => {
    _resetLinearRunScopingForTesting();
    try {
      const deps = makeDeps();
      deps.consumeWarmAdapter.mockReturnValue({ getName: () => 'claude' } as CliAdapter);
      const chain = new InstanceSpawnPreflightChain(deps);
      const input = (instanceId: string) => ({
        config: { workingDirectory: '/tmp/project', provider: 'claude' as const },
        instance: { workingDirectory: '/tmp/project', bareMode: false },
        provider: 'claude' as const,
        spawnOptions: makeSpawnOptions({ browserGatewayMcp: undefined, instanceId }),
      });

      setInstanceLinearRun('linear-1', true);
      expect((await chain.prepare(input('linear-1'))).kind).toBe('fresh');
      expect(deps.consumeWarmAdapter).not.toHaveBeenCalled();

      expect((await chain.prepare(input('ordinary-1'))).kind).toBe('warm');
    } finally {
      _resetLinearRunScopingForTesting();
    }
  });

  it('refuses a warm adapter when the create requests yolo permissions', async () => {
    const deps = makeDeps();
    deps.consumeWarmAdapter.mockReturnValue({ getName: () => 'codex' } as CliAdapter);
    const chain = new InstanceSpawnPreflightChain(deps);

    const result = await chain.prepare({
      config: { workingDirectory: '/tmp/project', provider: 'codex', yoloMode: true },
      instance: { workingDirectory: '/tmp/project', bareMode: false },
      provider: 'codex',
      spawnOptions: makeSpawnOptions({ browserGatewayMcp: undefined, yoloMode: true }),
    });

    expect(result.kind).toBe('fresh');
    expect(deps.consumeWarmAdapter).not.toHaveBeenCalled();
  });

  it('refuses an unsandboxed warm adapter when the create requests hardened mode', async () => {
    const deps = makeDeps();
    deps.consumeWarmAdapter.mockReturnValue({ getName: () => 'claude' } as CliAdapter);
    const chain = new InstanceSpawnPreflightChain(deps);

    const result = await chain.prepare({
      config: { workingDirectory: '/tmp/project', provider: 'claude', hardened: true },
      instance: { workingDirectory: '/tmp/project', bareMode: false },
      provider: 'claude',
      spawnOptions: makeSpawnOptions({ browserGatewayMcp: undefined }),
    });

    expect(result.kind).toBe('fresh');
    expect(deps.consumeWarmAdapter).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'this session turns the fence off', signalFence: false, setting: true },
    { name: 'the operator switch is off', signalFence: undefined, setting: false },
  ])('refuses a fenced warm adapter when $name', async ({ signalFence, setting }) => {
    _setSignalFenceSettingForTesting(setting);
    try {
      const deps = makeDeps();
      deps.consumeWarmAdapter.mockReturnValue({ getName: () => 'claude' } as CliAdapter);
      const chain = new InstanceSpawnPreflightChain(deps);

      const result = await chain.prepare({
        config: { workingDirectory: '/tmp/project', provider: 'claude', signalFence },
        instance: { workingDirectory: '/tmp/project', bareMode: false },
        provider: 'claude',
        spawnOptions: makeSpawnOptions({ browserGatewayMcp: undefined }),
      });

      expect(result.kind).toBe('fresh');
      expect(deps.consumeWarmAdapter).not.toHaveBeenCalled();
    } finally {
      _setSignalFenceSettingForTesting(null);
    }
  });

  it.each([
    { name: 'a plan-queue worker', extra: { metadata: { planQueueRunId: 'run-1' } } },
    { name: 'a plan-queue triage session', extra: { metadata: { planQueueRole: 'triage' } } },
    { name: 'a child session', extra: { parentId: 'parent-1' } },
    { name: 'an automation run', extra: { metadata: { automationId: 'auto-1' } } },
    { name: 'a repo job', extra: { metadata: { spendPurpose: 'repo-job' } } },
    { name: 'a run_on_node child', extra: { metadata: { spawnParentInstanceId: 'parent-1' } } },
    { name: 'a ping-pong reviewer', extra: { metadata: { pingPongReviewer: true } } },
  ])('never adopts a warm adapter for $name', async ({ extra }) => {
    const deps = makeDeps();
    deps.consumeWarmAdapter.mockReturnValue({ getName: () => 'claude' } as CliAdapter);
    const result = await new InstanceSpawnPreflightChain(deps).prepare({
      config: { workingDirectory: '/tmp/project', provider: 'claude', ...extra },
      instance: { workingDirectory: '/tmp/project', bareMode: false },
      provider: 'claude',
      spawnOptions: makeSpawnOptions({ browserGatewayMcp: undefined }),
    });
    expect(result.kind).toBe('fresh');
    expect(deps.consumeWarmAdapter).not.toHaveBeenCalled();
  });

  it('still adopts a warm adapter for a person-started channel session', async () => {
    const deps = makeDeps();
    const adapter = { getName: () => 'claude' } as CliAdapter;
    deps.consumeWarmAdapter.mockReturnValue(adapter);
    const result = await new InstanceSpawnPreflightChain(deps).prepare({
      config: { workingDirectory: '/tmp/project', provider: 'claude', metadata: { spendPurpose: 'channel' } },
      instance: { workingDirectory: '/tmp/project', bareMode: false },
      provider: 'claude',
      spawnOptions: makeSpawnOptions({ browserGatewayMcp: undefined }),
    });
    expect(result).toEqual({ kind: 'warm', adapter });
  });

  it('forces a fresh local preflight for resume and warms the workspace', async () => {
    const deps = makeDeps();
    const chain = new InstanceSpawnPreflightChain(deps);
    const spawnOptions = makeSpawnOptions({ resume: true, browserGatewayMcp: undefined });

    const result = await chain.prepare({
      config: { workingDirectory: '/tmp/project', provider: 'claude', resume: true },
      instance: { workingDirectory: '/tmp/project', bareMode: false },
      provider: 'claude',
      spawnOptions,
    });

    expect(result).toEqual({
      kind: 'fresh',
      executionLocation: { type: 'local' },
      spawnOptions,
    });
    expect(deps.consumeWarmAdapter).not.toHaveBeenCalled();
    expect(deps.assertLocalModelRuntimeAvailable).toHaveBeenCalledWith(undefined);
    expect(deps.warmCodememWorkspace).toHaveBeenCalledWith('/tmp/project');
  });

  it('validates remote local-model targets and removes coordinator-only MCP options', async () => {
    const deps = makeDeps();
    const chain = new InstanceSpawnPreflightChain(deps);
    const target = {
      kind: 'local-model' as const,
      source: 'worker-node' as const,
      selectorId: 'lm://worker-node/node-1/ollama/ollama/qwen',
      nodeId: 'node-1',
      endpointProvider: 'ollama' as const,
      endpointId: 'ollama',
      modelId: 'qwen',
    };

    const result = await chain.prepare({
      config: {
        workingDirectory: '/tmp/project',
        provider: 'claude',
        modelRuntimeTarget: target,
      },
      instance: { workingDirectory: '/tmp/project', bareMode: false },
      provider: 'claude',
      spawnOptions: makeSpawnOptions({ modelRuntimeTarget: target }),
    });

    expect(result).toMatchObject({
      kind: 'fresh',
      executionLocation: { type: 'remote', nodeId: 'node-1' },
      spawnOptions: { mcpConfig: [], browserGatewayMcp: undefined },
    });
    expect(deps.assertLocalModelRuntimeAvailable).toHaveBeenCalledWith(target);
    expect(deps.warmCodememWorkspace).not.toHaveBeenCalled();
  });

  it('does not consume a Cursor warm process when an explicit model is configured', async () => {
    const deps = makeDeps();
    const chain = new InstanceSpawnPreflightChain(deps);

    const result = await chain.prepare({
      config: { workingDirectory: '/tmp/project', provider: 'cursor' },
      instance: { workingDirectory: '/tmp/project', bareMode: false },
      provider: 'cursor',
      // `undefined` matches cursor's app default, so this test stays isolated
      // to the explicit-model rule rather than also tripping the effort gate.
      spawnOptions: makeSpawnOptions({
        model: 'composer-2.5',
        browserGatewayMcp: undefined,
        reasoningEffort: undefined,
      }),
    });

    expect(result.kind).toBe('fresh');
    expect(deps.consumeWarmAdapter).not.toHaveBeenCalled();
  });
});
