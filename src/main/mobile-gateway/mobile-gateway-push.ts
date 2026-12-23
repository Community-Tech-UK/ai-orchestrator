import * as os from 'os';
import { crossPlatformBasename } from '../../shared/utils/cross-platform-path';
import {
  isInstanceStatus,
  liveActivityStatusKey,
  presentInstanceStatus,
} from '../../shared/attention/instance-status-presentation';
import {
  MOBILE_OWNER_PROFILE_ID,
  type MobilePromptDto,
} from '../../shared/types/mobile-gateway.types';
import type { ApnsAlert, ApnsSendResult, MobileApnsSender } from './mobile-apns-sender';
import type { MobileDeviceRegistry } from './mobile-device-registry';
import { isOwnerOnlyPrompt } from './mobile-gateway-prompt-store';
import type { SubsystemLogger } from '../logging/logger';

interface PushInstanceSource {
  getInstance(id: string): {
    displayName?: string;
    workingDirectory?: string;
  } | undefined;
}

interface MobileGatewayPushDeps {
  apnsSender: MobileApnsSender;
  registry: MobileDeviceRegistry;
  instanceManager: PushInstanceSource | null;
  /** The person a session belongs to; their phones alone hear about it. */
  profileOfInstance(instanceId: string): string;
  logger: SubsystemLogger;
}

const LIVE_ACTIVITY_THROTTLE_MS = 15_000;
interface PendingLiveActivity {
  timer: ReturnType<typeof setTimeout> | null;
  lastSentAt: number;
  pending: { deps: MobileGatewayPushDeps; status: string } | null;
}
const liveActivityThrottle = new Map<string, PendingLiveActivity>();

function invalidDeviceToken(result: ApnsSendResult): boolean {
  return result.status === 410 || (
    result.status === 400 && (result.reason === 'BadDeviceToken' || result.reason === 'Unregistered')
  );
}

/**
 * Push to one person's phones. `profileId` is required so every alert names
 * who it is for: a session's alerts go to that session's person, and
 * Harness-wide alerts to the owner.
 */
function sendPersonalizedAlerts(
  deps: MobileGatewayPushDeps,
  profileId: string,
  build: (hostDeviceId: string) => ApnsAlert,
  logMessage: string,
): void {
  const targets = deps.registry.apnsTargets(profileId);
  if (targets.length === 0) return;
  void Promise.all(targets.map(async ({ deviceId, token }) => {
    const results = await deps.apnsSender.send([token], build(deviceId));
    for (const result of results) {
      if (invalidDeviceToken(result)) deps.registry.clearApnsToken(result.deviceToken);
    }
  })).catch((err) => deps.logger.debug(logMessage, {
    error: err instanceof Error ? err.message : String(err),
  }));
}

export function sendMobilePromptPush(deps: MobileGatewayPushDeps, prompt: MobilePromptDto): void {
  try {
    const sender = deps.apnsSender;
    if (!sender.isConfigured()) return;
    const instance = deps.instanceManager?.getInstance(prompt.instanceId);
    const where = instance?.workingDirectory
      ? crossPlatformBasename(instance.workingDirectory)
      : '';
    const agent = instance?.displayName || 'Agent';
    const needsOk = presentInstanceStatus('waiting_for_permission').label;
    const title =
      prompt.kind === 'permission'
        ? prompt.toolName
          ? `${prompt.toolName}: ${needsOk}`
          : needsOk
        : prompt.title;
    const body = where ? `${agent} · ${where}` : agent;
    // Browser and protected-change approvals are the owner's, whichever session asked.
    const profileId = isOwnerOnlyPrompt(prompt)
      ? MOBILE_OWNER_PROFILE_ID
      : deps.profileOfInstance(prompt.instanceId);
    sendPersonalizedAlerts(deps, profileId, (hostDeviceId) => ({
        title,
        body,
        // Browser and protected-change approvals have no Approve/Deny buttons on the alert: they are read on the card
        // first, and each is answered on its own route, which the alert's buttons don't use.
        category: isOwnerOnlyPrompt(prompt) ? 'AIO_PROTECTED_APPROVAL' : 'AIO_APPROVAL',
        threadId: prompt.instanceId,
        data: {
          instanceId: prompt.instanceId,
          requestId: prompt.requestId,
          kind: prompt.kind,
          // Lets a multi-host phone route one-tap Approve/Deny to this Mac.
          host: os.hostname(),
          hostDeviceId,
        },
      }), 'APNs send failed');
  } catch (err) {
    deps.logger.debug('sendPush threw', { error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * Instance status → the coarse key the Live Activity widget colours by.
 *
 * This stays a small fixed vocabulary on purpose: phones built earlier colour
 * by exactly these keys, and the widget translates a key into the shared status
 * words itself. A question is `waiting`, not `needs approval`. The mapping comes
 * from the one status presenter; an unrecognised status (a newer app, a stale
 * snapshot) keeps the old default of `working`.
 */
export function liveActivityStatusLabel(status: string): string {
  return isInstanceStatus(status) ? liveActivityStatusKey(status) : 'working';
}

/**
 * The exact words for the same status ("Thinking", "Restarting", "Asleep",
 * "Stopped"), sent beside the key as `displayLabel`. The key is too coarse to
 * carry them: it folds Thinking and Restarting into `working` and Asleep and
 * Stopped into `idle`. A widget built before this field existed ignores it and
 * keeps translating the key; a rebuilt one shows these words as sent.
 */
export function liveActivityDisplayLabel(status: string): string {
  return presentInstanceStatus(isInstanceStatus(status) ? status : 'busy').label;
}

/**
 * Refresh (or end) the lock-screen Live Activity for an instance on any status
 * change. Tokens only exist while a phone has an activity running for the
 * session, so this is a no-op for everyone else.
 */
export function sendMobileLiveActivityPush(
  deps: MobileGatewayPushDeps,
  instanceId: string,
  status: string,
  event: 'update' | 'end' = 'update',
): void {
  if (event === 'end') {
    const state = liveActivityThrottle.get(instanceId);
    if (state?.timer) clearTimeout(state.timer);
    liveActivityThrottle.delete(instanceId);
    performLiveActivityPush(deps, instanceId, status, event);
    return;
  }
  const now = Date.now();
  const state = liveActivityThrottle.get(instanceId);
  if (!state || now - state.lastSentAt >= LIVE_ACTIVITY_THROTTLE_MS) {
    liveActivityThrottle.set(instanceId, { timer: null, lastSentAt: now, pending: null });
    performLiveActivityPush(deps, instanceId, status, event);
    return;
  }
  state.pending = { deps, status };
  if (state.timer) return;
  state.timer = setTimeout(() => {
    state.timer = null;
    const pending = state.pending;
    state.pending = null;
    if (!pending) return;
    state.lastSentAt = Date.now();
    performLiveActivityPush(pending.deps, instanceId, pending.status, 'update');
  }, Math.max(0, LIVE_ACTIVITY_THROTTLE_MS - (now - state.lastSentAt)));
  state.timer.unref?.();
}

function performLiveActivityPush(
  deps: MobileGatewayPushDeps,
  instanceId: string,
  status: string,
  event: 'update' | 'end',
): void {
  try {
    const sender = deps.apnsSender;
    if (!sender.isConfigured()) return;
    const targets = deps.registry.liveActivityTargetsFor(
      instanceId,
      deps.profileOfInstance(instanceId),
    );
    if (targets.length === 0) return;
    const instance = deps.instanceManager?.getInstance(instanceId);
    const where = instance?.workingDirectory
      ? crossPlatformBasename(instance.workingDirectory)
      : '';
    const nowSeconds = Math.floor(Date.now() / 1000);
    void Promise.all(targets.map(async ({ deviceId, token }) => {
      const results = await sender.sendLiveActivity([token], {
        event,
        contentState: {
          status: liveActivityStatusLabel(status),
          displayLabel: liveActivityDisplayLabel(status),
          displayTone: presentInstanceStatus(isInstanceStatus(status) ? status : 'busy').tone,
          detail: where,
          hostDeviceId: deviceId,
        },
        collapseId: `live-${instanceId}`.slice(0, 64),
        // Grey the activity out if no update lands within 30 minutes.
        staleDate: nowSeconds + 30 * 60,
        ...(event === 'end' ? { dismissalDate: nowSeconds + 5 * 60 } : {}),
      });
      for (const result of results) {
        if (invalidDeviceToken(result)) deps.registry.clearLiveActivityToken(result.deviceToken);
      }
    })).catch((err) => deps.logger.debug('Live Activity send failed', {
      error: err instanceof Error ? err.message : String(err),
    }));
  } catch (err) {
    deps.logger.debug('sendLiveActivityPush threw', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export interface BrowserEscalationPushInput {
  escalationId: string;
  kind: string;
  profileId: string;
  campaignId?: string;
  /** Human-readable hard-stop reason. Must never contain a secret or code. */
  reason: string;
}

/**
 * Page the phone when an unattended browser campaign parks a hard stop
 * (captcha, failed re-login, unfamiliar declaration, …). The night's other
 * work continues; this is the "triage me in the morning (or now)" signal.
 */
export function sendBrowserEscalationPush(
  deps: MobileGatewayPushDeps,
  escalation: BrowserEscalationPushInput,
): void {
  try {
    const sender = deps.apnsSender;
    if (!sender.isConfigured()) return;
    const kindLabel = escalation.kind.replace(/_/g, ' ');
    sendPersonalizedAlerts(deps, MOBILE_OWNER_PROFILE_ID, (hostDeviceId) => ({
        title: `Browser agent parked: ${kindLabel}`,
        body: escalation.reason.slice(0, 160),
        category: 'AIO_BROWSER_ESCALATION',
        threadId: escalation.campaignId ?? escalation.profileId,
        data: {
          escalationId: escalation.escalationId,
          kind: 'browser_escalation',
          host: os.hostname(),
          hostDeviceId,
        },
      }), 'APNs escalation send failed');
  } catch (err) {
    deps.logger.debug('sendBrowserEscalationPush threw', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Tell the owner's paired phones that this Harness invites them to pair with a home base. The alert names the
 * home base and carries only the invitation id; the one-time code is made when the phone accepts.
 */
export function sendMobilePairingInvitationPush(
  deps: MobileGatewayPushDeps,
  invitation: { id: string; homeBase: string },
): void {
  try {
    if (!deps.apnsSender.isConfigured()) return;
    sendPersonalizedAlerts(deps, MOBILE_OWNER_PROFILE_ID, (hostDeviceId) => ({
      title: `Pair with ${invitation.homeBase}?`,
      body: 'Tap to pair this phone with it. The invitation runs out in 10 minutes.',
      category: 'AIO_PAIRING_INVITATION',
      threadId: `pairing-${invitation.id}`,
      data: {
        invitationId: invitation.id,
        kind: 'pairing_invitation',
        host: os.hostname(),
        hostDeviceId,
      },
    }), 'APNs pairing invitation send failed');
  } catch (err) {
    deps.logger.debug('sendMobilePairingInvitationPush threw', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/** `question`, when given, is the agent's own question: the alert then says the session needs the user. */
export function sendMobileCompletionPush(
  deps: MobileGatewayPushDeps,
  instanceId: string,
  question?: string,
): void {
  try {
    const sender = deps.apnsSender;
    if (!sender.isConfigured()) return;
    const instance = deps.instanceManager?.getInstance(instanceId);
    const where = instance?.workingDirectory
      ? crossPlatformBasename(instance.workingDirectory)
      : '';
    const agent = instance?.displayName || 'Agent';
    sendPersonalizedAlerts(deps, deps.profileOfInstance(instanceId), (hostDeviceId) => ({
        title: question ? `${agent} needs you` : `${agent} finished`,
        body: question ? question.slice(0, 160)
          : where ? `${presentInstanceStatus('idle').label} · ${where}` : 'Ready for your next message',
        category: 'AIO_COMPLETE',
        threadId: instanceId,
        collapseId: `status-${instanceId}`.slice(0, 64),
        data: {
          instanceId,
          kind: 'completion',
          host: os.hostname(),
          hostDeviceId,
        },
      }), 'APNs completion send failed');
  } catch (err) {
    deps.logger.debug('sendCompletionPush threw', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export function clearMobilePushThrottle(): void {
  for (const state of liveActivityThrottle.values()) {
    if (state.timer) clearTimeout(state.timer);
  }
  liveActivityThrottle.clear();
}

/** Quota/account identifiers deliberately never enter APNs. */
export function sendMobileQuotaPush(deps: MobileGatewayPushDeps): void {
  try {
    if (!deps.apnsSender.isConfigured()) return;
    sendPersonalizedAlerts(deps, MOBILE_OWNER_PROFILE_ID, hostDeviceId => ({
      title: 'Usage limit reached',
      body: 'Open Harness to check usage and reset times.',
      data: { kind: 'quota', hostDeviceId },
    }), 'APNs usage send failed');
  } catch (err) {
    deps.logger.debug('Usage push failed', { error: err instanceof Error ? err.message : String(err) });
  }
}

/** Generic by design: automation prompts, paths and failure details never enter APNs. */
export function sendMobileAutomationFailurePush(
  deps: MobileGatewayPushDeps,
  failure: { automationId: string; runId: string },
): void {
  try {
    if (!deps.apnsSender.isConfigured()) return;
    sendPersonalizedAlerts(deps, MOBILE_OWNER_PROFILE_ID, hostDeviceId => ({
      title: 'Automation failed',
      body: 'Open Harness to review the failed run.',
      category: 'AIO_AUTOMATION_FAILED',
      threadId: failure.automationId,
      collapseId: `automation-${failure.runId}`.slice(0, 64),
      data: {
        kind: 'automation_failed',
        automationId: failure.automationId,
        runId: failure.runId,
        hostDeviceId,
      },
    }), 'APNs automation failure send failed');
  } catch (err) {
    deps.logger.debug('Automation failure push failed', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export function sendMobileLoopPush(
  deps: MobileGatewayPushDeps,
  run: { id: string; status: string },
  kind: 'completed' | 'failed' | 'needs-review',
): void {
  const title = kind === 'completed' ? 'Loop finished'
    : kind === 'needs-review' ? 'Loop needs you'
      : 'Loop failed';
  try {
    if (!deps.apnsSender.isConfigured()) return;
    sendPersonalizedAlerts(deps, MOBILE_OWNER_PROFILE_ID, (hostDeviceId) => ({
      title,
      body: 'Open Harness to see the loop.',
      category: 'AIO_LOOP',
      threadId: run.id,
      collapseId: `loop-${run.id}`.slice(0, 64),
      data: { kind: 'loop', loopRunId: run.id, status: run.status, hostDeviceId },
    }), 'APNs loop send failed');
  } catch (err) {
    deps.logger.debug('Loop push failed', { error: err instanceof Error ? err.message : String(err) });
  }
}

export function sendMobilePlanQueuePush(
  deps: MobileGatewayPushDeps,
  itemId: string,
  waitingFor: 'answer' | 'direct-change-choice',
): void {
  const choice = waitingFor === 'direct-change-choice';
  try {
    if (!deps.apnsSender.isConfigured()) return;
    sendPersonalizedAlerts(deps, MOBILE_OWNER_PROFILE_ID, (hostDeviceId) => ({
      title: choice ? 'Plan Queue needs your choice' : 'Plan Queue needs your answer',
      body: choice
        ? 'A job would undo a change made directly on the branch. Open Harness to choose which version to keep.'
        : 'Open Harness to answer the question.',
      category: 'AIO_PLAN_QUEUE',
      threadId: itemId,
      collapseId: `plan-queue-${itemId}`.slice(0, 64),
      data: { kind: 'plan-queue', itemId, hostDeviceId },
    }), 'APNs plan queue send failed');
  } catch (err) {
    deps.logger.debug('Plan queue push failed', { error: err instanceof Error ? err.message : String(err) });
  }
}

export function sendMobileDocReviewPush(deps: MobileGatewayPushDeps, reviewId: string): void {
  try {
    if (!deps.apnsSender.isConfigured()) return;
    sendPersonalizedAlerts(deps, MOBILE_OWNER_PROFILE_ID, (hostDeviceId) => ({
      title: 'Document review is ready',
      body: 'Open Harness to approve or reject it.',
      category: 'AIO_DOC_REVIEW',
      threadId: reviewId,
      collapseId: `doc-review-${reviewId}`.slice(0, 64),
      data: { kind: 'doc-review', reviewId, hostDeviceId },
    }), 'APNs doc review send failed');
  } catch (err) {
    deps.logger.debug('Doc review push failed', { error: err instanceof Error ? err.message : String(err) });
  }
}

export function _resetMobilePushThrottleForTesting(): void {
  clearMobilePushThrottle();
}
