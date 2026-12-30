import { machineSessionReasonOf } from '../../../shared/utils/machine-session';
import type {
  CliAdapter,
  UnifiedSpawnOptions,
} from '../../cli/adapters/adapter-factory';
import type { CliType } from '../../cli/cli-detection';
import type {
  Instance,
  InstanceCreateConfig,
} from '../../../shared/types/instance.types';
import type { ExecutionLocation } from '../../../shared/types/worker-node.types';
import { requiresFreshConfiguredModelSpawn } from './create-validation-helpers';
import { resolveSpawnReasoningEffort } from './reasoning-effort-resolution';
import { resolveExecutionLocation } from './execution-location-resolver';
import { attachCopilotRoute } from './copilot-route-preflight';
import { attachAccountRoute } from './account-route-preflight';
import { isAccountPoolActive } from '../../providers/account-pool/provider-account-store';
import { attachUsageOverageStopGuard } from '../instance-usage-overage-wiring';
import { isInstanceTaskTools } from './task-tools-scoping';
import { isMailTriageSession } from '../../mail-watch/mail-triage-tools';
import { isInstanceLinearRun } from './linear-run-session-scoping';
import { isSignalFenceSettingEnabled } from '../../sandbox/signal-fence-setting';
import { DEFAULT_DISALLOWED_TOOLS } from '../../cli/adapters/host-cli-tool-policy';

export interface InstanceSpawnPreflightDeps {
  consumeWarmAdapter: (provider: CliType, workingDirectory: string) => CliAdapter | null;
  assertLocalModelRuntimeAvailable: (
    target: InstanceCreateConfig['modelRuntimeTarget'],
  ) => Promise<void>;
  warmCodememWorkspace: (workingDirectory: string) => Promise<void>;
}

export interface InstanceSpawnPreflightInput {
  config: InstanceCreateConfig;
  /** The live record: its account preferences are read here, not from the create config, so a rule saved during init still applies. */
  instance: Pick<Instance, 'workingDirectory' | 'bareMode' | 'accountPreferences' | 'metadata'>;
  provider: CliType;
  spawnOptions: UnifiedSpawnOptions;
  /** Already resolved by the lifecycle when model selection needs it. */
  executionLocation?: ExecutionLocation;
}

export type InstanceSpawnPreflightResult =
  | { kind: 'warm'; adapter: CliAdapter }
  | {
      kind: 'fresh';
      executionLocation: ExecutionLocation;
      spawnOptions: UnifiedSpawnOptions;
    };

/**
 * Runs the create-time checks and preparation that must happen before an
 * adapter is registered. It intentionally does not create or spawn adapters.
 */
export class InstanceSpawnPreflightChain {
  constructor(private readonly deps: InstanceSpawnPreflightDeps) {}

  async prepare(input: InstanceSpawnPreflightInput): Promise<InstanceSpawnPreflightResult> {
    const { config, instance, provider, spawnOptions } = input;
    const needsFreshConfiguredModel = requiresFreshConfiguredModelSpawn(
      provider,
      spawnOptions.model,
    );
    // A warm adapter was spawned ahead of time with the app-level default
    // effort (see `WarmStartManager` wiring in instance-manager). Its spawn
    // options are already baked in, so any create that resolved to a different
    // effort — an explicit picker level, or the "let the provider decide"
    // sentinel — must spawn fresh instead of silently inheriting the default.
    const warmEffortMismatch =
      spawnOptions.reasoningEffort !== resolveSpawnReasoningEffort({}, provider);
    // A warm adapter was spawned with whatever Copilot profile was current at
    // warm time; reusing it for a session that resolves to a different account
    // would send this workspace's prompts through the wrong GitHub identity.
    // Cheap and unconditional: any Copilot create spawns fresh and routes.
    const copilotRouteRequired = provider === 'copilot';
    // Same reasoning for a Claude/Codex account pool: a warm process is pinned
    // to whatever account the warm spawn used. A named account counts even without a pool.
    const accountRouteRequired = isAccountPoolActive(provider)
      || (config.accountProfileId !== undefined && config.accountProfileId !== 'legacy');
    // Warm adapters are spawned without yolo permissions. Those permissions
    // are launch-scoped, so reusing one for a yolo create would leave the
    // instance metadata saying yolo=true while the CLI still requests approval.
    const warmYoloMismatch = spawnOptions.yoloMode === true;
    // Warm Claude processes have no per-instance permission hook. The hook is
    // configured at launch, so adoption would silently lose deferred approvals.
    const permissionHookRequired = provider === 'claude' && Boolean(spawnOptions.permissionHookPath);
    // Tool authority is fixed at launch too. The ordinary denylist is present
    // on every create; only additional restrictions require a fresh process.
    const toolAuthorityRequired = spawnOptions.allowedTools !== undefined
      || (spawnOptions.disallowedTools?.some((tool) => !DEFAULT_DISALLOWED_TOOLS.includes(tool)) ?? false);
    // Warm adapters are also spawned without the per-instance Seatbelt wrapper.
    // Its restrictions cannot be added to an already-running CLI process.
    // Equally, a warm adapter carries the default signal fence, which cannot
    // be lifted from a running process for a fence-off session.
    const warmStartBlocked = Boolean(
      config.resume
      // OpenCode's durable transcript barrier belongs to the eventual main instance.
      || provider === 'opencode'
      || config.additionalDirectories?.length
      || spawnOptions.additionalDirectories?.length
      || machineSessionReasonOf(config) !== null
      || isMailTriageSession(instance.metadata)
      || config.hardened
      || config.containedExecution
      || spawnOptions.filterEnv
      || spawnOptions.readOnlyReview
      || config.signalFence === false
      || !isSignalFenceSettingEnabled()
      || config.forceNodeId
      || config.nodePlacement
      || config.modelRuntimeTarget
      || spawnOptions.browserGatewayMcp
      || needsFreshConfiguredModel
      || warmEffortMismatch
      || warmYoloMismatch
      || permissionHookRequired
      || toolAuthorityRequired
      || copilotRouteRequired
      || accountRouteRequired
      || isInstanceTaskTools(spawnOptions.instanceId)
      // A Linear ticket session's denials and connector list are fixed when its own process starts.
      || isInstanceLinearRun(spawnOptions.instanceId)
      || instance.bareMode === true,
    );

    if (!warmStartBlocked) {
      const adapter = this.deps.consumeWarmAdapter(provider, instance.workingDirectory);
      if (adapter) {
        if (spawnOptions.instanceId) {
          // A warm process was created before it had an instance identity, so
          // the createAdapter-time usage-overage guard never saw it — attach
          // at adoption instead of leaving warm-reused sessions unprotected.
          attachUsageOverageStopGuard(
            adapter as unknown as Parameters<typeof attachUsageOverageStopGuard>[0],
            spawnOptions.instanceId,
          );
        }
        return { kind: 'warm', adapter };
      }
    }

    const executionLocation = input.executionLocation ?? resolveExecutionLocation(config);
    await this.deps.assertLocalModelRuntimeAvailable(config.modelRuntimeTarget);

    // Copilot account resolution happens here, before adapter construction:
    // the factory is synchronous and routing needs git/fs I/O. Covers
    // interactive creation, respawn, and automations — every path that
    // reaches instance creation. Throws `CopilotRoutingError` when no account
    // can be resolved or verified, which the caller surfaces as an actionable
    // state rather than a generic "Copilot unavailable".
    // Unattended work (automations, Plan Queue sessions) obeys account
    // automation policies; a session James opens himself does not need to.
    const routeOrigin = config.accountRouteOrigin ?? (config.metadata?.['automationId'] ? 'automation' : 'interactive');
    const routedSpawnOptions = await attachCopilotRoute(
      provider,
      spawnOptions,
      routeOrigin,
      {
        explicitProfileId: config.copilotAccountProfileId,
        confirmProtectedOverride: config.copilotConfirmProtectedOverride,
        // A resume/restore keeps the profile the session was created under.
        persistedProfileId: config.resume ? config.copilotAccountProfileId : undefined,
        executionNodeId:
          executionLocation.type === 'remote' ? executionLocation.nodeId : undefined,
        avoidProfileIds: instance.accountPreferences?.avoid,
      },
    );

    const accountRoutedSpawnOptions = await attachAccountRoute(
      provider,
      routedSpawnOptions,
      routeOrigin,
      {
        sessionName: config.displayName,
        explicitProfileId: config.resume ? undefined : config.accountProfileId,
        restrictTo: config.allowedAccountProfileIds,
        preferences: instance.accountPreferences,
        // A resume/restore keeps the account the session ran on; an unstamped
        // resume predates pools and ran on the legacy profile.
        persistedProfileId: config.resume ? (config.accountProfileId ?? 'legacy') : undefined,
        executionNodeId:
          executionLocation.type === 'remote' ? executionLocation.nodeId : undefined,
      },
    );

    if (executionLocation.type === 'remote') {
      return {
        kind: 'fresh',
        executionLocation,
        spawnOptions: {
          ...accountRoutedSpawnOptions,
          mcpConfig: [],
          browserGatewayMcp: undefined,
        },
      };
    }

    await this.deps.warmCodememWorkspace(instance.workingDirectory);
    return { kind: 'fresh', executionLocation, spawnOptions: accountRoutedSpawnOptions };
  }
}
