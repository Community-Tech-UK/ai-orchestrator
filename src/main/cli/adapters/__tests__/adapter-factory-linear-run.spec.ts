import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCliAdapter } from '../adapter-factory';
import {
  _resetLinearRunScopingForTesting,
  setInstanceLinearRun,
} from '../../../instance/lifecycle/linear-run-session-scoping';

const dirs: string[] = [];
const claudeProfileWithLinearServer = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'aio-linear-run-profile-'));
  dirs.push(dir);
  writeFileSync(join(dir, '.claude.json'), JSON.stringify({ mcpServers: { linear: { url: 'https://mcp.linear.app/mcp' } } }));
  return dir;
};
const disallowedOf = (adapter: unknown): string[] =>
  (adapter as { spawnOptions: { disallowedTools?: string[] } }).spawnOptions.disallowedTools ?? [];
const codexConfigOf = (adapter: unknown) =>
  (adapter as { cliConfig: { configOverrides?: readonly string[]; dropLinearServers?: boolean } }).cliConfig;

describe('adapter factory - a session working on a Linear ticket', () => {
  beforeEach(() => _resetLinearRunScopingForTesting());
  afterEach(() => {
    _resetLinearRunScopingForTesting();
    vi.unstubAllEnvs();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('denies Claude every Linear server, its own denials kept', () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', claudeProfileWithLinearServer());
    setInstanceLinearRun('ticket', true);
    const adapter = createCliAdapter('claude', { instanceId: 'ticket', workingDirectory: '/tmp', disallowedTools: ['WebFetch'] });
    expect(disallowedOf(adapter)).toEqual(expect.arrayContaining(['WebFetch', 'mcp__claude_ai_Linear', 'mcp__claude-in-chrome', 'mcp__linear']));
  });

  it('leaves another Claude session\'s denials as they were', () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', claudeProfileWithLinearServer());
    setInstanceLinearRun('ticket', true);
    const adapter = createCliAdapter('claude', { instanceId: 'ordinary', workingDirectory: '/tmp', disallowedTools: ['WebFetch'] });
    expect(disallowedOf(adapter)).toEqual(['WebFetch']);
  });

  it('switches Codex\'s app connectors off and drops Linear servers from its configuration', () => {
    setInstanceLinearRun('ticket', true);
    const config = codexConfigOf(createCliAdapter('codex', { instanceId: 'ticket', workingDirectory: '/tmp' }));
    expect(config.configOverrides).toContain('features.apps=false');
    expect(config.dropLinearServers).toBe(true);
  });

  it('refuses a Codex session whose project configuration adds a Linear server, and only that session', () => {
    const project = mkdtempSync(join(tmpdir(), 'aio-linear-run-project-'));
    dirs.push(project);
    mkdirSync(join(project, '.codex'));
    writeFileSync(join(project, '.codex', 'config.toml'), '[mcp_servers.tracker]\nurl = "https://mcp.linear.app/sse"\n');
    setInstanceLinearRun('ticket', true);
    expect(() => createCliAdapter('codex', { instanceId: 'ticket', workingDirectory: project }))
      .toThrow(/adds a Linear tool server or plugin Harness can't take away/);
    expect(() => createCliAdapter('codex', { instanceId: 'ordinary', workingDirectory: project })).not.toThrow();
  });

  it('leaves another Codex session\'s app connectors and servers alone', () => {
    setInstanceLinearRun('ticket', true);
    const config = codexConfigOf(createCliAdapter('codex', { instanceId: 'ordinary', workingDirectory: '/tmp' }));
    expect(config.configOverrides ?? []).not.toContain('features.apps=false');
    expect(config.dropLinearServers).toBeUndefined();
  });

  it('lets an OpenCode session start, its servers switched off when it spawns (`opencode-linear-run.spec.ts`)', () => {
    setInstanceLinearRun('ticket', true);
    expect(() => createCliAdapter('opencode', { instanceId: 'ticket', workingDirectory: '/tmp' })).not.toThrow();
  });

  it('lets a Grok session start, its servers checked before each prompt (`grok-linear-run.spec.ts`)', () => {
    setInstanceLinearRun('ticket', true);
    expect(() => createCliAdapter('grok', { instanceId: 'ticket', workingDirectory: '/tmp' })).not.toThrow();
  });

  // Copilot: `copilot/copilot-linear-run.spec.ts` (personal accounts only, each Linear server switched off).
  it.each([
    ['gemini', 'Gemini'],
    ['antigravity', 'Antigravity'],
    ['cursor', 'Cursor'],
  ] as const)('refuses %s with the plain reason', (cliType, name) => {
    setInstanceLinearRun('ticket', true);
    expect(() => createCliAdapter(cliType, { instanceId: 'ticket', workingDirectory: '/tmp' }))
      .toThrow(new RegExp(`^[^:]*${name}[^:]* can't be used for Linear tickets: Harness can't take Linear's tools away from its sessions\\.$`));
  });

  it('refuses a local model', () => {
    setInstanceLinearRun('ticket', true);
    expect(() => createCliAdapter('claude', {
      instanceId: 'ticket', workingDirectory: '/tmp',
      modelRuntimeTarget: { kind: 'local-model', source: 'this-device', endpointProvider: 'ollama', endpointId: 'e', modelId: 'm', selectorId: 's' },
    } as never)).toThrow(/can't be used for Linear tickets/);
  });

  it('keeps every provider but Claude off other computers, where Harness does not build the configuration', () => {
    setInstanceLinearRun('ticket', true);
    expect(() => createCliAdapter('codex', { instanceId: 'ticket', workingDirectory: '/tmp' }, { type: 'remote', nodeId: 'worker' }))
      .toThrow('This session works on a Linear ticket, so it can only run on this Mac');
  });

  it('lets Claude run on another computer only when that worker takes Linear\'s tools away itself', () => {
    // No such worker is registered here, so the worker is out of date as far as this app can tell (the worker-side
    // behaviour is in adapter-factory-remote-linear-run.spec.ts).
    setInstanceLinearRun('ticket', true);
    expect(() => createCliAdapter('claude', { instanceId: 'ticket', workingDirectory: '/tmp' }, { type: 'remote', nodeId: 'worker' }))
      .toThrow("can't take Linear's tools away from a Claude session on it");
  });
});
