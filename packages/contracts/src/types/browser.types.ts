import type { BrowserDeviceLoginMetadata, BrowserDeviceLoginChoice } from './browser-device-login.types';
export type { BrowserDeviceLoginMetadata, BrowserDeviceLoginChoice } from './browser-device-login.types';
import type { BrowserSecretRecoveryMetadata, BrowserSecretRecoveryProgress, BrowserSecretRecoveryChoice } from './browser-secret-recovery.types';
export type {
  BrowserSecretRecoveryMetadata,
  BrowserSecretRecoveryProgress,
  BrowserSecretRecoveryProgressState,
  BrowserSecretRecoveryChoice,
  BrowserSecretRecoveryState,
  BrowserRecoverSecretObservationRequest,
  BrowserSecretRecoveryOutcome,
} from './browser-secret-recovery.types';
import type { BrowserCredentialAccessMetadata, BrowserCredentialAccessChoice } from './browser-credential-access.types';

export type BrowserActionClass =
  | 'read'
  | 'navigate'
  | 'input'
  | 'credential'
  | 'file-upload'
  | 'file-download'
  | 'submit'
  | 'destructive'
  | 'financial_identity'
  | 'sensitive_identity'
  | 'payment'
  | 'unknown';

export type BrowserProfileMode = 'session' | 'isolated';
export type BrowserProfileBrowser = 'chrome';
export type BrowserProfileStatus =
  | 'stopped'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'locked'
  | 'error';
export type BrowserTargetMode = BrowserProfileMode | 'existing-tab';
export type BrowserTargetDriver =
  | 'chrome-devtools-mcp'
  | 'cdp'
  | 'playwright'
  | 'extension';
export type BrowserTargetStatus =
  | 'available'
  | 'selected'
  | 'busy'
  | 'closed'
  | 'error';
export type BrowserTargetInspectionState =
  | 'readable'
  | 'secret_tainted'
  | 'inspection_unavailable';
export type BrowserGatewayDecision = 'allowed' | 'denied' | 'requires_user';
export type BrowserGatewayOutcome = 'not_run' | 'succeeded' | 'failed';
export type BrowserGrantMode = 'per_action' | 'session' | 'autonomous' | 'persistent';
/** SQLite-compatible sentinel; only mode=persistent means until revoked. */
export const PERSISTENT_BROWSER_GRANT_EXPIRES_AT = 8_640_000_000_000_000;
export type BrowserApprovalRequestStatus =
  | 'pending'
  | 'approved'
  | 'denied'
  | 'expired';
export type BrowserManualStepKind =
  | 'manual_review'
  | 'login'
  | 'captcha'
  | 'two_factor';
export type BrowserProvider =
  | 'claude'
  | 'codex'
  | 'gemini'
  | 'antigravity'
  | 'copilot'
  | 'cursor'
  | 'grok'
  | 'opencode'
  | 'orchestrator';

export interface BrowserAllowedOrigin {
  scheme: 'https' | 'http';
  hostPattern: string;
  port?: number;
  includeSubdomains: boolean;
}

export interface BrowserProfile {
  id: string;
  label: string;
  mode: BrowserProfileMode;
  browser: BrowserProfileBrowser;
  userDataDir?: string;
  allowedOrigins: BrowserAllowedOrigin[];
  defaultUrl?: string;
  /**
   * When set, this profile runs on a remote worker node: the gateway drives that
   * node's Chrome over the CDP tunnel (Path 2) instead of launching Chrome
   * locally. All governance (approval/grant/audit) still runs on the coordinator.
   */
  executionNodeId?: string;
  status: BrowserProfileStatus;
  debugPort?: number;
  debugEndpoint?: string;
  processId?: number;
  createdAt: number;
  updatedAt: number;
  lastLaunchedAt?: number;
  lastUsedAt?: number;
  lastLoginCheckAt?: number;
}

export interface BrowserTarget {
  id: string;
  profileId?: string;
  pageId?: string;
  driverTargetId?: string;
  mode: BrowserTargetMode;
  nodeId?: string;
  nodeName?: string;
  title?: string;
  url?: string;
  origin?: string;
  driver: BrowserTargetDriver;
  status: BrowserTargetStatus;
  lastSeenAt: number;
  lastConfirmedAt?: number;
  stale?: boolean;
  /**
   * Agent-facing alias of `id`. Close tools accept this field; listing used to
   * expose only `id`, which made opaque tabs look untargetable.
   */
  targetId?: string;
  inspectionState?: BrowserTargetInspectionState;
  textUnavailableReason?: string;
  /** A Chrome HTTP auth prompt waiting on this tab (see BrowserHttpAuthChallenge). */
  httpAuthChallenge?: BrowserHttpAuthChallenge;
  windowId?: number;
  tabIndex?: number;
  pinned?: boolean;
  active?: boolean;
  /**
   * Short name of the Chrome profile a shared tab is in, when its computer
   * reports one. One computer can run the extension in several profiles, each
   * with its own sign-ins.
   */
  chromeProfile?: string;
  /**
   * Reliability hardening: set when this target is the same logical tab as a
   * previously attached target that died in a node drop — callers holding the
   * old ids should remap to these ids instead of hunting for the tab.
   */
  reboundFromTargetId?: string;
}

export interface BrowserPermissionGrant {
  id: string;
  mode: BrowserGrantMode;
  instanceId: string;
  provider: BrowserProvider;
  nodeId?: string;
  profileId?: string;
  targetId?: string;
  allowedOrigins: BrowserAllowedOrigin[];
  allowedActionClasses: BrowserActionClass[];
  allowExternalNavigation: boolean;
  uploadRoots?: string[];
  autonomous: boolean;
  /** Stamped only by an explicit operator approval, never by policy/campaigns. */
  userApprovedCredentials?: boolean;
  requestedBy: string;
  decidedBy: 'user' | 'timeout' | 'revoked';
  decision: 'allow' | 'deny';
  reason?: string;
  expiresAt: number;
  createdAt: number;
  revokedAt?: number;
  consumedAt?: number;
}

export interface BrowserElementContext {
  role?: string;
  accessibleName?: string;
  visibleText?: string;
  inputType?: string;
  inputName?: string;
  placeholder?: string;
  label?: string;
  formAction?: string;
  attributes?: Record<string, string>;
  nearbyText?: string;
}

export interface BrowserGrantProposal {
  mode: BrowserGrantMode;
  nodeId?: string;
  allowedOrigins: BrowserAllowedOrigin[];
  allowedActionClasses: BrowserActionClass[];
  allowExternalNavigation: boolean;
  uploadRoots?: string[];
  autonomous: boolean;
}

export interface BrowserApprovalRequest {
  id: string;
  requestId: string;
  instanceId: string;
  provider: BrowserProvider;
  profileId: string;
  targetId?: string;
  toolName: string;
  action: string;
  actionClass: BrowserActionClass;
  origin?: string;
  url?: string;
  selector?: string;
  elementContext?: BrowserElementContext;
  filePath?: string;
  detectedFileType?: string;
  credentialAccess?: BrowserCredentialAccessMetadata;
  deviceLogin?: BrowserDeviceLoginMetadata;
  secretRecovery?: BrowserSecretRecoveryMetadata;
  /** What Harness did after the recovery approval; absent until it starts. */
  secretRecoveryProgress?: BrowserSecretRecoveryProgress;
  /** Why the agent asked, in its own words (cleaned). Only what the agent said; never read from the page. */
  requestReason?: string;
  /** Which computer this is about: 'local' or a remote computer's id. Worked out each time the list is read, never stored. */
  computerId?: string;
  proposedGrant: BrowserGrantProposal;
  status: BrowserApprovalRequestStatus;
  grantId?: string;
  createdAt: number;
  expiresAt: number;
  decidedAt?: number;
}

export interface BrowserAuditEntry {
  id: string;
  instanceId?: string;
  provider: string;
  profileId?: string;
  targetId?: string;
  action: string;
  toolName: string;
  actionClass: BrowserActionClass;
  origin?: string;
  url?: string;
  decision: BrowserGatewayDecision;
  outcome: BrowserGatewayOutcome;
  summary: string;
  /**
   * Safe decision/failure reason code (`<step>:<code>` on the fill failure
   * path, or a self-naming denial code whose template may carry short
   * explanatory prose). Redaction-filtered and length-bounded; never carries a
   * value or secret.
   */
  reason?: string;
  redactionApplied: boolean;
  screenshotArtifactId?: string;
  /** Content-free extension dispatch identity; distinct from an approval request. */
  commandId?: string;
  requestId?: string;
  grantId?: string;
  autonomous?: boolean;
  createdAt: number;
}

export type BrowserGatewayResult<T = unknown> =
  | {
      decision: 'allowed';
      outcome: 'succeeded' | 'failed';
      data?: T;
      reason?: string;
      requestId?: never;
      auditId: string;
    }
  | {
      decision: 'denied';
      outcome: 'not_run';
      data?: T;
      reason?: string;
      requestId?: never;
      auditId: string;
    }
  | {
      decision: 'requires_user';
      outcome: 'not_run';
      data?: T;
      reason?: string;
      requestId: string;
      auditId: string;
    };

export interface BrowserCreateProfileRequest {
  label: string;
  mode: BrowserProfileMode;
  browser: BrowserProfileBrowser;
  allowedOrigins: BrowserAllowedOrigin[];
  defaultUrl?: string;
}

export interface BrowserAttachExistingTabRequest {
  tabId: number;
  windowId: number;
  url: string;
  title?: string;
  text?: string;
  // Set by the extension when `text` could not be read at all (e.g. no host
  // permission for this origin), as distinct from a page that legitimately
  // has no visible text. Absent on a normal read. See LT-218.
  textUnavailableReason?: string;
  inspectionState?: BrowserTargetInspectionState;
  tabIndex?: number;
  pinned?: boolean;
  active?: boolean;
  screenshotBase64?: string;
  capturedAt?: number;
  allowedOrigins?: BrowserAllowedOrigin[];
  extensionOrigin?: string;
  /**
   * Only on the last tab of a full tab inventory. `tabs`: every web tab open
   * when the extension finished building it (the gateway drops tabs of that
   * profile missing from it). `attached`: the tabs this inventory attached.
   */
  inventory?: { tabs: { windowId: number; tabId: number }[]; attached: { windowId: number; tabId: number }[] };
  /**
   * A Chrome HTTP Basic/Digest prompt waiting on this tab. Recorded without
   * credentials, only for tabs the gateway controls or has shared; answer it
   * with browser.fill_http_auth. Absent when no prompt is waiting.
   */
  httpAuthChallenge?: BrowserHttpAuthChallenge;
}

/**
 * Non-secret observation that Chrome is showing its own HTTP authentication
 * (Basic/Digest) sign-in box for this tab. `realm` is bounded server-supplied
 * metadata when the challenge provides one. Never carries credentials.
 */
export interface BrowserHttpAuthChallenge {
  origin: string;
  scheme: string;
  realm?: string;
  at: number;
}

export interface BrowserDetachExistingTabRequest {
  profileId: string;
  targetId: string;
}

export interface BrowserUpdateProfileRequest {
  label?: string;
  allowedOrigins?: BrowserAllowedOrigin[];
  defaultUrl?: string | null;
  executionNodeId?: string | null;
}

export interface BrowserUpdateProfilePayload extends BrowserUpdateProfileRequest {
  profileId: string;
}

export interface BrowserProfileRequest {
  profileId: string;
}

export interface BrowserListTargetsRequest {
  profileId?: string;
  nodeId?: string;
  computer?: string;
  refresh?: boolean;
}

export interface BrowserFindOrOpenRequest {
  url?: string;
  titleHint?: string;
  nodeId?: string;
  computer?: string;
  /** A Chrome profile on the computer, as listed in a target's `chromeProfile`. */
  chromeProfile?: string;
}

export interface BrowserRecoverExtensionRequest {
  nodeId?: string;
  computer?: string;
}

export interface BrowserExtensionRecoveryChannelSummary {
  enabled: boolean;
  running: boolean;
  silent: boolean;
  /**
   * `relay_not_forwarding`: the worker relay sees extension polls but none
   * reach the coordinator (a stuck worker connection, not a dead extension).
   * `commands_unanswered`: polls reach the coordinator and commands are
   * delivered, but the extension answers none of them (a service worker
   * polling without executing, not a stuck connection).
   */
  channelState?: 'fresh' | 'relay_not_forwarding' | 'commands_unanswered' | 'silent';
  lastContactAt?: number;
  /** Last poll RPC that actually reached the coordinator. */
  coordinatorPollAt?: number;
  /** Last extension contact the worker relay reported. */
  relayContactAt?: number;
  lastDisconnect?: {
    at: number;
    reason: string;
  };
}

export type BrowserExtensionRecoveryFailureReason =
  | 'browser_extension_recovery_remote_node_required'
  | 'browser_extension_recovery_node_unavailable'
  | 'browser_extension_recovery_incident_not_confirmed'
  | 'browser_extension_recovery_contact_baseline_missing'
  | 'browser_extension_recovery_failed'
  | 'browser_extension_recovery_timeout';

export interface BrowserRecoverExtensionResult {
  nodeId: string;
  nodeName: string;
  recoveryStatus: 'recovered' | 'timed_out' | 'failed';
  /** `connection_reset` for relay_not_forwarding; `extension_relay` for a native-host EOF. */
  recoveryAction?: 'extension_relay' | 'connection_reset';
  elapsedMs: number;
  before: BrowserExtensionRecoveryChannelSummary;
  after: BrowserExtensionRecoveryChannelSummary;
}

export interface BrowserTargetRequest {
  profileId: string;
  targetId: string;
}

export interface BrowserCloseTabRequest extends BrowserTargetRequest {
  allowCloseLastInWindow?: boolean;
}

export interface BrowserCloseMatchingRequest {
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

export interface BrowserNavigateRequest extends BrowserTargetRequest {
  url: string;
  reason?: string;
}

export type BrowserReloadRequest = BrowserTargetRequest;

export interface BrowserReloadResult {
  url: string;
  title: string;
  text: string;
  inspectionState: BrowserTargetInspectionState;
  textUnavailableReason?: string;
  clockText?: string;
  /** A Chrome HTTP auth prompt waiting on this tab (see BrowserHttpAuthChallenge). */
  httpAuthChallenge?: BrowserHttpAuthChallenge;
}

/**
 * browser.fill_http_auth tool result. The tab payload is the ordinary
 * non-secret tab read. It is absent only in one race: a concurrent secret fill
 * taints the tab between the pre-dispatch read and the dispatch itself, after
 * which the fixed outcome still reports how the prompt went while the
 * page-derived payload stays withheld. A tab ALREADY tainted before the call is
 * refused earlier (its reads are masked), before the vault is touched.
 */
export interface BrowserFillHttpAuthResult {
  httpAuth: 'answered' | 'rejected' | 'not_challenged';
  tab?: BrowserAttachExistingTabRequest | null;
}

export interface BrowserScreenshotRequest extends BrowserTargetRequest {
  maxWidth?: number;
  maxHeight?: number;
  fullPage?: boolean;
}

export interface BrowserWaitForRequest extends BrowserTargetRequest {
  selector?: string;
  timeoutMs?: number;
}

export interface BrowserQueryElementsRequest extends BrowserTargetRequest {
  query?: string;
  limit?: number;
}

export interface BrowserAssertPersistedExpectation {
  selector: string;
  value?: string;
  selectedLabel?: string;
  checked?: boolean;
}

export interface BrowserAssertPersistedRequest extends BrowserTargetRequest {
  expectations?: BrowserAssertPersistedExpectation[];
}

export interface BrowserWriteJournalRequest extends BrowserTargetRequest {
  limit?: number;
}

export interface BrowserSelectOption {
  value: string;
  label: string;
  selected: boolean;
}

export interface BrowserElementCandidate {
  selector: string;
  tagName: string;
  role?: string;
  accessibleName?: string;
  text?: string;
  inputType?: string;
  placeholder?: string;
  href?: string;
  /** Current value of an input/textarea/select (password values are omitted). */
  value?: string;
  /** Visible label of the currently selected option(s) for a <select>. */
  selectedOption?: string;
  /** Checked state for checkbox/radio inputs and aria-checked controls. */
  checked?: boolean;
  /** Whether the control is disabled. */
  disabled?: boolean;
  /** aria-expanded state for comboboxes/disclosure controls. */
  expanded?: boolean;
  /** Available options for a native <select>. */
  options?: BrowserSelectOption[];
}

export interface BrowserControlVerifyExpectation {
  /** Optional override control to read back; defaults to the acted-on selector. */
  selector?: string;
  /** Future-compatible uid target. Existing-tab verification currently needs a selector. */
  uid?: string;
  /** Expected current input/textarea/select value. */
  value?: string;
  /** Expected visible label of a selected option/custom select. */
  selectedLabel?: string;
  /** Expected checked state for checkbox/radio/switch controls. */
  checked?: boolean;
}

export interface BrowserMutationEffectExpectation {
  /** CSS selector whose visible text must differ from the pre-dispatch value. */
  selector?: string;
  /** URL substring that must be newly present after dispatch. */
  urlContains?: string;
}

export interface BrowserMutationEffectState {
  url: string;
  title: string;
  text: string;
  selectorText?: string;
}

export interface BrowserMutationNoEffectEvidence {
  before: BrowserMutationEffectState;
  after: BrowserMutationEffectState;
  suggestedAction: 'browser.reload';
}

export interface BrowserClickRequest extends BrowserTargetRequest {
  /** CSS selector. Optional when `uid` is provided. */
  selector?: string;
  /** Robust CDP element handle from browser.accessibility_snapshot (pierces closed shadow roots). */
  uid?: string;
  actionHint?: string;
  verify?: BrowserControlVerifyExpectation;
  expectUrlChange?: boolean;
  expectChange?: BrowserMutationEffectExpectation;
  reason?: string;
  requestId?: string;
}

export interface BrowserTypeRequest extends BrowserTargetRequest {
  /** CSS selector. Optional when `uid` is provided. */
  selector?: string;
  /** Robust CDP element handle from browser.accessibility_snapshot (pierces closed shadow roots). */
  uid?: string;
  value: string;
  actionHint?: string;
  verify?: BrowserControlVerifyExpectation;
  reason?: string;
  requestId?: string;
}

export interface BrowserFillFormField {
  /** CSS selector. Optional when `uid` is provided. */
  selector?: string;
  /** Robust CDP element handle from browser.accessibility_snapshot (pierces closed shadow roots). */
  uid?: string;
  value: string;
  actionHint?: string;
  verify?: BrowserControlVerifyExpectation;
}

export interface BrowserFillFormRequest extends BrowserTargetRequest {
  fields: BrowserFillFormField[];
  reason?: string;
  requestId?: string;
}

export interface BrowserSelectRequest extends BrowserTargetRequest {
  /** CSS selector. Optional when `uid` is provided. */
  selector?: string;
  /** Robust CDP element handle from browser.accessibility_snapshot (pierces closed shadow roots). */
  uid?: string;
  value: string;
  actionHint?: string;
  verify?: BrowserControlVerifyExpectation;
  reason?: string;
  requestId?: string;
}

export interface BrowserAccessibilitySnapshotRequest extends BrowserTargetRequest {
  interestingOnly?: boolean;
  limit?: number;
}

export interface BrowserAccessibilityNode {
  /** Stringified backendDOMNodeId; pass as `uid` to click/type/select/fill_form. */
  uid: string;
  role: string;
  name?: string;
  value?: string;
  description?: string;
  checked?: boolean | 'mixed';
  selected?: boolean;
  expanded?: boolean;
  disabled?: boolean;
  focused?: boolean;
  level?: number;
  /**
   * Present only on an editable HOST (a contenteditable body/div, or a text
   * input), carrying Chrome's token: "richtext" or "plaintext". A rich-text
   * editor body is reported as role `generic` with no accessible name, so this
   * is the only thing that identifies it in the tree.
   */
  editable?: string;
}

export interface BrowserEvaluateRequest extends BrowserTargetRequest {
  expression: string;
  awaitPromise?: boolean;
  actionHint?: string;
  expectUrlChange?: boolean;
  expectChange?: BrowserMutationEffectExpectation;
  reason?: string;
  requestId?: string;
}

export interface BrowserEvaluateResult {
  /** JSON-serialized return value (length-capped and redacted). */
  json?: string;
  type?: string;
  truncated?: boolean;
}

export interface BrowserUploadFileRequest extends BrowserTargetRequest {
  selector: string;
  filePath: string;
  actionHint?: string;
  reason?: string;
  requestId?: string;
}

export interface BrowserDownloadFileRequest extends BrowserTargetRequest {
  selector?: string;
  url?: string;
  suggestedFilename?: string;
  timeoutMs?: number;
  actionHint?: string;
  reason?: string;
  requestId?: string;
}

export interface BrowserDownloadFileResult {
  id?: number | string;
  url?: string;
  finalUrl?: string;
  filename?: string;
  mime?: string;
  bytesReceived?: number;
  totalBytes?: number;
  state?: string;
  startedAt?: string;
  endedAt?: string;
}

export interface BrowserRequestUserLoginRequest extends BrowserProfileRequest {
  targetId?: string;
  reason?: string;
}

export interface BrowserManualStepRequest extends BrowserProfileRequest {
  targetId?: string;
  kind?: BrowserManualStepKind;
  reason?: string;
}

export interface BrowserApprovalStatusRequest {
  requestId: string;
}

export interface BrowserApprovalRequestLookup {
  requestId: string;
}

export interface BrowserApproveRequestPayload {
  requestId: string;
  grant: BrowserGrantProposal;
  reason?: string;
  credentialAccess?: BrowserCredentialAccessChoice;
  deviceLogin?: BrowserDeviceLoginChoice;
  secretRecovery?: BrowserSecretRecoveryChoice;
}

export type { BrowserCredentialAccessMetadata, BrowserCredentialAccessChoice, BrowserRequestCredentialAccess } from './browser-credential-access.types';

export interface BrowserDenyRequestPayload {
  requestId: string;
  reason?: string;
}

export interface BrowserCreateGrantRequest extends BrowserGrantProposal {
  instanceId: string;
  provider: BrowserProvider;
  profileId?: string;
  targetId?: string;
  requestedBy: string;
  expiresAt: number;
  reason?: string;
}

export interface BrowserListGrantsRequest {
  instanceId?: string;
  nodeId?: string;
  profileId?: string;
  includeExpired?: boolean;
  limit?: number;
  /** Exclusive keyset cursor from the last grant in the preceding page. */
  before?: { createdAt: number; id: string };
}

export interface BrowserRevokeGrantRequest {
  grantId: string;
  reason?: string;
}

export interface BrowserListApprovalRequestsRequest {
  instanceId?: string;
  status?: BrowserApprovalRequestStatus;
  limit?: number;
}

export interface BrowserRequestGrantRequest extends BrowserTargetRequest {
  proposedGrant: BrowserGrantProposal;
  reason?: string;
}

export interface BrowserListAuditLogRequest {
  profileId?: string;
  instanceId?: string;
  limit?: number;
}
