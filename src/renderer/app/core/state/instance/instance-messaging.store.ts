/**
 * Instance Messaging Store - Manages message queue and sending
 *
 * Handles message queuing when instance is busy and message sending.
 */
import { effect, Injectable, inject } from '@angular/core';
import { IpcFacadeService, type IpcResponse } from '../../services/ipc';
import { DraftService } from '../../services/draft.service';
import { InstanceStateService } from './instance-state.service';
import { InstanceListStore } from './instance-list.store';
import type { Instance, InstanceStatus, OutputMessage, QueuedMessage } from './instance.types';
import { PauseStore } from '../pause/pause.store';
import { GlobalPauseStore } from '../global-pause/global-pause.store';
import {
  createQueuedMetadata,
  enqueueSteerToQueue,
  enqueueToQueue,
  enqueueToQueueFront,
  inputFilesToAttachments,
  isActiveTurnStatus,
  isQuotaParked,
  isReadyForInputStatus,
  isTerminalStatus,
  ipcTail,
  isTransientQueueStatus,
  pickQueuedMetadata,
  removeQueuedEntry,
  resolveMessageTarget,
  toSteerEntry,
  typedOrigin,
  type SendInputImmediateOptions,
} from './instance-messaging-queue-utils';
import { sendInputWithTimeout } from './instance-messaging-send-utils';
import { getSendInputTimeoutMs } from '../../../../../shared/utils/send-refusal';
import {
  canRestartForTerminalSend,
  getRetryDisposition,
  DEFAULT_SEND_RETRY_DELAY_MS,
} from './messaging-retry-disposition';
import { InstanceStatusReconcilerService } from './instance-status-reconciler.service';
import { QueuePersistenceService } from './queue-persistence.service';
import { createQueuePark } from './instance-queue-park';
import { QueueRetryTimers } from './instance-queue-retry-timers';
import { createReadyInputHandoff } from './instance-ready-input-handoff';
import { createQueueRestartHold } from './instance-queue-restart-hold';
import { presentSendFailure, sendRefusedText } from '../../../../../shared/copy/user-message';

// Retry explicit refusals only; provider compaction has a separate longer budget in
// `messaging-retry-disposition.ts` (LT-652), and a compact outlives this budget. Sized so the
// cumulative wait exceeds one large-context restart (resume failure → replay).
const MAX_QUEUE_RETRIES = 5;
@Injectable({ providedIn: 'root' })
export class InstanceMessagingStore {
  private stateService = inject(InstanceStateService);
  private ipc = inject(IpcFacadeService);
  private listStore = inject(InstanceListStore);
  private draftService = inject(DraftService);
  private pauseStore = inject(PauseStore);
  private readonly globalPause = inject(GlobalPauseStore);
  private statusReconciler = inject(InstanceStatusReconcilerService);
  private queuePersistence = inject(QueuePersistenceService);
  /** B7 — queues held back after a user-initiated Stop. Signal-backed, so the
   *  composer's parked banner updates without another change-detection trigger. */
  private readonly queuePark = createQueuePark();
  readonly processReadyHandoff = createReadyInputHandoff(
    this.stateService, this.pauseStore, this.globalPause, this.queuePark, this.queuePersistence, this);
  readonly restartHold = createQueueRestartHold(this.stateService, this.globalPause, this.queuePark, this.ipc, this,
    (instanceId, content, detail) => this.addErrorToOutput(instanceId, content, detail));
  private queueWatchdog: ReturnType<typeof setInterval> | null = null;
  private interruptRequests = new Map<string, number>();
  private terminalRestartRequests = new Set<string>();
  /**
   * LT-652 (gate finding 2): at most one pending backoff timer per instance —
   * see `QueueRetryTimers` for why uncoalesced drains fan out.
   */
  private retryTimers = new QueueRetryTimers();
  private static readonly RECENT_INTERRUPT_MS = 5000;
  constructor() {
    effect(() => {
      let total = 0;
      for (const queue of this.stateService.messageQueue().values()) {
        total += queue.length;
      }
      this.pauseStore.queuedTotal.set(total);
    });
    // Watchdog: periodically check for stuck queue items.
    // The primary drain trigger is applyBatchUpdates on idle transitions,
    // but timing/batching edge cases can leave messages stuck. This catches them.
    this.queueWatchdog = setInterval(() => this.drainAllReadyQueues(), 2000);
  }
  /**
   * Process queued messages for all instances that are currently idle,
   * and clear queues for instances that are in terminal states.
   * Acts as a safety net for cases where the primary drain trigger misses.
   */
  private drainAllReadyQueues(): void {
    const queueMap = this.stateService.messageQueue();
    if (queueMap.size === 0) return;
    for (const [instanceId] of queueMap) {
      if (this.globalPause.holdsAutomaticInput(instanceId)) continue;
      const instance = this.stateService.getInstance(instanceId);
      if (!instance) {
        // Instance no longer exists — clean up orphaned queue. Log what is
        // being dropped: this is the last trace of any undelivered text.
        const orphaned = queueMap.get(instanceId) ?? [];
        if (orphaned.length > 0) {
          console.warn('InstanceMessagingStore: dropping queued messages for removed instance', {
            instanceId,
            count: orphaned.length,
            previews: orphaned.map((m) => m.message.slice(0, 120)),
          });
        }
        this.clearMessageQueue(instanceId);
        continue;
      }
      if (isQuotaParked(instance)) {
        // Main's resumeNow() clears the park and resends the throttled turn
        // itself; leave the queue intact so it drains on the following idle
        // transition instead of racing that resend.
        continue;
      } else if (instance.status === 'idle' || instance.status === 'ready' || instance.status === 'waiting_for_input') {
        this.terminalRestartRequests.delete(instanceId);
        this.processMessageQueue(instanceId);
      } else if (
        instance.status === 'failed'
        || instance.status === 'error'
        || instance.status === 'terminated'
        || instance.status === 'cancelled'
        || instance.status === 'superseded'
      ) {
        if (this.terminalRestartRequests.has(instanceId)) {
          continue;
        }
        // Terminal state: messages can never be delivered — clear with notification
        this.clearQueueWithNotification(instanceId);
      }
    }
  }
  // ============================================
  // Message Queue Management
  // ============================================
  /**
   * B7 — hold this instance's queue after the user pressed Stop.
   *
   * Called from the user-facing Stop handler only. `interruptInstance` itself
   * is also used internally to deliver a steer, and parking there would park
   * the queue the steer is draining.
   */
  parkQueueAfterInterrupt(instanceId: string): void {
    this.queuePark.park(instanceId, this.getQueuedMessageCount(instanceId));
  }
  /** B7 — the explicit Resume action on the parked-queue banner. */
  resumeParkedQueue(instanceId: string): void {
    this.queuePark.unpark(instanceId);
    this.processMessageQueue(instanceId);
  }
  /** B7 — whether the composer should show the parked banner. */
  isQueueParked(instanceId: string): boolean {
    return this.queuePark.isParked(instanceId);
  }
  /**
   * Get queued message count for an instance (reactive)
   */
  getQueuedMessageCount(instanceId: string): number {
    return this.stateService.messageQueue().get(instanceId)?.length || 0;
  }
  /**
   * Get the message queue for an instance (reactive)
   */
  getMessageQueue(instanceId: string): QueuedMessage[] {
    return this.stateService.messageQueue().get(instanceId) || [];
  }
  /**
   * Clear the message queue for an instance
   */
  clearMessageQueue(instanceId: string): void {
    // B7: clearing the queue removes the thing being held back.
    this.queuePark.unpark(instanceId);
    this.cancelScheduledDrain(instanceId);
    const cleared = this.stateService.messageQueue().get(instanceId);
    this.stateService.messageQueue.update((map) => {
      const newMap = new Map(map);
      newMap.delete(instanceId);
      return newMap;
    });
    if (cleared && cleared.length > 0) this.queuePersistence.notifyCancelled(instanceId, cleared);
  }

  /**
   * Clear the message queue and restore the first message to the input draft.
   * Used when the instance enters a terminal state (failed/error/terminated).
   * Instead of silently dropping messages, the user's text is preserved in the
   * composer so they can re-send after restarting.
   */
  clearQueueWithNotification(instanceId: string): void {
    if (this.terminalRestartRequests.has(instanceId)) {
      return;
    }
    // Restart pause recorded this session for revival, so its terminal status is only the quit shutting it down.
    // Cancelling here would delete the durable rows that Resume re-points to the revived session.
    if (this.globalPause.holdsAutomaticInput(instanceId)) return;

    const queue = this.stateService.messageQueue().get(instanceId);
    if (!queue || queue.length === 0) return;

    const count = queue.length;

    // Restore the first queued message to the input draft so the user
    // doesn't lose their text. They can re-send after restarting.
    const firstMessage = queue[0];
    if (firstMessage?.message) {
      this.draftService.setDraft(instanceId, firstMessage.message);
    }

    this.clearMessageQueue(instanceId);

    if (count === 1) {
      this.addQueueRestoreNoticeToOutput(
        instanceId,
        'Your message was restored to the input — restart the session to send it.'
      );
    } else {
      this.addQueueRestoreNoticeToOutput(
        instanceId,
        `Your message was restored to the input. ${count - 1} additional queued message${count > 1 ? 's were' : ' was'} discarded. Restart the session to continue.`
      );
    }
  }

  /**
   * Remove a specific message from the queue and return it
   */
  removeFromQueue(
    instanceId: string,
    index: number
  ): QueuedMessage | null {
    const currentMap = this.stateService.messageQueue();
    const queue = currentMap.get(instanceId);
    if (!queue || index < 0 || index >= queue.length) return null;

    const removed = queue[index];
    let emptied = false;

    this.stateService.messageQueue.update((map) => {
      const newMap = new Map(map);
      const currentQueue = newMap.get(instanceId) || [];
      const newQueue = [
        ...currentQueue.slice(0, index),
        ...currentQueue.slice(index + 1),
      ];
      if (newQueue.length === 0) {
        newMap.delete(instanceId);
        emptied = true;
      } else {
        newMap.set(instanceId, newQueue);
      }
      return newMap;
    });

    // B7: unpark HERE, at the mutation that empties the queue.
    //
    // The park's self-heal in `processMessageQueue` is not enough on its own:
    // cancelling queued messages one at a time never calls it, so the flag
    // survived an emptied queue and then blocked the next, unrelated message
    // for that instance — permanently, since the heal only fires on an empty
    // queue and by then the queue was no longer empty.
    if (emptied) this.queuePark.unpark(instanceId);

    return removed;
  }

  /** Remove a queued message AND cancel its durable row — for genuine cancel/edit-to-composer flows (never for a steer/resend handoff). */
  cancelQueuedMessage(instanceId: string, index: number): QueuedMessage | null {
    const removed = this.removeFromQueue(instanceId, index);
    if (removed) this.queuePersistence.notifyCancelled(instanceId, removed);
    return removed;
  }

  // ============================================
  // Message Sending
  // ============================================

  /** Send input to an instance (queues if busy). `typedByPerson`: only for words James typed or spoke himself (see PersonInputOrigin). */
  async sendInput(
    instanceId: string,
    message: string,
    files?: File[],
    options: { typedByPerson?: boolean } = {},
  ): Promise<void> {
    const target = this.resolveMessageTarget(instanceId);
    if (!target) return;
    const { instance, instanceId: targetInstanceId } = target;
    const origin = typedOrigin(options.typedByPerson);

    if (this.globalPause.holdsAutomaticInput(targetInstanceId) && !await this.globalPause.pickUp(targetInstanceId)) return;

    this.clearRecoveryMarkers(targetInstanceId, instance);

    if (isTerminalStatus(instance.status)) {
      if (canRestartForTerminalSend(instance.status)) {
        await this.queueMessageAndRestartTerminalInstance(targetInstanceId, { message, files, origin });
        return;
      }

      console.warn('InstanceMessagingStore: Cannot send to instance in terminal state', {
        instanceId: targetInstanceId,
        status: instance.status,
      });
      this.addErrorToOutput(
        targetInstanceId,
        sendRefusedText('send', instance.status)
      );
      return;
    }

    // A hibernated session has no CLI process; the memory governor killed it and
    // told the user to send a message to wake it. Queue the text and ask main to
    // wake, then let the normal drain-on-ready deliver it. Sending straight
    // through instead would hold the IPC call for the whole wake (spawn +
    // transcript replay) and can outlive the renderer's send guard.
    if (instance.status === 'hibernated') {
      await this.queueMessageAndWakeHibernatedInstance(targetInstanceId, { message, files, origin });
      return;
    }

    // If instance is busy, respawning, degraded, or in a transitional state, queue the message instead of sending immediately.
    // 'degraded' means the remote node is temporarily disconnected — queue so the
    // message can be delivered if/when the node reconnects and the instance is restored.
    // A quota-parked instance sits at 'idle' (not a transient status) but is
    // still not ready for a new send — main resends the throttled turn itself.
    if (
      isTransientQueueStatus(instance.status)
      || isQuotaParked(instance)
      || this.pauseStore.isPaused()
    ) {
      this.enqueueMessage(targetInstanceId, { message, files, origin });
      return;
    }

    // Send the message immediately
    await this.sendInputImmediate(targetInstanceId, message, files, 0, origin ? { origin } : {});
  }

  /**
   * Steer the active turn with the user's latest message.
   *
   * Native same-turn steering is provider-specific. The cross-provider fallback
   * is to preserve the message at the front of the queue and request a single
   * interrupt; the normal queue drain then delivers it as soon as the provider
   * reaches a prompt again. `typedByPerson` means the same as in sendInput.
   */
  async steerInput(
    instanceId: string,
    message: string,
    files?: File[],
    options: { typedByPerson?: boolean } = {},
  ): Promise<void> {
    const target = this.resolveMessageTarget(instanceId);
    if (!target) return;
    const { instance, instanceId: targetInstanceId } = target;
    const origin = typedOrigin(options.typedByPerson);

    if (this.globalPause.holdsAutomaticInput(targetInstanceId) && !await this.globalPause.pickUp(targetInstanceId)) return;

    this.clearRecoveryMarkers(targetInstanceId, instance);

    if (isTerminalStatus(instance.status)) {
      console.warn('InstanceMessagingStore: Cannot steer instance in terminal state', {
        instanceId: targetInstanceId,
        status: instance.status,
      });
      this.addErrorToOutput(
        targetInstanceId,
        sendRefusedText('steer', instance.status)
      );
      return;
    }

    // Nothing to steer while hibernated — there is no turn and no process.
    // Same contract as sendInput: queue the text and wake the session.
    if (instance.status === 'hibernated') {
      await this.queueMessageAndWakeHibernatedInstance(targetInstanceId, { message, files, kind: 'steer', origin });
      return;
    }

    if (isReadyForInputStatus(instance.status)) {
      if (this.pauseStore.isPaused()) {
        this.enqueueSteerMessage(targetInstanceId, { message, files, kind: 'steer', origin });
        return;
      }
      await this.sendInputImmediate(targetInstanceId, message, files, 0, origin ? { origin } : {});
      return;
    }

    if (this.pauseStore.isPaused() || this.hasRecentInterruptRequest(targetInstanceId)) {
      this.enqueueSteerMessage(targetInstanceId, { message, files, kind: 'steer', origin });
      await this.requestInterruptForSteer(targetInstanceId, instance.status);
      return;
    }

    const attachments = files && files.length > 0
      ? await inputFilesToAttachments(targetInstanceId, files, 'steer', this.listStore, this.addErrorToOutput.bind(this))
      : undefined;
    if (attachments === null) return;

    this.noteInterruptRequested(targetInstanceId);
    const result = await sendInputWithTimeout(
      this.ipc.steerInput(targetInstanceId, message, attachments, origin),
      getSendInputTimeoutMs(instance.provider)
    );

    if (!result.success) {
      console.error('InstanceMessagingStore: steerInput failed', result.error);
      this.interruptRequests.delete(targetInstanceId);
      this.enqueueSteerMessage(targetInstanceId, { message, files, kind: 'steer', origin });
      this.addErrorToOutput(
        targetInstanceId,
        'Your message is queued because the agent could not take it during this turn.', result.error?.message
      );
      await this.requestInterruptForSteer(targetInstanceId, instance.status);
    }
  }

  async steerQueuedMessage(instanceId: string, index: number): Promise<void> {
    const instance = this.stateService.getInstance(instanceId);
    if (!instance) return;

    if (this.globalPause.holdsAutomaticInput(instanceId) && !await this.globalPause.pickUp(instanceId)) return;

    this.clearRecoveryMarkers(instanceId, instance);

    if (isTerminalStatus(instance.status)) {
      console.warn('InstanceMessagingStore: Cannot steer queued message for instance in terminal state', {
        instanceId,
        status: instance.status,
      });
      this.addErrorToOutput(
        instanceId,
        sendRefusedText('steer-queued', instance.status)
      );
      return;
    }

    const queuedMessage = this.removeFromQueue(instanceId, index);
    if (!queuedMessage) return;

    const steerMessage = toSteerEntry(queuedMessage);
    // Content is unchanged (only `kind` differs), so carry the durable-row
    // association forward instead of cancelling+re-enqueuing under a new id.
    this.queuePersistence.rebindEntry(queuedMessage, steerMessage);

    if (isReadyForInputStatus(instance.status) && !this.pauseStore.isPaused()) {
      // Durable promote is awaited BEFORE this message is treated as gone —
      // on failure it goes back into the queue instead of sending anyway.
      const promoted = await this.queuePersistence.notifyPromoting(instanceId, steerMessage);
      if (!promoted) {
        this.enqueueMessageFront(instanceId, steerMessage);
        return;
      }
      await this.sendInputImmediate(
        instanceId,
        steerMessage.message,
        steerMessage.files,
        steerMessage.retryCount ?? 0,
        {
          queuedEntry: steerMessage,
          skipUserBubble: steerMessage.seededAlready === true,
          queuedMetadata: pickQueuedMetadata(steerMessage),
        }
      );
      return;
    }

    this.enqueueSteerMessage(instanceId, steerMessage);
    await this.requestInterruptForSteer(instanceId, instance.status);
  }

  private async requestInterruptForSteer(
    instanceId: string,
    status: InstanceStatus | undefined
  ): Promise<void> {
    if (!isActiveTurnStatus(status) || this.hasRecentInterruptRequest(instanceId)) {
      return;
    }

    this.noteInterruptRequested(instanceId);
    const interrupted = await this.listStore.interruptInstance(instanceId, { toSendQueued: true });
    if (!interrupted) {
      this.addErrorToOutput(
        instanceId,
        'Your message is queued: the running turn could not be interrupted. It will send when the session is ready.'
      );
    }
  }

  clearRecoveryMarkers(instanceId: string, instance: Instance): void {
    if (!instance.restoreMode && instance.recoveryMethod !== 'replay') {
      return;
    }

    this.stateService.updateInstance(instanceId, {
      restoreMode: undefined,
      recoveryMethod: instance.recoveryMethod === 'replay' ? undefined : instance.recoveryMethod,
    });
  }

  /**
   * Record a user interrupt request so a follow-up steer submitted immediately
   * after Escape does not send a second interrupt and escalate cancellation.
   */
  noteInterruptRequested(instanceId: string): void {
    this.interruptRequests.set(instanceId, Date.now());
  }

  /**
   * Internal method to send input immediately (bypasses queue check)
   */
  async sendInputImmediate(
    instanceId: string,
    message: string,
    files?: File[],
    retryCount = 0,
    options: SendInputImmediateOptions = {},
    automatedInput = false
  ): Promise<void> {
    const target = this.resolveMessageTarget(instanceId);
    if (!target) return;
    const { instanceId: targetInstanceId } = target;
    const previousStatus = target.instance.status;
    const queuedMetadata = createQueuedMetadata(options, retryCount);

    if (this.pauseStore.isPaused() || (automatedInput && this.globalPause.holdsAutomaticInput(targetInstanceId))) {
      this.enqueueMessageFront(targetInstanceId, Object.assign(options.queuedEntry ?? {}, {
        message,
        files,
        retryCount,
        // Preserve backoff when Pause wins before dispatch.
        retryAfterAt: options.retryAfterAt,
        ...queuedMetadata,
      }));
      return;
    }

    // Drop truly empty messages (no text AND no files)
    if (!message && (!files || files.length === 0)) {
      return;
    }

    const attachments = files && files.length > 0
      ? await inputFilesToAttachments(targetInstanceId, files, 'send', this.listStore, this.addErrorToOutput.bind(this))
      : undefined;
    if (attachments === null) return;

    // Optimistically update status (only if not already in a terminal state)
    if (previousStatus !== 'failed' && previousStatus !== 'error' && previousStatus !== 'terminated') {
      this.stateService.updateInstance(targetInstanceId, {
        status: 'busy' as InstanceStatus,
      });
    }

    const queuedAdmissionId = options.queuedEntry ? this.queuePersistence.getAdmissionId(options.queuedEntry) : undefined;
    this.statusReconciler.noteSendStarted(targetInstanceId);
    let result: IpcResponse;
    try {
      result = await sendInputWithTimeout(
        this.ipc.sendInput(
          targetInstanceId,
          message,
          attachments,
          retryCount > 0 || options.skipUserBubble === true,
          ...ipcTail(automatedInput, queuedAdmissionId, options.origin ?? options.queuedMetadata?.origin, queuedMetadata.userMessageId)
        ),
        getSendInputTimeoutMs(target.instance.provider)
      );
    } catch {
      result = { success: false, error: { message: 'Delivery uncertain, not retried. Check the conversation before sending again.' } };
    } finally {
      this.statusReconciler.noteSendSettled(targetInstanceId);
    }

    if (options.queuedEntry) this.queuePersistence.finishSend(targetInstanceId, options.queuedEntry, result.success);
    if (!result.success) {
      console.error('InstanceMessagingStore: sendInput failed', { instanceId: targetInstanceId, provider: target.instance.provider, retryCount });

      const errorMessage = result.error?.message || 'Failed to send message';
      const currentInstance = this.stateService.getInstance(targetInstanceId);
      // Use previousStatus to avoid the optimistic 'busy' masking the real state
      const effectiveStatus = previousStatus !== 'busy' ? previousStatus : currentInstance?.status;
      const retryDisposition = getRetryDisposition(effectiveStatus, errorMessage);

      if (!retryDisposition.shouldRetry) {
        // Permanent failure: revert optimistic 'busy' to previous status and show error
        if (currentInstance && currentInstance.status === 'busy') {
          this.stateService.updateInstance(targetInstanceId, {
            status: retryDisposition.nextStatus ?? previousStatus ?? 'idle',
          });
        }
        this.restoreMessageToDraft(targetInstanceId, message);
        this.addErrorToOutput(targetInstanceId, presentSendFailure(errorMessage, result.error?.code), errorMessage);
        return;
      }

      const nextRetryCount = retryCount + 1;
      const maxRetries = retryDisposition.maxRetries ?? MAX_QUEUE_RETRIES;
      const retryAfterMs = retryDisposition.retryAfterMs ?? DEFAULT_SEND_RETRY_DELAY_MS;

      // Enforce retry limit to prevent infinite re-queue loops
      if (nextRetryCount > maxRetries) {
        console.error('InstanceMessagingStore: Max retries exceeded, dropping message', {
          instanceId: targetInstanceId,
          retryCount: nextRetryCount,
          maxRetries,
        });
        if (currentInstance && currentInstance.status === 'busy') {
          this.stateService.updateInstance(targetInstanceId, {
            status: previousStatus ?? 'idle',
          });
        }
        this.restoreMessageToDraft(targetInstanceId, message);
        this.addErrorToOutput(
          targetInstanceId,
          presentSendFailure(errorMessage, result.error?.code), errorMessage
        );
        return;
      }

      // Transient failure: revert optimistic status and re-queue for retry
      if (currentInstance && currentInstance.status === 'busy') {
        this.stateService.updateInstance(targetInstanceId, {
          status: retryDisposition.nextStatus ?? previousStatus ?? 'idle',
        });
      }

      // LT-652: stamp the backoff on the entry itself. Drains are gated on it
      // in `processMessageQueue`, so the ready-status drain in `instance.store.ts`
      // cannot re-send before the delay elapses (the sub-second retry storm).
      this.enqueueMessageFront(targetInstanceId, {
        message,
        files,
        retryCount: nextRetryCount,
        retryAfterAt: Date.now() + retryAfterMs,
        ...queuedMetadata,
      });

      // Schedule a retry. The primary drain trigger is batch-update → idle,
      // but if we're already idle locally we need to re-trigger ourselves.
      // (`busy` is deliberately absent: `processMessageQueue` will not drain a
      // busy instance — that case waits for the turn-completion status edge.)
      const nextStatus = retryDisposition.nextStatus ?? previousStatus ?? 'idle';
      if (nextStatus === 'idle' || nextStatus === 'waiting_for_input') {
        this.scheduleQueueDrain(targetInstanceId, retryAfterMs);
      }
    }
  }

  /**
   * Process queued messages for an instance
   * Called when instance becomes idle or waiting_for_input
   */
  processMessageQueue(instanceId: string): void {
    if (this.pauseStore.isPaused() || this.globalPause.holdsAutomaticInput(instanceId)) return;

    // Double-check the instance is actually ready to receive input.
    // This guards against premature queue drains from stale or
    // optimistic status updates (e.g., during respawning).
    const instance = this.stateService.getInstance(instanceId);
    if (!instance) return;
    if (instance.status !== 'idle' && instance.status !== 'ready' && instance.status !== 'waiting_for_input') {
      return;
    }
    if (isQuotaParked(instance)) {
      // Leave the queue intact — main's resumeNow() clears the park and
      // resends the throttled turn; this drains on the next idle transition.
      return;
    }
    this.terminalRestartRequests.delete(instanceId);

    const queue = this.stateService.messageQueue().get(instanceId);
    // B7: checked BEFORE the empty-queue return, because this is also the
    // self-heal — an empty queue clears a park flag that would otherwise
    // strand the next message queued for this instance.
    if (this.queuePark.blocksDrain(instanceId, queue?.length ?? 0)) return;
    if (!queue || queue.length === 0) return;

    // Take the first message from the queue. It is NOT removed from the
    // signal yet — drainNextQueuedMessage() awaits the durable promote first
    // (Finding 2: a crashed/failed promote must leave it visibly queued
    // instead of silently vanishing before the send is confirmed).
    const nextMessage = queue[0];

    // LT-652: honour the failure backoff. Without this gate the ready-status
    // drain (and the 2 s watchdog) re-sends the moment the status revert
    // lands, which is what burned 5 retries in 622 ms against a Compact turn.
    const retryAfterAt = nextMessage.retryAfterAt;
    if (retryAfterAt !== undefined && retryAfterAt > Date.now()) {
      this.scheduleQueueDrain(instanceId, retryAfterAt - Date.now());
      return;
    }

    // Use setTimeout to avoid state update conflicts (unchanged 100ms timing).
    setTimeout(() => {
      void this.drainNextQueuedMessage(instanceId, nextMessage);
    }, 100);
  }

  /** Awaits durable promotion, THEN removes the entry and sends — never the other way round. */
  private async drainNextQueuedMessage(instanceId: string, nextMessage: QueuedMessage): Promise<void> {
    if (this.globalPause.holdsAutomaticInput(instanceId)) return;
    const promoted = await this.queuePersistence.notifyPromoting(instanceId, nextMessage);
    if (!promoted) return; // stays queued; the watchdog/next ready transition retries

    if (this.globalPause.holdsAutomaticInput(instanceId)) return;

    if (!removeQueuedEntry(this.stateService, instanceId, nextMessage)) return; // already gone (cancelled/sent elsewhere)

    await this.sendInputImmediate(instanceId, nextMessage.message, nextMessage.files, nextMessage.retryCount ?? 0, {
      queuedEntry: nextMessage,
      skipUserBubble: nextMessage.seededAlready === true,
      queuedMetadata: pickQueuedMetadata(nextMessage),
      retryAfterAt: nextMessage.retryAfterAt,
    }, true);
  }

  /** LT-652: one pending backoff timer per instance (see `QueueRetryTimers`). */
  private scheduleQueueDrain(instanceId: string, delayMs: number): void {
    this.retryTimers.schedule(instanceId, delayMs, () => {
      this.processMessageQueue(instanceId);
    });
  }

  private cancelScheduledDrain(instanceId: string): void {
    this.retryTimers.cancel(instanceId);
  }

  // ============================================
  // Private Helpers
  // ============================================

  private resolveMessageTarget(
    instanceId: string
  ): { instanceId: string; instance: Instance } | null {
    return resolveMessageTarget(this.stateService, instanceId);
  }

  /**
   * Queue a message against a hibernated session and ask main to wake it.
   *
   * The queue only drains on idle/ready/waiting_for_input, and nothing else
   * moves a hibernated instance out of that state, so the wake request is what
   * makes the queued message deliverable rather than permanently parked.
   */
  private async queueMessageAndWakeHibernatedInstance(
    instanceId: string,
    queuedMessage: QueuedMessage,
  ): Promise<void> {
    if (queuedMessage.kind === 'steer') {
      this.enqueueSteerMessage(instanceId, queuedMessage);
    } else {
      this.enqueueMessage(instanceId, queuedMessage);
    }

    const result = await this.ipc.wakeInstance(instanceId);
    if (!result.success) {
      console.error('InstanceMessagingStore: wake failed for hibernated instance', {
        instanceId,
        error: result.error,
      });
      this.clearQueueWithNotification(instanceId);
      this.addErrorToOutput(
        instanceId,
        `Failed to wake this session:\n${result.error?.message || 'Unknown error'}`
      );
    }
  }

  private async queueMessageAndRestartTerminalInstance(
    instanceId: string,
    queuedMessage: QueuedMessage,
  ): Promise<void> {
    this.enqueueMessageFront(instanceId, queuedMessage);
    this.terminalRestartRequests.add(instanceId);

    const restarted = await this.listStore.restartInstance(instanceId);
    if (!restarted) {
      this.terminalRestartRequests.delete(instanceId);
      this.clearQueueWithNotification(instanceId);
    }
  }

  private enqueueMessage(instanceId: string, queuedMessage: QueuedMessage): void {
    enqueueToQueue(this.stateService, instanceId, queuedMessage);
    void this.queuePersistence.notifyEnqueued(instanceId, queuedMessage, 'back');
  }

  private enqueueMessageFront(instanceId: string, queuedMessage: QueuedMessage): void {
    enqueueToQueueFront(this.stateService, instanceId, queuedMessage);
    void this.queuePersistence.notifyEnqueued(instanceId, queuedMessage, 'front');
  }

  private enqueueSteerMessage(instanceId: string, queuedMessage: QueuedMessage): void {
    enqueueSteerToQueue(this.stateService, instanceId, queuedMessage);
    void this.queuePersistence.notifyEnqueued(instanceId, queuedMessage, 'steer');
  }

  private hasRecentInterruptRequest(instanceId: string): boolean {
    const requestedAt = this.interruptRequests.get(instanceId);
    if (requestedAt === undefined) return false;
    if (Date.now() - requestedAt <= InstanceMessagingStore.RECENT_INTERRUPT_MS) {
      return true;
    }
    this.interruptRequests.delete(instanceId);
    return false;
  }

  /**
   * Preserve undeliverable message text in the composer draft (never
   * overwriting text the user has since typed) so a permanently failed send
   * is never a silent loss.
   */
  private restoreMessageToDraft(instanceId: string, message: string): void {
    if (!message) return;
    if (this.draftService.getDraft(instanceId).trim().length > 0) return;
    this.draftService.setDraft(instanceId, message);
  }

  /**
   * Add an error message to the output buffer
   */
  private addErrorToOutput(instanceId: string, content: string, detail?: string): void {
    const instance = this.stateService.getInstance(instanceId);
    if (!instance) return;

    const errorOutput: OutputMessage = {
      id: `error-${Date.now()}`,
      timestamp: Date.now(),
      type: 'error',
      content,
      ...(detail ? { metadata: { detail } } : {}),
    };

    this.stateService.updateInstance(instanceId, {
      outputBuffer: [...instance.outputBuffer, errorOutput],
    });
  }

  private addQueueRestoreNoticeToOutput(instanceId: string, content: string): void {
    const instance = this.stateService.getInstance(instanceId);
    if (!instance) return;

    const noticeOutput: OutputMessage = {
      id: `system-${Date.now()}`,
      timestamp: Date.now(),
      type: 'system',
      content,
      metadata: {
        systemMessageKind: 'queue-restore',
      },
    };

    this.stateService.updateInstance(instanceId, {
      outputBuffer: [...instance.outputBuffer, noticeOutput],
    });
  }
}
