import type { BrowserApprovalRequest, BrowserGatewayResult, BrowserHttpAuthChallenge, BrowserPermissionGrant } from '@contracts/types/browser';
import type { BrowserExistingTabAttachment } from './browser-extension-tab-store';
import type { BrowserExtensionCommandName,
  BrowserExtensionCommandStore } from './browser-extension-command-store';
import type { BrowserExtensionCommandReceipt } from './browser-extension-command-delivery';
import { browserExtensionQueueKeyForNode } from './browser-extension-command-store';
import { browserExtensionCommandWaits } from './browser-extension-command-timing';
import type { BrowserExtensionTabStore } from './browser-extension-tab-store';
import { extensionCommandTargetForAttachment, refreshTabAttachOptions } from './browser-extension-tab-store';
import type { BrowserGrantStore } from './browser-grant-store';
import type { BrowserApprovalStore } from './browser-approval-store';
import type { BrowserGatewayResultInput } from './browser-gateway-result';
import type { BrowserGatewayNavigateRequest, BrowserGatewayScreenshotRequest,
  BrowserGatewaySnapshotRequest } from './browser-gateway-service-types';
import type { BrowserSnapshot } from './puppeteer-browser-driver';
import { isOriginAllowed } from './browser-origin-policy';
import { isMutatingBrowserCommand } from './browser-mutation-safety';
import {
  cdpTimeoutStep,
  isDeliveredCommandTimeout,
  isMissingExtensionTabError,
  mutationTimeoutError,
  notDeliveredError,
  readTimeoutError,
  receiptMissingError,
} from './browser-extension-command-failures';
import { allowedOriginFromUrl, extractTabPayload } from './browser-gateway-service-helpers';
import { providerFromContext } from './browser-provider';
import { statedReason } from './browser-approval-reason';
import { findMatchingBrowserGrant } from './browser-grant-policy';
import { existingTabGrantNodeId } from './browser-grant-scope';
import { browserSnapshotText } from './browser-snapshot-text';
import { postTimeoutMutationProbe } from './browser-existing-tab-timeout-probe';
import type { BrowserReliabilityEvents } from './browser-reliability-events';
import type { BrowserProtectedTabHygiene } from './browser-protected-tab-hygiene';
import { guardAppStateMutation } from './browser-app-write-guard';
import {
  isAppStateMutatingCommand,
  type BrowserTargetPersistenceSentinel,
} from './browser-target-persistence-sentinel';
import type { BrowserWriteJournal } from './browser-write-journal';
import { extractScreenshotBase64 } from './browser-extension-result-normalizers';
import { BrowserDialogHeldTabs } from './browser-dialog-held-tabs';
import { HOLD_CHECK_WAIT_MS, liveReadOrCachedCopy } from './browser-cached-read-probe';
export { normalizeDownloadFileResult } from './browser-extension-result-normalizers';

interface BrowserExistingTabOperationsDeps {
  extensionCommandStore: Pick<BrowserExtensionCommandStore, 'sendCommand'>;
  extensionTabStore: Pick<BrowserExtensionTabStore, 'attachTab' | 'detachTab'>;
  /** With the tab's Chrome profile, a wedged other profile on the node does not count. */
  isRemoteExtensionContactFresh: (nodeId: string, extensionInstanceId?: string) => boolean;
  describeRemoteExtensionContact: (nodeId: string) => string;
  grantStore: Pick<BrowserGrantStore, 'listGrants' | 'consumeGrant'>;
  approvalStore: Pick<BrowserApprovalStore, 'createRequest'>;
  result: <T>(params: BrowserGatewayResultInput<T>) => BrowserGatewayResult<T>;
  autoApproveApproval: (approval: BrowserApprovalRequest) => BrowserPermissionGrant | null;
  onNavigateSucceeded?: (request: BrowserGatewayNavigateRequest) => void;
  /** Reliability hardening: app-signal scan around app-state mutations. */
  persistenceSentinel?: Pick<
    BrowserTargetPersistenceSentinel,
    'scan' | 'needsPreWriteCheck'
  >;
  /** Reliability hardening: durable per-target mutation journal. */
  writeJournal?: Pick<BrowserWriteJournal, 'recordIntent' | 'recordOutcome'>;
  /** Last channel disconnect for this attachment's node ('local' when none). */
  getLastChannelDisconnectAt?: (nodeId: string | undefined) => number | undefined;
  reliabilityEvents?: Pick<BrowserReliabilityEvents, 'record'>;
  /** Adds the other agent-opened tabs holding a site's lock to a refused read. */
  protectedTabs?: Pick<BrowserProtectedTabHygiene, 'adviseOnBlockedRead'>;
}

export class BrowserExistingTabOperations {
  private readonly dialogHeldTabs = new BrowserDialogHeldTabs();
  constructor(private readonly deps: BrowserExistingTabOperationsDeps) {}

  async navigate(
    request: BrowserGatewayNavigateRequest,
    attachment: BrowserExistingTabAttachment,
  ): Promise<BrowserGatewayResult<{ httpAuthChallenge?: BrowserHttpAuthChallenge } | null>> {
    const originDecision = isOriginAllowed(request.url, attachment.allowedOrigins);
    let grant: BrowserPermissionGrant | undefined;
    let origin = originDecision.origin;
    if (!originDecision.allowed) {
      if (!originDecision.origin) {
        return this.deps.result({
          context: request,
          profileId: attachment.profileId,
          targetId: attachment.targetId,
          action: 'navigate',
          toolName: 'browser.navigate',
          actionClass: 'navigate',
          decision: 'denied',
          outcome: 'not_run',
          reason: originDecision.reason,
          summary: `Existing Chrome tab navigation denied by Browser Gateway origin policy: ${originDecision.reason}`,
          url: request.url,
          data: null,
        });
      }
      origin = originDecision.origin;
      const nodeId = existingTabGrantNodeId(attachment.profileId, attachment.nodeId);
      const grants = this.deps.grantStore.listGrants({
        instanceId: request.instanceId,
        profileId: attachment.profileId,
        nodeId,
        authorizationOrigin: origin,
      });
      const match = findMatchingBrowserGrant({
        grants: grants.filter((candidate) => candidate.allowExternalNavigation),
        instanceId: request.instanceId ?? 'unknown',
        provider: providerFromContext(request.provider),
        profileId: attachment.profileId,
        nodeId,
        targetId: attachment.targetId,
        origin,
        actionClass: 'navigate',
      });
      grant = match.grant;
      if (!grant) {
        const allowedOrigin = allowedOriginFromUrl(request.url);
        if (!allowedOrigin) {
          return this.deps.result({
            context: request,
            profileId: attachment.profileId,
            targetId: attachment.targetId,
            action: 'navigate',
            toolName: 'browser.navigate',
            actionClass: 'navigate',
            decision: 'denied',
            outcome: 'not_run',
            reason: 'invalid_url',
            summary: 'Existing Chrome tab navigation denied because the destination URL is invalid',
            url: request.url,
            data: null,
          });
        }
        const approval = this.deps.approvalStore.createRequest({
          instanceId: request.instanceId ?? 'unknown',
          provider: providerFromContext(request.provider),
          profileId: attachment.profileId,
          targetId: attachment.targetId,
          toolName: 'browser.navigate',
          action: 'navigate',
          actionClass: 'navigate',
          origin,
          url: request.url,
          requestReason: statedReason(request.reason),
          proposedGrant: {
            mode: 'per_action',
            allowedOrigins: [allowedOrigin],
            allowedActionClasses: ['navigate'],
            allowExternalNavigation: true,
            autonomous: false,
          },
          expiresAt: Date.now() + 30 * 60 * 1000,
        });
        const autoGrant = this.deps.autoApproveApproval(approval);
        if (autoGrant?.allowExternalNavigation) {
          grant = autoGrant;
        } else {
          return this.deps.result({
            context: request,
            profileId: attachment.profileId,
            targetId: attachment.targetId,
            action: 'navigate',
            toolName: 'browser.navigate',
            actionClass: 'navigate',
            decision: 'requires_user',
            outcome: 'not_run',
            requestId: approval.requestId,
            reason: 'cross_origin_navigation_requires_user_approval',
            summary: `Existing Chrome tab navigation to ${origin} requires user approval`,
            origin,
            url: request.url,
            data: null,
          });
        }
      }
    }

    try {
      const result = await this.sendCommand(attachment, 'navigate', {
        url: request.url,
      });
      let httpAuthChallenge: BrowserHttpAuthChallenge | undefined;
      if (result) {
        try {
          const tab = extractTabPayload(result);
          this.attachRefreshedTab(tab, attachment);
          httpAuthChallenge = tab.httpAuthChallenge;
        } catch {
          // Navigation succeeded; stale metadata is less important than
          // preserving the audited command result.
        }
      }
      if (grant?.mode === 'per_action') {
        this.deps.grantStore.consumeGrant(grant.id);
      }
      this.deps.onNavigateSucceeded?.(request);
      return this.deps.result({
        context: request,
        profileId: attachment.profileId,
        targetId: attachment.targetId,
        action: 'navigate',
        toolName: 'browser.navigate',
        actionClass: 'navigate',
        decision: 'allowed',
        outcome: 'succeeded',
        summary: httpAuthChallenge
          ? `Navigated existing Chrome tab, but Chrome is waiting on a sign-in prompt for ${httpAuthChallenge.origin} — answer it with browser.fill_http_auth`
          : grant
            ? 'Navigated existing Chrome tab using an approved cross-origin grant'
            : 'Navigated existing Chrome tab within allowed origin',
        origin,
        url: request.url,
        grantId: grant?.id,
        autonomous: grant?.autonomous,
        data: httpAuthChallenge ? { httpAuthChallenge } : null,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.deps.result({
        context: request,
        profileId: attachment.profileId,
        targetId: attachment.targetId,
        action: 'navigate',
        toolName: 'browser.navigate',
        actionClass: 'navigate',
        decision: 'allowed',
        outcome: 'failed',
        reason: message,
        summary: `Existing Chrome tab navigation failed: ${message}`,
        origin,
        url: request.url,
        grantId: grant?.id,
        autonomous: grant?.autonomous,
        data: null,
      });
    }
  }

  async sendCommand(
    attachment: BrowserExistingTabAttachment,
    command: BrowserExtensionCommandName,
    payload?: Record<string, unknown>,
    timeoutMs = 30_000,
    onJournaled?: (seq: number) => void,
    beforeDispatch?: () => void,
    onQueued?: (commandId: string) => void,
    onReceived?: (receipt: BrowserExtensionCommandReceipt) => void,
  ): Promise<unknown> {
    const sentinel = this.deps.persistenceSentinel;
    if (!sentinel || !isAppStateMutatingCommand(command)) {
      return this.dispatchCommand(attachment, command, payload, timeoutMs, beforeDispatch, onQueued, onReceived);
    }
    // Channel first: an unreachable node fails fast with the channel error —
    // scanning a dead channel would only add a slow, misleading timeout.
    this.ensureChannelReachable(attachment);
    return guardAppStateMutation(
      {
        sentinel,
        rawSendCommand: this.rawSendCommand,
        ...(this.deps.writeJournal ? { writeJournal: this.deps.writeJournal } : {}),
        ...(this.deps.getLastChannelDisconnectAt
          ? { getLastChannelDisconnectAt: this.deps.getLastChannelDisconnectAt }
          : {}),
        ...(this.deps.reliabilityEvents
          ? { reliabilityEvents: this.deps.reliabilityEvents }
          : {}),
        ...(onJournaled ? { onJournaled } : {}),
      },
      attachment,
      command,
      payload,
      () => this.dispatchCommand(attachment, command, payload, timeoutMs, beforeDispatch, onQueued, onReceived),
    );
  }

  recordFinalMutationFailure(
    attachment: BrowserExistingTabAttachment,
    seq: number | undefined,
    reason: string,
  ): void {
    if (seq === undefined) return;
    void this.deps.writeJournal?.recordOutcome({
      profileId: attachment.profileId,
      targetId: attachment.targetId,
      seq,
      outcome: 'failed',
      reason,
    }).catch(() => undefined);
  }

  private readonly rawSendCommand = (
    request: Parameters<BrowserExtensionCommandStore['sendCommand']>[0],
  ): Promise<unknown> => this.deps.extensionCommandStore.sendCommand(request);

  private ensureChannelReachable(attachment: BrowserExistingTabAttachment): void {
    if (attachment.nodeId && !this.deps.isRemoteExtensionContactFresh(attachment.nodeId, attachment.extensionInstanceId)) {
      throw new Error(
        `browser_extension_unreachable (${this.describeChannel(attachment.nodeId)})`,
      );
    }
  }

  private dispatchCommand(
    attachment: BrowserExistingTabAttachment,
    command: BrowserExtensionCommandName,
    payload?: Record<string, unknown>,
    timeoutMs = 30_000,
    beforeDispatch?: () => void,
    onQueued?: (commandId: string) => void,
    onReceived?: (receipt: BrowserExtensionCommandReceipt) => void,
  ): Promise<unknown> {
    try {
      this.ensureChannelReachable(attachment);
    } catch (error) {
      return Promise.reject(error);
    }
    beforeDispatch?.();
    return this.deps.extensionCommandStore.sendCommand({
      ...(attachment.nodeId ? { queueKey: browserExtensionQueueKeyForNode(attachment.nodeId) } : {}),
      command,
      target: extensionCommandTargetForAttachment(attachment),
      ...(payload ? { payload } : {}),
      ...browserExtensionCommandWaits(timeoutMs),
      ...(onQueued ? { onQueued } : {}),
      ...(onReceived ? { onReceived } : {}),
      ...(beforeDispatch ? { beforeDelivery: beforeDispatch } : {}),
      describeChannelState: () => ({
        active: attachment.nodeId
          ? this.deps.isRemoteExtensionContactFresh(attachment.nodeId, attachment.extensionInstanceId)
          : true,
        summary: this.describeChannel(attachment.nodeId),
      }),
    }).then((result) => this.dialogHeldTabs.clearOnSuccess(attachment, result)).catch(async (error: unknown) => {
      // A delivered mutation that times out in the user's real Chrome may have
      // already applied. Before surfacing the failure, re-read any control state
      // the command describes so callers get a concrete applied/not-applied/unknown
      // result instead of a duplicate-prone bare timeout. Reads stay a plain
      // timeout (safe to retry) plus the "not a permission problem" note.
      const message = error instanceof Error ? error.message : String(error);
      const channel = this.describeChannel(attachment.nodeId);
      this.dialogHeldTabs.observeFailure(attachment, message);
      const blockedRead = this.deps.protectedTabs?.adviseOnBlockedRead(attachment.profileId, attachment.targetId, message);
      if (blockedRead) {
        throw new Error(blockedRead);
      }
      if (isMissingExtensionTabError(message)) {
        this.deps.extensionTabStore.detachTab(attachment.profileId, attachment.targetId);
        throw error instanceof Error ? error : new Error(message);
      }
      if (message.startsWith('browser_extension_command_not_delivered')) {
        throw notDeliveredError(channel);
      }
      if (message.startsWith('browser_extension_command_receipt_missing')) {
        throw receiptMissingError(channel);
      }
      if (!isDeliveredCommandTimeout(message)) {
        throw error instanceof Error ? error : new Error(message);
      }
      this.recordCommandTimeout(attachment, command, message, channel);
      if (!isMutatingBrowserCommand(command)) {
        throw readTimeoutError(message, command, channel);
      }
      throw mutationTimeoutError(
        message,
        await postTimeoutMutationProbe(
          command,
          payload,
          attachment,
          (request) => this.deps.extensionCommandStore.sendCommand(request),
        ),
      );
    });
  }

  /**
   * Surface a delivered-but-unanswered command in the reliability ring buffer
   * (and therefore `browser.health` + app.log). Before this, a timeout left no
   * trace anywhere but the audit table.
   */
  private recordCommandTimeout(
    attachment: BrowserExistingTabAttachment,
    command: BrowserExtensionCommandName,
    message: string,
    channel: string,
  ): void {
    const cdpStep = cdpTimeoutStep(message);
    this.deps.reliabilityEvents?.record('command_timeout', {
      ...(attachment.nodeId ? { nodeId: attachment.nodeId } : {}),
      detail: {
        command,
        channel,
        ...(cdpStep ? { cdpStep } : {}),
      },
    });
  }

  private describeChannel(nodeId: string | undefined): string {
    // Local wording stays neutral: not_delivered usually means the extension
    // is not polling, but receipt_missing means a live handoff died — do not
    // assert a channel state we cannot observe locally.
    return nodeId
      ? `node ${nodeId}: ${this.deps.describeRemoteExtensionContact(nodeId)}`
      : 'local extension channel — check Chrome is running with the Harness extension';
  }

  async snapshot(
    request: BrowserGatewaySnapshotRequest,
    attachment: BrowserExistingTabAttachment,
  ): Promise<BrowserGatewayResult<(BrowserSnapshot & {
    text: string;
    textUnavailableReason?: string;
    httpAuthChallenge?: BrowserHttpAuthChallenge;
  }) | null>> {
    const originDecision = isOriginAllowed(attachment.url, attachment.allowedOrigins);
    if (!originDecision.allowed) {
      return this.deps.result({
        context: request,
        profileId: attachment.profileId,
        targetId: attachment.targetId,
        action: 'snapshot',
        toolName: 'browser.snapshot',
        actionClass: 'read',
        decision: 'denied',
        outcome: 'not_run',
        reason: originDecision.reason,
        summary: `Existing-tab snapshot denied by Browser Gateway origin policy: ${originDecision.reason}`,
        url: attachment.url,
        data: null,
      });
    }

    // A short probe backed by the cached copy keeps ordinary reads fast. A
    // caller that must judge the page as it is NOW opts out of the cache.
    // While a pop-up is known to hold the tab the cached copy would hide it, so the read waits for its live answer,
    // but only HOLD_CHECK_WAIT_MS: the extension's refusal arrives in about 1 to 3 s, and a read that gets no answer
    // is reported as the pop-up at once instead of after the 15-second receipt window.
    const cachedCopyExists = Boolean(attachment.text) && request.requireLive !== true;
    const useCachedFallback = cachedCopyExists && !this.dialogHeldTabs.isHeld(attachment);
    try {
      const read = useCachedFallback
        ? await liveReadOrCachedCopy((waitMs, onReceived) =>
          this.sendCommand(attachment, 'snapshot', undefined, waitMs, undefined, undefined, undefined, onReceived))
        : { live: await this.sendCommand(attachment, 'snapshot', undefined, this.dialogHeldTabs.isHeld(attachment) ? HOLD_CHECK_WAIT_MS : 30_000) };
      if (read === 'cached') {
        return this.cachedSnapshotResult(request, attachment, originDecision.origin);
      }
      const tab = extractTabPayload(read.live);
      const fresh = this.attachRefreshedTab({
        ...tab,
        allowedOrigins: attachment.allowedOrigins,
      }, attachment);
      const freshOriginDecision = isOriginAllowed(fresh.url, fresh.allowedOrigins);
      if (!freshOriginDecision.allowed) {
        return this.deps.result({
          context: request,
          profileId: attachment.profileId,
          targetId: attachment.targetId,
          action: 'snapshot',
          toolName: 'browser.snapshot',
          actionClass: 'read',
          decision: 'denied',
          outcome: 'not_run',
          reason: freshOriginDecision.reason,
          summary: `Existing-tab snapshot denied after live refresh by Browser Gateway origin policy: ${freshOriginDecision.reason}`,
          origin: freshOriginDecision.origin,
          url: fresh.url,
          data: null,
        });
      }
      return this.deps.result({
        context: request,
        profileId: fresh.profileId,
        targetId: fresh.targetId,
        action: 'snapshot',
        toolName: 'browser.snapshot',
        actionClass: 'read',
        decision: 'allowed',
        outcome: 'succeeded',
        summary: fresh.textUnavailableReason ? `Snapshot succeeded but page text could not be read (${fresh.textUnavailableReason}); title/url are still current` : 'Captured fresh snapshot from selected existing Chrome tab',
        origin: freshOriginDecision.origin,
        url: fresh.url,
        data: {
          title: fresh.title ?? '',
          url: fresh.url,
          text: await browserSnapshotText(fresh.text ?? '', request.extractionHint),
          ...(fresh.textUnavailableReason ? { textUnavailableReason: fresh.textUnavailableReason } : {}),
          // A Chrome HTTP auth prompt waiting on this tab (no credentials):
          // the caller answers it with browser.fill_http_auth.
          ...(fresh.httpAuthChallenge ? { httpAuthChallenge: fresh.httpAuthChallenge } : {}),
        },
      });
    } catch (error) {
      // A failed live read is reported, never answered from the cached copy:
      // the failure may be a pop-up holding the page or a tab another session holds.
      const message = error instanceof Error ? error.message : String(error);
      return this.deps.result({
        context: request,
        profileId: attachment.profileId,
        targetId: attachment.targetId,
        action: 'snapshot',
        toolName: 'browser.snapshot',
        actionClass: 'read',
        decision: 'allowed',
        outcome: 'failed',
        reason: this.dialogHeldTabs.readFailureReason(attachment, message),
        summary: cachedCopyExists
          ? `Existing-tab live snapshot failed: ${message}`
          : request.requireLive === true
            ? `Existing-tab live snapshot failed (a live read was required): ${message}`
            : `Existing-tab live snapshot failed and no cached snapshot is available: ${message}`,
        origin: originDecision.origin,
        url: attachment.url,
        data: null,
      });
    }
  }

  private async cachedSnapshotResult(
    request: BrowserGatewaySnapshotRequest,
    attachment: BrowserExistingTabAttachment,
    origin: string | undefined,
  ): Promise<BrowserGatewayResult<BrowserSnapshot | null>> {
    return this.deps.result({
      context: request,
      profileId: attachment.profileId,
      targetId: attachment.targetId,
      action: 'snapshot',
      toolName: 'browser.snapshot',
      actionClass: 'read',
      decision: 'allowed',
      outcome: 'succeeded',
      summary: attachment.textUnavailableReason ? `Read cached snapshot but page text could not be read (${attachment.textUnavailableReason}); title/url are still current` : 'Read cached snapshot from selected existing Chrome tab',
      origin,
      url: attachment.url,
      data: {
        title: attachment.title ?? '',
        url: attachment.url,
        text: await browserSnapshotText(attachment.text ?? '', request.extractionHint),
        ...(attachment.textUnavailableReason ? { textUnavailableReason: attachment.textUnavailableReason } : {}),
      },
    });
  }

  async screenshot(
    request: BrowserGatewayScreenshotRequest,
    attachment: BrowserExistingTabAttachment,
  ): Promise<BrowserGatewayResult<string | null>> {
    const originDecision = isOriginAllowed(attachment.url, attachment.allowedOrigins);
    if (!originDecision.allowed) {
      return this.deps.result({
        context: request,
        profileId: attachment.profileId,
        targetId: attachment.targetId,
        action: 'screenshot',
        toolName: 'browser.screenshot',
        actionClass: 'read',
        decision: 'denied',
        outcome: 'not_run',
        reason: originDecision.reason,
        summary: `Existing-tab screenshot denied by Browser Gateway origin policy: ${originDecision.reason}`,
        url: attachment.url,
        data: null,
      });
    }

    try {
      const screenshotPayload: Record<string, unknown> = {};
      if (typeof request.maxWidth === 'number') {
        screenshotPayload['maxWidth'] = request.maxWidth;
      }
      if (typeof request.maxHeight === 'number') {
        screenshotPayload['maxHeight'] = request.maxHeight;
      }
      if (typeof request.fullPage === 'boolean') {
        screenshotPayload['fullPage'] = request.fullPage;
      }
      const payload = Object.keys(screenshotPayload).length > 0 ? screenshotPayload : undefined;
      const read = attachment.screenshotBase64 && !this.dialogHeldTabs.isHeld(attachment)
        ? await liveReadOrCachedCopy((waitMs, onReceived) =>
          this.sendCommand(attachment, 'screenshot', payload, waitMs, undefined, undefined, undefined, onReceived))
        : { live: await this.sendCommand(attachment, 'screenshot', payload, this.dialogHeldTabs.isHeld(attachment) ? HOLD_CHECK_WAIT_MS : 30_000) };
      if (read === 'cached') {
        return this.cachedScreenshotResult(request, attachment, originDecision.origin);
      }
      const value = extractScreenshotBase64(read.live);
      return this.deps.result({
        context: request,
        profileId: attachment.profileId,
        targetId: attachment.targetId,
        action: 'screenshot',
        toolName: 'browser.screenshot',
        actionClass: 'read',
        decision: 'allowed',
        outcome: 'succeeded',
        summary: 'Captured fresh screenshot from selected existing Chrome tab',
        origin: originDecision.origin,
        url: attachment.url,
        data: value,
      });
    } catch (error) {
      // Reported, never answered from the cached copy (see snapshot).
      const message = error instanceof Error ? error.message : String(error);
      return this.deps.result({
        context: request,
        profileId: attachment.profileId,
        targetId: attachment.targetId,
        action: 'screenshot',
        toolName: 'browser.screenshot',
        actionClass: 'read',
        decision: 'allowed',
        outcome: 'failed',
        reason: message === 'browser_extension_screenshot_result_invalid'
          ? 'existing_tab_screenshot_unavailable'
          : this.dialogHeldTabs.readFailureReason(attachment, message),
        summary: attachment.screenshotBase64
          ? `Existing-tab live screenshot failed: ${message}`
          : `Existing-tab live screenshot failed and no cached screenshot is available: ${message}`,
        origin: originDecision.origin,
        url: attachment.url,
        data: null,
      });
    }
  }

  private cachedScreenshotResult(
    request: BrowserGatewayScreenshotRequest,
    attachment: BrowserExistingTabAttachment,
    origin: string | undefined,
  ): BrowserGatewayResult<string | null> {
    return this.deps.result({
      context: request,
      profileId: attachment.profileId,
      targetId: attachment.targetId,
      action: 'screenshot',
      toolName: 'browser.screenshot',
      actionClass: 'read',
      decision: 'allowed',
      outcome: 'succeeded',
      summary: 'Read cached screenshot from selected existing Chrome tab',
      origin,
      url: attachment.url,
      data: attachment.screenshotBase64,
    });
  }

  /** Re-attach a refreshed extension tab payload under the same channel identity. */
  attachRefreshedTab(
    input: Parameters<BrowserExtensionTabStore['attachTab']>[0],
    source: BrowserExistingTabAttachment,
  ): BrowserExistingTabAttachment {
    const options = refreshTabAttachOptions(source);
    return options
      ? this.deps.extensionTabStore.attachTab(input, options)
      : this.deps.extensionTabStore.attachTab(input);
  }
}
