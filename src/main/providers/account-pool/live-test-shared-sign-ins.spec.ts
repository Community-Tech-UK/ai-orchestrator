import { mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  defaultProviderAccountPools,
  MAX_PROFILES_PER_PROVIDER,
  type ProviderAccountPools,
  type ProviderAccountProfile,
} from '../../../shared/types/provider-account.types';

const stateRoot = { current: '' };
const seedClaudeProfileHome = vi.hoisted(() => vi.fn());
const warn = vi.hoisted(() => vi.fn());

vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn, error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../../cli/adapters/adapter-spawn-helpers', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../cli/adapters/adapter-spawn-helpers')>(),
  getProviderStateRoot: () => stateRoot.current,
}));
vi.mock('./claude-profile-seed', () => ({ seedClaudeProfileHome }));
const processAttachments = vi.hoisted(() => vi.fn());
vi.mock('../../cli/file-handler', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../cli/file-handler')>();
  processAttachments.mockImplementation(actual.processAttachments);
  return { ...actual, processAttachments };
});
vi.mock('../../core/config/settings-manager', () => ({
  getSettingsManager: () => {
    throw new Error('settings-manager must not be reached in this spec');
  },
}));

import {
  CLAUDE_POOLED_SESSION_ENV,
  resolveClaudeAccountSpawnEnv,
} from '../../cli/adapters/account-pool/account-adapter-guards';
import {
  resolveAccountProfileHome,
  setSharedClaudeAccountHomes,
} from '../../cli/adapters/account-pool/provider-account-home-resolver';
import { BaseCliAdapter } from '../../cli/adapters/base-cli-adapter';
import { ClaudeCliAdapter } from '../../cli/adapters/claude-cli-adapter';
import { CLAUDE_NATIVE_COMPACT_MIN_VERSION } from '../../cli/adapters/claude-native-compaction';
import { InputFormatter } from '../../cli/input-formatter';
import { flushClaudeSubagentUsage } from '../../cli/adapters/claude-subagent-usage';
import { ClaudeCredentialsReader } from '../../core/system/provider-quota/claude-credentials-reader';
import { buildClaudeProfileLoginCommand } from '../provider-login-launcher';
import { buildAccountQuotaProbes } from './account-quota-probes';
import {
  isLiveTestSharedSignInId,
  LIVE_TEST_SHARED_SIGN_IN_FOLDER_PATTERN,
} from './live-test-shared-sign-in-ids';
import { registerLiveTestSharedSignIns } from './live-test-shared-sign-ins';
import { deriveProviderAccountProfileId, ProviderAccountStore } from './provider-account-store';

const profileId = 'ltshared--claudeadapt-1-a1b2';
let root = '';
let folder = '';

function memoryStore() {
  let profiles: ProviderAccountProfile[] = [];
  let pools: Partial<ProviderAccountPools> = defaultProviderAccountPools();
  return new ProviderAccountStore({
    read: () => ({ profiles, pools }),
    write: (update) => { profiles = update.profiles ?? profiles; pools = update.pools ?? pools; },
  });
}
const signIns = () => [{ folder: 'claudeadapt-1-a1b2', home: folder }];
const claudeIds = (store: ProviderAccountStore) => store.listProfiles('claude').map((entry: ProviderAccountProfile) => entry.id);
const route = (id: string) => ({ provider: 'claude' as const, profileId: id, source: 'default' as const, executionNodeId: 'local' });

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'lt-shared-sign-in-')));
  stateRoot.current = join(root, 'copy');
  folder = join(root, 'harness', 'claude-cli-profiles', 'claudeadapt-1-a1b2');
  mkdirSync(folder, { recursive: true });
  seedClaudeProfileHome.mockClear();
  warn.mockClear();
});

afterEach(() => {
  setSharedClaudeAccountHomes(undefined);
  rmSync(root, { recursive: true, force: true });
});

describe('a live-test copy that borrows a Claude sign-in folder', () => {
  it('does nothing without a sign-in name: no account, and the store is not even opened', () => {
    const open = vi.fn(memoryStore);
    registerLiveTestSharedSignIns([], open);
    expect(open).not.toHaveBeenCalled();
  });

  it('adds one pool account per folder, once, however often the copy starts', () => {
    const store = memoryStore();
    registerLiveTestSharedSignIns(signIns(), () => store);
    registerLiveTestSharedSignIns(signIns(), () => store);
    expect(claudeIds(store).filter(isLiveTestSharedSignInId)).toEqual([profileId]);
    expect(store.getProfile('claude', profileId)).toMatchObject({ label: 'claudeadapt-1-a1b2', isLegacy: false });
  });

  describe('when the pool is nearly full', () => {
    const two = () => [
      { folder: 'claudeadapt-1-a1b2', home: folder },
      { folder: 'claudeadapt-2-c3d4', home: folder },
    ];
    const fillTo = (store: ProviderAccountStore, total: number) => {
      for (let at = 1; store.listProfiles('claude').length < total; at += 1) {
        store.createProfile({ provider: 'claude', label: `stored ${at}` });
      }
    };

    it('adds neither of two accounts when only one fits, and lets the copy start', () => {
      const store = memoryStore();
      fillTo(store, MAX_PROFILES_PER_PROVIDER - 1);
      const before = claudeIds(store);
      expect(() => registerLiveTestSharedSignIns(two(), () => store)).not.toThrow();
      expect(claudeIds(store)).toEqual(before);
    });

    it('adds the one still missing when an earlier start already added the other and there is room for it', () => {
      const store = memoryStore();
      registerLiveTestSharedSignIns(signIns(), () => store);
      fillTo(store, MAX_PROFILES_PER_PROVIDER - 1);
      registerLiveTestSharedSignIns(two(), () => store);
      expect(claudeIds(store).filter(isLiveTestSharedSignInId).sort()).toEqual([profileId, 'ltshared--claudeadapt-2-c3d4']);
      expect(claudeIds(store)).toHaveLength(MAX_PROFILES_PER_PROVIDER);
    });
  });

  it('starts a session in exactly that folder and writes nothing into it', () => {
    registerLiveTestSharedSignIns(signIns(), () => memoryStore());
    const spawn = resolveClaudeAccountSpawnEnv({ accountRoute: route(profileId) });
    expect(spawn.env).toEqual({ ...CLAUDE_POOLED_SESSION_ENV, CLAUDE_CONFIG_DIR: folder });
    expect(spawn.standInCommand).toBeUndefined();
    expect(seedClaudeProfileHome).not.toHaveBeenCalled();
    expect(readdirSync(folder)).toEqual([]);
  });

  // The copy it replaced has already stopped by the time this one opens, so a folder gone during the build must not
  // stop the launch; the account is listed, said to be unusable, and refused at every use.
  it('lists an account whose folder went before the copy opened, warns, and refuses it without making the folder', () => {
    rmSync(folder, { recursive: true });
    const store = memoryStore();
    expect(() => registerLiveTestSharedSignIns(signIns(), () => store)).not.toThrow();
    expect(claudeIds(store)).toContain(profileId);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('not a usable folder'), { folder: 'claudeadapt-1-a1b2' });
    expect(() => resolveClaudeAccountSpawnEnv({ accountRoute: route(profileId) })).toThrow(/no longer a folder of this user's/);
    expect(() => readdirSync(folder)).toThrow(/ENOENT/);
  });

  it('warns about no folder that is there', () => {
    registerLiveTestSharedSignIns(signIns(), () => memoryStore());
    expect(warn).not.toHaveBeenCalled();
  });

  it('refuses the account once the copy was started without its folder, rather than making an empty one', () => {
    registerLiveTestSharedSignIns(signIns(), () => memoryStore());
    setSharedClaudeAccountHomes(undefined);
    expect(() => resolveAccountProfileHome({ provider: 'claude', profileId })).toThrow(/was not started with/);
    expect(() => resolveClaudeAccountSpawnEnv({ accountRoute: route(profileId) })).toThrow(/was not started with/);
    expect(() => readdirSync(stateRoot.current)).toThrow(/ENOENT/);
  });

  it('refuses once the folder is gone, rather than making it again', () => {
    registerLiveTestSharedSignIns(signIns(), () => memoryStore());
    rmSync(folder, { recursive: true });
    expect(() => resolveAccountProfileHome({ provider: 'claude', profileId })).toThrow(/no longer a folder of this user's/);
    expect(() => readdirSync(folder)).toThrow(/ENOENT/);
  });

  it.each([
    ['the folder', () => folder],
    ['a folder above it', () => join(root, 'harness')],
  ])('refuses once %s is a link to somewhere else, rather than following it', (_label, replaced) => {
    registerLiveTestSharedSignIns(signIns(), () => memoryStore());
    renameSync(replaced(), join(root, 'elsewhere'));
    symlinkSync(join(root, 'elsewhere'), replaced());
    expect(() => resolveAccountProfileHome({ provider: 'claude', profileId })).toThrow(/no longer a folder of this user's/);
    expect(() => resolveClaudeAccountSpawnEnv({ accountRoute: route(profileId) })).toThrow(/no longer a folder of this user's/);
  });

  it('refuses once the folder is an ordinary file, and never names the path', () => {
    registerLiveTestSharedSignIns(signIns(), () => memoryStore());
    rmSync(folder, { recursive: true });
    writeFileSync(folder, '');
    expect(() => resolveAccountProfileHome({ provider: 'claude', profileId })).toThrow(/no longer a folder of this user's/);
    expect(() => resolveClaudeAccountSpawnEnv({ accountRoute: route(profileId) })).toThrow(/no longer a folder of this user's/);
    try {
      resolveAccountProfileHome({ provider: 'claude', profileId });
    } catch (error) {
      expect((error as Error).message).not.toContain(root);
    }
  });

  it('refuses once the folder belongs to another user', () => {
    registerLiveTestSharedSignIns(signIns(), () => memoryStore());
    expect(resolveAccountProfileHome({ provider: 'claude', profileId })).toEqual({ kind: 'derived', home: folder });
    const own = process.getuid!();
    vi.spyOn(process, 'getuid').mockReturnValue(own + 1);
    try {
      expect(() => resolveAccountProfileHome({ provider: 'claude', profileId })).toThrow(/no longer a folder of this user's/);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('checks the folder again right before each usage read, so one replaced during a Keychain miss is never opened', async () => {
    registerLiveTestSharedSignIns(signIns(), () => memoryStore());
    // An expired login in each place, so no read reaches the network, and one through the link would succeed.
    const stored = JSON.stringify({ claudeAiOauth: { accessToken: 'placeholder', expiresAt: 1 } });
    writeFileSync(join(folder, '.credentials.json'), stored);
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, '.credentials.json'), stored);
    // The real reader and file read; only the Keychain is stood in for, with no item for this folder, as on a Mac.
    let replaceDuringKeychainRead = false;
    const keychain = vi.spyOn(ClaudeCredentialsReader.prototype as unknown as { readFromKeychain: () => Promise<string | null> }, 'readFromKeychain')
      .mockImplementation(async () => {
        if (replaceDuringKeychainRead) { rmSync(folder, { recursive: true }); symlinkSync(elsewhere, folder); }
        return null;
      });
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const read = vi.spyOn(ClaudeCredentialsReader.prototype, 'read');
    try {
      const account = { ...memoryStore().getProfile('claude', 'legacy')!, id: profileId, label: 'claudeadapt-1-a1b2', isLegacy: false };
      Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' });
      const [probe] = buildAccountQuotaProbes('claude', [account], { readProvider: async () => null });
      Object.defineProperty(process, 'platform', platform);
      await probe!.probe({ signal: new AbortController().signal, force: true });
      await expect(read.mock.results[0]!.value).resolves.toEqual({ credential: null, reason: 'expired' });
      replaceDuringKeychainRead = true;
      await expect(probe!.probe({ signal: new AbortController().signal, force: true })).rejects.toThrow(/no longer a folder of this user's/);
      expect(keychain).toHaveBeenCalledTimes(2);
      await expect(read.mock.results[1]!.value).rejects.toThrow(/no longer a folder of this user's/);
    } finally {
      Object.defineProperty(process, 'platform', platform);
      vi.restoreAllMocks();
    }
  });

  /** The adapter's own spawnProcess, with only the real process start beneath it stood in for. */
  function adapterWith(env: Record<string, string>, envRemove: readonly string[] = []) {
    const adapter = new ClaudeCliAdapter({ accountProfileId: profileId, env, envRemove: [...envRemove] });
    const started = vi.spyOn(BaseCliAdapter.prototype as unknown as { spawnProcess: (args: string[]) => EventEmitter }, 'spawnProcess')
      .mockImplementation(() => new EventEmitter());
    const spawn = (args: string[]) => (adapter as unknown as { spawnProcess: (args: string[]) => EventEmitter }).spawnProcess(args);
    return { spawn, started };
  }

  it.each([
    ['replaced by a file', () => { rmSync(folder, { recursive: true }); writeFileSync(folder, ''); }],
    ['turned into a link', () => { renameSync(folder, join(root, 'elsewhere')); symlinkSync(join(root, 'elsewhere'), folder); }],
  ])('starts nothing more from a session made earlier once its folder is %s', (_label, change) => {
    registerLiveTestSharedSignIns(signIns(), () => memoryStore());
    const account = resolveClaudeAccountSpawnEnv({ accountRoute: route(profileId) });
    // The adapter keeps this env for every later process: a resident restart, a one-shot turn, a version check.
    const { spawn, started } = adapterWith(account.env, account.envRemove);
    try {
      spawn([]);
      expect(started).toHaveBeenCalledTimes(1);
      change();
      expect(() => spawn([])).toThrow(/no longer a folder of this user's/);
      expect(() => spawn(['--version'])).toThrow(/no longer a folder of this user's/);
      expect(started).toHaveBeenCalledTimes(1);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('reads no stored login from the folder once it has changed, before any process would start', async () => {
    registerLiveTestSharedSignIns(signIns(), () => memoryStore());
    const account = resolveClaudeAccountSpawnEnv({ accountRoute: route(profileId) });
    const adapter = new ClaudeCliAdapter({ accountProfileId: profileId, env: account.env, envRemove: [...account.envRemove] });
    rmSync(folder, { recursive: true });
    writeFileSync(folder, '');
    await expect((adapter as unknown as { prepareHandedInLogin: () => Promise<void> }).prepareHandedInLogin())
      .rejects.toThrow(/no longer a folder of this user's/);
  });

  it('reads no helper files from the folder of a running session once it has changed', () => {
    registerLiveTestSharedSignIns(signIns(), () => memoryStore());
    const account = resolveClaudeAccountSpawnEnv({ accountRoute: route(profileId) });
    const cwd = '/example/project';
    const helpers = join(folder, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), 'session-9', 'subagents');
    mkdirSync(helpers, { recursive: true });
    for (const id of ['helper1', 'helper2', 'helper3']) {
      writeFileSync(join(helpers, `agent-${id}.meta.json`), JSON.stringify({ agentType: 'general-purpose', spawnDepth: 1 }));
      writeFileSync(join(helpers, `agent-${id}.jsonl`), '{"type":"assistant"}\n');
    }
    const adapter = new ClaudeCliAdapter({
      workingDirectory: cwd, accountProfileId: profileId, env: account.env, envRemove: [...account.envRemove],
    });
    const samples = vi.fn();
    const outputs: Array<{ metadata?: Record<string, unknown> }> = [];
    adapter.on('subagent_usage', samples);
    adapter.on('output', (message) => outputs.push(message));
    const ingress = adapter as unknown as {
      processCliMessage(message: unknown): void;
      handleExit(code: number | null, signal: NodeJS.Signals | null): void;
    };
    const helper = (id: string, finish: boolean) => {
      ingress.processCliMessage({ type: 'system', subtype: 'task_started', task_type: 'local_agent', task_id: id, tool_use_id: `toolu_${id}`, session_id: 'session-9' });
      if (finish) {
        ingress.processCliMessage({ type: 'system', subtype: 'task_notification', task_id: id, usage: { total_tokens: 5, tool_uses: 1, duration_ms: 10 }, session_id: 'session-9' });
        flushClaudeSubagentUsage(adapter);
      }
    };
    const finalFor = (id: string) => samples.mock.calls.map((call) => call[0]).find((sample) => sample.final && sample.toolUseId === `toolu_${id}`);
    ingress.processCliMessage({ type: 'system', subtype: 'init', session_id: 'session-9' });

    helper('helper1', true);
    expect(finalFor('helper1')).toMatchObject({ agentType: 'general-purpose', depth: 1 });

    // The same files stay reachable through the link, so only the check keeps them unread.
    renameSync(folder, join(root, 'elsewhere'));
    symlinkSync(join(root, 'elsewhere'), folder);
    helper('helper2', true);
    expect(finalFor('helper2')).toBeDefined();
    expect(finalFor('helper2')).not.toHaveProperty('agentType');
    helper('helper3', false);
    ingress.handleExit(null, 'SIGKILL');
    const stopped = outputs.map((message) => message.metadata?.['stoppedHelpers']).find(Boolean) as Array<Record<string, unknown>>;
    expect(stopped).toEqual([expect.objectContaining({ toolUseId: 'toolu_helper3', agentId: 'helper3' })]);
    expect(stopped[0]).not.toHaveProperty('transcriptPath');
  });

  it.each([
    ['replaced by a file', () => { rmSync(folder, { recursive: true }); writeFileSync(folder, ''); }],
    ['turned into a link', () => { renameSync(folder, join(root, 'elsewhere')); symlinkSync(join(root, 'elsewhere'), folder); }],
  ])('writes no further turn to a running session once its folder is %s', async (_label, change) => {
    registerLiveTestSharedSignIns(signIns(), () => memoryStore());
    const account = resolveClaudeAccountSpawnEnv({ accountRoute: route(profileId) });
    const adapter = new ClaudeCliAdapter({ accountProfileId: profileId, env: account.env, envRemove: [...account.envRemove] });
    // The running process, as far as a turn goes: the real send paths write each turn through this.
    const formatter = { isWritable: () => true, sendMessage: vi.fn(async () => undefined), sendRaw: vi.fn(async () => undefined) };
    (adapter as unknown as { formatter: unknown }).formatter = formatter;
    await adapter.sendInput('turn one');
    expect(formatter.sendMessage).toHaveBeenCalledTimes(1);
    change();
    await expect(adapter.sendInput('turn two')).rejects.toThrow(/no longer a folder of this user's/);
    await expect(adapter.sendRaw('turn three')).rejects.toThrow(/no longer a folder of this user's/);
    expect(formatter.sendMessage).toHaveBeenCalledTimes(1);
    expect(formatter.sendRaw).not.toHaveBeenCalled();
  });

  it('sends no compaction request to a running session once its folder has changed', async () => {
    registerLiveTestSharedSignIns(signIns(), () => memoryStore());
    const account = resolveClaudeAccountSpawnEnv({ accountRoute: route(profileId) });
    const adapter = new ClaudeCliAdapter({
      residentClaude: true, accountProfileId: profileId, env: account.env, envRemove: [...account.envRemove],
    });
    const writes: string[] = [];
    const stdin = new Writable({ write(chunk, _encoding, done) { writes.push(chunk.toString()); done(); } });
    // A running resident process, as far as compaction goes: it writes its request through this pipe.
    Object.assign(adapter, {
      process: { stdin }, formatter: new InputFormatter(stdin),
      cachedCliStatus: { available: true, version: CLAUDE_NATIVE_COMPACT_MIN_VERSION },
    });
    expect(adapter.getRuntimeCapabilities().supportsNativeCompaction).toBe(true);
    renameSync(folder, join(root, 'elsewhere'));
    symlinkSync(join(root, 'elsewhere'), folder);
    try {
      const outcome = await Promise.race([adapter.compactContext(), new Promise((done) => setTimeout(() => done('still waiting'), 200))]);
      expect(outcome).toBe(false);
      expect(writes).toEqual([]);
      expect(adapter.isProviderCompacting()).toBe(false);
    } finally {
      (adapter as unknown as { nativeCompaction: { cancel(): void } }).nativeCompaction.cancel();
      stdin.destroy();
    }
  });

  it('writes no one-shot turn once its folder changes while attachments are prepared after the process started', async () => {
    registerLiveTestSharedSignIns(signIns(), () => memoryStore());
    const account = resolveClaudeAccountSpawnEnv({ accountRoute: route(profileId) });
    const adapter = new ClaudeCliAdapter({
      workingDirectory: root, accountProfileId: profileId, env: account.env, envRemove: [...account.envRemove],
    });
    const writes: string[] = [];
    const stdin = new Writable({ write(chunk, _encoding, done) { writes.push(chunk.toString()); done(); } });
    const child = Object.assign(new EventEmitter(), { pid: 12345, stdin, stdout: null, stderr: null });
    const internals = adapter as unknown as { prepareHandedInLogin(): Promise<void>; buildArgs(): string[] };
    Object.assign(adapter, { cachedCliStatus: { available: true, version: '2.1.310' } });
    vi.spyOn(internals, 'prepareHandedInLogin').mockResolvedValue(undefined);
    vi.spyOn(internals, 'buildArgs').mockReturnValue([]);
    const started = vi.spyOn(BaseCliAdapter.prototype as unknown as { spawnProcess: (args: string[]) => EventEmitter }, 'spawnProcess')
      .mockReturnValue(child);
    vi.spyOn(adapter, 'terminate').mockImplementation(async () => { child.emit('close', 1); });
    let preparingStarted!: () => void;
    const preparing = new Promise<void>((done) => { preparingStarted = done; });
    let finishPreparing!: () => void;
    const prepared = new Promise<[]>((done) => { finishPreparing = () => done([]); });
    processAttachments.mockImplementationOnce(() => { preparingStarted(); return prepared; });
    try {
      const turn = adapter.sendMessage({
        role: 'user', content: 'turn', attachments: [{ type: 'file', content: 'eA==', name: 'note.txt', mimeType: 'text/plain' }],
      }).catch((error: unknown) => error);
      await preparing;
      expect(started).toHaveBeenCalledTimes(1);
      renameSync(folder, join(root, 'elsewhere'));
      symlinkSync(join(root, 'elsewhere'), folder);
      finishPreparing();
      await new Promise((done) => setImmediate(done));
      child.emit('close', 1);
      expect(String(await turn)).toMatch(/no longer a folder of this user's/);
      expect(writes).toEqual([]);
    } finally {
      finishPreparing();
      stdin.destroy();
      vi.restoreAllMocks();
    }
  });

  it('starts nothing from a session made with another folder than the copy now has for that account', () => {
    registerLiveTestSharedSignIns(signIns(), () => memoryStore());
    const { spawn, started } = adapterWith({ CLAUDE_CONFIG_DIR: join(root, 'other') });
    try {
      expect(() => spawn([])).toThrow(/different Claude sign-in folder/);
      expect(started).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('never runs on another computer', () => {
    registerLiveTestSharedSignIns(signIns(), () => memoryStore());
    expect(() => resolveClaudeAccountSpawnEnv({ accountRoute: route(profileId) }, 'remote')).toThrow(/cannot run on another computer/);
  });

  it('gives no sign-in command, which would sign in over the borrowed folder', () => {
    registerLiveTestSharedSignIns(signIns(), () => memoryStore());
    for (const platform of ['darwin', 'win32'] as const) {
      expect(() => buildClaudeProfileLoginCommand(profileId, platform, 'replay')).toThrow(/cannot be signed in from a test copy/);
    }
    expect(readdirSync(folder)).toEqual([]);
  });

  it('cannot be impersonated by an account added with a look-alike label', () => {
    for (const label of ['ltshared--claudeadapt', 'LTShared -- x', 'ltshared', 'ltshared-']) {
      expect(isLiveTestSharedSignInId(deriveProviderAccountProfileId(label, [])), label).toBe(false);
    }
  });

  it('takes a folder name up to the length that still makes a valid account ID', () => {
    const longest = 'a'.repeat(53);
    expect(LIVE_TEST_SHARED_SIGN_IN_FOLDER_PATTERN.test(longest)).toBe(true);
    expect(LIVE_TEST_SHARED_SIGN_IN_FOLDER_PATTERN.test(`${longest}a`)).toBe(false);
    const store = memoryStore();
    registerLiveTestSharedSignIns([{ folder: longest, home: folder }], () => store);
    expect(claudeIds(store)).toContain(`ltshared--${longest}`);
  });
});
