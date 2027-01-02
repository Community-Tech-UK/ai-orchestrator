import type { IncomingMessage, ServerResponse } from "http";
import type {
  FileAttachment,
  Instance,
  InstanceCreateConfig,
  InterruptOrigin,
} from "../../shared/types/instance.types";
import type {
  MobileMemberProfile,
  MobileInputResponse,
  MobileSteerResponse,
  MobileInstanceDto,
  MobilePauseDto,
  MobileQueuedMessageDto,
} from "../../shared/types/mobile-gateway.types";
import {
  REASONING_EFFORTS,
  type ReasoningEffort,
} from "../../shared/types/provider.types";
import type { SubsystemLogger } from "../logging/logger";
import {
  getIdempotencyStore,
  IdempotencyStore,
} from "../transport/idempotency-store";
import { revealHiddenAutomationSession } from "../automations/automation-hidden-outcome";
import { getUnifiedModelCatalog } from "../providers/unified-model-catalog-service";
import type { EmitterLike } from "./mobile-gateway-events";
import { handleMobileInstanceMessages } from "./mobile-gateway-history-handlers";
import { readJsonBody, sendJsonResponse } from "./mobile-gateway-http-utils";
import {
  handleMobileModelRoutes,
  type MobileModelCatalogSource,
  type MobileModelLister,
} from "./mobile-gateway-model-handlers";
import { isOwnerOnlyPrompt, type MobileGatewayPromptStore } from "./mobile-gateway-prompt-store";
import { resolveMobileSessionPlan } from "./mobile-gateway-session-plan";
import type { MobileGatewayStreamCursor } from "./mobile-gateway-stream-cursor";
import {
  handleMobileQueueRoutes,
  MobileInputQueue,
  shouldQueueInput,
  UnconfirmedDeliveryError,
} from "./mobile-input-queue";
import { isValidMobileAttachments, validateMobileInput } from './mobile-input-validation';
import { ProviderAccountProfileIdSchema } from '@contracts/schemas/provider-account';
import type { ResumeDeferredOptions } from '../instance/lifecycle/deferred-permission-options';
import { stopLoopsForSessions } from '../orchestration/loop-stop-for-sessions';
import type { PersonInputOrigin } from '../../shared/types/input-provenance.types';
import type { QuotaAccountProfile } from '../../shared/utils/provider-quota-account-sections';
import { buildMobileCreateConfig } from './mobile-gateway-create-config';
import { MobileSessionRequestError } from './mobile-gateway-member-session';
import { findMessageDeliveryTarget } from '../instance/message-delivery';
import type { InstanceSendInputOptions } from '../instance/instance-input-cancellation';

type DeliveryOptions = Pick<InstanceSendInputOptions, 'userMessageId' | 'onProviderInputDelivered'>;
const MOBILE_MESSAGE_ID = /^mobile-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const MESSAGE_REPLAY_LIMIT = 300;
const VALID_REASONING_EFFORTS = new Set<string>(REASONING_EFFORTS);

export interface GatewayOrchestrationSource extends EmitterLike {
  /** `not-pending` means the card had already closed, so nothing was sent. */
  respondToUserAction(
    requestId: string,
    approved: boolean,
    selectedOption?: string,
  ): 'resolved' | 'not-pending' | 'dedicated-channel' | void;
}

export interface GatewayInstanceSource extends EmitterLike {
  getAllInstances(): Instance[];
  getInstance(id: string): Instance | undefined;
  /** Re-broadcasts current state; used to push the hidden-automation reveal stamp. */
  queueInstanceUpdate?(instanceId: string, update: Record<string, never>): void;
  sendInput(
    instanceId: string,
    message: string,
    attachments?: FileAttachment[],
    options?: DeliveryOptions & { origin?: PersonInputOrigin },
  ): Promise<void>;
  steerInput(instanceId: string, message: string, attachments?: FileAttachment[], origin?: PersonInputOrigin, delivery?: DeliveryOptions): Promise<void>;
  interruptInstance(instanceId: string, origin?: InterruptOrigin): boolean;
  terminateInstance(instanceId: string, graceful?: boolean): Promise<void>;
  resumeAfterDeferredPermission(
    instanceId: string,
    approved: boolean,
    updatedInput?: Record<string, unknown>,
    options?: ResumeDeferredOptions,
  ): Promise<void>;
  recordInputRequiredPermissionDecision(params: {
    instanceId: string;
    requestId: string;
    action: "allow" | "deny";
    scope: "once" | "session" | "always";
  }): void;
  clearPendingInputRequiredPermission(
    instanceId: string,
    requestId: string,
  ): void;
  renameInstance(instanceId: string, displayName: string): void;
  changeModel(instanceId: string, newModel: string): Promise<Instance>;
  createInstance(config: InstanceCreateConfig): Promise<Instance>;
  getOrchestrationHandler(): GatewayOrchestrationSource;
  restoreFromHistory(entryId: string): Promise<{
    instanceId: string;
    sessionId: string;
    historyThreadId: string;
    restoreMode: 'native-resume' | 'resume-unconfirmed' | 'replay-fallback' | 'fresh';
  }>;
  wakeInstance(instanceId: string): Promise<void>;
}

export interface MobileGatewayInstanceRouteDeps {
  getInstanceSource(): GatewayInstanceSource;
  getPauseState(): MobilePauseDto;
  promptStore: MobileGatewayPromptStore;
  streamCursor: MobileGatewayStreamCursor;
  markCompletionViewed(instanceId: string): void;
  scheduleSnapshotBroadcast(): void;
  serializeInstance(instance: Instance): MobileInstanceDto;
  resolveNodeId(nameOrId: string): string | null;
  getModelCatalog(): MobileModelCatalogSource | undefined;
  getListDynamicModels(): MobileModelLister | undefined;
  getAccountProfiles(): readonly QuotaAccountProfile[];
  logger: SubsystemLogger;
}

/**
 * Routes and queue state for every `/api/instances` command. `member` is set
 * when the request comes from a person other than the owner.
 */
export class MobileGatewayInstanceRoutes {
  private readonly sendInFlight = new Set<string>();
  private readonly inputQueue: MobileInputQueue;

  constructor(private readonly deps: MobileGatewayInstanceRouteDeps) {
    this.inputQueue = new MobileInputQueue({
      getInstance: (instanceId) => this.source().getInstance(instanceId),
      isPaused: (instanceId) =>
        this.deps.getPauseState().isPaused || this.sendInFlight.has(instanceId),
      deliver: (instanceId, item) =>
        this.dispatchSend("input", instanceId, item.message, item.attachments, item.enqueuedAt, item.id),
      onChange: () => this.deps.scheduleSnapshotBroadcast(),
      logger: deps.logger,
    });
  }

  async handle(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    segments: string[],
    method: string,
    member?: MobileMemberProfile,
  ): Promise<boolean> {
    if (
      await handleMobileModelRoutes(
        this.modelDeps(),
        req,
        res,
        segments,
        method,
      )
    )
      return true;
    if (
      segments[1] === "session-plan" &&
      segments.length === 2 &&
      method === "GET"
    ) {
      await this.handleSessionPlan(res, url);
      return true;
    }
    if (segments[1] !== "instances") return false;

    // Listing sessions is per person, so the gateway answers GET itself.
    if (segments.length === 2 && method === "POST") {
      await this.handleCreate(req, res, member);
      return true;
    }

    if (segments.length === 4) {
      const instanceId = decodeURIComponent(segments[2]);
      const action = segments[3];
      if (action === "messages" && method === "GET") {
        this.handleMessages(res, instanceId, url);
        return true;
      }
      if ((action === "input" || action === "steer") && method === "POST") {
        await this.handleInput(req, res, instanceId, action);
        return true;
      }
      if (action === "respond" && method === "POST") {
        await this.handleRespond(req, res, instanceId, member !== undefined);
        return true;
      }
      if (action === "interrupt" && method === "POST") {
        await this.handleInterrupt(req, res, instanceId);
        return true;
      }
      if (action === "terminate" && method === "POST") {
        await this.handleTerminate(req, res, instanceId);
        return true;
      }
      if (action === "rename" && method === "POST") {
        await this.handleRename(req, res, instanceId);
        return true;
      }
      // Dismisses a "finished" item without opening the conversation.
      if (action === "viewed" && method === "POST") {
        if (!this.source().getInstance(instanceId)) {
          sendJsonResponse(res, 404, { error: "Instance not found" });
          return true;
        }
        this.deps.markCompletionViewed(instanceId);
        sendJsonResponse(res, 200, { ok: true });
        return true;
      }
    }

    if (method === "POST" && segments.length === 6 && segments[3] === "queue" && segments[5] === "send-now") {
      const instanceId = decodeURIComponent(segments[2]);
      await this.inputQueue.sendNow(instanceId, decodeURIComponent(segments[4]), item => {
        this.deps.markCompletionViewed(instanceId);
        return this.dispatchSend("steer", instanceId, item.message, item.attachments, item.enqueuedAt, item.id);
      });
      sendJsonResponse(res, 200, { ok: true } satisfies MobileSteerResponse);
      return true;
    }
    return handleMobileQueueRoutes(this.inputQueue, res, segments, method);
  }

  queuedMessages(instanceId: string): MobileQueuedMessageDto[] | undefined {
    return this.inputQueue.toDto(instanceId);
  }

  clearInstance(instanceId: string): void {
    this.inputQueue.clear(instanceId);
  }

  clearSendInFlight(instanceId: string): void {
    this.sendInFlight.delete(instanceId);
  }

  clearAll(): void {
    this.inputQueue.clearAll();
  }

  drain(instanceId: string): void {
    this.inputQueue.onStatusChange(instanceId);
  }

  drainAll(): void {
    for (const instance of this.source().getAllInstances())
      void this.inputQueue.drain(instance.id);
  }

  private source(): GatewayInstanceSource {
    return this.deps.getInstanceSource();
  }

  private modelDeps() {
    return {
      instanceManager: this.source(),
      modelCatalog: this.deps.getModelCatalog() ?? getUnifiedModelCatalog(),
      listDynamicModels: this.deps.getListDynamicModels(),
      serializeInstance: (instance: Instance) =>
        this.deps.serializeInstance(instance),
      logger: this.deps.logger,
    };
  }

  private async handleSessionPlan(
    res: ServerResponse,
    url: URL,
  ): Promise<void> {
    const provider = url.searchParams.get("provider") ?? undefined;
    const model = url.searchParams.get("model") ?? undefined;
    const requestedEffort = url.searchParams.get("reasoningEffort");
    const reasoningEffort =
      requestedEffort && VALID_REASONING_EFFORTS.has(requestedEffort)
        ? (requestedEffort as ReasoningEffort)
        : undefined;
    const plan = await resolveMobileSessionPlan({
      provider,
      model,
      reasoningEffort,
      accountProfileId: url.searchParams.get("accountProfileId") ?? undefined,
    });
    sendJsonResponse(res, 200, plan);
  }

  private handleMessages(
    res: ServerResponse,
    instanceId: string,
    url: URL,
  ): void {
    handleMobileInstanceMessages(
      {
        getInstance: (id) => this.source().getInstance(id),
        streamCursor: this.deps.streamCursor,
        markCompletionViewed: (id) => this.deps.markCompletionViewed(id),
        messageReplayLimit: MESSAGE_REPLAY_LIMIT,
        sendJson: (response, code, payload) =>
          sendJsonResponse(response, code, payload),
        logger: this.deps.logger,
      },
      res,
      instanceId,
      url,
    );
  }

  private async handleInput(
    req: IncomingMessage,
    res: ServerResponse,
    instanceId: string,
    action: "input" | "steer",
  ): Promise<void> {
    const body = validateMobileInput(await readJsonBody(req).catch(() => null));
    if (!body) {
      sendJsonResponse(res, 400, { error: "Invalid message or attachments" });
      return;
    }
    const { message, attachments } = body;
    const instance = this.source().getInstance(instanceId);
    if (!instance) {
      sendJsonResponse(res, 404, { error: "Instance not found" });
      return;
    }
    const key = body.idempotencyKey;
    // Only phone-generated ids can name a transcript row. Older clients may send arbitrary dedupe keys.
    const messageId = key && MOBILE_MESSAGE_ID.test(key) ? key : undefined;
    const existingQueueItem = messageId && this.queuedMessages(instanceId)?.find(item => item.id === messageId);
    if (existingQueueItem || (messageId && findMessageDeliveryTarget(instance, messageId)) ||
        (key && getIdempotencyStore().isDuplicate(IdempotencyStore.compose("input", instanceId, key)))) {
      sendJsonResponse(res, 200, {
        ok: true, duplicate: true, ...(existingQueueItem ? { queued: true, queueId: existingQueueItem.id } : {}),
      } satisfies MobileInputResponse);
      return;
    }
    if (action === "steer" && this.sendInFlight.has(instanceId)) {
      sendJsonResponse(res, 409, { error: "Another message is still being sent. Try again in a moment." });
      return;
    }
    this.deps.markCompletionViewed(instanceId);
    if (action === "input" && (shouldQueueInput(instance, this.deps.getPauseState().isPaused) ||
        this.sendInFlight.has(instanceId) || this.inputQueue.size(instanceId) > 0)) {
      const parked = this.inputQueue.enqueue(instanceId, message, attachments, messageId);
      if (!parked) {
        sendJsonResponse(res, 429, {
          error:
            "Too many messages queued for this session — wait for it to catch up.",
        });
        return;
      }
      void this.inputQueue.drain(instanceId);
      const queued: MobileInputResponse = {
        ok: true,
        queued: true,
        queueId: parked.id,
      };
      sendJsonResponse(res, 200, queued);
      return;
    }

    await this.dispatchSend(action, instanceId, message, attachments, Date.now(), messageId);
    sendJsonResponse(res, 200, { ok: true } satisfies MobileInputResponse);
  }

  private async dispatchSend(
    action: "input" | "steer",
    instanceId: string,
    message: string,
    attachments: FileAttachment[] | undefined,
    typedAt: number,
    userMessageId: string | undefined,
  ): Promise<void> {
    this.sendInFlight.add(instanceId);
    try {
      const source = this.source();
      revealHiddenAutomationSession(source, instanceId);
      const origin: PersonInputOrigin = { kind: 'person', typedAt };
      // Some adapters keep the promise open until the reply ends. A later turn failure
      // must never requeue an input the provider has already taken.
      await new Promise<void>((resolve, reject) => {
        let accepted = false;
        const delivery = { userMessageId, onProviderInputDelivered: () => { accepted = true; resolve(); } };
        const turn = action === "steer"
          ? source.steerInput(instanceId, message, attachments, origin, delivery)
          : source.sendInput(instanceId, message, attachments, { origin, ...delivery });
        turn.then(resolve, error => {
          if (accepted) this.deps.logger.warn('Mobile turn ended with an error after acceptance', { instanceId });
          else reject(error);
        });
      });
    } catch (error) {
      const instance = this.source().getInstance(instanceId);
      const state = instance && findMessageDeliveryTarget(instance, userMessageId)?.metadata?.['deliveryState'];
      if (state === 'accepted') return;
      if (state === 'uncertain') throw new UnconfirmedDeliveryError();
      throw error;
    } finally {
      this.sendInFlight.delete(instanceId);
    }
  }

  private async handleRespond(
    req: IncomingMessage,
    res: ServerResponse,
    instanceId: string,
    fromMember: boolean,
  ): Promise<void> {
    const body = (await readJsonBody(req)) as {
      requestId?: unknown;
      decisionAction?: unknown;
      decisionScope?: unknown;
      response?: unknown;
      updatedInput?: unknown;
      idempotencyKey?: unknown;
    };
    const requestId = typeof body.requestId === "string" ? body.requestId : "";
    const decisionAction =
      body.decisionAction === "allow" ||
      body.decisionAction === "deny" ||
      body.decisionAction === "modify"
        ? body.decisionAction
        : null;
    const decisionScope =
      body.decisionScope === "once" ||
      body.decisionScope === "session" ||
      body.decisionScope === "always"
        ? body.decisionScope
        : undefined;

    let updatedInput: Record<string, unknown> | undefined;
    if (body.updatedInput !== undefined) {
      if (
        typeof body.updatedInput !== "object" ||
        body.updatedInput === null ||
        Array.isArray(body.updatedInput) ||
        Object.keys(body.updatedInput as object).length === 0
      ) {
        sendJsonResponse(res, 400, {
          error: "updatedInput must be a non-empty plain object",
        });
        return;
      }
      updatedInput = body.updatedInput as Record<string, unknown>;
    }

    if (!requestId || !decisionAction) {
      sendJsonResponse(res, 400, {
        error: "requestId and decisionAction (allow|deny|modify) required",
      });
      return;
    }
    if (decisionAction === "modify" && !updatedInput) {
      sendJsonResponse(res, 400, {
        error:
          "decisionAction 'modify' requires a non-empty updatedInput object",
      });
      return;
    }

    const respondKey =
      typeof body.idempotencyKey === "string" && body.idempotencyKey.length > 0
        ? body.idempotencyKey
        : requestId;
    if (
      getIdempotencyStore().isDuplicate(
        IdempotencyStore.compose("respond", instanceId, respondKey),
      )
    ) {
      sendJsonResponse(res, 200, { ok: true, duplicate: true });
      return;
    }

    if (decisionAction === "modify") {
      this.deps.logger.warn(
        "Mobile: deferred permission modify decision — CLI support unverified",
        {
          instanceId,
          requestId,
          updatedInputKeys: Object.keys(updatedInput!),
        },
      );
    }

    const prompt = this.deps.promptStore.get(requestId);
    if (!prompt || prompt.instanceId !== instanceId) {
      sendJsonResponse(res, 404, { error: "Prompt not found" });
      return;
    }
    // Browser approvals are the owner's call and have their own route.
    if (fromMember && isOwnerOnlyPrompt(prompt)) {
      sendJsonResponse(res, 403, { error: "This is not available on your profile." });
      return;
    }
    // Browser and protected-change approvals are answered on their own routes, which check the real request.
    if (isOwnerOnlyPrompt(prompt)) {
      sendJsonResponse(res, 409, { error: "Approve this on its own card." });
      return;
    }

    const approved = decisionAction !== "deny";
    if (prompt.kind === "user-action") {
      const response =
        typeof body.response === "string" ? body.response : undefined;
      const outcome = this.source()
        .getOrchestrationHandler()
        .respondToUserAction(requestId, approved, response);
      this.deps.promptStore.clear(requestId);
      if (outcome === "not-pending") {
        sendJsonResponse(res, 409, { error: "That request has already closed, so nothing was sent" });
        return;
      }
      sendJsonResponse(res, 200, { ok: true, responded: true });
      return;
    }

    const resumeUpdatedInput =
      decisionAction === "modify" ? updatedInput : undefined;
    await this.source().resumeAfterDeferredPermission(
      instanceId,
      approved,
      resumeUpdatedInput,
      { requestId, denyNote: !approved && typeof body.response === "string" ? body.response : undefined },
    );
    if (decisionScope) {
      this.source().recordInputRequiredPermissionDecision({
        instanceId,
        requestId,
        action: decisionAction === "modify" ? "allow" : decisionAction,
        scope: decisionScope,
      });
    } else {
      this.source().clearPendingInputRequiredPermission(instanceId, requestId);
    }
    this.deps.promptStore.clear(requestId);
    sendJsonResponse(res, 200, { ok: true, resumed: true });
  }

  private async handleInterrupt(
    req: IncomingMessage,
    res: ServerResponse,
    instanceId: string,
  ): Promise<void> {
    if (!this.source().getInstance(instanceId)) {
      sendJsonResponse(res, 404, { error: "Instance not found" });
      return;
    }
    const body = (await readJsonBody(req).catch(() => ({}))) as {
      idempotencyKey?: unknown;
    };
    const idempotencyKey =
      typeof body.idempotencyKey === "string" ? body.idempotencyKey : undefined;
    if (
      idempotencyKey &&
      getIdempotencyStore().isDuplicate(
        IdempotencyStore.compose("interrupt", instanceId, idempotencyKey),
      )
    ) {
      sendJsonResponse(res, 200, { ok: true, duplicate: true });
      return;
    }
    const accepted = this.source().interruptInstance(
      instanceId,
      "mobile-gateway",
    );
    sendJsonResponse(res, 200, { ok: true, accepted });
  }

  private async handleTerminate(
    req: IncomingMessage,
    res: ServerResponse,
    instanceId: string,
  ): Promise<void> {
    const body = (await readJsonBody(req).catch(() => ({}))) as {
      graceful?: unknown;
      idempotencyKey?: unknown;
    };
    const idempotencyKey =
      typeof body.idempotencyKey === "string" ? body.idempotencyKey : undefined;
    if (
      idempotencyKey &&
      getIdempotencyStore().isDuplicate(
        IdempotencyStore.compose("terminate", instanceId, idempotencyKey),
      )
    ) {
      sendJsonResponse(res, 200, { ok: true, duplicate: true });
      return;
    }
    await stopLoopsForSessions([instanceId]);
    await this.source().terminateInstance(instanceId, body.graceful !== false);
    this.deps.promptStore.clearForInstance(instanceId);
    sendJsonResponse(res, 200, { ok: true });
  }

  private async handleRename(
    req: IncomingMessage,
    res: ServerResponse,
    instanceId: string,
  ): Promise<void> {
    const body = (await readJsonBody(req)) as { displayName?: unknown };
    const displayName =
      typeof body.displayName === "string" ? body.displayName.trim() : "";
    if (!displayName) {
      sendJsonResponse(res, 400, { error: "displayName required" });
      return;
    }
    if (!this.source().getInstance(instanceId)) {
      sendJsonResponse(res, 404, { error: "Instance not found" });
      return;
    }
    this.source().renameInstance(instanceId, displayName.slice(0, 200));
    sendJsonResponse(res, 200, { ok: true });
  }

  private async handleCreate(
    req: IncomingMessage,
    res: ServerResponse,
    member?: MobileMemberProfile,
  ): Promise<void> {
    const body = (await readJsonBody(req)) as {
      workingDirectory?: unknown;
      provider?: unknown;
      model?: unknown;
      reasoningEffort?: unknown;
      accountProfileId?: unknown;
      initialPrompt?: unknown;
      attachments?: unknown;
      forceNodeId?: unknown;
      nodeName?: unknown;
    };
    const workingDirectory =
      typeof body.workingDirectory === "string"
        ? body.workingDirectory.trim()
        : "";
    if (!member && !workingDirectory) {
      sendJsonResponse(res, 400, { error: "workingDirectory required" });
      return;
    }
    if (!isValidMobileAttachments(body.attachments)) {
      sendJsonResponse(res, 400, { error: "Invalid attachments" });
      return;
    }
    const attachments =
      Array.isArray(body.attachments) && body.attachments.length > 0
        ? (body.attachments as FileAttachment[])
        : undefined;
    const reasoningEffort =
      typeof body.reasoningEffort === "string" &&
      VALID_REASONING_EFFORTS.has(body.reasoningEffort)
        ? (body.reasoningEffort as ReasoningEffort)
        : undefined;
    let accountProfileId: string | undefined;
    if (body.accountProfileId !== undefined) {
      const parsed = ProviderAccountProfileIdSchema.safeParse(body.accountProfileId);
      if (!parsed.success) {
        sendJsonResponse(res, 400, { error: "accountProfileId is not a valid account" });
        return;
      }
      accountProfileId = parsed.data;
    }

    let config: InstanceCreateConfig;
    try {
      config = buildMobileCreateConfig(
        {
          workingDirectory,
          provider: typeof body.provider === "string" ? body.provider : undefined,
          model: typeof body.model === "string" ? body.model : undefined,
          reasoningEffort,
          accountProfileId,
          initialPrompt: typeof body.initialPrompt === "string" ? body.initialPrompt : undefined,
          attachments,
          forceNodeId:
            typeof body.forceNodeId === "string" && body.forceNodeId.trim()
              ? body.forceNodeId.trim()
              : undefined,
          nodeName: typeof body.nodeName === "string" ? body.nodeName.trim() : "",
        },
        member,
        {
          accounts: () => this.deps.getAccountProfiles(),
          resolveNodeId: (nameOrId) => this.deps.resolveNodeId(nameOrId),
        },
      );
    } catch (error) {
      if (!(error instanceof MobileSessionRequestError)) throw error;
      sendJsonResponse(res, error.statusCode, { error: error.message });
      return;
    }
    const instance = await this.source().createInstance(config);
    sendJsonResponse(res, 200, this.deps.serializeInstance(instance));
  }
}
