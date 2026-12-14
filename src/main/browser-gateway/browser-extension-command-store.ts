import { getWorkAdmission } from '../work-admission/work-admission';
import { randomUUID } from 'node:crypto';
import { getLogger } from '../logging/logger';
import {
  formatDeliveredCommandTimeout, isOriginBoundCredentialCommand, isBrowserExtensionCommandId,
  isDeviceLoginCommand, hasSynchronousAuthority, runReceivedHook,
  type CommandPoller, type PendingCommand, type BrowserExtensionSendCommandRequest,
  type BrowserExtensionCommandQueueKey, type BrowserExtensionQueuedCommand,
  type BrowserExtensionQueueSnapshot, type BrowserExtensionPollRequest, type BrowserExtensionCommandResult,
} from './browser-extension-command-delivery';
import {
  BROWSER_EXTENSION_RUNTIME_INCOMPATIBLE,
  type BrowserDeliveryHealth,
  type BrowserPreDeliveryCapability,
} from './browser-worker-agent-skew';
import { BrowserExtensionDeliveryHealthTracker, BrowserExtensionPreDeliveryTracker } from './browser-extension-delivery-health';
import { ExtensionInstancePollTracker, selectNextCommandDispatch } from './browser-extension-instance-routing';
// Type-only in the other direction, so this is not a runtime cycle.
import { isDeliveredCommandTimeout } from './browser-extension-command-failures';
import { stampSecretObservationProtection } from './browser-secret-observation-stamp';
import { currentBrowserSessionOwner } from './browser-session-context';
import {
  SecretObservationTracker,
  type BrowserExtensionSecretObservationState,
} from './browser-extension-secret-observation-state';

const logger = getLogger('BrowserExtensionCommandStore');

/**
 * Undelivered-wait budget that survives one extension channel gap. Chrome may
 * suspend the MV3 service worker (or the native host may drop) between polls;
 * the extension's own recovery alarm re-starts polling within ≤60s, plus poll
 * dispatch latency. Waiting 90s while a command is provably still queued turns
 * "browser_extension_command_timeout after 30s, twice, then it works" into a
 * single slower-but-successful call.
 */
export const BROWSER_EXTENSION_CHANNEL_RECOVERY_WAIT_MS = 90_000;

/**
 * How long a delivered command may go without a receipt ack before we conclude
 * the handoff failed (coordinator → relay → native host → extension). The hop
 * normally completes in well under a second; 15s tolerates a heavily loaded
 * coordinator without letting a genuinely lost handoff burn the whole
 * execution window. Only enforced on queues that have demonstrated receipt
 * support (self-calibrating — no version negotiation needed).
 */
export const BROWSER_EXTENSION_RECEIPT_WINDOW_MS = 15_000;

export { browserExtensionQueueKeyForNode } from './browser-extension-command-delivery';

export type {
  BrowserExtensionCommandName, BrowserExtensionCommandTarget, BrowserExtensionQueuedCommand,
  BrowserExtensionCommandQueueKey, BrowserExtensionSendCommandRequest, BrowserExtensionCommandChannelState,
  BrowserExtensionQueueSnapshot, BrowserExtensionPollRequest, BrowserExtensionCommandResult,
} from './browser-extension-command-delivery';

export class BrowserExtensionCommandStore {
  private static instance: BrowserExtensionCommandStore | null = null;
  private readonly queues = new Map<BrowserExtensionCommandQueueKey, BrowserExtensionQueuedCommand[]>();
  private readonly pending = new Map<string, PendingCommand>();
  /**
   * Queues whose extension has ever sent a receipt ack. Receipt enforcement is
   * only applied to these — an older extension build that never acks must not
   * have every command rejected as receipt-missing.
   */
  private readonly receiptCapableQueues = new Set<BrowserExtensionCommandQueueKey>();
  private readonly pollers = new Map<BrowserExtensionCommandQueueKey, CommandPoller[]>();
  private readonly instancePolls = new ExtensionInstancePollTracker();
  /** One remote command per queue may wait for its poll response socket handoff. */
  private readonly handoffPending = new Map<BrowserExtensionCommandQueueKey, string>();
  private readonly preDelivery =
    new BrowserExtensionPreDeliveryTracker<BrowserExtensionCommandQueueKey>();
  private readonly secretObservation = new SecretObservationTracker();
  /** Answered/unanswered history for commands that WERE delivered. */
  private readonly deliveryHealth =
    new BrowserExtensionDeliveryHealthTracker<BrowserExtensionCommandQueueKey>();

  static getInstance(): BrowserExtensionCommandStore {
    if (!this.instance) {
      this.instance = new BrowserExtensionCommandStore();
    }
    return this.instance;
  }

  static _resetForTesting(): void {
    this.instance = null;
  }

  sendCommand(request: BrowserExtensionSendCommandRequest): Promise<unknown> {
    if (getWorkAdmission().isInMaintenance()) return Promise.reject(new Error('Harness is updating. Try again after it restarts.'));
    const queueKey = request.queueKey ?? 'local';
    if (isDeviceLoginCommand(request.command) && (
      !queueKey.startsWith('node:') || !request.target?.extensionInstanceId
      || !Number.isSafeInteger(request.target.tabId) || request.target.tabId! < 0
      || !hasSynchronousAuthority(request.authorizeDeviceCommand)
    )) return Promise.reject(new Error('codex_device_delivery_rejected'));
    const timeoutMs = request.timeoutMs ?? 30_000;
    const executionTimeoutMs = request.executionTimeoutMs ?? timeoutMs;
    const undeliveredWaitMs = request.undeliveredWaitMs ?? timeoutMs;
    // Every command carries the operator's protection setting, whichever
    // caller sent it. The extension applies it before running anything, so an
    // open_tab or inventory refresh clears stale taints as well as a read does.
    const payload = stampSecretObservationProtection(request.payload);
    const sessionOwner = currentBrowserSessionOwner();
    const command: BrowserExtensionQueuedCommand = {
      id: randomUUID(),
      command: request.command,
      ...(request.target ? { target: request.target } : {}),
      ...(payload ? { payload } : {}),
      ...(Number.isFinite(executionTimeoutMs) && executionTimeoutMs > 0
        ? { timeoutMs: Math.floor(executionTimeoutMs) }
        : {}),
      createdAt: Date.now(),
      ...(sessionOwner ? { sessionOwner } : {}),
    };
    if (command.command === 'report_inventory') this.secretObservation.expectReport(command.id, queueKey);
    return new Promise<unknown>((resolve, reject) => {
      request.onQueued?.(command.id);
      // Phase 1: wait for delivery. If no poller takes the command within the
      // undelivered budget, it is removed from the queue BEFORE rejecting, so a
      // `not_delivered` failure guarantees the command never ran — callers may
      // retry it safely, even mutations.
      const timeout = this.createUndeliveredTimeout(
        queueKey,
        command.id,
        reject,
        undeliveredWaitMs,
      );
      this.pending.set(command.id, {
        queueKey,
        command,
        resolve,
        reject,
        timeout,
        executionWindowMs: timeoutMs,
        undeliveredDeadlineAt: command.createdAt + undeliveredWaitMs,
        deliveryAttempt: 0,
        describeChannelState: request.describeChannelState,
        beforeDelivery: request.beforeDelivery,
        authorizeDeviceCommand: request.authorizeDeviceCommand,
        onDelivered: request.onDelivered, onReceived: request.onReceived,
      });
      logger.info('Browser command queued', {
        queueKey, commandId: command.id, command: command.command,
        createdAt: command.createdAt, undeliveredDeadlineAt: command.createdAt + undeliveredWaitMs,
      });
      this.enqueue(queueKey, command);
    });
  }

  pollCommand(request?: BrowserExtensionPollRequest): Promise<BrowserExtensionQueuedCommand | null>;
  pollCommand(
    queueKey: BrowserExtensionCommandQueueKey,
    request?: BrowserExtensionPollRequest,
  ): Promise<BrowserExtensionQueuedCommand | null>;
  pollCommand(
    queueKeyOrRequest: BrowserExtensionCommandQueueKey | BrowserExtensionPollRequest = 'local',
    maybeRequest: BrowserExtensionPollRequest = {},
  ): Promise<BrowserExtensionQueuedCommand | null> {
    const queueKey = typeof queueKeyOrRequest === 'string' ? queueKeyOrRequest : 'local';
    const request = typeof queueKeyOrRequest === 'string' ? maybeRequest : queueKeyOrRequest;
    const timeoutMs = Math.max(0, Math.min(request.timeoutMs ?? 1_000, 25_000));
    if (request.extensionInstanceId) {
      this.instancePolls.record(queueKey, request.extensionInstanceId, request.allowBrowserCommands ?? true);
    }
    return new Promise<BrowserExtensionQueuedCommand | null>((resolve) => {
      const poller: CommandPoller = {
        ...(request.extensionInstanceId ? { extensionInstanceId: request.extensionInstanceId } : {}),
        deferHandoffConfirmation: request.deferHandoffConfirmation ?? false,
        allowBrowserCommands: request.allowBrowserCommands ?? true,
        ...(request.denyBrowserCommandsReason
          ? { denyBrowserCommandsReason: request.denyBrowserCommandsReason }
          : {}),
        allowSecureCredentialCommands: request.allowSecureCredentialCommands ?? false,
        allowSessionClaims: request.allowSessionClaims ?? false,
        receiptConfirmsTabHold: request.receiptConfirmsTabHold ?? false,
        allowDeviceLoginCommands: request.allowDeviceLoginCommands ?? false,
        confidentialTransport: request.confidentialTransport,
        resolve: (command) => {
          clearTimeout(timeout);
          resolve(command);
        },
      };
      const timeout = setTimeout(() => {
        const pollers = this.pollersFor(queueKey);
        const index = pollers.indexOf(poller);
        if (index >= 0) {
          pollers.splice(index, 1);
        }
        resolve(null);
      }, timeoutMs);
      this.pollersFor(queueKey).push(poller);
      this.dispatchQueuedCommands(queueKey);
    });
  }

  /** Withdraw locally; a command already sent to Chrome remains an ambiguous delivery. */
  cancelCommand(queueKey: BrowserExtensionCommandQueueKey, commandId: string): boolean {
    const pending = this.pending.get(commandId);
    if (!pending || pending.queueKey !== queueKey) return false;
    this.forgetPending(commandId);
    clearTimeout(pending.timeout);
    this.removeQueuedCommand(queueKey, commandId);
    if (this.handoffPending.get(queueKey) === commandId) this.handoffPending.delete(queueKey);
    pending.reject(new Error(isDeviceLoginCommand(pending.command.command)
      ? 'codex_device_delivery_rejected' : 'browser_extension_command_cancelled'));
    this.dispatchQueuedCommands(queueKey);
    return true;
  }

  /** Recheck after the poll promise settles, immediately before the socket write. */
  validateCommandHandoff(queueKey: BrowserExtensionCommandQueueKey, commandId: string): boolean {
    const valid = this.validateDelivery(queueKey, commandId);
    if (!valid) {
      if (this.handoffPending.get(queueKey) === commandId) this.handoffPending.delete(queueKey);
      this.dispatchQueuedCommands(queueKey);
    }
    return valid;
  }

  private validateDelivery(queueKey: BrowserExtensionCommandQueueKey, commandId: string): boolean {
    const pending = this.pending.get(commandId);
    if (!pending || pending.queueKey !== queueKey) {
      this.removeQueuedCommand(queueKey, commandId);
      return false;
    }
    try {
      pending.beforeDelivery?.();
      if (isDeviceLoginCommand(pending.command.command) && (
        !hasSynchronousAuthority(pending.authorizeDeviceCommand)
        || !hasSynchronousAuthority(pending.confidentialTransport)
      )) throw new Error('codex_device_delivery_rejected');
      return true;
    } catch {
      // The callback may carry sensitive context. Only this fixed code escapes.
      this.forgetPending(commandId);
      clearTimeout(pending.timeout);
      this.removeQueuedCommand(queueKey, commandId);
      if (this.handoffPending.get(queueKey) === commandId) this.handoffPending.delete(queueKey);
      const code = isDeviceLoginCommand(pending.command.command)
        ? 'codex_device_delivery_rejected' : 'credential_delivery_rejected';
      pending.reject(Object.assign(new Error(code), { code }));
      return false;
    }
  }

  confirmCommandHandoff(
    queueKey: BrowserExtensionCommandQueueKey,
    commandId: string,
  ): boolean {
    if (this.handoffPending.get(queueKey) !== commandId) {
      return false;
    }
    this.handoffPending.delete(queueKey);
    logger.info('Browser command handoff confirmed', { queueKey, commandId });
    this.dispatchQueuedCommands(queueKey);
    return true;
  }

  resolveCommand(result: BrowserExtensionCommandResult): void {
    const resultQueueKey = result.queueKey ?? 'local';
    // Before the `pending` check: a late report_inventory reply still counts (LT-617).
    if (result.ok) this.secretObservation.recordReport(result.commandId, resultQueueKey, result.result);
    const pending = this.pending.get(result.commandId);
    // Unknown result IDs arrive from outside this process. Only log the UUID
    // form we generate; never turn an arbitrary peer string into log content.
    if (pending || isBrowserExtensionCommandId(result.commandId)) {
      logger.info('Browser command result', {
        queueKey: resultQueueKey, commandId: result.commandId, ok: result.ok,
        accepted: Boolean(pending && pending.queueKey === resultQueueKey),
        deliveryAttempt: pending?.deliveryAttempt,
      });
    }
    if (!pending) {
      return;
    }
    if (resultQueueKey !== pending.queueKey) {
      throw new Error('browser_extension_command_queue_mismatch');
    }
    this.forgetPending(result.commandId);
    clearTimeout(pending.timeout);
    // Answered, not succeeded. A command the extension RAN and rejected — a
    // missing selector, a refused action — proves the execution path is alive
    // just as well as one that worked, so honest errors must not be classed as
    // unanswered.
    //
    // Its own watchdog firing is the exception, and it is the important one.
    // `runCommandWithWatchdog` in the extension replies with a bare
    // `browser_extension_command_timeout` when a command blows its budget, so
    // the reply arrives, resolveCommand runs, and the coordinator's own
    // armExecutionTimeout never fires. Treating that as "answered" made
    // commands_unanswered unreachable in practice: on windows-pc 2026-09-21
    // every single failure arrived this way, and health stayed green through a
    // 9h outage. A channel that only ever returns timeouts is not executing
    // anything, which is exactly what the state is for.
    const answered = result.ok || !isDeliveredCommandTimeout(result.error ?? '');
    this.deliveryHealth.record(pending.queueKey, {
      answered,
      at: Date.now(),
      ...(answered ? {} : { reason: (result.error || 'browser_extension_command_timeout').slice(0, 120) }),
    }, pending.deliveredToInstanceId);
    if (result.ok) {
      pending.resolve(result.result); // secretObservation recorded above.
      return;
    }
    pending.reject(new Error(result.error || 'browser_extension_command_failed'));
  }

  /** Last protection state the extension on this queue reported, if any. */
  describeSecretObservation(
    queueKey: BrowserExtensionCommandQueueKey,
  ): BrowserExtensionSecretObservationState | undefined {
    return this.secretObservation.get(queueKey);
  }

  /**
   * Return a command to its queue when the coordinator knows the poll RPC
   * response never reached an open node socket. This transition is safe only
   * before an extension receipt; all other delivered states are ambiguous and
   * must never be replayed.
   */
  requeueUndeliveredCommand(
    queueKey: BrowserExtensionCommandQueueKey,
    commandId: string,
  ): boolean {
    const pending = this.pending.get(commandId);
    if (
      !pending
      || pending.queueKey !== queueKey
      || pending.dequeuedAt === undefined
      || pending.receivedAt !== undefined
    ) {
      logger.info('Browser command requeue refused', {
        queueKey, commandId, reason: pending?.receivedAt !== undefined ? 'receipt_received' : 'not_delivered_on_queue',
      });
      return false;
    }

    clearTimeout(pending.timeout);
    pending.dequeuedAt = undefined;
    if (this.handoffPending.get(queueKey) === commandId) {
      this.handoffPending.delete(queueKey);
    }
    const remainingMs = pending.undeliveredDeadlineAt - Date.now();
    if (remainingMs <= 0) {
      this.forgetPending(commandId);
      this.removeQueuedCommand(queueKey, commandId);
      pending.reject(new Error('browser_extension_command_not_delivered'));
      logger.info('Browser command requeue refused', { queueKey, commandId, reason: 'delivery_deadline_expired' });
      this.dispatchQueuedCommands(queueKey);
      return false;
    }

    pending.timeout = this.createUndeliveredTimeout(
      queueKey,
      commandId,
      pending.reject,
      remainingMs,
    );
    const queue = this.queueFor(queueKey);
    queue.unshift(pending.command);
    logger.info('Browser command requeued at FIFO head', {
      queueKey, commandId, queuePosition: queue.indexOf(pending.command), queuedCount: queue.length,
      nextCommandId: queue[1]?.id, undeliveredDeadlineAt: pending.undeliveredDeadlineAt, remainingMs,
      deliveryAttempt: pending.deliveryAttempt,
    });
    this.dispatchQueuedCommands(queueKey);
    return true;
  }

  describePreDeliveryCapability(
    queueKey: BrowserExtensionCommandQueueKey,
  ): BrowserPreDeliveryCapability {
    return this.preDelivery.describe(queueKey);
  }

  /** Installs (Chrome profiles) that polled this queue recently; empty for pre-id builds. With `commandReady`,
   * only those that can take a browser command: a capable poll, or one running a command (it polls after). */
  listRecentExtensionInstances(queueKey: BrowserExtensionCommandQueueKey, commandReady = false): string[] {
    const busy = commandReady ? [...this.pending.values()].filter((p) => p.queueKey === queueKey) : [];
    return [...new Set([...this.instancePolls.listRecent(queueKey, commandReady),
      ...busy.map((p) => p.deliveredToInstanceId).filter((id): id is string => Boolean(id))])];
  }

  listActiveQueueKeys(): BrowserExtensionCommandQueueKey[] {
    const keys = new Set<BrowserExtensionCommandQueueKey>();
    for (const key of this.queues.keys()) {
      keys.add(key);
    }
    for (const key of this.pollers.keys()) {
      keys.add(key);
    }
    for (const pending of this.pending.values()) {
      keys.add(pending.queueKey);
    }
    return [...keys];
  }

  /** Point-in-time channel load for health/pre-flight reporting. */
  describeQueue(queueKey: BrowserExtensionCommandQueueKey): BrowserExtensionQueueSnapshot {
    let inFlightCount = 0;
    for (const pending of this.pending.values()) {
      if (pending.queueKey === queueKey && pending.dequeuedAt !== undefined) {
        inFlightCount += 1;
      }
    }
    return {
      queueKey,
      queuedCount: this.queues.get(queueKey)?.length ?? 0,
      inFlightCount,
      waitingPollerCount: this.pollers.get(queueKey)?.length ?? 0,
    };
  }

  rejectQueue(queueKey: BrowserExtensionCommandQueueKey, reason: string): void {
    this.queues.delete(queueKey);
    this.handoffPending.delete(queueKey);
    this.preDelivery.clear(queueKey);
    // The channel that reconnects is a new one; its predecessor's unanswered
    // commands say nothing about whether it can execute.
    this.deliveryHealth.clear(queueKey);
    // A rejected queue usually means the node disconnected. The channel that
    // reconnects may be a different extension build, so receipt capability
    // must be re-proven rather than assumed.
    this.receiptCapableQueues.delete(queueKey);
    this.instancePolls.forget(queueKey);
    const pollers = this.pollers.get(queueKey);
    if (pollers) {
      this.pollers.delete(queueKey);
      for (const poller of pollers) {
        poller.resolve(null);
      }
    }
    for (const [commandId, pending] of this.pending.entries()) {
      if (pending.queueKey !== queueKey) {
        continue;
      }
      this.forgetPending(commandId);
      clearTimeout(pending.timeout);
      pending.reject(new Error(reason));
    }
  }

  private enqueue(
    queueKey: BrowserExtensionCommandQueueKey,
    command: BrowserExtensionQueuedCommand,
  ): void {
    this.queueFor(queueKey).push(command);
    this.dispatchQueuedCommands(queueKey);
  }

  private dispatchQueuedCommands(queueKey: BrowserExtensionCommandQueueKey): void {
    if (this.handoffPending.has(queueKey)) {
      return;
    }
    const queue = this.queueFor(queueKey);
    const pollers = this.pollersFor(queueKey);
    // One hand-out (or refusal) per pass, then rescan from the head:
    // validateDelivery may remove queue entries, so positions are not stable.
    while (queue.length > 0 && pollers.length > 0) {
      const next = selectNextCommandDispatch(
        queue,
        pollers,
        (poller, command) => this.pollerCanDeliver(poller, command),
        (poller, command) => Boolean(command.target?.extensionInstanceId)
          || !this.instancePolls.hasRecentCapableOther(queueKey, poller.extensionInstanceId),
      );
      if (!next) {
        // Nothing servable: bound to a profile with no poll waiting, or held for a working profile.
        return;
      }
      const { command, pollerIndex, capable } = next;
      if (capable) {
        const pending = this.pending.get(command.id);
        if (pending) {
          pending.confidentialTransport = pollers[pollerIndex]!.confidentialTransport;
          pending.receiptConfirmsTabHold = pollers[pollerIndex]!.receiptConfirmsTabHold;
        }
        if (!this.validateDelivery(queueKey, command.id)) {
          continue;
        }
        const poller = pollers.splice(pollerIndex, 1)[0]!;
        queue.splice(queue.indexOf(command), 1);
        this.markDelivered(command.id, poller.extensionInstanceId);
        if (poller.deferHandoffConfirmation) {
          this.handoffPending.set(queueKey, command.id);
        }
        poller.resolve(command);
        if (this.handoffPending.has(queueKey)) {
          return;
        }
        continue;
      }
      const poller = pollers.splice(pollerIndex, 1)[0]!;
      queue.splice(queue.indexOf(command), 1);
      this.rejectBeforeDelivery(
        command.id,
        isDeviceLoginCommand(command.command) ? 'codex_device_delivery_rejected' : !poller.allowBrowserCommands
          ? poller.denyBrowserCommandsReason ?? BROWSER_EXTENSION_RUNTIME_INCOMPATIBLE
          : (command.sessionOwner || command.command === 'claim_tab') && !poller.allowSessionClaims
            ? 'browser_extension_session_claims_unavailable: Update the Harness Browser Gateway extension before using session-owned tabs.'
            : 'shared_tab_secure_credential_fill_unavailable',
      );
      poller.resolve(null);
    }
  }

  private pollerCanDeliver(
    poller: CommandPoller,
    command: BrowserExtensionQueuedCommand,
  ): boolean {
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

  /**
   * Transition a pending command from "queued" to "delivered". On a
   * receipt-capable queue, "delivered" only means the poll RPC left the
   * coordinator — the handoff can still die at the relay, native host, or
   * extension port. A receipt watchdog therefore fires first: no ack within
   * the receipt window means the command almost certainly never reached the
   * extension. Once the receipt arrives (markReceived) the command gets its
   * full execution window, so late deliveries — e.g. after a service-worker
   * recovery — still have their whole budget to run.
   */
  private markDelivered(commandId: string, extensionInstanceId: string | undefined): void {
    const pending = this.pending.get(commandId);
    if (!pending || pending.dequeuedAt !== undefined) {
      return;
    }
    pending.dequeuedAt = Date.now();
    pending.deliveryAttempt += 1;
    pending.deliveredToInstanceId = extensionInstanceId;
    logger.info('Browser command dispatched', {
      queueKey: pending.queueKey, commandId, command: pending.command.command,
      deliveryAttempt: pending.deliveryAttempt, extensionInstanceId,
      createdAt: pending.command.createdAt, undeliveredDeadlineAt: pending.undeliveredDeadlineAt,
    });
    try {
      pending.onDelivered?.(extensionInstanceId ? { extensionInstanceId } : {});
    } catch {
      // Delivery bookkeeping must never break the hand-off itself.
    }
    this.preDelivery.record(pending.queueKey, { delivered: true });
    clearTimeout(pending.timeout);
    // Defensive: today markDelivered always runs synchronously at handoff,
    // before the extension can possibly ack — but if that ordering ever
    // breaks, arming a receipt window after the receipt arrived would leave
    // the command with NO timer at all (the window's early-return on
    // receivedAt would fire with nothing re-armed → permanent hang).
    if (pending.receivedAt !== undefined) {
      this.armExecutionTimeout(pending, commandId);
      return;
    }
    if (this.receiptCapableQueues.has(pending.queueKey)) {
      pending.timeout = setTimeout(() => {
        if (pending.receivedAt !== undefined) {
          return;
        }
        this.forgetPending(commandId);
        this.deliveryHealth.record(pending.queueKey, {
          answered: false,
          at: Date.now(),
          reason: 'browser_extension_command_receipt_missing',
        }, pending.deliveredToInstanceId);
        pending.reject(new Error('browser_extension_command_receipt_missing'));
      }, Math.min(BROWSER_EXTENSION_RECEIPT_WINDOW_MS, pending.executionWindowMs));
      return;
    }
    this.armExecutionTimeout(pending, commandId);
  }

  private rejectBeforeDelivery(commandId: string, reason: string): void {
    const pending = this.pending.get(commandId);
    if (!pending || pending.dequeuedAt !== undefined) {
      return;
    }
    this.forgetPending(commandId);
    clearTimeout(pending.timeout);
    this.preDelivery.record(pending.queueKey, { delivered: false, reason });
    pending.reject(new Error(reason));
  }

  /** Whether this channel (or one Chrome profile on it) answers the commands it accepts. */
  describeDeliveryHealth(queueKey: BrowserExtensionCommandQueueKey, extensionInstanceId?: string): BrowserDeliveryHealth {
    return this.deliveryHealth.describe(queueKey, extensionInstanceId);
  }

  clearDeliveryHealth(queueKey: BrowserExtensionCommandQueueKey): void {
    this.deliveryHealth.clear(queueKey);
  }

  /**
   * The extension acknowledged receiving a command. Registers the queue as
   * receipt-capable and upgrades the pending command's watchdog to the full
   * execution window. Capability is only learned from a receipt matching a
   * LIVE pending command on the same queue: a stale receipt straggling in
   * after rejectQueue() (node disconnect) belongs to the PREVIOUS channel,
   * and letting it re-register capability would falsely receipt-enforce a
   * reconnected channel that may run an older, receipt-less extension.
   */
  markReceived(queueKey: BrowserExtensionCommandQueueKey, commandId: string): void {
    const pending = this.pending.get(commandId);
    if (pending || isBrowserExtensionCommandId(commandId)) {
      logger.info('Browser command received', {
        queueKey, commandId, deliveryAttempt: pending?.deliveryAttempt,
        accepted: Boolean(pending && pending.queueKey === queueKey && pending.receivedAt === undefined),
      });
    }
    if (!pending || pending.queueKey !== queueKey) {
      return;
    }
    this.receiptCapableQueues.add(queueKey);
    if (pending.receivedAt !== undefined) {
      return;
    }
    pending.receivedAt = Date.now();
    // A delayed receipt of an earlier dispatch cancels its requeued copy.
    if (pending.deliveryAttempt > 0 && pending.dequeuedAt === undefined) {
      pending.dequeuedAt = pending.receivedAt;
      this.removeQueuedCommand(queueKey, commandId);
    }
    clearTimeout(pending.timeout);
    this.armExecutionTimeout(pending, commandId);
    runReceivedHook(pending.onReceived, { holdChecked: pending.receiptConfirmsTabHold === true });
  }

  private armExecutionTimeout(pending: PendingCommand, commandId: string): void {
    pending.timeout = setTimeout(() => {
      this.forgetPending(commandId);
      this.deliveryHealth.record(pending.queueKey, {
        answered: false,
        at: Date.now(),
        reason: 'browser_extension_command_timeout',
      }, pending.deliveredToInstanceId);
      pending.reject(new Error(formatDeliveredCommandTimeout(pending.describeChannelState?.())));
    }, pending.executionWindowMs);
  }

  private createUndeliveredTimeout(
    queueKey: BrowserExtensionCommandQueueKey,
    commandId: string,
    reject: (error: Error) => void,
    delayMs: number,
  ): NodeJS.Timeout {
    return setTimeout(() => {
      this.forgetPending(commandId);
      this.removeQueuedCommand(queueKey, commandId);
      reject(new Error('browser_extension_command_not_delivered'));
    }, delayMs);
  }

  private forgetPending(commandId: string): void {
    const command = this.pending.get(commandId)?.command;
    if (command && isDeviceLoginCommand(command.command) && command.payload) delete command.payload['code'];
    this.pending.delete(commandId);
  }

  private removeQueuedCommand(
    queueKey: BrowserExtensionCommandQueueKey,
    commandId: string,
  ): void {
    const queue = this.queues.get(queueKey);
    if (!queue) {
      return;
    }
    const index = queue.findIndex((command) => command.id === commandId);
    if (index >= 0) {
      queue.splice(index, 1);
    }
    if (queue.length === 0) {
      this.queues.delete(queueKey);
    }
  }

  private queueFor(queueKey: BrowserExtensionCommandQueueKey): BrowserExtensionQueuedCommand[] {
    let queue = this.queues.get(queueKey);
    if (!queue) {
      queue = [];
      this.queues.set(queueKey, queue);
    }
    return queue;
  }

  private pollersFor(queueKey: BrowserExtensionCommandQueueKey): CommandPoller[] {
    let pollers = this.pollers.get(queueKey);
    if (!pollers) {
      pollers = [];
      this.pollers.set(queueKey, pollers);
    }
    return pollers;
  }
}

export function getBrowserExtensionCommandStore(): BrowserExtensionCommandStore {
  return BrowserExtensionCommandStore.getInstance();
}
