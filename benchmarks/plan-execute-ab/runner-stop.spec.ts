import { spawn } from 'child_process';
import { once } from 'events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { delimiter, join, resolve } from 'path';
import { createServer } from 'http';
import type { AddressInfo } from 'net';
import { describe, expect, it, vi } from 'vitest';
import { createFixtureRepo } from './self-test';

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

describe('benchmark CLI stop lifecycle', () => {
  it('aborts a speed probe without starting the next request or recording a gate', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'plan-ex-ab-stop-probe-'));
    let requests = 0;
    const server = createServer(() => { requests += 1; });
    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    const port = (server.address() as AddressInfo).port;
    const configPath = join(dir, 'config.json');
    writeFileSync(configPath, JSON.stringify({ resultsRoot: dir, localArms: [{
      modelKey: 'qwen3.8-flash-next', servedModelName: 'inert-fixture',
      baseUrl: `http://127.0.0.1:${port}`, apiKeyEnv: 'FIXTURE_LOCAL_KEY', apiStyle: 'anthropic',
    }] }));
    const runner = spawn(process.execPath, ['--import', 'tsx', 'benchmarks/plan-execute-ab/runner.ts',
      'speed-gate', '--config', configPath], { cwd: process.cwd(),
      env: { ...process.env, AIO_TEST_SUMMARY: '0', TSX_DISABLE_CACHE: '1' }, stdio: 'ignore' });
    const closed = once(runner, 'close');
    try {
      await vi.waitFor(() => expect(requests).toBe(1), { timeout: 10_000, interval: 25 });
      runner.kill('SIGTERM');
      await vi.waitFor(() => expect(runner.exitCode).toBe(130), { timeout: 5000, interval: 25 });
      await closed;
      expect(requests).toBe(1);
      expect(existsSync(join(dir, 'speed-gate.json'))).toBe(false);
    } finally {
      if (runner.exitCode === null && runner.signalCode === null) runner.kill('SIGKILL');
      await closed;
      server.closeAllConnections();
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['run', 'SIGTERM'], ['run', 'SIGINT'], ['run-restore-stop', 'SIGTERM'], ['plan', 'SIGTERM'],
    ['verify-task', 'SIGTERM'], ['standalone', 'SIGTERM'], ['standalone', 'SIGINT'],
    ['standalone-command', 'SIGTERM'], ['scope', 'SIGTERM'], ['exit', 'SIGTERM'],
  ] as const)('cleans owned work for %s / %s before exiting', async (mode, signal) => {
    const commandMode = mode === 'run-restore-stop' ? 'run' : mode;
    const dir = mkdtempSync(join(tmpdir(), 'plan-ex-ab-stop-'));
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    const fixture = createFixtureRepo(dir);
    const pidPath = join(dir, 'agent.pid');
    const callsPath = join(dir, 'calls');
    const helperPath = join(dir, 'helper.json');
    const helperPidPath = join(dir, 'helper.pid');
    const followPath = join(dir, 'follow-on');
    const resultsRoot = join(dir, 'results');
    const workRoot = join(dir, 'workspaces');
    const logPath = commandMode === 'run' ? join(resultsRoot, 'owned', 'SIG-1-G-run1.agent.log')
      : mode === 'plan' ? join(resultsRoot, 'owned', 'plans', 'SIG-1.planner.log') : join(dir, 'agent.log');
    const fake = [
      `#!${process.execPath}`,
      `const fs = require('node:fs');`,
      `process.on('SIGTERM', () => {`,
      `  console.log(JSON.stringify({ type: 'result', result: 'fixture terminated', total_cost_usd: 1.25 }));`,
      `  process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'fixture terminated' } }) + '\\n', () => process.exit(0));`,
      `});`,
      `process.on('SIGINT', () => process.exit(0));`,
      `fs.appendFileSync(process.env.RUN_CALLS_FILE, 'started\\n');`,
      `fs.writeFileSync(process.env.OWNED_PID_FILE, String(process.pid));`,
      `console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'fixture ready' } }));`,
      `setInterval(() => {}, 1000);`,
    ].join('\n');
    for (const command of ['codex', 'claude']) writeFileSync(join(bin, command), fake, { mode: 0o755 });
    const task = { ...fixture.task, id: 'SIG-1', hiddenTestCommand: mode === 'verify-task'
      ? [process.execPath, join(bin, 'codex')]
      : [process.execPath, '-e', `require('node:fs').writeFileSync(${JSON.stringify(followPath)}, 'scoring started')`],
    };
    const bankPath = join(dir, 'bank.json');
    writeFileSync(bankPath, JSON.stringify({ version: 1,
      repos: [{ id: task.repoId, localPath: fixture.repoPath, stack: 'node', notes: 'inert fixture' }],
      tasks: [task, { ...task, id: 'SIG-2' }],
    }));
    const configPath = join(dir, 'config.json');
    const taskPath = join(dir, 'task.json');
    writeFileSync(taskPath, JSON.stringify(task));
    const helperSource = [
      `const fs = require('node:fs'); let live = false;`,
      `try { process.kill(Number(fs.readFileSync(${JSON.stringify(pidPath)}, 'utf8')), 0); live = true; } catch (error) { if (error.code !== 'ESRCH') throw error; }`,
      `fs.writeFileSync(${JSON.stringify(helperPath)}, JSON.stringify({ agentAlive: live, terminalLogged: fs.readFileSync(${JSON.stringify(logPath)}, 'utf8').includes('fixture terminated') }));`,
      mode === 'run-restore-stop' ? `process.on('SIGTERM', () => process.exit(0)); fs.writeFileSync(${JSON.stringify(helperPidPath)}, String(process.pid)); setInterval(() => {}, 1000);` : '',
    ].join('\n');
    writeFileSync(configPath, JSON.stringify({
      repoPaths: { [task.repoId]: fixture.repoPath }, resultsRoot, workRoot, bankPath,
      localArms: [], wallClockMinutes: 1, turnCap: 2,
      modelControl: { remoteArgv: [process.execPath, '-e', helperSource, '{cmd}'],
        loadCommands: {}, unloadCommands: {}, helperReloadCommand: 'fixture-restore-only' },
    }));
    const agentRequest = `{ prompt:'inert fixture', cwd:${JSON.stringify(dir)}, logPath:${JSON.stringify(logPath)}, timeoutMs:60000, codexCommand:${JSON.stringify(join(bin, 'codex'))}, ${mode === 'exit' ? 'onEvent: () => { process.exit(17); }' : ''} }`;
    const followCommand = `[process.execPath, '-e', ${JSON.stringify(`require('node:fs').writeFileSync(${JSON.stringify(followPath)}, 'follow-on started')`)}]`;
    const inline = [
      `import fs from 'node:fs';`,
      `import { runCodexAgent } from ${JSON.stringify(resolve('benchmarks/plan-execute-ab/agent-cli.ts'))};`,
      `import { runCommand } from ${JSON.stringify(resolve('benchmarks/plan-execute-ab/exec.ts'))};`,
      `import { withExecutionScope } from ${JSON.stringify(resolve('benchmarks/plan-execute-ab/execution-lifecycle.ts'))};`,
      mode === 'scope' ? [
        `const counts = () => ['SIGINT','SIGTERM','exit'].map(name => process.listenerCount(name));`,
        `const before = counts(); let observed;`,
        `const code = await withExecutionScope(async () => { observed = await runCodexAgent(${agentRequest}); await runCommand(${followCommand}); return 0; }, async () => 130);`,
        `fs.writeFileSync(${JSON.stringify(join(dir, 'scope.json'))}, JSON.stringify({ before, after:counts(), error:observed.error })); process.exitCode=code;`,
      ].join('\n') : [
        mode === 'standalone-command'
          ? `await runCommand([process.execPath, ${JSON.stringify(join(bin, 'codex'))}], { timeoutMs:60000 });`
          : `await runCodexAgent(${agentRequest});`,
        `fs.writeFileSync(${JSON.stringify(followPath)}, 'follow-on started');`,
      ].join('\n'),
    ].join('\n');
    const managedCli = commandMode === 'run' || mode === 'plan' || mode === 'verify-task';
    const args = managedCli
      ? ['--import', 'tsx', 'benchmarks/plan-execute-ab/runner.ts', commandMode, '--config', configPath,
        '--bank', bankPath, '--session', 'owned', ...(commandMode === 'run' ? ['--arms', 'G'] : []),
        ...(mode === 'verify-task' ? ['--task-file', taskPath] : [])]
      : ['--import', 'tsx', '--input-type=module', '-e', inline];
    const runner = spawn(process.execPath, args, { cwd: process.cwd(),
      env: { ...process.env, AIO_TEST_SUMMARY: '0', TSX_DISABLE_CACHE: '1', PATH: bin + delimiter + process.env['PATH'],
        OWNED_PID_FILE: pidPath, RUN_CALLS_FILE: callsPath }, stdio: ['ignore', 'pipe', 'pipe'] });
    const closed = once(runner, 'close');
    let output = '';
    runner.stdout.on('data', (data: Buffer) => { output += data.toString(); });
    runner.stderr.on('data', (data: Buffer) => { output += data.toString(); });
    try {
      await vi.waitFor(() => expect(existsSync(pidPath), output).toBe(true), { timeout: 10_000, interval: 25 });
      if (mode !== 'exit') runner.kill(signal);
      if (mode === 'run-restore-stop') {
        await vi.waitFor(() => expect(existsSync(helperPidPath), output).toBe(true), { timeout: 10_000, interval: 25 });
        runner.kill(signal);
      }
      await vi.waitFor(() => expect(runner.exitCode !== null || runner.signalCode !== null, output).toBe(true), { timeout: 10_000, interval: 25 });
      const [code, exitedBy] = await closed;
      if (managedCli || mode === 'scope') expect(code, output).toBe(130);
      else if (mode === 'exit') expect(code).toBe(17);
      else expect(exitedBy).toBe(signal);
      const pid = Number(readFileSync(pidPath, 'utf8'));
      await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 1000, interval: 25 });
      expect(readFileSync(callsPath, 'utf8')).toBe('started\n');
      expect(existsSync(followPath)).toBe(false);
      expect(existsSync(join(resultsRoot, 'owned', 'runs.jsonl'))).toBe(false);
      expect(existsSync(join(resultsRoot, 'owned', 'plans', 'SIG-1.md'))).toBe(false);
      expect(existsSync(join(resultsRoot, 'mining', 'SIG-1', 'verification.json'))).toBe(false);
      if (commandMode === 'run') expect(JSON.parse(readFileSync(helperPath, 'utf8'))).toEqual({ agentAlive: false, terminalLogged: true });
      if (mode === 'scope') {
        const scope = JSON.parse(readFileSync(join(dir, 'scope.json'), 'utf8')) as { before: number[]; after: number[]; error: string };
        expect(scope.error).toContain('benchmark stop requested');
        expect(scope.after).toEqual(scope.before);
      }
    } finally {
      if (runner.exitCode === null && runner.signalCode === null) runner.kill('SIGKILL');
      await closed;
      for (const path of [pidPath, helperPidPath].filter(existsSync)) {
        const pid = Number(readFileSync(path, 'utf8'));
        if (alive(pid)) process.kill(-pid, 'SIGKILL');
        await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 2000, interval: 25 });
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
