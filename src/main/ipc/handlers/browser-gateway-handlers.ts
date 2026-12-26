import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { IPC_CHANNELS } from '@contracts/channels';
import {
  BrowserAccessibilitySnapshotRequestSchema,
  BrowserApprovalRequestLookupSchema,
  BrowserApprovalStatusRequestSchema,
  BrowserApproveRequestPayloadSchema,
  BrowserClickRequestSchema,
  BrowserEvaluateRequestSchema,
  BrowserCreateGrantRequestSchema,
  BrowserCreateProfileRequestSchema,
  BrowserDenyRequestPayloadSchema,
  BrowserDownloadFileRequestSchema,
  BrowserFillFormRequestSchema,
  BrowserListAuditLogRequestSchema,
  BrowserListApprovalRequestsRequestSchema,
  BrowserListGrantsRequestSchema,
  BrowserListTargetsRequestSchema,
  BrowserManualStepRequestSchema,
  BrowserNavigateRequestSchema,
  BrowserProfileRequestSchema,
  BrowserRequestGrantRequestSchema,
  BrowserRequestUserLoginRequestSchema,
  BrowserRevokeGrantRequestSchema,
  BrowserScreenshotRequestSchema,
  BrowserSelectRequestSchema,
  BrowserTargetRequestSchema,
  BrowserTypeRequestSchema,
  BrowserUpdateProfilePayloadSchema,
  BrowserUploadFileRequestSchema,
  BrowserWaitForRequestSchema,
} from '@contracts/schemas/browser';
import { validateIpcPayload } from '@contracts/schemas/common';
import type {
  BrowserApprovalRequest,
  BrowserApproveRequestPayload,
  BrowserDenyRequestPayload,
  BrowserDeviceLoginMetadata,
  BrowserGatewayResult,
  BrowserPermissionGrant,
} from '@contracts/types/browser';
import type { IpcResponse } from '../validated-handler';
import { getBrowserGatewayService } from '../../browser-gateway/browser-gateway-service';
import type { InstanceManager } from '../../instance/instance-manager';
import { getLogger } from '../../logging/logger';
import { getSessionAdmissionService } from '../../session/session-admission-service';
import { isBrowserDeviceLoginGenerationCurrent } from '../../browser-gateway/browser-device-login-capability';
import {
  findCredentialAccessSession,
  isCredentialAccessGrantReason,
  setCredentialAccessDecisionNotifier,
  setCredentialAccessSessionResolver,
} from '../../browser-gateway/browser-credential-access-session';

import { registerLiveTestBrowserPressInterruptionHandlers } from './live-test-browser-press-interruption-handlers';

const logger = getLogger('BrowserGatewayHandlers');

const EmptyPayloadSchema = z.object({}).strict().optional().default({});

type BrowserGatewayIpcPayload = Record<string, unknown>;

interface RegisterBrowserGatewayHandlersDeps {
  ensureTrustedSender?: (
    event: IpcMainInvokeEvent,
    channel: string,
  ) => IpcResponse | null;
  /**
   * Used to resume the originating agent turn after the user approves or denies
   * a Browser Gateway action in the renderer dialog. A browser tool call that
   * needs approval returns `requires_user` and ends the agent's turn; resolving
   * the approval only writes a grant, so without this nudge the idle agent never
   * retries. See {@link resumeInstanceAfterBrowserDecision}.
   */
  instanceManager?: InstanceManager;
}

export function registerBrowserGatewayHandlers(
  deps: RegisterBrowserGatewayHandlersDeps = {},
): void {
  registerLiveTestBrowserPressInterruptionHandlers({ ensureTrustedSender: deps.ensureTrustedSender });
  if (deps.instanceManager) {
    const manager = deps.instanceManager;
    const describeSession = (instanceId: string) => {
      const instance = manager.getInstance(instanceId);
      // Edit-and-resend retains its source in the instance map with the same
      // conversation identity. It no longer owns that conversation's consent.
      if (!instance || !instance.historyThreadId || instance.supersededBy ||
        instance.status === 'superseded' || instance.status === 'terminated' || instance.status === 'failed') return undefined;
      return {
        instanceId: instance.id,
        taskScope: `conversation:${instance.historyThreadId}`,
        sessionName: instance.displayName?.trim() || instance.aiTitle?.trim() || 'Session',
      };
    };
    setCredentialAccessSessionResolver(describeSession, () => manager.getAllInstances().flatMap((instance) => {
      const session = describeSession(instance.id);
      return session ? [session] : [];
    }));
    setCredentialAccessDecisionNotifier((approval) => {
      if (!approval.credentialAccess || (
        approval.status !== 'approved' && approval.status !== 'denied' && approval.status !== 'expired'
      )) return;
      const owner = findCredentialAccessSession(approval.credentialAccess.taskScope, approval.instanceId);
      if (!owner) return;
      resumeInstanceAfterBrowserDecision(manager, approval.status, approval.requestId, {
        decision: 'allowed', outcome: 'succeeded', data: { instanceId: owner.instanceId },
      });
    });
  }
  register(
    IPC_CHANNELS.BROWSER_LIST_PROFILES,
    EmptyPayloadSchema,
    (service, payload) => service.listProfiles(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_CREATE_PROFILE,
    BrowserCreateProfileRequestSchema,
    (service, payload) => service.createProfile(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_UPDATE_PROFILE,
    BrowserUpdateProfilePayloadSchema,
    (service, payload) => service.updateProfile(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_DELETE_PROFILE,
    BrowserProfileRequestSchema,
    (service, payload) => service.deleteProfile(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_OPEN_PROFILE,
    BrowserProfileRequestSchema,
    (service, payload) => service.openProfile(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_CLOSE_PROFILE,
    BrowserProfileRequestSchema,
    (service, payload) => service.closeProfile(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_LIST_TARGETS,
    BrowserListTargetsRequestSchema.optional().default({}),
    (service, payload) => service.listTargets(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_SELECT_TARGET,
    BrowserTargetRequestSchema,
    (service, payload) => service.selectTarget(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_NAVIGATE,
    BrowserNavigateRequestSchema,
    (service, payload) => service.navigate(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_CLICK,
    BrowserClickRequestSchema,
    (service, payload) => service.click(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_TYPE,
    BrowserTypeRequestSchema,
    (service, payload) => service.type(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_FILL_FORM,
    BrowserFillFormRequestSchema,
    (service, payload) => service.fillForm(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_SELECT,
    BrowserSelectRequestSchema,
    (service, payload) => service.select(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_UPLOAD_FILE,
    BrowserUploadFileRequestSchema,
    (service, payload) => service.uploadFile(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_DOWNLOAD_FILE,
    BrowserDownloadFileRequestSchema,
    (service, payload) => service.downloadFile(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_REQUEST_USER_LOGIN,
    BrowserRequestUserLoginRequestSchema,
    (service, payload) => service.requestUserLogin(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_PAUSE_FOR_MANUAL_STEP,
    BrowserManualStepRequestSchema,
    (service, payload) => service.pauseForManualStep(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_REQUEST_GRANT,
    BrowserRequestGrantRequestSchema,
    (service, payload) => service.requestGrant(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_GET_APPROVAL_STATUS,
    BrowserApprovalStatusRequestSchema,
    (service, payload) => service.getApprovalStatus(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_LIST_APPROVAL_REQUESTS,
    BrowserListApprovalRequestsRequestSchema.optional().default({}),
    (service, payload) => service.listApprovalRequests(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_GET_APPROVAL_REQUEST,
    BrowserApprovalRequestLookupSchema,
    (service, payload) => service.getApprovalRequest(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_APPROVE_REQUEST,
    BrowserApproveRequestPayloadSchema,
    (service, payload) => approveBrowserRequest(service, payload, deps.instanceManager),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_DENY_REQUEST,
    BrowserDenyRequestPayloadSchema,
    (service, payload) => denyBrowserRequest(service, payload, deps.instanceManager),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_CREATE_GRANT,
    BrowserCreateGrantRequestSchema,
    (service, payload) => service.createGrant(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_LIST_GRANTS,
    BrowserListGrantsRequestSchema.optional().default({}),
    (service, payload) => service.listGrants(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_REVOKE_GRANT,
    BrowserRevokeGrantRequestSchema,
    (service, payload) => service.revokeGrant(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_SNAPSHOT,
    BrowserTargetRequestSchema,
    (service, payload) => service.snapshot(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_ACCESSIBILITY_SNAPSHOT,
    BrowserAccessibilitySnapshotRequestSchema,
    (service, payload) => service.accessibilitySnapshot(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_EVALUATE,
    BrowserEvaluateRequestSchema,
    (service, payload) => service.evaluate(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_SCREENSHOT,
    BrowserScreenshotRequestSchema,
    (service, payload) => service.screenshot(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_CONSOLE_MESSAGES,
    BrowserTargetRequestSchema,
    (service, payload) => service.consoleMessages(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_NETWORK_REQUESTS,
    BrowserTargetRequestSchema,
    (service, payload) => service.networkRequests(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_WAIT_FOR,
    BrowserWaitForRequestSchema,
    (service, payload) => service.waitFor(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_GET_AUDIT_LOG,
    BrowserListAuditLogRequestSchema.optional().default({}),
    (service, payload) => service.getAuditLog(payload),
    deps,
  );
  register(
    IPC_CHANNELS.BROWSER_GET_HEALTH,
    EmptyPayloadSchema,
    (service, payload) => service.getHealth(payload),
    deps,
  );

  // Best-effort refire for a resume nudge suppressed by admitAutomatedWrite
  // (the instance was mid-interrupt/respawn/quota-park when the approval
  // decision resolved). Registered once per process; last registration wins,
  // matching every other admission-service redelivery handler.
  if (deps.instanceManager) {
    const instanceManager = deps.instanceManager;
    getSessionAdmissionService().registerRedeliveryHandler('browser-gateway', (ctx) => {
      if (ctx.sourceMetadata && Object.hasOwn(ctx.sourceMetadata, 'deviceLogin') &&
        !currentDeviceLoginResume(ctx.instanceId, ctx.sourceMetadata['deviceLogin'])) {
        getSessionAdmissionService().markFailed(ctx.admissionId, 'device_login_owner_no_longer_current');
        return;
      }
      void instanceManager
        .sendInput(ctx.instanceId, ctx.message, undefined, { automatedInput: true, internalSource: 'browser-gateway' })
        .then(() => getSessionAdmissionService().markDelivered(ctx.admissionId))
        .catch((error: unknown) => {
          getSessionAdmissionService().markFailed(
            ctx.admissionId,
            error instanceof Error ? error.message : String(error),
          );
          logger.warn('Browser gateway resume redelivery failed', {
            instanceId: ctx.instanceId,
            admissionId: ctx.admissionId,
            error: error instanceof Error ? error.message : String(error),
          });
        });
    });
  }
}

function register<TPayload extends BrowserGatewayIpcPayload>(
  channel: string,
  schema: z.ZodSchema<TPayload>,
  call: (
    service: ReturnType<typeof getBrowserGatewayService>,
    payload: TPayload,
  ) => Promise<unknown>,
  deps: RegisterBrowserGatewayHandlersDeps,
): void {
  ipcMain.handle(
    channel,
    async (event: IpcMainInvokeEvent, payload: unknown): Promise<IpcResponse> => {
      try {
        const trustError = deps.ensureTrustedSender?.(event, channel);
        if (trustError) {
          return trustError;
        }
        const validated = validateIpcPayload(schema, payload, channel);
        return {
          success: true,
          data: await call(getBrowserGatewayService(), validated),
        };
      } catch (error) {
        return {
          success: false,
          error: {
            code: 'BROWSER_GATEWAY_FAILED',
            message: error instanceof Error ? error.message : String(error),
            timestamp: Date.now(),
          },
        };
      }
    },
  );
}

type BrowserGatewayApprovals = Pick<ReturnType<typeof getBrowserGatewayService>,
  'approveRequest' | 'denyRequest' | 'getApprovalRequest' | 'secretRecoveryCompletion'>;

/** The person's Allow, from the desktop or the phone: applies it, then wakes the asking session once. */
export async function approveBrowserRequest(
  service: BrowserGatewayApprovals,
  payload: BrowserApproveRequestPayload,
  instanceManager: InstanceManager | undefined,
): Promise<BrowserGatewayResult<BrowserPermissionGrant | null>> {
  const result = await service.approveRequest(payload);
  if (payload.secretRecovery) {
    // The approval only starts the recovery; wake the agent when Harness has finished it.
    if (result.decision === 'allowed' && result.outcome === 'succeeded') {
      void service.secretRecoveryCompletion(payload.requestId)?.then((approval) => {
        if (approval) resumeInstanceAfterSecretRecovery(instanceManager, approval);
      }).catch((error: unknown) => logger.warn('Could not wake the session after browser access recovery', {
        requestId: payload.requestId, error: error instanceof Error ? error.message : String(error),
      }));
    }
  } else if (payload.deviceLogin && result.decision === 'allowed' && result.outcome === 'succeeded') {
    // Device approval creates no reusable grant. Read its trusted owner from the
    // resolved request, never from renderer-authored approval payload fields.
    const approval = await service.getApprovalRequest({ requestId: payload.requestId });
    if (approval.data?.deviceLogin && approval.data.status === 'approved') {
      resumeInstanceAfterBrowserDecision(instanceManager, 'approved', payload.requestId, approval);
    }
  } else if (!isCredentialAccessGrantReason(result.data?.reason)) {
    // Saved-login and new-login decisions wake the agent through notifyCredentialAccessDecision;
    // an Approve press on one the setting already approved must not wake it again.
    resumeInstanceAfterBrowserDecision(instanceManager, 'approved', payload.requestId, result);
  }
  return result;
}

/** The person's Deny, from the desktop or the phone. */
export async function denyBrowserRequest(
  service: BrowserGatewayApprovals,
  payload: BrowserDenyRequestPayload,
  instanceManager: InstanceManager | undefined,
): Promise<BrowserGatewayResult<BrowserApprovalRequest | null>> {
  const result = await service.denyRequest(payload);
  if (!result.data?.credentialAccess) {
    resumeInstanceAfterBrowserDecision(instanceManager, 'denied', payload.requestId, result);
  }
  return result;
}

/**
 * Resume the originating agent turn after the user resolves a Browser Gateway
 * approval in the renderer dialog.
 *
 * A browser tool call that needs approval returns `requires_user` and the agent
 * ends its turn (there is nothing for it to do but wait). The user then clicks
 * Approve/Deny, which only writes a grant + resolves the request record — it
 * does not touch the now-idle CLI process. Without a nudge the agent never
 * retries, and the user has to manually type a message to wake it (the reported
 * bug). This delivers that nudge automatically.
 *
 * Intentionally scoped to a person's decision (desktop or phone): an agent that calls
 * `browser.approve_request` itself arrives via the RPC server, not this handler,
 * so it is naturally excluded. Failures are swallowed (logged only) — resuming
 * the turn must never fail the approval IPC response, and the grant is already
 * persisted regardless. Uses the user-typed `sendInput` path (no
 * `autoContinuation`) so it retains the user-input context-budget behavior,
 * rather than hard-blocking at high context.
 */
function resumeInstanceAfterBrowserDecision(
  instanceManager: InstanceManager | undefined,
  decision: 'approved' | 'denied' | 'expired',
  requestId: string,
  result: unknown,
): void {
  if (!instanceManager) {
    return;
  }

  const typed = result as BrowserGatewayResult<{ instanceId?: string; deviceLogin?: BrowserDeviceLoginMetadata } | null> | undefined;
  // Only resume when the decision actually took effect. Not-found / no-longer-
  // pending branches return `decision: 'denied'` with `outcome: 'not_run'`.
  if (!typed || typed.decision !== 'allowed' || typed.outcome !== 'succeeded') {
    return;
  }

  const instanceId = typed.data?.instanceId;
  if (!instanceId) {
    return;
  }
  const device = typed.data?.deviceLogin;
  const deviceLogin = device ? { ownerSessionId: device.ownerSessionId,
    ownerGeneration: device.ownerGeneration, expiresAt: device.expiresAt } : undefined;
  if (deviceLogin && !currentDeviceLoginResume(instanceId, deviceLogin)) return;

  const message = decision === 'approved'
    ? `Browser Gateway approval request ${requestId} was approved by the user. Retry the action this request authorises and continue. Re-check the page before treating sign-in as complete. A manual handoff does not grant access to a saved login.`
    : decision === 'denied'
      ? `Browser Gateway approval request ${requestId} was denied by the user or cancelled. Do not retry this denied browser action; continue without it.`
      : `Browser Gateway approval request ${requestId} expired or its permission was revoked. It no longer grants permission. Request access again with browser.request_credential_access if it is still needed (purposes ["register"] for a new login, ["secret_fill"] for one named vault field).`;

  deliverBrowserResume(instanceManager, instanceId, requestId, message,
    { decision, requestId, ...(deviceLogin ? { deviceLogin } : {}) }, deviceLogin);
}

/**
 * Wake the agent once an approved secret-protection recovery has finished
 * (recovered or not). Fixed states and codes only; the agent reads the
 * result and next step by calling the tool again with the request id.
 */
function resumeInstanceAfterSecretRecovery(
  instanceManager: InstanceManager | undefined,
  approval: BrowserApprovalRequest,
): void {
  const progress = approval.secretRecoveryProgress;
  // A stopped or closed session (approval expired) is not woken: Stop ends the task's continuation.
  if (!instanceManager || !approval.secretRecovery || approval.status !== 'approved' || !progress
    || progress.state === 'running') return;
  const message = `Browser access recovery ${approval.requestId} finished: ${progress.state} (${progress.reasonCode}). `
    + 'Call browser.recover_secret_observation again with this requestId for the result and next step.';
  deliverBrowserResume(instanceManager, approval.instanceId, approval.requestId, message,
    { decision: 'approved', requestId: approval.requestId, secretRecovery: progress.state }, undefined);
}

function deliverBrowserResume(
  instanceManager: InstanceManager,
  instanceId: string,
  requestId: string,
  message: string,
  sourceMetadata: Record<string, unknown>,
  deviceLogin: { ownerSessionId: string; ownerGeneration: string; expiresAt: number } | undefined,
): void {
  const decision = sourceMetadata['decision'];
  // A5: re-check live instance state — the agent's turn may have moved on
  // (interrupted, respawning, quota-parked) between the approval dialog
  // resolving and this nudge firing. Suppressed nudges are refired on the
  // next ready edge (see the redelivery handler registered in
  // registerBrowserGatewayHandlers) rather than dropped, since leaving the
  // agent stuck without knowing to retry is worse than a delayed nudge.
  const outcome = getSessionAdmissionService().admitAutomatedWrite({
    instanceId,
    origin: 'browser-gateway',
    message,
    sourceMetadata,
    requireReadyForInput: true,
    coalesceKey: `browser-approval-resume:${requestId}`,
  });
  if (outcome.kind === 'suppressed') {
    logger.info('Browser gateway resume nudge suppressed pending instance readiness', {
      instanceId,
      decision,
      reason: outcome.reason,
      admissionId: outcome.admissionId,
    });
    return;
  }

  if (deviceLogin && !currentDeviceLoginResume(instanceId, deviceLogin)) {
    getSessionAdmissionService().markFailed(outcome.admissionId, 'device_login_owner_no_longer_current');
    return;
  }
  void instanceManager.sendInput(instanceId, message, undefined, { automatedInput: true, internalSource: 'browser-gateway' })
    .then(() => getSessionAdmissionService().markDelivered(outcome.admissionId))
    .catch((error) => {
      getSessionAdmissionService().markFailed(
        outcome.admissionId,
        error instanceof Error ? error.message : String(error),
      );
      logger.warn('Failed to resume instance after browser approval decision', {
        instanceId,
        decision,
        error: error instanceof Error ? error.message : String(error),
      });
    });
}

function currentDeviceLoginResume(instanceId: string, value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const metadata = value as Record<string, unknown>;
  return metadata['ownerSessionId'] === instanceId && typeof metadata['ownerGeneration'] === 'string' &&
    typeof metadata['expiresAt'] === 'number' && Number.isSafeInteger(metadata['expiresAt']) &&
    metadata['expiresAt'] > Date.now() &&
    isBrowserDeviceLoginGenerationCurrent(instanceId, metadata['ownerGeneration']);
}
