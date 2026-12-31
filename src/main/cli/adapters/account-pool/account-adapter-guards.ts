/**
 * Fail-closed route enforcement and spawn-environment derivation for Claude,
 * Codex and OpenCode/MiMo account pools.
 *
 * Routing reads settings, the ledger and node-local binding state, and the
 * adapter factory is synchronous, so the route is resolved earlier
 * (`attachAccountRoute()`) and the factory only enforces it here. Mirrors
 * `copilot-adapter-guards.ts`, with one deliberate difference: while a provider
 * has only its legacy profile, a spawn without a route is the pre-pools
 * behaviour and passes through untouched (spec §2: zero or one profile behaves
 * exactly as today).
 */

import type { UnifiedSpawnOptions } from '../adapter-factory.types';
import {
  isLegacyAccountProfileId,
  isLogicalMiMoModel,
  opencodeAccountProviderName,
  pooledProviderLabel,
  type OpenCodeAccountRegion,
  type PooledProvider,
  type ResolvedAccountRoute,
} from '../../../../shared/types/provider-account.types';
import { getProviderAccountStore, isAccountPoolActive } from '../../../providers/account-pool/provider-account-store';
import { seedClaudeProfileHome } from '../../../providers/account-pool/claude-profile-seed';
import { seedCodexProfileHome } from '../../../providers/account-pool/codex-profile-seed';
import {
  isLiveTestSharedSignInId,
  LIVE_TEST_SHARED_SIGN_IN_ELSEWHERE_REASON,
} from '../../../providers/account-pool/live-test-shared-sign-in-ids';
import { liveTestStandInCommand } from '../../../providers/account-pool/live-test-stand-in-accounts';
import {
  openCodeAccountProviderDef,
  type OpenCodeAccountProviderDef,
} from '../opencode-account-provider-config';
import { resolveAccountProfileHome } from './provider-account-home-resolver';
import {
  CLAUDE_STRIPPED_AUTH_ENV_VARS,
  CODEX_STRIPPED_AUTH_ENV_VARS,
  legacyClaudeConfigDir,
} from '../adapter-spawn-helpers';

/** `-c` override pinning file-based credentials on profile-routed Codex spawns. */
export const CODEX_FILE_CREDENTIAL_STORE_OVERRIDE = 'cli_auth_credentials_store=file';

// No settings manager (worker agent, isolated tests) reads as "no pool": a
// worker always receives a materialised route.
const poolIsActive = (provider: PooledProvider): boolean => isAccountPoolActive(provider);

/**
 * Returns the attached route, or null for a legacy pass-through spawn.
 *
 * @throws when the provider has non-legacy profiles and no route was attached
 *         (the spawn escaped the resolver), or when the route is for another
 *         provider.
 */
export function requireAccountRoute(
  options: UnifiedSpawnOptions,
  provider: PooledProvider,
  where: 'local' | 'remote',
): ResolvedAccountRoute | null {
  const route = options.accountRoute;
  if (route) {
    if (route.provider !== provider) {
      throw new Error(
        `A ${route.provider} account route was attached to a ${provider} spawn (${where}). This is an internal routing error.`,
      );
    }
    // Live-test accounts never leave this computer: a stand-in (a local spawn takes its command from the same rule) and a
    // borrowed sign-in, whose folder another computer would not have.
    if (provider === 'claude' && where === 'remote') {
      liveTestStandInCommand(route.profileId, where);
      if (isLiveTestSharedSignInId(route.profileId)) throw new Error(LIVE_TEST_SHARED_SIGN_IN_ELSEWHERE_REASON);
    }
    return route;
  }
  if (poolIsActive(provider)) {
    throw new Error(
      `${pooledProviderLabel(provider)} cannot start without a resolved account profile (${where} spawn). `
      + 'This is an internal routing error: every spawn path must call attachAccountRoute() first.',
    );
  }
  return null;
}

/**
 * A pooled chat can move to another account. This lets Claude Code continue one that began on a different account
 * instead of stopping to ask.
 */
export const CLAUDE_POOLED_SESSION_ENV = { CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '1' } as const;

export interface ClaudeAccountSpawnEnv {
  /** Variables to set on the child (none without a route; a derived profile adds its `CLAUDE_CONFIG_DIR`). */
  env: Record<string, string>;
  /** Variables removed after the ambient-env merge. */
  envRemove: readonly string[];
  /** Set only for a live-test stand-in account: the one executable the session may start. */
  standInCommand?: string;
}

/**
 * Environment for a Claude spawn under its resolved account route.
 *
 * - Derived profile: `CLAUDE_CONFIG_DIR=<realpath home>`, every other ambient
 *   auth variable removed. `--bare` is refused: it skips OAuth entirely.
 * - Legacy route (only attached while a pool is active): no `CLAUDE_CONFIG_DIR`,
 *   all ambient auth variables removed, so `~/.claude` subscription auth runs;
 *   an isolated disposable worker sets its own default folder instead.
 * - Both pooled routes add {@link CLAUDE_POOLED_SESSION_ENV}.
 * - No route (no pool): nothing changes.
 */
export function resolveClaudeAccountSpawnEnv(options: UnifiedSpawnOptions, where: 'local' | 'remote' = 'local'): ClaudeAccountSpawnEnv {
  const route = requireAccountRoute(options, 'claude', where);
  if (!route) return { env: {}, envRemove: [] };
  // A route is only attached while a pool is active, so a legacy route strips
  // ambient auth even where no pool settings exist (a worker node, D10).
  if (isLegacyAccountProfileId(route.profileId)) {
    const configDir = legacyClaudeConfigDir();
    return configDir === undefined
      ? { env: { ...CLAUDE_POOLED_SESSION_ENV }, envRemove: CLAUDE_STRIPPED_AUTH_ENV_VARS }
      : {
          env: { ...CLAUDE_POOLED_SESSION_ENV, CLAUDE_CONFIG_DIR: configDir },
          envRemove: CLAUDE_STRIPPED_AUTH_ENV_VARS.filter((key) => key !== 'CLAUDE_CONFIG_DIR'),
        };
  }
  if (options.bare) {
    throw new Error('A profile-routed Claude spawn cannot use --bare: bare mode skips subscription sign-in.');
  }
  const standInCommand = liveTestStandInCommand(route.profileId, where);
  const resolved = resolveAccountProfileHome({ provider: 'claude', profileId: route.profileId });
  if (resolved.kind !== 'derived') {
    throw new Error(`Claude account profile ${route.profileId} did not resolve to a profile home.`);
  }
  // A stand-in account's home stays empty: seeding would link this computer's own Claude settings, session history and
  // MCP servers into a disposable test profile, and the stand-in needs none of them. A borrowed sign-in folder belongs
  // to this computer's own Harness, which has already seeded it, so a test copy changes nothing in it.
  if (!standInCommand && !isLiveTestSharedSignInId(route.profileId)) {
    seedClaudeProfileHome(resolved.home, { continuation: continuationFor('claude') });
  }
  return {
    env: { ...CLAUDE_POOLED_SESSION_ENV, CLAUDE_CONFIG_DIR: resolved.home },
    envRemove: CLAUDE_STRIPPED_AUTH_ENV_VARS.filter((key) => key !== 'CLAUDE_CONFIG_DIR'),
    ...(standInCommand ? { standInCommand } : {}),
  };
}

/**
 * Before every spawn of an adapter with a borrowed live-test sign-in: the adapter keeps the folder it was made with across
 * restarts and one-shot turns, and that folder belongs to another Harness, so it is checked again each time (the resolver
 * throws once it is no longer the folder the launch accepted). Any other account passes untouched.
 */
export function recheckLiveTestSharedSignIn(profileId: string | undefined, configDir: string | undefined): void {
  if (!profileId || !isLiveTestSharedSignInId(profileId)) return;
  const resolved = resolveAccountProfileHome({ provider: 'claude', profileId }, { createIfMissing: false });
  if (resolved.kind !== 'derived' || resolved.home !== configDir) {
    throw new Error(`This session was started with a different Claude sign-in folder for ${profileId} than this copy now has.`);
  }
}

export interface CodexAccountSpawnConfig {
  /** Profile home whose `auth.json` the per-instance temp `CODEX_HOME` links. */
  authSourceDir?: string;
  envRemove: readonly string[];
  /** `-c` overrides added to every app-server and exec invocation. */
  configOverrides: readonly string[];
}

/**
 * Spawn configuration for a Codex adapter under its resolved account route.
 * Codex keeps its temporary per-instance home; a derived profile only changes
 * where that home's `auth.json` comes from.
 */
export function resolveCodexAccountSpawnConfig(options: UnifiedSpawnOptions, where: 'local' | 'remote' = 'local'): CodexAccountSpawnConfig {
  const route = requireAccountRoute(options, 'codex', where);
  if (!route || isLegacyAccountProfileId(route.profileId)) {
    // A route is only attached while a pool is active, so a legacy route strips
    // ambient auth even where no pool settings exist (a worker node, D10).
    return route
      ? { envRemove: CODEX_STRIPPED_AUTH_ENV_VARS, configOverrides: [] }
      : { envRemove: [], configOverrides: [] };
  }
  const resolved = resolveAccountProfileHome({ provider: 'codex', profileId: route.profileId });
  if (resolved.kind !== 'derived') {
    throw new Error(`Codex account profile ${route.profileId} did not resolve to a profile home.`);
  }
  seedCodexProfileHome(resolved.home);
  return {
    authSourceDir: resolved.home,
    envRemove: CODEX_STRIPPED_AUTH_ENV_VARS,
    configOverrides: [CODEX_FILE_CREDENTIAL_STORE_OVERRIDE],
  };
}

export interface OpenCodeAccountSpawnConfig {
  route: ResolvedAccountRoute | null;
  /**
   * OpenCode provider name the routed account maps to (derived from the
   * profile id and region; never stored free-form). Null for a legacy
   * pass-through spawn without a route.
   */
  routedProviderName: string | null;
  /** Non-legacy accounts whose `aio-mimo-*` definition must be injected. */
  accounts: readonly OpenCodeAccountProviderDef[];
}

/**
 * Spawn configuration for an OpenCode adapter under its resolved account route.
 *
 * OpenCode keeps ONE key store and ONE session store for every account, so a
 * derived profile has no home: its isolation is the `aio-mimo-<profileId>`
 * provider name defined in `OPENCODE_CONFIG_CONTENT` (Phase 2 of the MiMo
 * plan). Definitions are injected for every enabled non-legacy account — not
 * only the routed one — so a failover can switch live with no restart.
 */
export function resolveOpenCodeAccountSpawnConfig(
  options: UnifiedSpawnOptions,
  where: 'local' | 'remote' = 'local',
): OpenCodeAccountSpawnConfig {
  if (!isLogicalMiMoModel(options.model)) {
    return { route: null, routedProviderName: null, accounts: [] };
  }
  const route = requireAccountRoute(options, 'opencode', where);
  const accounts = collectOpenCodeAccountDefs(route);
  if (!route) {
    return { route: null, routedProviderName: null, accounts };
  }
  return {
    route,
    routedProviderName: opencodeAccountProviderName({
      id: route.profileId,
      isLegacy: isLegacyAccountProfileId(route.profileId),
      region: route.region,
    }),
    accounts,
  };
}

/**
 * Enabled non-legacy OpenCode accounts to define at spawn. From settings where
 * they exist (the coordinator); on a worker (no settings manager) just the
 * routed account, whose region travels inside the secret-free route.
 */
function collectOpenCodeAccountDefs(route: ResolvedAccountRoute | null): OpenCodeAccountProviderDef[] {
  const defs = new Map<string, OpenCodeAccountProviderDef>();
  try {
    for (const profile of getProviderAccountStore().listProfiles('opencode')) {
      if (!profile.enabled || profile.isLegacy || !profile.region) continue;
      defs.set(profile.id, openCodeAccountProviderDef(profile));
    }
  } catch {
    // Worker agent or isolated tests: no settings, so only the routed account.
  }
  if (route && !isLegacyAccountProfileId(route.profileId) && !defs.has(route.profileId)) {
    if (!route.region) {
      throw new Error(
        `The OpenCode account route for ${route.profileId} carries no Token Plan region. `
        + 'This is an internal routing error: the route must include the account region.',
      );
    }
    defs.set(route.profileId, {
      profileId: route.profileId,
      label: route.profileLabel ?? route.profileId,
      region: route.region as OpenCodeAccountRegion,
      providerName: opencodeAccountProviderName({ id: route.profileId, isLegacy: false, region: route.region }),
    });
  }
  return [...defs.values()];
}

function continuationFor(provider: PooledProvider): 'shared-store' | 'replay' {
  try {
    return getProviderAccountStore().getPoolPolicy(provider).continuation;
  } catch {
    return 'shared-store';
  }
}
