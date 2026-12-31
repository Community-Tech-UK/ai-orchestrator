/**
 * Profile and pool-policy mutation for provider account pools.
 *
 * The Accounts page's write path for `providerAccountProfiles` and
 * `providerAccountPools`. Both settings are closed to the safe `set_setting`
 * tool, so the Settings UI reaches this over IPC. The privileged settings
 * command (opened 2026-12-04) writes the two keys whole, after the same schema
 * checks and this store's rules (`provider-account-list-rules.ts`), and the
 * app's settings-change hook then calls `notifyProviderAccountsChanged` for it.
 *
 * Every mutation re-validates the WHOLE resulting array through the shared Zod
 * schema before persisting, so a pool invariant (unique priority, legacy id,
 * profile cap) cannot be broken by a partial update that looked locally fine.
 */

import { randomBytes } from 'crypto';
import {
  ProviderAccountPoolsSchema,
  ProviderAccountProfilesSchema,
} from '@contracts/schemas/provider-account';
import type {
  AccountAutomationPolicy,
  ClaudeOneYearTokenRecord,
  OpenCodeAccountRegion,
  PooledProvider,
  ProviderAccountPoolPolicy,
  ProviderAccountPools,
  ProviderAccountProfile,
} from '../../../shared/types/provider-account.types';
import {
  ACCOUNT_CHROME_PROFILE_PATTERN,
  LEGACY_ACCOUNT_PROFILE_ID,
  MAX_PROFILES_PER_PROVIDER,
  POOLED_PROVIDERS,
  PROVIDER_ACCOUNT_PROFILE_ID_PATTERN,
  clonePoolPolicy,
  DEFAULT_ACCOUNT_POOL_POLICY,
  hasPooledAccount,
  isPooledProvider,
  pooledProviderLabel,
} from '../../../shared/types/provider-account.types';
import { getSettingsManager } from '../../core/config/settings-manager';
import { getLogger } from '../../logging/logger';

const logger = getLogger('ProviderAccountStore');

/** A request this store's rules refuse, in a plain sentence. A failed settings write is not one and keeps its own error. */
export class ProviderAccountRuleError extends Error {}

export interface ProviderAccountStoreDeps {
  read?: () => { profiles: ProviderAccountProfile[]; pools: Partial<ProviderAccountPools> };
  write?: (update: { profiles?: ProviderAccountProfile[]; pools?: ProviderAccountPools }) => void;
  now?: () => number;
  /** Suffix that keeps a derived profile id (and so its home) never reused. */
  randomSuffix?: () => string;
}

type ChangeListener = () => void;
const changeListeners = new Set<ChangeListener>();

/**
 * Subscribe to profile/pool changes. The routing and binding services use this
 * to drop cached decisions, which avoids an import cycle with the store.
 */
export function onProviderAccountsChanged(listener: ChangeListener): () => void {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

/**
 * Tell the listeners the profiles or pool policy changed. The store does it after its own writes; the privileged
 * settings command writes the two keys without the store, so the app's settings-change hook calls this for it.
 */
export function notifyProviderAccountsChanged(): void {
  for (const listener of changeListeners) {
    try {
      listener();
    } catch (error) {
      logger.warn('Account pool change listener failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

function defaultRandomSuffix(): string {
  return randomBytes(3).toString('hex').slice(0, 4);
}

/**
 * Turn a user-facing label into a safe slug with a random suffix. The suffix is
 * deliberate: the id names the profile home, and `codex login` revokes whatever
 * a home already holds, so a removed-and-re-added account must never land on a
 * previous home (spec invariant 11).
 */
export function deriveProviderAccountProfileId(
  label: string,
  taken: readonly string[],
  randomSuffix: () => string = defaultRandomSuffix,
  idStem?: string,
): string {
  const base = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const seed = PROVIDER_ACCOUNT_PROFILE_ID_PATTERN.test(base) && base !== LEGACY_ACCOUNT_PROFILE_ID
    ? base
    : 'account';
  const stem = idStem ?? `${seed}-`;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const candidate = `${stem}${randomSuffix()}`;
    if (PROVIDER_ACCOUNT_PROFILE_ID_PATTERN.test(candidate) && !taken.includes(candidate)) {
      return candidate;
    }
  }
  throw new ProviderAccountRuleError('Could not derive a unique account profile ID.');
}

export interface CreateProviderAccountInput {
  provider: PooledProvider;
  label: string;
  automationPolicy?: AccountAutomationPolicy;
  /** OpenCode/MiMo only and required there: the Token Plan region. */
  region?: OpenCodeAccountRegion;
  /** OpenCode/MiMo only: Chrome profile folder for the allowance read (Decision 8). */
  chromeProfile?: string;
  /** Codex only: the identity a device login must end signed in as; later checked against the native sign-in. */
  expectedIdentity?: string;
  /** Codex only: see `ProviderAccountProfile.liveTestFixture`. */
  liveTestFixture?: true;
}

export interface UpdateProviderAccountInput {
  label?: string;
  enabled?: boolean;
  automationPolicy?: AccountAutomationPolicy;
  /** OpenCode/MiMo only: Chrome profile folder for the allowance read (Decision 8).
   *  `null` removes the explicit association; added accounts then have no allowance reader. */
  chromeProfile?: string | null;
  /** Give (true) or withdraw (false) the standing sign-in approval. Withdrawing signs nothing out. */
  signInApproval?: boolean;
  /** Claude only: use (true) or stop using (false) the account's one-year token. Needs a minted token to turn on. */
  claudeTokenSwitchedOver?: boolean;
  /** Let (true) or stop (false) Harness spending this account's spare weekly usage. Stopping removes the field. */
  useSpareUsage?: boolean;
}

export type ProviderAccountPoolPolicyPatch = Partial<Omit<ProviderAccountPoolPolicy, 'preemptive' | 'acknowledgedOwnershipAt'>> & {
  preemptive?: Partial<ProviderAccountPoolPolicy['preemptive']>;
};

export class ProviderAccountStore {
  constructor(private readonly deps: ProviderAccountStoreDeps = {}) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private read(): { profiles: ProviderAccountProfile[]; pools: ProviderAccountPools } {
    const raw = this.deps.read
      ? this.deps.read()
      : (() => {
          const settings = getSettingsManager().getAll();
          return {
            profiles: Array.isArray(settings.providerAccountProfiles) ? settings.providerAccountProfiles : [],
            pools: (settings.providerAccountPools ?? {}) as Partial<ProviderAccountPools>,
          };
        })();
    return { profiles: [...raw.profiles], pools: normalizePools(raw.pools) };
  }

  private persist(update: { profiles?: ProviderAccountProfile[]; pools?: ProviderAccountPools }): void {
    const current = this.read();
    const profiles = update.profiles ?? current.profiles;
    const pools = update.pools ?? current.pools;

    const parsedProfiles = ProviderAccountProfilesSchema.safeParse(profiles);
    if (!parsedProfiles.success) {
      throw new ProviderAccountRuleError(
        `Account profiles would become invalid: ${parsedProfiles.error.issues.map((issue) => issue.message).join('; ')}`,
      );
    }
    const parsedPools = ProviderAccountPoolsSchema.safeParse(pools);
    if (!parsedPools.success) {
      throw new ProviderAccountRuleError(
        `Account pool policy would become invalid: ${parsedPools.error.issues.map((issue) => issue.message).join('; ')}`,
      );
    }

    if (this.deps.write) {
      this.deps.write({
        ...(update.profiles ? { profiles: parsedProfiles.data } : {}),
        ...(update.pools ? { pools: parsedPools.data } : {}),
      });
    } else {
      const manager = getSettingsManager();
      if (update.profiles) manager.set('providerAccountProfiles', parsedProfiles.data);
      if (update.pools) manager.set('providerAccountPools', parsedPools.data);
    }

    notifyProviderAccountsChanged();
  }

  /** Profiles, optionally for one provider, in priority order. */
  listProfiles(provider?: PooledProvider): ProviderAccountProfile[] {
    return this.read().profiles
      .filter((profile) => !provider || profile.provider === provider)
      .sort((a, b) => a.priority - b.priority);
  }

  getProfile(provider: PooledProvider, profileId: string): ProviderAccountProfile | null {
    return this.read().profiles.find((profile) => profile.provider === provider && profile.id === profileId) ?? null;
  }

  /**
   * True when the provider has a pool account (`hasPooledAccount`). This is
   * the condition under which a spawn without a resolved route is refused: with
   * only the legacy profile the app behaves exactly as it did before pools.
   */
  hasNonLegacyProfiles(provider: PooledProvider): boolean {
    return hasPooledAccount(this.read().profiles.filter((profile) => profile.provider === provider));
  }

  getPoolPolicy(provider: PooledProvider): ProviderAccountPoolPolicy {
    return clonePoolPolicy(this.read().pools[provider]);
  }

  getPools(): ProviderAccountPools {
    // `read()` already normalises to full copies for every pooled provider.
    return this.read().pools;
  }

  /**
   * `idStem` replaces the label-derived start of the ID, and `idSuffix` its random end; only the live-test account
   * controls pass them. A fixed suffix that is taken is refused.
   */
  createProfile(input: CreateProviderAccountInput, idStem?: string, idSuffix?: string): ProviderAccountProfile {
    const { profiles, pools } = this.read();
    if (input.provider === 'opencode') {
      if (!input.region) {
        throw new ProviderAccountRuleError('A MiMo account needs its Token Plan region (ams, sgp or cn).');
      }
      if (input.chromeProfile !== undefined && !ACCOUNT_CHROME_PROFILE_PATTERN.test(input.chromeProfile.trim())) {
        throw new ProviderAccountRuleError('The Chrome profile must be a plain folder name like "Default" or "Profile 1".');
      }
    } else if (input.region !== undefined || input.chromeProfile !== undefined) {
      throw new ProviderAccountRuleError('region and chromeProfile belong to MiMo accounts only.');
    }
    if (input.expectedIdentity !== undefined && input.provider !== 'codex') {
      throw new ProviderAccountRuleError('An expected identity can be set at creation for Codex accounts only.');
    }
    const own = profiles.filter((profile) => profile.provider === input.provider);
    if (own.length >= MAX_PROFILES_PER_PROVIDER) {
      throw new ProviderAccountRuleError(`At most ${MAX_PROFILES_PER_PROVIDER} ${pooledProviderLabel(input.provider)} accounts are allowed.`);
    }
    const now = this.now();
    const id = deriveProviderAccountProfileId(
      input.label,
      own.map((profile) => profile.id),
      idSuffix === undefined ? this.deps.randomSuffix : () => idSuffix,
      idStem,
    );
    const alreadyEnabled = own.some((profile) => profile.enabled);
    const profile: ProviderAccountProfile = {
      id,
      provider: input.provider,
      label: input.label.trim(),
      expectedIdentity: input.expectedIdentity?.trim() || null,
      expectedAccountKey: null,
      planLabel: null,
      priority: own.reduce((max, existing) => Math.max(max, existing.priority), -1) + 1,
      // A second enabled account needs the ownership acknowledgement first, so
      // an unacknowledged pool gets the new profile disabled rather than a throw.
      enabled: !alreadyEnabled || pools[input.provider].acknowledgedOwnershipAt !== null,
      automationPolicy: input.automationPolicy ?? 'allow-routed',
      isLegacy: false,
      ...(input.region ? { region: input.region } : {}),
      ...(input.chromeProfile !== undefined ? { chromeProfile: input.chromeProfile.trim() } : {}),
      ...(input.liveTestFixture ? { liveTestFixture: true } : {}),
      createdAt: now,
      updatedAt: now,
    };
    this.persist({ profiles: [...profiles, profile] });
    logger.info('Created a provider account profile', {
      provider: input.provider,
      profileId: id,
      enabled: profile.enabled,
    });
    return profile;
  }

  updateProfile(provider: PooledProvider, profileId: string, input: UpdateProviderAccountInput): ProviderAccountProfile {
    const { profiles, pools } = this.read();
    const target = this.requireProfile(profiles, provider, profileId);
    if (input.enabled === true && !target.enabled) {
      const otherEnabled = profiles.some((profile) => profile.provider === provider && profile.enabled && profile.id !== profileId);
      if (otherEnabled && pools[provider].acknowledgedOwnershipAt === null) {
        throw new ProviderAccountRuleError(
          `Confirm that every ${pooledProviderLabel(provider)} account in this pool is one you personally pay for before enabling a second account.`,
        );
      }
    }
    if (input.enabled === false && target.enabled && !target.liveTestFixture) {
      const otherEnabled = profiles.some((profile) => profile.provider === provider && profile.enabled
        && !profile.liveTestFixture && profile.id !== profileId);
      if (!otherEnabled) {
        throw new ProviderAccountRuleError(`At least one ${pooledProviderLabel(provider)} account must stay enabled.`);
      }
    }
    const updated: ProviderAccountProfile = {
      ...target,
      ...(input.label !== undefined ? { label: input.label.trim() } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.automationPolicy !== undefined ? { automationPolicy: input.automationPolicy } : {}),
      ...(input.chromeProfile !== undefined
        ? { chromeProfile: input.chromeProfile === null ? undefined : input.chromeProfile.trim() }
        : {}),
      ...(input.signInApproval === undefined
        ? {}
        : { signInApprovedAt: input.signInApproval ? target.signInApprovedAt ?? this.now() : undefined }),
      ...(input.claudeTokenSwitchedOver === undefined ? {} : { claudeToken: this.switchedOverToken(target, input.claudeTokenSwitchedOver) }),
    };
    // Off is the absence of the field, never `false`: see `ProviderAccountProfile.useSpareUsage`.
    if (input.useSpareUsage === true) updated.useSpareUsage = true;
    else if (input.useSpareUsage === false) delete updated.useSpareUsage;
    return this.replaceProfile(profiles, updated);
  }

  private switchedOverToken(target: ProviderAccountProfile, switchedOver: boolean): ClaudeOneYearTokenRecord | undefined {
    if (target.provider !== 'claude' || target.isLegacy) throw new ProviderAccountRuleError('Only a named Claude account can use a one-year token.');
    if (!target.claudeToken) {
      if (switchedOver) throw new ProviderAccountRuleError('This account has no one-year token yet. Harness mints one when the account is signed in automatically.');
      return undefined;
    }
    return { ...target.claudeToken, switchedOver };
  }

  /**
   * Record a freshly minted one-year token's dates (never the token). A re-mint keeps the switch the account already
   * had; a first mint starts switched off.
   */
  recordClaudeToken(profileId: string, token: { mintedAt: number; expiresAt: number }): ProviderAccountProfile {
    const { profiles } = this.read();
    const target = this.requireProfile(profiles, 'claude', profileId);
    if (target.isLegacy) throw new ProviderAccountRuleError('Only a named Claude account can use a one-year token.');
    return this.replaceProfile(profiles, {
      ...target,
      claudeToken: { mintedAt: token.mintedAt, expiresAt: token.expiresAt, switchedOver: target.claudeToken?.switchedOver ?? false },
    });
  }

  /**
   * Record the identity the binding check observed. This is how
   * `expectedIdentity` is first set, and the explicit resolution of an
   * `identity-mismatch`.
   */
  adoptObservedIdentity(
    provider: PooledProvider,
    profileId: string,
    observed: { identity: string; accountKey?: string | null; planLabel?: string | null },
  ): ProviderAccountProfile {
    const { profiles } = this.read();
    const target = this.requireProfile(profiles, provider, profileId);
    return this.replaceProfile(profiles, {
      ...target,
      expectedIdentity: observed.identity.trim(),
      ...(observed.accountKey !== undefined ? { expectedAccountKey: observed.accountKey?.trim() || null } : {}),
      ...(observed.planLabel !== undefined ? { planLabel: observed.planLabel?.trim() || null } : {}),
    });
  }

  /** Reorder a provider's pool. `profileIds` must name every profile of that provider exactly once. */
  setPriorityOrder(provider: PooledProvider, profileIds: readonly string[]): ProviderAccountProfile[] {
    const { profiles } = this.read();
    const own = profiles.filter((profile) => profile.provider === provider);
    const ownIds = new Set(own.map((profile) => profile.id));
    if (profileIds.length !== own.length || new Set(profileIds).size !== profileIds.length
      || profileIds.some((id) => !ownIds.has(id))) {
      throw new ProviderAccountRuleError(`The new order must list every ${pooledProviderLabel(provider)} account exactly once.`);
    }
    const now = this.now();
    const next = profiles.map((profile) => {
      if (profile.provider !== provider) return profile;
      const priority = profileIds.indexOf(profile.id);
      return priority === profile.priority ? profile : { ...profile, priority, updatedAt: now };
    });
    this.persist({ profiles: next });
    return next.filter((profile) => profile.provider === provider).sort((a, b) => a.priority - b.priority);
  }

  /**
   * Remove a profile, the legacy one included: that only stops Harness using
   * the provider's own sign-in. The legacy migrations are marked done, so it is
   * never re-created. Refused while a live instance uses the profile (that
   * conversation belongs to this account and would have nowhere to resume) and
   * when it would leave the provider with no enabled account (a live-test
   * fixture does not count as one).
   */
  removeProfile(provider: PooledProvider, profileId: string, profilesInUse: readonly string[] = []): void {
    const { profiles } = this.read();
    const target = this.requireProfile(profiles, provider, profileId);
    if (profilesInUse.includes(profileId)) {
      throw new ProviderAccountRuleError('That account is in use by a running session. End or switch that session first.');
    }
    const remaining = profiles.filter((profile) => !(profile.provider === provider && profile.id === profileId));
    if (target.enabled && !target.liveTestFixture
      && !remaining.some((profile) => profile.provider === provider && profile.enabled && !profile.liveTestFixture)) {
      throw new ProviderAccountRuleError(`At least one ${pooledProviderLabel(provider)} account must stay enabled.`);
    }
    this.persist({ profiles: remaining });
    logger.info('Removed a provider account profile', { provider, profileId });
  }

  setPoolPolicy(provider: PooledProvider, patch: ProviderAccountPoolPolicyPatch): ProviderAccountPoolPolicy {
    const { pools } = this.read();
    const current = pools[provider];
    const next: ProviderAccountPoolPolicy = {
      ...current,
      ...(patch.failoverMode !== undefined ? { failoverMode: patch.failoverMode } : {}),
      ...(patch.continuation !== undefined ? { continuation: patch.continuation } : {}),
      ...(patch.switchCooldownMs !== undefined ? { switchCooldownMs: patch.switchCooldownMs } : {}),
      ...(patch.maxSwitchesPerTurn !== undefined ? { maxSwitchesPerTurn: patch.maxSwitchesPerTurn } : {}),
      preemptive: { ...current.preemptive, ...patch.preemptive },
    };
    this.persist({ pools: { ...pools, [provider]: next } });
    return clonePoolPolicy(next);
  }

  /**
   * One-time acknowledgement that every account in the pool is one the user
   * personally pays for (spec §5, D11). Decision D8: failover defaults to
   * `ask` before the acknowledgement and becomes `automatic` with it, unless
   * the user already chose `off`.
   */
  acknowledgeOwnership(provider: PooledProvider): ProviderAccountPoolPolicy {
    const { pools } = this.read();
    const current = pools[provider];
    if (current.acknowledgedOwnershipAt !== null) return clonePoolPolicy(current);
    const next: ProviderAccountPoolPolicy = {
      ...current,
      acknowledgedOwnershipAt: this.now(),
      failoverMode: current.failoverMode === 'ask' ? 'automatic' : current.failoverMode,
    };
    this.persist({ pools: { ...pools, [provider]: next } });
    logger.info('Account pool ownership acknowledged', { provider });
    return clonePoolPolicy(next);
  }

  private requireProfile(
    profiles: readonly ProviderAccountProfile[],
    provider: PooledProvider,
    profileId: string,
  ): ProviderAccountProfile {
    const target = profiles.find((profile) => profile.provider === provider && profile.id === profileId);
    if (!target) {
      throw new ProviderAccountRuleError(`No ${pooledProviderLabel(provider)} account profile "${profileId}".`);
    }
    return target;
  }

  private replaceProfile(profiles: readonly ProviderAccountProfile[], updated: ProviderAccountProfile): ProviderAccountProfile {
    const stamped = { ...updated, updatedAt: this.now() };
    this.persist({
      profiles: profiles.map((profile) =>
        profile.provider === stamped.provider && profile.id === stamped.id ? stamped : profile),
    });
    return stamped;
  }
}

/** Fill missing providers/fields from the default policy so a partial settings value still reads. */
export function normalizePools(pools: Partial<ProviderAccountPools> | null | undefined): ProviderAccountPools {
  const result = {} as ProviderAccountPools;
  for (const provider of POOLED_PROVIDERS) {
    const stored = pools?.[provider];
    result[provider] = stored
      ? {
          ...clonePoolPolicy(DEFAULT_ACCOUNT_POOL_POLICY),
          ...stored,
          preemptive: { ...DEFAULT_ACCOUNT_POOL_POLICY.preemptive, ...stored.preemptive },
        }
      : clonePoolPolicy(DEFAULT_ACCOUNT_POOL_POLICY);
  }
  return result;
}

/**
 * True when the provider has an account pool (any profile besides legacy).
 * False for other providers and wherever no settings exist (worker agent).
 */
export function isAccountPoolActive(provider: string): boolean {
  if (!isPooledProvider(provider)) return false;
  try {
    return getProviderAccountStore().hasNonLegacyProfiles(provider);
  } catch {
    return false;
  }
}

let instance: ProviderAccountStore | null = null;

export function getProviderAccountStore(): ProviderAccountStore {
  if (!instance) {
    instance = new ProviderAccountStore();
  }
  return instance;
}

export function _resetProviderAccountStoreForTesting(next?: ProviderAccountStore): void {
  instance = next ?? null;
}
