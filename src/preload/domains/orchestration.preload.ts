import { IpcRenderer, IpcRendererEvent } from 'electron';
import { IPC_CHANNELS } from '../generated/channels';
import type { IpcResponse } from './types';

export function createOrchestrationDomain(ipcRenderer: IpcRenderer, ch: typeof IPC_CHANNELS) {
  return {
    // ============================================
    // Command Operations
    // ============================================

    /**
     * List all commands (built-in + custom)
     */
    listCommands: (payload?: {
      workingDirectory?: string;
      instanceId?: string;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.COMMAND_LIST, payload);
    },

    /**
     * Resolve a slash command string into exact, alias, fuzzy, ambiguous, or none.
     */
    resolveCommand: (payload: {
      input: string;
      workingDirectory?: string;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.COMMAND_RESOLVE, payload);
    },

    /**
     * Execute a command
     */
    executeCommand: (payload: {
      commandId: string;
      instanceId: string;
      args?: string[];
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.COMMAND_EXECUTE, payload);
    },

    /**
     * Create a custom command
     */
    createCommand: (payload: {
      name: string;
      description: string;
      template: string;
      hint?: string;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.COMMAND_CREATE, payload);
    },

    /**
     * Update a custom command
     */
    updateCommand: (payload: {
      commandId: string;
      updates: Partial<{
        name: string;
        description: string;
        template: string;
        hint: string;
      }>;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.COMMAND_UPDATE, payload);
    },

    /**
     * Delete a custom command
     */
    deleteCommand: (commandId: string): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.COMMAND_DELETE, { commandId });
    },

    recordUsage: (payload: {
      kind: 'command' | 'session' | 'model' | 'prompt' | 'resume';
      id: string;
      context?: string;
      timestamp?: number;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.USAGE_RECORD, payload);
    },

    getUsageSnapshot: (payload?: {
      kind?: 'command' | 'session' | 'model' | 'prompt' | 'resume';
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.USAGE_SNAPSHOT, payload);
    },

    isWorkspaceGitRepo: (payload: {
      workingDirectory: string;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.WORKSPACE_IS_GIT_REPO, payload);
    },

    orchestrationGetChildDiagnosticBundle: (payload: {
      childInstanceId: string;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.ORCHESTRATION_GET_CHILD_DIAGNOSTIC_BUNDLE, payload);
    },

    orchestrationSummarizeChildren: (payload: {
      parentInstanceId: string;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.ORCHESTRATION_SUMMARIZE_CHILDREN, payload);
    },

    // ============================================
    // Configuration (Hierarchical)
    // ============================================


    /**
     * Resolve the active instruction stack for a working directory and optional context files.
     */
    instructionsResolve: (
      workingDirectory: string,
      contextPaths?: string[],
    ): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTRUCTIONS_RESOLVE, {
        workingDirectory,
        contextPaths,
      });
    },

    /** WS12: pin (approve) instruction files at their current hashes — batch-capable. */
    instructionTrustApprove: (
      files: Array<{ path: string; sha256: string }>,
    ): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTRUCTION_TRUST_APPROVE, { files });
    },

    /** WS12: revoke an instruction-file trust pin. */
    instructionTrustRevoke: (path: string): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTRUCTION_TRUST_REVOKE, { path });
    },

    /** WS12: list all instruction-file trust pins. */
    instructionTrustList: (): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTRUCTION_TRUST_LIST, {});
    },

    /**
     * Generate a migration draft for `.orchestrator/INSTRUCTIONS.md`.
     */
    instructionsCreateDraft: (
      workingDirectory: string,
      contextPaths?: string[],
    ): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.INSTRUCTIONS_CREATE_DRAFT, {
        workingDirectory,
        contextPaths,
      });
    },

    // ============================================
    // Plan Mode
    // ============================================

    /**
     * Enter plan mode (read-only exploration)
     */
    enterPlanMode: (instanceId: string): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.PLAN_MODE_ENTER, { instanceId });
    },

    /**
     * Exit plan mode
     */
    exitPlanMode: (instanceId: string, force?: boolean): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.PLAN_MODE_EXIT, {
        instanceId,
        force
      });
    },

    /**
     * Approve a plan (allows transition to implementation)
     */
    approvePlan: (
      instanceId: string,
      planContent?: string
    ): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.PLAN_MODE_APPROVE, {
        instanceId,
        planContent
      });
    },

    /**
     * Update plan content
     */
    updatePlanContent: (
      instanceId: string,
      planContent: string
    ): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.PLAN_MODE_UPDATE, {
        instanceId,
        planContent
      });
    },

    /**
     * Get plan mode state
     */
    getPlanModeState: (instanceId: string): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.PLAN_MODE_GET_STATE, { instanceId });
    },

    previewPlanHandoff: (instanceId: string): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.PLAN_HANDOFF_PREVIEW, { instanceId }),

    startPlanHandoff: (payload: {
      instanceId: string;
      requestId?: string;
      planText?: string;
      model?: string;
      idempotencyKey?: string;
    }): Promise<IpcResponse> => ipcRenderer.invoke(ch.PLAN_HANDOFF_START, payload),

    // ============================================
    // Phase 6: Workflows (6.1)
    // ============================================

    /**
     * List available workflow templates
     */
    workflowListTemplates: (): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.WORKFLOW_LIST_TEMPLATES);
    },

    /**
     * Get a specific workflow template
     */
    workflowGetTemplate: (payload: { templateId: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.WORKFLOW_GET_TEMPLATE, payload);
    },

    /**
     * Start a workflow
     */
    workflowStart: (payload: {
      instanceId: string;
      templateId: string;
      config?: Record<string, unknown>;
      source?: 'slash-command' | 'nl-suggestion' | 'automation' | 'manual-ui' | 'restore';
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.WORKFLOW_START, payload);
    },

    /**
     * Get workflow execution status
     */
    workflowGetExecution: (payload: { executionId: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.WORKFLOW_GET_EXECUTION, payload);
    },

    /**
     * Get workflow execution for instance
     */
    workflowGetByInstance: (payload: { instanceId: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.WORKFLOW_GET_BY_INSTANCE, payload);
    },

    /**
     * Complete a workflow phase
     */
    workflowCompletePhase: (payload: {
      executionId: string;
      phaseData?: Record<string, unknown>;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.WORKFLOW_COMPLETE_PHASE, payload);
    },

    /**
     * Satisfy a workflow gate
     */
    workflowSatisfyGate: (payload: {
      executionId: string;
      response: { approved?: boolean; selection?: string; answer?: string };
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.WORKFLOW_SATISFY_GATE, payload);
    },

    /**
     * Skip a workflow phase
     */
    workflowSkipPhase: (payload: { executionId: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.WORKFLOW_SKIP_PHASE, payload);
    },

    /**
     * Cancel a workflow
     */
    workflowCancel: (payload: { executionId: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.WORKFLOW_CANCEL, payload);
    },

    /**
     * Get workflow prompt addition
     */
    workflowGetPromptAddition: (payload: { executionId: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.WORKFLOW_GET_PROMPT_ADDITION, payload);
    },

    // ============================================
    // Phase 6: Review Agents (6.2)
    // ============================================

    /**
     * List available review agents
     */
    reviewListAgents: (): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.REVIEW_LIST_AGENTS);
    },

    /**
     * Get a specific review agent
     */
    reviewGetAgent: (payload: { agentId: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.REVIEW_GET_AGENT, payload);
    },

    /**
     * Start a review session
     */
    reviewStartSession: (payload: {
      instanceId: string;
      agentIds: string[];
      files: string[];
      diffOnly?: boolean;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.REVIEW_START_SESSION, payload);
    },

    /**
     * Get a review session
     */
    reviewGetSession: (payload: { sessionId: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.REVIEW_GET_SESSION, payload);
    },

    /**
     * Get issues for a review session
     */
    reviewGetIssues: (payload: {
      sessionId: string;
      severity?: string;
      agentId?: string;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.REVIEW_GET_ISSUES, payload);
    },

    /**
     * Acknowledge a review issue
     */
    reviewAcknowledgeIssue: (payload: {
      sessionId: string;
      issueId: string;
      acknowledged: boolean;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.REVIEW_ACKNOWLEDGE_ISSUE, payload);
    },

    // ============================================
    // Phase 6: Hooks (6.3)
    // ============================================

    /**
     * List hooks
     */
    hooksList: (filter?: {
      event?: string;
      scope?: string;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.HOOKS_LIST, { filter });
    },

    /**
     * Get a hook by ID
     */
    hooksGet: (hookId: string): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.HOOKS_GET, { hookId });
    },

    /**
     * Create a new hook
     */
    hooksCreate: (payload: {
      name: string;
      event: string;
      command: string;
      conditions?: Record<string, unknown>;
      scope?: 'global' | 'project';
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.HOOKS_CREATE, payload);
    },

    /**
     * Update a hook
     */
    hooksUpdate: (
      hookId: string,
      updates: Record<string, unknown>
    ): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.HOOKS_UPDATE, { hookId, updates });
    },

    /**
     * Delete a hook
     */
    hooksDelete: (hookId: string): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.HOOKS_DELETE, { hookId });
    },

    /**
     * Evaluate hooks for an event
     */
    hooksEvaluate: (
      event: string,
      context: Record<string, unknown>
    ): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.HOOKS_EVALUATE, { event, context });
    },

    /**
     * Import hooks from file
     */
    hooksImport: (filePath: string): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.HOOKS_IMPORT, { filePath });
    },

    /**
     * Export hooks to file
     */
    hooksExport: (filePath: string, hookIds?: string[]): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.HOOKS_EXPORT, { filePath, hookIds });
    },

    /**
     * List hook approvals
     */
    hooksApprovalsList: (payload?: {
      pendingOnly?: boolean;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.HOOK_APPROVALS_LIST, payload);
    },

    /**
     * Update hook approval
     */
    hooksApprovalsUpdate: (payload: {
      hookId: string;
      approved: boolean;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.HOOK_APPROVALS_UPDATE, payload);
    },

    /**
     * Clear hook approvals
     */
    hooksApprovalsClear: (payload?: {
      hookIds?: string[];
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.HOOK_APPROVALS_CLEAR, payload);
    },

    // ============================================
    // Phase 6: Skills (6.4)
    // ============================================

    /**
     * Discover skills in a directory
     */
    // SkillsDiscoverPayloadSchema expects `searchPaths`, not `directory` — the
    // old shape failed validation on every call (LT-011).
    skillsDiscover: (payload: { searchPaths?: string[] }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.SKILLS_DISCOVER, payload);
    },

    /**
     * List available skills
     */
    skillsList: (): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.SKILLS_LIST);
    },

    /**
     * Get a skill by ID
     */
    skillsGet: (skillId: string): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.SKILLS_GET, { skillId });
    },

    /**
     * Load a skill
     */
    skillsLoad: (skillId: string): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.SKILLS_LOAD, { skillId });
    },

    /**
     * Unload a skill
     */
    skillsUnload: (skillId: string): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.SKILLS_UNLOAD, { skillId });
    },

    /**
     * Load reference documentation for a skill
     */
    skillsLoadReference: (payload: { skillId: string; referencePath: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.SKILLS_LOAD_REFERENCE, payload);
    },

    /**
     * Load example for a skill
     */
    skillsLoadExample: (payload: { skillId: string; examplePath: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.SKILLS_LOAD_EXAMPLE, payload);
    },

    /**
     * Match skills to a query
     */
    // SkillsMatchPayloadSchema expects `text`; `{ query, maxResults }` failed
    // validation on every call (LT-011). Result capping stays caller-side.
    skillsMatch: (payload: { text: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.SKILLS_MATCH, payload);
    },

    /**
     * Get skill memory
     */
    skillsGetMemory: (skillId: string): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.SKILLS_GET_MEMORY, { skillId });
    },

    /**
     * Recent skill activations (skill observability)
     */
    skillsActivationsRecent: (query?: {
      skillName?: string;
      instanceId?: string;
      since?: number;
      limit?: number;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.SKILLS_ACTIVATIONS_RECENT, query);
    },

    /**
     * Per-skill health summary plus current controls
     */
    skillsHealthSummary: (payload?: { since?: number }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.SKILLS_HEALTH_SUMMARY, payload);
    },

    /**
     * List per-skill controls (kill-switch state)
     */
    skillsListControls: (): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.SKILLS_LIST_CONTROLS);
    },

    /**
     * Set a per-skill control mode (enabled | suggest-only | disabled)
     */
    skillsSetControl: (payload: {
      skillName: string;
      mode: 'enabled' | 'suggest-only' | 'disabled';
      reason?: string;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.SKILLS_SET_CONTROL, payload);
    },

    /**
     * Listen for live skill-activation deltas
     */
    onSkillActivationDelta: (callback: (activation: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, activation: unknown) => callback(activation);
      ipcRenderer.on(ch.SKILLS_ACTIVATION_DELTA, handler);
      return () => ipcRenderer.removeListener(ch.SKILLS_ACTIVATION_DELTA, handler);
    },

    // ============================================
    // Phase 7: Supervision (7.3)
    // ============================================

    /**
     * Get supervision tree
     */
    supervisionGetTree: (payload?: { rootInstanceId?: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.SUPERVISION_GET_TREE, payload);
    },

    /**
     * Get supervision health status
     */
    supervisionGetHealth: (): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.SUPERVISION_GET_HEALTH);
    },

    /**
     * Listen for supervision tree-updated events
     */
    onSupervisionTreeUpdated: (callback: (data: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on(ch.SUPERVISION_TREE_UPDATED, handler);
      return () => ipcRenderer.removeListener(ch.SUPERVISION_TREE_UPDATED, handler);
    },

    /**
     * Listen for supervision worker-failed events
     */
    onSupervisionWorkerFailed: (callback: (data: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on(ch.SUPERVISION_WORKER_FAILED, handler);
      return () => ipcRenderer.removeListener(ch.SUPERVISION_WORKER_FAILED, handler);
    },

    /**
     * Listen for supervision worker-restarted events
     */
    onSupervisionWorkerRestarted: (callback: (data: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on(ch.SUPERVISION_WORKER_RESTARTED, handler);
      return () => ipcRenderer.removeListener(ch.SUPERVISION_WORKER_RESTARTED, handler);
    },

    /**
     * Listen for supervision circuit-breaker-changed events
     */
    onSupervisionCircuitBreakerChanged: (callback: (data: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on(ch.SUPERVISION_CIRCUIT_BREAKER_CHANGED, handler);
      return () => ipcRenderer.removeListener(ch.SUPERVISION_CIRCUIT_BREAKER_CHANGED, handler);
    },

    /**
     * Listen for supervision health-changed events
     */
    onSupervisionHealthChanged: (callback: (data: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on(ch.SUPERVISION_HEALTH_CHANGED, handler);
      return () => ipcRenderer.removeListener(ch.SUPERVISION_HEALTH_CHANGED, handler);
    },

    /**
     * Listen for supervision health-global events
     */
    onSupervisionHealthGlobal: (callback: (data: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on(ch.SUPERVISION_HEALTH_GLOBAL, handler);
      return () => ipcRenderer.removeListener(ch.SUPERVISION_HEALTH_GLOBAL, handler);
    },

    /**
     * Listen for supervision exhausted events
     */
    onSupervisionExhausted: (callback: (data: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on(ch.SUPERVISION_EXHAUSTED, handler);
      return () => ipcRenderer.removeListener(ch.SUPERVISION_EXHAUSTED, handler);
    },

    // ============================================
    // Phase 8: Verification (8.3)
    // ============================================

    /**
     * Start CLI-based verification
     */
    verificationStartCli: (payload: {
      id: string;
      prompt: string;
      context?: string;
      config: {
        cliAgents?: string[];
        agentCount?: number;
        synthesisStrategy?: string;
        personalities?: string[];
        confidenceThreshold?: number;
        timeout?: number;
        maxDebateRounds?: number;
        fallbackToApi?: boolean;
        mixedMode?: boolean;
      };
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.VERIFICATION_START_CLI, payload);
    },

    /**
     * Cancel an ongoing verification
     */
    verificationCancel: (payload: { id: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.VERIFICATION_CANCEL, payload);
    },

    /**
     * Listen for verification agent-start events
     */
    onVerificationAgentStart: (callback: (data: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on(ch.VERIFICATION_AGENT_START, handler);
      return () => ipcRenderer.removeListener(ch.VERIFICATION_AGENT_START, handler);
    },

    /**
     * Listen for verification agent-stream events
     */
    onVerificationAgentStream: (callback: (data: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on(ch.VERIFICATION_AGENT_STREAM, handler);
      return () => ipcRenderer.removeListener(ch.VERIFICATION_AGENT_STREAM, handler);
    },

    /**
     * Listen for verification agent-complete events
     */
    onVerificationAgentComplete: (callback: (data: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on(ch.VERIFICATION_AGENT_COMPLETE, handler);
      return () => ipcRenderer.removeListener(ch.VERIFICATION_AGENT_COMPLETE, handler);
    },

    /**
     * Listen for verification agent-error events
     */
    onVerificationAgentError: (callback: (data: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on(ch.VERIFICATION_AGENT_ERROR, handler);
      return () => ipcRenderer.removeListener(ch.VERIFICATION_AGENT_ERROR, handler);
    },

    /**
     * Listen for verification round-progress events
     */
    onVerificationRoundProgress: (callback: (data: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on(ch.VERIFICATION_ROUND_PROGRESS, handler);
      return () => ipcRenderer.removeListener(ch.VERIFICATION_ROUND_PROGRESS, handler);
    },

    /**
     * Listen for verification consensus-update events
     */
    onVerificationConsensusUpdate: (callback: (data: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on(ch.VERIFICATION_CONSENSUS_UPDATE, handler);
      return () => ipcRenderer.removeListener(ch.VERIFICATION_CONSENSUS_UPDATE, handler);
    },

    /**
     * Listen for verification complete events
     */
    onVerificationComplete: (callback: (data: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on(ch.VERIFICATION_COMPLETE, handler);
      return () => ipcRenderer.removeListener(ch.VERIFICATION_COMPLETE, handler);
    },

    /**
     * Listen for verification verdict-ready events
     */
    onVerificationVerdictReady: (callback: (data: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on(ch.VERIFICATION_VERDICT_READY, handler);
      return () => ipcRenderer.removeListener(ch.VERIFICATION_VERDICT_READY, handler);
    },

    /**
     * Listen for verification error events
     */
    onVerificationError: (callback: (data: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on(ch.VERIFICATION_ERROR, handler);
      return () => ipcRenderer.removeListener(ch.VERIFICATION_ERROR, handler);
    },

    // ============================================
    // Phase 9: Debate (9.3)
    // ============================================

    /**
     * Start a debate
     */
    debateStart: (payload: {
      query: string;
      context?: string;
      config?: Record<string, unknown>;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.DEBATE_START, payload);
    },

    /**
     * Get debate result
     */
    debateGetResult: (debateId: string): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.DEBATE_GET_RESULT, debateId);
    },

    /**
     * Get active debates
     */
    debateGetActive: (): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.DEBATE_GET_ACTIVE);
    },

    /**
     * Cancel debate
     */
    debateCancel: (debateId: string): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.DEBATE_CANCEL, debateId);
    },

    /**
     * Get debate stats
     */
    debateGetStats: (): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.DEBATE_GET_STATS);
    },

    /**
     * Pause a running debate
     */
    debatePause: (payload: { sessionId: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.DEBATE_PAUSE, payload);
    },

    /**
     * Resume a paused debate
     */
    debateResume: (payload: { sessionId: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.DEBATE_RESUME, payload);
    },

    /**
     * Stop a running debate
     */
    debateStop: (payload: { sessionId: string }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.DEBATE_STOP, payload);
    },

    /**
     * Request human intervention in a debate
     */
    debateIntervene: (payload: {
      sessionId: string;
      message: string;
    }): Promise<IpcResponse> => {
      return ipcRenderer.invoke(ch.DEBATE_INTERVENE, payload);
    },

    // ============================================
    // LLM Service
    // ============================================

    llmCountTokens: (payload: { text: string }): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.LLM_COUNT_TOKENS, payload),

    onLlmStreamChunk: (callback: (data: unknown) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on(ch.LLM_STREAM_CHUNK, handler);
      return () => ipcRenderer.removeListener(ch.LLM_STREAM_CHUNK, handler);
    },

    // ============================================
    // Consensus
    // ============================================

    consensusQuery: (payload: Record<string, unknown>): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.CONSENSUS_QUERY, payload),

    consensusAbort: (payload: { queryId: string }): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.CONSENSUS_ABORT, payload),

    consensusGetActive: (): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.CONSENSUS_GET_ACTIVE),

    // ============================================
    // Cross-Model Review
    // ============================================

    crossModelReviewRequest: (payload: { instanceId: string }): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.CROSS_MODEL_REVIEW_REQUEST, payload),

    crossModelReviewOnSkipped: (callback: (data: unknown) => void) =>
      ipcRenderer.on(ch.CROSS_MODEL_REVIEW_SKIPPED, (_e, data) => callback(data)),

    crossModelReviewOnFollowUpSent: (callback: (data: unknown) => void) =>
      ipcRenderer.on(ch.CROSS_MODEL_REVIEW_FOLLOW_UP_SENT, (_e, data) => callback(data)),

    crossModelReviewOnResult: (callback: (data: unknown) => void) =>
      ipcRenderer.on('cross-model-review:result', (_e, data) => callback(data)),

    crossModelReviewOnStarted: (callback: (data: unknown) => void) =>
      ipcRenderer.on('cross-model-review:started', (_e, data) => callback(data)),

    crossModelReviewOnDiscarded: (callback: (data: unknown) => void) =>
      ipcRenderer.on(ch.CROSS_MODEL_REVIEW_DISCARDED, (_e, data) => callback(data)),

    crossModelReviewOnAllUnavailable: (callback: (data: unknown) => void) =>
      ipcRenderer.on('cross-model-review:all-unavailable', (_e, data) => callback(data)),

    crossModelReviewOnReviewerUnavailable: (callback: (data: unknown) => void) =>
      ipcRenderer.on('cross-model-review:reviewer-unavailable', (_e, data) => callback(data)),

    crossModelReviewOnReviewerRateLimited: (callback: (data: unknown) => void) =>
      ipcRenderer.on('cross-model-review:reviewer-rate-limited', (_e, data) => callback(data)),

    crossModelReviewOnReviewerRateLimitCleared: (callback: (data: unknown) => void) =>
      ipcRenderer.on('cross-model-review:reviewer-rate-limit-cleared', (_e, data) => callback(data)),

    crossModelReviewStatus: (): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.CROSS_MODEL_REVIEW_STATUS),

    crossModelReviewDismiss: (payload: Record<string, unknown>): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.CROSS_MODEL_REVIEW_DISMISS, payload),

    crossModelReviewAction: (payload: Record<string, unknown>): Promise<IpcResponse> =>
      ipcRenderer.invoke(ch.CROSS_MODEL_REVIEW_ACTION, payload),
  };
}
