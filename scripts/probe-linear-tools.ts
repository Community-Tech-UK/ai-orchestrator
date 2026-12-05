/**
 * Proves that a session working on a Linear ticket gets no Linear tools, with the CLIs installed on this computer
 * (spec 2026-12-05 sessions working on a Linear ticket get no Linear tools, acceptance 3 and 4). Re-run it after a
 * Claude or Codex update: `npx tsx scripts/probe-linear-tools.ts [claude|codex]` (both when no argument).
 *
 * Claude: starts `claude -p` twice in the current folder and profile (`CLAUDE_CONFIG_DIR`), without and with the
 * `--disallowedTools` entries Harness adds (`claudeLinearDenyRules`), waiting for every tool server to connect, and reads
 * the tools the CLI reports at start. It has to send one tiny message for Claude to start; the process is killed as soon
 * as the start-up report arrives, before any reply.
 * Codex: starts `codex app-server` twice, without and with `-c features.apps=false`, and asks for its servers and
 * tools. No turn is sent.
 *
 * Prints only counts and server names: never addresses, tokens or tool arguments.
 */
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { claudeLinearDenyRules } from '../src/main/cli/adapters/claude-linear-denials';
import { CODEX_APPS_OFF_OVERRIDE } from '../src/main/cli/adapters/codex/codex-linear-servers';

const TIMEOUT_MS = 90_000;
const say = (line: string): void => { process.stdout.write(`${line}\n`); };
const isLinear = (name: string) => /linear/i.test(name);

interface Report { tools: number; linearTools: number; linearServers: string[] }

function readLines(child: ReturnType<typeof spawn>, onLine: (message: Record<string, unknown>) => void): void {
  let buffer = '';
  child.stdout?.on('data', (chunk: Buffer) => {
    buffer += chunk.toString();
    for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      try { onLine(JSON.parse(line) as Record<string, unknown>); } catch { /* not a protocol line */ }
    }
  });
}

function claudeStartReport(extraArgs: string[]): Promise<Report & { version: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env['CLAUDE_BIN'] ?? 'claude', [
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', ...extraArgs,
    ], { env: { ...process.env, MCP_CONNECTION_NONBLOCKING: 'false', ENABLE_TOOL_SEARCH: 'false' }, stdio: ['pipe', 'pipe', 'ignore'] });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Claude sent no start-up report')); }, TIMEOUT_MS);
    readLines(child, (message) => {
      if (message['type'] !== 'system' || message['subtype'] !== 'init') return;
      clearTimeout(timer);
      child.kill('SIGKILL');
      const tools = (message['tools'] as string[] | undefined) ?? [];
      const servers = ((message['mcp_servers'] as { name: string; status: string }[] | undefined) ?? []);
      resolve({
        version: String(message['claude_code_version']),
        tools: tools.length,
        linearTools: tools.filter(isLinear).length,
        linearServers: servers.filter((server) => isLinear(server.name)).map((server) => `${server.name} (${server.status})`),
      });
    });
    child.stdin?.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: 'Reply with the single word ok.' } })}\n`);
  });
}

function codexReport(overrides: string[]): Promise<Report> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env['CODEX_BIN'] ?? 'codex', [...overrides.flatMap((override) => ['-c', override]), 'app-server'], { stdio: ['pipe', 'pipe', 'ignore'] });
    const pending = new Map<number, (message: Record<string, unknown>) => void>();
    let nextId = 0;
    const request = (method: string, params: object = {}) => new Promise<Record<string, unknown>>((done) => {
      const id = ++nextId;
      pending.set(id, done);
      child.stdin?.write(`${JSON.stringify({ id, method, params })}\n`);
    });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Codex did not answer')); }, TIMEOUT_MS);
    readLines(child, (message) => {
      const id = message['id'];
      if (typeof id === 'number') { pending.get(id)?.(message); pending.delete(id); }
    });
    void (async () => {
      await request('initialize', { clientInfo: { name: 'linear-probe', title: 'linear-probe', version: '0' }, capabilities: { experimentalApi: true } });
      child.stdin?.write(`${JSON.stringify({ method: 'initialized', params: {} })}\n`);
      // Servers start in the background; give them time to list their tools.
      await new Promise((wait) => setTimeout(wait, 8_000));
      const status = await request('mcpServerStatus/list');
      clearTimeout(timer);
      child.kill('SIGKILL');
      const result = (status['result'] ?? {}) as { data?: { name: string; tools?: Record<string, unknown> }[] };
      const servers = result.data ?? [];
      const toolNames = servers.flatMap((server) => Object.keys(server.tools ?? {}));
      resolve({
        tools: toolNames.length,
        linearTools: toolNames.filter(isLinear).length,
        linearServers: servers.filter((server) => Object.keys(server.tools ?? {}).some(isLinear) || isLinear(server.name)).map((server) => server.name),
      });
    })().catch(reject);
  });
}

async function main(): Promise<void> {
  const which = process.argv[2];
  let ok = true;
  if (!which || which === 'claude') {
    const deny = claudeLinearDenyRules({ configDir: process.env['CLAUDE_CONFIG_DIR'], homeDir: homedir(), workingDirectory: process.cwd() });
    const before = await claudeStartReport([]);
    const after = await claudeStartReport(['--disallowedTools', deny.join(',')]);
    say(`Claude ${before.version}: without the rules ${before.tools} tools, ${before.linearTools} Linear (${before.linearServers.join(', ') || 'no Linear server'}).`);
    say(`  With ${deny.length} deny entries: ${after.tools} tools, ${after.linearTools} Linear.`);
    ok &&= after.linearTools === 0;
  }
  if (!which || which === 'codex') {
    const before = await codexReport([]);
    const after = await codexReport([CODEX_APPS_OFF_OVERRIDE]);
    say(`Codex: without the switch ${before.tools} tools, ${before.linearTools} Linear (${before.linearServers.join(', ') || 'no Linear server'}).`);
    say(`  With ${CODEX_APPS_OFF_OVERRIDE}: ${after.tools} tools, ${after.linearTools} Linear (${after.linearServers.join(', ') || 'no Linear server'}).`);
    ok &&= after.linearTools === 0;
  }
  say(ok ? 'PASS: no Linear tools with Harness\'s rules.' : 'FAIL: Linear tools remain with Harness\'s rules.');
  process.exitCode = ok ? 0 : 1;
}

void main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
