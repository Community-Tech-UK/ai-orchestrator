import { mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSetupTokenSpawner, findClaudeExecutable } from './worker-claude-setup-token-process';

const dirs: string[] = [];
afterEach(() => { dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })); });

describe('claude setup-token process', () => {
  it('runs the program with the account\'s own home and none of the ambient sign-in variables', () => {
    const home = mkdtempSync(join(tmpdir(), 'aio-claude-token-'));
    dirs.push(home);
    const spawnPty = vi.fn(() => ({ onData: vi.fn(), onExit: vi.fn(), write: vi.fn(), kill: vi.fn(), resize: vi.fn(), pid: 1 }));
    const spawn = createSetupTokenSpawner({
      spawnPty: () => spawnPty, findClaude: () => '/opt/claude', homeFor: () => home,
      baseEnv: () => ({ PATH: '/usr/bin', ANTHROPIC_API_KEY: 'x', CLAUDE_CODE_OAUTH_TOKEN: 'y', CLAUDE_CONFIG_DIR: '/ambient', CLAUDECODE: '1' }),
    });
    spawn('max-a-1a2b');
    expect(spawnPty).toHaveBeenCalledOnce();
    const [file, args, options] = spawnPty.mock.calls[0] as unknown as [string, string[], { env: Record<string, string>; cols: number }];
    expect(file).toBe('/opt/claude');
    expect(args).toEqual(['setup-token']);
    expect(options.env['CLAUDE_CONFIG_DIR']).toBe(home);
    expect(Object.keys(options.env)).not.toEqual(expect.arrayContaining(['ANTHROPIC_API_KEY']));
    expect(options.env['CLAUDE_CODE_OAUTH_TOKEN']).toBeUndefined();
    expect(options.env['CLAUDECODE']).toBeUndefined();
    expect(options.cols).toBeGreaterThanOrEqual(500);
  });

  it('reports a missing claude program as a fixed code', () => {
    expect(() => createSetupTokenSpawner({ findClaude: () => null })('max-a-1a2b')).toThrow('executable_unavailable');
  });

  it('finds an executable claude on the path, and nothing for a folder or a missing program', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aio-claude-bin-'));
    dirs.push(dir);
    expect(findClaudeExecutable({ PATH: dir }, 'linux', '')).toBeNull();
    const file = join(dir, 'claude');
    writeFileSync(file, '#!/bin/sh\n');
    chmodSync(file, 0o755);
    expect(findClaudeExecutable({ PATH: dir }, 'linux', '')).toBe(file);
  });
});
