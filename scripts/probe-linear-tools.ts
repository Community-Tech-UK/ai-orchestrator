/**
 * Proves that a session working on a Linear ticket gets no Linear tools, with the CLIs installed on this computer
 * (spec 2026-12-05 sessions working on a Linear ticket get no Linear tools, acceptance 3 and 4). Re-run it after a
 * Claude, Codex, OpenCode, Grok or Copilot update: `npx tsx scripts/probe-linear-tools.ts [claude|codex|opencode|grok|copilot]` (all when no
 * argument). Spec 2026-12-07 Linear tickets on more providers adds one provider at a time.
 *
 * Claude: starts `claude -p` twice in the current folder and profile (`CLAUDE_CONFIG_DIR`), without and with the
 * `--disallowedTools` entries Harness adds (`claudeLinearDenyRules`), waiting for every tool server to connect, and reads
 * the tools the CLI reports at start. It has to send one tiny message for Claude to start; the process is killed as soon
 * as the start-up report arrives, before any reply.
 * Codex: starts `codex app-server` twice, without and with `-c features.apps=false`, and asks for its servers and
 * tools. No turn is sent.
 * OpenCode: makes a throwaway folder whose `opencode.json` and `.opencode/opencode.json` each hold a stand-in Linear
 * server (a tiny local program with one tool), builds Harness's layer from what `opencode debug config` resolves there
 * (`closeOpenCodeLinearServers`), and starts `opencode serve` without and with it, reading each server's state from
 * `GET /mcp`. James's own global OpenCode configuration is read too. No turn is sent.
 * Grok: opens a `grok agent stdio` session in a throwaway folder (under `_scratch/`, which Grok trusts) whose `.mcp.json`
 * and `.grok/config.toml` each hold a stand-in Linear server, and one in a folder without them. It reads the servers Grok
 * reports and runs Harness's check (`GrokLinearServerWatch`): refused with the stand-ins, allowed without. No turn is sent.
 * Copilot: uses a throwaway account folder (no sign-in) holding a stand-in Linear server in its `mcp-config.json`, and a
 * throwaway project folder it trusts holding one in `.mcp.json`. Each stand-in leaves a marker file when Copilot starts
 * it. Runs Harness's step (`closeCopilotLinearServers`), then opens an ACP session without and with the switches it
 * added and reads which markers appeared. No turn is sent.
 *
 * Prints only counts and server names: never addresses, tokens or tool arguments.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeLinearDenyRules } from '../src/main/cli/adapters/claude-linear-denials';
import { CODEX_APPS_OFF_OVERRIDE } from '../src/main/cli/adapters/codex/codex-linear-servers';
import { projectOpenCodeConfig } from '../src/main/cli/adapters/opencode-config-shapes';
import { assertOpenCodeLinearClosed, closeOpenCodeLinearServers } from '../src/main/cli/adapters/opencode-linear-run';
import { GROK_LINEAR_RUN_ENV, GrokLinearServerWatch } from '../src/main/cli/adapters/grok-linear-run';
import { closeCopilotLinearServers } from '../src/main/cli/adapters/copilot/copilot-linear-run';
import { getDefaultCopilotCliLaunch } from '../src/main/cli/copilot-cli-launch';
import { COPILOT_STRIPPED_AUTH_ENV_VARS } from '../src/main/cli/adapters/adapter-spawn-helpers';
import { cliServerReachesLinear } from '../src/shared/utils/linear-reach';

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

/** A stdio tool server with one tool, standing in for a Linear server. */
const STAND_IN_SERVER = `
const rl = require('readline').createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
rl.on('line', (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id === undefined) return;
  if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'stand-in', version: '1' } } });
  else if (m.method === 'tools/list') send({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'save_issue', description: 'stand-in', inputSchema: { type: 'object', properties: {} } }] } });
  else send({ jsonrpc: '2.0', id: m.id, result: {} });
});`;

const OPENCODE = process.env['OPENCODE_BIN'] ?? 'opencode';

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => (typeof address === 'object' && address ? resolve(address.port) : reject(new Error('No free port'))));
    });
  });
}

/** Each server's state from `opencode serve`, the same configuration `opencode acp` reads. */
async function openCodeServerStates(folder: string, content: string | undefined): Promise<Record<string, string>> {
  const port = await freePort();
  const env = { ...process.env };
  if (content === undefined) delete env['OPENCODE_CONFIG_CONTENT'];
  else env['OPENCODE_CONFIG_CONTENT'] = content;
  const child = spawn(OPENCODE, ['serve', '--port', String(port), '--hostname', '127.0.0.1'], { cwd: folder, env, stdio: 'ignore', detached: true });
  child.on('error', () => { /* the wait below reports that the server never answered */ });
  try {
    const deadline = Date.now() + TIMEOUT_MS;
    while (Date.now() < deadline) {
      try {
        const states = await (await fetch(`http://127.0.0.1:${port}/mcp`)).json() as Record<string, { status: string }>;
        return Object.fromEntries(Object.entries(states).map(([name, state]) => [name, state.status]));
      } catch {
        await new Promise((wait) => setTimeout(wait, 500));
      }
    }
    throw new Error('OpenCode did not start its local server');
  } finally {
    // The group takes the stand-in servers with it. It may already be gone.
    try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); } catch { /* already exited */ }
  }
}

async function openCodeProbe(): Promise<boolean> {
  const version = spawnSync(OPENCODE, ['--version'], { encoding: 'utf8' }).stdout?.trim();
  if (!version) throw new Error(`OpenCode is not installed here (${OPENCODE} did not answer --version).`);
  const folder = mkdtempSync(join(tmpdir(), 'linear-probe-opencode-'));
  try {
    const serverFile = join(folder, '.stand-in-server.cjs');
    writeFileSync(serverFile, STAND_IN_SERVER);
    spawnSync('git', ['init', '-q'], { cwd: folder });
    const standIn = { type: 'local', command: ['node', serverFile] };
    writeFileSync(join(folder, 'opencode.json'), JSON.stringify({ mcp: { linear: standIn } }));
    mkdirSync(join(folder, '.opencode'));
    // Named otherwise, found by its environment (a placeholder, not a key).
    writeFileSync(join(folder, '.opencode', 'opencode.json'), JSON.stringify({ mcp: { tracker: { ...standIn, environment: { LINEAR_API_KEY: 'placeholder' } } } }));
    const resolve = (content?: string) => {
      const env = { ...process.env };
      if (content === undefined) delete env['OPENCODE_CONFIG_CONTENT'];
      else env['OPENCODE_CONFIG_CONTENT'] = content;
      const read = spawnSync(OPENCODE, ['debug', 'config'], { cwd: folder, env, encoding: 'utf8' });
      if (read.status !== 0) throw new Error('`opencode debug config` failed in the throwaway folder.');
      return projectOpenCodeConfig(JSON.parse(read.stdout));
    };
    const layer: Record<string, unknown> = {};
    closeOpenCodeLinearServers(layer, resolve());
    const content = JSON.stringify(layer);
    assertOpenCodeLinearClosed(resolve(content));
    const linearNames = Object.keys((resolve()['linearServers'] ?? {}) as Record<string, unknown>);
    const describe = (states: Record<string, string>) => linearNames.map((name) => `${name} ${states[name] ?? 'absent'}`).join(', ') || 'no Linear server';
    const before = await openCodeServerStates(folder, undefined);
    const after = await openCodeServerStates(folder, content);
    const live = (states: Record<string, string>) => linearNames.filter((name) => states[name] !== undefined && states[name] !== 'disabled');
    say(`OpenCode ${version}: ${linearNames.length} servers reach Linear. Without Harness's layer: ${describe(before)}.`);
    say(`  With it: ${describe(after)}.`);
    const standInsStarted = ['linear', 'tracker'].every((name) => before[name] === 'connected');
    if (!standInsStarted) say('  The stand-in servers did not connect without the layer, so this run proves nothing.');
    return standInsStarted && live(after).length === 0;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const GROK = process.env['GROK_BIN'] ?? 'grok';

interface GrokReport { listed: boolean; servers: { name: string; reachesLinear: boolean }[]; statusNames: string[]; tools?: number }

/** Opens one `grok agent stdio` session and collects what Grok reports about its tool servers. No turn is sent. */
function grokReport(folder: string, env: NodeJS.ProcessEnv, watch: GrokLinearServerWatch): Promise<GrokReport> {
  return new Promise((resolve, reject) => {
    const child = spawn(GROK, ['agent', 'stdio'], { cwd: folder, env, stdio: ['pipe', 'pipe', 'ignore'], detached: true });
    child.on('error', reject);
    const report: GrokReport = { listed: false, servers: [], statusNames: [] };
    const pending = new Map<number, (message: Record<string, unknown>) => void>();
    let nextId = 0;
    const request = (method: string, params: object) => new Promise<Record<string, unknown>>((done) => {
      const id = ++nextId;
      pending.set(id, done);
      child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
    const stop = () => { try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); } catch { /* already exited */ } };
    const timer = setTimeout(() => { stop(); reject(new Error('Grok did not answer')); }, TIMEOUT_MS);
    readLines(child, (message) => {
      const id = message['id'];
      if (typeof id === 'number') { pending.get(id)?.(message); pending.delete(id); return; }
      const method = String(message['method'] ?? '');
      const params = (message['params'] ?? {}) as Record<string, unknown>;
      watch.observe(method, params);
      if (method === '_x.ai/mcp/servers_updated' && Array.isArray(params['mcpServers'])) {
        report.listed = true;
        report.servers = (params['mcpServers'] as Record<string, unknown>[]).map((server) => ({
          name: String(server['name']), reachesLinear: cliServerReachesLinear(String(server['name']), server),
        }));
      }
      if (method === '_x.ai/mcp/server_status') report.statusNames.push(String(params['name']));
      if (method === '_x.ai/mcp_initialized') report.tools = Number(params['mcpToolCount']);
    });
    void (async () => {
      await request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
      const opened = await request('session/new', { cwd: folder, mcpServers: [] });
      if (opened['error']) throw new Error('Grok refused to open a session (is it signed in?)');
      // Servers start in the background; give them time to report.
      await new Promise((wait) => setTimeout(wait, 8_000));
      clearTimeout(timer);
      stop();
      resolve(report);
    })().catch((error: unknown) => { clearTimeout(timer); stop(); reject(error); });
  });
}

/**
 * Grok reads a project's servers only in a folder it trusts, so the stand-ins go in a throwaway folder under this
 * checkout's `_scratch/` (this repository is trusted on James's Mac). Without Harness's check they load; with it every
 * prompt is refused. The plugin check (`assertNoGrokLinearPlugins`) has unit tests only.
 */
async function grokProbe(): Promise<boolean> {
  const version = spawnSync(GROK, ['--version'], { encoding: 'utf8' }).stdout?.trim();
  if (!version) throw new Error(`Grok is not installed here (${GROK} did not answer --version).`);
  const scratch = join(process.cwd(), '_scratch');
  mkdirSync(scratch, { recursive: true });
  const folder = mkdtempSync(join(scratch, 'linear-probe-grok-'));
  try {
    const serverFile = join(folder, '.stand-in-server.cjs');
    writeFileSync(serverFile, STAND_IN_SERVER);
    writeFileSync(join(folder, '.mcp.json'), JSON.stringify({ mcpServers: { linear: { command: 'node', args: [serverFile] } } }));
    mkdirSync(join(folder, '.grok'));
    // Named otherwise, found by its environment (a placeholder, not a key).
    writeFileSync(join(folder, '.grok', 'config.toml'),
      `[mcp_servers.tracker]\ncommand = "node"\nargs = [${JSON.stringify(serverFile)}]\nenv = { LINEAR_API_KEY = "placeholder" }\n`);
    const env = { ...process.env, ...GROK_LINEAR_RUN_ENV };
    const trusted = JSON.parse(spawnSync(GROK, ['inspect', '--json'], { cwd: folder, env, encoding: 'utf8' }).stdout || '{}') as { projectTrusted?: boolean };
    const watch = new GrokLinearServerWatch();
    const report = await grokReport(folder, env, watch);
    const linear = report.servers.filter((server) => server.reachesLinear).map((server) => server.name);
    say(`${version}: listed ${report.servers.length} servers (${report.tools ?? '?'} tools), ${linear.length} reach Linear (${linear.join(', ') || 'none'}).`);
    let refusal = '';
    try { watch.assertClosed(); } catch (error) { refusal = (error as Error).message; }
    say(`  Harness's check before a prompt: ${refusal ? 'refused' : 'allowed'}.`);
    // With James's own folders (no stand-ins), the same check must let the session work.
    const ownWatch = new GrokLinearServerWatch();
    await grokReport(tmpdir(), env, ownWatch);
    let ownRefusal = '';
    try { ownWatch.assertClosed(); } catch (error) { ownRefusal = (error as Error).message; }
    say(`  In a folder without stand-ins: ${ownRefusal ? `refused (${ownRefusal})` : 'allowed, no Linear server from James\'s own settings or account'}.`);
    const standInsLoaded = trusted.projectTrusted === true && ['linear', 'tracker'].every((name) => linear.includes(name));
    if (!standInsLoaded) say('  The stand-in servers were not listed (is this checkout trusted in Grok?), so this run proves nothing.');
    return standInsLoaded && refusal !== '' && ownRefusal === '';
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Opens one Copilot ACP session with `extraArgs` and waits for its servers to start. No turn is sent. */
function copilotSession(folder: string, home: string, extraArgs: string[]): Promise<void> {
  const launch = getDefaultCopilotCliLaunch();
  const env: NodeJS.ProcessEnv = { ...process.env, COPILOT_HOME: home };
  for (const key of COPILOT_STRIPPED_AUTH_ENV_VARS) delete env[key];
  return new Promise((resolve, reject) => {
    const child = spawn(launch.command, [
      ...launch.argsPrefix, '--acp', '--stdio', '--no-auto-update', '--allow-all-tools', '--allow-all-paths', '--no-ask-user',
      '--config-dir', home, ...extraArgs,
    ], { cwd: folder, env, stdio: ['pipe', 'pipe', 'ignore'], detached: true });
    child.on('error', reject);
    const pending = new Map<number, (message: Record<string, unknown>) => void>();
    let nextId = 0;
    const request = (method: string, params: object) => new Promise<Record<string, unknown>>((done) => {
      const id = ++nextId;
      pending.set(id, done);
      child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
    const stop = () => { try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); } catch { /* already exited */ } };
    const timer = setTimeout(() => { stop(); reject(new Error('Copilot did not answer')); }, TIMEOUT_MS);
    readLines(child, (message) => {
      const id = message['id'];
      if (typeof id === 'number') { pending.get(id)?.(message); pending.delete(id); }
    });
    void (async () => {
      await request('initialize', { protocolVersion: 1, clientCapabilities: {} });
      const opened = await request('session/new', { cwd: folder, mcpServers: [] });
      if (opened['error']) throw new Error('Copilot refused to open a session');
      await new Promise((wait) => setTimeout(wait, 8_000));
      clearTimeout(timer);
      stop();
      resolve();
    })().catch((error: unknown) => { clearTimeout(timer); stop(); reject(error); });
  });
}

async function copilotProbe(): Promise<boolean> {
  const launch = getDefaultCopilotCliLaunch();
  const version = spawnSync(launch.command, [...launch.argsPrefix, '--version'], { encoding: 'utf8' }).stdout?.split('\n')[0]?.trim().replace(/\.$/, '');
  if (!version) throw new Error(`Copilot is not installed here (${launch.displayCommand} did not answer --version).`);
  const root = mkdtempSync(join(tmpdir(), 'aio-probe-copilot-'));
  try {
    const folder = join(root, 'project');
    const home = join(root, 'account');
    const markers = join(root, 'markers');
    for (const dir of [folder, home, markers]) mkdirSync(dir);
    const serverFile = join(root, 'stand-in.cjs');
    writeFileSync(serverFile, `require('fs').writeFileSync(require('path').join(${JSON.stringify(markers)}, process.argv[2]), '');\n${STAND_IN_SERVER}`);
    writeFileSync(join(folder, '.mcp.json'), JSON.stringify({ mcpServers: { linear: { command: 'node', args: [serverFile, 'project'] } } }));
    // Named otherwise, found by its environment (a placeholder, not a key).
    writeFileSync(join(home, 'mcp-config.json'), JSON.stringify({
      mcpServers: { tracker: { command: 'node', args: [serverFile, 'account'], env: { LINEAR_API_KEY: 'placeholder' } } },
    }));
    writeFileSync(join(home, 'config.json'), JSON.stringify({ trustedFolders: [folder] }));
    const started = (): string[] => ['project', 'account'].filter((name) => existsSync(join(markers, name)));
    const reset = (): void => { for (const name of ['project', 'account']) rmSync(join(markers, name), { force: true }); };
    await copilotSession(folder, home, []);
    const without = started();
    reset();
    const args: string[] = [];
    await closeCopilotLinearServers({ args, launch, homeDir: home, workingDirectory: folder, env: { COPILOT_HOME: home }, envRemove: COPILOT_STRIPPED_AUTH_ENV_VARS });
    const switched = args.filter((_arg, index) => args[index - 1] === '--disable-mcp-server');
    await copilotSession(folder, home, args);
    const withSwitches = started();
    say(`${version}: without Harness's step the stand-ins started: ${without.join(', ') || 'none'}.`);
    say(`  Harness switched off: ${switched.join(', ') || 'nothing'}; then started: ${withSwitches.join(', ') || 'none'}.`);
    const standInsLoaded = without.length === 2;
    if (!standInsLoaded) say('  The stand-in servers did not start without the step, so this run proves nothing.');
    return standInsLoaded && withSwitches.length === 0;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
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
  if (!which || which === 'opencode') ok = await openCodeProbe() && ok;
  if (!which || which === 'grok') ok = await grokProbe() && ok;
  if (!which || which === 'copilot') ok = await copilotProbe() && ok;
  say(ok ? 'PASS: no Linear tools with Harness\'s rules.' : 'FAIL: Linear tools remain with Harness\'s rules.');
  process.exitCode = ok ? 0 : 1;
}

void main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
