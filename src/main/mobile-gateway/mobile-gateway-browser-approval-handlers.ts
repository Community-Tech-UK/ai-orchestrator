import type { IncomingMessage, ServerResponse } from 'http';
import type { BrowserApprovalRequest, BrowserApproveRequestPayload } from '@contracts/types/browser';
import {
  presentBrowserApproval,
  type BrowserAllowChoice,
  type BrowserApprovalContext,
  type BrowserApprovalFact,
  type BrowserApprovalView,
} from '../../shared/browser-approvals/browser-approval-request.rules';
import { credentialAccessChoice } from '../../shared/browser-approvals/browser-approvals-banner.rules';
import { PERMISSION_SCOPE_WORDS } from '../../shared/permissions/permission-scope-presentation';
import type { MobilePromptDto } from '../../shared/types/mobile-gateway.types';
import { MobileRouteError, readJsonBody, sendJsonResponse } from './mobile-gateway-http-utils';

const NOT_FROM_PHONE = "You can't allow this one from your phone. Deny it, or review it on the Browser page in Harness.";
/** The sheet already shows the session, and the headline names the website. */
const FACTS_SHOWN_ELSEWHERE = new Set(['Session', 'Website']);

/** One pending request as the phone sees it, with exactly what its allow button sends. */
export interface PhoneBrowserApproval {
  prompt: MobilePromptDto;
  /** Null when the phone can only deny. */
  approve: BrowserApproveRequestPayload | null;
}

export interface GatewayBrowserApprovalSource {
  listPending(): Promise<PhoneBrowserApproval[]>;
  /** Both throw a `MobileRouteError` in plain words when the decision didn't apply. */
  approve(payload: BrowserApproveRequestPayload): Promise<void>;
  deny(requestId: string, reason?: string): Promise<void>;
}

export interface BrowserPromptSink {
  syncBrowser(prompts: MobilePromptDto[]): void;
  get(requestId: string): MobilePromptDto | undefined;
  clear(requestId: string): void;
}

/**
 * The phone says and offers what the session page's card does, from the same rules, so it can never allow something
 * that card would refuse. Payments and bank, tax or ID details can only be denied there, so they can only be denied here.
 */
export function presentPhoneBrowserApproval(
  request: BrowserApprovalRequest,
  ctx: BrowserApprovalContext,
): PhoneBrowserApproval {
  const view = presentBrowserApproval(request, ctx);
  const allow = phoneAllow(view);
  const site = request.origin || request.url;
  return {
    prompt: {
      id: request.requestId,
      instanceId: request.instanceId,
      requestId: request.requestId,
      kind: 'browser',
      toolName: request.toolName,
      title: view.headline,
      message: [
        ...[...view.facts.filter((fact) => !FACTS_SHOWN_ELSEWHERE.has(fact.label)), ...reachFacts(request)]
          .map((fact) => sentence(`${fact.label}: ${fact.value}`)),
        ...(view.note ? [view.note] : []),
      ].join('\n'),
      createdAt: request.createdAt,
      browserRequestId: request.requestId,
      allowLabel: allow?.label ?? null,
      denyLabel: view.denyLabel,
      ...(allow ? {} : { actionClass: request.actionClass }),
      ...(site ? { site } : {}),
    },
    approve: allow?.payload ?? null,
  };
}

/**
 * What the request reaches beyond the website in the headline. The Mac's card keeps this under Details; the phone has no
 * Details, and the agent chose these, so they are always said before Allow.
 */
function reachFacts(request: BrowserApprovalRequest): BrowserApprovalFact[] {
  const { allowedOrigins, allowExternalNavigation, uploadRoots } = request.proposedGrant;
  const shown = hostOf(request.origin ?? request.url);
  const sites = allowedOrigins.map((origin) => {
    const host = `${origin.hostPattern}${origin.port ? `:${origin.port}` : ''}`;
    return origin.includeSubdomains ? `${host} and all its subdomains` : host;
  });
  return [
    ...(sites.some((site) => site !== shown) ? [{ label: 'Websites covered', value: sites.join(', ') }] : []),
    ...(allowExternalNavigation ? [{ label: 'Other websites', value: 'It may also follow links to any other website' }] : []),
    ...(request.filePath ? [{ label: 'File', value: request.filePath }] : []),
    ...(uploadRoots?.length ? [{ label: 'Can upload from', value: uploadRoots.join(', ') }] : []),
  ];
}

function hostOf(address: string | undefined): string | null {
  return address && URL.canParse(address) ? new URL(address).host : null;
}

function phoneAllow(view: BrowserApprovalView): { label: string; payload: BrowserApproveRequestPayload } | null {
  const { approval } = view;
  const base = { requestId: approval.requestId, reason: 'Allowed from the phone' };
  if (view.kind === 'saved-login') {
    return {
      label: PERMISSION_SCOPE_WORDS.session.allow,
      payload: { ...base, grant: approval.proposedGrant, credentialAccess: credentialAccessChoice('task') },
    };
  }
  const choice = phoneChoice(view);
  return choice && {
    label: choice.label,
    payload: {
      ...base,
      grant: choice.grant,
      ...(approval.deviceLogin ? { deviceLogin: { permission: 'operation' as const } } : {}),
      ...(approval.secretRecovery ? { secretRecovery: { permission: 'operation' as const } } : {}),
    },
  };
}

/**
 * The phone has one allow button: this session when the agent asked for longer than one action, otherwise once.
 * The card asks for a typed phrase before allowing submitting or deleting. The phone doesn't, so it only allows that once.
 */
function phoneChoice(view: BrowserApprovalView): BrowserAllowChoice | null {
  const session = view.approval.proposedGrant.mode === 'per_action'
    ? undefined
    : view.choices.find((choice) => choice.id === 'session' && !choice.needsPhrase);
  return session ?? view.choices[0] ?? null;
}

function sentence(text: string): string {
  return /[.!?…]$/.test(text) ? text : `${text}.`;
}

export class MobileGatewayBrowserApprovalHandlers {
  private timer: ReturnType<typeof setInterval> | null = null;
  private refreshing: Promise<void> | null = null;

  constructor(private readonly deps: {
    getSource(): GatewayBrowserApprovalSource;
    prompts: BrowserPromptSink;
    intervalMs?: number;
  }) {}

  attach(): void {
    if (this.timer) return;
    void this.refresh();
    this.timer = setInterval(() => { void this.refresh(); }, this.deps.intervalMs ?? 2_000);
  }

  detach(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async refresh(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.read()
      .catch(() => undefined)
      .finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  private async read(): Promise<void> {
    const pending = await this.deps.getSource().listPending();
    this.deps.prompts.syncBrowser(pending.map((item) => item.prompt));
  }

  async handle(req: IncomingMessage, res: ServerResponse, segments: string[], method: string): Promise<boolean> {
    if (segments[1] !== 'browser-approvals' || segments.length !== 4 || segments[3] !== 'respond' || method !== 'POST') {
      return false;
    }
    let requestId: string;
    try {
      requestId = decodeURIComponent(segments[2]).trim();
    } catch {
      throw new MobileRouteError('A valid browser request id is required');
    }
    if (!requestId || requestId.length > 200) throw new MobileRouteError('A valid browser request id is required');
    const prompt = this.deps.prompts.get(requestId);
    if (!prompt || prompt.kind !== 'browser') {
      sendJsonResponse(res, 404, { error: 'Browser approval not found' });
      return true;
    }
    const body = await readJsonBody(req) as { decisionAction?: unknown; reason?: unknown };
    if (body.decisionAction !== 'allow' && body.decisionAction !== 'deny') {
      throw new MobileRouteError('decisionAction must be allow or deny');
    }
    const reason = typeof body.reason === 'string' ? body.reason.slice(0, 500) : undefined;
    const source = this.deps.getSource();
    // The Mac may have answered since the phone last heard; a late answer must not overwrite that one.
    const pending = (await source.listPending()).find((item) => item.prompt.requestId === requestId);
    if (!pending) throw new MobileRouteError('This request is no longer waiting.', 409);
    if (body.decisionAction === 'allow') {
      if (!pending.approve) throw new MobileRouteError(NOT_FROM_PHONE);
      await source.approve(pending.approve);
    } else {
      await source.deny(requestId, reason);
    }
    this.deps.prompts.clear(requestId);
    sendJsonResponse(res, 200, { ok: true });
    return true;
  }
}
