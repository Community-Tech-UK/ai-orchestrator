import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UnifiedSpawnOptions } from './adapter-factory.types';

const spawnMock = vi.hoisted(() => vi.fn());
vi.mock('child_process', async (original) => ({ ...(await original<typeof import('child_process')>()), spawn: spawnMock }));
vi.mock('../../sandbox/signal-fence', async (original) => ({
  ...(await original<typeof import('../../sandbox/signal-fence')>()), isSignalFenceAvailable: () => true,
}));

import { SIGNAL_FENCE_EXEC } from '../../sandbox/signal-fence';
import { createCliAdapter } from './adapter-factory';
import type { BaseCliAdapter } from './base-cli-adapter';

interface Spawnable { spawnProcess(args: string[]): unknown; buildArgs(message: { role: 'user'; content: string }): string[] }

/**
 * macOS refuses a sandbox inside a sandbox. Codex puts its own round each command unless it has full access, so
 * inside the signal fence every command a Codex reviewer ran exited 71 (found 28 December 2026).
 */
describe('reviewers and the signal fence', () => {
  afterEach(() => { spawnMock.mockReset(); });

  function spawnOf(cliType: 'codex' | 'antigravity' | 'claude', options: Partial<UnifiedSpawnOptions>): { fenced: boolean; args: string[]; wanted: boolean } {
    spawnMock.mockReturnValue(Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), pid: 4242 }));
    const adapter = createCliAdapter(cliType, { instanceId: 'reviewed', workingDirectory: tmpdir(), ...options });
    const args = (adapter as unknown as Spawnable).buildArgs({ role: 'user', content: 'Review this.' });
    (adapter as unknown as Spawnable).spawnProcess(args);
    return { fenced: spawnMock.mock.lastCall?.[0] === SIGNAL_FENCE_EXEC, args, wanted: (adapter as BaseCliAdapter).isSignalFenceWanted() };
  }

  it('starts a Codex reviewer outside the fence, with both ways for a command to skip its sandbox shut', () => {
    const { fenced, args, wanted } = spawnOf('codex', { sessionKind: 'review', yoloMode: false });
    expect(fenced).toBe(false);
    expect(args[args.indexOf('--sandbox') + 1]).toBe('read-only');
    expect(args).toContain('--ignore-rules');
    // The user's own settings may let Codex ask to run a command unsandboxed, and a second model say yes.
    expect(args[args.indexOf('approval_policy="never"') - 1]).toBe('-c');
    // The long-lived app-server has no such option, so it asks for the fence whatever the session is.
    expect(wanted).toBe(true);
  });

  it.each([
    ['chat', { sessionKind: 'chat', yoloMode: false }],
    ['session with no kind', { yoloMode: false }],
    ['reviewer with full access', { sessionKind: 'review', yoloMode: true }],
  ] as const)('keeps the fence and the rules for a Codex %s', (_name, options) => {
    const { fenced, args } = spawnOf('codex', options);
    expect(fenced).toBe(true);
    expect(args).not.toContain('--ignore-rules');
    expect(args).not.toContain('approval_policy="never"');
  });

  // agy lets its own second model approve a command outside its sandbox (136 in 15 reviews), so only the fence holds it.
  it.each([true, false, undefined])('keeps the fence for an Antigravity reviewer with yoloMode %s', (yoloMode) => {
    expect(spawnOf('antigravity', { sessionKind: 'review', yoloMode }).fenced).toBe(true);
  });

  it('keeps the fence for a Claude reviewer, which has no sandbox of its own', () => {
    expect(spawnOf('claude', { sessionKind: 'review', yoloMode: false, readOnlyReview: true }).fenced).toBe(true);
  });
});
