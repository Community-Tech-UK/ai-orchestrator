import type {
  BrowserActionClass,
  BrowserGatewayDecision,
  BrowserGatewayOutcome,
  BrowserGatewayResult,
} from '@contracts/types/browser';
import type { BrowserAuditStore, BrowserAuditEntryInput } from './browser-audit-store';
import { redactAgentString } from './browser-safe-dto';
import type { BrowserGatewayContext } from './browser-gateway-service-types';
import { generateId } from '../../shared/utils/id-generator';

export interface BrowserGatewayResultInput<T> {
  context: BrowserGatewayContext;
  profileId?: string;
  targetId?: string;
  action: string;
  toolName: string;
  actionClass: BrowserActionClass;
  decision: BrowserGatewayDecision;
  outcome: BrowserGatewayOutcome;
  summary: string;
  reason?: string;
  origin?: string;
  url?: string;
  data: T;
  requestId?: string;
  /** Extension command identity, independent of approval request IDs. */
  commandId?: string;
  grantId?: string;
  autonomous?: boolean;
  /**
   * Set to false to skip the audit-table write entirely. Reserved for
   * high-frequency internal bookkeeping calls that are not an
   * agent-attributable browser decision (LT-217) — e.g. the extension's
   * automatic tab-inventory attach and the approvals-banner read poll.
   * The returned auditId is a non-persisted placeholder in that case;
   * nothing in production reads auditId back today (verified by repo-wide
   * grep), so this is safe. Defaults to true.
   */
  recordAudit?: boolean;
}

// The reason is the one text the agent reads for how to proceed (the summary goes only to the
// audit record), so it has the summary's room: a refused read can carry a long repair instruction.
const REASON_MAX_CHARS = 2_000;

export class BrowserGatewayResultRecorder {
  constructor(private readonly auditStore: Pick<BrowserAuditStore, 'record'>) {}

  record<T>(params: BrowserGatewayResultInput<T>): BrowserGatewayResult<T> {
    const safeSummary = this.safeAgentString(params.summary, 2_000);
    const safeReason = params.reason
      ? this.safeAgentString(params.reason, REASON_MAX_CHARS)
      : undefined;
    const auditInput: BrowserAuditEntryInput = {
      instanceId: params.context.instanceId,
      provider: params.context.provider ?? 'orchestrator',
      profileId: params.profileId,
      targetId: params.targetId,
      action: params.action,
      toolName: params.toolName,
      actionClass: params.actionClass,
      origin: params.origin ? this.safeAgentString(params.origin, 2_000) : undefined,
      url: params.url ? this.safeAgentString(params.url, 2_000) : undefined,
      decision: params.decision,
      outcome: params.outcome,
      summary: safeSummary,
      // The reason code reaches the forensic record too (LT-703), not only the
      // tool result — same redaction and length bound as the summary.
      ...(safeReason ? { reason: safeReason } : {}),
      redactionApplied: true,
      requestId: params.requestId,
      commandId: params.commandId,
      grantId: params.grantId,
      autonomous: params.autonomous,
    };
    const auditId = params.recordAudit === false
      ? `unrecorded-${generateId()}`
      : this.auditStore.record(auditInput).id;
    const result = {
      decision: params.decision,
      outcome: params.outcome,
      data: params.data,
      reason: safeReason,
      auditId,
    };
    return params.requestId
      ? { ...result, requestId: params.requestId } as BrowserGatewayResult<T>
      : result as BrowserGatewayResult<T>;
  }

  private safeAgentString(value: string, maxLength: number): string {
    return redactAgentString(value).slice(0, maxLength);
  }
}
