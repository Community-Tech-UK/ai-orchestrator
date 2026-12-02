import type { IncomingMessage, ServerResponse } from 'http';
import type { MobileProtectedDetailDto, MobilePromptDto } from '../../shared/types/mobile-gateway.types';
import type { PermissionRequest } from '../../shared/types/permission-registry.types';
import { getPermissionRegistry } from '../orchestration/permission-registry';
import { MobileRouteError, readJsonBody, sendJsonResponse } from './mobile-gateway-http-utils';

/**
 * The permission-queue requests that also reach James's phone: an agent's proposal to change a protected setting and
 * its request for an administrator action. Everything else in the queue stays on the desktop card.
 */
const PHONE_PROTECTED_ACTIONS: Record<string, string> = {
  settings_change_proposal: 'Change to a protected setting',
  admin_action_run: 'Administrator action on your computer',
};

/** A line longer than this is cut, so one card cannot fill the phone's memory or hide its buttons. */
const MAX_LINE_CHARS = 4_000;

export interface ProtectedApprovalSource {
  listPending(): PermissionRequest[];
  /** Returns the function that stops listening. */
  onRequested(listener: (request: PermissionRequest) => void): () => void;
  onResolved(listener: (requestId: string) => void): () => void;
  /** Answers a request as a person's decision. False when it is no longer waiting. */
  resolve(requestId: string, granted: boolean): boolean;
}

export interface ProtectedPromptSink {
  addProtected(prompt: MobilePromptDto): void;
  get(requestId: string): MobilePromptDto | undefined;
  clear(requestId: string): void;
}

function line(label: string, value: unknown): MobileProtectedDetailDto[] {
  if (value === undefined || value === null) return [];
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (!text) return [];
  return [{ label, value: text.length > MAX_LINE_CHARS ? `${text.slice(0, MAX_LINE_CHARS)}…` : text }];
}

function detailsFor(request: PermissionRequest): MobileProtectedDetailDto[] {
  const details = request.details ?? {};
  if (request.action === 'settings_change_proposal') {
    return [...line('Setting', details['setting']), ...line('Before', details['before']), ...line('After', details['after'])];
  }
  return [...line('Computer', details['node']), ...line('Action', details['action']), ...line('Folder', details['path'])];
}

/** The phone card for one permission request, or null when the request is not one the phone may answer. */
export function projectProtectedPrompt(request: PermissionRequest): MobilePromptDto | null {
  const title = PHONE_PROTECTED_ACTIONS[request.action];
  if (!title) return null;
  return {
    id: request.id,
    instanceId: request.instanceId,
    requestId: request.id,
    kind: 'protected',
    title,
    message: request.description,
    createdAt: request.createdAt,
    protectedDetails: detailsFor(request),
  };
}

/**
 * Shows protected-change approvals on the phone and takes its answer. The desktop card stays and either side may
 * answer first; the permission queue accepts one answer, and the other card closes.
 */
export class MobileGatewayProtectedApprovalHandlers {
  private stops: Array<() => void> = [];

  constructor(private readonly deps: {
    getSource(): ProtectedApprovalSource;
    prompts: ProtectedPromptSink;
  }) {}

  attach(): void {
    if (this.stops.length > 0) return;
    const source = this.deps.getSource();
    this.stops = [
      source.onRequested((request) => this.show(request)),
      source.onResolved((requestId) => this.deps.prompts.clear(requestId)),
    ];
    for (const request of source.listPending()) this.show(request);
  }

  detach(): void {
    for (const stop of this.stops) stop();
    this.stops = [];
  }

  private show(request: PermissionRequest): void {
    const prompt = projectProtectedPrompt(request);
    if (prompt) this.deps.prompts.addProtected(prompt);
  }

  async handle(req: IncomingMessage, res: ServerResponse, segments: string[], method: string): Promise<boolean> {
    if (segments[1] !== 'protected-approvals' || segments.length !== 4 || segments[3] !== 'respond' || method !== 'POST') {
      return false;
    }
    let requestId: string;
    try {
      requestId = decodeURIComponent(segments[2]).trim();
    } catch {
      throw new MobileRouteError('A valid request id is required');
    }
    const prompt = requestId.length > 0 && requestId.length <= 200 ? this.deps.prompts.get(requestId) : undefined;
    if (!prompt || prompt.kind !== 'protected') {
      sendJsonResponse(res, 404, { error: 'This request was not found. It may have expired or been answered already.' });
      return true;
    }
    const body = await readJsonBody(req) as { decisionAction?: unknown };
    if (body.decisionAction !== 'allow' && body.decisionAction !== 'deny') {
      throw new MobileRouteError('decisionAction must be allow or deny');
    }
    const answered = this.deps.getSource().resolve(requestId, body.decisionAction === 'allow');
    this.deps.prompts.clear(requestId);
    if (!answered) {
      sendJsonResponse(res, 409, { error: 'That request has already closed, so nothing was changed.' });
      return true;
    }
    sendJsonResponse(res, 200, { ok: true });
    return true;
  }
}

/** The real permission queue. */
export function createLiveProtectedApprovalSource(): ProtectedApprovalSource {
  const registry = getPermissionRegistry();
  return {
    listPending: () => registry.listPending(),
    onRequested: (listener) => {
      registry.on('permission:requested', listener);
      return () => { registry.off('permission:requested', listener); };
    },
    onResolved: (listener) => {
      const wrapped = (decision: { requestId: string }): void => listener(decision.requestId);
      registry.on('permission:resolved', wrapped);
      return () => { registry.off('permission:resolved', wrapped); };
    },
    resolve: (requestId, granted) => {
      if (!registry.getPending(requestId)) return false;
      registry.resolve(requestId, granted, 'user');
      return true;
    },
  };
}
