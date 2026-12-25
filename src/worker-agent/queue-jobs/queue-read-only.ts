import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod/v4';
import { CLAUDE_POOLED_SESSION_ENV } from '../../main/cli/adapters/account-pool/account-adapter-guards';
import { resolveAccountProfileHome } from '../../main/cli/adapters/account-pool/provider-account-home-resolver';
import { prepareHandedInClaudeLoginEnv } from '../../main/cli/adapters/claude-hardened-login';
import { resolveWindowsSpawn } from '../../main/cli/adapters/windows-cli-spawn';
import { shouldUseCliShell } from '../../main/cli/cli-environment';
import type { ReadOnlyRequest, ReadOnlyResponse } from '../../main/remote-node/queue-read-only-rpc';
import { materializeWorkerAccountRoute } from '../worker-account-route';

const result = z.object({ type: z.literal('result'), subtype: z.literal('success'), is_error: z.literal(false),
  result: z.string().min(1).max(32_000) });

/** No adapter defaults, extensions, shared project files, ambient login or tool servers. */
async function answer(request: ReadOnlyRequest, signal: AbortSignal): Promise<ReadOnlyResponse> {
  const { input, ...receipt } = request;
  const route = await materializeWorkerAccountRoute('claude', { provider: 'claude', profileId: request.profileId });
  const profile = resolveAccountProfileHome(route);
  const login = await prepareHandedInClaudeLoginEnv({
    configDir: profile.kind === 'derived' ? profile.home : undefined, profileId: request.profileId, hardened: true,
  });
  if (!login || signal.aborted) throw new Error('Unavailable');
  const cwd = await mkdtemp(join(tmpdir(), 'queue-reader-'));
  try {
    const env: NodeJS.ProcessEnv = { ...login, ...CLAUDE_POOLED_SESSION_ENV, HOME: cwd, USERPROFILE: cwd, CLAUDE_CONFIG_DIR: cwd,
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', DISABLE_AUTOUPDATER: '1' };
    for (const key of ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'LANG', 'APPDATA', 'LOCALAPPDATA']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    const args = ['-p', '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands',
      '--permission-mode', 'dontAsk', '--no-session-persistence', '--max-turns', '1', '--output-format', 'json'];
    if (request.model) args.push('--model', request.model);
    // A shell would lose the empty arguments that disable tools and settings. Resolve the installed shim directly.
    const target = resolveWindowsSpawn('claude', args, shouldUseCliShell(), process.env);
    if (target.shell) throw new Error('Claude needs a direct launcher for read-only sessions.');
    const text = await new Promise<string>((resolve, reject) => {
      const child = execFile(target.command, target.args, { cwd, env, windowsHide: true, timeout: 180_000,
        killSignal: 'SIGKILL', maxBuffer: 256_000, encoding: 'utf8' },
      (error, stdout) => { if (error) reject(error); else resolve(stdout); });
      const stop = () => child.kill('SIGKILL');
      signal.addEventListener('abort', stop, { once: true });
      if (signal.aborted) stop();
      child.stdin?.on('error', stop);
      child.stdin?.end(input);
    });
    if (signal.aborted) throw new Error('Stopped');
    return { ...receipt, output: result.parse(JSON.parse(text)).result };
  } finally { await rm(cwd, { force: true, recursive: true }); }
}

export class QueueReaders {
  private readonly active = new Map<string, { cancel: AbortController; task: Promise<ReadOnlyResponse> }>();
  get size(): number { return this.active.size; }

  async run(request: ReadOnlyRequest): Promise<ReadOnlyResponse> {
    if (this.active.has(request.requestId)) throw new Error('This read-only session is already running.');
    const cancel = new AbortController();
    const task = answer(request, cancel.signal);
    this.active.set(request.requestId, { cancel, task });
    try { return await task; }
    catch { throw new Error('Claude could not finish a read-only session on this computer.'); }
    finally { this.active.delete(request.requestId); }
  }

  stopAll(): Promise<ReadOnlyResponse>[] {
    return [...this.active.values()].map(({ cancel, task }) => { cancel.abort(); return task; });
  }
}
