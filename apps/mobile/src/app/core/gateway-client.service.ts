import { UnconfirmedRequestError, IDLE_LOAD, LOADING, LOADED, failedLoad, friendlyRequestError, withRequestDeadline, type MobileLoadState } from './gateway-request-state';
import { hasAcceptedInput, LOCAL_MESSAGE_ID_PREFIX, UnconfirmedInputError } from './mobile-optimistic-echo';
import { Injectable, effect, inject, signal } from '@angular/core';
import { authFailureMessage } from './connection-status';
import { HostStore } from './host-store';
import { GatewaySocket } from './gateway-socket';
import { sendPushResponse } from './gateway-push-request';
import { TranscriptStore } from './transcript-store';
import type {
  MobileAttachmentDto,
  MobileAutomationDto,
  MobileAutomationRunResponse,
  MobileCancelledInputDto,
  MobileCreateInstanceRequest,
  MobileDocReviewDecisionRequest,
  MobileDocReviewDecisionResponse,
  MobileDocReviewDetailDto,
  MobileDocReviewSummaryDto,
  MobileHistoryContinueResponse,
  MobileHistorySessionDto,
  MobileLoopControlResponse,
  MobileLoopDetailDto,
  MobileLoopRunDto,
  MobileInstanceDto,
  MobileModelCatalog,
  MobileMessageDto,
  MobileMessagesResumeDto,
  MobileSessionPlan,
  MobilePairingInvitationAcceptResponse,
  MobilePairingInvitationDto,
  MobilePauseDto,
  MobilePlanQueueControlRequest,
  MobilePlanQueueDiffstatDto,
  MobilePlanQueueDirectChangeChoice,
  MobilePlanQueueRunDto,
  MobileQuotaStateDto,
  MobileProtectedApprovalRespondRequest,
  MobileProtectedApprovalRespondResponse,
  MobilePromptDto,
  MobileRecentDirDto,
  MobileReasoningEffort,
  MobileRespondRequest,
  MobileServerEvent,
  MobileSnapshot,
  MobileInputRequest,
  MobileInputResponse,
  MobileSteerResponse,
  MobileWakeResponse,
} from './models';

export type { ConnectionState } from './gateway-socket';
const EMPTY_PAUSE: MobilePauseDto = { isPaused: false, reasons: [], pausedAt: null, lastChange: 0 };

@Injectable({ providedIn: 'root' })
export class GatewayClient {
  private readonly hostStore = inject(HostStore);
  private readonly socket = new GatewaySocket();
  private readonly transcriptStore = new TranscriptStore();

  private readonly _snapshot = signal<MobileSnapshot | null>(null);
  private readonly _prompts = signal<MobilePromptDto[]>([]);
  private readonly _pause = signal<MobilePauseDto>(EMPTY_PAUSE);
  private readonly _quotaEvent = signal<{ hostId: string; data: MobileQuotaStateDto } | null>(null);
  private readonly _loopEvent = signal<{ hostId: string; data: Extract<MobileServerEvent, { type: 'loop-state' }>['data'] } | null>(null);
  private readonly _planQueueEvent = signal<{ hostId: string; data: Extract<MobileServerEvent, { type: 'plan-queue-state' }>['data'] } | null>(null);
  private readonly _history = signal<MobileHistorySessionDto[]>([]);
  private readonly _models = signal<MobileModelCatalog | null>(null);
  private readonly _dataHostId = signal<string | null>(null);
  private readonly _historyState = signal<MobileLoadState>(IDLE_LOAD);
  private readonly _modelState = signal<MobileLoadState>(IDLE_LOAD);
  private historyLoad = 0;

  readonly snapshot = this._snapshot.asReadonly();
  readonly state = this.socket.state;
  readonly online = this.socket.online;
  readonly lastServerFrameAt = this.socket.lastServerFrameAt;
  readonly connectionEpoch = this.socket.connectionEpoch;
  readonly transcripts = this.transcriptStore.transcripts;
  readonly prompts = this._prompts.asReadonly();
  readonly pause = this._pause.asReadonly();
  readonly quotaEvent = this._quotaEvent.asReadonly();
  readonly loopEvent = this._loopEvent.asReadonly();
  readonly planQueueEvent = this._planQueueEvent.asReadonly();
  readonly historySessions = this._history.asReadonly();
  readonly modelCatalog = this._models.asReadonly();
  readonly dataHostId = this._dataHostId.asReadonly();
  readonly historyState = this._historyState.asReadonly();
  readonly modelState = this._modelState.asReadonly();

  constructor() {
    effect(() => {
      const host = this.hostStore.activeHost();
      if ((host?.id ?? null) !== this.socket.hostId) {
        this.connect(host);
      }
    });
  }

  messagesFor(instanceId: string): MobileMessageDto[] { return this.transcriptStore.messagesFor(instanceId); }

  messageStateFor(instanceId: string): MobileLoadState { return this.transcriptStore.messageStateFor(instanceId); }
  hasEarlierFor(instanceId: string): boolean { return this.transcriptStore.hasEarlierFor(instanceId); }
  earlierStateFor(instanceId: string): MobileLoadState { return this.transcriptStore.earlierStateFor(instanceId); }

  async loadEarlier(instanceId: string): Promise<void> {
    await this.transcriptStore.loadEarlier(instanceId,
      beforeSeq => this.request<MobileMessagesResumeDto>('GET',
        `/api/instances/${encodeURIComponent(instanceId)}/messages?beforeSeq=${beforeSeq}&limit=100`),
      this.requestScope());
  }

  reconnect(): void {
    const host = this.hostStore.activeHost();
    if (!host) return;
    if (host.id !== this.socket.hostId) { this.connect(host); return; }
    this.socket.reconnect(host);
    void this.loadHistory();
  }

  promptsFor(instanceId: string): MobilePromptDto[] {
    return this._prompts().filter((p) => p.instanceId === instanceId);
  }

  setActiveView(instanceId: string | null): void { this.socket.setActiveView(instanceId); }

  clearActiveView(instanceId: string): void { this.socket.clearActiveView(instanceId); }

  private connect(host: ReturnType<HostStore['activeHost']>): void {
    this.socket.connect(
      host,
      (event) => this.handleEvent(event),
      (instanceId) => { void this.resumeMessages(instanceId); },
    );
    this._snapshot.set(null);
    this._prompts.set([]);
    this._pause.set(EMPTY_PAUSE);
    this._quotaEvent.set(null);
    this._loopEvent.set(null);
    this._planQueueEvent.set(null);
    this.transcriptStore.reset();
    this._models.set(null);
    this._history.set([]);
    this._historyState.set(IDLE_LOAD);
    this._modelState.set(IDLE_LOAD);
    this.historyLoad += 1;
    this._dataHostId.set(host?.id ?? null);
    if (host) void this.loadHistory();
  }

  async loadHistory(): Promise<void> {
    const scope = this.requestScope();
    const load = ++this.historyLoad;
    this._historyState.set(LOADING);
    try {
      const sessions = await this.history();
      if (!scope() || this.historyLoad !== load) return;
      this._history.set(sessions);
      this._historyState.set(LOADED);
    } catch (error) {
      if (scope() && this.historyLoad === load) this._historyState.set(failedLoad(error));
    }
  }

  private handleEvent(event: MobileServerEvent): void {
    switch (event.type) {
      case 'snapshot': {
        this.updateSnapshot(event.data);
        this._prompts.set(event.data.prompts ?? []);
        this._pause.set(event.data.pause ?? EMPTY_PAUSE);
        break;
      }
      case 'instance-output':
        this.applyOutput(event.data);
        break;
      case 'permission-prompt':
        this.upsertPrompt(event.data);
        break;
      case 'permission-cleared':
        this._prompts.update((prompts) => prompts.filter((p) => p.requestId !== event.data.requestId ||
          (event.data.instanceId !== undefined && p.instanceId !== event.data.instanceId)));
        break;
      case 'pause-state':
        this._pause.set(event.data);
        break;
      case 'quota-state':
        if (this.socket.hostId) this._quotaEvent.set({ hostId: this.socket.hostId, data: event.data });
        break;
      case 'loop-state':
        if (this.socket.hostId) this._loopEvent.set({ hostId: this.socket.hostId, data: event.data });
        break;
      case 'plan-queue-state':
        if (this.socket.hostId) this._planQueueEvent.set({ hostId: this.socket.hostId, data: event.data });
        break;
      case 'instance-removed':
        this.dropInstance(event.data.instanceId);
        break;
      default:
        break;
    }
  }

  private applyOutput(data: Extract<MobileServerEvent, { type: 'instance-output' }>['data']): void {
    const recovery = this.transcriptStore.applyOutput(data.instanceId, {
      legacySeq: data.seq,
      streamSeq: data.streamSeq,
      bufferIndex: data.bufferIndex,
      bufferGeneration: data.bufferGeneration,
      cursorEpoch: data.cursorEpoch,
      adapterGeneration: data.adapterGeneration,
    }, data.message);
    if (recovery === 'full') void this.loadMessages(data.instanceId);
    if (recovery === 'resume') void this.resumeMessages(data.instanceId);
  }

  private upsertPrompt(prompt: MobilePromptDto): void {
    const others = this._prompts().filter((p) => p.id !== prompt.id);
    this._prompts.set([...others, prompt]);
  }

  private dropInstance(instanceId: string): void {
    this.transcriptStore.dropInstance(instanceId);
    this._prompts.set(this._prompts().filter((p) => p.instanceId !== instanceId));
  }

  private base(): { url: string; headers: Record<string, string>; hostId: string } | null {
    const host = this.hostStore.activeHost();
    if (!host) return null;
    const scheme = host.secure ? 'https' : 'http';
    return {
      url: `${scheme}://${host.host}:${host.port}`,
      headers: { authorization: `Bearer ${host.token}`, 'content-type': 'application/json' },
      // Retained so a slow response can tell whether it still speaks for the
      // host the user is actually looking at.
      hostId: host.id,
    };
  }

  private async request<T>(method: string, path: string, body?: unknown, allowStaleResult = false): Promise<T> {
    const base = this.base();
    if (!base) throw new Error('No active host');
    const current = this.requestScope();
    return withRequestDeadline(async (signal) => {
      let res: Response;
      try {
        res = await fetch(`${base.url}${path}`, {
          method, headers: base.headers, signal,
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } catch {
        throw new UnconfirmedRequestError('The connection to this host was interrupted. Check the connection before trying again.');
      }
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        if (res.status === 401) {
          if (current() && !signal.aborted) this.socket.markUnauthorized();
          throw new Error(authFailureMessage());
        }
        const reason = friendlyRequestError(err.error, res.status);
        if (res.status === 502 || res.status === 504) throw new UnconfirmedRequestError(reason);
        throw new Error(reason);
      }
      const value = await res.json().catch(() => {
        throw new UnconfirmedRequestError('The reply was incomplete. Check the session before trying again.');
      }) as T;
      if (!current() && !allowStaleResult) throw new Error('The active host changed. Return to the original host to check the result.');
      return value;
    });
  }

  private requestScope(): () => boolean {
    const id = this.hostStore.activeHost()?.id;
    const generation = this.socket.generation;
    return () => this.hostStore.activeHost()?.id === id && this.socket.generation === generation;
  }

  private updateSnapshot(snapshot: MobileSnapshot): void {
    const previous = this._snapshot();
    this._snapshot.set(snapshot);
    if (!previous || snapshot.isOwner === false) return;
    // History is loaded separately. Pick up newly saved rows when live ones disappear.
    const visible = new Set(snapshot.instances.map(row => row.id));
    if (previous.instances.some(row => !visible.has(row.id))) void this.loadHistory();
  }

  async refreshSnapshot(): Promise<void> {
    const current = this.requestScope();
    const snapshot = await this.request<MobileSnapshot>('GET', '/api/snapshot');
    if (current()) this.updateSnapshot(snapshot);
  }

  async catchUpMessages(instanceId: string): Promise<void> {
    await this.resumeMessages(instanceId);
  }

  /** Fetch and store the authoritative transcript for an instance. */
  async loadMessages(instanceId: string): Promise<void> {
    const current = this.requestScope();
    await this.transcriptStore.loadMessages(instanceId,
      () => this.request<MobileMessageDto[] | MobileMessagesResumeDto>(
        'GET',
        `/api/instances/${encodeURIComponent(instanceId)}/messages?withCursor=1`,
      ),
      current);
  }

  private async resumeMessages(instanceId: string): Promise<void> {
    const fromSeq = this.transcriptStore.resumeFromBufferIndex(instanceId);
    if (fromSeq === undefined) {
      await this.loadMessages(instanceId);
      return;
    }
    const current = this.requestScope();
    await this.transcriptStore.resumeMessages(
      instanceId,
      () => this.request<MobileMessagesResumeDto>(
        'GET',
        `/api/instances/${encodeURIComponent(instanceId)}/messages?fromSeq=${fromSeq}&includeFrom=1`,
      ),
      () => this.request<MobileMessageDto[] | MobileMessagesResumeDto>(
        'GET',
        `/api/instances/${encodeURIComponent(instanceId)}/messages?withCursor=1`,
      ),
      current,
    );
  }

  /** Retract optimistic input on rejection/queueing; reconcile confirmed delivery. */
  async sendInput(
    instanceId: string,
    message: string,
    attachments?: MobileAttachmentDto[],
  ): Promise<{ queued: boolean }> {
    return this.submitInput(instanceId, message, attachments, 'input');
  }

  async steerInput(instanceId: string, message: string, attachments?: MobileAttachmentDto[]): Promise<void> {
    await this.submitInput(instanceId, message, attachments, 'steer');
  }

  private async submitInput(
    instanceId: string,
    message: string,
    attachments: MobileAttachmentDto[] | undefined,
    action: 'input' | 'steer',
  ): Promise<{ queued: boolean }> {
    const host = this.hostStore.activeHost()?.id;
    const current = () => this.hostStore.activeHost()?.id === host;
    const id = `mobile-${crypto.randomUUID()}`;
    const echoId = LOCAL_MESSAGE_ID_PREFIX + id;
    const echo: MobileMessageDto = {
      id: echoId, timestamp: Date.now(), type: 'user', content: message,
      hasAttachments: Boolean(attachments?.length),
    };
    this.transcriptStore.appendMessage(instanceId, echo);
    let result: MobileInputResponse;
    try {
      const body: MobileInputRequest = { message, attachments, idempotencyKey: id };
      result = await this.request<MobileInputResponse>(
        'POST', `/api/instances/${encodeURIComponent(instanceId)}/${action}`, body, true,
      );
      if (!result?.ok || (result.duplicate && !result.queued)) throw new UnconfirmedInputError(id);
    } catch (error) {
      if (current()) this.transcriptStore.removeMessage(instanceId, echoId);
      if (current() && hasAcceptedInput(this.messagesFor(instanceId), id)) return { queued: false };
      if (!(error instanceof UnconfirmedRequestError || error instanceof UnconfirmedInputError)) throw error;
      if (current()) {
        const receipt = await this.checkDelivery(instanceId, id, action, current);
        if (receipt) return receipt;
      }
      throw new UnconfirmedInputError(id);
    }
    if (current()) {
      if (result.queued) this.transcriptStore.removeMessage(instanceId, echoId);
      else {
        this.transcriptStore.acknowledgeEcho(echo);
        void this.loadMessages(instanceId);
      }
    }
    return { queued: result.queued === true };
  }

  /** Read back only. An optimistic bubble, matching text or a busy session cannot prove acceptance. */
  private async checkDelivery(instanceId: string, id: string, action: 'input' | 'steer', current: () => boolean) {
    const queued = () => this.snapshot()?.instances.find(row => row.id === instanceId)?.queuedMessages?.some(item => item.id === id);
    if (queued()) return { queued: true };
    // A queued message is absent from the transcript until the session is free.
    // Check both in parallel. A failed read leaves delivery unknown.
    const snapshot = this.snapshot();
    const queueCheck = action === 'input' && snapshot
      ? this.request<MobileSnapshot>('GET', '/api/snapshot').then(latest => {
          if (current() && this.snapshot() === snapshot) this.updateSnapshot(latest);
        })
      : undefined;
    await Promise.allSettled([this.loadMessages(instanceId), queueCheck]);
    if (!current()) return null;
    if (hasAcceptedInput(this.messagesFor(instanceId), id)) return { queued: false };
    return queued() ? { queued: true } : null;
  }

  /** The host already has the complete message, including any attachments. */
  async sendQueuedNow(instanceId: string, queueId: string): Promise<void> {
    const host = this.hostStore.activeHost()?.id;
    const current = () => this.hostStore.activeHost()?.id === host;
    try {
      await this.request<MobileSteerResponse>(
        'POST',
        `/api/instances/${encodeURIComponent(instanceId)}/queue/${encodeURIComponent(queueId)}/send-now`,
        undefined, true,
      );
    } catch (error) {
      const accepted = () => current() && hasAcceptedInput(this.messagesFor(instanceId), queueId);
      if (!accepted() && current() && error instanceof UnconfirmedRequestError) await this.loadMessages(instanceId);
      if (!accepted()) throw error;
      this.removeQueued(instanceId, queueId);
      return;
    }
    if (!current()) return;
    this.removeQueued(instanceId, queueId);
    void this.loadMessages(instanceId);
  }

  /** Recover a parked draft, including attachments; delivery conflicts reject. */
  async cancelQueued(instanceId: string, queueId: string): Promise<MobileCancelledInputDto> {
    const current = this.requestScope();
    const result = await this.request<MobileCancelledInputDto>(
      'DELETE',
      `/api/instances/${encodeURIComponent(instanceId)}/queue/${encodeURIComponent(queueId)}`,
      undefined,
      true,
    );
    if (current()) this.removeQueued(instanceId, queueId);
    return { message: result.message, ...(result.attachments ? { attachments: result.attachments } : {}) };
  }

  private removeQueued(instanceId: string, queueId: string): void {
    this._snapshot.update((snapshot) => snapshot ? {
      ...snapshot,
      instances: snapshot.instances.map((instance) => instance.id === instanceId ? {
        ...instance,
        queuedMessages: instance.queuedMessages?.filter((item) => item.id !== queueId),
      } : instance),
    } : snapshot);
  }

  async respond(instanceId: string, body: MobileRespondRequest): Promise<void> {
    const current = this.requestScope();
    await this.request('POST', `/api/instances/${encodeURIComponent(instanceId)}/respond`, body);
    if (current()) this._prompts.update((prompts) => prompts.filter((p) => p.requestId !== body.requestId || p.instanceId !== instanceId));
  }

  /** Route a push action by stable device id, with hostname only for legacy payloads. */
  async respondFromPush(
    hostDeviceId: string | undefined,
    hostName: string | undefined,
    instanceId: string,
    body: MobileRespondRequest,
  ): Promise<void> {
    const targetId = await sendPushResponse({
      hosts: this.hostStore.hosts(), hostDeviceId, hostName, instanceId, body,
      onUnauthorized: (id) => {
        if (id === this.hostStore.activeHost()?.id) this.socket.markUnauthorized();
      },
    });
    if (targetId === this.hostStore.activeHost()?.id && targetId === this._dataHostId()) {
      this._prompts.update((prompts) => prompts.filter((p) => p.requestId !== body.requestId || p.instanceId !== instanceId));
    }
  }

  /**
   * Ask the host to stop the running turn. `accepted` is false when the session
   * had nothing interruptible — the UI says so rather than looking like it worked.
   */
  async interrupt(instanceId: string): Promise<{ accepted: boolean }> {
    const result = await this.request<{ accepted?: boolean }>(
      'POST',
      `/api/instances/${encodeURIComponent(instanceId)}/interrupt`,
    );
    return { accepted: result?.accepted !== false };
  }

  async terminate(instanceId: string, graceful = true): Promise<void> {
    await this.request('POST', `/api/instances/${encodeURIComponent(instanceId)}/terminate`, { graceful });
  }

  async rename(instanceId: string, displayName: string): Promise<void> {
    await this.request('POST', `/api/instances/${encodeURIComponent(instanceId)}/rename`, { displayName });
  }

  async models(): Promise<MobileModelCatalog> {
    const cached = this._models();
    if (cached) {
      return cached;
    }
    const current = this.requestScope();
    this._modelState.set(LOADING);
    try {
      const catalog = await this.request<MobileModelCatalog>('GET', '/api/models');
      if (current()) { this._models.set(catalog); this._modelState.set(LOADED); }
      return catalog;
    } catch (error) {
      if (current()) this._modelState.set(failedLoad(error));
      throw error;
    }
  }

  async changeModel(instanceId: string, model: string): Promise<MobileInstanceDto> {
    const current = this.requestScope();
    const updated = await this.request<MobileInstanceDto>(
      'POST',
      `/api/instances/${encodeURIComponent(instanceId)}/model`,
      { model },
    );
    if (current()) this._snapshot.update((snapshot) =>
      snapshot
        ? {
            ...snapshot,
            instances: snapshot.instances.map((instance) =>
              instance.id === updated.id ? updated : instance,
            ),
          }
        : snapshot,
    );
    return updated;
  }

  async liveInstances(): Promise<MobileInstanceDto[]> { return this.request('GET', '/api/instances'); }

  async createInstance(body: MobileCreateInstanceRequest): Promise<MobileInstanceDto> {
    return this.request('POST', '/api/instances', body);
  }

  /**
   * Preview which provider/model/thinking a new session would start with, given
   * the chosen provider ('auto' or specific) and optional model override. The
   * host resolves it because it depends on the host's installed CLIs + settings.
   * It also lists the accounts the session may start on, and which one it would.
   */
  async sessionPlan(
    provider: string,
    model?: string,
    reasoningEffort?: MobileReasoningEffort,
    accountProfileId?: string,
  ): Promise<MobileSessionPlan> {
    const params = new URLSearchParams({ provider });
    if (model) params.set('model', model);
    if (reasoningEffort) params.set('reasoningEffort', reasoningEffort);
    if (accountProfileId) params.set('accountProfileId', accountProfileId);
    return this.request<MobileSessionPlan>('GET', `/api/session-plan?${params.toString()}`);
  }

  async recentDirs(): Promise<MobileRecentDirDto[]> { return this.request('GET', '/api/recent-dirs'); }

  async quota(): Promise<MobileQuotaStateDto> { return this.request('GET', '/api/quota'); }

  async loops(): Promise<MobileLoopRunDto[]> { return this.request('GET', '/api/loops'); }

  async loop(id: string): Promise<MobileLoopDetailDto> {
    return this.request('GET', `/api/loops/${encodeURIComponent(id)}`);
  }

  async controlLoop(id: string, action: 'pause' | 'resume' | 'stop'): Promise<MobileLoopControlResponse> {
    return this.request('POST', `/api/loops/${encodeURIComponent(id)}/${action}`, {});
  }

  async planQueue(): Promise<{ runs: MobilePlanQueueRunDto[] }> {
    return this.request('GET', '/api/plan-queue');
  }

  async answerPlanQueue(itemId: string, optionId: string): Promise<{ ok: true }> {
    return this.request('POST', `/api/plan-queue/${encodeURIComponent(itemId)}/answer`, { optionId });
  }

  async controlPlanQueue(id: string, action: MobilePlanQueueControlRequest['action']): Promise<{ ok: true }> {
    return this.request('POST', `/api/plan-queue/${encodeURIComponent(id)}/control`, { action });
  }

  async choosePlanQueueDirectChange(itemId: string, choice: MobilePlanQueueDirectChangeChoice): Promise<{ ok: true }> {
    return this.request('POST', `/api/plan-queue/${encodeURIComponent(itemId)}/direct-change`, { choice });
  }

  async planQueueDiffstat(itemId: string): Promise<MobilePlanQueueDiffstatDto> {
    return this.request('GET', `/api/plan-queue/${encodeURIComponent(itemId)}/diffstat`);
  }

  async docReviews(): Promise<MobileDocReviewSummaryDto[]> {
    return this.request('GET', '/api/doc-reviews');
  }

  async docReview(id: string): Promise<MobileDocReviewDetailDto> {
    return this.request('GET', `/api/doc-reviews/${encodeURIComponent(id)}`);
  }

  async submitDocReview(id: string, body: MobileDocReviewDecisionRequest): Promise<MobileDocReviewDecisionResponse> {
    return this.request('POST', `/api/doc-reviews/${encodeURIComponent(id)}/decision`, body);
  }

  async continueHistory(id: string): Promise<MobileHistoryContinueResponse> {
    return this.request('POST', `/api/history/${encodeURIComponent(id)}/continue`, {});
  }

  async wakeInstance(instanceId: string): Promise<MobileWakeResponse> {
    return this.request('POST', `/api/instances/${encodeURIComponent(instanceId)}/wake`, {});
  }

  async respondBrowser(requestId: string, decisionAction: 'allow' | 'deny'): Promise<{ ok: true }> {
    return this.request('POST', `/api/browser-approvals/${encodeURIComponent(requestId)}/respond`, { decisionAction });
  }

  async respondProtected(requestId: string, decisionAction: 'allow' | 'deny'): Promise<MobileProtectedApprovalRespondResponse> {
    const body: MobileProtectedApprovalRespondRequest = { decisionAction };
    return this.request('POST', `/api/protected-approvals/${encodeURIComponent(requestId)}/respond`, body);
  }

  /** Invitations this host has for the phone to pair with another Harness. Asking changes nothing. */
  async pairingInvitations(): Promise<MobilePairingInvitationDto[]> {
    return this.request('GET', '/api/pairing-invitations');
  }

  /**
   * Accepting makes this host ask the home base for a one-time code and hands it back here, once. The caller pairs
   * with it straight away; the code is never kept.
   */
  async acceptPairingInvitation(id: string): Promise<MobilePairingInvitationAcceptResponse> {
    return this.request('POST', `/api/pairing-invitations/${encodeURIComponent(id)}/accept`, {});
  }

  async declinePairingInvitation(id: string): Promise<{ ok: true }> {
    return this.request('POST', `/api/pairing-invitations/${encodeURIComponent(id)}/decline`, {});
  }

  async automations(): Promise<MobileAutomationDto[]> {
    return this.request('GET', '/api/automations');
  }

  async runAutomation(automationId: string, idempotencyKey: string): Promise<MobileAutomationRunResponse> {
    return this.request(
      'POST',
      `/api/automations/${encodeURIComponent(automationId)}/run`,
      { idempotencyKey },
    );
  }

  /** Persisted sessions (live + archived), newest first. */
  async history(): Promise<MobileHistorySessionDto[]> { return this.request('GET', '/api/history'); }

  /** Transcript of one persisted session. */
  async historyMessages(chatId: string): Promise<MobileMessageDto[]> {
    return this.request<MobileMessageDto[]>(
      'GET',
      `/api/history/${encodeURIComponent(chatId)}/messages`,
    );
  }

  async historyMessagePage(chatId: string, beforeSeq?: number): Promise<MobileMessageDto[] | MobileMessagesResumeDto> {
    return this.request('GET', `/api/history/${encodeURIComponent(chatId)}/messages?${
      beforeSeq === undefined ? 'withCursor=1' : `beforeSeq=${beforeSeq}&limit=100`}`);
  }

  async setPause(paused: boolean): Promise<void> {
    const current = this.requestScope();
    const state = await this.request<MobilePauseDto>('POST', '/api/pause', { paused });
    if (current()) this._pause.set(state);
  }

  async registerApnsToken(deviceId: string, apnsToken: string): Promise<void> {
    await this.request('POST', `/api/devices/${encodeURIComponent(deviceId)}/apns-token`, { apnsToken });
  }

  /** Register (or clear, with an empty token) a session's Live Activity push token. */
  async registerLiveActivityToken(
    deviceId: string,
    instanceId: string,
    token: string,
  ): Promise<void> {
    await this.request('POST', `/api/devices/${encodeURIComponent(deviceId)}/live-activity-token`, {
      instanceId,
      token,
    });
  }

}
