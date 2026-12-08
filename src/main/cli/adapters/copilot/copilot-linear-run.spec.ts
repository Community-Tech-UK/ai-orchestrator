import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  calls: [] as { args: string[]; options: { cwd?: string; env?: Record<string, string> } }[],
  profiles: [] as object[],
}));
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    execFile: (_command: string, args: string[], options: { cwd?: string; env?: Record<string, string> }, done: (error: Error | null, stdout: string) => void) => {
      mocks.calls.push({ args, options });
      const stdout: unknown = mocks.list(args);
      if (typeof stdout === 'string') done(null, stdout);
      else done(new Error('copilot mcp list exited 1'), '');
      return { stdin: { end: () => undefined } };
    },
  };
});
vi.mock('../../../providers/copilot/copilot-account-routing-service', () => ({
  getCopilotAccountRoutingService: () => ({ listProfiles: () => mocks.profiles }),
}));

import type { CopilotAccountProfile, ResolvedCopilotAccountRoute } from '../../../../shared/types/copilot-account.types';
import { createCopilotAdapter } from '../adapter-factory';
import { getDefaultCopilotCliLaunch } from '../../copilot-cli-launch';
import { _resetLinearRunScopingForTesting, setInstanceLinearRun } from '../../../instance/lifecycle/linear-run-session-scoping';
import { assertCopilotLinearAccount, closeCopilotLinearServers, linearServersInReport } from './copilot-linear-run';

const KEY_PLACEHOLDER = 'LOCAL_PLACEHOLDER_NOT_A_KEY';
const profile = (id: string, label: string, accountKind: 'personal' | 'enterprise'): CopilotAccountProfile => ({
  id, label, accountKind, expectedLogin: label, host: 'github.com', scopePolicy: 'default-eligible',
  automationPolicy: 'allow-routed', isDefault: false, createdAt: 1, updatedAt: 1,
});
const PERSONAL = profile('legacy', 'Existing Copilot account', 'personal');
const WORK = profile('work', 'WORK SEAT', 'enterprise');
const route = (profileId: string): ResolvedCopilotAccountRoute => ({ profileId, source: 'default', executionNodeId: 'local' });

const SERVERS = {
  linear: { command: 'node', args: ['server.js'], source: 'workspace', enabled: true },
  tracker: { command: 'node', args: ['tracker.js'], env: { LINEAR_API_KEY: KEY_PLACEHOLDER }, source: 'user' },
  hosted: { type: 'http', url: 'https://mcp.linear.app/sse', source: 'plugin', sourcePlugin: 'tickets', enabled: true },
  'github-mcp-server': { type: 'http', url: 'https://api.individual.githubcopilot.com/mcp/readonly', source: 'builtin', enabled: true },
};
/** Copilot's report: each server named with `--disable-mcp-server` is shown switched off, the rest as configured. */
const reportFor = (servers: Record<string, object>, ignore: readonly string[] = []) => (args: string[]): string => {
  const disabled = new Set(args.flatMap((arg, index) => (args[index - 1] === '--disable-mcp-server' ? [arg] : [])));
  return JSON.stringify({
    mcpServers: Object.fromEntries(Object.entries(servers).map(([name, entry]) => [
      name, disabled.has(name) && !ignore.includes(name) ? { ...entry, enabled: false } : entry,
    ])),
  });
};

describe('assertCopilotLinearAccount', () => {
  it('lets a personal account through', () => {
    expect(() => assertCopilotLinearAccount(route('legacy'), [PERSONAL, WORK])).not.toThrow();
  });

  it('refuses a work account, naming it', () => {
    expect(() => assertCopilotLinearAccount(route('work'), [PERSONAL, WORK]))
      .toThrow('Copilot can only work on a Linear ticket with a personal Copilot account, and this session would use "WORK SEAT", a work account.');
  });

  it('refuses an account Harness has no record of', () => {
    expect(() => assertCopilotLinearAccount(route('legacy'), [])).toThrow(/would use "legacy", which Harness has no record of/);
  });
});

describe('linearServersInReport', () => {
  it('finds servers that reach Linear by name, environment or address, and reads whether each is on', () => {
    const found = linearServersInReport(JSON.stringify({
      mcpServers: { ...SERVERS, off: { command: 'linear-mcp', enabled: false } },
    }));
    expect([...found]).toEqual([['linear', true], ['tracker', true], ['hosted', true], ['off', false]]);
  });

  it.each(['', 'not json', '{"servers":[]}', '{"mcpServers":[]}'])('refuses a report it cannot read (%j)', (stdout) => {
    expect(() => linearServersInReport(stdout)).toThrow(/couldn't read which tool servers Copilot loads/);
  });
});

describe('closeCopilotLinearServers', () => {
  const launch = getDefaultCopilotCliLaunch();
  const params = (args: string[]) => ({
    args, launch, homeDir: '/profiles/legacy', workingDirectory: '/repo',
    env: { COPILOT_HOME: '/profiles/legacy', GH_TOKEN: KEY_PLACEHOLDER }, envRemove: ['GH_TOKEN'],
  });

  beforeEach(() => {
    mocks.list.mockReset();
    mocks.calls.length = 0;
  });

  it('switches every Linear server off, checking with Copilot in the session\'s folder and account', async () => {
    mocks.list.mockImplementation(reportFor(SERVERS));
    const args = ['--acp', '--config-dir', '/profiles/legacy'];
    await closeCopilotLinearServers(params(args));
    expect(args).toEqual([
      '--acp', '--config-dir', '/profiles/legacy',
      '--disable-mcp-server', 'linear', '--disable-mcp-server', 'tracker', '--disable-mcp-server', 'hosted',
    ]);
    expect(mocks.calls).toHaveLength(2);
    for (const { args: listArgs, options } of mocks.calls) {
      expect(listArgs.slice(-3)).toEqual(['mcp', 'list', '--json']);
      expect(listArgs).toEqual(expect.arrayContaining(['--config-dir', '/profiles/legacy']));
      expect(options.cwd).toBe('/repo');
      expect(options.env?.['COPILOT_HOME']).toBe('/profiles/legacy');
      expect(options.env).not.toHaveProperty('GH_TOKEN');
    }
    expect(mocks.calls[1].args).toEqual(expect.arrayContaining(['--disable-mcp-server', 'hosted']));
  });

  it('replaces the switches of an earlier start, so a server removed since is not named again', async () => {
    mocks.list.mockImplementation(reportFor({ hosted: SERVERS.hosted }));
    const args = ['--acp', '--disable-mcp-server', 'linear', '--disable-mcp-server', 'tracker'];
    await closeCopilotLinearServers(params(args));
    expect(args).toEqual(['--acp', '--disable-mcp-server', 'hosted']);
  });

  it('leaves the arguments alone and reads once when no server reaches Linear', async () => {
    mocks.list.mockImplementation(reportFor({ 'github-mcp-server': SERVERS['github-mcp-server'] }));
    const args = ['--acp'];
    await closeCopilotLinearServers(params(args));
    expect(args).toEqual(['--acp']);
    expect(mocks.calls).toHaveLength(1);
  });

  it('refuses when Copilot still loads a Linear server after the switch, naming it', async () => {
    mocks.list.mockImplementation(reportFor(SERVERS, ['hosted']));
    const args = ['--acp'];
    await expect(closeCopilotLinearServers(params(args)))
      .rejects.toThrow("it would still load the tool server hosted, which reaches Linear.");
    expect(args).toEqual(['--acp']);
  });

  it('refuses when Copilot\'s list cannot be read', async () => {
    mocks.list.mockReturnValue(null);
    await expect(closeCopilotLinearServers(params(['--acp']))).rejects.toThrow(/couldn't read which tool servers/);
  });

  it('never puts a server\'s settings in the refusal', async () => {
    mocks.list.mockImplementation(reportFor(SERVERS, ['tracker']));
    await expect(closeCopilotLinearServers(params(['--acp']))).rejects.not.toThrow(KEY_PLACEHOLDER);
  });
});

describe('a Copilot session working on a Linear ticket', () => {
  type CopilotAcpConfig = { args: string[]; prepareSpawn?: () => Promise<() => void> };
  const configOf = (adapter: unknown) => (adapter as { acpConfig: CopilotAcpConfig }).acpConfig;

  beforeEach(() => {
    _resetLinearRunScopingForTesting();
    mocks.list.mockReset();
    mocks.calls.length = 0;
    mocks.profiles = [PERSONAL, WORK];
  });
  afterEach(() => _resetLinearRunScopingForTesting());

  it('refuses a work account before anything starts', () => {
    setInstanceLinearRun('ticket', true);
    expect(() => createCopilotAdapter({ instanceId: 'ticket', workingDirectory: '/tmp', copilotAccountRoute: route('work') }))
      .toThrow(/personal Copilot account.*"WORK SEAT", a work account/);
  });

  it('starts on a personal account with each Linear server switched off', async () => {
    setInstanceLinearRun('ticket', true);
    mocks.list.mockImplementation(reportFor(SERVERS));
    const config = configOf(createCopilotAdapter({ instanceId: 'ticket', workingDirectory: '/tmp', ephemeral: false, copilotAccountRoute: route('legacy') }));
    await config.prepareSpawn!();
    expect(config.args).toEqual(expect.arrayContaining(['--disable-mcp-server', 'linear', '--disable-mcp-server', 'tracker', '--disable-mcp-server', 'hosted']));
  });

  it('leaves another session alone, whatever its account', async () => {
    setInstanceLinearRun('ticket', true);
    const config = configOf(createCopilotAdapter({ instanceId: 'ordinary', workingDirectory: '/tmp', ephemeral: false, copilotAccountRoute: route('work') }));
    await config.prepareSpawn!();
    expect(config.args).not.toContain('--disable-mcp-server');
    expect(mocks.list).not.toHaveBeenCalled();
  });
});
