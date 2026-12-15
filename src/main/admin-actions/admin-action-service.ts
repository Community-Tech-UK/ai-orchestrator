import { randomUUID } from 'node:crypto';
import { getLogger } from '../logging/logger';
import {
  AdminActionResultSchema,
  describeAdminAction,
  parseAdminActionRequest,
  type AdminActionRequest,
  type AdminActionResult,
} from './admin-action-allow-list';

const logger = getLogger('AdminActions');

const APPROVAL_TIMEOUT_MS = 5 * 60_000;

export const ADMIN_ACTIONS_SETTING_OFF = 'Administrator actions are off. James turns them on in Settings, Advanced, Security, "Administrator actions".';

/**
 * How the route ended, in words that are safe to show. Failure messages are fixed text. `output` is only what a
 * read-only action asked the machine for, already size-limited and cleaned of the password; it is never logged.
 */
export type AdminRouteOutcome = { ok: true; output?: string } | { ok: false; message: string };

export interface AdminActionOperations {
  isEnabled(): boolean;
  /** Resolves true only when the operator approved it in Harness; auto-approval never counts. */
  requestApproval(instanceId: string, request: AdminActionRequest, signal?: AbortSignal): Promise<boolean>;
  /** Carries out an allow-listed, validated request on its machine. */
  run(request: AdminActionRequest): Promise<AdminRouteOutcome>;
}

type AuditEvent = 'refused' | 'not_approved' | 'started' | 'succeeded' | 'failed';

/**
 * Who asked, which allow-listed action, and how it ended. Never a password, command output or file contents.
 * (Harness has no separate audit store for settings or other changes; they are recorded as log lines the same way.)
 */
function audit(event: AuditEvent, instanceId: string, fields: Record<string, unknown>): void {
  logger.info('Administrator action', { event, requestedBySession: instanceId, at: new Date().toISOString(), ...fields });
}

/**
 * The one way an agent can ask for an administrator action. Order matters and is tested: the request must be on
 * the allow-list, the setting must be on, and James must approve, all before anything is elevated or contacted.
 */
export async function runAdminAction(
  instanceId: string,
  payload: unknown,
  signal: AbortSignal | undefined,
  operations: AdminActionOperations,
): Promise<AdminActionResult> {
  let request: AdminActionRequest;
  try {
    request = parseAdminActionRequest(payload);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'That is not an allowed administrator action.';
    audit('refused', instanceId, { reason: 'not_allow_listed' });
    throw new Error(`Refused: ${message}`);
  }
  const fields = { node: request.node, action: request.action, ...(request.path === undefined ? {} : { path: request.path }) };

  if (!operations.isEnabled()) {
    audit('refused', instanceId, { ...fields, reason: 'setting_off' });
    throw new Error(ADMIN_ACTIONS_SETTING_OFF);
  }
  if (!(await operations.requestApproval(instanceId, request, signal))) {
    audit('not_approved', instanceId, fields);
    throw new Error('Nothing was changed: the request was not approved in Harness.');
  }
  signal?.throwIfAborted();

  audit('started', instanceId, { ...fields, approvedBy: 'user' });
  const outcome = await operations.run(request).catch((error: unknown): AdminRouteOutcome => ({
    ok: false,
    message: error instanceof Error ? error.message : 'The administrator action failed.',
  }));
  if (!outcome.ok) {
    audit('failed', instanceId, { ...fields, approvedBy: 'user', outcome: outcome.message });
    throw new Error(outcome.message);
  }
  audit('succeeded', instanceId, { ...fields, approvedBy: 'user' });
  return AdminActionResultSchema.parse({ node: request.node, action: request.action, summary: describeAdminAction(request).done, ...(outcome.output === undefined ? {} : { output: outcome.output }) });
}

/** The real approval, settings, vault and routes. Loaded lazily to keep them out of the RPC server's module graph. */
export async function defaultAdminActionOperations(): Promise<AdminActionOperations> {
  const [{ getPermissionRegistry }, { getSettingsManager }] = await Promise.all([
    import('../orchestration/permission-registry'),
    import('../core/config/settings-manager'),
  ]);
  return {
    isEnabled: () => getSettingsManager().get('agentAdminActionsEnabled') === true,
    requestApproval: async (instanceId, request, signal) => {
      signal?.throwIfAborted();
      const registry = getPermissionRegistry();
      const id = `admin_action_${randomUUID()}`;
      const cancel = (): void => { registry.resolve(id, false, 'cancelled'); };
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        const decision = await registry.requestPermission({
          id,
          instanceId,
          action: 'admin_action_run',
          description: describeAdminAction(request).ask,
          details: { node: request.node, action: request.action, ...(request.path === undefined ? {} : { path: request.path }) },
          createdAt: Date.now(),
          timeoutMs: APPROVAL_TIMEOUT_MS,
        });
        return decision.granted && decision.decidedBy === 'user';
      } finally {
        signal?.removeEventListener('abort', cancel);
      }
    },
    run: async (request) => (await import('./admin-action-routes')).runAdminRoute(request),
  };
}
