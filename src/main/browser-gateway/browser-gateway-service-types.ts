import type { BrowserPageChallengeProbe } from './browser-page-challenge-probe';
import type { BrowserDeliveryHealth } from './browser-worker-agent-skew';
import type {
  BrowserAttachExistingTabRequest,
  BrowserCreateProfileRequest,
  BrowserListAuditLogRequest,
  BrowserScreenshotRequest,
  BrowserReloadRequest,
  BrowserRecoverExtensionRequest,
  BrowserUpdateProfileRequest,
} from '@contracts/types/browser';
import type { BrowserAuditStore } from './browser-audit-store';
import type { BrowserApprovalStore } from './browser-approval-store';
import type { BrowserAutoApprovePredicate } from './browser-auto-approve';
import type { BrowserExtensionCommandStore } from './browser-extension-command-store';
import type { BrowserExtensionTabStore } from './browser-extension-tab-store';
import type { BrowserGrantStore } from './browser-grant-store';
import type { BrowserHealthService } from './browser-health-service';
import type { BrowserExtensionContactStateReader } from './browser-extension-contact-state';
import type { BrowserLocalExtensionHealth } from './browser-local-extension-health';
import type { BrowserProfileRegistry } from './browser-profile-registry';
import type { BrowserProfileStore } from './browser-profile-store';
import type { BrowserTargetRegistry } from './browser-target-registry';
import type { PuppeteerBrowserDriver } from './puppeteer-browser-driver';
import type { FillPlanStep } from './browser-fill-plan-executor';
import type { CredentialVault, CredentialFieldKind, GenericSecretKind } from './browser-credential-vault';
import type { CredentialAuthorizationService } from './browser-credential-authorization-store';
import type { BrowserEmailCodeReader } from './browser-email-code-reader';
import type { BrowserRemoteUploadStagingResult } from './browser-remote-upload-staging';
import type { BrowserReliabilityEvents } from './browser-reliability-events';
import type { BrowserTargetPersistenceSentinel } from './browser-target-persistence-sentinel';
import type { BrowserWriteJournal } from './browser-write-journal';
import type { WorkerNodeRegistry } from '../remote-node/worker-node-registry';

export interface BrowserGatewayContext {
  instanceId?: string;
  provider?: string;
}

export interface BrowserGatewayNavigateRequest extends BrowserGatewayContext {
  profileId: string;
  targetId: string;
  url: string;
  /** Why the agent is going there, in its own words. Shown to the person approving a cross-site move. */
  reason?: string;
}

export interface BrowserGatewayReloadRequest
  extends BrowserGatewayContext,
    BrowserReloadRequest {}

export interface BrowserGatewayRecoverExtensionRequest
  extends BrowserGatewayContext,
    BrowserRecoverExtensionRequest {}

export interface BrowserGatewayTargetRequest extends BrowserGatewayContext {
  profileId: string;
  targetId: string;
}

/**
 * WS11.2: snapshot may carry an extraction hint — with
 * `browserAuxExtractionEnabled` ON, the page text is distilled by the aux
 * `webExtract` slot around this goal instead of returning the raw dump.
 */
export interface BrowserGatewaySnapshotRequest extends BrowserGatewayTargetRequest {
  extractionHint?: string;
  /**
   * Internal only (not on the MCP schema): never answer from the cached copy of
   * a shared tab. browser.check_session judges a sign-in from this, and a
   * cached pre-login snapshot would misreport it.
   */
  requireLive?: boolean;
}

export interface BrowserGatewayScreenshotRequest
  extends BrowserGatewayContext,
    BrowserScreenshotRequest {}

export interface BrowserGatewayListTargetsRequest extends BrowserGatewayContext {
  profileId?: string;
  nodeId?: string;
  computer?: string;
  refresh?: boolean;
}

export interface BrowserGatewayPreflightTargetRequest extends BrowserGatewayContext {
  url: string;
  nodeId?: string;
  computer?: string;
}

export interface BrowserGatewayAuditLogRequest
  extends BrowserGatewayContext,
    BrowserListAuditLogRequest {}

export interface BrowserGatewayCreateProfileRequest
  extends BrowserGatewayContext,
    BrowserCreateProfileRequest {}

export interface BrowserGatewayFindOrOpenRequest extends BrowserGatewayContext {
  url?: string;
  titleHint?: string;
  nodeId?: string;
  computer?: string;
  chromeProfile?: string;
  /**
   * Always open a new tab at `url`, never reuse one. Only Harness's own callers set it (a connector sign-in page must
   * load at its exact address); the agent tool's schema does not accept it.
   */
  newTab?: boolean;
}

export interface BrowserGatewayCloseTabRequest extends BrowserGatewayContext {
  profileId: string;
  targetId: string;
  allowCloseLastInWindow?: boolean;
}

export interface BrowserGatewayCloseMatchingRequest extends BrowserGatewayContext {
  profileId?: string;
  nodeId?: string;
  computer?: string;
  urlContains?: string;
  titleContains?: string;
  status?: 'closed';
  includeInspectionUnavailable?: boolean;
  includeSecretTainted?: boolean;
  allowCloseLastInWindow?: boolean;
  maxCount?: number;
  dryRun?: boolean;
}

export interface BrowserGatewayAttachExistingTabRequest
  extends BrowserGatewayContext,
    BrowserAttachExistingTabRequest {
  nodeId?: string;
  nodeName?: string;
  /** Reporting extension install (Chrome profile); set by the channel, never by the tab payload. */
  extensionInstanceId?: string;
}

export interface BrowserGatewayUpdateProfileRequest
  extends BrowserGatewayContext,
    BrowserUpdateProfileRequest {
  profileId: string;
}

export interface BrowserGatewayMutatingActionRequest extends BrowserGatewayContext {
  toolName: string;
  action: string;
  profileId?: string;
  targetId?: string;
}

export interface BrowserGatewayExecuteFillPlanRequest extends BrowserGatewayContext {
  profileId: string;
  targetId: string;
  steps: FillPlanStep[];
  /** Apply+verify attempts per step before failing the plan (default 2). */
  maxAttempts?: number;
}

export interface BrowserGatewayFillCredentialField {
  /** CSS selector for the credential input. */
  selector: string;
  /**
   * Which secret to type: a vault field, or 'email_code' — a one-time
   * verification code read from the agent mailbox (sender-domain + recency
   * disambiguation) instead of the vault.
   */
  kind: CredentialFieldKind | 'email_code';
}

export interface BrowserGatewayFillCredentialEmailCodeOptions {
  /** Sender domains; each must relate to the live page origin (validated). */
  senderDomains?: string[];
  /** Only consider mail received at/after this time (default: now - withinMs). */
  sinceMs?: number;
  /** Recency window in ms (default 15 minutes). */
  withinMs?: number;
}

export interface BrowserGatewayFillCredentialRequest extends BrowserGatewayContext {
  profileId: string;
  targetId: string;
  /** Opaque vault item reference — NOT a secret. Resolved in-process. */
  vaultItemRef: string;
  fields: BrowserGatewayFillCredentialField[];
  /** Tuning for email_code fields only. */
  emailCode?: BrowserGatewayFillCredentialEmailCodeOptions;
  /**
   * Internal callers only (never read from MCP input). The portal path prefix the live
   * page must still sit under; checked from the tab's live URL right before each field is
   * typed. Buyers that share an origin differ only by path, so the origin check alone
   * cannot stop a redirect into another buyer's portal.
   */
  requiredPortalPath?: string;
}

export interface BrowserGatewayCreateAgentCredentialRequest extends BrowserGatewayContext {
  profileId: string;
  targetId: string;
  /** Optional non-secret Bitwarden item title. */
  itemTitle?: string;
  /**
   * Login URI stored in Bitwarden. When present, its normalized origin is the
   * origin that must carry the register authorization and vault binding.
   */
  loginUri?: string;
  /** The username/email for the new account (e.g. james@communitytech.co.uk). */
  username: string;
}

export interface BrowserGatewayFillSecretField {
  /** CSS selector for the secret input. */
  selector: string;
  /** The semantic secret type — resolved from a NAMED Bitwarden custom field. */
  secretType: GenericSecretKind;
  /** Required for `arbitrary_named_vault_field`: the (non-secret) custom-field name. */
  fieldName?: string;
}

export interface BrowserGatewayFillSecretRequest extends BrowserGatewayContext {
  profileId: string;
  targetId: string;
  /** Opaque vault item reference — NOT a secret. Resolved in-process. */
  vaultItemRef: string;
  fields: BrowserGatewayFillSecretField[];
}

export interface BrowserGatewayFillHttpAuthRequest extends BrowserGatewayContext {
  profileId: string;
  targetId: string;
  /** Opaque vault item reference — NOT a secret. Resolved in-process. */
  vaultItemRef: string;
  /**
   * The http(s) URL being signed into. Same-origin with the live tab, or with
   * the authorised origin when the tab sits on Chrome's error/blank page.
   * Defaults to the tab's current URL. The origin that receives the credential
   * is always derived from this URL and the live tab — never caller-supplied.
   */
  url?: string;
}

export interface BrowserGatewayServiceOptions {
  profileStore?: Pick<
    BrowserProfileStore,
    'listProfiles' | 'getProfile' | 'updateProfile' | 'deleteProfile' | 'setRuntimeState'
  >;
  profileRegistry?: Pick<BrowserProfileRegistry, 'createProfile' | 'resolveProfileDir'>;
  targetRegistry?: Pick<BrowserTargetRegistry, 'listTargets' | 'selectTarget'>;
  driver?: Pick<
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
  extensionTabStore?: Pick<
    BrowserExtensionTabStore,
    'attachTab' | 'getTab' | 'detachTab' | 'listTabs' | 'reconcileInventory'
  >;
  extensionCommandStore?: Pick<BrowserExtensionCommandStore, 'sendCommand'>;
  extensionContactState?: BrowserExtensionContactStateReader;
  /**
   * Live health of the AIO host's own Chrome extension channel. Overridable so
   * specs can drive the local-channel states without touching the filesystem.
   */
  localExtensionChannel?: () => BrowserLocalExtensionHealth;
  /**
   * Reliability hardening: app-signal persistence sentinel around shared-tab
   * mutations. `null` disables it (test fakes); undefined uses the singleton.
   */
  persistenceSentinel?: Pick<
    BrowserTargetPersistenceSentinel,
    'scan' | 'needsPreWriteCheck' | 'forgetTarget'
  > | null;
  /** Durable shared-tab write journal. `null` disables (test fakes). */
  writeJournal?: Pick<
    BrowserWriteJournal,
    'recordIntent' | 'recordOutcome' | 'list'
  > | null;
  reliabilityEvents?: Pick<BrowserReliabilityEvents, 'record'>;
  auditStore?: Pick<BrowserAuditStore, 'record' | 'list' | 'countChromeProfileUse'>;
  grantStore?: Pick<BrowserGrantStore, 'listGrants' | 'consumeGrant' | 'createGrant' | 'revokeGrant'>;
  approvalStore?: Pick<BrowserApprovalStore, 'createRequest' | 'getRequest' | 'listRequests' | 'resolveRequest' | 'resolveDeviceLoginRequest' | 'expireDeviceLoginRequest' | 'findReusableSecretRecoveryRequest' | 'resolveSecretRecoveryRequest' | 'setSecretRecoveryProgress' | 'watchSecretRecoveryStops'>;
  healthService?: Pick<BrowserHealthService, 'diagnose'>;
  workerNodeRegistry?: Pick<WorkerNodeRegistry, 'getHealthyNodes'>;
  sendServiceRpc?: (
    nodeId: string,
    method: string,
    params?: unknown,
    timeoutMs?: number,
  ) => Promise<unknown>;
  extensionRecoveryDelay?: (ms: number) => Promise<void>;
  extensionRecoveryNow?: () => number;
  extensionRecoveryPollTimeoutMs?: number;
  extensionRecoveryPollIntervalMs?: number;
  /**
   * Live CAPTCHA evidence before click/evaluate. `null` disables it (test fakes
   * that count dispatched commands); undefined uses the read-only page probe.
   */
  pageChallengeProbe?: BrowserPageChallengeProbe | null;
  /** Non-revoking worker connection reset used for relay_not_forwarding recovery. */
  extensionRecoveryResetNodeConnection?: (nodeId: string) => boolean;
  /** Answered/unanswered command history used to detect commands_unanswered. */
  extensionRecoveryDeliveryHealth?: (nodeId: string) => BrowserDeliveryHealth;
  /** Clears that history once a commands_unanswered recovery actually succeeds. */
  extensionRecoveryClearDeliveryHealth?: (nodeId: string) => void;
  /**
   * Agent credential vault (Bitwarden-backed). Optional: when absent,
   * browser.fill_credential is unavailable. Secrets resolved here never enter
   * model context.
   */
  credentialVault?: Pick<
    CredentialVault,
    'getSecretForFill' | 'createAgentCredential' | 'getGenericSecretForFill'
  > & Partial<Pick<CredentialVault, 'captureFillGuard'>>;
  /** Standing James-granted authorizations gating browser.fill_credential. */
  credentialAuthorizations?: Pick<CredentialAuthorizationService, 'check'>;
  /**
   * Agent-mailbox one-time-code reader for email_code fields. Optional: when
   * absent, email_code fills are unavailable. Codes never enter model context.
   */
  emailCodeReader?: Pick<BrowserEmailCodeReader, 'fetchCode'>;
  /**
   * Operator opt-in gate for autonomous credential fills on the user's SHARED
   * existing Chrome tabs (browser.fill_credential + execute_fill_plan). Given a
   * live target profileId it returns whether the shared-tab path is unlocked.
   * Wired at the app root to the `browserAllowSharedTabCredentialFill` setting;
   * left undefined in tests and treated as false (managed-only, as today). A
   * standing CredentialAuthorization is still required on top of this flag.
   */
  allowSharedTabCredentialFill?: (profileId: string) => boolean;
  /**
   * Whether a session still exists. A tab a live session used within 15 minutes is never
   * closed to clear a site's secret protection. Absent = every session counts as live.
   */
  isSessionLive?: (instanceId: string) => boolean;
  autoApproveRequests?: BrowserAutoApprovePredicate;
  /**
   * Resolve a pinned CDP debug port for a profile launch, or undefined to use a
   * random free port. Wired at the app root to consult chrome-devtools attach
   * settings; left undefined in tests (no pinning).
   */
  resolvePreferredDebugPort?: (profileId: string) => number | undefined;
  /**
   * Copy a coordinator-local file onto a remote worker node before an
   * existing-tab upload there, returning the node-local path plus the
   * host-to-node size/SHA-256 integrity assertion. Defaults to the
   * FileTransferService-backed implementation; injectable for tests.
   */
  stageUploadFileOnNode?: (
    nodeId: string,
    localPath: string,
  ) => Promise<BrowserRemoteUploadStagingResult>;
  /** Test seam for the bounded post-mutation effect poll. */
  mutationEffectDelay?: (ms: number) => Promise<void>;
}
