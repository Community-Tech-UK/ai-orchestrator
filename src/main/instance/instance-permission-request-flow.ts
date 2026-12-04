import { getLogger } from '../logging/logger';
import { generateId } from '../../shared/utils/id-generator';
import type { Instance, OutputMessage } from '../../shared/types/instance.types';
import { getPermissionEnforcer } from '../security/permission-enforcer';
import { areAgentSecretCardRequestsAllowed } from '../secrets/secret-card-policy';
import { type PermissionRequest } from '../security/permission-manager';
import {
  loadOptionalProjectRules,
  mapCliPermissionActionToScope,
  normalizeRequestedPath,
  toPermissionGateMetadata,
} from './instance-permissions-facade';
import { maybeAdjudicateDeferredPermission, resetAdjudicatorBreaker } from '../security/approval-adjudicator';
import { getToolExecutionGate, type ToolExecutionGateDecision } from '../security/tool-execution-gate';
import type { InstanceContextPort } from './instance-context-port';
import { deferredPermissionResource } from './deferred-permission-resource';
import type { ResumeDeferredOptions } from './lifecycle/deferred-permission-options';

const logger = getLogger('InstanceManager');

export interface InstancePermissionRequestHost {
  getInstance(id: string): Instance | undefined;
  sendInputResponse(instanceId: string, response: string, permissionKey?: string): Promise<void>;
  resumeAfterDeferredPermission(instanceId: string, approved: boolean, options?: Pick<ResumeDeferredOptions, 'requestId' | 'denyNote' | 'autoReason'>): Promise<void>;
  addToOutputBuffer(instance: Instance, msg: OutputMessage): void;
  publishOutput(instanceId: string, message: OutputMessage): void;
  emit(event: string, payload: unknown): boolean;
  getContext(): InstanceContextPort;
}

export interface InputRequiredPayload {
  instanceId: string;
  requestId: string;
  prompt: string;
  timestamp: number;
  metadata?: Record<string, unknown>;
}

/**
 * Input-required permission gating for InstanceManager.
 * Pending-request bookkeeping, auto-allow/deny, and lifecycle events live here;
 * the manager remains the EventEmitter / send-resume host.
 */
const SECRET_REQUESTS_DISABLED_REASON =
  'workspace secret requests are turned off in Settings.';

export class InstancePermissionRequestFlow {
  private readonly pendingByInputId = new Map<string, PermissionRequest>();

  constructor(private readonly host: InstancePermissionRequestHost) {}

  async handleInputRequired(payload: InputRequiredPayload): Promise<void> {
    try { await this.handleInputRequiredInternal(payload); }
    catch (error) {
      if (payload.metadata?.['live'] !== true) throw error;
      logger.warn('Live permission gate failed closed', { instanceId: payload.instanceId, requestId: payload.requestId });
      try {
        await this.host.resumeAfterDeferredPermission(payload.instanceId, false, {
          requestId: payload.requestId, autoReason: 'Harness could not evaluate this call. Continue without it or try another way.',
        });
      } catch { logger.error('Unable to deliver live permission gate refusal'); }
      this.clearPending(payload.instanceId, payload.requestId);
    }
  }

  private async handleInputRequiredInternal(payload: InputRequiredPayload): Promise<void> {
    const instance = this.host.getInstance(payload.instanceId);
    const workingDirectory = instance?.workingDirectory || process.cwd();

    loadOptionalProjectRules(workingDirectory);

    const meta: Record<string, unknown> = payload.metadata || {};
    const metaType = String(meta['type'] || '');
    const approvalTraceId = typeof meta['approvalTraceId'] === 'string'
      ? String(meta['approvalTraceId'])
      : `approval-manager-${payload.requestId}`;
    let permissionGateDecision: ToolExecutionGateDecision | undefined;
    let permissionGateToolName: string | undefined;
    logger.info('[APPROVAL_TRACE] manager_handle_input_required', {
      approvalTraceId,
      instanceId: payload.instanceId,
      requestId: payload.requestId,
      metadataType: metaType,
    });

    // Operator switches for the workspace secret card. `workspaceSecretsEnabled`
    // is the master switch and `workspaceSecretsAllowAgentRequests` bars agents
    // from raising the card; both are changed only by James (or a session he asks to use the privileged settings command). Refuse here,
    // in main, so the card never reaches the renderer, and answer the agent so
    // it is not left waiting on a prompt nobody will see.
    if (metaType === 'secret_required' && !areAgentSecretCardRequestsAllowed()) {
      logger.info('[APPROVAL_TRACE] manager_block_secret_request', {
        approvalTraceId,
        instanceId: payload.instanceId,
        requestId: payload.requestId,
      });
      this.emitPermissionLifecycleEvent({
        instanceId: payload.instanceId,
        requestId: payload.requestId,
        outcome: 'deny',
        toolName: 'workspace-secret',
        reason: SECRET_REQUESTS_DISABLED_REASON,
        source: 'operator-setting',
        metadataType: metaType,
      });
      try {
        await this.host.sendInputResponse(
          payload.instanceId,
          `Secret request refused: ${SECRET_REQUESTS_DISABLED_REASON} Continue without it, or ask the user to supply the value another way.`,
        );
      } catch {
        /* intentionally ignored: auto-response send failure is non-critical */
      }
      if (instance) {
        const msg = {
          id: generateId(),
          timestamp: Date.now(),
          type: 'system' as const,
          content: `Blocked a secret request from this session: ${SECRET_REQUESTS_DISABLED_REASON}`,
          metadata: { secretRequestBlocked: true },
        };
        this.host.addToOutputBuffer(instance, msg);
        this.host.publishOutput(payload.instanceId, msg);
      }
      return;
    }

    // Only gate the known CLI permission denial prompts (Claude CLI emits these for tool_result denial).
    if (metaType === 'permission_denial') {
      const action = meta['action'] as string | undefined;
      const permissionKey = meta['permissionKey'] as string | undefined;
      const toolName = typeof meta['tool_name'] === 'string'
        ? String(meta['tool_name'])
        : (action || 'claude-cli');
      // `path` is the card label, shortened for anything that is not a path (`command (13 chars)`).
      // Rules must be judged by the real target, which the adapter sends as `full_path`.
      const fullPath = meta['full_path'];
      const rawPath = typeof fullPath === 'string' && fullPath ? fullPath : meta['path'] as string | undefined;

      // A Bash denial is judged exactly as the hooked path judges it, so one saved rule answers both.
      const bash = toolName === 'Bash' && rawPath
        ? deferredPermissionResource(toolName, { command: rawPath })
        : undefined;
      const scope = bash?.scope ?? mapCliPermissionActionToScope(action);
      const resource = bash?.resource ?? (
        scope.startsWith('file_') || scope.startsWith('directory_')
          ? normalizeRequestedPath(workingDirectory, rawPath)
          : `${action || 'access'}:${rawPath || ''}`.trim());

      const request: PermissionRequest = {
        id: `perm-cli-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
        instanceId: payload.instanceId,
        scope,
        resource,
        context: {
          toolName: 'claude-cli',
          workingDirectory,
          isChildInstance: Boolean(instance?.parentId),
          depth: instance?.depth ?? 0,
          yoloMode: Boolean(instance?.yoloMode),
          agentId: instance?.agentId,
        },
        timestamp: Date.now(),
      };

      this.pendingByInputId.set(`${payload.instanceId}:${payload.requestId}`, request);
      permissionGateToolName = toolName;
      permissionGateDecision = getToolExecutionGate().evaluate({
        request,
        toolName,
        toolInput: !rawPath ? undefined : bash ? { command: rawPath } : { path: rawPath },
      });

      // Rationale: this branch handles tool_result permission denials that Claude CLI
      // already rejected internally (e.g., edits to ~/.claude/settings*.json, which
      // --dangerously-skip-permissions does NOT bypass). Because the CLI has already
      // failed the tool_use, any "Permission granted." reply from the orchestrator is
      // a no-op — `claude-cli-adapter.sendRaw` deliberately doesn't forward it to
      // stdin (the CLI in print-mode isn't awaiting input). Therefore:
      //
      //   - YOLO's auto-allow (no matchedRule) is meaningless here and must NOT
      //     suppress the user-visible prompt; otherwise the user sees nothing while
      //     Claude silently retries the same denied tool_use and gives up.
      //   - Rule-based allow is equally futile — same no-op sendRaw problem.
      //   - Only an explicit matchedRule `deny` should short-circuit silently, since
      //     that represents a deliberate user policy to abandon this kind of action.
      //
      // Everything else (YOLO allow, rule allow, default `ask`) falls through to
      // `emit('instance:input-required', …)` below so the renderer shows the prompt.
      const decision = permissionGateDecision;
      if (decision.action === 'deny') {
        logger.info('[APPROVAL_TRACE] manager_auto_decision', {
          approvalTraceId,
          instanceId: payload.instanceId,
          requestId: payload.requestId,
          decision: decision.action,
          reason: decision.reason,
          source: decision.source,
        });
        this.emitPermissionLifecycleEvent({
          instanceId: payload.instanceId,
          requestId: payload.requestId,
          outcome: 'deny',
          toolName,
          reason: decision.reason,
          source: decision.source,
          metadataType: metaType,
        });
        // No card is shown, so nothing will answer this request.
        this.clearPending(payload.instanceId, payload.requestId);
        try {
          await this.host.sendInputResponse(
            payload.instanceId,
            `Permission denied. (${decision.reason})`,
            permissionKey,
          );
        } catch {
          /* intentionally ignored: auto-response send failure is non-critical */
        }

        // Add an explicit system note so the user isn't left with an unrespondable prompt.
        if (instance) {
          const msg = {
            id: generateId(),
            timestamp: Date.now(),
            type: 'system' as const,
            content: `Permission auto-denied for ${toolName}: ${decision.reason}${savedDecisionHint(decision)}`,
            metadata: {
              permissionDecision: true,
              ...toPermissionGateMetadata(decision),
            },
          };
          this.host.addToOutputBuffer(instance, msg);
          this.host.publishOutput(payload.instanceId, msg);
        }

        return;
      }
    }

    // Deferred permission requests (defer-based flow): check PermissionManager rules
    // and auto-resume if a rule matches, otherwise forward to renderer.
    if (metaType === 'deferred_permission') {
      const toolName = meta['tool_name'] as string | undefined;
      const toolInput = meta['tool_input'] as Record<string, unknown> | undefined;

      const { scope, resource } = deferredPermissionResource(toolName, toolInput);

      const request: PermissionRequest = {
        id: `perm-${meta['live'] === true ? 'live' : 'defer'}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
        instanceId: payload.instanceId,
        scope,
        resource,
        context: {
          toolName: toolName || 'unknown',
          workingDirectory,
          isChildInstance: Boolean(instance?.parentId),
          depth: instance?.depth ?? 0,
          yoloMode: Boolean(instance?.yoloMode),
          agentId: instance?.agentId,
        },
        timestamp: Date.now(),
      };

      this.pendingByInputId.set(`${payload.instanceId}:${payload.requestId}`, request);
      permissionGateToolName = toolName || 'unknown';
      permissionGateDecision = getToolExecutionGate().evaluate({
        request,
        toolName: toolName || 'unknown',
        toolInput,
      });

      const decision = permissionGateDecision;
      if (decision.action === 'allow' || decision.action === 'deny') {
        logger.info('[APPROVAL_TRACE] manager_auto_decision_deferred', {
          approvalTraceId,
          instanceId: payload.instanceId,
          requestId: payload.requestId,
          decision: decision.action,
          reason: decision.reason,
          toolName,
        });
        this.emitPermissionLifecycleEvent({
          instanceId: payload.instanceId,
          requestId: payload.requestId,
          outcome: decision.action === 'allow' ? 'allow' : 'deny',
          toolName: toolName || 'unknown',
          reason: decision.reason,
          source: decision.source,
          metadataType: metaType,
        });

        const resumeError = await this.autoResume(payload, decision.action === 'allow',
          decision.action === 'deny' ? ruleRefusal(toolName || 'this tool', decision) : undefined);
        if (instance) {
          const msg = {
            id: generateId(),
            timestamp: Date.now(),
            type: 'system' as const,
            content: resumeError ? resumeFailedNote(toolName, resumeError)
              : `Permission auto-${decision.action === 'allow' ? 'allowed' : 'denied'} for ${toolName}: ${decision.reason}${decision.action === 'deny' ? savedDecisionHint(decision) : ''}`,
            metadata: {
              permissionDecision: true,
              ...toPermissionGateMetadata(decision),
            },
          };
          this.host.addToOutputBuffer(instance, msg);
          this.host.publishOutput(payload.instanceId, msg);
        }

        return;
      }

      // WS-B3: opt-in adjudicator for unattended instances (see approval-adjudicator.ts).
      if (decision.action === 'ask') {
        const adjudicated = await maybeAdjudicateDeferredPermission({
          instanceId: payload.instanceId,
          request,
          toolName: toolName || 'unknown',
          contextPort: this.host.getContext(),
        });
        if (adjudicated) {
          this.emitPermissionLifecycleEvent({
            instanceId: payload.instanceId,
            requestId: payload.requestId,
            outcome: adjudicated.approved ? 'allow' : 'deny',
            toolName: toolName || 'unknown',
            reason: adjudicated.reason,
            source: 'adjudicator',
            metadataType: metaType,
          });
          const resumeError = await this.autoResume(payload, adjudicated.approved, adjudicated.approved ? undefined
            : `Harness's automatic approval check refused ${toolName || 'this tool'} (risk ${adjudicated.riskLevel}): ${adjudicated.reason}`);
          if (instance) {
            const msg = {
              id: generateId(),
              timestamp: Date.now(),
              type: 'system' as const,
              content: resumeError ? resumeFailedNote(toolName, resumeError)
                : `Permission ${adjudicated.approved ? 'allowed' : 'denied'} by adjudicator (risk ${adjudicated.riskLevel}) for ${toolName}: ${adjudicated.reason}`,
              metadata: { permissionDecision: true, adjudicated: true, ...toPermissionGateMetadata(decision) },
            };
            this.host.addToOutputBuffer(instance, msg);
            this.host.publishOutput(payload.instanceId, msg);
          }
          return;
        }
      }
    }

    if (meta['live'] === true && !this.pendingByInputId.has(`${payload.instanceId}:${payload.requestId}`)) return;

    // Default behavior: forward to renderer and let the user decide.
    const forwardedPayload = {
      ...payload,
      metadata: {
        ...meta,
        toolGate: permissionGateDecision
          ? toPermissionGateMetadata(permissionGateDecision)
          : undefined,
        toolName: permissionGateToolName,
        approvalTraceId,
        traceStage: 'main:instance-manager:forwarded',
      },
    };
    this.host.emit('instance:input-required', forwardedPayload);
    this.emitPermissionLifecycleEvent({
      instanceId: payload.instanceId,
      requestId: payload.requestId,
      outcome: 'defer',
      toolName: permissionGateToolName,
      reason: permissionGateDecision?.reason ?? 'Awaiting user approval',
      source: permissionGateDecision?.source ?? 'permission-rule',
      metadataType: metaType,
    });
    logger.info('[APPROVAL_TRACE] manager_forward_to_renderer', {
      approvalTraceId,
      instanceId: payload.instanceId,
      requestId: payload.requestId,
    });
  }

  /**
   * Resume a held call Harness answered itself (a saved rule or the reviewer). Returns the error when the
   * session could not be resumed. No card is shown then: a person's answer takes the same resume path, which
   * fails the same way, so the caller posts a note saying the session needs a restart.
   */
  private async autoResume(payload: InputRequiredPayload, approved: boolean, autoReason: string | undefined): Promise<string | undefined> {
    try {
      await this.host.resumeAfterDeferredPermission(payload.instanceId, approved, { requestId: payload.requestId, ...(autoReason ? { autoReason } : {}) });
      this.clearPending(payload.instanceId, payload.requestId);
      return undefined;
    } catch (err) {
      logger.error('Automatic answer to a held call could not resume the session',
        err instanceof Error ? err : undefined, { instanceId: payload.instanceId });
      return err instanceof Error ? err.message : String(err);
    }
  }

  recordUserDecision(params: {
    instanceId: string;
    requestId: string;
    action: 'allow' | 'deny';
    scope: 'once' | 'session' | 'always';
  }): void {
    const key = `${params.instanceId}:${params.requestId}`;
    const req = this.pendingByInputId.get(key);
    if (!req) return;
    this.pendingByInputId.delete(key);
    // WS-B3: a live human decision breaks the adjudicator's denial streak.
    resetAdjudicatorBreaker(params.instanceId);
    // "Once" is never cached for a live ask, nor for a whole tool (`tool:Write`): that key cannot say which
    // call was allowed, so the cached decision would answer every later call to the tool for an hour.
    // A held Bash command keeps its once decision, because its key is the exact command.
    if (params.scope === 'once' && (req.id.startsWith('perm-live-') || req.scope === 'tool_use')) return;
    try {
      getPermissionEnforcer().recordUserDecision(params.instanceId, req, params.action, params.scope);
    } catch {
      /* intentionally ignored: recording user decision failure is non-critical */
    }
  }

  /** A successful live write resolves the card before the awaiting caller records its rule. */
  handleResolved(payload: { instanceId: string; requestId: string; reason?: string }): void {
    const request = this.pendingByInputId.get(`${payload.instanceId}:${payload.requestId}`);
    if (payload.reason === 'decided' && request?.id.startsWith('perm-live-')) return;
    this.clearPending(payload.instanceId, payload.requestId);
  }

  clearPending(instanceId: string, requestId: string): void {
    this.pendingByInputId.delete(`${instanceId}:${requestId}`);
  }

  /** Whether this instance is still waiting on the named request. Client replies must match one. */
  isPending(instanceId: string, requestId: string): boolean {
    return this.pendingByInputId.has(`${instanceId}:${requestId}`);
  }

  clearInstance(instanceId: string): void {
    const keyPrefix = `${instanceId}:`;
    for (const key of this.pendingByInputId.keys()) {
      if (key.startsWith(keyPrefix)) {
        this.pendingByInputId.delete(key);
      }
    }
  }

  private emitPermissionLifecycleEvent(params: {
    instanceId: string;
    requestId: string;
    outcome: 'allow' | 'deny' | 'defer';
    toolName?: string;
    reason: string;
    source: string;
    metadataType: string;
  }): void {
    this.host.emit('permission:lifecycle', {
      instanceId: params.instanceId,
      requestId: params.requestId,
      outcome: params.outcome,
      toolName: params.toolName,
      reason: params.reason,
      source: params.source,
      metadataType: params.metadataType,
      timestamp: Date.now(),
    });
  }
}

function resumeFailedNote(toolName: string | undefined, error: string): string {
  return `Harness answered the ${toolName || 'tool'} approval automatically but could not resume the session (${error}). Restart the session to continue.`;
}

/** What the model is told when a held call is refused by policy, so it never reports that a person said no. */
function ruleRefusal(toolName: string, decision: ToolExecutionGateDecision): string {
  return `Harness's permission rules refuse ${toolName}. Reason: ${decision.reason}${savedDecisionHint(decision)}`;
}

function savedDecisionHint(decision: ToolExecutionGateDecision): string {
  return decision.source === 'permission-rule' && decision.permission.matchedRule?.source === 'user'
    ? ' It matches a saved decision; remove it under Settings > Permissions > Rules.' : '';
}
