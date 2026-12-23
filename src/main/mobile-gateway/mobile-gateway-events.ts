import type { LoopState } from "../../shared/types/loop.types";
import type { ProviderRuntimeEventEnvelope } from "@contracts/types/provider-runtime-events";
import type {
  MobilePauseDto,
} from "../../shared/types/mobile-gateway.types";
import { toOutputMessageFromProviderEnvelope } from "../providers/provider-output-event";
import {
  serializeMessage,
  WAITING_STATUSES,
  WORKING_STATUSES,
} from "./mobile-gateway-serializers";
import type { GatewayInstanceSource } from "./mobile-gateway-instance-routes";
import type { MobileGatewayPromptStore } from "./mobile-gateway-prompt-store";
import type { MobileGatewayStreamCursor } from "./mobile-gateway-stream-cursor";
import { isOperatorSession } from "./mobile-gateway-session-visibility";
import { isActiveLoopRuntimeState } from "../orchestration/loop-runtime-status";
import type { WaitingLoopView } from "./mobile-gateway-session-waiting";
import { routeFinishedNotice } from "../session-watcher/watcher-notices";
import type { MobileBroadcastEvent } from "./mobile-gateway-snapshot";

/** Minimal EventEmitter surface the gateway subscribes to and detaches from. */
export interface EmitterLike {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener(
    event: string,
    listener: (...args: unknown[]) => void,
  ): unknown;
}

export interface GatewayPauseSource extends EmitterLike {
  toPayload(): MobilePauseDto;
  addReason(reason: "user", meta?: Record<string, unknown>): void;
  removeReason(reason: "user"): void;
}

export interface GatewayLoopSource extends EmitterLike {
  getActiveLoops(): (Pick<LoopState, "chatId" | "endedAt"> & WaitingLoopView)[];
}

export interface MobileGatewayEventDeps {
  getInstanceSource(): GatewayInstanceSource;
  getPauseSource(): GatewayPauseSource;
  getLoopSource(): GatewayLoopSource | null;
  getPauseState(): MobilePauseDto;
  promptStore: MobileGatewayPromptStore;
  streamCursor: MobileGatewayStreamCursor;
  hasClients(): boolean;
  broadcast(event: MobileBroadcastEvent): void;
  scheduleSnapshotBroadcast(): void;
  /** Calls back whenever a session starts or stops waiting for the user's answer. Returns the function that stops it. */
  followSessionFlags(onChange: () => void): () => void;
  isInstanceBeingViewed(instanceId: string): boolean;
  clearInstanceQueue(instanceId: string): void;
  clearSendInFlight(instanceId: string): void;
  drainQueue(instanceId: string): void;
  drainAllQueues(): void;
  /** `question` is set when the session stopped on something only the user can answer. */
  sendCompletionPush(instanceId: string, question?: string): void;
  notifyDesktopViewed(instanceId: string): void;
  sendLiveActivityPush(
    instanceId: string,
    status: string,
    event?: "update" | "end",
  ): void;
  clearLiveActivityTokens(instanceId: string): void;
  /** Drop the remembered owner of a removed session once its last events are out. */
  forgetInstanceProfile(instanceId: string): void;
  warn(message: string, data?: Record<string, unknown>): void;
}

/** Owns gateway listener lifecycle, state edges, and completion tracking. */
export class MobileGatewayEvents {
  private readonly lastStatusByInstance = new Map<string, string>();
  private readonly unreadCompletions = new Set<string>();
  private orchestration: EmitterLike | null = null;
  private attachedPause: GatewayPauseSource | null = null;
  private attachedLoop: GatewayLoopSource | null = null;
  private stopFollowingFlags: (() => void) | null = null;

  private readonly onInstanceCreated = () =>
    this.deps.scheduleSnapshotBroadcast();
  private readonly onInstanceRemoved = (instanceId: unknown) =>
    this.handleInstanceRemoved(String(instanceId));
  private readonly onStateUpdate = (update: unknown) =>
    this.handleStateUpdate(update);
  private readonly onBatchUpdate = (updates: unknown) =>
    this.handleBatchUpdate(updates);
  private readonly onProviderEvent = (envelope: unknown) =>
    this.handleProviderEvent(envelope as ProviderRuntimeEventEnvelope);
  private readonly onInputRequired = (payload: unknown) =>
    this.deps.promptStore.handleInputRequired(payload);
  private readonly onInputRequiredResolved = (payload: unknown) =>
    this.deps.promptStore.handleInputRequiredResolved(payload);
  private readonly onUserAction = (request: unknown) =>
    this.deps.promptStore.handleUserAction(request);
  private readonly onPauseChange = () => {
    this.deps.broadcast({
      type: "pause-state",
      data: this.deps.getPauseState(),
    });
    if (!this.deps.getPauseState().isPaused) this.deps.drainAllQueues();
  };
  private readonly onLoopStateChanged = () =>
    this.deps.scheduleSnapshotBroadcast();

  constructor(private readonly deps: MobileGatewayEventDeps) {}

  attach(): void {
    const instanceManager = this.deps.getInstanceSource();
    this.lastStatusByInstance.clear();
    for (const instance of instanceManager.getAllInstances()) {
      this.lastStatusByInstance.set(instance.id, instance.status);
    }
    instanceManager.on("instance:created", this.onInstanceCreated);
    instanceManager.on("instance:removed", this.onInstanceRemoved);
    instanceManager.on("instance:state-update", this.onStateUpdate);
    instanceManager.on("instance:batch-update", this.onBatchUpdate);
    instanceManager.on("provider:normalized-event", this.onProviderEvent);
    instanceManager.on("instance:input-required", this.onInputRequired);
    instanceManager.on(
      "instance:input-required-resolved",
      this.onInputRequiredResolved,
    );

    try {
      this.orchestration = instanceManager.getOrchestrationHandler();
      this.orchestration.on("user-action-request", this.onUserAction);
    } catch (error) {
      this.deps.warn(
        "Could not attach orchestration listener",
        this.errorData(error),
      );
    }

    try {
      this.attachedPause = this.deps.getPauseSource();
      this.attachedPause.on("change", this.onPauseChange);
    } catch (error) {
      this.deps.warn("Could not attach pause listener", this.errorData(error));
    }

    try {
      this.attachedLoop = this.deps.getLoopSource();
      this.attachedLoop?.on("loop:state-changed", this.onLoopStateChanged);
    } catch (error) {
      this.deps.warn("Could not attach loop listener", this.errorData(error));
    }

    this.stopFollowingFlags = this.deps.followSessionFlags(() => this.deps.scheduleSnapshotBroadcast());
  }

  detach(): void {
    const instanceManager = this.deps.getInstanceSource();
    instanceManager.removeListener("instance:created", this.onInstanceCreated);
    instanceManager.removeListener("instance:removed", this.onInstanceRemoved);
    instanceManager.removeListener("instance:state-update", this.onStateUpdate);
    instanceManager.removeListener("instance:batch-update", this.onBatchUpdate);
    instanceManager.removeListener(
      "provider:normalized-event",
      this.onProviderEvent,
    );
    instanceManager.removeListener(
      "instance:input-required",
      this.onInputRequired,
    );
    instanceManager.removeListener(
      "instance:input-required-resolved",
      this.onInputRequiredResolved,
    );
    this.orchestration?.removeListener(
      "user-action-request",
      this.onUserAction,
    );
    this.orchestration = null;
    this.attachedPause?.removeListener("change", this.onPauseChange);
    this.attachedPause = null;
    this.attachedLoop?.removeListener(
      "loop:state-changed",
      this.onLoopStateChanged,
    );
    this.attachedLoop = null;
    this.stopFollowingFlags?.();
    this.stopFollowingFlags = null;
  }

  hasUnreadCompletion(instanceId: string): boolean {
    return this.unreadCompletions.has(instanceId);
  }

  /** The phone opened or dismissed this session, so the desktop's dot clears too. */
  markCompletionViewed(instanceId: string): void {
    this.clearCompletion(instanceId);
    this.deps.notifyDesktopViewed(instanceId);
  }

  /** The desktop opened this session, so the phone's "finished" item goes. */
  clearCompletion(instanceId: string): void {
    if (this.unreadCompletions.delete(instanceId))
      this.deps.scheduleSnapshotBroadcast();
  }

  private handleInstanceRemoved(instanceId: string): void {
    this.deps.promptStore.clearForInstance(instanceId);
    this.deps.clearInstanceQueue(instanceId);
    this.deps.clearSendInFlight(instanceId);
    this.lastStatusByInstance.delete(instanceId);
    this.unreadCompletions.delete(instanceId);
    this.deps.streamCursor.drop(instanceId);
    this.deps.sendLiveActivityPush(instanceId, "idle", "end");
    this.deps.clearLiveActivityTokens(instanceId);
    this.deps.forgetInstanceProfile(instanceId);
    this.deps.scheduleSnapshotBroadcast();
  }

  private handleStateUpdate(update: unknown): void {
    const state = update as { instanceId?: string; status?: string };
    if (state.instanceId && state.status)
      this.handleStatus(state.instanceId, state.status);
    this.deps.scheduleSnapshotBroadcast();
  }

  private handleBatchUpdate(updates: unknown): void {
    const batch = updates as {
      updates?: { instanceId?: string; status?: string }[];
    };
    for (const state of batch.updates ?? []) {
      if (state.instanceId && state.status)
        this.handleStatus(state.instanceId, state.status);
    }
    this.deps.scheduleSnapshotBroadcast();
  }

  private handleStatus(instanceId: string, status: string): void {
    if (!WAITING_STATUSES.has(status))
      this.deps.promptStore.clearForInstance(instanceId);
    this.notifyCompletionOnIdle(instanceId, status);
    this.deps.drainQueue(instanceId);
  }

  private notifyCompletionOnIdle(instanceId: string, status: string): void {
    const previous = this.lastStatusByInstance.get(instanceId);
    this.lastStatusByInstance.set(instanceId, status);
    const wasActivityCandidate = previous !== undefined &&
      (WORKING_STATUSES.has(previous) || WAITING_STATUSES.has(previous));
    const isActivityCandidate = WORKING_STATUSES.has(status) || WAITING_STATUSES.has(status);
    if (previous !== status && isActivityCandidate) {
      this.deps.sendLiveActivityPush(instanceId, status);
    } else if (previous !== status && wasActivityCandidate) {
      this.deps.sendLiveActivityPush(instanceId, status, "end");
      this.deps.clearLiveActivityTokens(instanceId);
    }
    if (WORKING_STATUSES.has(status)) {
      this.unreadCompletions.delete(instanceId);
      return;
    }
    if (!previous || !WORKING_STATUSES.has(previous) || status !== "idle")
      return;
    if (!this.awaitsOperator(instanceId)) return;
    if (!this.deps.isInstanceBeingViewed(instanceId))
      this.unreadCompletions.add(instanceId);
    // The unread mark is set at once, as before; only the alert waits to learn what became of the stop.
    routeFinishedNotice(instanceId, {
      finished: () => this.deps.sendCompletionPush(instanceId),
      needsYou: (flag) => this.deps.sendCompletionPush(instanceId, flag.note ?? flag.question),
    });
  }

  /**
   * Only the operator's own sessions finishing a turn count as "finished and
   * ready to read". Background sessions and loop iterations report through
   * their own screens and pushes, so flagging them buried real questions.
   */
  private awaitsOperator(instanceId: string): boolean {
    const instance = this.deps.getInstanceSource().getInstance(instanceId);
    if (!instance || !isOperatorSession(instance)) return false;
    return !(this.attachedLoop?.getActiveLoops() ?? []).some(
      (loop) => loop.chatId === instanceId && isActiveLoopRuntimeState(loop),
    );
  }

  private handleProviderEvent(envelope: ProviderRuntimeEventEnvelope): void {
    if (!this.deps.hasClients()) return;
    const message = toOutputMessageFromProviderEnvelope(envelope);
    if (!message) return;
    if (serializeMessage(message) === null) return;
    const buffer = this.deps.getInstanceSource().getInstance(envelope.instanceId)?.outputBuffer ?? [];
    const cursor = this.deps.streamCursor.recordLive(envelope.instanceId, buffer, message);
    const dto = serializeMessage(cursor.message, cursor.bufferIndex);
    if (dto === null) return;
    this.deps.broadcast({
      type: "instance-output",
      data: {
        instanceId: envelope.instanceId,
        seq: envelope.seq,
        streamSeq: cursor.streamSeq,
        bufferIndex: cursor.bufferIndex,
        bufferGeneration: cursor.bufferGeneration,
        cursorEpoch: cursor.cursorEpoch,
        ...(envelope.adapterGeneration !== undefined
          ? { adapterGeneration: envelope.adapterGeneration }
          : {}),
        message: dto,
      },
    });
  }

  private errorData(error: unknown): Record<string, unknown> {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
