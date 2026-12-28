import type { AdapterInputDispatch, CliAttachment, CliMessage, CliResponse, InterruptResult } from './base-cli-adapter';
import { assertAdapterInputCurrent, createAdapterInputDispatch } from './adapter-input-dispatch';
import { codexExecUsage } from './codex/exec-ephemeral-usage';
import { CodexBaseAdapter } from './codex-base-adapter';
import { codexExecPolicyArgs } from './codex/codex-thread-policy';
import { recordCheckerSkillDelivery, requiredSkillMentionLine, requiredSkillNames } from './codex/codex-required-skills';
import type { CodexCliConfig } from './codex-adapter-config';
import type { CodexConversationEntry } from './codex/exec-helpers';
import { getLogger } from '../../logging/logger';
import { errorDiagnostic } from '../../logging/source-diagnostics';
import {
  isCodexModelUnavailableError,
  isRecoverableThreadResumeError,
} from './codex/exec-error-classifier';
import { parseCodexExecTranscript } from './codex/exec-transcript-parser';
import type { ThinkingBlock } from '../../../shared/utils/thinking-extractor';
import { computeTokenCost } from '../../../shared/data/model-pricing';
import { CODEX_TIMEOUTS } from '../../../shared/constants/limits';
import { CodexTimeoutError, type CodexExecPhase } from './codex/exec-timeout';
import { enrichSpawnError } from './base-cli-adapter-utils';
import {
  buildReplayPrompt,
  delay,
  normalizeAttachmentData,
  recordConversationTurn,
} from './codex/exec-helpers';
import { isFatalSpawnError } from './codex/exec-error-classifier';
import type {
  ContextUsage,
  FileAttachment,
  ThinkingContent,
} from '../../../shared/types/instance.types';
import {
  buildMessageWithFiles,
  processAttachments,
  type ProcessedAttachment,
} from '../file-handler';
import { supportsCodexInlineImage } from './codex/attachments';
import { generateId } from '../../../shared/utils/id-generator';
import { wrapCodexSystemInstructions } from './codex/codex-prompt-blocks';
import { wrapRtkAwareness } from '../rtk/rtk-awareness';
import {
  runCodexExecProcess,
  type CodexExecProcessResult,
} from './codex/exec-process-runner';
import type { TurnInterruptCompletion } from './base-cli-adapter.types';
import type { CodexEphemeralUsage } from '../../../shared/types/codex-ephemeral-usage.types';
import { isCodexExecInputFailure, isUnacceptedCodexExecInputFailure, noteUnacceptedCodexExecInput, type CodexExecInputWritePhase } from './codex/exec-input-write';

const logger = getLogger('CodexCliAdapter');

type CodexSandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access';

/** Exec-mode state and command construction shared by the app-server fallback. */
export abstract class CodexExecAdapter extends CodexBaseAdapter {
  protected conversationHistory: CodexConversationEntry[] = [];
  protected shouldResumeNextTurn: boolean;
  protected hasCompletedExecTurn = false;
  protected execModelArgSuppressed = false;
  protected systemPromptSent = false;
  protected rtkAwarenessSent = false;
  /** Skills the turn being prepared names; written to the policy log once the native thread id is known. */
  private skillsNamedThisTurn: readonly string[] = [];
  private readonly execUsageReceipts = new Map<string, CodexEphemeralUsage>();
  private execInputWrite: (CodexExecInputWritePhase & { completion: Promise<TurnInterruptCompletion> }) | null = null;

  override interrupt(): InterruptResult {
    const owner = this.execInputWrite;
    const result = super.interrupt();
    if (owner && result.status === 'accepted') {
      owner.cancelled = true;
      return { ...result, completion: owner.completion };
    }
    return result;
  }

  protected constructor(config: CodexCliConfig = {}) {
    super(config);
    this.shouldResumeNextTurn = Boolean(
      this.supportsNativeResume() && config.resume && config.sessionId,
    );
  }

  protected override buildArgs(message: CliMessage): string[] {
    const useResume = this.shouldUseResumeCommand();
    const args: string[] = [...this.configOverrideArgs(), ...codexExecPolicyArgs(this.cliConfig), ...(useResume ? ['exec', 'resume'] : ['exec'])];

    if (this.cliConfig.model && !this.execModelArgSuppressed) {
      args.push('--model', this.cliConfig.model);
    }
    args.push('--json');

    if (this.cliConfig.ephemeral && !useResume) args.push('--ephemeral');
    if (!useResume) {
      const sandboxMode = this.resolveExecSandboxMode();
      if (sandboxMode) args.push('--sandbox', sandboxMode);
      for (const dir of this.cliConfig.additionalWritableDirs || []) {
        args.push('--add-dir', dir);
      }
      if (this.cliConfig.outputSchemaPath) {
        args.push('--output-schema', this.cliConfig.outputSchemaPath);
      }
    }

    if (this.sandboxesOwnCommands()) args.push('--ignore-rules', '-c', 'approval_policy="never"');
    args.push('--skip-git-repo-check');
    for (const attachment of message.attachments || []) {
      if (attachment.type === 'image' && attachment.path) {
        args.push('-i', attachment.path);
      }
    }
    if (useResume && this.sessionId) args.push(this.sessionId);
    return args;
  }

  async sendMessage(message: CliMessage, dispatch?: AdapterInputDispatch): Promise<CliResponse> {
    const admission = createAdapterInputDispatch(dispatch);
    try {
      return await this.sendMessageExec(message, admission);
    } catch (error) {
      assertAdapterInputCurrent(admission);
      if (error instanceof Error && error.name === 'AbortError') throw error;
      if (isCodexExecInputFailure(error)) throw error;
      if (
        this.cliConfig.model &&
        !this.execModelArgSuppressed &&
        isCodexModelUnavailableError(error)
      ) {
        logger.warn('Codex rejected the requested model; retrying with codex default model', {
          requestedModel: this.cliConfig.model,
          ...errorDiagnostic(error),
        });
        this.execModelArgSuppressed = true;
        return this.sendMessageExec(message, admission);
      }

      if (!isRecoverableThreadResumeError(error) || !this.shouldUseResumeCommand()) {
        throw error;
      }
      this.clearStaleExecResumeState(error);
      return this.sendMessageExec(message, admission);
    }
  }

  async *sendMessageStream(message: CliMessage): AsyncIterable<string> {
    const response = await this.sendMessage(message);
    if (response.content) yield response.content;
  }

  parseOutput(raw: string): CliResponse & { thinking?: ThinkingBlock[] } {
    return parseCodexExecTranscript(raw, [], this.generateResponseId()).response;
  }

  protected async prepareMessage(message: CliMessage): Promise<CliMessage> {
    const normalizedMessage = await this.normalizeMessage(message);
    return this.prepareMessageForExecution(normalizedMessage);
  }

  protected async normalizeMessage(message: CliMessage, dispatch?: AdapterInputDispatch): Promise<CliMessage> {
    assertAdapterInputCurrent(dispatch);
    let content = message.content;
    let preparedAttachments: CliAttachment[] | undefined;
    if (message.attachments && message.attachments.length > 0) {
      const processed = await this.prepareAttachments(message.attachments);
      assertAdapterInputCurrent(dispatch);
      const images = processed.filter(
        (attachment) => attachment.isImage && supportsCodexInlineImage(attachment.mimeType),
      );
      const files = processed.filter(
        (attachment) => !attachment.isImage || !supportsCodexInlineImage(attachment.mimeType),
      );
      if (files.length > 0) content = buildMessageWithFiles(content, files);
      if (images.length > 0) {
        preparedAttachments = images.map((attachment) => ({
          type: 'image',
          path: attachment.filePath,
          mimeType: attachment.mimeType,
          name: attachment.originalName,
        }));
      }
    }
    return { ...message, content, attachments: preparedAttachments };
  }

  protected prepareMessageForExecution(message: CliMessage): CliMessage {
    let content = message.content;
    // Exec has no skill input items, so a required skill is named in the prompt on every turn, resumes included.
    // The policy call first records whether the catalog is off, which decides if a checker's required skills apply.
    codexExecPolicyArgs(this.cliConfig);
    const skillsLine = requiredSkillMentionLine(this.cliConfig, content);
    this.skillsNamedThisTurn = requiredSkillNames(this.cliConfig, content);
    if (!this.shouldUseResumeCommand() && this.conversationHistory.length > 0) {
      content = buildReplayPrompt(
        this.conversationHistory,
        content,
        CodexExecAdapter.MAX_REPLAY_ENTRIES,
        CodexExecAdapter.MAX_REPLAY_CHARS_PER_ENTRY,
      );
    }
    if (!this.shouldUseResumeCommand() && this.cliConfig.systemPrompt?.trim()) {
      content = wrapCodexSystemInstructions(
        this.cliConfig.systemPrompt,
        content,
      );
    }
    if (!this.shouldUseResumeCommand() && !this.rtkAwarenessSent && this.cliConfig.rtkEnabled) {
      content = [wrapRtkAwareness(this.sessionId ?? undefined), '', content].join('\n');
      this.rtkAwarenessSent = true;
    }
    if (skillsLine) content = `${content}\n\n${skillsLine}`;
    return { ...message, content };
  }

  private async prepareAttachments(
    attachments: CliAttachment[],
  ): Promise<ProcessedAttachment[]> {
    const workingDirectory = this.cliConfig.workingDir || process.cwd();
    const files: FileAttachment[] = attachments.map((attachment, index) => ({
      name: attachment.name || `attachment-${index}`,
      type: attachment.mimeType
        || (attachment.type === 'image' ? 'image/png' : 'application/octet-stream'),
      size: attachment.content?.length || 0,
      data: normalizeAttachmentData(attachment.content || ''),
    }));
    return processAttachments(files, this.sessionId || generateId(), workingDirectory);
  }

  protected async sendMessageExec(message: CliMessage, dispatch?: AdapterInputDispatch): Promise<CliResponse> {
    assertAdapterInputCurrent(dispatch);
    const normalizedMessage = await this.normalizeMessage(message, dispatch);
    assertAdapterInputCurrent(dispatch);
    const previousPromptFlags = { system: this.systemPromptSent, rtk: this.rtkAwarenessSent };
    const preparedMessage = this.prepareMessageForExecution(normalizedMessage);
    const phase: CodexExecPhase = this.hasCompletedExecTurn ? 'turn' : 'startup';
    const deadlineMs = this.resolveDeadlineMs();
    const timeoutMs = phase === 'startup'
      ? Math.min(CODEX_TIMEOUTS.EXEC_STARTUP_MS, deadlineMs ?? CODEX_TIMEOUTS.EXEC_STARTUP_MS)
      : this.resolveTurnIdleTimeoutMs();
    const maxAttempts = 2;
    let lastError: Error | null = null;
    const resumeCommandAtStart = this.shouldUseResumeCommand();

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        assertAdapterInputCurrent(dispatch);
        const execution = await this.executePreparedMessage(preparedMessage, { timeoutMs, phase }, dispatch);
        // Abort can race process close; it must not publish a successful completion.
        if (dispatch?.signal?.aborted) assertAdapterInputCurrent(dispatch);
        const response = execution.response;
        if (response.usage && typeof response.usage.cost !== 'number') {
          response.usage.cost = computeTokenCost(this.cliConfig.model, response.usage);
        }
        const hasMeaningfulOutput =
          response.content.trim().length > 0 || (response.toolCalls?.length || 0) > 0;
        const shouldRetry = attempt < maxAttempts
          && !hasMeaningfulOutput
          && !execution.diagnostics.some((diagnostic) => diagnostic.fatal);

        if (!shouldRetry) {
          this.conversationHistory = recordConversationTurn(
            this.conversationHistory,
            normalizedMessage,
            response,
            CodexExecAdapter.MAX_REPLAY_ENTRIES,
          );
          this.hasCompletedExecTurn = true;
          return response;
        }
        logger.info('Codex exec produced no meaningful output, retrying', {
          attempt,
          maxAttempts,
          diagnosticsCount: execution.diagnostics.length,
        });
        await delay(250 * attempt, dispatch);
      } catch (error) {
        if (isUnacceptedCodexExecInputFailure(error)) {
          this.systemPromptSent = previousPromptFlags.system;
          this.rtkAwarenessSent = previousPromptFlags.rtk;
        }
        assertAdapterInputCurrent(dispatch);
        lastError = error instanceof Error ? error : new Error(String(error));
        if (lastError.name === 'AbortError') throw lastError;
        if (isCodexExecInputFailure(lastError)) throw lastError;
        if (lastError instanceof CodexTimeoutError) {
          logger.warn('Codex exec timed out — not retrying', {
            phase: lastError.phase,
            kind: lastError.kind,
            timeoutMs: lastError.timeoutMs,
            networkErrorCount: lastError.networkErrorCount,
            ...errorDiagnostic(lastError),
            attempt,
          });
          throw lastError;
        }
        if (isFatalSpawnError(lastError)) {
          logger.error('Codex spawn failed — not retrying', undefined, {
            ...errorDiagnostic(lastError),
            attempt,
            cwd: this.config.cwd,
          });
          throw enrichSpawnError(lastError, this.config.command, this.config.cwd);
        }
        if (isRecoverableThreadResumeError(lastError)) {
          if (resumeCommandAtStart) {
            logger.info(
              'Codex exec resume failed with a stale thread/session id - skipping same-command retry',
              { attempt, maxAttempts, ...errorDiagnostic(lastError) },
            );
          }
          throw lastError;
        }
        if (isCodexModelUnavailableError(lastError) || attempt >= maxAttempts) {
          throw lastError;
        }
        logger.info('Codex exec threw transient error, retrying', {
          attempt,
          maxAttempts,
          ...errorDiagnostic(lastError),
        });
        await delay(250 * attempt, dispatch);
      }
    }
    throw lastError || new Error('Codex execution failed without a diagnostic error.');
  }

  protected async execSendMessage(
    message: string,
    attachments?: FileAttachment[],
    dispatch?: AdapterInputDispatch,
  ): Promise<void> {
    await this.execSendMessageInner(message, attachments, dispatch);
  }

  private async execSendMessageInner(
    message: string,
    attachments?: FileAttachment[],
    dispatch?: AdapterInputDispatch,
  ): Promise<void> {
    const cliMessage: CliMessage = {
      role: 'user',
      content: message,
      attachments: attachments?.map((attachment) => ({
        type: attachment.type.startsWith('image/') ? 'image' : 'file',
        content: attachment.data,
        mimeType: attachment.type,
        name: attachment.name,
      })),
    };
    const response = await this.sendMessage(cliMessage, dispatch) as CliResponse & {
      thinking?: ThinkingBlock[];
    };

    // Stderr log lines are shown by the process runner as they arrive (exec-process-runner.ts), through
    // the shared presenter, so there is nothing left to print here at the end of the turn.
    // Native stdout already published each item while the process was alive.
    // Keep the full response for callers/usage without replaying the transcript.
    if (response.metadata?.['execOutputStreamed'] !== true) {
      for (const tool of response.toolCalls ?? []) {
        this.emit('output', {
          id: generateId(),
          timestamp: Date.now(),
          type: 'tool_use',
          content: tool.name === 'command_execution' && typeof tool.arguments['command'] === 'string'
            ? `Running command: ${tool.arguments['command'] as string}`
            : `Using tool: ${tool.name}`,
          metadata: { ...tool } as Record<string, unknown>,
        });
        if (typeof tool.result === 'string' && tool.result.trim()) {
          this.emit('output', {
            id: generateId(),
            timestamp: Date.now(),
            type: 'tool_result',
            content: tool.result,
            metadata: { ...tool, is_error: false } as Record<string, unknown>,
          });
        }
      }

      if (response.content || response.thinking?.length) {
        const thinking: ThinkingContent[] | undefined = response.thinking?.map((block) => ({
          id: block.id,
          content: block.content,
          format: block.format,
          timestamp: block.timestamp || Date.now(),
        }));
        this.emit('output', {
          id: generateId(),
          timestamp: Date.now(),
          type: 'assistant',
          content: response.content,
          thinking,
          metadata: { thinkingExtracted: true, metadata: response.metadata },
        });
      }
    }

    if (response.usage) {
      const turnTokens = response.usage.totalTokens
        ?? ((response.usage.inputTokens || 0) + (response.usage.outputTokens || 0)
          + (response.usage.cacheReadTokens || 0) + (response.usage.cacheWriteTokens || 0)
          + (response.usage.reasoningTokens || 0));
      this.cumulativeTokensUsed += turnTokens;
      const turnCostUsd = typeof response.usage.cost === 'number'
        && Number.isFinite(response.usage.cost)
        ? Math.max(0, response.usage.cost)
        : computeTokenCost(this.cliConfig.model, response.usage);
      response.usage.cost = turnCostUsd;
      this.cumulativeCostUsd += turnCostUsd;
      const contextWindow = this.resolveContextWindow();
      const used = this.lastTurnTokens > 0 ? this.lastTurnTokens : 0;
      const contextUsage: ContextUsage = {
        used,
        total: contextWindow,
        percentage: contextWindow > 0 ? Math.min((used / contextWindow) * 100, 100) : 0,
        cumulativeTokens: this.cumulativeTokensUsed,
        costEstimate: this.cumulativeCostUsd,
        isEstimated: true,
      };
      this.emit('context', contextUsage);
    }

    this.completeResponse(response);
  }

  protected async executePreparedMessage(
    message: CliMessage,
    options: { timeoutMs: number; phase: CodexExecPhase },
    dispatch?: AdapterInputDispatch,
  ): Promise<CodexExecProcessResult> {
    const args = this.buildArgs(message);
    let settleInterrupt!: (result: TurnInterruptCompletion) => void;
    const writePhase = { accepted: false, cancelled: false, completion: new Promise<TurnInterruptCompletion>(resolve => { settleInterrupt = resolve; }) };
    this.execInputWrite = writePhase;
    const usage = codexExecUsage(this.cliConfig, this.execUsageReceipts);
    // The row carries the native Codex thread id, which exec reports on its first event. Before that the adapter's
    // session id is only a Harness-owned placeholder, unless this turn resumes a native thread.
    const skills = this.skillsNamedThisTurn;
    const resumedThreadId = this.shouldUseResumeCommand() ? this.sessionId ?? undefined : undefined;
    let skillsRecorded = false;
    const recordSkills = (threadId: string | undefined): void => {
      // A row means Codex received this turn's input; a rejected or never-written send records nothing.
      if (skillsRecorded || !writePhase.accepted) return;
      skillsRecorded = true;
      recordCheckerSkillDelivery(this.cliConfig, threadId, 'mention', skills);
    };
    return runCodexExecProcess({
      writePhase,
      onUsageEvent: event => usage.observe(event),
      dispatch,
      message,
      timeoutMs: options.timeoutMs,
      phase: options.phase,
      deadlineMs: this.resolveDeadlineMs(),
      turnIdleTimeoutMs: this.resolveTurnIdleTimeoutMs(),
      spawn: () => this.spawnProcess(args),
      setProcess: (process) => {
        this.process = process;
      },
      isActiveProcess: (process) => this.process === process,
      emitOutput: (output) => this.emit('output', output),
      emitHeartbeat: () => this.emit('heartbeat'),
      emitExit: (code, signal) => this.emit('exit', code, signal),
      generateResponseId: () => this.generateResponseId(),
      // Exec stdout is structured JSON, not a terminal: tool output inside it
      // routinely contains "error:"/"confirm" text, and an exec child cannot
      // wait for input. Any chunk is liveness, as in app-server mode.
      recordActivity: this.activityDetector
        ? () => this.activityDetector!.recordActivityEntry({
          ts: Date.now(),
          state: 'active',
          source: 'native',
          provider: 'openai',
        })
        : undefined,
      onThreadId: (threadId) => {
        recordSkills(threadId);
        if (!this.supportsNativeResume()) return;
        this.sessionId = threadId;
        this.shouldResumeNextTurn = true;
      },
    }).then(result => {
      recordSkills(resumedThreadId);
      usage.finish(result.code !== 0);
      settleInterrupt({ status: 'completed' });
      return result;
    }).catch(error => {
      recordSkills(resumedThreadId);
      usage.finish(true);
      settleInterrupt({ status: writePhase.cancelled ? 'interrupted' : 'rejected' });
      if (!writePhase.accepted && error instanceof Error) noteUnacceptedCodexExecInput(error);
      throw error;
    }).finally(() => { if (this.execInputWrite === writePhase) this.execInputWrite = null; });
  }

  protected shouldUseResumeCommand(): boolean {
    return Boolean(this.shouldResumeNextTurn && this.sessionId);
  }

  private clearStaleExecResumeState(error: unknown): void {
    logger.warn('Codex exec resume failed, retrying with a fresh session', {
      previousSessionId: this.sessionId,
      ...errorDiagnostic(error),
    });
    this.sessionId = `codex-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    this.shouldResumeNextTurn = false;
    this.resumeCursor = null;
    this.systemPromptSent = false;
    this.rtkAwarenessSent = false;
  }

  /**
   * A read-only `review` session (second opinions, and Harness's other one-shot judging calls). Codex can run a command
   * outside its sandbox when an `allow` rule in a `.rules` file matches it (James's rules allow a `pkill`) or when it
   * asks and is approved, so `buildArgs` shuts off both. Other read-only sessions keep both and so keep the fence.
   */
  protected override sandboxesOwnCommands(): boolean {
    return this.cliConfig.sessionKind === 'review' && this.resolveExecSandboxMode() === 'read-only';
  }

  private resolveExecSandboxMode(): CodexSandboxMode | null {
    if (this.cliConfig.approvalMode === 'full-auto') return 'danger-full-access';
    return this.cliConfig.sandboxMode ?? null;
  }

  protected static readonly MAX_REPLAY_CHARS_PER_ENTRY = 1200;
  protected static readonly MAX_REPLAY_ENTRIES = 16;
  /** Total per-attempt budget, or `null` for no total deadline. */
  protected abstract resolveDeadlineMs(): number | null;
  protected abstract resolveTurnIdleTimeoutMs(): number;
}
