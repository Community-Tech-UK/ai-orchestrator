import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCommand } from './exec';
import { runCodexAgent } from './agent-cli';

afterEach(() => vi.restoreAllMocks());

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

describe('owned subprocess descendants', () => {
  it('returns command and agent spawn failures with their errors', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'plan-ex-ab-spawn-error-'));
    const missing = join(dir, 'missing-fixture-command');
    try {
      const command = await runCommand([missing], { timeoutMs: 20_000 });
      expect(command.exitCode).toBeNull();
      expect(command.timedOut).toBe(false);
      expect(command.stderr).toContain('spawn error:');
      const agent = await runCodexAgent({
        prompt: 'inert fixture', cwd: dir, logPath: join(dir, 'agent.log'),
        timeoutMs: 20_000, codexCommand: missing,
      });
      expect(agent.exitCode).toBeNull();
      expect(agent.timedOut).toBe(false);
      expect(agent.error).toContain('spawn error:');
      const empty = await runCodexAgent({
        prompt: 'inert fixture', cwd: dir, logPath: join(dir, 'empty.log'),
        timeoutMs: 20_000, codexCommand: '',
      });
      expect(empty.error).toBe('empty agent command');
      expect(existsSync(join(dir, 'empty.log'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['command', 'timeout', true],
    ['command', 'timeout', false],
    ['command', 'timeout-hard', true],
    ['command', 'success', true],
    ['agent', 'timeout', true],
    ['agent', 'timeout', false],
    ['agent', 'timeout-hard', true],
    ['agent', 'cap', true],
    ['agent', 'monitor', true],
  ] as const)('cleans %s %s descendants (inherited output=%s)', async (kind, reason, inheritOutput) => {
    const dir = mkdtempSync(join(tmpdir(), 'plan-ex-ab-tree-'));
    const marker = join(dir, 'late-work');
    const parentPidPath = join(dir, 'parent.pid');
    const descendantPidPath = join(dir, 'descendant.pid');
    const nativeTimeout = globalThis.setTimeout;
    let deadline: (() => void) | undefined;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
      // Fire the existing production deadline only after the descendant has
      // installed its signal handler. Shorten the existing grace in tests.
      if (delay === 20_000) {
        deadline = () => callback(...args);
        return nativeTimeout(() => undefined, delay);
      }
      return nativeTimeout(callback, delay === 5_000 ? 100 : delay, ...args);
    }) as typeof setTimeout);
    const descendant = [
      `const fs = require('node:fs');`,
      `process.on('SIGTERM', () => {});`,
      `fs.writeFileSync(${JSON.stringify(descendantPidPath)}, String(process.pid));`,
      `setTimeout(() => fs.writeFileSync(${JSON.stringify(marker)}, 'late work'), 600);`,
      `setTimeout(() => process.exit(0), 900);`,
      `process.send('ready');`,
    ].join('\n');
    const events = [
      { type: 'item.completed', item: { type: 'agent_message', text: 'fixture ready' } },
      { type: 'item.completed', item: { id: 'tool', type: 'command_execution', exit_code: 0 } },
      { type: 'item.completed', item: { id: 'over-budget', type: 'reasoning', text: 'next cycle' } },
    ];
    const source = [
      `const fs = require('node:fs');`,
      `fs.writeFileSync(${JSON.stringify(parentPidPath)}, String(process.pid));`,
      `process.on('SIGTERM', () => ${reason === 'timeout-hard' ? '{}' : 'process.exit(0)'});`,
      `const child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(descendant)}],`,
      `  { stdio: ['ignore', ${JSON.stringify(inheritOutput ? 'inherit' : 'ignore')}, ${JSON.stringify(inheritOutput ? 'inherit' : 'ignore')}, 'ipc'] });`,
      `child.once('message', () => {`,
      `  process.stdout.write(${JSON.stringify(JSON.stringify(events[0]) + '\n')}, () => {`,
      reason === 'success' ? `process.exit(0);` : reason === 'cap'
        ? `for (const event of ${JSON.stringify(events.slice(1))}) process.stdout.write(JSON.stringify(event) + '\\n');`
        : '',
      `  });`,
      `});`,
      `setInterval(() => {}, 1000);`,
    ].join('\n');
    let readyAt = 0;
    const ready = (): void => {
      readyAt = Date.now();
      if (reason.startsWith('timeout')) {
        expect(deadline).toBeTypeOf('function');
        deadline!();
      }
    };
    const ownedPids = (): number[] => [parentPidPath, descendantPidPath]
      .filter((path) => existsSync(path)).map((path) => Number(readFileSync(path, 'utf8')));
    try {
      let result;
      if (kind === 'command') {
        result = await runCommand([process.execPath, '-e', source], {
          timeoutMs: 20_000,
          onStdout: (chunk) => { if (chunk.includes('fixture ready')) ready(); },
        });
      } else {
        const script = join(dir, 'fake-codex');
        writeFileSync(script, `#!${process.execPath}\n${source}`, { mode: 0o755 });
        result = await runCodexAgent({
          prompt: 'inert fixture', cwd: dir, logPath: join(dir, 'agent.log'),
          timeoutMs: 20_000, maxTurns: reason === 'cap' ? 1 : 75, codexCommand: script,
          onEvent: (event) => {
            if ((event['item'] as { text?: string } | undefined)?.text === 'fixture ready') ready();
            return reason === 'monitor' ? 'abort' : undefined;
          },
        });
      }
      expect(readyAt).toBeGreaterThan(0);
      expect(Date.now() - readyAt).toBeLessThan(500);
      expect(result.timedOut).toBe(reason.startsWith('timeout'));
      if (kind === 'command') expect(result.exitCode, JSON.stringify(result)).toBe(reason === 'timeout-hard' ? null : 0);
      if ('hitTurnCap' in result) {
        expect(result.hitTurnCap).toBe(reason === 'cap');
        expect(result.finalText).toBe('fixture ready');
        if (reason === 'cap') expect(result.error).toBeUndefined();
        if (reason === 'monitor') expect(result.error).toContain('aborted by caller');
      }
      await vi.waitFor(() => expect(ownedPids().map(alive)).toEqual([false, false]), { timeout: 500, interval: 25 });
      expect(existsSync(marker)).toBe(false);
    } finally {
      // Only the two PIDs written by this fixture are ever probed/signalled.
      for (const pid of ownedPids()) {
        if (alive(pid)) process.kill(pid, 'SIGKILL');
      }
      await vi.waitFor(() => expect(ownedPids().some(alive)).toBe(false), { timeout: 2000, interval: 25 });
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
