import type { CanonicalCliType } from './settings.types';
import type { DiscoveredProject } from './remote-fs.types';
import type { PooledProvider } from './provider-account.types';

export type NodePlatform = 'darwin' | 'win32' | 'linux';

export interface WorkerLoadedModel {
  id: string;
  /** Context window the model is *currently loaded* with (tokens). */
  contextLength: number;
}

export interface WorkerLocalModelCapability {
  provider: 'ollama' | 'openai-compatible';
  /** Stable non-secret endpoint identity scoped to the provider on this worker. */
  endpointId?: string;
  baseUrl: string;
  /** All models the server advertises (downloaded/available), loaded or not. */
  models: string[];
  /**
   * Models currently resident in memory, with their loaded context length. Lets
   * the coordinator's auto-pick prefer a model that's already loaded with an
   * adequate context window instead of JIT-loading a larger one at a tiny
   * default context (which would overflow on big inputs). Optional — absent when
   * the server doesn't expose load state.
   */
  loadedModels?: WorkerLoadedModel[];
  healthy: boolean;
}

export interface WorkerLocalSttCapability {
  provider: 'openai-compatible' | 'whisper-cli';
  baseUrl: string;
  models: string[];
  healthy: boolean;
}

/**
 * Non-secret identity of the worker-agent process currently reporting
 * heartbeats. Used as rollout evidence: a browser-capable node must advertise
 * the rebuilt worker version and a fresh process start before release readiness
 * can be considered proven.
 */
export interface WorkerAgentBuildSummary {
  version: string;
  startedAt: number;
  /**
   * When the worker's operating system last booted (epoch ms). Lets the
   * coordinator tell "the PC restarted" from "the worker program restarted"
   * after an outage. Absent on older workers.
   */
  hostBootedAt?: number;
  /** Git commit the running worker bundle was built from. Absent when unknown. */
  buildCommit?: string;
  /** Automatic self-update state (src/worker-agent/worker-self-update.ts). */
  autoUpdate?: WorkerAgentAutoUpdateSummary;
}

export type WorkerAgentAutoUpdateState =
  | 'disabled'
  | 'idle'
  | 'waiting_for_idle'
  | 'updating'
  | 'restart_pending'
  | 'blocked';

export interface WorkerAgentAutoUpdateSummary {
  state: WorkerAgentAutoUpdateState;
  /** Plain-language reason for `disabled`, `blocked`, or a delayed restart. */
  reason?: string;
  /** Commit an update is heading to. */
  targetCommit?: string;
  lastCheckedAt?: number;
}

/** A process named in a host-health sample, with how much of the resource it holds. */
export interface WorkerHostHealthProcess {
  name: string;
  pid: number;
  count: number;
}

/**
 * Periodic host resource sample from a Windows worker. Collected because the
 * 2026-10-07 outages coincided with UDP port exhaustion and a ~127k-handle
 * leak in one service; the last sample before a drop names the likely culprit.
 */
export interface WorkerHostHealthSample {
  sampledAt: number;
  udpEndpoints: number;
  tcpConnections: number;
  /** Processes owning the most UDP endpoints, largest first. */
  topUdpOwners: WorkerHostHealthProcess[];
  /** Processes holding the most OS handles, largest first. */
  topHandleHolders: WorkerHostHealthProcess[];
}

/**
 * Non-secret summary of a node's browser-automation configuration, surfaced in
 * capabilities so the coordinator UI can reflect current settings. Deliberately
 * excludes anything sensitive (no tokens; the profile is the operator's own).
 */
export interface WorkerNodeBrowserAutomationSummary {
  enabled: boolean;
  headless: boolean;
  /** Resolved automation profile directory (operator-owned path). */
  profileDir: string;
  /**
   * Whether the managed Chrome is actually up right now. Enablement is lazy —
   * Chrome only launches on the first browser-enabled spawn — so an enabled node
   * is typically `running: false` until first use. The UI distinguishes
   * "enabled (starts on first use)" from "ready (Chrome verified up)".
   */
  running: boolean;
}

/** A disposable worker's own browser for its relay (see worker-test-browser.ts). Absent on a worker that has none. */
export interface WorkerNodeTestBrowserSummary {
  state: 'running' | 'stopped' | 'refused' | 'failed';
  /** Stable reason string for `refused` and `failed`; never a path or a secret. */
  reason?: string;
  /** Present only when the worker was configured to share a local sign-in tab from this browser. */
  sharedTab?: WorkerNodeTestSharedTabSummary;
}

/** The sign-in tab a disposable worker's test browser shares with the gateway (see worker-test-browser-shared-tab.ts). */
export interface WorkerNodeTestSharedTabSummary {
  state: 'pending' | 'shared' | 'failed' | 'stopped';
  /** Stable reason string for `failed`; never a path or a secret. */
  reason?: string;
}

/** One Chrome profile's install record for this worker's unpacked Harness extension (read-only, allow-listed fields). */
export interface WorkerNodeExtensionProfileRecord {
  /** Profile folder name only (`Default`, `Profile 2`), never the profile's display name or account. */
  profile: string;
  extensionId: string;
  location: 'unpacked' | 'command_line' | 'other';
  /** False when Chrome records any disable reason (or the legacy state 0). */
  enabled: boolean;
  disableReasons: number[];
  /** Chrome disabled the extension for a permissions increase (reason 2): the re-approval banner. */
  reapprovalRequired: boolean;
  /** Chrome's Developer mode toggle for this profile, when recorded. */
  developerMode?: boolean;
  activePermissions: string[];
  grantedPermissions: string[];
}

export interface WorkerNodeExtensionInstallRecord {
  checkedAt: number;
  /** Set when Chrome's files could not be read or understood; a readable profile may still be listed. */
  error?: 'chrome_user_data_not_found' | 'chrome_user_data_unreadable' | 'unrecognised_chrome_format';
  /** Empty with no error means Chrome was read and this extension is in none of its profiles. */
  profiles: WorkerNodeExtensionProfileRecord[];
}

/**
 * Non-secret state for the worker-local Chrome extension relay. The relay lets
 * a Chrome extension on the worker machine share existing tabs with the
 * coordinator-governed Browser Gateway.
 */
export interface WorkerNodeExtensionRelaySummary {
  enabled: boolean;
  running: boolean;
  socketPath?: string;
  registration?: 'ok' | 'repaired' | 'contested' | 'error';
  lastRegistrationCheckAt?: number;
  manifestPath?: string;
  registrationError?: string;
  extensionVersion?: string;
  extensionReloadedAt?: number;
  lastExtensionContactAt?: number;
  /**
   * Present on workers that hoist extension runtime evidence onto
   * `browser.ext.*` RPC params. Absence on a node with `hasExtensionRelay`
   * means the worker predates that contract (commit e29b41ba).
   */
  forwardsRuntimeEvidence?: boolean;
  /** Unpacked Chrome extension folder on this computer, shown when the extension has not made contact yet. */
  extensionFolder?: string;
  /** Present only when this worker was configured with a test-owned browser. */
  testBrowser?: WorkerNodeTestBrowserSummary;
  /** What Chrome's own profile files say about the unpacked extension, read without a person at the screen. */
  installRecord?: WorkerNodeExtensionInstallRecord;
}

export interface AndroidDeviceInfo {
  serial: string;
  kind: 'emulator' | 'usb' | 'wifi';
  model?: string;
  apiLevel?: number;
  state: 'device' | 'offline' | 'unauthorized';
}

/**
 * Non-secret Android automation state for a worker node. SDK paths and AVD
 * names are operator-owned machine details but not credentials; never include
 * adb auth material, emulator console tokens, or app data here.
 */
export interface WorkerNodeAndroidAutomationSummary {
  enabled: boolean;
  sdkPath: string;
  adbVersion?: string;
  avds: string[];
  connectedDevices: AndroidDeviceInfo[];
  emulatorRunning: boolean;
  hasMaestro: boolean;
  defaultAvd?: string;
  headlessEmulator?: boolean;
  maxEmulators?: number;
  bootTimeoutMs?: number;
  allowPhysicalDevices?: boolean;
  injectMaestroMcp?: boolean;
  appiumMcp?: boolean;
  mobileMcpVersion?: string;
}

export type IosSigningErrorKind =
  | 'licence_agreement'
  | 'no_profiles'
  | 'no_team'
  | 'no_certificate'
  | 'no_account';

export interface IosSimulatorRuntimeInfo {
  name: string;
  version: string;
  isAvailable: boolean;
}

export interface IosPhysicalDeviceInfo {
  name: string;
  udid: string;
  platform?: string;
  marketingName?: string;
  osVersion?: string;
  /** 'paired' when this Mac trusts the device; other values come straight from Xcode. */
  pairingState?: string;
  tunnelState?: string;
  developerMode?: 'enabled' | 'disabled' | 'unknown';
}

export interface IosSigningSummary {
  /** True when Xcode has at least one Apple account signed in. Undefined when the check failed. */
  appleAccountPresent?: boolean;
  lastError?: {
    kind: IosSigningErrorKind;
    /** Plain words plus the fix. */
    message: string;
    seenAt: number;
    logPath: string;
  };
}

/**
 * Non-secret iOS/iPadOS test readiness of a macOS worker, read by the worker in
 * its own logged-in session. Never includes keychain contents or account ids.
 */
export interface WorkerNodeIosAutomationSummary {
  xcodePath: string;
  xcodeVersion?: string;
  xcodeBuild?: string;
  licenceAccepted: boolean;
  runtimes: IosSimulatorRuntimeInfo[];
  devices: IosPhysicalDeviceInfo[];
  signing: IosSigningSummary;
  /** Commands that failed or timed out, so "could not check" is not read as "not installed". */
  problems: string[];
  checkedAt: number;
  /** Xcode present, licence accepted, and an available runtime or a paired physical device. */
  ready: boolean;
}

export type HostReadinessStatus = 'ok' | 'problem' | 'note' | 'unknown';

export interface HostReadinessCheck {
  id: 'sleep_on_power' | 'remote_login_access' | 'local_network' | 'tailscale_running' | 'filevault';
  status: HostReadinessStatus;
  /** Plain English. */
  summary: string;
  /** Exact steps or command. */
  fix?: string;
  /** True when the fix needs an administrator password. */
  needsAdmin: boolean;
}

export interface WorkerNodeHostReadiness {
  checks: HostReadinessCheck[];
  checkedAt: number;
}

export interface WorkerNodeFileTransferRoot {
  id: string;
  label: string;
  path: string;
  read: boolean;
  write: boolean;
  approvalRequired?: boolean;
}

/** One GitHub Copilot account's sign-in on a worker. Never a path or a credential. */
export interface WorkerNodeCopilotSignIn {
  /** `legacy` is Copilot's own default sign-in. */
  profileId: string;
  /** Copilot reports no end date, so there is no `expiring` or `expired`. `unknown` when the check could not read it. */
  state: 'signed-in' | 'signed-out' | 'unknown';
}

/** One Claude Code or Codex account's sign-in on a worker. Never a path or a credential. */
export interface WorkerNodeSignIn {
  provider: 'claude' | 'codex';
  /** `legacy` is the tool's own default sign-in (`claude auth login`, `codex login`). */
  profileId: string;
  /**
   * `signed-out` is a sign-in that is missing. `expiring` is still usable but ends soon, and `expired` has ended.
   * `unknown` when the check could not read it (a timeout, an unexpected answer, a non-subscription sign-in).
   */
  state: 'signed-in' | 'signed-out' | 'expired' | 'expiring' | 'unknown';
  /** Claude only: the address it is signed in as, when Claude reports one. */
  identity?: string;
  /** Epoch ms of the latest the sign-in lasts, for a tool that exposes one (Claude does; Codex doesn't). */
  expiresAt?: number;
}

export interface WorkerNodeFileTransferSummary {
  enabled: boolean;
  maxFileBytes: number;
  roots: WorkerNodeFileTransferRoot[];
}

export interface WorkerNodeCapabilities {
  workerAgent?: WorkerAgentBuildSummary;
  platform: NodePlatform;
  arch: string;
  cpuCores: number;
  totalMemoryMB: number;
  availableMemoryMB: number;
  /** Cores in use on average since the worker's previous report. Absent from a first report and from older workers. */
  busyCores?: number;
  /** Worker time in ms, for identifying distinct processor reports on this connection. */
  processorSampleAt?: number;
  /** Expected time between reports. Older workers omit both timing fields. */
  heartbeatIntervalMs?: number;
  gpuName?: string;
  gpuMemoryMB?: number;
  supportedClis: CanonicalCliType[];
  /** Selected supported OpenCode generation; absent on older workers. */
  openCodeMajor?: 1 | 2;
  /**
   * 1 = `instance.spawn` honours `claudeSpawnPolicy` (machine session, context
   * ceiling, turn/budget caps, read-only review); 2 adds session classification,
   * new Claude options and execution-node output cap support. Absent on older workers, which
   * would silently drop it, so policy-bearing Claude is refused there.
   */
  claudeSpawnPolicy?: 1 | 2;
  /** Execution-node CLI versions, never the coordinator's versions. */
  cliVersions?: Partial<Record<CanonicalCliType, string>>;
  instanceModelChange?: 1;
  keepAwake?: 1;
  stallProcessSampling?: 1;
  /** 1 = preserves semantic Codex ownership and explicit ephemeral:false. Absent on older workers. */
  codexSpawnMetadata?: 1;
  /** 1 = explicit worker policy enables private owner-bound device login over verified TLS. */
  codexDeviceLogin?: 1;
  /** 1 = explicit worker policy enables the same private device login for a Copilot account. */
  copilotDeviceLogin?: 1;
  /** 1 = explicit worker policy lets this worker mint and hold Claude one-year tokens over verified TLS. */
  claudeToken?: 1;
  /** 1 = explicit worker policy lets this worker hold Copilot and Cursor keys in memory over verified TLS. */
  providerKey?: 1;
  /** 1 = applies the controller-sent `codexHelperLevel` and forwards `session_turn_share` telemetry. Absent on older workers, which drop both. */
  codexHelperPolicy?: 1;
  /** 1 = forwards `session_thread_credits` telemetry (the Codex thread's final credit reading). Absent on older workers, which drop it, so every Codex session is refused there. */
  codexThreadCredits?: 1;
  /** 1 = command-mode (`exec`) Codex applies the skills cap, the checker's catalog omission and the required-skills line. Absent on older workers, which run it uncapped, so non-chat Codex sessions are refused there. */
  codexExecSkillsPolicy?: 1;
  /** 1 = `instance.spawn` honours `queuePushGuard` (builds the Plan Queue push guard on this node). Absent on older workers, which would drop it, so queue sessions are refused there. */
  queuePushGuard?: 1;
  /** 1 = `instance.spawn` honours `linearRun` for Claude (takes Linear's tools away from the session using this node's own Claude configuration). Absent on older workers, which would drop it, so a session that must have no Linear tools is refused there. */
  claudeLinearRun?: 1;
  /** 1 = answers the `queue.*` calls (holds a Plan Queue job's code and returns its changes). Absent on older workers, which Harness never sends a job to. */
  queueJobs?: 1;
  /** Checks the requested revision with fixed steps selected from the project's build files. */
  queueProjectCheck?: 2;
  queueReadOnly?: 1;
  /** 1 = never copies back files a Plan Queue job was sent only to read (a failed check's saved output). Absent on older workers, which are not sent any. */
  queueSendOnlyFiles?: 1;
  /**
   * GitHub Copilot account profiles this node is signed in to.
   *
   * Reported by the node because a Copilot binding is NODE-LOCAL: the
   * controller cannot read another machine's Copilot state. Used only to
   * PREFER a node that already has the resolved account; it never changes
   * which account a workspace resolves to.
   */
  copilotAccountProfileIds?: string[];
  /**
   * Claude Code / Codex account profiles with a home on this node (decision
   * D10). A placement hint only: the worker's spawn-time binding check decides
   * whether the profile is actually signed in there.
   */
  accountProfileIds?: Partial<Record<PooledProvider, string[]>>;
  /**
   * Whether each Claude Code / Codex account is signed in on this node, checked there every 10 minutes, so the
   * Computers page can say so. Absent until the first check finishes, and from older workers. Display only: the
   * spawn-time binding check still decides.
   */
  signIns?: WorkerNodeSignIn[];
  /**
   * Whether each GitHub Copilot account is signed in on this node (the default sign-in, and every profile with a home
   * here), read from the same binding check a Copilot session meets at spawn time. Kept apart from `signIns` so the
   * Computers page and Plan Queue placement, which read that list for Claude and Codex, are unchanged. Absent from
   * older workers and where Copilot is not installed, which Harness reads as "not reported", never as signed out.
   */
  copilotSignIns?: WorkerNodeCopilotSignIn[];
  hasBrowserRuntime: boolean;
  hasBrowserMcp: boolean;
  /** Present when the node reports browser-automation config (newer workers). */
  browserAutomation?: WorkerNodeBrowserAutomationSummary;
  hasExtensionRelay?: boolean;
  extensionRelay?: WorkerNodeExtensionRelaySummary;
  hasAndroidMcp: boolean;
  /** Present when the node can inspect Android SDK/device state (newer workers). */
  androidAutomation?: WorkerNodeAndroidAutomationSummary;
  /** macOS workers only: Xcode, simulator, device and signing readiness. Absent on older workers. */
  iosAutomation?: WorkerNodeIosAutomationSummary;
  /** macOS workers only: unattended-use checks (sleep, Remote Login, Local Network, Tailscale, FileVault). */
  hostReadiness?: WorkerNodeHostReadiness;
  /** Plain-words reason the worker had trouble connecting (for example the macOS Local Network block). */
  connectionNotice?: string;
  hasDocker: boolean;
  maxConcurrentInstances: number;
  /** WS15 — durable-stream protocol version (1 = seq/ack/replay). Absent = legacy worker. */
  streamDurability?: number;
  /** WS15 — worker process epoch; a change means seq counters restarted (cursors invalid). */
  streamEpoch?: number;
  workingDirectories: string[];
  browsableRoots: string[];
  fileTransfer?: WorkerNodeFileTransferSummary;
  discoveredProjects: DiscoveredProject[];
  localModelEndpoints?: WorkerLocalModelCapability[];
  localSttEndpoints?: WorkerLocalSttCapability[];
  /** Latest host resource sample (Windows workers that run the host-health sampler). */
  hostHealth?: WorkerHostHealthSample;
}

export interface WorkerNodeInfo {
  id: string;
  name: string;
  address?: string;
  capabilities: WorkerNodeCapabilities;
  status: 'connecting' | 'connected' | 'degraded' | 'disconnected';
  connectedAt?: number;
  lastHeartbeat?: number;
  activeInstances: number;
  latencyMs?: number;
}

export interface RemoteNodeRosterEntry {
  id: string;
  name: string;
  status: WorkerNodeInfo['status'];
  platform?: NodePlatform;
  arch?: string;
  address: string;
  connected: boolean;
  connectedAt?: number;
  lastHeartbeat?: number;
  lastAuthenticatedAt?: number;
  registeredAt?: number;
  pairingLabel?: string;
  authMethod?: 'pairing_credential' | 'manual_pairing';
  supportedClis: CanonicalCliType[];
  workerAgent?: WorkerAgentBuildSummary;
  hasBrowserRuntime: boolean;
  hasBrowserMcp: boolean;
  browserAutomation?: WorkerNodeBrowserAutomationSummary;
  hasExtensionRelay?: boolean;
  extensionRelay?: WorkerNodeExtensionRelaySummary;
  hasAndroidMcp: boolean;
  androidAutomation?: WorkerNodeAndroidAutomationSummary;
  iosAutomation?: WorkerNodeIosAutomationSummary;
  hostReadiness?: WorkerNodeHostReadiness;
  connectionNotice?: string;
  hasDocker: boolean;
  gpuName?: string;
  gpuMemoryMB?: number;
  activeInstances: number;
  maxConcurrentInstances: number;
  workingDirectories: string[];
  fileTransfer?: WorkerNodeFileTransferSummary;
  latencyMs?: number;
  /**
   * Why a disconnected node probably cannot connect, when the coordinator can
   * tell from its own side (e.g. this computer's Tailscale is off). Absent
   * while connected.
   */
  connectivityHint?: string;
  /**
   * True when this node is a browser computer: it reports browser automation
   * now, or has ever reported it since pairing (sticky until unpaired).
   * Survives disconnection so an offline browser computer can still be
   * recognised.
   */
  browserComputer?: boolean;
  /**
   * Backward-compatible non-secret capability block for existing renderer
   * helpers. It deliberately excludes all identity/session tokens.
   */
  capabilities: WorkerNodeCapabilities;
}

export type RemoteWorkerRepairStatus =
  | 'healthy'
  | 'depaired'
  | 'unreachable'
  | 'unknown';

export interface RemoteWorkerRejectedRegistration {
  nodeId: string;
  nodeName?: string;
  platformHint?: NodePlatform;
  reason: string;
  firstSeenAt: number;
  lastSeenAt: number;
  count: number;
}

export interface RemoteWorkerRepairDiagnostic {
  nodeId: string;
  nodeName: string;
  status: RemoteWorkerRepairStatus;
  liveStatus?: WorkerNodeInfo['status'];
  trustedPlatform?: NodePlatform;
  platformHint?: NodePlatform;
  lastSeenAt?: number;
  lastHeartbeat?: number;
  lastRejectedRegistration?: RemoteWorkerRejectedRegistration;
  coordinatorUrls: string[];
  hasCoordinatorRecoveryToken: boolean;
  recommendedAction:
    | 'none'
    | 'copy_windows_command'
    | 'choose_platform'
    | 'check_connectivity'
    | 'configure_tls'
    | 're_pair';
  availableActions: 'check_service_status'[];
  summary: string;
  /** Latest host checks the node reported (macOS workers), when it has reported any. */
  hostReadiness?: WorkerNodeHostReadiness;
}

export interface RemoteWorkerRepairCommand {
  nodeId: string;
  nodeName: string;
  platform: 'win32';
  expiresAt: number;
  serviceId: string;
  configPath: string;
  primaryCoordinatorUrl: string;
  coordinatorUrls: string[];
  command: string;
  redactedPreview: string;
}

export type ExecutionLocation =
  | { type: 'local' }
  | { type: 'remote'; nodeId: string };

export interface NodePlacementPrefs {
  requiresBrowser?: boolean;
  requiresAndroid?: boolean;
  androidDeviceKind?: 'emulator' | 'physical' | 'any';
  /** Explicit only: the node must report iosAutomation.ready. */
  requiresIos?: boolean;
  requiresGpu?: boolean;
  preferPlatform?: NodePlatform;
  preferNodeId?: string;
  requiresCli?: CanonicalCliType;
  requiresOpenCodeMajor?: 1 | 2;
  requiresWorkingDirectory?: string;
  /** The node must allow this folder, or one that contains it. */
  requiresFolderUnder?: string;
  /** Only these nodes may be chosen. */
  limitToNodeIds?: readonly string[];
  /** The node must report this Claude or Codex account as signed in. */
  requiresSignIn?: { provider: 'claude' | 'codex'; profileId: string };
  /**
   * Prefer a node already signed in to this GitHub Copilot account.
   *
   * A PREFERENCE only. Placement must never change the resolved account to
   * satisfy a node — if the chosen node lacks the binding, the session parks
   * and explains the required sign-in (spec §13).
   */
  prefersCopilotAccountProfileId?: string;
  /** Prefer a node that has this Claude/Codex account profile. A preference, like the Copilot one. */
  prefersAccountProfile?: { provider: PooledProvider; profileId: string };
}

export interface NodeIdentity {
  sessionId: string;
  nodeId: string;
  nodeName: string;
  /** Transport token used for coordinator<->node RPC after registration. */
  transportToken: string;
  /** Backward-compatible alias for transportToken. */
  token: string;
  /** Same-node recovery token used to rotate a stale transport token. */
  recoveryToken?: string;
  /** Trusted platform last reported by an authenticated registration/heartbeat. */
  platform?: NodePlatform;
  platformSeenAt?: number;
  /**
   * Set once the node has reported browser automation (`hasBrowserMcp`) in an
   * authenticated registration/heartbeat, and kept until it is unpaired.
   * Persisted so the coordinator still knows a disconnected node is the
   * browser computer.
   */
  browserCapable?: boolean;
  browserCapableSeenAt?: number;
  issuedAt: number;
  /** Backward-compatible alias for issuedAt. */
  createdAt: number;
  lastSeenAt: number;
  authMethod: 'pairing_credential' | 'manual_pairing';
  pairingLabel?: string;
}

/** The Harness session that asked for a pairing credential (agent-issued pairing). */
export interface PairingCredentialIssuer {
  instanceId: string;
  name: string;
}

export interface RemotePairingCredentialInfo {
  token: string;
  createdAt: number;
  expiresAt: number;
  label?: string;
  /** Absent when James created the credential in Settings. */
  issuedBy?: PairingCredentialIssuer;
}
