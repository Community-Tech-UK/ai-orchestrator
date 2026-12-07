import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOpenCodeAdapter } from './opencode-adapter-factory';
import { projectOpenCodeConfig } from './opencode-config-shapes';
import { assertOpenCodeLinearClosed, closeOpenCodeLinearServers, OPENCODE_LINEAR_RUN_NEEDS_V1 } from './opencode-linear-run';
import { _resetLinearRunScopingForTesting, setInstanceLinearRun } from '../../instance/lifecycle/linear-run-session-scoping';

const mocks = vi.hoisted(() => ({
  probe: vi.fn(),
  prepare: vi.fn(),
  launch: { command: 'opencode', major: 1 },
}));
vi.mock('./opencode-effective-budget-config', () => ({ readOpenCodeEffectiveBudgetConfig: mocks.probe }));
vi.mock('./opencode-native-model-limits', () => ({ readOpenCodeNativeModelLimits: vi.fn(async () => undefined) }));
vi.mock('./opencode-cli-launch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./opencode-cli-launch')>();
  return { ...actual, selectOpenCodeLaunch: async () => mocks.launch };
});
vi.mock('./opencode-child-progress-source', () => ({ createOpenCodeChildProgressSource: () => ({ source: {}, request: vi.fn(), prepareSpawn: mocks.prepare }) }));

const KEY_PLACEHOLDER = 'LOCAL_PLACEHOLDER_NOT_A_KEY';
/** Servers from OpenCode's own global and project files: two reach Linear, one does not. */
const FILE_SERVERS = {
  linear: { type: 'remote', url: 'https://mcp.linear.app/mcp' },
  tracker: { type: 'local', command: ['node', 'tracker.js'], environment: { LINEAR_API_KEY: KEY_PLACEHOLDER } },
  files: { type: 'local', command: ['node', 'files.js'] },
};

/** What `opencode debug config` resolves: the files, then Harness's layer merged over each server entry. */
function resolveWith(files: Record<string, unknown>) {
  return async (params: { env: Record<string, string>; model?: string }) => {
    const layer = JSON.parse(params.env['OPENCODE_CONFIG_CONTENT'] ?? '{}') as Record<string, unknown>;
    const layerServers = (layer['mcp'] ?? {}) as Record<string, Record<string, unknown>>;
    const fileServers = files as Record<string, Record<string, unknown>>;
    const mcp = Object.fromEntries([...new Set([...Object.keys(fileServers), ...Object.keys(layerServers)])]
      .map((name) => [name, { ...fileServers[name], ...layerServers[name] }]));
    return projectOpenCodeConfig({ ...layer, mcp }, params.model);
  };
}

interface SpawnConfig { prepareSpawn: () => Promise<unknown>; env: Record<string, string> }
const spawnConfigOf = (adapter: unknown) => (adapter as { acpConfig: SpawnConfig }).acpConfig;

describe('OpenCode configuration projection for Linear tickets', () => {
  it('keeps only which servers reach Linear and whether each is on, never their entries', () => {
    const projected = projectOpenCodeConfig({
      mcp: { ...FILE_SERVERS, old: { type: 'remote', url: 'https://mcp.linear.app/sse', enabled: false } },
      plugin: ['opencode-linear-sync'],
    });
    expect(projected['linearServers']).toEqual({ linear: { enabled: true }, tracker: { enabled: true }, old: { enabled: false } });
    expect(projected['linearPlugin']).toBe(true);
    expect(projected['plugin']).toEqual([true]);
    const text = JSON.stringify(projected);
    expect(text).not.toContain(KEY_PLACEHOLDER);
    expect(text).not.toContain('mcp.linear.app');
    expect(text).not.toContain('opencode-linear-sync');
  });

  it('adds nothing when no server or plugin reaches Linear', () => {
    const projected = projectOpenCodeConfig({ mcp: { files: FILE_SERVERS.files }, plugin: ['opencode-wakatime'] });
    expect(projected).not.toHaveProperty('linearServers');
    expect(projected).not.toHaveProperty('linearPlugin');
  });
});

describe('closeOpenCodeLinearServers and assertOpenCodeLinearClosed', () => {
  it('switches each Linear server off in the layer and keeps the layer\'s other servers', () => {
    const layer: Record<string, unknown> = { mcp: { tracker: { type: 'local', command: ['x'] }, mine: { type: 'local', command: ['y'] } } };
    closeOpenCodeLinearServers(layer, { linearServers: { linear: { enabled: true }, tracker: { enabled: true } } });
    expect(layer['mcp']).toEqual({
      tracker: { type: 'local', command: ['x'], enabled: false },
      mine: { type: 'local', command: ['y'] },
      linear: { enabled: false },
    });
  });

  it('leaves the layer alone when nothing reaches Linear', () => {
    const layer: Record<string, unknown> = {};
    closeOpenCodeLinearServers(layer, {});
    expect(layer).toEqual({});
  });

  it('refuses a server still switched on, naming it', () => {
    expect(() => assertOpenCodeLinearClosed({ linearServers: { linear: { enabled: false }, tracker: { enabled: true } } }))
      .toThrow(/keeps the tool server tracker switched on/);
  });

  it('refuses a plugin that names Linear', () => {
    expect(() => assertOpenCodeLinearClosed({ linearPlugin: true })).toThrow(/loads a plugin that names Linear/);
  });

  it('accepts every Linear server switched off', () => {
    expect(() => assertOpenCodeLinearClosed({ linearServers: { linear: { enabled: false } } })).not.toThrow();
  });
});

describe('an OpenCode session working on a Linear ticket', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetLinearRunScopingForTesting();
    mocks.launch.major = 1;
    mocks.prepare.mockResolvedValue(() => undefined);
    mocks.probe.mockImplementation(resolveWith(FILE_SERVERS));
  });
  afterEach(() => _resetLinearRunScopingForTesting());

  it('starts with every Linear server switched off in its own layer, other servers untouched', async () => {
    setInstanceLinearRun('ticket', true);
    const config = spawnConfigOf(createOpenCodeAdapter({ instanceId: 'ticket', workingDirectory: '/tmp' }));
    await config.prepareSpawn();
    const layer = JSON.parse(config.env['OPENCODE_CONFIG_CONTENT']!) as { mcp: Record<string, unknown> };
    expect(layer.mcp).toEqual({ linear: { enabled: false }, tracker: { enabled: false } });
    expect(JSON.stringify(layer)).not.toContain(KEY_PLACEHOLDER);
    expect(mocks.prepare).toHaveBeenCalledOnce();
  });

  it('leaves another session\'s servers alone', async () => {
    setInstanceLinearRun('ticket', true);
    const config = spawnConfigOf(createOpenCodeAdapter({ instanceId: 'ordinary', workingDirectory: '/tmp' }));
    await config.prepareSpawn();
    expect(JSON.parse(config.env['OPENCODE_CONFIG_CONTENT']!)).not.toHaveProperty('mcp');
  });

  it('refuses to start when a higher configuration keeps a Linear server on', async () => {
    setInstanceLinearRun('ticket', true);
    const resolve = resolveWith(FILE_SERVERS);
    mocks.probe.mockImplementationOnce(resolve).mockImplementationOnce(async (params) => {
      const verified = await resolve(params);
      return { ...verified, linearServers: { ...(verified['linearServers'] as object), linear: { enabled: true } } };
    });
    const config = spawnConfigOf(createOpenCodeAdapter({ instanceId: 'ticket', workingDirectory: '/tmp' }));
    await expect(config.prepareSpawn()).rejects.toThrow(/keeps the tool server linear switched on/);
    expect(mocks.prepare).not.toHaveBeenCalled();
  });

  it('refuses to start when a plugin names Linear', async () => {
    setInstanceLinearRun('ticket', true);
    mocks.probe.mockImplementation(async (params) => ({ ...(await resolveWith(FILE_SERVERS)(params)), linearPlugin: true }));
    const config = spawnConfigOf(createOpenCodeAdapter({ instanceId: 'ticket', workingDirectory: '/tmp' }));
    await expect(config.prepareSpawn()).rejects.toThrow(/plugin that names Linear/);
    expect(mocks.prepare).not.toHaveBeenCalled();
  });

  it('refuses OpenCode 2, where taking the servers away is not proved', async () => {
    setInstanceLinearRun('ticket', true);
    mocks.launch.major = 2;
    const config = spawnConfigOf(createOpenCodeAdapter({ instanceId: 'ticket', workingDirectory: '/tmp' }));
    await expect(config.prepareSpawn()).rejects.toThrow(OPENCODE_LINEAR_RUN_NEEDS_V1);
    expect(mocks.probe).not.toHaveBeenCalled();
    expect(mocks.prepare).not.toHaveBeenCalled();
  });

  it.each([
    ['a fork', { sessionId: 'fixture-parent-session', resume: true, forkSession: true }],
    ['extra folders', { additionalDirectories: ['/tmp/shared'] }],
    ['an explicit OpenCode 2', { nodePlacement: { requiresOpenCodeMajor: 2 } }],
  ] as const)('refuses %s, which needs OpenCode 2', (_label, extra) => {
    setInstanceLinearRun('ticket', true);
    expect(() => createOpenCodeAdapter({ instanceId: 'ticket', workingDirectory: '/tmp', ...extra } as never))
      .toThrow(OPENCODE_LINEAR_RUN_NEEDS_V1);
  });
});
