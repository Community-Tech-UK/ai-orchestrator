import { BROWSER_EXTENSION_RUNTIME_INCOMPATIBLE } from './browser-worker-agent-skew';

export type BrowserExtensionCommandName =
  | 'codex_device_context'
  | 'codex_device_attest'
  | 'codex_device_fill'
  | 'codex_device_submit'
  | 'codex_device_cancel'
  | 'open_tab'
  | 'claim_tab'
  | 'close_tab'
  | 'navigate'
  | 'http_auth_navigate'
  | 'http_auth_challenge'
  | 'reload'
  | 'click'
  | 'type'
  | 'fill_form'
  | 'select'
  | 'press_key'
  | 'set_viewport'
  | 'set_zoom'
  | 'handle_dialog'
  | 'upload_file'
  | 'download_file'
  | 'snapshot'
  | 'accessibility_snapshot'
  | 'screenshot'
  | 'console_messages'
  | 'network_requests'
  | 'wait_for'
  | 'query_elements'
  | 'read_control'
  | 'probe_one_time_code'
  | 'probe_field_origin'
  | 'secret_protection_review'
  | 'release_secret_observation'
  | 'report_inventory'
  | 'evaluate';

export interface BrowserExtensionCommandTarget {
  profileId?: string;
  targetId?: string;
  tabId?: number;
  windowId?: number;
  /** Install (Chrome profile) owning the tab: only its polls may take the command. */
  extensionInstanceId?: string;
}

export interface BrowserExtensionQueuedCommand {
  id: string;
  command: BrowserExtensionCommandName;
  target?: BrowserExtensionCommandTarget;
  payload?: Record<string, unknown>;
  timeoutMs?: number;
  createdAt: number;
  /** Opaque owner stamped from the authenticated session, never a tool payload. */
  sessionOwner?: string;
}

export type BrowserExtensionCommandQueueKey = string;

export function browserExtensionQueueKeyForNode(nodeId: string): BrowserExtensionCommandQueueKey {
  return `node:${nodeId}`;
}


/** Coordinator-generated UUIDs only: peer strings must never become log content. */
export function isBrowserExtensionCommandId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export interface BrowserExtensionSendCommandRequest {
  queueKey?: BrowserExtensionCommandQueueKey;
  command: BrowserExtensionCommandName;
  target?: BrowserExtensionCommandTarget;
  payload?: Record<string, unknown>;
  timeoutMs?: number;
  executionTimeoutMs?: number;
  /**
   * How long the command may wait in the queue for an extension poller before
   * failing as `browser_extension_command_not_delivered`. Defaults to
   * `timeoutMs`. Set LARGER than `timeoutMs` to ride out a transient extension
   * channel gap (MV3 service-worker suspension recovers via a ≤60s alarm
   * cycle): while undelivered the command has provably not run, so waiting —
   * or retrying after `not_delivered` — is safe even for mutating commands.
   * Once delivered, the command gets its full `timeoutMs` execution window.
   */
  undeliveredWaitMs?: number;
  describeChannelState?: () => BrowserExtensionCommandChannelState;
  /** Main-process only; retained through queue waits and safe redelivery, never serialized. */
  beforeDelivery?: () => void;
  /** Private device flow authority, including the original encrypted connection. Never serialized. */
  authorizeDeviceCommand?: () => boolean;
  /** Main-process audit correlation; called once, before the command can be polled. */
  onQueued?: (commandId: string) => void;
  /** Main-process only; called once, when the extension first acknowledges it has received the command. */
  onReceived?: (receipt: BrowserExtensionCommandReceipt) => void;
  /** Names the install (Chrome profile) each poll that takes the command came from;
   * after a requeue the last call wins. Lets `open_tab` learn the new tab's profile. */
  onDelivered?: (delivery: BrowserExtensionCommandDelivery) => void;
}

export interface BrowserExtensionCommandChannelState {
  active: boolean;
  summary: string;
}

export interface BrowserExtensionQueueSnapshot {
  queueKey: BrowserExtensionCommandQueueKey;
  queuedCount: number;
  inFlightCount: number;
  waitingPollerCount: number;
}

export interface BrowserExtensionPollRequest {
  timeoutMs?: number;
  /** The polling extension install (Chrome profile), when the build reports one. */
  extensionInstanceId?: string;
  /** Remote relay polls wait for the RPC transport to confirm socket handoff. */
  deferHandoffConfirmation?: boolean;
  /** False when this exact authenticated runtime is too old to enforce observation taint. */
  allowBrowserCommands?: boolean;
  /** Distinct fail-closed reason when `allowBrowserCommands` is false. */
  denyBrowserCommandsReason?: string;
  /** True only when this exact authenticated poll can enforce origin-bound credential writes. */
  allowSecureCredentialCommands?: boolean;
  /** True only when this exact authenticated poll proves session-claim support. */
  allowSessionClaims?: boolean;
  /** This exact poll's runtime refuses a tab another session holds before acknowledging receipt. */
  receiptConfirmsTabHold?: boolean;
  /** Exact poll runtime supports the private document-bound device flow. */
  allowDeviceLoginCommands?: boolean;
  /** Trusted closure bound to the actual incoming poll socket, never peer metadata. */
  confidentialTransport?: () => boolean;
}

export interface BrowserExtensionCommandResult {
  queueKey?: BrowserExtensionCommandQueueKey;
  commandId: string;
  ok: boolean;
  result?: unknown;
  error?: string;
  /** Whether the extension's claim step gave the tab to the command's session; absent when unknown (an older extension or relay). */
  sessionClaimed?: boolean;
}

export interface PendingCommand {
  queueKey: BrowserExtensionCommandQueueKey;
  command: BrowserExtensionQueuedCommand;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timeout: NodeJS.Timeout;
  /** Full execution window granted once a poller picks the command up. */
  executionWindowMs: number;
  /** Absolute limit for safe delivery/re-delivery before extension execution. */
  undeliveredDeadlineAt: number;
  /** Set when a poller takes the command; undefined while still queued. */
  dequeuedAt?: number;
  /** The install (Chrome profile) whose poll took the command, when it reported one. */
  deliveredToInstanceId?: string;
  /** Set when the extension acknowledges receiving the command. */
  receivedAt?: number;
  /** Counts coordinator dispatches, including handoffs proven unsent. Not executions. */
  deliveryAttempt: number;
  /** Increases with each command the store sends; orders the delivery-health history. */
  sentOrder: number;
  describeChannelState?: () => BrowserExtensionCommandChannelState;
  beforeDelivery?: () => void;
  authorizeDeviceCommand?: () => boolean;
  confidentialTransport?: () => boolean;
  /** Set from the poll that took the command: its receipt means no other session held the tab. */
  receiptConfirmsTabHold?: boolean;
  onDelivered?: (delivery: BrowserExtensionCommandDelivery) => void;
  onReceived?: (receipt: BrowserExtensionCommandReceipt) => void;
}

/** What the extension's acknowledgement of a command proves. */
export interface BrowserExtensionCommandReceipt {
  /** No other session held the target tab when the command arrived. */
  holdChecked: boolean;
}

/** Which extension install (Chrome profile) a poll handed a command to. */
export interface BrowserExtensionCommandDelivery {
  extensionInstanceId?: string;
}

export interface CommandPoller {
  /** The polling extension install; absent for builds before instance ids. */
  extensionInstanceId?: string;
  deferHandoffConfirmation: boolean;
  allowBrowserCommands: boolean;
  denyBrowserCommandsReason?: string;
  allowSecureCredentialCommands: boolean;
  allowSessionClaims: boolean;
  receiptConfirmsTabHold: boolean;
  allowDeviceLoginCommands: boolean;
  confidentialTransport?: () => boolean;
  resolve: (command: BrowserExtensionQueuedCommand | null) => void;
}

/**
 * A command bound to one extension install (it targets that profile's tab)
 * may only go to a poll from that install. Unbound commands go to any poll.
 */
export function pollerServesCommandInstance(
  poller: Pick<CommandPoller, 'extensionInstanceId'>,
  command: BrowserExtensionQueuedCommand,
): boolean {
  const wanted = command.target?.extensionInstanceId;
  return !wanted || poller.extensionInstanceId === wanted;
}

export function isOriginBoundCredentialCommand(command: BrowserExtensionQueuedCommand): boolean {
  // http_auth_navigate always carries a vault credential (username + password
  // staged for Chrome's HTTP auth prompt), so it needs the same secure-runtime
  // poller capability as an origin-bound credential write.
  if (command.command === 'http_auth_navigate') {
    return true;
  }
  if (command.command !== 'type') {
    return false;
  }
  const credentialOrigin = command.payload?.['credentialOrigin'];
  return typeof credentialOrigin === 'string';
}

export function isDeviceLoginCommand(command: BrowserExtensionCommandName): boolean {
  return command === 'codex_device_context' || command === 'codex_device_attest'
    || command === 'codex_device_fill' || command === 'codex_device_submit'
    || command === 'codex_device_cancel';
}

/** Whether this exact poll's runtime can safely run the command. */
export function pollerCanDeliver(poller: CommandPoller, command: BrowserExtensionQueuedCommand): boolean {
  if (!poller.allowBrowserCommands) {
    return false;
  }
  if ((command.sessionOwner || command.command === 'claim_tab') && !poller.allowSessionClaims) return false;
  if (isDeviceLoginCommand(command.command)) {
    return poller.allowDeviceLoginCommands && poller.deferHandoffConfirmation
      && hasSynchronousAuthority(poller.confidentialTransport);
  }
  return !isOriginBoundCredentialCommand(command) || poller.allowSecureCredentialCommands;
}

/** Why a poll that `pollerCanDeliver` turned down cannot take the command. */
export function pollerRefusalReason(poller: CommandPoller, command: BrowserExtensionQueuedCommand): string {
  if (isDeviceLoginCommand(command.command)) return 'codex_device_delivery_rejected';
  if (!poller.allowBrowserCommands) {
    return poller.denyBrowserCommandsReason ?? BROWSER_EXTENSION_RUNTIME_INCOMPATIBLE;
  }
  if ((command.sessionOwner || command.command === 'claim_tab') && !poller.allowSessionClaims) {
    return 'browser_extension_session_claims_unavailable: Update the Harness Browser Gateway extension before using session-owned tabs.';
  }
  return 'shared_tab_secure_credential_fill_unavailable';
}

/** A main-process test hook must never be able to disturb command bookkeeping. */
export function runReceivedHook(
  hook: ((receipt: BrowserExtensionCommandReceipt) => void) | undefined,
  receipt: BrowserExtensionCommandReceipt,
): void {
  try { hook?.(receipt); } catch { /* the hook only observes */ }
}

/** An asynchronous or throwing check cannot authorize a synchronous socket write. */
export function hasSynchronousAuthority(check: (() => boolean) | undefined): boolean {
  try {
    const result: unknown = check?.();
    if (result instanceof Promise) void result.catch(() => undefined);
    return result === true;
  } catch {
    return false;
  }
}

export function formatDeliveredCommandTimeout(
  channelState: BrowserExtensionCommandChannelState | undefined,
): string {
  if (!channelState) {
    return 'browser_extension_command_timeout';
  }
  if (!channelState.active) {
    return `browser_extension_channel_down (${channelState.summary})`;
  }
  return `browser_extension_command_timeout (channel active - command not answered; ${channelState.summary})`;
}

