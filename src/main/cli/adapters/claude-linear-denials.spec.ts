import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { claudeLinearDenyRules, claudeServerDenyRule } from './claude-linear-denials';

const ALWAYS = ['mcp__claude_ai_Linear', 'mcp__claude-in-chrome'];

describe('claudeServerDenyRule', () => {
  it('uses Claude\'s tool-name prefix for the server', () => {
    expect(claudeServerDenyRule('claude.ai Linear')).toBe('mcp__claude_ai_Linear');
    expect(claudeServerDenyRule('plugin:linear:linear')).toBe('mcp__plugin_linear_linear');
    expect(claudeServerDenyRule('my-linear_2')).toBe('mcp__my-linear_2');
  });
});

describe('claudeLinearDenyRules', () => {
  const roots: string[] = [];
  const root = () => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-linear-denials-'));
    roots.push(dir);
    return dir;
  };
  const writeJson = (path: string, value: unknown) => {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, JSON.stringify(value));
  };
  afterEach(() => {
    for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('denies the claude.ai Linear connector and Claude in Chrome even with no configuration at all', () => {
    expect(claudeLinearDenyRules({ homeDir: root(), workingDirectory: '/nowhere' })).toEqual(ALWAYS);
  });

  it('denies Linear servers from the profile, the project and plugins, and nothing else', () => {
    const base = root();
    const profile = join(base, 'profile');
    const project = join(base, 'project');
    const plugin = join(base, 'plugin-install');
    const manifestPlugin = join(base, 'manifest-plugin');
    writeJson(join(profile, '.claude.json'), {
      mcpServers: {
        linear: { type: 'http', url: 'https://mcp.linear.app/mcp' },
        tracker: { command: 'npx', args: ['mcp-remote', 'https://mcp.linear.app/sse'] },
        github: { type: 'http', url: 'https://api.githubcopilot.com/mcp/' },
      },
      projects: {
        [project]: { mcpServers: { 'team linear': { command: 'bridge' }, db: { command: 'postgres-mcp' } } },
        '/another/project': { mcpServers: { 'other-linear': { command: 'x' } } },
      },
    });
    writeJson(join(project, '.mcp.json'), { mcpServers: { 'linear-local': { url: 'https://mcp.linear.app/mcp' }, docs: { url: 'https://docs.example.com' } } });
    writeJson(join(profile, 'plugins', 'installed_plugins.json'), {
      version: 2,
      plugins: {
        'linear@claude-plugins-official': [{ scope: 'user', installPath: plugin }],
        'stripe@claude-plugins-official': [{ scope: 'user', installPath: join(base, 'stripe') }],
        'tickets@market': [{ scope: 'user', installPath: manifestPlugin }],
      },
    });
    writeJson(join(plugin, '.mcp.json'), { linear: { type: 'sse', url: 'https://mcp.linear.app/sse' } });
    writeJson(join(base, 'stripe', '.mcp.json'), { mcpServers: { stripe: { url: 'https://mcp.stripe.com' } } });
    writeJson(join(manifestPlugin, '.claude-plugin', 'plugin.json'), { name: 'tickets', mcpServers: { work: { url: 'https://mcp.linear.app/mcp' } } });

    expect(claudeLinearDenyRules({ configDir: profile, homeDir: join(base, 'unused-home'), workingDirectory: project }).sort()).toEqual([
      ...ALWAYS,
      'mcp__linear',
      'mcp__tracker',
      'mcp__team_linear',
      'mcp__linear-local',
      'mcp__plugin_linear_linear',
      'mcp__plugin_tickets_work',
    ].sort());
  });

  it('reads ~/.claude.json and ~/.claude/plugins when the session has no profile folder', () => {
    const home = root();
    writeJson(join(home, '.claude.json'), { mcpServers: { Linear: { url: 'https://mcp.linear.app/mcp' } } });
    writeJson(join(home, '.claude', 'plugins', 'installed_plugins.json'), { plugins: { 'lin@m': [{ installPath: join(home, 'p') }] } });
    writeJson(join(home, 'p', '.mcp.json'), { mcpServers: { s: { url: 'https://mcp.linear.app/sse' } } });
    expect(claudeLinearDenyRules({ homeDir: home }).sort()).toEqual([...ALWAYS, 'mcp__Linear', 'mcp__plugin_lin_s'].sort());
  });

  it('ignores unreadable or oddly shaped files', () => {
    const home = root();
    writeFileSync(join(home, '.claude.json'), '{ not json');
    writeJson(join(home, '.claude', 'plugins', 'installed_plugins.json'), { plugins: { 'x@y': 'not a list', 'z@y': [{ installPath: 42 }] } });
    expect(claudeLinearDenyRules({ homeDir: home, workingDirectory: home })).toEqual(ALWAYS);
  });
});
