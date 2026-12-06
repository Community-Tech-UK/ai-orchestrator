import { vi } from 'vitest';
import type {
  BrowserAccessibilityNode,
  BrowserAuditEntry,
  BrowserApprovalRequest,
  BrowserElementContext,
  BrowserEvaluateResult,
  BrowserPermissionGrant,
  BrowserProfile,
  BrowserTarget,
} from '@contracts/types/browser';
import type {
  BrowserPressKeyResult,
  BrowserSetViewportResult,
} from '@contracts/schemas/browser';
import {
  BrowserGatewayService,
  type BrowserGatewayServiceOptions,
} from './browser-gateway-service';
import type { BrowserExtensionCommandStore } from './browser-extension-command-store';
import type { BrowserGatewayHealthReport } from './browser-health-service';
import type { BrowserAutoApprovePredicate } from './browser-auto-approve';
import type { WorkerNodeInfo } from '../../shared/types/worker-node.types';
import type { ChromeProfileUse } from './browser-chrome-profile-choice';
import { makeExistingTabProfileId } from './browser-extension-tab-store';

export function makeProfile(overrides: Partial<BrowserProfile> = {}): BrowserProfile {
  return {
    id: 'profile-1',
    label: 'Local',
    mode: 'session',
    browser: 'chrome',
    allowedOrigins: [
      {
        scheme: 'http',
        hostPattern: 'localhost',
        port: 4567,
        includeSubdomains: false,
      },
    ],
    status: 'running',
    debugPort: 9222,
    debugEndpoint: 'ws://127.0.0.1:9222/devtools/browser/id',
    processId: 123,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

export function makeTarget(overrides: Partial<BrowserTarget> = {}): BrowserTarget {
  return {
    id: 'target-1',
    profileId: 'profile-1',
    driverTargetId: 'cdp-target',
    mode: 'session',
    title: 'Local',
    url: 'http://localhost:4567',
    origin: 'http://localhost:4567',
    driver: 'cdp',
    status: 'available',
    lastSeenAt: 1,
    ...overrides,
  };
}

export function makeService(overrides: {
  profile?: BrowserProfile | null;
  profiles?: BrowserProfile[];
  target?: BrowserTarget;
  targets?: BrowserTarget[] | ((profileId?: string) => BrowserTarget[]);
  navigate?: () => Promise<void>;
  screenshot?: () => Promise<string>;
  snapshot?: () => Promise<{ title: string; url: string; text: string }>;
  inspectElement?: () => Promise<BrowserElementContext>;
  fingerprintElementText?: () => Promise<string | undefined>;
  pressKey?: (
    profileId: string,
    targetId: string,
    key: string,
    modifiers?: string[],
  ) => Promise<BrowserPressKeyResult>;
  viewport?: (
    profileId: string,
    targetId: string,
    command: { width?: number; height?: number; reset?: boolean },
  ) => Promise<BrowserSetViewportResult>;
  listWedgedTargets?: () => string[];
  accessibilitySnapshot?: (
    profileId: string,
    targetId: string,
    options?: { interestingOnly?: boolean; limit?: number },
  ) => Promise<BrowserAccessibilityNode[]>;
  evaluate?: (
    profileId: string,
    targetId: string,
    expression: string,
    awaitPromise: boolean,
  ) => Promise<BrowserEvaluateResult>;
  refreshTarget?: () => Promise<BrowserTarget>;
  grants?: BrowserPermissionGrant[];
  autoApproveRequests?: BrowserAutoApprovePredicate;
  existingTab?: {
    profileId: string;
    targetId: string;
    tabId?: number;
    windowId?: number;
    nodeId?: string;
    nodeName?: string;
    extensionInstanceId?: string;
    title: string;
    url: string;
    origin: string;
    text?: string;
    textUnavailableReason?: string;
    inspectionState?: 'readable' | 'secret_tainted' | 'inspection_unavailable';
    screenshotBase64?: string;
    allowedOrigins: BrowserProfile['allowedOrigins'];
    updatedAt?: number;
  };
  extensionCommandStore?: Pick<BrowserExtensionCommandStore, 'sendCommand'>;
  extensionContactState?: BrowserGatewayServiceOptions['extensionContactState'];
  localExtensionChannel?: BrowserGatewayServiceOptions['localExtensionChannel'];
  persistenceSentinel?: BrowserGatewayServiceOptions['persistenceSentinel'];
  writeJournal?: BrowserGatewayServiceOptions['writeJournal'];
  credentialVault?: BrowserGatewayServiceOptions['credentialVault'];
  credentialAuthorizations?: BrowserGatewayServiceOptions['credentialAuthorizations'];
  emailCodeReader?: BrowserGatewayServiceOptions['emailCodeReader'];
  allowSharedTabCredentialFill?: BrowserGatewayServiceOptions['allowSharedTabCredentialFill'];
  resolvePreferredDebugPort?: (profileId: string) => number | undefined;
  stageUploadFileOnNode?: BrowserGatewayServiceOptions['stageUploadFileOnNode'];
  mutationEffectDelay?: BrowserGatewayServiceOptions['mutationEffectDelay'];
  healthService?: BrowserGatewayServiceOptions['healthService'];
  workerNodeRegistry?: BrowserGatewayServiceOptions['workerNodeRegistry'];
  sendServiceRpc?: BrowserGatewayServiceOptions['sendServiceRpc'];
  extensionRecoveryDelay?: BrowserGatewayServiceOptions['extensionRecoveryDelay'];
  extensionRecoveryNow?: BrowserGatewayServiceOptions['extensionRecoveryNow'];
  extensionRecoveryPollTimeoutMs?: BrowserGatewayServiceOptions['extensionRecoveryPollTimeoutMs'];
  extensionRecoveryPollIntervalMs?: BrowserGatewayServiceOptions['extensionRecoveryPollIntervalMs'];
  extensionRecoveryResetNodeConnection?: BrowserGatewayServiceOptions['extensionRecoveryResetNodeConnection'];
  extensionRecoveryDeliveryHealth?: BrowserGatewayServiceOptions['extensionRecoveryDeliveryHealth'];
  extensionRecoveryClearDeliveryHealth?: BrowserGatewayServiceOptions['extensionRecoveryClearDeliveryHealth'];
  /** Disabled by default so dispatch-counting fakes see only the action; 'default' uses the real probe. */
  pageChallengeProbe?: BrowserGatewayServiceOptions['pageChallengeProbe'] | 'default';
  useSingleton?: boolean;
} = {}) {
  const audits: BrowserAuditEntry[] = [];
  const approvalRequests: BrowserApprovalRequest[] = [];
  const grants = [...(overrides.grants ?? [])];
  const profile = overrides.profile === null
    ? null
    : (overrides.profile ?? makeProfile());
  const profiles = overrides.profiles ?? (profile ? [profile] : []);
  const target = overrides.target ?? makeTarget();
  const listTargets = (profileId?: string): BrowserTarget[] => {
    const targets = typeof overrides.targets === 'function'
      ? overrides.targets(profileId)
      : (overrides.targets ?? [target]);
    return targets.filter((item) => !profileId || profileId === item.profileId);
  };
  const driver = {
    openProfile: vi.fn(async () => [target]),
    closeProfile: vi.fn(async () => undefined),
    listTargets: vi.fn(async (profileId?: string) => listTargets(profileId)),
    refreshTarget: vi.fn(overrides.refreshTarget ?? (async () => target)),
    navigate: vi.fn(overrides.navigate ?? (async () => undefined)),
    snapshot: vi.fn(overrides.snapshot ?? (async () => ({
      title: 'Local',
      url: 'http://localhost:4567',
      text: 'hello',
    }))),
    screenshot: vi.fn(overrides.screenshot ?? (async () => 'base64')),
    consoleMessages: vi.fn(async () => []),
    networkRequests: vi.fn(async () => []),
    waitFor: vi.fn(async () => undefined),
    accessibilitySnapshot: vi.fn(overrides.accessibilitySnapshot ?? (async () => [])),
    evaluate: vi.fn(overrides.evaluate ?? (async () => ({ type: 'string', json: '"ok"' }))),
    queryElements: vi.fn(async () => []),
    inspectElement: vi.fn(overrides.inspectElement ?? (async () => ({
      role: 'button',
      accessibleName: 'Continue',
    }))),
    fingerprintElementText: vi.fn(overrides.fingerprintElementText ?? (async () => undefined)),
    click: vi.fn(async () => undefined),
    type: vi.fn(async () => undefined),
    fillForm: vi.fn(async () => undefined),
    select: vi.fn(async () => undefined),
    pressKey: vi.fn(overrides.pressKey ?? (async (
      _profileId: string,
      _targetId: string,
      key: string,
      modifiers: string[] = [],
    ): Promise<BrowserPressKeyResult> => ({
      applied: true,
      key: key as BrowserPressKeyResult['key'],
      modifiers: modifiers as BrowserPressKeyResult['modifiers'],
      focus: { tagName: 'A', role: 'link', text: 'More information' },
      url: 'http://localhost:4567',
      title: 'Local',
    }))),
    viewport: vi.fn(overrides.viewport ?? (async (
      _profileId: string,
      _targetId: string,
      command: { width?: number; height?: number; reset?: boolean },
    ): Promise<BrowserSetViewportResult> => ({
      mode: (command.reset === true ? 'reset' : command.width !== undefined ? 'tab_emulation' : 'read'),
      scope: 'tab',
      ...(command.width !== undefined && command.height !== undefined
        ? { requested: { width: command.width, height: command.height } }
        : {}),
      actual: { innerWidth: command.width ?? 1024, innerHeight: command.height ?? 768 },
      emulation: { width: command.width ?? 0, height: command.height ?? 0, deviceScaleFactor: 1 },
      previous: { emulationActive: false },
    }))),
    readControl: vi.fn(async () => ({ value: undefined, selectedLabel: undefined, checked: undefined })),
    setChecked: vi.fn(async () => undefined),
    uploadFile: vi.fn(async () => undefined),
    closeTarget: vi.fn(async () => undefined),
    listWedgedTargets: vi.fn(overrides.listWedgedTargets ?? (() => [])),
    downloadFile: vi.fn(async () => ({
      id: 'download-1',
      url: 'http://localhost:4567/download',
      filename: '/tmp/browser-profiles/profile-1/Downloads/download.bin',
      state: 'complete',
    })),
  };
  const auditStore = {
    record: vi.fn((entry: Omit<BrowserAuditEntry, 'id' | 'createdAt'>) => {
      const audit: BrowserAuditEntry = {
        id: `audit-${audits.length + 1}`,
        createdAt: audits.length + 1,
        ...entry,
      };
      audits.push(audit);
      return audit;
    }),
    list: vi.fn(() => audits),
    countChromeProfileUse: vi.fn((): ChromeProfileUse[] => []),
  };
  const grantStore = {
    listGrants: vi.fn(() => grants),
    listLiveCampaignGrants: vi.fn(() => grants.filter((grant) => grant.requestedBy.startsWith('campaign:')
      && grant.decision === 'allow' && grant.expiresAt > Date.now() && !grant.revokedAt && !grant.consumedAt)),
    consumeGrant: vi.fn((grantId: string) => {
      const grant = grants.find((item) => item.id === grantId);
      if (!grant) {
        return null;
      }
      grant.consumedAt = Date.now();
      return { ...grant };
    }),
    revokeGrant: vi.fn((grantId: string, reason?: string) => {
      const grant = grants.find((item) => item.id === grantId);
      if (!grant) {
        return null;
      }
      grant.revokedAt = Date.now();
      grant.decidedBy = 'revoked';
      grant.reason = reason ?? grant.reason;
      return { ...grant };
    }),
    createGrant: vi.fn((input: Omit<BrowserPermissionGrant, 'id' | 'createdAt' | 'revokedAt' | 'consumedAt'>) => {
      const grant: BrowserPermissionGrant = {
        id: `grant-${grants.length + 1}`,
        createdAt: Date.now(),
        ...input,
      };
      grants.push(grant);
      return grant;
    }),
  };
  const approvalStore = {
    resolveDeviceLoginRequest: vi.fn(() => null),
    // Secret-recovery approvals are exercised against the real store in their own specs.
    findReusableSecretRecoveryRequest: vi.fn(() => null),
    resolveSecretRecoveryRequest: vi.fn(() => null),
    setSecretRecoveryProgress: vi.fn(() => null),
    expireDeviceLoginRequest: vi.fn((requestId: string) => approvalRequests.find(request => request.requestId === requestId) ?? null),
    createRequest: vi.fn((input: Omit<BrowserApprovalRequest, 'id' | 'requestId' | 'status' | 'createdAt' | 'decidedAt' | 'grantId'>) => {
      const request: BrowserApprovalRequest = {
        id: `request-${approvalRequests.length + 1}`,
        requestId: `request-${approvalRequests.length + 1}`,
        status: 'pending',
        createdAt: Date.now(),
        ...input,
      };
      approvalRequests.push(request);
      return request;
    }),
    getRequest: vi.fn((requestId: string, instanceId?: string) =>
      approvalRequests.find((request) =>
        request.requestId === requestId && (!instanceId || request.instanceId === instanceId),
      ) ?? null,
    ),
    listRequests: vi.fn(() => approvalRequests),
    resolveRequest: vi.fn((requestId: string, resolution: { status: BrowserApprovalRequest['status']; grantId?: string }) => {
      const request = approvalRequests.find((item) => item.requestId === requestId);
      if (!request) {
        return null;
      }
      request.status = resolution.status;
      request.grantId = resolution.grantId ?? request.grantId;
      request.decidedAt = Date.now();
      return request;
    }),
  };
  const profileRegistry = {
    createProfile: vi.fn((input) => ({ ...(profile ?? makeProfile()), ...input })),
    resolveProfileDir: vi.fn((profileId) => `/tmp/browser-profiles/${profileId}`),
  };
  const profileStore = {
    listProfiles: () => profiles,
    getProfile: (profileId: string) => (profile && profileId === profile.id ? profile : null),
    updateProfile: vi.fn((_profileId, patch) => ({ ...(profile ?? makeProfile()), ...patch })),
    deleteProfile: vi.fn(),
    setRuntimeState: vi.fn((_profileId: string, patch) => ({ ...(profile ?? makeProfile()), ...patch })),
  };
  const extensionTabStore = {
    attachTab: vi.fn((
      input,
      options?: { nodeId?: string; nodeName?: string; extensionInstanceId?: string },
    ) => ({
      profileId: makeExistingTabProfileId(options?.nodeId, input.windowId, input.tabId, options?.extensionInstanceId),
      targetId: `${makeExistingTabProfileId(
        options?.nodeId,
        input.windowId,
        input.tabId,
        options?.extensionInstanceId,
      )}:target`,
      tabId: input.tabId,
      windowId: input.windowId,
      ...(options?.nodeId ? { nodeId: options.nodeId } : {}),
      ...(options?.nodeName ? { nodeName: options.nodeName } : {}),
      ...(options?.extensionInstanceId ? { extensionInstanceId: options.extensionInstanceId } : {}),
      title: input.title,
      url: input.url,
      origin: new URL(input.url).origin,
      allowedOrigins: input.allowedOrigins ?? [
        {
          scheme: new URL(input.url).protocol === 'http:' ? 'http' : 'https',
          hostPattern: new URL(input.url).hostname,
          includeSubdomains: false,
        },
      ],
      text: input.text,
      textUnavailableReason: input.textUnavailableReason,
      inspectionState: input.inspectionState,
      screenshotBase64: input.screenshotBase64,
      attachedAt: Date.now(),
      updatedAt: Date.now(),
    })),
    getTab: vi.fn((profileId: string, targetId: string) =>
      overrides.existingTab &&
        overrides.existingTab.profileId === profileId &&
        overrides.existingTab.targetId === targetId
        ? {
          tabId: overrides.existingTab.tabId ?? 42,
          windowId: overrides.existingTab.windowId ?? 7,
          attachedAt: 1,
          updatedAt: 2,
          ...overrides.existingTab,
        }
        : null,
    ),
    listTabs: vi.fn(() =>
      overrides.existingTab
        ? [{
          tabId: overrides.existingTab.tabId ?? 42,
          windowId: overrides.existingTab.windowId ?? 7,
          attachedAt: 1,
          updatedAt: 2,
          ...overrides.existingTab,
        }]
        : [],
    ),
    detachTab: vi.fn(),
    reconcileInventory: vi.fn(() => 0),
  };
  const serviceOptions: BrowserGatewayServiceOptions = {
    profileStore,
    profileRegistry,
    targetRegistry: {
      listTargets,
      selectTarget: vi.fn((targetId: string) => ({ ...target, id: targetId, status: 'selected' as const })),
    },
    driver,
    extensionTabStore,
    extensionCommandStore: overrides.extensionCommandStore,
    // Reliability hardening is exercised by its own dedicated specs; existing
    // service specs keep their exact command sequences (no sentinel scans).
    persistenceSentinel: overrides.persistenceSentinel ?? null,
    writeJournal: overrides.writeJournal ?? null,
    extensionContactState: overrides.extensionContactState ?? {
      getLastExtensionContactAt: () => Date.now(),
      isExtensionContactFresh: () => true,
      describeExtensionContact: (nodeId: string) => ({
        nodeId,
        lastContactAt: Date.now(),
        silent: false,
      }),
      getContactGapStats: () => ({ gapCount: 0, longestGapMs: 0 }),
      getExtensionRuntime: () => ({ extensionVersion: '0.2.18', extensionStartedAt: 1_000 }),
    },
    // Default to a healthy local channel so existing specs keep their exact
    // command sequences; local-channel specs override it explicitly.
    localExtensionChannel: overrides.localExtensionChannel ?? (() => ({
      channelId: 'local',
      state: 'ready' as const,
      installed: true,
      registered: true,
      polling: true,
      queue: { queuedCount: 0, inFlightCount: 0, waitingPollerCount: 1 },
      contactGaps: { gapCount: 0, longestGapMs: 0 },
      sharedTabCount: 0,
      summary: 'Local extension channel is polling (last contact 0s ago).',
    })),
    auditStore,
    grantStore,
    approvalStore,
    credentialVault: overrides.credentialVault,
    credentialAuthorizations: overrides.credentialAuthorizations,
    emailCodeReader: overrides.emailCodeReader,
    allowSharedTabCredentialFill: overrides.allowSharedTabCredentialFill,
    autoApproveRequests: overrides.autoApproveRequests,
    resolvePreferredDebugPort: overrides.resolvePreferredDebugPort,
    stageUploadFileOnNode: overrides.stageUploadFileOnNode,
    mutationEffectDelay: overrides.mutationEffectDelay ?? (async () => undefined),
    workerNodeRegistry: overrides.workerNodeRegistry,
    sendServiceRpc: overrides.sendServiceRpc,
    extensionRecoveryDelay: overrides.extensionRecoveryDelay,
    extensionRecoveryNow: overrides.extensionRecoveryNow,
    extensionRecoveryPollTimeoutMs: overrides.extensionRecoveryPollTimeoutMs,
    extensionRecoveryPollIntervalMs: overrides.extensionRecoveryPollIntervalMs,
    extensionRecoveryResetNodeConnection: overrides.extensionRecoveryResetNodeConnection,
    extensionRecoveryDeliveryHealth: overrides.extensionRecoveryDeliveryHealth,
    extensionRecoveryClearDeliveryHealth: overrides.extensionRecoveryClearDeliveryHealth,
    pageChallengeProbe: overrides.pageChallengeProbe === 'default' ? undefined : overrides.pageChallengeProbe ?? null,
    healthService: overrides.healthService ?? {
      diagnose: async (): Promise<BrowserGatewayHealthReport> => ({
        status: 'ready',
        checkedAt: 1,
        chromeRuntime: {
          available: true,
        },
        localExtension: {
          channelId: 'local',
          state: 'ready',
          installed: true,
          registered: true,
          polling: true,
          queue: { queuedCount: 0, inFlightCount: 0, waitingPollerCount: 0 },
          contactGaps: { gapCount: 0, longestGapMs: 0 },
          sharedTabCount: 0,
          manifestPath: '/tmp/test-native-messaging/com.ai_orchestrator.browser_gateway.json',
          summary: 'Local extension channel is polling (last contact 0s ago).',
        },
        secretObservationProtection: { settingEnabled: true, local: { reported: false } },
        managedProfiles: {
          total: profiles.length,
          running: profiles.filter((item) => item.status === 'running').length,
          locked: 0,
          errors: 0,
        },
        renderer: 'unknown',
        targetRenderers: [],
        mcpBridge: {
          available: true,
        },
        remoteExtensions: {
          total: 0,
          ready: 0,
          silent: 0,
          nodes: [],
        },
        providerCapabilities: {
          claude: 'available_via_mcp',
          copilot: 'available_via_acp_mcp',
          codex: 'available_via_mcp',
          gemini: 'unconfigured_adapter_injection_missing',
        },
        providerCapabilityDetails: {
          claude: {
            available: true,
            status: 'available_via_mcp',
            message: 'Available',
          },
          copilot: {
            available: true,
            status: 'available_via_acp_mcp',
            message: 'Available',
          },
          codex: {
            available: true,
            status: 'available_via_mcp',
            message: 'Available',
          },
          gemini: {
            available: false,
            status: 'unconfigured_adapter_injection_missing',
            message: 'Unavailable',
          },
        },
        rawLegacyAutomation: {
          surface: 'legacy_raw_browser_automation',
          status: 'ready',
          checkedAt: 1,
          runtimeAvailable: true,
          nodeAvailable: true,
          inAppConfigured: true,
          inAppConnected: true,
          inAppToolCount: 1,
          configDetected: true,
          configSources: [],
          browserToolNames: ['browser_snapshot'],
          warnings: [],
          suggestions: [],
        },
        controls: {
          press_key: {
            sharedTabs: true,
            managedProfiles: true,
            mechanism: 'native keystrokes',
          },
          set_viewport: {
            sharedTabs: true,
            managedProfiles: true,
            windowScope: 'shared-tab only',
          },
          set_zoom: {
            sharedTabs: true,
            managedProfiles: false,
            mechanism: 'chrome.tabs.setZoom',
          },
          handle_dialog: {
            sharedTabs: true,
            managedProfiles: false,
            mechanism: 'Page.handleJavaScriptDialog',
          },
        },
        warnings: [],
      }),
    },
  };
  const service = overrides.useSingleton
    ? BrowserGatewayService.initialize(serviceOptions)
    : new BrowserGatewayService(serviceOptions);

  return {
    service,
    audits,
    driver,
    auditStore,
    grantStore,
    approvalStore,
    approvalRequests,
    grants,
    profileStore,
    profileRegistry,
    extensionTabStore,
  };
}

export function makeGrant(overrides: Partial<BrowserPermissionGrant> = {}): BrowserPermissionGrant {
  return {
    id: 'grant-1',
    mode: 'session',
    instanceId: 'instance-1',
    provider: 'copilot',
    profileId: 'profile-1',
    allowedOrigins: [
      {
        scheme: 'http',
        hostPattern: 'localhost',
        port: 4567,
        includeSubdomains: false,
      },
    ],
    allowedActionClasses: ['input'],
    allowExternalNavigation: false,
    autonomous: false,
    requestedBy: 'user',
    decidedBy: 'user',
    decision: 'allow',
    expiresAt: 9_999_999_999_999,
    createdAt: 1_000,
    ...overrides,
  };
}

export function makeRelayNode(id = 'node-1', name = 'Windows PC'): WorkerNodeInfo {
  return {
    id,
    name,
    address: '127.0.0.1',
    status: 'connected',
    activeInstances: 0,
    capabilities: {
      platform: 'win32',
      arch: 'x64',
      cpuCores: 8,
      totalMemoryMB: 16_384,
      availableMemoryMB: 8_192,
      supportedClis: ['claude'],
      hasBrowserRuntime: true,
      hasBrowserMcp: true,
      hasExtensionRelay: true,
      extensionRelay: {
        enabled: true,
        running: true,
      },
      hasAndroidMcp: false,
      hasDocker: false,
      maxConcurrentInstances: 2,
      workingDirectories: [],
      browsableRoots: [],
      discoveredProjects: [],
    },
  };
}
