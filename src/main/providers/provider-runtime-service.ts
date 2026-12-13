import { boundAutomationSpawnOptions, refuseAutomationAuthority } from '../automations/automation-execution-authority';
import {
  createCliAdapter,
  type CliAdapter,
  type UnifiedSpawnOptions,
} from '../cli/adapters/adapter-factory';
import type { CliType } from '../cli/cli-detection';
import type { ExecutionLocation } from '../../shared/types/worker-node.types';
import type {
  AdapterRuntimeCapabilities,
  InterruptResult,
  ProviderRuntimeSnapshot,
  ResumeAttemptResult,
} from '../cli/adapters/base-cli-adapter';
import type { AcpSystemPromptDelivery } from '../cli/adapters/acp-system-prompt-delivery';
import { getAdapterGuidanceBlocks } from '../cli/adapters/adapter-spawn-helpers';
import { appendContextManifestNote, recordAdapterGuidanceBlocks } from '../context/context-manifest-store';
import { rememberAdapterAccountRoute } from './account-pool/adapter-account-routes';
import { attachAccountTelemetryBridge } from './account-pool/account-telemetry-bridge';
import { attachUsageOverageStopGuard } from '../instance/instance-usage-overage-wiring';
import { attachQuotaAutoRefresh } from '../core/system/provider-quota/quota-auto-refresh';
import {
  getProviderRuntimeRegistry,
  runtimeDescriptorForSpawn,
  type ProviderRuntimeRegistry,
} from './provider-runtime-registry';
import { automationInvocations } from '../automations/automation-invocation-context';

export interface ProviderRuntimeStartInput {
  cliType: CliType;
  options: UnifiedSpawnOptions;
  executionLocation?: ExecutionLocation;
}

export interface ProviderRuntimeContract {
  createAdapter(input: ProviderRuntimeStartInput): CliAdapter;
  getCapabilities(adapter?: CliAdapter, provider?: CliType): AdapterRuntimeCapabilities;
  interruptTurn(adapter: CliAdapter): InterruptResult;
  getRuntimeSnapshot(adapter?: CliAdapter): ProviderRuntimeSnapshot | undefined;
  getResumeProof(adapter?: CliAdapter): ResumeAttemptResult | undefined;
}

export type ProviderRuntimeAdapterCreator = (input: ProviderRuntimeStartInput) => CliAdapter;

export interface ProviderRuntimeServiceDeps {
  registry?: ProviderRuntimeRegistry;
  createAdapter?: ProviderRuntimeAdapterCreator;
}

const DEFAULT_RUNTIME_CAPABILITIES: AdapterRuntimeCapabilities = {
  supportsResume: false,
  supportsForkSession: false,
  supportsNativeCompaction: false,
  supportsPermissionPrompts: false,
  supportsDeferPermission: false,
  selfManagedAutoCompaction: false,
};

export class ProviderRuntimeService implements ProviderRuntimeContract {
  private readonly registry: ProviderRuntimeRegistry;
  private readonly createAdapterFn: ProviderRuntimeAdapterCreator;

  constructor(deps: ProviderRuntimeServiceDeps = {}) {
    this.registry = deps.registry ?? getProviderRuntimeRegistry();
    this.createAdapterFn = deps.createAdapter
      ?? ((input) => createCliAdapter(input.cliType, input.options, input.executionLocation));
  }

  createAdapter(input: ProviderRuntimeStartInput): CliAdapter {
    if (input.options.automationAuthority) {
      if (input.executionLocation?.type === 'remote') refuseAutomationAuthority('remote execution cannot enforce the saved limits');
      input = { ...input, options: boundAutomationSpawnOptions(input.options.automationAuthority, input.cliType, input.options) };
    }
    const invocation = automationInvocations.prepare(input.options, input.cliType);
    if (invocation) input = { ...input, options: invocation.options };
    try {
      const adapter = this.createAdapterFn(input);
      invocation?.bind(adapter);
      rememberAdapterAccountRoute(adapter, input.options.accountRoute);
      if (input.options.accountRoute && typeof (adapter as { on?: unknown }).on === 'function') {
        // Live sessions on a pool route feed their account's quota snapshot (spec §10).
        attachAccountTelemetryBridge(adapter as unknown as Parameters<typeof attachAccountTelemetryBridge>[0], input.options.accountRoute);
      }
      if (input.cliType === 'claude' && typeof adapter.on === 'function') {
        // Ordinary sessions bypass BaseProvider's lifecycle refresh wiring.
        const stopQuotaRefresh = attachQuotaAutoRefresh(adapter, 'claude', {
          accountProfileId: input.options.accountRoute?.profileId,
        });
        adapter.once('exit', stopQuotaRefresh);
      }
      if (input.options.instanceId && typeof (adapter as { on?: unknown }).on === 'function') {
        // Stop a session whose provider is billing paid overage at a refused
        // usage window (e.g. the Claude 5-hour limit) instead of letting it
        // quietly spend API-priced credits. See instance-usage-overage-wiring.ts.
        attachUsageOverageStopGuard(adapter as unknown as Parameters<typeof attachUsageOverageStopGuard>[0], input.options.instanceId);
      }
      this.registry.recordAvailable({
        provider: input.cliType,
        runtime: runtimeDescriptorForSpawn(
          input.cliType,
          input.options.workingDirectory,
          input.executionLocation,
        ),
        capabilities: this.getCapabilities(adapter),
        model: input.options.model,
        source: 'adapter-created',
      });
      if (input.options.instanceId) {
        recordAdapterGuidanceBlocks(
          input.options.instanceId,
          getAdapterGuidanceBlocks(input.options),
        );
      }
      if (input.options.instanceId && ['copilot', 'opencode', 'cursor', 'grok'].includes(input.cliType)
        && typeof adapter.on === 'function') {
        adapter.on('system_prompt_delivered', (delivery: Omit<AcpSystemPromptDelivery, 'block'>) => {
          if (delivery.truncated) appendContextManifestNote(input.options.instanceId!,
            `ACP first message: delivered ${delivery.deliveredChars} of ${delivery.originalChars} characters; omitted sections: ${delivery.omittedHeadings.join('; ') || '(unheaded content)'}.`);
        });
      }
      return adapter;
    } catch (error) {
      invocation?.release();
      this.registry.recordUnavailable({
        provider: input.cliType,
        runtime: runtimeDescriptorForSpawn(
          input.cliType,
          input.options.workingDirectory,
          input.executionLocation,
        ),
        message: error instanceof Error ? error.message : String(error),
        source: 'adapter-create-failed',
      });
      throw error;
    }
  }

  getCapabilities(adapter?: CliAdapter, provider?: CliType): AdapterRuntimeCapabilities {
    const liveCapabilities = adapter?.getRuntimeCapabilities?.();
    if (liveCapabilities) return liveCapabilities;

    const registeredCapabilities = provider
      ? this.registry.getSnapshot(provider)?.capabilities
      : undefined;
    return registeredCapabilities ?? { ...DEFAULT_RUNTIME_CAPABILITIES };
  }

  interruptTurn(adapter: CliAdapter): InterruptResult {
    return adapter.interrupt();
  }

  getRuntimeSnapshot(adapter?: CliAdapter): ProviderRuntimeSnapshot | undefined {
    const candidate = adapter as
      | { getRuntimeSnapshot?: () => ProviderRuntimeSnapshot }
      | undefined;
    return candidate?.getRuntimeSnapshot?.();
  }

  getResumeProof(adapter?: CliAdapter): ResumeAttemptResult | undefined {
    const candidate = adapter as
      | { getResumeAttemptResult?: () => ResumeAttemptResult | undefined }
      | undefined;
    return candidate?.getResumeAttemptResult?.();
  }
}

let providerRuntimeService: ProviderRuntimeService | null = null;

export function getProviderRuntimeService(): ProviderRuntimeService {
  providerRuntimeService ??= new ProviderRuntimeService();
  return providerRuntimeService;
}

export function _resetProviderRuntimeServiceForTesting(): void {
  providerRuntimeService = null;
}
