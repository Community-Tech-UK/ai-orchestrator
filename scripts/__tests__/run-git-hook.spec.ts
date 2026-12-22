import { describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { getHookCommands, runHook } = require('../run-git-hook.js') as {
  getHookCommands: (hookName: string) => Array<{ command: string; args: string[] }>;
  runHook: (
    hookName: string,
    options: {
      spawnSync?: (command: string, args: string[]) => { status: number | null; signal?: NodeJS.Signals | null; stdout?: string };
      env?: NodeJS.ProcessEnv;
      cwd?: string;
    },
  ) => number;
};

const TIGHTEN = { command: 'npm', args: ['run', 'tighten:records', '--', '--stage'] };
const withoutTighten = (commands: { command: string; args: string[] }[]) => commands.filter(call => call.args[1] !== 'tighten:records');

describe('run-git-hook', () => {
  it('pre-commit lints fast, regenerates generated artifacts, tightens the records, stages them, and runs changed-file tests', () => {
    expect(getHookCommands('pre-commit')).toEqual([
      { command: 'npm', args: ['run', 'lint:fast'] },
      { command: 'npm', args: ['run', 'generate:aliases'] },
      { command: 'npm', args: ['run', 'generate:ipc'] },
      { command: 'npm', args: ['run', 'generate:architecture'] },
      { command: 'npm', args: ['run', 'tighten:records', '--', '--stage'] },
      { command: 'npm', args: ['run', 'check:ts-max-loc', '--', '--warn'] },
      {
        command: 'git',
        args: [
          'add',
          'src/main/register-aliases.ts',
          'src/preload/generated/channels.ts',
          'docs/generated/architecture-inventory.json',
        ],
      },
      { command: 'npm', args: ['run', 'test:staged'] },
    ]);
  });

  it('pre-push mirrors the CI quality gates (full test suite stays a CI gate)', () => {
    expect(getHookCommands('pre-push')).toEqual([
      { command: 'npm', args: ['run', 'lint:fast'] },
      { command: 'npm', args: ['run', 'verify:exports'] },
      { command: 'npm', args: ['run', 'check:provider-parity'] },
      { command: 'npm', args: ['run', 'check:ui-hints', '--', '--warn'] },
      { command: 'npm', args: ['run', 'verify:ipc'] },
      { command: 'npm', args: ['run', 'check:contracts'] },
      { command: 'npm', args: ['run', 'check:ts-max-loc', '--', '--warn'] },
      { command: 'npm', args: ['run', 'verify:architecture'] },
      { command: 'node', args: ['scripts/remote-checks/checks.js', '--set', 'push'] },
    ]);
  });

  it('refuses a push from a Plan Queue session before running any check, and leaves commits and people alone', () => {
    const calls: string[] = [];
    const spawnSync = (command: string) => { calls.push(command); return { status: 0 }; };
    expect(runHook('pre-push', { spawnSync, env: { AIO_QUEUE_SESSION: '1' } } as never)).toBe(1);
    expect(calls).toEqual([]);
    expect(runHook('pre-commit', { spawnSync, env: { AIO_QUEUE_SESSION: '1' } } as never)).toBe(0);
    calls.length = 0;
    expect(runHook('pre-push', { spawnSync, env: {} } as never)).toBe(0);
    expect(calls.length).toBeGreaterThan(0);
  });

  it('runs hook commands in order and returns zero when all commands pass', () => {
    const calls: Array<{ command: string; args: string[] }> = [];
    const status = runHook('pre-push', {
      env: {},
      spawnSync: (command, args) => {
        calls.push({ command, args });
        return { status: 0 };
      },
    });

    expect(status).toBe(0);
    expect(calls).toEqual(getHookCommands('pre-push'));
  });

  it('stops at the first failing hook command', () => {
    const calls: Array<{ command: string; args: string[] }> = [];
    const status = runHook('pre-push', {
      env: {},
      spawnSync: (command, args) => {
        calls.push({ command, args });
        return { status: calls.length === 2 ? 1 : 0 };
      },
    });

    expect(status).toBe(1);
    expect(calls).toEqual(getHookCommands('pre-push').slice(0, 2));
  });

  it('skips only related tests after confirming the frozen staged tree', () => {
    const tree = 'a'.repeat(40);
    const calls: Array<{ command: string; args: string[] }> = [];
    expect(runHook('pre-commit', { env: { AIO_PLAN_QUEUE_TESTS_COVERED: '1', AIO_PLAN_QUEUE_TESTS_COVERED_TREE: tree },
      spawnSync: (command, args) => { calls.push({ command, args }); return { status: 0, stdout: `${tree}\n` }; },
    })).toBe(0);
    expect(calls.filter(call => call.args[0] !== 'write-tree'))
      .toEqual(withoutTighten(getHookCommands('pre-commit')).filter(call => call.args[1] !== 'test:staged'));
    expect(calls.at(-1)).toEqual({ command: 'git', args: ['write-tree'] });
  });

  it.each(['missing', 'changed', 'failed'] as const)('runs related tests when the staged-tree proof is %s', proof => {
    const tree = 'a'.repeat(40);
    const calls: Array<{ command: string; args: string[] }> = [];
    expect(runHook('pre-commit', { env: { AIO_PLAN_QUEUE_TESTS_COVERED: '1',
      ...(proof === 'missing' ? {} : { AIO_PLAN_QUEUE_TESTS_COVERED_TREE: tree }) },
      spawnSync: (command, args) => { calls.push({ command, args });
        if (args[0] === 'write-tree') return { status: proof === 'failed' ? 1 : 0, stdout: `${'b'.repeat(40)}\n` };
        // A different staged tree: git reports code differences outside the regenerated documentation.
        return args[0] === 'diff-tree' ? { status: 1 } : { status: 0 }; },
    })).toBe(0);
    expect(calls.filter(call => call.args[0] !== 'write-tree' && call.args[0] !== 'diff-tree')).toEqual(withoutTighten(getHookCommands('pre-commit')));
  });

  // The architecture list is documentation no test reads, and workers' own commits skip the hook, so nearly every landing
  // rebuilds it. A fresher copy must not cost the skip; a regenerated code file must.
  it.each(['nothing', 'code', 'documentation'] as const)('rechecks the real staged tree after generators (regenerated: %s)', regenerated => {
    const changed = regenerated === 'code';
    const root = mkdtempSync(join(tmpdir(), 'queue-hook-proof-'));
    try {
      const git = (args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      git(['init', '-q']);
      const bin = join(root, '.git', 'bin'); mkdirSync(bin);
      const calls = join(root, '.git', 'npm-calls');
      const npm = join(bin, 'npm');
      writeFileSync(npm, '#!/bin/sh\nprintf "%s\\n" "$*" >> "$HOOK_CALLS"\n'
        + 'if [ "$2" = "generate:aliases" ] && [ "$REGENERATED" = "code" ]; then echo changed >> src/main/register-aliases.ts; fi\n'
        + 'if [ "$2" = "generate:architecture" ] && [ "$REGENERATED" = "documentation" ]; then echo changed >> docs/generated/architecture-inventory.json; fi\n');
      chmodSync(npm, 0o755);
      for (const file of ['src/main/register-aliases.ts', 'src/preload/generated/channels.ts', 'docs/generated/architecture-inventory.json']) {
        mkdirSync(join(root, file, '..'), { recursive: true }); writeFileSync(join(root, file), 'original\n');
      }
      git(['add', '.']);
      const tree = git(['write-tree']);
      const runner = join(root, '.git', 'run-git-hook.js');
      writeFileSync(runner, readFileSync(require.resolve('../run-git-hook.js')));
      writeFileSync(join(root, '.git', 'generated-artifacts.json'), readFileSync(require.resolve('../generated-artifacts.json')));
      writeFileSync(join(root, '.git', 'record-files.json'), readFileSync(require.resolve('../record-files.json')));
      execFileSync(process.execPath, [runner, 'pre-commit'], { cwd: root, env: {
        ...process.env, PATH: `${bin}:${process.env['PATH'] ?? ''}`, HOOK_CALLS: calls, REGENERATED: regenerated,
        AIO_PLAN_QUEUE_TESTS_COVERED: '1', AIO_PLAN_QUEUE_TESTS_COVERED_TREE: tree,
      }, stdio: ['ignore', 'pipe', 'pipe'] });
      const commands = readFileSync(calls, 'utf8').trim().split('\n');
      expect(commands).toEqual(withoutTighten(getHookCommands('pre-commit')).filter(call => call.command === 'npm'
        && (changed || call.args[1] !== 'test:staged')).map(call => call.args.join(' ')));
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('runs the tighten command only for the Plan Queue landing, between the generators and the git add', () => {
    const run = (env: NodeJS.ProcessEnv) => {
      const calls: { command: string; args: string[] }[] = [];
      expect(runHook('pre-commit', { env, spawnSync: (command, args) => { calls.push({ command, args }); return { status: 0 }; } })).toBe(0);
      return calls;
    };
    expect(run({})).toEqual(withoutTighten(getHookCommands('pre-commit')));
    expect(run({ AIO_PLAN_QUEUE_LANDING: '0' })).toEqual(withoutTighten(getHookCommands('pre-commit')));
    const calls = run({ AIO_PLAN_QUEUE_LANDING: '1' });
    expect(calls).toEqual(getHookCommands('pre-commit'));
    const names = calls.map(call => call.args.join(' '));
    expect(names.indexOf('run generate:architecture')).toBeLessThan(names.indexOf(TIGHTEN.args.join(' ')));
    expect(names.indexOf(TIGHTEN.args.join(' '))).toBeLessThan(names.findIndex(name => name.startsWith('add ')));
  });

  it.each([
    ['exits non-zero', { status: 3 }, 'exited with status 3'],
    ['cannot start', { status: null, error: new Error('spawn npm ENOENT') }, 'spawn npm ENOENT'],
    ['is killed', { status: null, signal: 'SIGKILL' }, 'received SIGKILL'],
    ['throws', 'throw', 'boom'],
  ] as const)('a tighten command that %s prints "Records not tightened" and the hook still passes', (_name, outcome, text) => {
    const calls: string[] = [];
    const messages: string[] = [];
    const error = vi.spyOn(console, 'error').mockImplementation((message: string) => { messages.push(String(message)); });
    try {
      expect(runHook('pre-commit', { env: { AIO_PLAN_QUEUE_LANDING: '1' }, spawnSync: (command, args) => {
        calls.push(args.join(' '));
        if (args[1] !== 'tighten:records') return { status: 0 };
        if (outcome === 'throw') throw new Error('boom');
        return outcome as never;
      } })).toBe(0);
    } finally { error.mockRestore(); }
    expect(messages.filter(message => message.startsWith('Records not tightened: '))).toHaveLength(1);
    expect(messages.join('\n')).toContain(text);
    // It went on to the commands after it, up to the related tests.
    expect(calls.at(-1)).toBe('run test:staged');
  });

  // `stagedCodeMatches` is not exported, so this drives `runHook` against real git, as the spec above does.
  it.each(['record files only', 'a source file as well'] as const)('related tests after a landing lowered the records: %s', which => {
    const root = mkdtempSync(join(tmpdir(), 'queue-hook-records-'));
    try {
      const git = (args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      git(['init', '-q']);
      const bin = join(root, '.git', 'bin'); mkdirSync(bin);
      const calls = join(root, '.git', 'npm-calls');
      const npm = join(bin, 'npm');
      // The fake tighten command lowers the two record files, as the real one does, and stages them.
      writeFileSync(npm, '#!/bin/sh\nprintf "%s\\n" "$*" >> "$HOOK_CALLS"\n'
        + 'if [ "$2" = "tighten:records" ]; then echo lowered >> scripts/visible-error-baseline.json; echo lowered >> scripts/ui-hints/baseline/features.json; '
        + 'if [ "$SOURCE" = "yes" ]; then echo changed >> src/main/example.ts; fi; git add scripts src; fi\n');
      chmodSync(npm, 0o755);
      for (const file of ['src/main/register-aliases.ts', 'src/preload/generated/channels.ts', 'docs/generated/architecture-inventory.json',
        'scripts/visible-error-baseline.json', 'scripts/ui-hints/baseline/features.json', 'src/main/example.ts']) {
        mkdirSync(join(root, file, '..'), { recursive: true }); writeFileSync(join(root, file), 'original\n');
      }
      git(['add', '.']);
      const tree = git(['write-tree']);
      const runner = join(root, '.git', 'run-git-hook.js');
      writeFileSync(runner, readFileSync(require.resolve('../run-git-hook.js')));
      for (const name of ['generated-artifacts.json', 'record-files.json']) writeFileSync(join(root, '.git', name), readFileSync(require.resolve(`../${name}`)));
      execFileSync(process.execPath, [runner, 'pre-commit'], { cwd: root, env: {
        ...process.env, PATH: `${bin}:${process.env['PATH'] ?? ''}`, HOOK_CALLS: calls, SOURCE: which === 'record files only' ? 'no' : 'yes',
        AIO_PLAN_QUEUE_LANDING: '1', AIO_PLAN_QUEUE_TESTS_COVERED: '1', AIO_PLAN_QUEUE_TESTS_COVERED_TREE: tree,
      }, stdio: ['ignore', 'pipe', 'pipe'] });
      const commands = readFileSync(calls, 'utf8').trim().split('\n');
      expect(commands).toContain('run tighten:records -- --stage');
      expect(commands.includes('run test:staged')).toBe(which === 'a source file as well');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('rejects unknown hook names', () => {
    expect(() => getHookCommands('post-merge')).toThrow('Unknown git hook: post-merge');
  });
});
