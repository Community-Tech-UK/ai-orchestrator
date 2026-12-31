/**
 * Node-local sign-in health for Claude, Codex and OpenCode/MiMo account
 * profiles.
 *
 * - Claude: `claude auth status --json` with the profile's `CLAUDE_CONFIG_DIR`
 *   (no network). The reported `configDirectory` must equal the derived home
 *   byte for byte: Claude Code keys the Keychain item on the raw string, so a
 *   drifted path would read a different (or empty) sign-in. Its
 *   `loginExpiresAt` (when the sign-in itself ends) is carried on the status.
 * - Codex: the profile's `auth.json` exists and its top-level `auth_mode` is
 *   `chatgpt`. Only that one field is picked from a size-bounded read; the
 *   file holds refresh tokens and is never logged, returned or retained.
 *   Identity (email, account id) comes from the short-lived app-server probe,
 *   recorded here via `rememberObservedIdentity`.
 * - OpenCode/MiMo: `opencode auth list` lists the derived provider name
 *   (`aio-mimo-<profileId>`, or the region name for the legacy profile) —
 *   names only, never values. No identity can be read from a key, so identity
 *   is the user's label and `identity-mismatch` never occurs.
 *
 * Never throws for an unreadable profile: `unavailable` blocks a spawn just as
 * firmly. Results are cached for 30 s per (provider, profile, node).
 */

import { execFile } from 'child_process';
import { readFile, stat } from 'fs/promises';
import { homedir } from 'os';
import { join } from 'path';
import type {
  AccountBindingState,
  AccountBindingStatus,
  PooledProvider,
  ProviderAccountProfile,
} from '../../../shared/types/provider-account.types';
import { BINDING_CHECK_TIMEOUT, opencodeAccountProviderName } from '../../../shared/types/provider-account.types';
import { resolveLiveTestClaudeStandIn } from '../../app/live-test-context';
import { buildCliSpawnOptions } from '../../cli/cli-environment';
import { resolveAccountProfileHome, type AccountProfileHome } from '../../cli/adapters/account-pool/provider-account-home-resolver';
import { CLAUDE_STRIPPED_AUTH_ENV_VARS, legacyClaudeConfigDir } from '../../cli/adapters/adapter-spawn-helpers';
import { readSelectedOpenCodeAuthList } from '../opencode-auth-command';
import { parseOpenCodeAuthCredentialNames, parseOpenCodeAuthList, openCodeAuthNamesFor } from '../opencode-auth-status';
import { getSafeEnvForTrustedProcess } from '../../security/env-filter';
import { getLogger } from '../../logging/logger';
import { emitProviderAccountEvent } from './provider-account-events';
import { isLiveTestStandInAccountId } from './live-test-stand-in-accounts';

const logger = getLogger('ProviderAccountBinding');

export const LOCAL_ACCOUNT_NODE_ID = 'local';
const BINDING_CACHE_TTL_MS = 30_000;
const CLAUDE_AUTH_STATUS_TIMEOUT_MS = 8_000;
export const MAX_CODEX_AUTH_BYTES = 64 * 1024;

export interface ObservedAccountIdentity {
  identity: string;
  accountKey?: string | null;
  planLabel?: string | null;
}

export interface ClaudeAuthStatusResult {
  exitCode: number | null;
  stdout: string;
  timedOut: boolean;
}

export interface ProviderAccountBindingDeps {
  resolveHome?: (params: { provider: PooledProvider; profileId: string }) => AccountProfileHome;
  runClaudeAuthStatus?: (env: NodeJS.ProcessEnv) => Promise<ClaudeAuthStatusResult>;
  readCodexAuthHead?: (home: string) => Promise<string | null>;
  legacyCodexHome?: () => string;
  /** Raw `opencode auth list` output, or null when it cannot be read. Names only. */
  readOpenCodeAuthList?: () => Promise<string | null>;
  now?: () => number;
}

interface CacheEntry {
  status: AccountBindingStatus;
  cachedAt: number;
}

function sameIdentity(a: string | null | undefined, b: string | null | undefined): boolean {
  return Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase());
}

function runClaudeAuthStatusWith(command: string, env: NodeJS.ProcessEnv): Promise<ClaudeAuthStatusResult> {
  return new Promise((resolve) => {
    execFile(
      command,
      ['auth', 'status', '--json'],
      { timeout: CLAUDE_AUTH_STATUS_TIMEOUT_MS, maxBuffer: 256 * 1024, ...buildCliSpawnOptions(env) },
      (error, stdout) => {
        const failure = error as (NodeJS.ErrnoException & { killed?: boolean; code?: number | string }) | null;
        resolve({
          exitCode: failure ? (typeof failure.code === 'number' ? failure.code : null) : 0,
          stdout: typeof stdout === 'string' ? stdout : String(stdout ?? ''),
          timedOut: Boolean(failure?.killed),
        });
      },
    );
  });
}

function defaultRunClaudeAuthStatus(env: NodeJS.ProcessEnv): Promise<ClaudeAuthStatusResult> {
  return runClaudeAuthStatusWith('claude', env);
}

/** A live-test stand-in account asks the stand-in or nothing: with it gone the account is simply not signed in. */
function runStandInAuthStatus(env: NodeJS.ProcessEnv): Promise<ClaudeAuthStatusResult> {
  const standIn = resolveLiveTestClaudeStandIn();
  return standIn ? runClaudeAuthStatusWith(standIn, env) : Promise.resolve({ exitCode: 1, stdout: '', timedOut: false });
}

async function defaultReadCodexAuthHead(home: string): Promise<string | null> {
  const path = join(home, 'auth.json');
  try {
    const stats = await stat(path);
    if (!stats.isFile()) return null;
    if (stats.size > MAX_CODEX_AUTH_BYTES) return '';
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * `opencode auth list` through the shared process gate (it opens OpenCode's
 * database). The output lists provider names/labels and counts only.
 */

export class ProviderAccountBindingService {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<AccountBindingStatus>>();
  private readonly observed = new Map<string, ObservedAccountIdentity>();

  constructor(private readonly deps: ProviderAccountBindingDeps = {}) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private key(provider: PooledProvider, profileId: string, nodeId: string): string {
    return `${nodeId}::${provider}::${profileId}`;
  }

  invalidate(provider?: PooledProvider, profileId?: string, nodeId: string = LOCAL_ACCOUNT_NODE_ID): void {
    if (!provider || !profileId) {
      this.cache.clear();
      return;
    }
    this.cache.delete(this.key(provider, profileId, nodeId));
  }

  /** Last cached status, without running a check. */
  getCached(provider: PooledProvider, profileId: string, nodeId: string = LOCAL_ACCOUNT_NODE_ID): AccountBindingStatus | null {
    const entry = this.cache.get(this.key(provider, profileId, nodeId));
    return entry && this.now() - entry.cachedAt < BINDING_CACHE_TTL_MS ? entry.status : null;
  }

  /** Identity observed out-of-band (the Codex app-server probe). Not a secret. */
  rememberObservedIdentity(
    provider: PooledProvider,
    profileId: string,
    identity: ObservedAccountIdentity,
    nodeId: string = LOCAL_ACCOUNT_NODE_ID,
  ): void {
    this.observed.set(this.key(provider, profileId, nodeId), identity);
    this.cache.delete(this.key(provider, profileId, nodeId));
  }

  getObservedIdentity(provider: PooledProvider, profileId: string, nodeId: string = LOCAL_ACCOUNT_NODE_ID): ObservedAccountIdentity | null {
    return this.observed.get(this.key(provider, profileId, nodeId)) ?? null;
  }

  /**
   * `force`: run a new check, ignoring both the cached answer and any check already running (after a sign-in).
   * `retryTimeout`: a second look after a check ran out of time. A cached timeout is not reused, but any other cached
   * answer is (another session's second look may just have got one), and a check already running is shared.
   */
  async checkBinding(
    profile: ProviderAccountProfile,
    nodeId: string = LOCAL_ACCOUNT_NODE_ID,
    options: { force?: boolean; retryTimeout?: boolean } = {},
  ): Promise<AccountBindingStatus> {
    const key = this.key(profile.provider, profile.id, nodeId);
    if (!options.force) {
      const cached = this.getCached(profile.provider, profile.id, nodeId);
      if (cached && !(options.retryTimeout && cached.errorCode === BINDING_CHECK_TIMEOUT)) return cached;
      const pending = this.inFlight.get(key);
      if (pending) return pending;
    }
    const run: Promise<AccountBindingStatus> = this.runCheck(profile, nodeId)
      .then((status) => {
        // An older check finishing after a newer one must not replace the newer answer.
        if (this.inFlight.get(key) === run) this.cache.set(key, { status, cachedAt: this.now() });
        emitProviderAccountEvent({
          event: 'account_binding_checked',
          provider: profile.provider,
          profileId: profile.id,
          nodeId,
          state: status.state,
        });
        return status;
      })
      // A forced check can start while another is running: only the newest may clear the entry.
      .finally(() => { if (this.inFlight.get(key) === run) this.inFlight.delete(key); });
    this.inFlight.set(key, run);
    return run;
  }

  private build(
    profile: ProviderAccountProfile,
    nodeId: string,
    state: AccountBindingState,
    extra: Partial<Pick<AccountBindingStatus, 'observedIdentity' | 'observedAccountKey' | 'observedPlan' | 'loginExpiresAt' | 'errorCode'>> = {},
  ): AccountBindingStatus {
    return {
      provider: profile.provider,
      profileId: profile.id,
      nodeId,
      state,
      checkedAt: this.now(),
      ...Object.fromEntries(Object.entries(extra).filter(([, value]) => value !== undefined && value !== null)),
    };
  }

  private resolveHome(profile: ProviderAccountProfile): AccountProfileHome {
    const resolve = this.deps.resolveHome
      ?? ((params) => resolveAccountProfileHome(params, { createIfMissing: false }));
    return resolve({ provider: profile.provider, profileId: profile.id });
  }

  private async runCheck(profile: ProviderAccountProfile, nodeId: string): Promise<AccountBindingStatus> {
    if (profile.provider === 'opencode') {
      // OpenCode keeps one key store for every account: no per-account home to
      // resolve or verify.
      try {
        return await this.checkOpenCode(profile, nodeId);
      } catch (error) {
        logger.warn('Account binding check failed', {
          provider: profile.provider,
          profileId: profile.id,
          code: (error as NodeJS.ErrnoException | undefined)?.code,
        });
        return this.build(profile, nodeId, 'unavailable', { errorCode: 'check-failed' });
      }
    }
    let home: AccountProfileHome;
    try {
      home = this.resolveHome(profile);
    } catch {
      return this.build(profile, nodeId, 'unavailable', { errorCode: 'home-unresolvable' });
    }
    try {
      return profile.provider === 'claude'
        ? await this.checkClaude(profile, nodeId, home)
        : await this.checkCodex(profile, nodeId, home);
    } catch (error) {
      logger.warn('Account binding check failed', {
        provider: profile.provider,
        profileId: profile.id,
        code: (error as NodeJS.ErrnoException | undefined)?.code,
      });
      return this.build(profile, nodeId, 'unavailable', { errorCode: 'check-failed' });
    }
  }

  /**
   * An OpenCode/MiMo account is authenticated when `opencode auth list` lists
   * its derived provider name (probe finding P3: `aio-mimo-*` prints its id,
   * the built-in region providers their display label). Names only; the key
   * value is never read. No identity can be read from a key, so identity is
   * the user's label and a mismatch is undetectable here.
   */
  private async checkOpenCode(profile: ProviderAccountProfile, nodeId: string): Promise<AccountBindingStatus> {
    const output = await (this.deps.readOpenCodeAuthList ?? readSelectedOpenCodeAuthList)();
    if (output === null) {
      return this.build(profile, nodeId, 'unavailable', { errorCode: 'auth-list-unreadable' });
    }
    if (parseOpenCodeAuthList(output) === null) {
      return this.build(profile, nodeId, 'unavailable', { errorCode: 'unexpected-output' });
    }
    const names = parseOpenCodeAuthCredentialNames(output);
    let providerName: string;
    try {
      providerName = opencodeAccountProviderName(profile);
    } catch {
      return this.build(profile, nodeId, 'unavailable', { errorCode: 'no-region' });
    }
    const listed = openCodeAuthNamesFor(providerName).some((name) => names.includes(name));
    if (!listed) {
      return this.build(profile, nodeId, 'unauthenticated', { errorCode: 'no-auth' });
    }
    return this.build(profile, nodeId, 'authenticated');
  }

  private async checkClaude(
    profile: ProviderAccountProfile,
    nodeId: string,
    home: AccountProfileHome,
  ): Promise<AccountBindingStatus> {
    const env: NodeJS.ProcessEnv = { ...getSafeEnvForTrustedProcess() };
    delete env['CLAUDECODE'];
    for (const key of CLAUDE_STRIPPED_AUTH_ENV_VARS) delete env[key];
    const configDir = home.kind === 'derived' ? home.home : legacyClaudeConfigDir();
    if (configDir !== undefined) env['CLAUDE_CONFIG_DIR'] = configDir;

    const run = isLiveTestStandInAccountId(profile.id)
      ? runStandInAuthStatus
      : this.deps.runClaudeAuthStatus ?? defaultRunClaudeAuthStatus;
    const result = await run(env);
    if (result.timedOut) {
      return this.build(profile, nodeId, 'unavailable', { errorCode: BINDING_CHECK_TIMEOUT });
    }
    let parsed: Record<string, unknown> | null = null;
    try {
      const value: unknown = JSON.parse(result.stdout);
      parsed = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
    } catch {
      parsed = null;
    }
    if (!parsed || typeof parsed['loggedIn'] !== 'boolean') {
      return result.exitCode === 1
        ? this.build(profile, nodeId, 'unauthenticated', { errorCode: 'not-logged-in' })
        : this.build(profile, nodeId, 'unavailable', { errorCode: 'unexpected-output' });
    }
    if (home.kind === 'derived' && typeof parsed['configDirectory'] === 'string'
      && parsed['configDirectory'] !== home.home) {
      return this.build(profile, nodeId, 'unavailable', { errorCode: 'config-dir-mismatch' });
    }
    if (parsed['loggedIn'] !== true) {
      return this.build(profile, nodeId, 'unauthenticated', { errorCode: 'not-logged-in' });
    }
    const email = typeof parsed['email'] === 'string' ? parsed['email'].slice(0, 320) : undefined;
    const orgId = typeof parsed['orgId'] === 'string' ? parsed['orgId'].slice(0, 128) : undefined;
    const plan = typeof parsed['subscriptionType'] === 'string' ? parsed['subscriptionType'].slice(0, 64) : undefined;
    const authMethod = typeof parsed['authMethod'] === 'string' ? parsed['authMethod'] : undefined;
    if (home.kind === 'derived' && authMethod !== undefined && authMethod !== 'claude.ai') {
      // A derived profile exists to hold a subscription sign-in; anything else
      // (an API key helper, a cloud provider) is not what the pool assumes.
      return this.build(profile, nodeId, 'unavailable', { errorCode: 'not-subscription-auth', observedPlan: plan });
    }
    const expiresAt = typeof parsed['loginExpiresAt'] === 'string' ? Date.parse(parsed['loginExpiresAt']) : Number.NaN;
    const loginExpiresAt = Number.isFinite(expiresAt) ? expiresAt : undefined;
    const extra = { observedIdentity: email, observedAccountKey: orgId, observedPlan: plan, loginExpiresAt };
    if (profile.expectedIdentity !== null && email && !sameIdentity(email, profile.expectedIdentity)) {
      return this.build(profile, nodeId, 'identity-mismatch', { ...extra, errorCode: 'identity-mismatch' });
    }
    return this.build(profile, nodeId, 'authenticated', extra);
  }

  private async checkCodex(
    profile: ProviderAccountProfile,
    nodeId: string,
    home: AccountProfileHome,
  ): Promise<AccountBindingStatus> {
    const dir = home.kind === 'derived'
      ? home.home
      : (this.deps.legacyCodexHome?.() || process.env['CODEX_HOME']?.trim()
        || join(process.env['HOME'] || process.env['USERPROFILE'] || homedir(), '.codex'));
    const raw = await (this.deps.readCodexAuthHead ?? defaultReadCodexAuthHead)(dir);
    if (raw === null) {
      return this.build(profile, nodeId, 'unauthenticated', { errorCode: 'no-auth' });
    }
    let authMode: string | null = null;
    try {
      const value: unknown = JSON.parse(raw);
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const mode = (value as Record<string, unknown>)['auth_mode'];
        authMode = typeof mode === 'string' ? mode.toLowerCase() : null;
      }
    } catch {
      authMode = null;
    }
    if (authMode === null) {
      return this.build(profile, nodeId, 'unavailable', { errorCode: 'auth-unreadable' });
    }
    if (home.kind === 'derived' && !authMode.includes('chatgpt')) {
      return this.build(profile, nodeId, 'unavailable', { errorCode: 'not-chatgpt-auth' });
    }
    const observed = this.getObservedIdentity('codex', profile.id, nodeId);
    const extra = {
      observedIdentity: observed?.identity,
      observedAccountKey: observed?.accountKey ?? undefined,
      observedPlan: observed?.planLabel ?? undefined,
    };
    if (profile.expectedIdentity !== null && observed?.identity && !sameIdentity(observed.identity, profile.expectedIdentity)) {
      return this.build(profile, nodeId, 'identity-mismatch', { ...extra, errorCode: 'identity-mismatch' });
    }
    return this.build(profile, nodeId, 'authenticated', extra);
  }
}

let instance: ProviderAccountBindingService | null = null;

export function getProviderAccountBindingService(): ProviderAccountBindingService {
  if (!instance) {
    instance = new ProviderAccountBindingService();
  }
  return instance;
}

export function _resetProviderAccountBindingServiceForTesting(next?: ProviderAccountBindingService): void {
  instance = next ?? null;
}
