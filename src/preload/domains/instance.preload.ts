import { IpcRenderer, IpcRendererEvent } from 'electron';
import { IPC_CHANNELS } from '../generated/channels';
import type { IpcResponse } from './types';
import type { ModelRuntimeTarget } from '../../shared/types/local-model-runtime.types';
import type { ReasoningEffort } from '../../shared/types/provider.types';
import type { InstanceSendInputPayload, InstanceSteerInputPayload } from '@contracts/schemas/instance';

export function createInstanceDomain(
  ipcRenderer: IpcRenderer,
  ch: typeof IPC_CHANNELS,
  withAuth: (payload?: Record<string, unknown>) => Record<string, unknown> & { ipcAuthToken?: string } = (payload = {}) => payload,
) {
  return {
    // ============================================
    // Instance Management
    // ============================================

    /** Create a new instance. */
    createInstance: (payload: {
      workingDirectory: string;
      additionalDirectories?: string[];
      sessionId?: string;
      parentInstanceId?: string;
      displayName?: string;
      initialPrompt?: string;
      attachments?: unknown[];
      yoloMode?: boolean;
      launchMode?: 'orchestrated' | 'interactive';
      agentId?: string;
      provider?: 'claude' | 'codex' | 'antigravity' | 'copilot' | 'cursor' | 'grok' | 'opencode' | 'auto';
      model?: string;
      reasoningEffort?: ReasoningEffort | null;
      modelRuntimeTarget?: ModelRuntimeTarget;
      bareMode?: boolean;
      fastMode?: boolean;
      forceNodeId?: string;
      browserToolsMode?: 'eager' | 'deferred' | 'off';
      hardened?: boolean; signalFence?: boolean;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_CREATE, payload);
    },

    /**
     * Create a new instance and immediately send a message
     */
    createInstanceWithMessage: (payload: {
      workingDirectory: string;
      additionalDirectories?: string[];
      message: string;
      attachments?: unknown[];
      launchMode?: 'orchestrated' | 'interactive';
      agentId?: string;
      provider?: 'claude' | 'codex' | 'antigravity' | 'copilot' | 'cursor' | 'grok' | 'opencode' | 'auto';
      model?: string;
      reasoningEffort?: ReasoningEffort | null;
      modelRuntimeTarget?: ModelRuntimeTarget;
      yoloMode?: boolean;
      bareMode?: boolean;
      fastMode?: boolean;
      forceNodeId?: string; preferOtherComputer?: boolean;
      browserToolsMode?: 'eager' | 'deferred' | 'off';
      hardened?: boolean; signalFence?: boolean;
      /** Stable per-submission key; a retry with the same key is deduplicated. */
      idempotencyKey?: string;
      /** Set only when a person typed `message`. */
      origin?: { kind: 'person'; typedAt: number };
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(
        ch.INSTANCE_CREATE_WITH_MESSAGE,
        payload
      );
    },

    /**
     * Send input to an instance
     */
    sendInput: (payload: Omit<InstanceSendInputPayload, 'attachments'> & { attachments?: unknown[] }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_SEND_INPUT, payload);
    },

    /**
     * Steer the active turn with a follow-up message.
     */
    steerInput: (payload: Omit<InstanceSteerInputPayload, 'attachments'> & { attachments?: unknown[] }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_STEER_INPUT, payload);
    },

    instanceQueueSave: (payload: {
      instanceId: string;
      queue: {
        message: string;
        hadAttachmentsDropped: boolean;
        retryCount?: number;
        seededAlready?: boolean;
        kind?: 'queue' | 'steer';
      }[];
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_QUEUE_SAVE, payload);
    },

    instanceQueueLoadAll: (): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_QUEUE_LOAD_ALL);
    },

    /**
     * Terminate an instance
     */
    terminateInstance: (payload: {
      instanceId: string;
      graceful?: boolean; childPolicy?: import('../../shared/types/supervision.types').TerminationPolicy;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_TERMINATE, payload);
    },

    /**
     * Interrupt an instance (Ctrl+C equivalent)
     * Sends SIGINT to pause the current operation without terminating
     */
    interruptInstance: (payload: {
      instanceId: string;
      toSendQueued?: boolean;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_INTERRUPT, payload);
    },

    /**
     * Resume a session parked on a provider limit immediately (skip the wait).
     */
    providerLimitResumeNow: (payload: { instanceId: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_PROVIDER_LIMIT_RESUME_NOW, payload);
    },

    /**
     * Cancel a provider-limit park so the session will not auto-resume.
     */
    providerLimitCancel: (payload: { instanceId: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_PROVIDER_LIMIT_CANCEL, payload);
    },

    /**
     * Re-probe provider auth for a signed-out session; resumes the interrupted
     * turn when the user has signed back in.
     */
    authRepairRetry: (payload: { instanceId: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_AUTH_REPAIR_RETRY, payload);
    },

    /**
     * Dismiss the signed-out banner and stop watching for a sign-in.
     */
    authRepairCancel: (payload: { instanceId: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_AUTH_REPAIR_CANCEL, payload);
    },

    /**
     * WS7 Phase B — switch a session to the next eligible fallback provider now
     * (quota-park banner action).
     */
    instanceFailoverNow: (payload: { instanceId: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_FAILOVER_NOW, payload);
    },

    /**
     * WS13 slice 3 — grant a session-scoped Seatbelt writable root and restart
     * the hardened instance into the rebuilt jail (allow-and-retry).
     */
    hardenedAllowPath: (payload: { instanceId: string; path: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_HARDENED_ALLOW_PATH, payload);
    },

    /**
     * Restart an instance
     */
    restartInstance: (payload: { instanceId: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_RESTART, payload);
    },

    /**
     * Restart an instance with a fresh provider session and archived transcript.
     */
    restartFreshInstance: (payload: { instanceId: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_RESTART_FRESH, payload);
    },

    /**
     * Compact context for an instance (manual trigger)
     */
    loadOlderMessages: (payload: { instanceId: string; beforeOffset?: number; limit?: number }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_LOAD_OLDER_MESSAGES, payload);
    },

    /**
     * Full user-prompt index for a session (stored tally + main buffer),
     * for the transcript jump rail's always-correct tick list.
     */
    getPromptIndex: (payload: { instanceId: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_GET_PROMPT_INDEX, payload);
    },

    compactInstance: (payload: { instanceId: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_COMPACT, payload);
    },

    /**
     * Read-only manual-compaction preview (WS-B7): affected range, boundary,
     * mode (aio-managed / adapter-self-managed / unavailable). Never mutates
     * instance state.
     */
    previewCompaction: (payload: { instanceId: string; keepLatestExchanges?: number }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_COMPACTION_PREVIEW, payload);
    },

    /**
     * Boundary-aware manual compaction apply (WS-B7): creates a
     * pre-compaction checkpoint, then compacts honoring `keepLatestExchanges`
     * when given.
     */
    applyCompactionWithOptions: (payload: { instanceId: string; keepLatestExchanges?: number }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_COMPACTION_APPLY, payload);
    },

    recoverCompactionContext: (payload: {
      instanceId: string;
      markerId: string;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_RECOVER_COMPACTION_CONTEXT, payload);
    },

    /**
     * Deliver a provenance-wrapped text message into another live instance,
     * addressed by display name or id. Returns a discriminated result
     * (delivered/rejected/not-found/ambiguous), not a bare success/failure.
     */
    sendCrossSessionMessage: (payload: {
      sourceInstanceId: string;
      targetNameOrId: string;
      message: string;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_SEND_CROSS_SESSION_MESSAGE, payload);
    },

    /** List instances currently addressable for cross-session messaging, with reasons. */
    listMessageableSessions: (payload: { sourceInstanceId: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_LIST_MESSAGEABLE_SESSIONS, payload);
    },

    /** Toggle whether this instance accepts incoming cross-session messages. */
    toggleAllowIncomingSessionMessages: (payload: {
      instanceId: string;
      allow: boolean;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_TOGGLE_ALLOW_INCOMING_SESSION_MESSAGES, payload);
    },

    /**
     * Rename an instance
     */
    renameInstance: (payload: {
      instanceId: string;
      displayName: string;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_RENAME, payload);
    },

    /**
     * Change agent mode for an instance (preserves conversation context)
     */
    changeAgentMode: (payload: {
      instanceId: string;
      agentId: string;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_CHANGE_AGENT_MODE, payload);
    },

    /**
     * Toggle YOLO mode for an instance (preserves conversation context)
     */
    toggleYoloMode: (payload: {
      instanceId: string;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_TOGGLE_YOLO_MODE, payload);
    },

    /** Set or clear the process-local Computer Use policy for this live session. */
    setComputerUseMode: (payload: {
      instanceId: string;
      mode: 'guarded' | 'trusted' | 'unrestricted' | null;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_SET_COMPUTER_USE_MODE, withAuth(payload));
    },

    /**
     * Toggle or set fast mode for an instance (preserves conversation context).
     * Omit `fastMode` to flip the current value.
     */
    toggleFastMode: (payload: {
      instanceId: string;
      fastMode?: boolean;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_TOGGLE_FAST_MODE, payload);
    },

    /**
     * Subscribe to YOLO changes pushed from main: an applied toggle, or a
     * change queued/cancelled while the instance was busy. `pendingYoloMode`
     * carries the parked value (undefined when nothing is queued). Returns an
     * unsubscribe fn.
     */
    onYoloToggled: (
      callback: (payload: { instanceId: string; yoloMode: boolean; pendingYoloMode?: boolean }) => void
    ): (() => void) => {
      const listener = (
        _event: IpcRendererEvent,
        payload: { instanceId: string; yoloMode: boolean; pendingYoloMode?: boolean }
      ): void => callback(payload);
      ipcRenderer.on(ch.INSTANCE_YOLO_TOGGLED, listener);
      return () => ipcRenderer.removeListener(ch.INSTANCE_YOLO_TOGGLED, listener);
    },

    /**
     * Subscribe to fast-mode changes pushed from main (user toggle or provider
     * auto-revert when fast mode is unavailable). Returns an unsubscribe fn.
     */
    onFastToggled: (
      callback: (payload: { instanceId: string; fastMode: boolean; reason: 'user' | 'unavailable' }) => void
    ): (() => void) => {
      const listener = (
        _event: IpcRendererEvent,
        payload: { instanceId: string; fastMode: boolean; reason: 'user' | 'unavailable' }
      ): void => callback(payload);
      ipcRenderer.on(ch.INSTANCE_FAST_TOGGLED, listener);
      return () => ipcRenderer.removeListener(ch.INSTANCE_FAST_TOGGLED, listener);
    },

    /**
     * Change model and/or provider for an instance (preserves conversation
     * context). `model` may be omitted when `provider` is set — the backend
     * falls back to the remembered per-provider default. Requests made while
     * the instance is busy are queued and applied on the next idle.
     */
    changeModel: (payload: {
      instanceId: string;
      model?: string;
      reasoningEffort?: ReasoningEffort | null;
      modelRuntimeTarget?: ModelRuntimeTarget;
      provider?: 'claude' | 'codex' | 'antigravity' | 'copilot' | 'cursor' | 'grok' | 'opencode';
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_CHANGE_MODEL, payload);
    },

    /**
     * Terminate all instances
     */
    terminateAllInstances: (): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_TERMINATE_ALL);
    },

    /**
     * Get all instances
     */
    listInstances: (): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_LIST);
    },

    /**
     * Hibernate an instance
     */
    hibernateInstance: (payload: { instanceId: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_HIBERNATE, payload);
    },

    /**
     * Wake a hibernated instance
     */
    wakeInstance: (payload: { instanceId: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTANCE_WAKE, payload);
    },

    // ============================================
    // Event Listeners
    // ============================================

    /**
     * Listen for instance created events
     */
    onInstanceCreated: (callback: (instance: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, instance: unknown) =>
        callback(instance);
      ipcRenderer.on(ch.INSTANCE_CREATED, handler);
      return () =>
        ipcRenderer.removeListener(ch.INSTANCE_CREATED, handler);
    },

    /**
     * Listen for instance removed events
     */
    onInstanceRemoved: (callback: (instanceId: string) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, instanceId: string) =>
        callback(instanceId);
      ipcRenderer.on(ch.INSTANCE_REMOVED, handler);
      return () =>
        ipcRenderer.removeListener(ch.INSTANCE_REMOVED, handler);
    },

    /**
     * Listen for instance state updates
     */
    onInstanceStateUpdate: (
      callback: (update: unknown) => void
    ): (() => void) => {
      const handler = (_event: IpcRendererEvent, update: unknown) =>
        callback(update);
      ipcRenderer.on(ch.INSTANCE_STATE_UPDATE, handler);
      return () =>
        ipcRenderer.removeListener(ch.INSTANCE_STATE_UPDATE, handler);
    },

    /**
     * Listen for batch updates
     */
    onBatchUpdate: (callback: (batch: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, batch: unknown) =>
        callback(batch);
      ipcRenderer.on(ch.INSTANCE_BATCH_UPDATE, handler);
      return () =>
        ipcRenderer.removeListener(ch.INSTANCE_BATCH_UPDATE, handler);
    },

    onInstanceQueueInitialPrompt: (callback: (payload: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, payload: unknown) => callback(payload);
      ipcRenderer.on(ch.INSTANCE_QUEUE_INITIAL_PROMPT, handler);
      return () => ipcRenderer.removeListener(ch.INSTANCE_QUEUE_INITIAL_PROMPT, handler);
    },

    /**
     * Listen for compaction status updates
     */
    onCompactStatus: (callback: (data: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: unknown) =>
        callback(data);
      ipcRenderer.on(ch.INSTANCE_COMPACT_STATUS, handler);
      return () =>
        ipcRenderer.removeListener(ch.INSTANCE_COMPACT_STATUS, handler);
    },

    /**
     * Listen for context warning events (75%/80%/95% thresholds)
     */
    onContextWarning: (callback: (data: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: unknown) =>
        callback(data);
      ipcRenderer.on(ch.CONTEXT_WARNING, handler);
      return () =>
        ipcRenderer.removeListener(ch.CONTEXT_WARNING, handler);
    },

    /**
     * Listen for result-aware tool-loop detections (WS-A2: repeat-no-progress,
     * ping-pong, runaway). No generated `IPC_CHANNELS` entry exists for this
     * channel yet — main and renderer both use the raw `'instance:doom-loop'`
     * string (see `setupInstanceEventForwarding()` and `renderer-event-validation.ts`).
     */
    onInstanceDoomLoop: (callback: (data: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: unknown) =>
        callback(data);
      ipcRenderer.on('instance:doom-loop', handler);
      return () =>
        ipcRenderer.removeListener('instance:doom-loop', handler);
    },

    /**
     * Listen for orchestration activity updates (child spawn, debate, verification progress)
     */
    onOrchestrationActivity: (callback: (data: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: unknown) =>
        callback(data);
      ipcRenderer.on(ch.ORCHESTRATION_ACTIVITY, handler);
      return () =>
        ipcRenderer.removeListener(ch.ORCHESTRATION_ACTIVITY, handler);
    },

    /**
     * Listen for instance hibernated events
     */
    onInstanceHibernated: (callback: (data: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: unknown) =>
        callback(data);
      ipcRenderer.on(ch.INSTANCE_HIBERNATED, handler);
      return () =>
        ipcRenderer.removeListener(ch.INSTANCE_HIBERNATED, handler);
    },

    /**
     * Listen for instance waking events
     */
    onInstanceWaking: (callback: (data: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: unknown) =>
        callback(data);
      ipcRenderer.on(ch.INSTANCE_WAKING, handler);
      return () =>
        ipcRenderer.removeListener(ch.INSTANCE_WAKING, handler);
    },

    /**
     * Listen for instance transcript chunk events
     */
    onInstanceTranscriptChunk: (callback: (data: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: unknown) =>
        callback(data);
      ipcRenderer.on(ch.INSTANCE_TRANSCRIPT_CHUNK, handler);
      return () =>
        ipcRenderer.removeListener(ch.INSTANCE_TRANSCRIPT_CHUNK, handler);
    },

    /**
     * Listen for menu events (e.g. new instance from OS menu)
     */
    onMenuEvent: (callback: (data: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: unknown) =>
        callback(data);
      ipcRenderer.on(ch.MENU_NEW_INSTANCE, handler);
      return () =>
        ipcRenderer.removeListener(ch.MENU_NEW_INSTANCE, handler);
    },

    /**
     * Listen for the OS menu's Settings… action (Cmd+,).
     */
    onMenuOpenSettings: (callback: (data: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: unknown) =>
        callback(data);
      ipcRenderer.on(ch.MENU_OPEN_SETTINGS, handler);
      return () =>
        ipcRenderer.removeListener(ch.MENU_OPEN_SETTINGS, handler);
    },

    // ============================================
    // User Action Requests (Orchestrator -> User)
    // ============================================

    /**
     * Listen for user action requests from the orchestrator
     */
    onUserActionRequest: (callback: (request: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, request: unknown) =>
        callback(request);
      ipcRenderer.on(ch.USER_ACTION_REQUEST, handler);
      return () =>
        ipcRenderer.removeListener(ch.USER_ACTION_REQUEST, handler);
    },

    /**
     * Respond to a user action request
     */
    respondToUserAction: (
      requestId: string,
      approved: boolean,
      selectedOption?: string
    ): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.USER_ACTION_RESPOND, {
        requestId,
        approved,
        selectedOption
      });
    },

    /**
     * Get all pending user action requests
     */
    listUserActionRequests: (): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.USER_ACTION_LIST);
    },

    /**
     * Get pending user action requests for a specific instance
     */
    listUserActionRequestsForInstance: (instanceId: string): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.USER_ACTION_LIST_FOR_INSTANCE, {
        instanceId
      });
    },

    // ============================================
    // Input Required (CLI Permission Prompts)
    // ============================================

    /**
     * Listen for input required events (permission prompts from CLI)
     */
    onInputRequired: (callback: (payload: {
      instanceId: string;
      requestId: string;
      prompt: string;
      timestamp: number;
      metadata?: Record<string, unknown>;
    }) => void): (() => void) => {
      console.log('[Preload] onInputRequired: Setting up listener');
      const handler = (_event: IpcRendererEvent, payload: {
        instanceId: string;
        requestId: string;
        prompt: string;
        timestamp: number;
        metadata?: Record<string, unknown>;
      }) => {
        console.log('=== [Preload] INPUT_REQUIRED IPC MESSAGE RECEIVED ===');
        console.log('[Preload] Payload:', JSON.stringify(payload, null, 2));
        console.log('[Preload] Calling callback...');
        callback(payload);
        console.log('[Preload] Callback executed');
        console.log('=== [Preload] INPUT_REQUIRED HANDLING COMPLETE ===');
      };
      ipcRenderer.on(ch.INPUT_REQUIRED, handler);
      console.log('[Preload] Listener registered for channel:', ch.INPUT_REQUIRED);
      return () =>
        ipcRenderer.removeListener(ch.INPUT_REQUIRED, handler);
    },

    /** Input requests settled without the user (timeout, auto-approve, cancelled turn, exit): drop their cards. */
    onInputRequiredResolved: (callback: (payload: { instanceId: string; requestId: string;
      reason: 'timeout' | 'auto_approved' | 'decided' | 'cancelled' | 'exited'; kind?: 'user-action' }) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, payload: Parameters<typeof callback>[0]) => callback(payload);
      ipcRenderer.on(ch.INPUT_REQUIRED_RESOLVED, handler);
      return () => ipcRenderer.removeListener(ch.INPUT_REQUIRED_RESOLVED, handler);
    },

    /**
     * Respond to an input required event (approve/deny/modify permission).
     *
     * When decisionAction is 'modify', updatedInput MUST be a non-empty plain object
     * containing the replacement tool input.  The backend will reject the request with
     * an explicit error if updatedInput is absent or empty — it never silently falls
     * back to approving the original (unmodified) input.
     *
     * NOTE: end-to-end 'modify' support requires the installed Claude CLI to honour
     * updatedInput in PreToolUse hook replies.  This is version-dependent and has not
     * been validated against a production CLI build.  The UI layer should gate the
     * 'modify' action behind a user-visible disclaimer until live-CLI support is
     * confirmed.
     */
    respondToInputRequired: (
      instanceId: string,
      requestId: string,
      response: string,
      permissionKey?: string,
      decisionAction?: 'allow' | 'deny' | 'modify',
      decisionScope?: 'once' | 'session' | 'always',
      metadata?: Record<string, unknown>,
      updatedInput?: Record<string, unknown>,
      receipt?: { kind: 'answered' | 'skipped'; summary?: string },
    ): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INPUT_REQUIRED_RESPOND, {
        instanceId,
        requestId,
        response,
        permissionKey,
        decisionAction,
        decisionScope,
        metadata,
        updatedInput,
        receipt,
      });
    },

    /**
     * Workspace Secret Card.
     *
     * Deliberately NOT routed through `respondToInputRequired`. That path ends at
     * `adapter.sendRaw`, logs a response preview, and persists a `user` message to
     * conversation history — all three are sinks a credential must never reach.
     * These use their own channels, which have no path to the CLI.
     */
    submitSecretCard: (payload: {
      instanceId: string;
      requestId: string;
      name: string;
      label?: string;
      purpose?: string;
      value: string;
    }): Promise<IpcResponse> => ipcRenderer.invoke(ch.SECRET_CARD_SUBMIT, payload),

    declineSecretCard: (payload: {
      instanceId: string;
      requestId: string;
      name: string;
      reason?: string;
    }): Promise<IpcResponse> => ipcRenderer.invoke(ch.SECRET_CARD_DECLINE, payload),

    listWorkspaceSecrets: (workingDirectory: string): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.SECRET_CARD_LIST, { workingDirectory }),

    forgetWorkspaceSecret: (workingDirectory: string, name: string): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.SECRET_CARD_FORGET, { workingDirectory, name }),

    getWorkspaceSecretAudit: (workingDirectory: string, limit?: number): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.SECRET_CARD_AUDIT, { workingDirectory, limit }),
  };
}
