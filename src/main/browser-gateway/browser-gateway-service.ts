import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import type {
  BrowserAccessibilityNode,
  BrowserAccessibilitySnapshotRequest,
  BrowserApprovalRequest,
  BrowserApprovalRequestLookup,
  BrowserApprovalStatusRequest,
  BrowserApproveRequestPayload,
  BrowserAttachExistingTabRequest,
  BrowserAuditEntry,
  BrowserClickRequest,
  BrowserControlVerifyExpectation,
  BrowserCreateGrantRequest,
  BrowserDenyRequestPayload,
  BrowserDownloadFileRequest,
  BrowserDownloadFileResult,
  BrowserElementCandidate,
  BrowserEvaluateRequest,
  BrowserEvaluateResult,
  BrowserMutationNoEffectEvidence, BrowserReloadResult, BrowserRecoverExtensionResult, BrowserRecoverSecretObservationRequest, BrowserSecretRecoveryOutcome,
  BrowserAssertPersistedRequest,
  BrowserFillFormRequest,
  BrowserFillHttpAuthResult,
  BrowserGatewayResult,
  BrowserHttpAuthChallenge,
  BrowserWriteJournalRequest,
  BrowserListApprovalRequestsRequest,
  BrowserListGrantsRequest,
  BrowserManualStepRequest,
  BrowserPermissionGrant,
  BrowserRequestGrantRequest,
  BrowserRequestUserLoginRequest,
  BrowserRevokeGrantRequest,
  BrowserQueryElementsRequest,
  BrowserSelectRequest,
  BrowserProfile,
  BrowserTypeRequest,
  BrowserUploadFileRequest,
  BrowserTarget,
} from '@contracts/types/browser';
import { BrowserAuditStore, getBrowserAuditStore } from './browser-audit-store';
import { getBrowserCampaignRuntime } from './browser-campaign-runtime';
import { trackTabClaims } from './browser-tab-claim-tracking';
import { getBrowserReliabilityEvents } from './browser-reliability-events';
import { getBrowserTargetPersistenceSentinel } from './browser-target-persistence-sentinel';
import { getBrowserWriteJournal, type BrowserWriteJournalEntry } from './browser-write-journal';
import type { BrowserAssertPersistedData } from './browser-assert-persisted-operation';
import {
  assertPersistedOperation,
  writeJournalListOperation,
  type BrowserReliabilityOperationDeps,
} from './browser-reliability-operations';
import { getBrowserEscalationService } from './browser-unattended-services';
import { BrowserApprovalStore, getBrowserApprovalStore } from './browser-approval-store';
import { BrowserGrantStore, getBrowserGrantStore } from './browser-grant-store';
import { BrowserProfileStore, getBrowserProfileStore } from './browser-profile-store';
import { BrowserProfileRegistry, getBrowserProfileRegistry } from './browser-profile-registry';
import { BrowserTargetRegistry, getBrowserTargetRegistry } from './browser-target-registry';
import {
  PuppeteerBrowserDriver,
  getPuppeteerBrowserDriver,
  type BrowserSnapshot,
} from './puppeteer-browser-driver';
import { BrowserHealthService, getBrowserHealthService } from './browser-health-service';
import { isOriginAllowed } from './browser-origin-policy';
import {
  toAgentSafeAudit,
  toAgentSafeHealth,
  toAgentSafeProfile,
  toAgentSafeTarget,
} from './browser-safe-dto';
import {
  redactBrowserNetworkRequests,
  redactElementContext,
} from './browser-redaction';
import { normalizeAccessibilityNodes, normalizeEvaluateResult } from './browser-gateway-normalizers';
import { readBrowserTargetData } from './browser-gateway-read-target-data';
import { BrowserManualHandoffOperations } from './browser-manual-handoff-operations';
import { classifyBrowserFillForm } from './browser-action-classifier';
import { createBrowserPageChallengeProbe } from './browser-page-challenge-probe';
import { validateBrowserUploadPath, type BrowserUploadPolicyResult } from './browser-upload-policy';
import { resolveBrowserUploadGrant } from './browser-upload-grant';
import {
  BrowserExtensionTabStore,
  type BrowserExistingTabAttachment,
  getBrowserExtensionTabStore,
} from './browser-extension-tab-store';
import {
  BrowserExtensionCommandStore,
  getBrowserExtensionCommandStore,
  type BrowserExtensionCommandName,
} from './browser-extension-command-store';
import {
  getBrowserExtensionContactState,
  type BrowserExtensionContactStateReader,
} from './browser-extension-contact-state';
import {
  confirmBrowserExtensionCredentialWrite,
  readHttpAuthChallengeOrigin,
  readHttpAuthCompletion,
  supportsBrowserExtensionFieldOriginProbe,
  supportsBrowserExtensionHttpAuthChallenge,
  supportsBrowserExtensionPinnedRead,
  supportsSecureBrowserExtensionCredentialFill,
  supportsSecureBrowserExtensionHttpAuth,
} from './browser-extension-credential-compatibility';
import { readFieldOriginProbe } from './browser-credential-fill-targeting';
import {
  getBrowserLocalExtensionHealth,
  type BrowserLocalExtensionHealth,
} from './browser-local-extension-health';
import {
  isRemoteExtensionContactFresh,
  remoteExtensionContactSummary,
} from './browser-extension-node-contact';
import { BrowserGatewayActionGuard, type BrowserGatewayPreparedMutation } from './browser-gateway-action-guard';
import { providerFromContext } from './browser-provider';
import { statedReason } from './browser-approval-reason';
import { autoApproveBrowserApproval } from './browser-auto-approve';
import { HEAVY_DOM_COMMAND_TIMEOUT_MS } from './browser-mutation-safety';
import {
  defaultManualStepPrompt,
  extractTabPayload,
  manualStepActionClass,
  proposedUploadRoots,
  safeTargetFromExistingTab,
  tryParseWebUrl,
} from './browser-gateway-service-helpers';
import { credentialScopeForProfile, existingTabGrantNodeId } from './browser-grant-scope';
import { BrowserGatewayResultRecorder, type BrowserGatewayResultInput } from './browser-gateway-result';
import {
  BrowserExistingTabOperations,
  normalizeDownloadFileResult,
} from './browser-existing-tab-operations';
import {
  readExistingTabConsoleMessages,
  readExistingTabNetworkRequests,
} from './browser-existing-tab-capture';
import { BrowserGatewayApprovalOperations } from './browser-gateway-approval-operations';
import { BrowserGrantRequestOperations } from './browser-grant-request-operations';
import { normalizeElementCandidates } from './browser-element-candidates';
import {
  browserActionTargetLabel,
  browserActionTargetPayload,
  browserFillFieldTargetLabel,
  placeholderExistingTabProfileRoot,
} from './browser-gateway-target-utils';
import type {
  BrowserGatewayAttachExistingTabRequest,
  BrowserGatewayAuditLogRequest,
  BrowserGatewayContext,
  BrowserGatewayCreateProfileRequest,
  BrowserGatewayCreateAgentCredentialRequest,
  BrowserGatewayExecuteFillPlanRequest,
  BrowserGatewayFillCredentialRequest,
  BrowserGatewayFillHttpAuthRequest,
  BrowserGatewayFillSecretRequest,
  BrowserGatewayFindOrOpenRequest,
  BrowserGatewayCloseMatchingRequest,
  BrowserGatewayCloseTabRequest,
  BrowserGatewayListTargetsRequest,
  BrowserGatewayPreflightTargetRequest,
  BrowserGatewayMutatingActionRequest,
  BrowserGatewayNavigateRequest,
  BrowserGatewayReloadRequest, BrowserGatewayRecoverExtensionRequest,
  BrowserGatewayScreenshotRequest,
  BrowserGatewayServiceOptions,
  BrowserGatewaySnapshotRequest,
  BrowserGatewayTargetRequest,
  BrowserGatewayUpdateProfileRequest,
} from './browser-gateway-service-types';
import { browserSnapshotText } from './browser-snapshot-text';
import type { FillControlReadback, FillPlanResult } from './browser-fill-plan-executor';
import {
  executeFillPlanOperation,
  fillCredentialOperation,
  type FillOperationDeps,
} from './browser-form-fill-operations';
import { createAgentCredentialOperation } from './browser-agent-credential-operation';
import { fillHttpAuthOperation } from './browser-http-auth-fill-operation';
import { fillDeviceSignInCodeOperation, type DeviceSignInFillRequest } from './cli-device-sign-in-fill';
import { BrowserOneTimeCodeFillLedger } from './browser-one-time-code-submit';
import { fillSecretOperation } from './browser-secret-fill-operation';
import {
  normalizeExistingTabControlReadback,
  verifyGatewayFillFormReadback,
  verifyGatewayMutationReadback,
  type BrowserGatewayMutationReadbackDeps,
} from './browser-gateway-mutation-readback';
import {
  appendBrowserUploadRecoveryHint,
  basenameForUploadPath,
  verifyUploadedFileSelection,
} from './browser-upload-verify';
import { getWorkerNodeRegistry } from '../remote-node/worker-node-registry';
import { stageBrowserUploadOnNode } from './browser-remote-upload-staging';
import { BrowserTargetDiscoveryOperations } from './browser-target-discovery-operations';
import { BrowserCloseTabOperations } from './browser-close-tab-operations';
import { BrowserAgentTabLedger } from './browser-agent-tab-ledger';
import { withBrowserSessionOfInstance } from './browser-session-context';
import type { BrowserLiveTestPressInterruption } from './browser-live-test-press-interruption';
import { BrowserProtectedTabHygiene } from './browser-protected-tab-hygiene';
import type { BrowserTargetPreflightResult } from './browser-target-preflight';
import { withBrowserSnapshotLiveness } from './browser-target-liveness';
import { BrowserReloadOperation } from './browser-reload-operation';
import { BrowserMutationEffectVerifier } from './browser-mutation-effect-verifier';
import {
  createBrowserInputControlOperations,
  type BrowserInputControlOperations,
} from './browser-input-control-operations';
import { handleBrowserDialog } from './browser-dialog-operations';
import { requireUserForMutatingActionResult } from './browser-mutation-result';
import type {
  BrowserHandleDialogRequest,
  BrowserHandleDialogResult,
  BrowserPressKeyRequest,
  BrowserPressKeyResult,
  BrowserSetViewportRequest,
  BrowserSetViewportResult,
  BrowserSetZoomRequest,
  BrowserSetZoomResult,
} from '@contracts/schemas/browser';
import { BrowserExtensionRecoveryOperation } from './browser-extension-recovery-operation';
import type { BrowserSecretRecoveryOperations, BrowserSecretRecoveryOptions } from './browser-secret-recovery-operations';
import { createBrowserSecretRecoveryOperations } from './browser-secret-recovery-wiring';
export type {
  BrowserGatewayAttachExistingTabRequest,
  BrowserGatewayAuditLogRequest,
  BrowserGatewayContext,
  BrowserGatewayCreateProfileRequest,
  BrowserGatewayFindOrOpenRequest,
  BrowserGatewayListTargetsRequest,
  BrowserGatewayMutatingActionRequest,
  BrowserGatewayNavigateRequest,
  BrowserGatewayReloadRequest,
  BrowserGatewayRecoverExtensionRequest,
  BrowserGatewayScreenshotRequest,
  BrowserGatewayServiceOptions,
  BrowserGatewaySnapshotRequest,
  BrowserGatewayTargetRequest,
  BrowserGatewayUpdateProfileRequest,
} from './browser-gateway-service-types';
export class BrowserGatewayService {
  private static instance: BrowserGatewayService | null = null;
  private readonly profileStore: Pick<
    BrowserProfileStore,
    'listProfiles' | 'getProfile' | 'updateProfile' | 'deleteProfile' | 'setRuntimeState'
  >;
  private readonly profileRegistry: Pick<BrowserProfileRegistry, 'createProfile' | 'resolveProfileDir'>;
  private readonly targetRegistry: Pick<BrowserTargetRegistry, 'listTargets' | 'selectTarget'>;
  private readonly driver: Pick<
    PuppeteerBrowserDriver,
    | 'openProfile'
    | 'closeProfile'
    | 'listTargets'
    | 'refreshTarget'
    | 'navigate'
    | 'snapshot'
    | 'accessibilitySnapshot'
    | 'evaluate'
    | 'screenshot'
    | 'consoleMessages'
    | 'networkRequests'
    | 'waitFor'
    | 'queryElements'
    | 'inspectElement'
    | 'fingerprintElementText'
    | 'click'
    | 'type'
    | 'fillForm'
    | 'select'
    | 'pressKey'
    | 'viewport'
    | 'readControl'
    | 'setChecked'
    | 'uploadFile'
    | 'downloadFile'
    | 'closeTarget'
    | 'listWedgedTargets'
  >;
  private readonly extensionTabStore: Pick<
    BrowserExtensionTabStore,
    'attachTab' | 'getTab' | 'detachTab' | 'listTabs' | 'reconcileInventory'
  >;
  private readonly extensionCommandStore: Pick<BrowserExtensionCommandStore, 'sendCommand'>;
  private readonly extensionContactState: BrowserExtensionContactStateReader;
  private readonly describeLocalExtensionChannel: () => BrowserLocalExtensionHealth;
  private readonly auditStore: Pick<BrowserAuditStore, 'record' | 'list' | 'countChromeProfileUse'>;
  private readonly grantStore: Pick<BrowserGrantStore, 'listGrants' | 'consumeGrant' | 'createGrant' | 'revokeGrant'>;
  private readonly approvalStore: Pick<BrowserApprovalStore, 'createRequest' | 'getRequest' | 'listRequests' | 'resolveRequest' | 'resolveDeviceLoginRequest' | 'expireDeviceLoginRequest' | 'findReusableSecretRecoveryRequest' | 'resolveSecretRecoveryRequest' | 'setSecretRecoveryProgress' | 'watchSecretRecoveryStops'>;
  private readonly healthService: Pick<BrowserHealthService, 'diagnose'>;
  private credentialVault?: BrowserGatewayServiceOptions['credentialVault'];
  private credentialAuthorizations?: BrowserGatewayServiceOptions['credentialAuthorizations'];
  private emailCodeReader?: BrowserGatewayServiceOptions['emailCodeReader'];
  private readonly oneTimeCodeFills = new BrowserOneTimeCodeFillLedger();
  private allowSharedTabCredentialFill: (profileId: string) => boolean;
  private autoApproveRequests?: BrowserGatewayServiceOptions['autoApproveRequests'];
  private resolvePreferredDebugPort?: BrowserGatewayServiceOptions['resolvePreferredDebugPort'];
  private stageUploadFileOnNode: NonNullable<BrowserGatewayServiceOptions['stageUploadFileOnNode']>;
  private readonly actionGuard: BrowserGatewayActionGuard;
  private readonly resultRecorder: BrowserGatewayResultRecorder;
  private readonly persistenceSentinel: BrowserGatewayServiceOptions['persistenceSentinel'];
  private readonly writeJournal: BrowserGatewayServiceOptions['writeJournal'];
  private readonly reliabilityEvents: NonNullable<BrowserGatewayServiceOptions['reliabilityEvents']>;
  private readonly existingTabOperations: BrowserExistingTabOperations;
  private readonly targetDiscoveryOperations: BrowserTargetDiscoveryOperations;
  private readonly closeTabOperations: BrowserCloseTabOperations;
  private readonly agentTabs = new BrowserAgentTabLedger();
  private readonly protectedTabs: BrowserProtectedTabHygiene;
  private isSessionLive: (instanceId: string) => boolean;
  private readonly approvalOperations: BrowserGatewayApprovalOperations;
  private readonly grantRequestOperations: BrowserGrantRequestOperations;
  private readonly manualHandoffOperations: BrowserManualHandoffOperations;
  private readonly reloadOperation: BrowserReloadOperation;
  private readonly extensionRecoveryOperation: BrowserExtensionRecoveryOperation;
  private readonly secretRecovery: BrowserSecretRecoveryOperations;
  private readonly mutationEffectVerifier: BrowserMutationEffectVerifier;
  private readonly inputControls: BrowserInputControlOperations;
  /** Set only by a live-test copy's own handler registration; a normal app never has one. */
  private liveTestPressInterruption: Pick<BrowserLiveTestPressInterruption, 'claim'> | undefined;
  constructor(options: BrowserGatewayServiceOptions = {}) {
    this.profileStore = options.profileStore ?? getBrowserProfileStore();
    this.profileRegistry = options.profileRegistry ?? getBrowserProfileRegistry();
    this.targetRegistry = options.targetRegistry ?? getBrowserTargetRegistry();
    this.driver = options.driver ?? getPuppeteerBrowserDriver();
    this.extensionTabStore = options.extensionTabStore ?? getBrowserExtensionTabStore();
    this.extensionCommandStore = trackTabClaims(options.extensionCommandStore ?? getBrowserExtensionCommandStore(), this.agentTabs);
    this.extensionContactState = options.extensionContactState ?? getBrowserExtensionContactState();
    this.describeLocalExtensionChannel = options.localExtensionChannel
      ?? (() => getBrowserLocalExtensionHealth());
    this.auditStore = options.auditStore ?? getBrowserAuditStore();
    this.grantStore = options.grantStore ?? getBrowserGrantStore();
    this.approvalStore = options.approvalStore ?? getBrowserApprovalStore();
    this.healthService = options.healthService ?? getBrowserHealthService();
    this.credentialVault = options.credentialVault;
    this.credentialAuthorizations = options.credentialAuthorizations;
    this.emailCodeReader = options.emailCodeReader;
    // Default false: shared-tab credential fills stay managed-only unless the
    // app root wires the operator opt-in setting in.
    this.allowSharedTabCredentialFill = options.allowSharedTabCredentialFill ?? (() => false);
    this.autoApproveRequests = options.autoApproveRequests;
    this.resolvePreferredDebugPort = options.resolvePreferredDebugPort;
    this.stageUploadFileOnNode = options.stageUploadFileOnNode ?? stageBrowserUploadOnNode;
    this.resultRecorder = new BrowserGatewayResultRecorder(this.auditStore);
    // Reliability hardening: `null` disables (test fakes); undefined = singletons.
    this.persistenceSentinel = options.persistenceSentinel === undefined
      ? getBrowserTargetPersistenceSentinel()
      : options.persistenceSentinel;
    this.writeJournal = options.writeJournal === undefined
      ? getBrowserWriteJournal()
      : options.writeJournal;
    this.reliabilityEvents = options.reliabilityEvents ?? getBrowserReliabilityEvents();
    // Without a live-session check no session counts as ended, so nothing is closed for idleness.
    this.isSessionLive = options.isSessionLive ?? (() => true);
    this.protectedTabs = new BrowserProtectedTabHygiene({
      tabs: this.extensionTabStore, ledger: this.agentTabs,
      isSessionLive: (instanceId) => this.isSessionLive(instanceId),
      closeTab: (request) => this.closeTab(request),
    });
    this.existingTabOperations = new BrowserExistingTabOperations({
      protectedTabs: this.protectedTabs,
      extensionCommandStore: this.extensionCommandStore,
      extensionTabStore: this.extensionTabStore,
      isRemoteExtensionContactFresh: (nodeId, instanceId) => isRemoteExtensionContactFresh(nodeId, { extensionContactState: this.extensionContactState }, instanceId),
      describeRemoteExtensionContact: (nodeId) =>
        remoteExtensionContactSummary(nodeId, { extensionContactState: this.extensionContactState }),
      grantStore: this.grantStore,
      approvalStore: this.approvalStore,
      result: <T>(params: BrowserGatewayResultInput<T>) => this.result(params),
      autoApproveApproval: (approval) => this.autoApproveApproval(approval),
      onNavigateSucceeded: (request) => getBrowserCampaignRuntime()?.recordNavigation(request),
      ...(this.persistenceSentinel ? { persistenceSentinel: this.persistenceSentinel } : {}),
      ...(this.writeJournal ? { writeJournal: this.writeJournal } : {}),
      getLastChannelDisconnectAt: (nodeId) =>
        this.extensionContactState.getLastDisconnect?.(nodeId ?? 'local')?.at,
      reliabilityEvents: this.reliabilityEvents,
    });
    this.targetDiscoveryOperations = new BrowserTargetDiscoveryOperations({
      localExtensionChannel: () => this.describeLocalExtensionChannel(),
      targetRegistry: this.targetRegistry,
      driver: this.driver,
      extensionTabStore: this.extensionTabStore,
      extensionCommandStore: this.extensionCommandStore,
      chromeProfileUsage: this.auditStore,
      agentTabs: this.agentTabs,
      extensionContactState: this.extensionContactState,
      getWorkerNodes: () => getWorkerNodeRegistry().getAllNodes(),
      getWorkerNode: (nodeId) => getWorkerNodeRegistry().getNode(nodeId),
      result: <T>(params: BrowserGatewayResultInput<T>) => this.result(params),
    });
    this.closeTabOperations = new BrowserCloseTabOperations({
      targetRegistry: this.targetRegistry,
      driver: this.driver,
      extensionTabStore: this.extensionTabStore,
      existingTabOperations: this.existingTabOperations,
      getWorkerNodes: () => getWorkerNodeRegistry().getAllNodes(),
      result: <T>(params: BrowserGatewayResultInput<T>) => this.result(params),
    });
    this.manualHandoffOperations = new BrowserManualHandoffOperations({
      approvalStore: this.approvalStore,
      extensionTabStore: this.extensionTabStore,
      profileStore: this.profileStore,
      getLiveTarget: (profileId, targetId) => this.getLiveTarget(profileId, targetId),
      autoApproveApproval: (approval) => this.autoApproveApproval(approval),
      result: <T>(params: BrowserGatewayResultInput<T>) => this.result(params),
    });
    this.grantRequestOperations = new BrowserGrantRequestOperations({
      extensionTabStore: this.extensionTabStore,
      profileStore: this.profileStore,
      grantStore: this.grantStore,
      approvalStore: this.approvalStore,
      getLiveTarget: (profileId, targetId) => this.getLiveTarget(profileId, targetId),
      autoApproveApproval: (approval) => this.autoApproveApproval(approval),
      result: <T>(params: BrowserGatewayResultInput<T>) => this.result(params),
    });
    this.approvalOperations = new BrowserGatewayApprovalOperations({
      approvalStore: this.approvalStore,
      grantStore: this.grantStore,
      profileStore: this.profileStore,
      autoApproveApproval: (approval) => this.autoApproveApproval(approval),
      onSecretRecoveryApproved: (approval) => void this.secretRecovery.start(approval),
      result: <T>(params: BrowserGatewayResultInput<T>) => this.result(params),
    });
    this.secretRecovery = createBrowserSecretRecoveryOperations({ approvalStore: this.approvalStore,
      extensionTabStore: this.extensionTabStore, existingTabOperations: this.existingTabOperations,
      extensionContactState: this.extensionContactState, service: this, result: (params) => this.result(params) });
    this.actionGuard = new BrowserGatewayActionGuard({
      profileStore: this.profileStore, targetRegistry: this.targetRegistry,
      probePageChallenge: options.pageChallengeProbe === undefined ? createBrowserPageChallengeProbe({
        extensionTabStore: this.extensionTabStore, driver: this.driver, existingTabOperations: this.existingTabOperations,
        extensionContactState: this.extensionContactState }) : options.pageChallengeProbe ?? undefined,
      driver: this.driver, extensionTabStore: this.extensionTabStore,
      grantStore: this.grantStore, approvalStore: this.approvalStore,
      autoApproveRequests: (request) => Boolean(this.autoApproveRequests?.(request)),
      escalations: { raise: (input) => getBrowserEscalationService().raise(input) },
      oneTimeCodeFills: this.oneTimeCodeFills,
      result: <T>(params: BrowserGatewayResultInput<T>) => this.result(params),
      // Campaign budget enforcement: count every mutation executed under a
      // campaign lease; a tripped budget pauses the campaign + revokes leases.
      onGrantedMutation: (info) => getBrowserCampaignRuntime()?.recordGrantedMutation(info),
    });
    this.reloadOperation = new BrowserReloadOperation({
      extensionTabStore: this.extensionTabStore, existingTabOperations: this.existingTabOperations,
      actionGuard: this.actionGuard, result: <T>(params: BrowserGatewayResultInput<T>) => this.result(params),
    });
    this.extensionRecoveryOperation = new BrowserExtensionRecoveryOperation({ workerNodeRegistry: options.workerNodeRegistry,
      extensionContactState: this.extensionContactState, sendServiceRpc: options.sendServiceRpc,
      delay: options.extensionRecoveryDelay, now: options.extensionRecoveryNow,
      resetNodeConnection: options.extensionRecoveryResetNodeConnection,
      deliveryHealth: options.extensionRecoveryDeliveryHealth,
      clearDeliveryHealth: options.extensionRecoveryClearDeliveryHealth,
      pollTimeoutMs: options.extensionRecoveryPollTimeoutMs, pollIntervalMs: options.extensionRecoveryPollIntervalMs,
      result: <T>(params: BrowserGatewayResultInput<T>) => this.result(params), });
    this.mutationEffectVerifier = new BrowserMutationEffectVerifier({
      driver: this.driver, existingTabOperations: this.existingTabOperations,
      delay: options.mutationEffectDelay ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
      result: <T>(params: BrowserGatewayResultInput<T>) => this.result(params),
    });
    this.inputControls = createBrowserInputControlOperations({
      result: <T>(params: BrowserGatewayResultInput<T>) => this.result(params),
      getExistingTab: (profileId, targetId) => this.extensionTabStore.getTab(profileId, targetId) ?? undefined,
      sendCommand: (attachment, command, payload, timeoutMs, onJournaled, beforeDispatch, onQueued, onReceived) => this.existingTabOperations.sendCommand(attachment, command, payload, timeoutMs, onJournaled, beforeDispatch, onQueued, onReceived),
      claimPressInterruption: (profileId, targetId) => this.liveTestPressInterruption?.claim(profileId, targetId),
      recordFinalMutationFailure: (attachment, seq, reason) => this.existingTabOperations.recordFinalMutationFailure(attachment, seq, reason),
      actionGuard: this.actionGuard,
      effectVerifier: this.mutationEffectVerifier,
      driver: this.driver,
    });
  }

  static getInstance(): BrowserGatewayService {
    if (!this.instance) {
      this.instance = new BrowserGatewayService();
    }
    return this.instance;
  }

  static initialize(options: BrowserGatewayServiceOptions = {}): BrowserGatewayService {
    if (!this.instance) {
      this.instance = new BrowserGatewayService(options);
    } else {
      this.instance.configure(options);
    }
    return this.instance;
  }

  static _resetForTesting(): void {
    this.instance = null;
  }

  private configure(options: BrowserGatewayServiceOptions = {}): void {
    this.credentialVault = options.credentialVault ?? this.credentialVault;
    this.credentialAuthorizations = options.credentialAuthorizations ?? this.credentialAuthorizations;
    this.emailCodeReader = options.emailCodeReader ?? this.emailCodeReader;
    this.allowSharedTabCredentialFill = options.allowSharedTabCredentialFill ?? this.allowSharedTabCredentialFill;
    this.isSessionLive = options.isSessionLive ?? this.isSessionLive;
    if (options.autoApproveRequests) {
      this.autoApproveRequests = options.autoApproveRequests;
    }
    if (options.resolvePreferredDebugPort) {
      this.resolvePreferredDebugPort = options.resolvePreferredDebugPort;
    }
    if (options.stageUploadFileOnNode) {
      this.stageUploadFileOnNode = options.stageUploadFileOnNode;
    }
  }

  /** Live-test copy composition only: lets one armed plan interrupt the next press on its tab. */
  setLiveTestPressInterruption(control: Pick<BrowserLiveTestPressInterruption, 'claim'> | undefined): void {
    this.liveTestPressInterruption = control;
  }

  /** The tab as the gateway knows it (shared Chrome tabs only), for live-test controls that must check ownership. */
  getSharedTabForLiveTest(profileId: string, targetId: string): { nodeId?: string; url: string } | undefined {
    const tab = this.extensionTabStore.getTab(profileId, targetId);
    return tab ? { ...(tab.nodeId ? { nodeId: tab.nodeId } : {}), url: tab.url } : undefined;
  }

  /** Main-process composition only; ordinary and device fills must invalidate each other. */
  getDeviceLoginLedger(): BrowserOneTimeCodeFillLedger { return this.oneTimeCodeFills; }

  async listProfiles(
    context: BrowserGatewayContext = {},
  ): Promise<BrowserGatewayResult<ReturnType<typeof toAgentSafeProfile>[]>> {
    const profiles = this.profileStore.listProfiles().map((profile) =>
      toAgentSafeProfile(profile),
    );
    const noProfilesReason = profiles.length === 0
      ? 'no_managed_profiles_configured_use_browser_find_or_open_or_share_current_tab'
      : undefined;
    return this.result({
      context,
      action: 'list_profiles',
      toolName: 'browser.list_profiles',
      actionClass: 'read',
      decision: 'allowed',
      outcome: 'succeeded',
      reason: noProfilesReason,
      summary: profiles.length === 0
        ? 'No managed Browser Gateway profiles are configured; use browser.find_or_open or ask the user to share the current Chrome tab through the Browser Gateway extension.'
        : `Listed ${profiles.length} browser profiles`,
      data: profiles,
    });
  }

  async createProfile(
    request: BrowserGatewayCreateProfileRequest,
  ): Promise<BrowserGatewayResult<ReturnType<typeof toAgentSafeProfile>>> {
    const { instanceId, provider, ...input } = request;
    const profile = toAgentSafeProfile(this.profileRegistry.createProfile(input));
    return this.result({
      context: { instanceId, provider },
      profileId: profile.id,
      action: 'create_profile',
      toolName: 'browser.create_profile',
      actionClass: 'read',
      decision: 'allowed',
      outcome: 'succeeded',
      summary: `Created browser profile ${profile.label}`,
      data: profile,
    });
  }

  async attachExistingTab(
    request: BrowserGatewayAttachExistingTabRequest,
  ): Promise<BrowserGatewayResult<ReturnType<typeof toAgentSafeTarget> | null>> {
    const { instanceId, provider, nodeId, nodeName, extensionInstanceId, inventory, ...input } = request;
    try {
      const attachment = this.extensionTabStore.attachTab(input, { nodeId, nodeName, extensionInstanceId });
      return this.result({
        context: { instanceId, provider: provider ?? 'orchestrator' },
        profileId: attachment.profileId,
        targetId: attachment.targetId,
        action: 'attach_existing_tab',
        toolName: 'browser.extension_attach_tab',
        actionClass: 'read',
        decision: 'allowed',
        outcome: 'succeeded',
        summary: `Attached existing Chrome tab ${attachment.title ?? attachment.url}`,
        origin: attachment.origin,
        url: attachment.url,
        data: safeTargetFromExistingTab(attachment),
        // LT-217: attachExistingTab is invoked exclusively by the extension's
        // own tab-lifecycle bridge (relay inventory sweep / native host), never
        // by an agent tool call (verified: no MCP tool exposes attach). It is
        // internal bookkeeping, not an agent-attributable browser decision.
        recordAudit: false,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.result({
        context: { instanceId, provider: provider ?? 'orchestrator' },
        action: 'attach_existing_tab',
        toolName: 'browser.extension_attach_tab',
        actionClass: 'read',
        decision: 'denied',
        outcome: 'not_run',
        reason: message,
        summary: `Existing Chrome tab attachment denied: ${message}`,
        url: input.url,
        data: null,
        // LT-217: see the success branch above.
        recordAudit: false,
      });
    } finally {
      if (inventory) {
        this.extensionTabStore.reconcileInventory({
          nodeId, extensionInstanceId, tabs: inventory.tabs, attached: inventory.attached,
        });
      }
    }
  }

  /** The extension found no web tab open in its Chrome profile: drop every tab held for it (its own bookkeeping, not an agent action). */
  reconcileEmptyTabInventory(request: { nodeId?: string; extensionInstanceId?: string }): { pruned: number } {
    return { pruned: this.extensionTabStore.reconcileInventory({ ...request, tabs: [], attached: [] }) };
  }

  async updateProfile(
    request: BrowserGatewayUpdateProfileRequest,
  ): Promise<BrowserGatewayResult<ReturnType<typeof toAgentSafeProfile>>> {
    const { instanceId, provider, profileId, ...patch } = request;
    const profile = toAgentSafeProfile(this.profileStore.updateProfile(profileId, patch));
    return this.result({
      context: { instanceId, provider },
      profileId,
      action: 'update_profile',
      toolName: 'browser.update_profile',
      actionClass: 'read',
      decision: 'allowed',
      outcome: 'succeeded',
      summary: `Updated browser profile ${profile.label}`,
      data: profile,
    });
  }

  async deleteProfile(
    request: BrowserGatewayContext & { profileId: string },
  ): Promise<BrowserGatewayResult<null>> {
    await this.driver.closeProfile(request.profileId).catch(() => undefined);
    this.profileStore.deleteProfile(request.profileId);
    return this.result({
      context: request,
      profileId: request.profileId,
      action: 'delete_profile',
      toolName: 'browser.delete_profile',
      actionClass: 'read',
      decision: 'allowed',
      outcome: 'succeeded',
      summary: 'Deleted browser profile',
      data: null,
    });
  }

  async openProfile(
    request: BrowserGatewayContext & { profileId: string },
  ): Promise<BrowserGatewayResult<ReturnType<typeof toAgentSafeTarget>[] | null>> {
    const profile = this.profileStore.getProfile(request.profileId);
    if (!profile) {
      return this.result({
        context: request,
        profileId: request.profileId,
        action: 'open_profile',
        toolName: 'browser.open_profile',
        actionClass: 'read',
        decision: 'denied',
        outcome: 'not_run',
        reason: 'profile_not_found',
        summary: 'Open profile denied because the profile was not found',
        data: null,
      });
    }

    if (profile.defaultUrl) {
      const originDecision = isOriginAllowed(profile.defaultUrl, profile.allowedOrigins);
      if (!originDecision.allowed) {
        return this.result({
          context: request,
          profileId: profile.id,
          action: 'open_profile',
          toolName: 'browser.open_profile',
          actionClass: 'read',
          decision: 'denied',
          outcome: 'not_run',
          reason: originDecision.reason,
          summary: `Open profile denied because the default URL is outside Browser Gateway origin policy: ${originDecision.reason}`,
          url: profile.defaultUrl,
          data: null,
        });
      }
    }

    try {
      const preferredDebugPort = this.resolvePreferredDebugPort?.(profile.id);
      const targets = await this.driver.openProfile(
        {
          ...profile,
          userDataDir: profile.userDataDir ?? this.profileRegistry.resolveProfileDir(profile.id),
        },
        profile.defaultUrl,
        preferredDebugPort,
      );
      return this.result({
        context: request,
        profileId: profile.id,
        action: 'open_profile',
        toolName: 'browser.open_profile',
        actionClass: 'read',
        decision: 'allowed',
        outcome: 'succeeded',
        summary: 'Opened browser profile',
        data: targets.map((target) => toAgentSafeTarget(target)),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.result({
        context: request,
        profileId: profile.id,
        action: 'open_profile',
        toolName: 'browser.open_profile',
        actionClass: 'read',
        decision: 'allowed',
        outcome: 'failed',
        reason: message,
        summary: `Open profile failed: ${message}`,
        data: null,
      });
    }
  }

  async closeProfile(
    request: BrowserGatewayContext & { profileId: string },
  ): Promise<BrowserGatewayResult<null>> {
    try {
      await this.driver.closeProfile(request.profileId);
      return this.result({
        context: request,
        profileId: request.profileId,
        action: 'close_profile',
        toolName: 'browser.close_profile',
        actionClass: 'read',
        decision: 'allowed',
        outcome: 'succeeded',
        summary: 'Closed browser profile',
        data: null,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.result({
        context: request,
        profileId: request.profileId,
        action: 'close_profile',
        toolName: 'browser.close_profile',
        actionClass: 'read',
        decision: 'allowed',
        outcome: 'failed',
        reason: message,
        summary: `Close profile failed: ${message}`,
        data: null,
      });
    }
  }

  async listTargets(
    request: BrowserGatewayListTargetsRequest = {},
  ): Promise<BrowserGatewayResult<ReturnType<typeof toAgentSafeTarget>[]>> {
    return this.targetDiscoveryOperations.listTargets(request);
  }

  /**
   * Select the best existing logged-in tab for a URL, explaining every
   * rejection. Read-only; never opens or drives anything.
   */
  async preflightTarget(
    request: BrowserGatewayPreflightTargetRequest,
  ): Promise<BrowserGatewayResult<BrowserTargetPreflightResult | null>> {
    return this.targetDiscoveryOperations.preflightTarget(request);
  }

  async findOrOpen(
    request: BrowserGatewayFindOrOpenRequest,
  ): Promise<BrowserGatewayResult<ReturnType<typeof toAgentSafeTarget> | null>> {
    return this.targetDiscoveryOperations.findOrOpen(request);
  }

  /** A session has ended: close the protected tabs it opened (agent-opened tabs only). */
  closeEndedSessionTabs(instanceId: string): Promise<void> {
    return this.protectedTabs.closeEndedSessionTabs(instanceId);
  }

  async closeTab(
    request: BrowserGatewayCloseTabRequest,
  ): Promise<BrowserGatewayResult<import('./browser-close-tab-operations').BrowserCloseTabResult | null>> {
    return this.closeTabOperations.closeTab(request);
  }

  async closeMatching(
    request: BrowserGatewayCloseMatchingRequest,
  ): Promise<BrowserGatewayResult<import('./browser-close-tab-operations').BrowserCloseMatchingResult | null>> {
    return this.closeTabOperations.closeMatching(request);
  }


  async selectTarget(
    request: BrowserGatewayTargetRequest,
  ): Promise<BrowserGatewayResult<ReturnType<typeof toAgentSafeTarget> | null>> {
    const current = this.getTarget(request.profileId, request.targetId);
    if (!current) {
      return this.result({
        context: request,
        profileId: request.profileId,
        targetId: request.targetId,
        action: 'select_target',
        toolName: 'browser.select_target',
        actionClass: 'read',
        decision: 'denied',
        outcome: 'not_run',
        reason: 'target_not_found',
        summary: 'Target selection denied because the target was not found',
        data: null,
      });
    }

    if (current.profileId !== request.profileId) {
      return this.result({
        context: request,
        profileId: request.profileId,
        targetId: request.targetId,
        action: 'select_target',
        toolName: 'browser.select_target',
        actionClass: 'read',
        decision: 'denied',
        outcome: 'not_run',
        reason: 'target_profile_mismatch',
        summary: 'Target selection denied because the target belongs to a different profile',
        data: null,
      });
    }

    const target = this.targetRegistry.selectTarget(request.targetId);
    return this.result({
      context: request,
      profileId: request.profileId,
      targetId: request.targetId,
      action: 'select_target',
      toolName: 'browser.select_target',
      actionClass: 'read',
      decision: 'allowed',
      outcome: 'succeeded',
      summary: 'Selected browser target',
      data: toAgentSafeTarget(target),
    });
  }

  async getHealth(
    context: BrowserGatewayContext = {},
  ): Promise<BrowserGatewayResult<unknown>> {
    const health = toAgentSafeHealth(await this.healthService.diagnose());
    return this.result({
      context,
      action: 'get_health',
      toolName: 'browser.health',
      actionClass: 'read',
      decision: 'allowed',
      outcome: 'succeeded',
      summary: 'Read Browser Gateway health',
      data: health,
    });
  }

  async getAuditLog(
    request: BrowserGatewayAuditLogRequest = {},
  ): Promise<BrowserGatewayResult<BrowserAuditEntry[]>> {
    const audit = this.auditStore.list({
      profileId: request.profileId,
      instanceId: request.instanceId,
      limit: request.limit ?? 100,
    }).map((entry) => toAgentSafeAudit(entry));
    return this.result({
      context: request,
      action: 'get_audit_log',
      toolName: 'browser.get_audit_log',
      actionClass: 'read',
      decision: 'allowed',
      outcome: 'succeeded',
      summary: `Read ${audit.length} Browser Gateway audit entries`,
      data: audit,
    });
  }

  async navigate(
    request: BrowserGatewayNavigateRequest,
  ): Promise<BrowserGatewayResult<{ httpAuthChallenge?: BrowserHttpAuthChallenge } | null>> {
    const existingTab = this.extensionTabStore.getTab(request.profileId, request.targetId);
    if (existingTab) {
      return this.existingTabOperations.navigate(request, existingTab);
    }

    const profile = this.profileStore.getProfile(request.profileId);
    const target = this.getTarget(request.profileId, request.targetId);
    if (!profile || !target) {
      return this.result({
        context: request,
        profileId: request.profileId,
        targetId: request.targetId,
        action: 'navigate',
        toolName: 'browser.navigate',
        actionClass: 'navigate',
        decision: 'denied',
        outcome: 'not_run',
        reason: 'profile_or_target_not_found',
        summary: 'Navigation denied because the profile or target was not found',
        url: request.url,
        data: null,
      });
    }

    const originDecision = isOriginAllowed(request.url, profile.allowedOrigins);
    if (!originDecision.allowed) {
      return this.result({
        context: request,
        profileId: profile.id,
        targetId: target.id,
        action: 'navigate',
        toolName: 'browser.navigate',
        actionClass: 'navigate',
        decision: 'denied',
        outcome: 'not_run',
        reason: originDecision.reason,
        summary: `Navigation denied by Browser Gateway origin policy: ${originDecision.reason}`,
        url: request.url,
        data: null,
      });
    }

    try {
      await this.driver.navigate(profile.id, target.id, request.url);
      getBrowserCampaignRuntime()?.recordNavigation(request);
      return this.result({
        context: request,
        profileId: profile.id,
        targetId: target.id,
        action: 'navigate',
        toolName: 'browser.navigate',
        actionClass: 'navigate',
        decision: 'allowed',
        outcome: 'succeeded',
        summary: 'Navigated within allowed origin',
        origin: originDecision.origin,
        url: request.url,
        data: null,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.result({
        context: request,
        profileId: profile.id,
        targetId: target.id,
        action: 'navigate',
        toolName: 'browser.navigate',
        actionClass: 'navigate',
        decision: 'allowed',
        outcome: 'failed',
        reason: message,
        summary: `Navigation failed: ${message}`,
        origin: originDecision.origin,
        url: request.url,
        data: null,
      });
    }
  }

  async reload(request: BrowserGatewayReloadRequest):
  Promise<BrowserGatewayResult<BrowserReloadResult | null>> {
    return this.reloadOperation.run(request);
  }

  async recoverExtension(request: BrowserGatewayRecoverExtensionRequest): Promise<BrowserGatewayResult<BrowserRecoverExtensionResult | null>> {
    return this.extensionRecoveryOperation.run(request); }

  /** Ask the user, in Harness, to restore access to a tab protected after a saved secret was entered. */
  async recoverSecretObservation(request: BrowserGatewayContext & BrowserRecoverSecretObservationRequest, options?: BrowserSecretRecoveryOptions): Promise<BrowserGatewayResult<BrowserSecretRecoveryOutcome | null>> {
    return this.secretRecovery.recover(request, options); }

  /** The running recovery started by an approval, if any. */
  secretRecoveryCompletion(requestId: string): Promise<BrowserApprovalRequest | null> | undefined {
    return this.secretRecovery.completion(requestId); }

  async snapshot(request: BrowserGatewaySnapshotRequest): Promise<
    BrowserGatewayResult<(BrowserSnapshot & {
      text: string;
      textUnavailableReason?: string;
      httpAuthChallenge?: BrowserHttpAuthChallenge;
    }) | null>
  > {
    const existingTab = this.extensionTabStore.getTab(request.profileId, request.targetId);
    if (existingTab) {
      return withBrowserSnapshotLiveness(await this.existingTabOperations.snapshot(request, existingTab), false);
    }

    const profile = this.profileStore.getProfile(request.profileId);
    const { target, error } = profile
      ? await this.getLiveTarget(request.profileId, request.targetId)
      : { target: null, error: undefined };
    const currentUrl = target?.url;
    if (!profile || !target || !currentUrl) {
      return this.result({
        context: request,
        profileId: request.profileId,
        targetId: request.targetId,
        action: 'snapshot',
        toolName: 'browser.snapshot',
        actionClass: 'read',
        decision: 'denied',
        outcome: 'not_run',
        reason: error ?? 'profile_target_or_url_not_found',
        summary: error
          ? `Snapshot denied because the live browser target could not be refreshed: ${error}`
          : 'Snapshot denied because the profile, target, or URL was not found',
        data: error !== undefined ? this.snapshotFailureData(request.targetId) : null,
      });
    }

    const originDecision = isOriginAllowed(currentUrl, profile.allowedOrigins);
    if (!originDecision.allowed) {
      return this.result({
        context: request,
        profileId: profile.id,
        targetId: target.id,
        action: 'snapshot',
        toolName: 'browser.snapshot',
        actionClass: 'read',
        decision: 'denied',
        outcome: 'not_run',
        reason: originDecision.reason,
        summary: `Snapshot denied by Browser Gateway origin policy: ${originDecision.reason}`,
        url: currentUrl,
        data: null,
      });
    }

    try {
      const snapshot = await this.driver.snapshot(profile.id, target.id);
      return withBrowserSnapshotLiveness(this.result({
        context: request,
        profileId: profile.id,
        targetId: target.id,
        action: 'snapshot',
        toolName: 'browser.snapshot',
        actionClass: 'read',
        decision: 'allowed',
        outcome: 'succeeded',
        summary: 'Captured text snapshot from allowed origin',
        origin: originDecision.origin,
        url: currentUrl,
        data: {
          ...snapshot,
          text: await browserSnapshotText(snapshot.text, request.extractionHint),
        },
      }), this.driver.listWedgedTargets().includes(target.id));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.result({
        context: request,
        profileId: profile.id,
        targetId: target.id,
        action: 'snapshot',
        toolName: 'browser.snapshot',
        actionClass: 'read',
        decision: 'allowed',
        outcome: 'failed',
        reason: message,
        summary: `Snapshot failed: ${message}`,
        origin: originDecision.origin,
        url: currentUrl,
        data: this.snapshotFailureData(target.id, originDecision.origin),
      });
    }
  }

  private snapshotFailureData(targetId: string, origin = 'https://redacted.invalid') {
    return this.driver.listWedgedTargets().includes(targetId) ? {
      title: 'Snapshot unavailable', url: `${origin}/`, text: '',
      renderer: 'wedged' as const, suggestedAction: 'browser.reload' as const,
    } : null;
  }

  async screenshot(
    request: BrowserGatewayScreenshotRequest,
  ): Promise<BrowserGatewayResult<string | null>> {
    const existingTab = this.extensionTabStore.getTab(request.profileId, request.targetId);
    if (existingTab) {
      return this.existingTabOperations.screenshot(request, existingTab);
    }

    const profile = this.profileStore.getProfile(request.profileId);
    const { target, error } = profile
      ? await this.getLiveTarget(request.profileId, request.targetId)
      : { target: null, error: undefined };
    const currentUrl = target?.url;
    if (!profile || !target || !currentUrl) {
      return this.result({
        context: request,
        profileId: request.profileId,
        targetId: request.targetId,
        action: 'screenshot',
        toolName: 'browser.screenshot',
        actionClass: 'read',
        decision: 'denied',
        outcome: 'not_run',
        reason: error ?? 'profile_target_or_url_not_found',
        summary: error
          ? `Screenshot denied because the live browser target could not be refreshed: ${error}`
          : 'Screenshot denied because the profile, target, or URL was not found',
        data: null,
      });
    }

    const originDecision = isOriginAllowed(currentUrl, profile.allowedOrigins);
    if (!originDecision.allowed) {
      return this.result({
        context: request,
        profileId: profile.id,
        targetId: target.id,
        action: 'screenshot',
        toolName: 'browser.screenshot',
        actionClass: 'read',
        decision: 'denied',
        outcome: 'not_run',
        reason: originDecision.reason,
        summary: `Screenshot denied by Browser Gateway origin policy: ${originDecision.reason}`,
        url: currentUrl,
        data: null,
      });
    }

    try {
      const screenshot = await this.driver.screenshot(profile.id, target.id, {
        fullPage: request.fullPage ?? true,
      });
      return this.result({
        context: request,
        profileId: profile.id,
        targetId: target.id,
        action: 'screenshot',
        toolName: 'browser.screenshot',
        actionClass: 'read',
        decision: 'allowed',
        outcome: 'succeeded',
        summary: 'Captured screenshot from allowed origin',
        origin: originDecision.origin,
        url: currentUrl,
        data: screenshot,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.result({
        context: request,
        profileId: profile.id,
        targetId: target.id,
        action: 'screenshot',
        toolName: 'browser.screenshot',
        actionClass: 'read',
        decision: 'allowed',
        outcome: 'failed',
        reason: message,
        summary: `Screenshot failed: ${message}`,
        origin: originDecision.origin,
        url: currentUrl,
        data: null,
      });
    }
  }

  async consoleMessages(
    request: BrowserGatewayTargetRequest,
  ): Promise<BrowserGatewayResult<unknown[] | null>> {
    // Target-resolution parity with snapshot/click: an extension-driven (shared
    // Chrome) tab is resolved through the extension tab store, NOT the
    // managed-profile store — otherwise every read here fell through to
    // profile_target_or_url_not_found (console-read prompt, req #1).
    const existingTab = this.extensionTabStore.getTab(request.profileId, request.targetId);
    if (existingTab) {
      return readExistingTabConsoleMessages(this.existingTabCaptureDeps(), request, existingTab);
    }
    return this.readTargetData(
      request,
      'console_messages',
      'browser.console_messages',
      'console messages',
      (profileId, targetId) => this.driver.consoleMessages(profileId, targetId),
    );
  }

  /**
   * Collaborators for the extension-driven capture read: the shared result
   * builder and the existing-tab command bridge (public `sendCommand`).
   */
  private existingTabCaptureDeps() {
    return {
      result: <T>(input: BrowserGatewayResultInput<T>) => this.result(input),
      sendCommand: (
        attachment: BrowserExistingTabAttachment,
        command: BrowserExtensionCommandName,
        payload: Record<string, unknown> | undefined,
        timeoutMs: number,
      ) => this.existingTabOperations.sendCommand(attachment, command, payload, timeoutMs),
    };
  }

  async networkRequests(
    request: BrowserGatewayTargetRequest,
  ): Promise<BrowserGatewayResult<unknown[] | null>> {
    const existingTab = this.extensionTabStore.getTab(request.profileId, request.targetId);
    if (existingTab) {
      return readExistingTabNetworkRequests(this.existingTabCaptureDeps(), request, existingTab);
    }
    return this.readTargetData(
      request,
      'network_requests',
      'browser.network_requests',
      'network requests',
      async (profileId, targetId) =>
        redactBrowserNetworkRequests(await this.driver.networkRequests(profileId, targetId)),
    );
  }

  async waitFor(
    request: BrowserGatewayTargetRequest & { selector?: string; timeoutMs?: number },
  ): Promise<BrowserGatewayResult<null>> {
    const selector = request.selector ?? 'body';
    const timeoutMs = request.timeoutMs ?? 30_000;
    const existingTab = this.extensionTabStore.getTab(request.profileId, request.targetId);
    if (existingTab) {
      const originDecision = isOriginAllowed(existingTab.url, existingTab.allowedOrigins);
      if (!originDecision.allowed) {
        return this.result({
          context: request,
          profileId: existingTab.profileId,
          targetId: existingTab.targetId,
          action: 'wait_for',
          toolName: 'browser.wait_for',
          actionClass: 'read',
          decision: 'denied',
          outcome: 'not_run',
          reason: originDecision.reason,
          summary: `Existing-tab wait condition denied by Browser Gateway origin policy: ${originDecision.reason}`,
          url: existingTab.url,
          data: null,
        });
      }

      try {
        await this.existingTabOperations.sendCommand(
          existingTab,
          'wait_for',
          { selector, timeoutMs },
          timeoutMs,
        );
        return this.result({
          context: request,
          profileId: existingTab.profileId,
          targetId: existingTab.targetId,
          action: 'wait_for',
          toolName: 'browser.wait_for',
          actionClass: 'read',
          decision: 'allowed',
          outcome: 'succeeded',
          summary: 'Waited for selector in selected existing Chrome tab',
          origin: originDecision.origin,
          url: existingTab.url,
          data: null,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return this.result({
          context: request,
          profileId: existingTab.profileId,
          targetId: existingTab.targetId,
          action: 'wait_for',
          toolName: 'browser.wait_for',
          actionClass: 'read',
          decision: 'allowed',
          outcome: 'failed',
          reason: message,
          summary: `Existing-tab wait condition failed: ${message}`,
          origin: originDecision.origin,
          url: existingTab.url,
          data: null,
        });
      }
    }

    const result = await this.readTargetData(
      request,
      'wait_for',
      'browser.wait_for',
      'wait condition',
      async (profileId, targetId) => {
        await this.driver.waitFor(profileId, targetId, selector, timeoutMs);
        return null;
      },
    );
    return result as BrowserGatewayResult<null>;
  }

  async queryElements(
    request: BrowserGatewayContext & BrowserQueryElementsRequest,
  ): Promise<BrowserGatewayResult<BrowserElementCandidate[] | null>> {
    const limit = request.limit ?? 50;
    const existingTab = this.extensionTabStore.getTab(request.profileId, request.targetId);
    if (existingTab) {
      const originDecision = isOriginAllowed(existingTab.url, existingTab.allowedOrigins);
      if (!originDecision.allowed) {
        return this.result({
          context: request,
          profileId: existingTab.profileId,
          targetId: existingTab.targetId,
          action: 'query_elements',
          toolName: 'browser.query_elements',
          actionClass: 'read',
          decision: 'denied',
          outcome: 'not_run',
          reason: originDecision.reason,
          summary: `Existing-tab element query denied by Browser Gateway origin policy: ${originDecision.reason}`,
          url: existingTab.url,
          data: null,
        });
      }

      let commandId: string | undefined;
      try {
        const data = normalizeElementCandidates(
          await this.existingTabOperations.sendCommand(existingTab, 'query_elements', {
            ...(request.query ? { query: request.query } : {}),
            limit,
          }, HEAVY_DOM_COMMAND_TIMEOUT_MS, undefined, undefined, (id) => { commandId = id; }),
        );
        return this.result({
          context: request,
          profileId: existingTab.profileId,
          targetId: existingTab.targetId,
          action: 'query_elements',
          toolName: 'browser.query_elements',
          actionClass: 'read',
          decision: 'allowed',
          outcome: 'succeeded',
          summary: `Read ${data.length} selector candidates from selected existing Chrome tab`,
          commandId,
          origin: originDecision.origin,
          url: existingTab.url,
          data,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return this.result({
          context: request,
          profileId: existingTab.profileId,
          targetId: existingTab.targetId,
          action: 'query_elements',
          toolName: 'browser.query_elements',
          actionClass: 'read',
          decision: 'allowed',
          outcome: 'failed',
          reason: message,
          summary: `Existing-tab element query failed: ${message}`,
          commandId,
          origin: originDecision.origin,
          url: existingTab.url,
          data: null,
        });
      }
    }

    return this.readTargetData(
      request,
      'query_elements',
      'browser.query_elements',
      'selector candidates',
      (profileId, targetId) => this.driver.queryElements(
        profileId,
        targetId,
        request.query,
        limit,
      ),
    );
  }

  async assertPersisted(
    request: BrowserGatewayContext & BrowserAssertPersistedRequest,
  ): Promise<BrowserGatewayResult<BrowserAssertPersistedData | null>> {
    return assertPersistedOperation(this.reliabilityOperationDeps(), request);
  }

  async writeJournalList(
    request: BrowserGatewayContext & BrowserWriteJournalRequest,
  ): Promise<BrowserGatewayResult<BrowserWriteJournalEntry[] | null>> {
    return writeJournalListOperation(this.reliabilityOperationDeps(), request);
  }

  private reliabilityOperationDeps(): BrowserReliabilityOperationDeps {
    return {
      result: <T>(params: BrowserGatewayResultInput<T>) => this.result(params),
      getTab: (profileId, targetId) => this.extensionTabStore.getTab(profileId, targetId),
      persistenceSentinel: this.persistenceSentinel,
      writeJournal: this.writeJournal,
      sendExtensionCommand: (request) => this.extensionCommandStore.sendCommand(request),
      readControlForTarget: (profileId, targetId, selector) =>
        this.readControlForTarget(profileId, targetId, selector),
    };
  }

  async accessibilitySnapshot(
    request: BrowserGatewayContext & BrowserAccessibilitySnapshotRequest,
  ): Promise<BrowserGatewayResult<BrowserAccessibilityNode[] | null>> {
    const interestingOnly = request.interestingOnly !== false;
    const limit = request.limit ?? 2000;
    const existingTab = this.extensionTabStore.getTab(request.profileId, request.targetId);
    if (existingTab) {
      const originDecision = isOriginAllowed(existingTab.url, existingTab.allowedOrigins);
      if (!originDecision.allowed) {
        return this.result({
          context: request,
          profileId: existingTab.profileId,
          targetId: existingTab.targetId,
          action: 'accessibility_snapshot',
          toolName: 'browser.accessibility_snapshot',
          actionClass: 'read',
          decision: 'denied',
          outcome: 'not_run',
          reason: originDecision.reason,
          summary: `Existing-tab accessibility snapshot denied by Browser Gateway origin policy: ${originDecision.reason}`,
          url: existingTab.url,
          data: null,
        });
      }
      try {
        const data = normalizeAccessibilityNodes(
          await this.existingTabOperations.sendCommand(existingTab, 'accessibility_snapshot', {
            interestingOnly,
            limit,
          }, HEAVY_DOM_COMMAND_TIMEOUT_MS),
          limit,
        );
        return this.result({
          context: request,
          profileId: existingTab.profileId,
          targetId: existingTab.targetId,
          action: 'accessibility_snapshot',
          toolName: 'browser.accessibility_snapshot',
          actionClass: 'read',
          decision: 'allowed',
          outcome: 'succeeded',
          summary: `Read ${data.length} accessibility nodes from selected existing Chrome tab`,
          origin: originDecision.origin,
          url: existingTab.url,
          data,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return this.result({
          context: request,
          profileId: existingTab.profileId,
          targetId: existingTab.targetId,
          action: 'accessibility_snapshot',
          toolName: 'browser.accessibility_snapshot',
          actionClass: 'read',
          decision: 'allowed',
          outcome: 'failed',
          reason: message,
          summary: `Existing-tab accessibility snapshot failed: ${message}`,
          origin: originDecision.origin,
          url: existingTab.url,
          data: null,
        });
      }
    }

    return this.readTargetData(
      request,
      'accessibility_snapshot',
      'browser.accessibility_snapshot',
      'accessibility tree',
      async (profileId, targetId) =>
        normalizeAccessibilityNodes(
          await this.driver.accessibilitySnapshot(profileId, targetId, { interestingOnly, limit }),
          limit,
        ),
    );
  }

  async evaluate(
    request: BrowserGatewayContext & BrowserEvaluateRequest,
  ): Promise<BrowserGatewayResult<BrowserEvaluateResult | BrowserMutationNoEffectEvidence | null>> {
    // Arbitrary JS execution is the most powerful browser capability, so it is
    // always gated behind an explicit grant (hardStop). YOLO/autonomous
    // auto-approve predicates may still satisfy the gate, consistent with the
    // rest of the mutating-action model. The expression is surfaced via the
    // action hint so the approving user sees exactly what JS they are approving,
    // and a benign ':root' selector lets the managed-profile gate inspect a real
    // element (avoiding a misleading element_context_unavailable approval).
    const expressionPreview = request.expression.slice(0, 400);
    const evaluateHint = request.actionHint
      ? `${request.actionHint}: ${expressionPreview}`
      : `evaluate: ${expressionPreview}`;
    const prepared = await this.actionGuard.prepareMutatingAction(
      request,
      'evaluate',
      'browser.evaluate',
      ':root',
      evaluateHint,
      {
        actionClass: 'unknown',
        hardStop: true,
        reason: 'browser_evaluate_requires_user',
      },
    );
    if (prepared.result) {
      return prepared.result as BrowserGatewayResult<BrowserEvaluateResult | null>;
    }
    const recheck = this.actionGuard.recheckPreparedGrant(request, 'evaluate', 'browser.evaluate', prepared);
    if (recheck) {
      return recheck as BrowserGatewayResult<BrowserEvaluateResult | null>;
    }
    try {
      const existingTab = this.extensionTabStore.getTab(request.profileId, request.targetId);
      const effectExpectation = this.mutationEffectVerifier.expectationFor(request);
      const effectBefore = effectExpectation
        ? await this.mutationEffectVerifier.capture(
          request, existingTab ?? undefined, effectExpectation,
          prepared.grant.allowedOrigins, this.mutationEffectVerifier.deadline(),
        )
        : null;
      let journalSeq: number | undefined;
      const raw = existingTab
        ? await this.existingTabOperations.sendCommand(existingTab, 'evaluate', {
          expression: request.expression,
          awaitPromise: request.awaitPromise !== false,
        }, HEAVY_DOM_COMMAND_TIMEOUT_MS, (seq) => { journalSeq = seq; })
        : await this.driver.evaluate(
          request.profileId,
          request.targetId,
          request.expression,
          request.awaitPromise !== false,
        );
      const data = normalizeEvaluateResult(raw);
      const noEffect = await this.mutationEffectVerifier.failureIfMissing(
        request, existingTab ?? undefined, effectExpectation, effectBefore,
        'evaluate', 'browser.evaluate', prepared,
      );
      if (noEffect) {
        if (existingTab) {
          this.existingTabOperations.recordFinalMutationFailure(
            existingTab, journalSeq, noEffect.reason ?? 'browser_click_no_effect',
          );
        }
        this.actionGuard.recordMutationSucceeded(prepared);
        return noEffect;
      }
      this.actionGuard.recordMutationSucceeded(prepared);
      return this.result({
        context: request,
        profileId: request.profileId,
        targetId: request.targetId,
        action: 'evaluate',
        toolName: 'browser.evaluate',
        actionClass: prepared.actionClass,
        decision: 'allowed',
        outcome: 'succeeded',
        summary: 'browser.evaluate executed under approved grant',
        origin: prepared.origin,
        url: prepared.url,
        grantId: prepared.grant.id,
        autonomous: prepared.grant.autonomous,
        data,
      });
    } catch (error) {
      return this.actionGuard.mutationFailed(
        request,
        'evaluate',
        'browser.evaluate',
        prepared,
        error,
      ) as BrowserGatewayResult<BrowserEvaluateResult | null>;
    }
  }

  async requireUserForMutatingAction(
    request: BrowserGatewayMutatingActionRequest,
  ): Promise<BrowserGatewayResult<null>> {
    return requireUserForMutatingActionResult((input) => this.result(input), request);
  }

  async requestUserLogin(
    request: BrowserGatewayContext & BrowserRequestUserLoginRequest,
  ): Promise<BrowserGatewayResult<null>> {
    return this.manualHandoffOperations.createManualHandoffApproval({
      request,
      toolName: 'browser.request_user_login',
      action: 'request_user_login',
      actionClass: 'credential',
      resultReason: 'manual_login_required',
      defaultPrompt: 'User login is required before Browser Gateway automation can continue.',
      summary: 'Browser Gateway user login request requires manual completion',
    });
  }

  async pauseForManualStep(
    request: BrowserGatewayContext & BrowserManualStepRequest,
  ): Promise<BrowserGatewayResult<null>> {
    const kind = request.kind ?? 'manual_review';
    return this.manualHandoffOperations.createManualHandoffApproval({
      request,
      toolName: 'browser.pause_for_manual_step',
      action: 'pause_for_manual_step',
      actionClass: manualStepActionClass(kind),
      resultReason: 'manual_step_required',
      defaultPrompt: defaultManualStepPrompt(kind),
      summary: 'Browser Gateway manual step request requires user action',
    });
  }

  async click(
    request: BrowserGatewayContext & BrowserClickRequest,
  ): Promise<BrowserGatewayResult<BrowserMutationNoEffectEvidence | null>> {
    const uidGuard = this.guardUidTargeting(request, 'click', 'browser.click');
    if (uidGuard) {
      return uidGuard;
    }
    const prepared = await this.actionGuard.prepareMutatingAction(
      request,
      'click',
      'browser.click',
      browserActionTargetLabel(request),
      request.actionHint,
    );
    if (prepared.result) {
      return prepared.result;
    }
    const recheck = this.actionGuard.recheckPreparedGrant(request, 'click', 'browser.click', prepared);
    if (recheck) {
      return recheck;
    }

    try {
      const existingTab = this.extensionTabStore.getTab(request.profileId, request.targetId);
      const effectExpectation = this.mutationEffectVerifier.expectationFor(request);
      const effectBefore = effectExpectation
        ? await this.mutationEffectVerifier.captureBeforeClick(
          request, existingTab ?? undefined, effectExpectation, prepared.grant.allowedOrigins,
        )
        : null;
      let journalSeq: number | undefined;
      if (existingTab) {
        await this.existingTabOperations.sendCommand(existingTab, 'click', {
          ...browserActionTargetPayload(request), ...(request.verify ? { verify: request.verify } : {}),
        }, undefined, (seq) => { journalSeq = seq; });
      } else {
        await this.driver.click(request.profileId, request.targetId, request.selector!);
      }
      // A locked page cannot be read back either: the click was sent, say so.
      if (effectBefore === 'page_protected') {
        this.actionGuard.recordMutationSucceeded(prepared);
        return this.mutationEffectVerifier.sentOnProtectedPage(request, prepared, existingTab?.url);
      }
      await this.verifyMutationReadback(request, request.verify, request.selector, existingTab ?? undefined);
      const noEffect = await this.mutationEffectVerifier.failureIfMissing(
        request, existingTab ?? undefined, effectExpectation, effectBefore,
        'click', 'browser.click', prepared,
      );
      if (noEffect) {
        if (existingTab) {
          this.existingTabOperations.recordFinalMutationFailure(
            existingTab, journalSeq, noEffect.reason ?? 'browser_click_no_effect',
          );
        }
        this.actionGuard.recordMutationSucceeded(prepared);
        return noEffect;
      }
      return this.actionGuard.mutationSucceeded(request, 'click', 'browser.click', prepared);
    } catch (error) {
      return this.actionGuard.mutationFailed(request, 'click', 'browser.click', prepared, error);
    }
  }

  async type(
    request: BrowserGatewayContext & BrowserTypeRequest,
  ): Promise<BrowserGatewayResult<null>> {
    const uidGuard = this.guardUidTargeting(request, 'type', 'browser.type');
    if (uidGuard) {
      return uidGuard;
    }
    const prepared = await this.actionGuard.prepareMutatingAction(
      request,
      'type',
      'browser.type',
      browserActionTargetLabel(request),
      request.actionHint,
    );
    if (prepared.result) {
      return prepared.result;
    }
    const recheck = this.actionGuard.recheckPreparedGrant(request, 'type', 'browser.type', prepared);
    if (recheck) {
      return recheck;
    }
    try {
      const existingTab = this.extensionTabStore.getTab(request.profileId, request.targetId);
      if (existingTab) {
        await this.existingTabOperations.sendCommand(existingTab, 'type', {
          ...browserActionTargetPayload(request), value: request.value, ...(request.verify ? { verify: request.verify } : {}),
        });
      } else {
        await this.driver.type(request.profileId, request.targetId, request.selector!, request.value);
      }
      await this.verifyMutationReadback(request, request.verify, request.selector, existingTab ?? undefined);
      return this.actionGuard.mutationSucceeded(request, 'type', 'browser.type', prepared);
    } catch (error) {
      return this.actionGuard.mutationFailed(request, 'type', 'browser.type', prepared, error);
    }
  }

  async select(
    request: BrowserGatewayContext & BrowserSelectRequest,
  ): Promise<BrowserGatewayResult<null>> {
    const uidGuard = this.guardUidTargeting(request, 'select', 'browser.select');
    if (uidGuard) {
      return uidGuard;
    }
    const prepared = await this.actionGuard.prepareMutatingAction(
      request,
      'select',
      'browser.select',
      browserActionTargetLabel(request),
      request.actionHint,
    );
    if (prepared.result) {
      return prepared.result;
    }
    const recheck = this.actionGuard.recheckPreparedGrant(request, 'select', 'browser.select', prepared);
    if (recheck) {
      return recheck;
    }
    try {
      const existingTab = this.extensionTabStore.getTab(request.profileId, request.targetId);
      if (existingTab) {
        await this.existingTabOperations.sendCommand(existingTab, 'select', {
          ...browserActionTargetPayload(request), value: request.value, ...(request.verify ? { verify: request.verify } : {}),
        });
      } else {
        await this.driver.select(request.profileId, request.targetId, request.selector!, request.value);
      }
      await this.verifyMutationReadback(request, request.verify, request.selector, existingTab ?? undefined);
      return this.actionGuard.mutationSucceeded(request, 'select', 'browser.select', prepared);
    } catch (error) {
      return this.actionGuard.mutationFailed(request, 'select', 'browser.select', prepared, error);
    }
  }

  /** Native keyboard press (Tab/Enter/arrows, modifiers) with focus read-back. */
  async pressKey(request: BrowserGatewayContext & BrowserPressKeyRequest): Promise<BrowserGatewayResult<BrowserPressKeyResult | null>> {
    return this.inputControls.pressKey(request);
  }

  /** Viewport control: tab-scoped emulation, optional real window resize, read/reset. */
  async setViewport(request: BrowserGatewayContext & BrowserSetViewportRequest): Promise<BrowserGatewayResult<BrowserSetViewportResult | null>> {
    return this.inputControls.setViewport(request);
  }

  /** Real Chrome zoom on shared tabs: set/read/reset with per-tab preservation. */
  async setZoom(request: BrowserGatewayContext & BrowserSetZoomRequest): Promise<BrowserGatewayResult<BrowserSetZoomResult | null>> {
    return this.inputControls.setZoom(request);
  }

  /** Answer a Chrome page pop-up (alert, confirm, "Leave site?") a shared-tab command ran into. */
  async handleDialog(request: BrowserGatewayContext & BrowserHandleDialogRequest): Promise<BrowserGatewayResult<BrowserHandleDialogResult | null>> {
    return handleBrowserDialog({
      result: <T>(params: BrowserGatewayResultInput<T>) => this.result(params),
      getExistingTab: (profileId, targetId) => this.extensionTabStore.getTab(profileId, targetId) ?? undefined,
      sendCommand: (attachment, command, payload) => this.existingTabOperations.sendCommand(attachment, command, payload),
      actionGuard: this.actionGuard,
    }, request);
  }

  /**
   * Execute a structured fill plan with read-back verification of every step.
   * Each mutating step is routed through the already-guarded per-action methods
   * (type/select/click) so grants, classification (a `section_save` hits the
   * submit class) and audit apply per step; the plan stops and fails loudly on
   * the first step whose read-back does not match. Managed-profile only for now:
   * verification uses the puppeteer page bridge, which shared existing tabs do
   * not expose.
   */
  async executeFillPlan(
    request: BrowserGatewayExecuteFillPlanRequest,
  ): Promise<BrowserGatewayResult<FillPlanResult | null>> {
    return executeFillPlanOperation(this.fillOperationDeps(), request);
  }

  /** Shared deps facade for the extracted fill operations (see browser-form-fill-operations). */
  private fillOperationDeps(): FillOperationDeps {
    return {
      result: (input) => this.result(input),
      hasExistingTab: (profileId, targetId) => Boolean(this.extensionTabStore.getTab(profileId, targetId)),
      // Key the opt-in by the same stable node scope the authorization uses (not
      // the ephemeral existing-tab profileId), so a future per-node allowlist
      // reader resolves correctly. The global-flag reader ignores the argument.
      sharedTabCredentialFillAllowed: (profileId) =>
        this.allowSharedTabCredentialFill(credentialScopeForProfile(profileId)),
      sharedTabSecureCredentialFillSupported: (profileId, targetId, requiresPortalBinding) => {
        const tab = this.extensionTabStore.getTab(profileId, targetId); // gone: no evidence to judge
        return Boolean(tab) && supportsSecureBrowserExtensionCredentialFill(this.extensionContactState, credentialScopeForProfile(profileId), tab?.extensionInstanceId, requiresPortalBinding);
      },
      sharedTabSecureHttpAuthSupported: (profileId, targetId) => {
        const tab = this.extensionTabStore.getTab(profileId, targetId); // gone: no evidence to judge
        return Boolean(tab) && supportsSecureBrowserExtensionHttpAuth(this.extensionContactState, credentialScopeForProfile(profileId), tab?.extensionInstanceId);
      },
      resolveCredentialProfileScope: (profileId) => credentialScopeForProfile(profileId),
      type: (req) => this.type(req as BrowserGatewayContext & BrowserTypeRequest),
      select: (req) => this.select(req as BrowserGatewayContext & BrowserSelectRequest),
      click: (req) => this.click(req as BrowserGatewayContext & BrowserClickRequest),
      // Shared existing tabs have no puppeteer page — read-back + typing route
      // through the extension command channel instead (same channel browser.type
      // uses); the driver path stays for managed profiles.
      readControl: (profileId, targetId, selector) => this.readControlForTarget(profileId, targetId, selector),
      // Secret-free: which frame's origin a value typed into this control would
      // land on. Rides the same extension read_control reply (`__frameOrigin`).
      resolveFieldFrameOrigin: (profileId, targetId, selector) =>
        this.resolveFieldFrameOriginForTarget(profileId, targetId, selector),
      driverType: (profileId, targetId, selector, value, authorizedOrigin, protection, beforeDispatch, pageOrigin, portalPath) =>
        this.driverTypeForTarget(
          profileId,
          targetId,
          selector,
          value,
          authorizedOrigin,
          protection,
          beforeDispatch,
          pageOrigin,
          portalPath,
        ),
      refreshTargetOrigin: (profileId, targetId) => this.refreshTargetOrigin(profileId, targetId),
      readTargetUrl: (profileId, targetId) => this.readTargetUrl(profileId, targetId),
      readHttpAuthChallengeOrigin: (profileId, targetId) => this.readHttpAuthChallengeOrigin(profileId, targetId),
      httpAuthNavigate: (profileId, targetId, input, beforeDispatch) =>
        this.httpAuthNavigateForTarget(profileId, targetId, input, beforeDispatch),
      ...(this.credentialVault ? { credentialVault: this.credentialVault } : {}),
      ...(this.credentialAuthorizations ? { credentialAuthorizations: this.credentialAuthorizations } : {}),
      ...(this.emailCodeReader ? { emailCodeReader: this.emailCodeReader } : {}),
      recordOneTimeCodeFill: (scope) => this.oneTimeCodeFills.record(scope),
      recordNewAccount: (request) => getBrowserCampaignRuntime()?.recordNewAccount(request),
      closeIdleLockHolders: (profileId, targetId) => this.protectedTabs.closeIdleLockHolders(profileId, targetId),
      describeLockHolders: (profileId, targetId) => this.protectedTabs.lockAdvice(profileId, targetId),
    };
  }

  /**
   * The origin of the frame that holds a control, read before any secret
   * exists. A current extension answers `probe_field_origin`, which a protected
   * tab does not refuse (`read_control` does), so a fill on a site another tab
   * still locks reaches the clean-up of idle locked tabs (LT-1207). An older
   * extension, and managed profiles, keep reading it from the control read.
   */
  private async resolveFieldFrameOriginForTarget(
    profileId: string,
    targetId: string,
    selector: string,
  ): Promise<string | undefined> {
    const existingTab = this.extensionTabStore.getTab(profileId, targetId);
    if (existingTab && supportsBrowserExtensionFieldOriginProbe(
      this.extensionContactState,
      credentialScopeForProfile(profileId),
      existingTab.extensionInstanceId,
    )) {
      return readFieldOriginProbe(await this.existingTabOperations.sendCommand(
        existingTab,
        'probe_field_origin',
        { selector },
        HEAVY_DOM_COMMAND_TIMEOUT_MS,
      ));
    }
    return (await this.readControlForTarget(profileId, targetId, selector)).frameOrigin;
  }

  /** Read a control value, via the extension for shared tabs or the driver otherwise. */
  private async readControlForTarget(
    profileId: string,
    targetId: string,
    selector: string,
  ): Promise<FillControlReadback> {
    const existingTab = this.extensionTabStore.getTab(profileId, targetId);
    if (existingTab) {
      return normalizeExistingTabControlReadback(
        await this.existingTabOperations.sendCommand(
          existingTab,
          'read_control',
          { selector },
          HEAVY_DOM_COMMAND_TIMEOUT_MS,
        ),
      );
    }
    return this.driver.readControl(profileId, targetId, selector);
  }

  /**
   * Type a value into a field. For shared existing tabs the secret is handed to
   * the extension `type` command (the only way to reach a tab with no puppeteer
   * page); it is never logged or returned. Managed profiles keep the driver path.
   *
   * `authorizedOrigin` is the exact origin of the frame that receives the value
   * (the extension injects ONLY into frames of that origin). `pageOrigin` is the
   * tab's top-level page origin and is what the extension's navigation guard
   * watches, so an embedded cross-origin login form can be filled while a tab
   * that navigates away still aborts the write.
   */
  private async driverTypeForTarget(
    profileId: string,
    targetId: string,
    selector: string,
    value: string,
    authorizedOrigin: string,
    protection: 'public' | 'password' | 'secret',
    beforeDispatch?: () => void,
    pageOrigin: string = authorizedOrigin,
    portalPath?: string,
  ): Promise<{ valueApplied?: boolean } | void> {
    const existingTab = this.extensionTabStore.getTab(profileId, targetId);
    if (existingTab) {
      if (!supportsSecureBrowserExtensionCredentialFill(
        this.extensionContactState,
        credentialScopeForProfile(profileId),
        existingTab.extensionInstanceId,
        Boolean(portalPath),
      )) {
        throw new Error('shared_tab_secure_credential_fill_unavailable');
      }
      const raw = await this.existingTabOperations.sendCommand(existingTab, 'type', {
        selector,
        value,
        credentialOrigin: authorizedOrigin,
        credentialProtection: protection,
        credentialPageOrigin: pageOrigin,
        ...(portalPath ? { credentialPortalPath: portalPath } : {}),
      }, undefined, undefined, beforeDispatch);
      // Password/secret writes accept ONLY the extension's fixed two-field
      // taint sentinel. A legacy page-derived `{ valueApplied: true, ... }`
      // response is an unsafe protocol mismatch and fails closed.
      return { valueApplied: confirmBrowserExtensionCredentialWrite(raw, protection) };
    }
    await this.driver.type(profileId, targetId, selector, value, authorizedOrigin, beforeDispatch);
  }

  /**
   * Live-test copies only (reached solely from BrowserLiveTestChromeControl, whose handler exists only there): type a
   * fixed non-secret stand-in into a shared tab's field as a password write, so the origin becomes protected as after
   * a real fill. `assertOrigin` sees every live origin involved before anything is typed: the top page's, and, when the
   * field sits in a frame of another origin, that frame's too (the write is bound to the frame's origin, with the top
   * page's origin as the navigation guard, exactly as a real fill of an embedded sign-in form).
   */
  async fillStandInForLiveTest(
    profileId: string,
    targetId: string,
    selector: string,
    value: string,
    assertOrigin: (origin: string) => void,
  ): Promise<void> {
    const tab = this.extensionTabStore.getTab(profileId, targetId);
    if (!tab || !supportsSecureBrowserExtensionCredentialFill(
      this.extensionContactState, credentialScopeForProfile(profileId), tab.extensionInstanceId,
    )) {
      throw new Error('shared_tab_secure_credential_fill_unavailable');
    }
    // The extension refuses an owner-less command on a tab a session holds (30 minute lease). Send as its holder (LT-1305);
    // refuse when another session may have claimed it since, or the claim may have run out (sending would renew it).
    const holder = this.agentTabs.holder(targetId);
    if (holder?.uncertain || holder?.claimMayHaveExpired) throw new Error(holder.uncertain ? 'session_holder_unknown' : 'session_claim_expired');
    const fill = async (): Promise<void> => {
      const pageOrigin = await this.refreshTargetOrigin(profileId, targetId);
      assertOrigin(pageOrigin);
      // Secret-free: which frame's origin the value would land on (the page's own when the field is not in a frame).
      const fillOrigin = await this.resolveFieldFrameOriginForTarget(profileId, targetId, selector) ?? pageOrigin;
      if (fillOrigin !== pageOrigin) assertOrigin(fillOrigin);
      await this.driverTypeForTarget(
        profileId, targetId, selector, value, fillOrigin, 'password', undefined, pageOrigin,
      );
    };
    await (holder ? withBrowserSessionOfInstance(holder.instanceId, fill) : fill());
  }

  /** Live-test copies only: the session the extension last claimed an agent-opened tab for (BrowserAgentTabLedger.holder). */
  sessionHolderOfTab(targetId: string): ReturnType<BrowserAgentTabLedger['holder']> { return this.agentTabs.holder(targetId); }

  /**
   * Live-test copies only (BrowserLiveTestChromeControl): one console read pinned to the stored origin once `assertOrigin`
   * accepts it, nothing sent first. Only a bundle that honours the pin gets it; the extension checks it against the tab's
   * live top document before any page code runs, and reads only for a session already holding the tab (never claims it).
   */
  async consoleReadForLiveTest(request: BrowserGatewayTargetRequest, assertOrigin: (origin: string) => void): Promise<BrowserGatewayResult<unknown[] | null>> {
    const tab = this.extensionTabStore.getTab(request.profileId, request.targetId);
    if (!tab) throw new Error('target_not_found');
    const scope = credentialScopeForProfile(request.profileId);
    if (!supportsBrowserExtensionPinnedRead(this.extensionContactState, scope, tab.extensionInstanceId)) throw new Error('pinned_read_unavailable');
    const origin = tryParseWebUrl(tab.url)?.origin ?? '';
    assertOrigin(origin);
    return readExistingTabConsoleMessages(this.existingTabCaptureDeps(), request, tab, { expectedOrigin: origin, claimMustBeHeld: true });
  }

  /**
   * Resolve the LIVE page origin of a fill target. For a shared existing tab a
   * fresh snapshot is taken so a credential fill can never authorize against a
   * stale origin the tab has since navigated away from (fail-closed on any
   * error). Managed profiles use the puppeteer target refresh.
   */
  private async refreshTargetOrigin(profileId: string, targetId: string): Promise<string> {
    const existingTab = this.extensionTabStore.getTab(profileId, targetId);
    if (existingTab) {
      const raw = await this.existingTabOperations.sendCommand(
        existingTab,
        'snapshot',
        undefined,
        HEAVY_DOM_COMMAND_TIMEOUT_MS,
      );
      const url = tryParseWebUrl(extractTabPayload(raw).url);
      return url ? url.origin : '';
    }
    const target = await this.driver.refreshTarget(profileId, targetId);
    return target.origin ?? '';
  }

  /**
   * The tab's current LIVE url (including non-http forms like chrome-error://),
   * for fill_http_auth's `url` default. Returns '' when the tab is gone.
   */
  private async readTargetUrl(profileId: string, targetId: string): Promise<string> {
    const existingTab = this.extensionTabStore.getTab(profileId, targetId);
    if (existingTab) {
      const raw = await this.existingTabOperations.sendCommand(
        existingTab,
        'snapshot',
        undefined,
        HEAVY_DOM_COMMAND_TIMEOUT_MS,
      );
      return extractTabPayload(raw).url;
    }
    const target = await this.driver.refreshTarget(profileId, targetId);
    return target.url ?? '';
  }

  /**
   * The origin of the HTTP sign-in prompt holding a shared tab, from Chrome's
   * own request record (`http_auth_challenge`), never the page. Throws when no
   * prompt is confirmed, the tab is under secret protection, or the extension
   * is too old to say.
   */
  async readHttpAuthChallengeOrigin(profileId: string, targetId: string): Promise<string> {
    const existingTab = this.extensionTabStore.getTab(profileId, targetId);
    if (!existingTab || !supportsBrowserExtensionHttpAuthChallenge(
      this.extensionContactState, credentialScopeForProfile(profileId), existingTab.extensionInstanceId,
    )) {
      throw new Error('http_auth_challenge_unavailable');
    }
    return readHttpAuthChallengeOrigin(await this.existingTabOperations.sendCommand(existingTab, 'http_auth_challenge'));
  }

  /**
   * Dispatch the extension's `http_auth_navigate`: navigate this shared tab to
   * `input.url` with the vault credential staged inside the extension for
   * exactly this navigation, so Chrome's own Basic/Digest prompt is answered
   * from it. Accepts ONLY the extension's fixed completion shape
   * (`completed` + `httpAuth`); a legacy or page-derived response fails closed
   * with `shared_tab_http_auth_write_not_confirmed`. The tab payload is the
   * normal non-secret read; it is withheld only in the race where a concurrent
   * secret fill taints the tab between the pre-dispatch read and this dispatch
   * (then just the fixed outcome crosses the boundary). A tab already tainted
   * before the call never reaches here: its masked reads refuse the operation
   * before the vault is touched.
   */
  private async httpAuthNavigateForTarget(
    profileId: string,
    targetId: string,
    input: {
      url: string;
      credentialOrigin: string;
      username: string;
      password: string;
      protection: 'public' | 'password' | 'secret';
    },
    beforeDispatch?: () => void,
  ): Promise<{ httpAuth: 'answered' | 'rejected' | 'not_challenged'; tab: BrowserAttachExistingTabRequest | null }> {
    const existingTab = this.extensionTabStore.getTab(profileId, targetId);
    if (!existingTab) {
      throw new Error('http_auth_managed_profiles_unsupported');
    }
    if (!supportsSecureBrowserExtensionHttpAuth(
      this.extensionContactState,
      credentialScopeForProfile(profileId),
      existingTab.extensionInstanceId,
    )) {
      throw new Error('shared_tab_http_auth_unavailable');
    }
    const raw = await this.existingTabOperations.sendCommand(existingTab, 'http_auth_navigate', {
      url: input.url,
      credentialOrigin: input.credentialOrigin,
      username: input.username,
      password: input.password,
      protection: input.protection,
    }, undefined, undefined, beforeDispatch);
    const completion = readHttpAuthCompletion(raw);
    if (completion.observationBlocked) {
      // An earlier secret fill already locked this tab; only the fixed outcome
      // may cross the boundary.
      return { httpAuth: completion.httpAuth, tab: null };
    }
    const tab = extractTabPayload(raw);
    this.existingTabOperations.attachRefreshedTab(tab, existingTab);
    return { httpAuth: completion.httpAuth, tab };
  }

  /**
   * Fill credential fields from the agent credential vault WITHOUT the secret
   * ever entering model context: the request carries only a vault item
   * reference; the secret is resolved in-process (folder- + origin-jailed) and
   * typed straight into the page. Gated by a standing James-granted credential
   * authorization for (profile scope, live origin, purpose) — this is the
   * sanctioned bypass of the credential hard-stop. Runs on agent-owned managed
   * profiles, and additionally on the user's shared existing tabs when the
   * operator has set `browserAllowSharedTabCredentialFill` (authorized by the
   * tab's node scope). The typed secret never appears in the tool result or audit.
   */
  async fillCredential(
    request: BrowserGatewayFillCredentialRequest,
  ): Promise<BrowserGatewayResult<{ filled: number } | null>> {
    return fillCredentialOperation(this.fillOperationDeps(), request);
  }

  /** Enters a command-line tool's device sign-in code on the provider's own page of a shared tab (cli-device-sign-in-fill). */
  async fillDeviceSignInCode(request: DeviceSignInFillRequest): Promise<boolean> {
    const readPageAccount = async (profileId: string, targetId: string, expression: string): Promise<string> => {
      const tab = this.extensionTabStore.getTab(profileId, targetId);
      if (!tab) throw new Error('target_unavailable');
      const { json } = normalizeEvaluateResult(await this.existingTabOperations.sendCommand(
        tab, 'evaluate', { expression, awaitPromise: false }, HEAVY_DOM_COMMAND_TIMEOUT_MS));
      const account: unknown = json ? JSON.parse(json) : '';
      return typeof account === 'string' ? account : '';
    };
    return fillDeviceSignInCodeOperation({ ...this.fillOperationDeps(), readTargetUrl: (p, t) => this.readTargetUrl(p, t), readPageAccount }, request);
  }

  /**
   * Answer Chrome's OWN HTTP Basic/Digest sign-in prompt (the browser pop-up,
   * not a page form) for a shared existing tab waiting on one, using the saved
   * login the standing `login` authorization covers — the same approval as
   * fill_credential. The credential is staged inside the extension for exactly
   * this navigation and never enters the page DOM, so the tab stays
   * observable. The tool result carries only the fixed `httpAuth` outcome and
   * the non-secret tab payload.
   */
  async fillHttpAuth(
    request: BrowserGatewayFillHttpAuthRequest,
  ): Promise<BrowserGatewayResult<BrowserFillHttpAuthResult | null>> {
    return fillHttpAuthOperation(this.fillOperationDeps(), request);
  }

  /**
   * Fill GENERIC secret fields (bank account/sort code/IBAN/BIC/tax id/policy
   * number/named field) from the vault via the secret broker WITHOUT the value
   * ever entering model context, a tool result, a log, or the audit trail. The
   * request carries only opaque references; the secret is resolved in-process
   * (folder + origin jailed), typed straight into the page, and verified in the
   * worker by non-reversible digest. Gated by a standing `secret_fill`
   * authorization bound to (profile scope, live origin, semantic secret type).
   */
  async fillSecret(
    request: BrowserGatewayFillSecretRequest,
  ): Promise<BrowserGatewayResult<{ filled: number; verified: number } | null>> {
    const { resolveWorkspaceSecretForFill } = await import('../secrets/workspace-secret-fill');
    return fillSecretOperation({
      ...this.fillOperationDeps(),
      resolveWorkspaceSecret: resolveWorkspaceSecretForFill,
    }, request);
  }

  async createAgentCredential(
    request: BrowserGatewayCreateAgentCredentialRequest,
  ): Promise<BrowserGatewayResult<{ vaultItemRef: string; username: string } | null>> {
    return createAgentCredentialOperation(this.fillOperationDeps(), request);
  }

  async uploadFile(
    request: BrowserGatewayContext & BrowserUploadFileRequest,
  ): Promise<BrowserGatewayResult<null>> {
    let prepared = await this.actionGuard.prepareMutatingAction(
      request,
      'upload_file',
      'browser.upload_file',
      request.selector,
      request.actionHint,
    );
    if (prepared.result) {
      return prepared.result;
    }
    const existingTab = this.extensionTabStore.getTab(request.profileId, request.targetId);
    const profile = this.profileStore.getProfile(request.profileId);
    if (!existingTab && !profile) {
      return this.result({
        context: request, profileId: request.profileId, targetId: request.targetId,
        action: 'upload_file', toolName: 'browser.upload_file', actionClass: 'file-upload',
        decision: 'denied', outcome: 'not_run', reason: 'profile_not_found',
        summary: 'browser.upload_file denied because the profile was not found', data: null,
      });
    }
    const profileRoot = existingTab
      ? placeholderExistingTabProfileRoot(request.filePath) : this.resolveProfileRoot(profile!);
    const uploadPolicy = { filePath: request.filePath, workspaceRoots: [], profileRoot,
      userDataPath: existingTab ? profileRoot : path.dirname(profileRoot) };
    const selection = resolveBrowserUploadGrant({
      request, prepared, grantStore: this.grantStore,
      nodeId: existingTabGrantNodeId(request.profileId, existingTab?.nodeId) ?? profile?.executionNodeId ?? 'local',
      policy: uploadPolicy,
    });
    prepared = selection.prepared;
    const selectedGrantId = prepared.grant.id;
    const recheck = this.actionGuard.recheckPreparedGrant(
      request,
      'upload_file',
      'browser.upload_file',
      prepared,
    );
    if (recheck) {
      return recheck;
    }
    const uploadDecision = prepared.grant.id === selectedGrantId ? selection.uploadDecision
      : validateBrowserUploadPath({ ...uploadPolicy, approvedRoots: prepared.grant.uploadRoots ?? [], autonomous: prepared.grant.autonomous });
    if (!uploadDecision.allowed) {
      const approvalOutcome = this.resolveUploadApproval(request, prepared, uploadDecision);
      if (approvalOutcome.result) {
        return approvalOutcome.result;
      }
      prepared = {
        grant: approvalOutcome.autoGrant, actionClass: 'file-upload', origin: prepared.origin, url: prepared.url,
      };
    }
    if (existingTab) {
      try {
        let uploadFilePath = uploadDecision.resolvedPath ?? request.filePath;
        const uploadStat = await fs.stat(uploadFilePath);
        if (existingTab.nodeId) {
          // The tab lives in Chrome on a remote worker node, but the file (and
          // the validation above) is coordinator-local. Ship the bytes to the
          // node first and hand the extension a path that exists THERE —
          // otherwise DOM.setFileInputFiles backs the input with a nonexistent
          // path and the site receives an empty/unreadable file.
          const staging = await this.stageUploadFileOnNode(existingTab.nodeId, uploadFilePath);
          uploadFilePath = staging.remotePath;
        }
        const uploadResult = await this.existingTabOperations.sendCommand(existingTab, 'upload_file', {
          selector: request.selector,
          filePath: uploadFilePath,
        });
        verifyUploadedFileSelection(uploadResult, {
          fileName: basenameForUploadPath(uploadFilePath),
          size: uploadStat.size,
        });
        return this.actionGuard.mutationSucceeded(request, 'upload_file', 'browser.upload_file', prepared);
      } catch (error) {
        return this.actionGuard.mutationFailed(
          request,
          'upload_file',
          'browser.upload_file',
          prepared,
          appendBrowserUploadRecoveryHint(error, {
            url: prepared.url,
            actionHint: request.actionHint,
          }),
        );
      }
    }

    try {
      await this.driver.uploadFile(
        request.profileId,
        request.targetId,
        request.selector,
        uploadDecision.resolvedPath ?? request.filePath,
      );
      return this.actionGuard.mutationSucceeded(request, 'upload_file', 'browser.upload_file', prepared);
    } catch (error) {
      return this.actionGuard.mutationFailed(request, 'upload_file', 'browser.upload_file', prepared, error);
    }
  }

  /**
   * Record a stored approval request for a denied upload, then try
   * auto-approval. Every upload path (managed profile AND shared existing
   * tab) must come through here: returning `requires_user` without a stored
   * request leaves the user nothing to approve anywhere in the UI, so the
   * agent waits on a decision that can never be made.
   */
  private resolveUploadApproval(
    request: BrowserGatewayContext & BrowserUploadFileRequest,
    prepared: BrowserGatewayPreparedMutation,
    uploadDecision: BrowserUploadPolicyResult,
  ):
    | { autoGrant: BrowserPermissionGrant; result?: undefined }
    | { autoGrant?: undefined; result: BrowserGatewayResult<null> } {
    if (uploadDecision.reason === 'file_not_found') {
      // No approval could make a nonexistent file uploadable, so a stored
      // request would only mislead the user. The common cause is an agent
      // passing a worker-node path after pre-copying the file there.
      return {
        result: this.result({
          context: request,
          profileId: request.profileId,
          targetId: request.targetId,
          action: 'upload_file',
          toolName: 'browser.upload_file',
          actionClass: 'file-upload',
          decision: 'denied',
          outcome: 'not_run',
          // `reason` is the only field the calling agent sees — summary goes
          // to the audit log. Keep the machine-readable code as the prefix.
          reason:
            'file_not_found: filePath must be readable on the coordinator (the machine '
            + 'running Harness). Pass a coordinator-local path even for tabs on a '
            + 'remote worker node — Browser Gateway stages the file onto the node '
            + 'automatically. Do not pre-copy the file to the node and pass a node-local path.',
          summary: 'browser.upload_file denied: filePath not readable on the coordinator',
          origin: prepared.origin,
          url: prepared.url,
          data: null,
        }),
      };
    }
    const approval = this.approvalStore.createRequest({
      instanceId: request.instanceId ?? 'unknown',
      provider: providerFromContext(request.provider),
      profileId: request.profileId,
      targetId: request.targetId,
      toolName: 'browser.upload_file',
      action: 'upload_file',
      actionClass: 'file-upload',
      origin: prepared.origin,
      url: prepared.url,
      selector: request.selector,
      filePath: uploadDecision.resolvedPath ?? request.filePath,
      detectedFileType: uploadDecision.detectedFileType,
      requestReason: statedReason(request.reason),
      proposedGrant: {
        mode: uploadDecision.requiresPerActionApproval ? 'per_action' : 'session',
        allowedOrigins: prepared.grant.allowedOrigins,
        allowedActionClasses: ['file-upload'],
        allowExternalNavigation: false,
        uploadRoots: proposedUploadRoots(prepared.grant.uploadRoots, uploadDecision.resolvedPath),
        autonomous: false,
      },
      expiresAt: Date.now() + 30 * 60 * 1000,
    });
    const autoGrant = this.autoApproveApproval(approval);
    if (autoGrant) {
      return { autoGrant };
    }
    return {
      result: this.result({
        context: request,
        profileId: request.profileId,
        targetId: request.targetId,
        action: 'upload_file',
        toolName: 'browser.upload_file',
        actionClass: 'file-upload',
        decision: 'requires_user',
        outcome: 'not_run',
        requestId: approval.requestId,
        // `reason` is the only field the calling agent sees — summary goes to
        // the audit log. Keep the machine-readable code as the prefix.
        reason:
          `${uploadDecision.reason}: a pending approval request was recorded. `
          + 'Ask the user to approve it on this instance\'s approvals card (below '
          + 'the chat) or on the Browser Gateway page (/browser), then retry the '
          + 'upload. There is no popup dialog.',
        summary: `browser.upload_file requires user approval: ${uploadDecision.reason}`,
        origin: prepared.origin,
        url: prepared.url,
        data: null,
      }),
    };
  }

  async downloadFile(
    request: BrowserGatewayContext & BrowserDownloadFileRequest,
  ): Promise<BrowserGatewayResult<BrowserDownloadFileResult | null>> {
    const selector = request.selector ?? 'body';
    const prepared = await this.actionGuard.prepareMutatingAction(
      request,
      'download_file',
      'browser.download_file',
      selector,
      request.actionHint,
      {
        actionClass: 'file-download',
        hardStop: false,
      },
    );
    if (prepared.result) {
      return prepared.result as BrowserGatewayResult<BrowserDownloadFileResult | null>;
    }
    const recheck = this.actionGuard.recheckPreparedGrant(
      request,
      'download_file',
      'browser.download_file',
      prepared,
    );
    if (recheck) {
      return recheck as BrowserGatewayResult<BrowserDownloadFileResult | null>;
    }
    if (request.url) {
      const downloadOriginDecision = isOriginAllowed(
        request.url,
        prepared.grant.allowedOrigins,
      );
      if (!downloadOriginDecision.allowed) {
        return this.result({
          context: request,
          profileId: request.profileId,
          targetId: request.targetId,
          action: 'download_file',
          toolName: 'browser.download_file',
          actionClass: 'file-download',
          decision: 'denied',
          outcome: 'not_run',
          reason: 'download_url_origin_not_allowed',
          summary: `browser.download_file denied because the direct download URL is outside the approved grant origins: ${downloadOriginDecision.reason}`,
          origin: prepared.origin,
          url: request.url,
          grantId: prepared.grant.id,
          autonomous: prepared.grant.autonomous,
          data: null,
        });
      }
    }

    try {
      const existingTab = this.extensionTabStore.getTab(request.profileId, request.targetId);
      const download = existingTab
        ? normalizeDownloadFileResult(await this.existingTabOperations.sendCommand(existingTab, 'download_file', {
          ...(request.selector ? { selector: request.selector } : {}),
          ...(request.url ? { url: request.url } : {}),
          ...(request.suggestedFilename ? { suggestedFilename: request.suggestedFilename } : {}),
          timeoutMs: request.timeoutMs ?? 60_000,
        }, request.timeoutMs ?? 60_000))
        : await this.driver.downloadFile(request.profileId, request.targetId, {
          ...(request.selector ? { selector: request.selector } : {}),
          ...(request.url ? { url: request.url } : {}),
          timeoutMs: request.timeoutMs ?? 60_000,
        });

      this.actionGuard.recordMutationSucceeded(prepared);
      return this.result({
        context: request,
        profileId: request.profileId,
        targetId: request.targetId,
        action: 'download_file',
        toolName: 'browser.download_file',
        actionClass: prepared.actionClass,
        decision: 'allowed',
        outcome: 'succeeded',
        summary: 'browser.download_file completed under approved grant',
        origin: prepared.origin,
        url: prepared.url,
        grantId: prepared.grant.id,
        autonomous: prepared.grant.autonomous,
        data: download,
      });
    } catch (error) {
      const failed = this.actionGuard.mutationFailed(
        request,
        'download_file',
        'browser.download_file',
        prepared,
        error,
      );
      return failed as BrowserGatewayResult<BrowserDownloadFileResult | null>;
    }
  }

  async fillForm(
    request: BrowserGatewayContext & BrowserFillFormRequest,
  ): Promise<BrowserGatewayResult<null>> {
    const firstField = request.fields[0]!;
    const existingTab = this.extensionTabStore.getTab(request.profileId, request.targetId);
    if (existingTab) {
      const prepared = await this.actionGuard.prepareMutatingAction(
        request,
        'fill_form',
        'browser.fill_form',
        browserFillFieldTargetLabel(firstField),
        firstField.actionHint,
        {
          actionClass: 'input',
          hardStop: false,
        },
      );
      if (prepared.result) {
        return prepared.result;
      }
      const recheck = this.actionGuard.recheckPreparedGrant(
        request,
        'fill_form',
        'browser.fill_form',
        prepared,
      );
      if (recheck) {
        return recheck;
      }
      try {
        await this.existingTabOperations.sendCommand(existingTab, 'fill_form', {
          fields: request.fields,
        });
        await this.verifyFillFormReadback(request, request.fields, existingTab);
        return this.actionGuard.mutationSucceeded(request, 'fill_form', 'browser.fill_form', prepared);
      } catch (error) {
        return this.actionGuard.mutationFailed(request, 'fill_form', 'browser.fill_form', prepared, error);
      }
    }

    if (request.fields.some((field) => Boolean(field.uid))) {
      return this.denyUidRequiresExistingTab(request, 'fill_form', 'browser.fill_form');
    }

    const gate = await this.actionGuard.prepareMutatingAction(
      request,
      'fill_form',
      'browser.fill_form',
      browserFillFieldTargetLabel(firstField),
      firstField.actionHint,
      {
        actionClass: 'input',
        hardStop: false,
      },
    );
    if (gate.result) {
      return gate.result;
    }

    let prepared: BrowserGatewayPreparedMutation | undefined = gate.exactApprovalRequestId
      ? gate
      : undefined;
    if (!prepared) {
      const inspectedFields = [];
      for (const field of request.fields) {
        try {
          inspectedFields.push({
            selector: field.selector!,
            actionHint: field.actionHint,
            elementContext: redactElementContext(
              await this.driver.inspectElement(request.profileId, request.targetId, field.selector!),
            ),
          });
        } catch {
          const unknown = await this.actionGuard.prepareMutatingAction(
            request,
            'fill_form',
            'browser.fill_form',
            field.selector!,
            field.actionHint,
            { actionClass: 'unknown', hardStop: true, reason: 'element_context_unavailable' },
          );
          if (unknown.result) return unknown.result;
          prepared = unknown;
          break;
        }
      }
      if (!prepared) {
        const classification = classifyBrowserFillForm(inspectedFields);
        const classified = await this.actionGuard.prepareMutatingAction(
          request,
          'fill_form',
          'browser.fill_form',
          browserFillFieldTargetLabel(firstField),
          firstField.actionHint,
          classification,
        );
        if (classified.result) return classified.result;
        prepared = classified;
      }
    }
    const recheck = this.actionGuard.recheckPreparedGrant(
      request,
      'fill_form',
      'browser.fill_form',
      prepared,
    );
    if (recheck) {
      return recheck;
    }
    try {
      await this.driver.fillForm(request.profileId, request.targetId, request.fields.map((field) => ({
        selector: field.selector!,
        value: field.value,
      })));
      await this.verifyFillFormReadback(request, request.fields);
      return this.actionGuard.mutationSucceeded(request, 'fill_form', 'browser.fill_form', prepared);
    } catch (error) {
      return this.actionGuard.mutationFailed(request, 'fill_form', 'browser.fill_form', prepared, error);
    }
  }

  async requestGrant(
    request: BrowserGatewayContext & BrowserRequestGrantRequest,
  ): Promise<BrowserGatewayResult<null>> {
    return this.grantRequestOperations.requestGrant(request);
  }

  async getApprovalStatus(
    request: BrowserGatewayContext & BrowserApprovalStatusRequest,
  ): Promise<BrowserGatewayResult<BrowserApprovalRequest | null>> {
    return this.approvalOperations.getApprovalStatus(request);
  }

  async listApprovalRequests(
    request: BrowserGatewayContext & BrowserListApprovalRequestsRequest = {},
  ): Promise<BrowserGatewayResult<BrowserApprovalRequest[]>> {
    return this.approvalOperations.listApprovalRequests(request);
  }

  async getApprovalRequest(
    request: BrowserGatewayContext & BrowserApprovalRequestLookup,
  ): Promise<BrowserGatewayResult<BrowserApprovalRequest | null>> {
    return this.approvalOperations.getApprovalRequest(request);
  }

  async approveRequest(
    request: BrowserGatewayContext & BrowserApproveRequestPayload,
  ): Promise<BrowserGatewayResult<BrowserPermissionGrant | null>> {
    return this.approvalOperations.approveRequest(request);
  }

  async denyRequest(
    request: BrowserGatewayContext & BrowserDenyRequestPayload,
  ): Promise<BrowserGatewayResult<BrowserApprovalRequest | null>> {
    return this.approvalOperations.denyRequest(request);
  }

  async createGrant(
    request: BrowserGatewayContext & BrowserCreateGrantRequest,
  ): Promise<BrowserGatewayResult<BrowserPermissionGrant>> {
    return this.approvalOperations.createGrant(request);
  }

  async listGrants(
    request: BrowserGatewayContext & BrowserListGrantsRequest = {},
  ): Promise<BrowserGatewayResult<BrowserPermissionGrant[]>> {
    return this.approvalOperations.listGrants(request);
  }

  async revokeGrant(
    request: BrowserGatewayContext & BrowserRevokeGrantRequest,
  ): Promise<BrowserGatewayResult<BrowserPermissionGrant | null>> {
    return this.approvalOperations.revokeGrant(request);
  }

  private getTarget(profileId: string, targetId: string): BrowserTarget | null {
    return (
      this.targetRegistry
        .listTargets(profileId)
        .find((target) => target.id === targetId) ?? null
    );
  }

  private async getLiveTarget(
    profileId: string,
    targetId: string,
  ): Promise<{ target: BrowserTarget | null; error?: string }> {
    const target = this.getTarget(profileId, targetId);
    if (!target) {
      return { target: null };
    }

    try {
      return {
        target: await this.driver.refreshTarget(profileId, targetId),
      };
    } catch (error) {
      return {
        target: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async readTargetData<T>(
    request: BrowserGatewayTargetRequest,
    action: string,
    toolName: string,
    label: string,
    read: (profileId: string, targetId: string) => Promise<T>,
  ): Promise<BrowserGatewayResult<T | null>> {
    return readBrowserTargetData({
      request,
      action,
      toolName,
      label,
      profileStore: this.profileStore,
      getLiveTarget: (profileId, targetId) => this.getLiveTarget(profileId, targetId),
      result: <R>(input: BrowserGatewayResultInput<R>) => this.result(input),
      read,
    });
  }

  private async verifyFillFormReadback(
    request: BrowserGatewayContext & { profileId: string; targetId: string },
    fields: BrowserFillFormRequest['fields'],
    existingTab?: BrowserExistingTabAttachment,
  ): Promise<void> {
    await verifyGatewayFillFormReadback(this.mutationReadbackDeps(), request, fields, existingTab);
  }

  private async verifyMutationReadback(
    request: BrowserGatewayContext & { profileId: string; targetId: string },
    expected: BrowserControlVerifyExpectation | undefined,
    fallbackSelector: string | undefined,
    existingTab?: BrowserExistingTabAttachment,
  ): Promise<void> {
    await verifyGatewayMutationReadback(this.mutationReadbackDeps(), request, expected, fallbackSelector, existingTab);
  }

  private mutationReadbackDeps(): BrowserGatewayMutationReadbackDeps {
    return {
      existingTabOperations: this.existingTabOperations,
      driver: this.driver,
    };
  }

  // uid (CDP backendNodeId) targeting is resolved by the Chrome extension via
  // the DevTools protocol, which only exists for shared existing tabs. Managed
  // Puppeteer profiles still use selector-based acting, so a uid-only request
  // against a managed profile is rejected rather than silently mis-targeted.
  private guardUidTargeting(
    request: BrowserGatewayContext & { profileId: string; targetId: string; uid?: string },
    action: string,
    toolName: string,
  ): BrowserGatewayResult<null> | null {
    if (!request.uid) {
      return null;
    }
    if (this.extensionTabStore.getTab(request.profileId, request.targetId)) {
      return null;
    }
    return this.denyUidRequiresExistingTab(request, action, toolName);
  }

  private denyUidRequiresExistingTab(
    request: BrowserGatewayContext & { profileId: string; targetId: string },
    action: string,
    toolName: string,
  ): BrowserGatewayResult<null> {
    return this.result({
      context: request,
      profileId: request.profileId,
      targetId: request.targetId,
      action,
      toolName,
      actionClass: 'unknown',
      decision: 'denied',
      outcome: 'not_run',
      reason: 'uid_targeting_requires_existing_tab',
      summary: `${toolName} uid targeting is only supported on shared existing Chrome tabs; use a CSS selector for managed profiles`,
      data: null,
    });
  }

  private result<T>(params: BrowserGatewayResultInput<T>): BrowserGatewayResult<T> {
    if (params.targetId && params.context.instanceId) this.agentTabs.recordActivity(params.targetId);
    return this.resultRecorder.record(params);
  }

  private autoApproveApproval(approval: BrowserApprovalRequest): BrowserPermissionGrant | null {
    return autoApproveBrowserApproval({
      approval,
      approvalStore: this.approvalStore,
      grantStore: this.grantStore,
      autoApproveRequests: this.autoApproveRequests,
    });
  }

  private resolveProfileRoot(profile: BrowserProfile): string {
    return profile.userDataDir ?? this.profileRegistry.resolveProfileDir(profile.id);
  }

}

export function getBrowserGatewayService(): BrowserGatewayService {
  return BrowserGatewayService.getInstance();
}

export function initializeBrowserGatewayService(
  options: BrowserGatewayServiceOptions = {},
): BrowserGatewayService {
  return BrowserGatewayService.initialize(options);
}
