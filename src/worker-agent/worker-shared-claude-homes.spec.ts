import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../main/logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }),
}));

import {
  getAccountProfilesRoot,
  setSharedClaudeAccountHomes,
  sharedClaudeAccountIds,
} from '../main/cli/adapters/account-pool/provider-account-home-resolver';
import { ProviderAccountBindingService } from '../main/providers/account-pool/provider-account-binding-service';
import { listWorkerAccountProfileIds, materializeWorkerAccountRoute } from './worker-account-route';
import { loadWorkerConfig } from './worker-config';

/** A worker's config names the folder of this computer's own Harness, and its sessions run on that sign-in. */
describe('claudeAccountHomes in a worker config file', () => {
  let dir: string;
  let otherHome: string;
  let previousRoot: string | undefined;

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aio-shared-claude-')));
    otherHome = path.join(dir, 'other harness', 'work-9999');
    fs.mkdirSync(otherHome, { recursive: true });
    previousRoot = process.env['AI_ORCHESTRATOR_STATE_ROOT'];
    process.env['AI_ORCHESTRATOR_STATE_ROOT'] = path.join(dir, 'worker');
  });
  afterEach(() => {
    setSharedClaudeAccountHomes(undefined);
    if (previousRoot === undefined) delete process.env['AI_ORCHESTRATOR_STATE_ROOT'];
    else process.env['AI_ORCHESTRATOR_STATE_ROOT'] = previousRoot;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function write(claudeAccountHomes: unknown): string {
    const file = path.join(dir, 'worker-node.json');
    fs.writeFileSync(file, JSON.stringify({ nodeId: '11111111-1111-4111-8111-111111111111', name: 'spec', workingDirectories: [dir], claudeAccountHomes }));
    return file;
  }

  /** Only the shared folder is signed in, as `email`. */
  function check(email: string) {
    const folders: (string | undefined)[] = [];
    const service = new ProviderAccountBindingService({
      runClaudeAuthStatus: async (env) => {
        const configDirectory = env['CLAUDE_CONFIG_DIR'];
        folders.push(configDirectory);
        return { exitCode: 0, timedOut: false, stdout: JSON.stringify({ loggedIn: configDirectory === otherHome, configDirectory, authMethod: 'claude.ai', email }) };
      },
    });
    return { folders, binding: (profile: Parameters<typeof service.checkBinding>[0], nodeId: string) => service.checkBinding(profile, nodeId, { force: true }) };
  }
  const route = { provider: 'claude', profileId: 'work-1111', expectedIdentity: 'work@example.com' };

  it('runs and reports the account on that sign-in, and survives the config being saved back', async () => {
    const file = write({ 'work-1111': otherHome });
    setSharedClaudeAccountHomes(loadWorkerConfig(file).claudeAccountHomes);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).claudeAccountHomes).toEqual({ 'work-1111': otherHome });

    const { folders, binding } = check('work@example.com');
    await expect(materializeWorkerAccountRoute('claude', route, binding)).resolves.toMatchObject({ profileId: 'work-1111' });
    expect(folders).toEqual([otherHome]);
    // Listed though this worker has no folder of its own yet, so the controller hears about the sign-in.
    expect(listWorkerAccountProfileIds(getAccountProfilesRoot, sharedClaudeAccountIds())).toEqual({ claude: ['work-1111'] });
  });

  it('lists an account once when the worker also has an old empty folder for it', () => {
    setSharedClaudeAccountHomes({ 'work-1111': otherHome });
    fs.mkdirSync(path.join(dir, 'worker', 'claude-cli-profiles', 'work-1111'), { recursive: true });
    expect(listWorkerAccountProfileIds(getAccountProfilesRoot, sharedClaudeAccountIds())).toEqual({ claude: ['work-1111'] });
  });

  it('still refuses the account when that folder is signed in as someone else', async () => {
    setSharedClaudeAccountHomes({ 'work-1111': otherHome });
    await expect(materializeWorkerAccountRoute('claude', route, check('else@example.com').binding)).rejects.toThrow(/signed in as a different account/);
  });

  it.each([
    ['a relative path', { 'work-1111': 'claude-cli-profiles/work-9999' }],
    ['an unsafe id', { '../work': '/tmp/work' }],
    ['the default sign-in', { legacy: '/tmp/work' }],
    ['a list', ['/tmp/work']],
    ['a non-text path', { 'work-1111': 7 }],
  ])('refuses to load %s', (_name, homes) => {
    expect(() => loadWorkerConfig(write(homes))).toThrow(/claudeAccountHomes/);
  });
});
