import { lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, type Dirent } from 'fs';
import { Module } from 'module';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { runCommand } from './exec';
import type { IsolationProof, IsolationSettings } from './types';

/**
 * Optional dependency isolation for exports that live inside a checkout (a
 * workRoot under a worktree always has installed ancestor `node_modules`, so the
 * default guard in scoring-setup.ts can never pass there). Every Node process
 * started with the environment built here runs under Node's permission model:
 * it may read and write its workspace, its temp folder and the configured
 * `writePaths`, and only read the Node install, the preload, `readPaths` and two
 * workspace-root marker files per ancestor. Ancestor `node_modules` are
 * therefore unreadable (`ERR_ACCESS_DENIED`) instead of absent.
 *
 * Limit, recorded in every proof: the restriction travels in NODE_OPTIONS, and
 * `--allow-child-process` is required (npx and vitest fork). A process that
 * deliberately clears its own environment before starting another Node
 * process is not covered. The guarantee is against accidental dependency
 * fallback, which is the failure the default guard exists for, not a sandbox.
 */
export const ISOLATION_LIMITS = 'Covers Node processes started with the scoring environment. A child that clears NODE_OPTIONS is not restricted; this is not a sandbox.';

/** Ancestor files that Vite's workspace-root search stats and that decide nothing about dependencies. */
const ANCESTOR_ROOT_FILES = ['pnpm-workspace.yaml', 'lerna.json'];

const PRELOAD = fileURLToPath(new URL('./isolation-preload.cjs', import.meta.url));

// Node 22 and 24 leave the network open. A Node with a network permission (26)
// denies it unless granted, which would cut off every Node process in the cell.
const NETWORK_FLAGS = process.allowedNodeEnvironmentFlags.has('--allow-net') ? ['--allow-net'] : [];

/** What one cell's permissions are built from; a proof carries all three. */
type IsolationCell = Pick<IsolationProof, 'workspace' | 'tempDir' | 'settings'>;

function nodePrefix(): string {
  return dirname(dirname(realpathSync(process.execPath)));
}

function checkedPath(value: string, label: string): string {
  if (!value.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(value)) throw new Error(`isolation ${label} must be an absolute path: ${value}`);
  if (value.includes(',')) throw new Error(`isolation ${label} must not contain a comma: ${value}`);
  return value;
}

export function parseIsolationSettings(raw: unknown): IsolationSettings | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== 'object') throw new Error('isolation must be an object');
  const value = raw as Record<string, unknown>;
  if (value['mode'] !== 'node-permission') throw new Error(`isolation.mode must be "node-permission", got ${JSON.stringify(value['mode'])}`);
  const list = (key: string): string[] => {
    const entries = value[key] ?? [];
    if (!Array.isArray(entries) || entries.some(entry => typeof entry !== 'string')) throw new Error(`isolation.${key} must be a list of paths`);
    return (entries as string[]).map(entry => checkedPath(entry, key));
  };
  return { mode: 'node-permission', readPaths: list('readPaths'), writePaths: list('writePaths') };
}

function ancestorsOf(workspace: string): string[] {
  const found: string[] = [];
  for (let parent = dirname(workspace); ; parent = dirname(parent)) {
    found.push(parent);
    if (dirname(parent) === parent) break;
  }
  return found;
}

/**
 * A new temp folder for one cell. Tools open sockets under TMPDIR, and a socket
 * path is limited to about 100 characters: an in-checkout workspace and macOS's
 * os.tmpdir() are both too long for that, so this uses /tmp.
 */
function createTempDir(): string {
  return mkdtempSync(join(realpathSync(process.platform === 'win32' ? tmpdir() : '/tmp'), 'pxab-'));
}

/** The exact permission flags for one cell; deterministic so a proof can be checked against them. */
export function isolationFlags({ workspace, tempDir, settings }: IsolationCell): string[] {
  // A writable path is readable too: a tool that keeps a file there (Vitest's
  // API token) has to read and link it, which a write grant alone denies.
  const read = [workspace, tempDir, nodePrefix(), PRELOAD, ...settings.readPaths, ...settings.writePaths];
  const write = [workspace, tempDir, ...settings.writePaths];
  // Declared-readable ancestor files: stat on a denied path throws, and Vite
  // (so Vitest) stats these while looking for a workspace root. Their absence
  // from the host is the normal case, so allowing them leaks no dependency.
  for (const ancestor of ancestorsOf(workspace)) {
    for (const file of ANCESTOR_ROOT_FILES) read.push(join(ancestor, file));
  }
  return [
    '--permission',
    ...read.map(path => `--allow-fs-read=${path}`),
    ...write.map(path => `--allow-fs-write=${path}`),
    '--allow-child-process', '--allow-addons', '--allow-worker', ...NETWORK_FLAGS,
    `--require=${PRELOAD}`,
  ];
}

/**
 * NODE_OPTIONS splits on spaces, and Node silently drops everything after the
 * first stray word, so a flag holding a space or quote has to be quoted.
 */
function nodeOption(flag: string): string {
  return /[\s"\\]/.test(flag) ? `"${flag.replace(/["\\]/g, '\\$&')}"` : flag;
}

/**
 * Environment for a process that must run under the permission model, with the
 * cell's own temp folder.
 * `redirectHome` gives tools that cache under HOME (Vitest's API token) a
 * directory inside the workspace; leave it off for an agent that needs its own
 * signed-in configuration under HOME.
 */
export function isolatedEnvironment(cell: IsolationCell, env: NodeJS.ProcessEnv, redirectHome: boolean): NodeJS.ProcessEnv {
  const { workspace, tempDir } = cell;
  const flags = isolationFlags(cell).map(nodeOption).join(' ');
  const existing = env['NODE_OPTIONS'] ? `${env['NODE_OPTIONS']} ` : '';
  // A test run may have removed it, and a missing path is granted as a single file.
  mkdirSync(tempDir, { recursive: true, mode: 0o700 });
  // /tmp is shared between users, so refuse a folder someone else put there since.
  const found = lstatSync(tempDir);
  if (!found.isDirectory() || (process.getuid && found.uid !== process.getuid())) {
    throw new Error(`isolation temp folder is not this user's own directory: ${tempDir}`);
  }
  const result: NodeJS.ProcessEnv = { ...env, NODE_OPTIONS: `${existing}${flags}`, NODE_NO_WARNINGS: '1', TMPDIR: tempDir };
  if (redirectHome) {
    const home = join(workspace, '_scratch/home');
    mkdirSync(home, { recursive: true });
    result['HOME'] = home;
    result['XDG_CACHE_HOME'] = join(home, '.cache');
    result['XDG_CONFIG_HOME'] = join(home, '.config');
    result['XDG_DATA_HOME'] = join(home, '.local/share');
  }
  return result;
}

function installedPackageName(modulesDir: string, workspace: string): string | undefined {
  const isPackageDir = (entry: Dirent): boolean => entry.isDirectory() || entry.isSymbolicLink();
  const shadowedByWorkspace = (name: string): boolean => {
    try { lstatSync(join(workspace, 'node_modules', name)); return true; } catch { return false; }
  };
  try {
    for (const entry of readdirSync(modulesDir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || !isPackageDir(entry)) continue;
      if (!entry.name.startsWith('@')) {
        if (!shadowedByWorkspace(entry.name)) return entry.name;
        continue;
      }
      // A scope directory holds the real packages: probe one of those, so an
      // ancestor that installs only scoped packages is still proven unreadable.
      for (const member of readdirSync(join(modulesDir, entry.name), { withFileTypes: true })) {
        const name = `${entry.name}/${member.name}`;
        if (!member.name.startsWith('.') && isPackageDir(member) && !shadowedByWorkspace(name)) return name;
      }
    }
  } catch { /* an unreadable or empty directory offers no package to probe */ }
  return undefined;
}

const PROBE_SCRIPT = `
const fs = require('fs'); const path = require('path'); const { Module } = require('module');
const [workspace, ancestors, globals, pkg] = JSON.parse(process.argv[1]);
const code = (action) => { try { action(); return 'readable'; } catch (error) { return error && error.code ? error.code : 'ERROR'; } };
const result = {
  workspaceReadable: code(() => fs.readdirSync(workspace)),
  ancestors: ancestors.map(parent => ({ path: path.join(parent, 'node_modules'), code: code(() => fs.lstatSync(path.join(parent, 'node_modules'))) })),
  globals: globals.map(entry => ({ path: entry, code: code(() => fs.lstatSync(entry)) })),
  resolve: pkg ? { package: pkg, code: code(() => require.resolve(pkg, { paths: [workspace] })) } : null,
  isolated: Boolean(process.permission),
};
process.stdout.write(JSON.stringify(result));
`;

interface ProbeCode { path: string; code: string }

/**
 * Run a resolution probe under the exact environment the cells will use and
 * decide whether it proves ancestor dependencies unreadable. A failed probe is
 * returned (passed: false) with its reasons; the caller refuses to proceed.
 * The proof owns a new temp folder, `tempDir`, which the caller removes.
 */
export async function proveIsolation(workspaceDir: string, settings: IsolationSettings): Promise<IsolationProof> {
  const cell = { workspace: realpathSync(workspaceDir), tempDir: createTempDir(), settings: { ...settings } };
  try {
    return await probeCell(cell);
  } catch (error) {
    rmSync(cell.tempDir, { recursive: true, force: true });
    throw error;
  }
}

async function probeCell(cell: IsolationCell): Promise<IsolationProof> {
  const { workspace } = cell;
  const ancestors = ancestorsOf(workspace);
  const globals = (Module as unknown as { globalPaths: string[] }).globalPaths;
  let resolvePackage: string | undefined;
  for (const parent of ancestors) {
    resolvePackage = installedPackageName(join(parent, 'node_modules'), workspace);
    if (resolvePackage) break;
  }
  const env = isolatedEnvironment(cell, process.env, true);
  const run = await runCommand(
    [process.execPath, '-e', PROBE_SCRIPT, JSON.stringify([workspace, ancestors, globals, resolvePackage ?? null])],
    { cwd: workspace, env, timeoutMs: 30_000 },
  );
  const failures: string[] = [];
  let parsed: { workspaceReadable: string; ancestors: ProbeCode[]; globals: ProbeCode[]; resolve: { package: string; code: string } | null; isolated: boolean } | undefined;
  try { parsed = JSON.parse(run.stdout); } catch { failures.push(`probe produced no result (exit ${run.exitCode}): ${run.stderr.slice(-300)}`); }
  if (parsed) {
    if (!parsed.isolated) failures.push('probe process was not running under the permission model');
    if (parsed.workspaceReadable !== 'readable') failures.push(`workspace not readable under isolation: ${parsed.workspaceReadable}`);
    for (const entry of parsed.ancestors) {
      if (entry.code !== 'ERR_ACCESS_DENIED') failures.push(`ancestor ${entry.path} was ${entry.code}, not ERR_ACCESS_DENIED`);
    }
    for (const entry of parsed.globals) {
      if (entry.code !== 'ERR_ACCESS_DENIED' && entry.code !== 'ENOENT') failures.push(`global module path ${entry.path} was ${entry.code}`);
    }
    if (parsed.resolve && parsed.resolve.code !== 'ERR_ACCESS_DENIED') failures.push(`ancestor package ${parsed.resolve.package} resolved or failed with ${parsed.resolve.code}, not ERR_ACCESS_DENIED`);
  }
  return {
    mode: 'node-permission',
    passed: failures.length === 0,
    failures,
    probedAt: new Date().toISOString(),
    nodeVersion: process.version,
    ...cell,
    flags: isolationFlags(cell),
    ancestorsDenied: parsed?.ancestors.filter(entry => entry.code === 'ERR_ACCESS_DENIED').length ?? 0,
    ancestorsChecked: ancestors.length,
    resolutionProbe: parsed?.resolve ?? undefined,
    limits: ISOLATION_LIMITS,
  };
}

/** True only for a passed proof that was made for exactly this workspace and Node. */
export function proofCovers(proof: IsolationProof | undefined, workspaceDir: string): boolean {
  if (!proof || !proof.passed || proof.mode !== 'node-permission') return false;
  return proof.workspace === resolve(realpathSync(workspaceDir)) && proof.nodeVersion === process.version;
}
