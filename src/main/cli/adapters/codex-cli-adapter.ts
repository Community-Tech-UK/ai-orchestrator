/**
 * Codex CLI Adapter - Spawns and manages OpenAI Codex CLI processes
 * https://github.com/openai/codex
 *
 * Dual-mode operation:
 *   1. **App-server mode** (preferred): persistent JSON-RPC server via
 *      `codex app-server` with real-time streaming, native threads, and
 *      optional broker for multi-instance process sharing.
 *   2. **Exec mode** (fallback): `codex exec` / `codex exec resume` for
 *      older Codex CLI versions that lack app-server support.
 *
 * The adapter auto-detects which mode to use at spawn time.
 *
 */

import { CodexAppServerTurnAdapter } from './codex-app-server-turn-adapter';
import type { CodexCliConfig } from './codex-adapter-config';
import type { FileAttachment } from '../../../shared/types/instance.types';
import type { AdapterInputOptions } from './base-cli-adapter.types';
import { CodexStandingNotes } from './codex/codex-standing-notes';
import { noteLiveTestCodexStandInSend } from './live-test-codex-stand-in';
import { developerMessageItem } from './codex/app-server-thread-runtime';
import { getLogger } from '../../logging/logger';
import { errorDiagnostic } from '../../logging/source-diagnostics';
import type {
  ContextUsage,
  InstanceStatus,
  OutputMessage,
} from '../../../shared/types/instance.types';
import { getModelCapabilitiesRegistry } from '../../providers/model-capabilities';
import { logPromptInjection } from '../../logging/prompt-injection-log';
import { CODEX_TIMEOUTS } from '../../../shared/constants/limits';
import { CodexTimeoutError, type CodexExecPhase, type CodexTimeoutKind } from './codex/exec-timeout';

export { isCodexContextDiagnosticsEnabled } from './codex-app-server-adapter';
export type { CodexCliConfig } from './codex-adapter-config';

/**
 * Events emitted by CodexCliAdapter (for InstanceManager compatibility)
 */
export interface CodexCliAdapterEvents {
  'context': (usage: ContextUsage) => void;
  'error': (error: Error) => void;
  /** Failed turn evidence; does not imply a broken app-server connection. */
  'turn_error': (error: Error) => void;
  'exit': (code: number | null, signal: string | null) => void;
  'output': (message: OutputMessage) => void;
  'spawned': (pid: number) => void;
  'status': (status: InstanceStatus) => void;
}

export { CodexTimeoutError };
export type { CodexExecPhase, CodexTimeoutKind };

// ─── Adapter ────────────────────────────────────────────────────────────────

/**
 * Codex CLI Adapter - Implementation for OpenAI Codex CLI
 *
 * Supports dual-mode operation: app-server (persistent JSON-RPC) and
 * exec (spawn-per-message) with automatic detection and fallback.
 */
export class CodexCliAdapter extends CodexAppServerTurnAdapter {
  private readonly standingNotes = new CodexStandingNotes();
  private turnCompaction = { count: 0 };
  private compactionOuterSendId: string | null = null;

  getTurnCompaction(): { count: number } {
    const outerSendId = this.getContextOuterSendId();
    if (outerSendId !== this.compactionOuterSendId) {
      this.compactionOuterSendId = outerSendId;
      this.turnCompaction = { count: 0 };
    }
    return { ...this.turnCompaction };
  }

  constructor(config: CodexCliConfig = {}) {
    super(config);
  }

  override async sendInput(message: string, attachments?: FileAttachment[], options?: AdapterInputOptions): Promise<void> {
    // Live-test stand-in session only: may turn this typed send away once, before anything is admitted or dispatched.
    noteLiveTestCodexStandInSend(this.cliConfig.workingDir, options?.internalSource);
    this.standingNotes.record(this.getAppServerThreadId(), options?.internalSource, message);
    await super.sendInput(message, attachments, options);
  }

  protected override async reopenAppServerThread(): Promise<void> {
    const previous = this.getAppServerThreadId();
    await super.reopenAppServerThread();
    if (previous !== this.getAppServerThreadId()) this.standingNotes.clear();
  }

  protected override handleObservedThreadCompaction(threadId: string, completesLifecycle = true): void {
    this.getTurnCompaction();
    this.turnCompaction.count += 1;
    super.handleObservedThreadCompaction(threadId, completesLifecycle);
    void this.reinjectStandingNotes(threadId);
  }

  private async reinjectStandingNotes(threadId: string): Promise<void> {
    if (threadId !== this.getAppServerThreadId()) return;
    const text = this.standingNotes.buildInjectionText(threadId);
    const client = this.getAppServerClient();
    if (!text || !client) return;
    logPromptInjection('codexStandingNotes', text, threadId);
    try {
      await client.request('thread/inject_items', { threadId, items: [developerMessageItem(text)] });
    } catch (error) {
      getLogger('CodexCliAdapter').warn('Standing-notes injection failed', { threadId, ...errorDiagnostic(error) });
    }
  }

  /**
   * Codex owns an in-flight app-server turn's liveness through its bounded
   * notification watchdog. Exec fallback keeps the generic silence clock.
   */
  hasActiveTurn(): boolean {
    return this.useAppServer && (this.appServerRuntime.hasActiveTurn() || this.hasPendingProviderWork());
  }

  /**
   * Resolves the context-window size. Prefers the value reported by Codex via
   * `thread/tokenUsage/updated` (authoritative), then falls back to the
   * model-capabilities registry, and finally to `CONTEXT_WINDOWS.CODEX_DEFAULT`.
   */
  protected override resolveContextWindow(): number {
    if (this.codexReportedContextWindow > 0) {
      return this.codexReportedContextWindow;
    }
    if (this.cliConfig.effectiveContextWindow) return this.cliConfig.effectiveContextWindow;
    const model = this.cliConfig.model ?? 'default';
    const caps = getModelCapabilitiesRegistry().getCapabilities('codex', model);
    return caps.contextWindow;
  }

  /**
   * Total per-attempt budget for a turn, measured from spawn. Every producer
   * of `CodexCliConfig.timeout` (cross-model review, loop iterations,
   * magic-prompt, compare, auto-title) intends a *total* deadline — not an
   * idle budget. `0`/negative/`NaN` are treated as unset.
   *
   * Unset means no total deadline (`null`): interactive sessions never
   * configure one, and a long implementation turn that keeps producing output
   * must not be killed for running longer than any fixed budget. The idle
   * watchdog still catches a turn that hangs silent.
   */
  protected override resolveDeadlineMs(): number | null {
    const configuredTimeout = this.cliConfig.timeout;
    if (typeof configuredTimeout === 'number' && Number.isFinite(configuredTimeout) && configuredTimeout > 0) {
      return configuredTimeout;
    }
    return null;
  }

  /**
   * Idle (silence) budget for exec turns. Uses the built-in turn constant —
   * codex exec emits output only at item boundaries, so the configured total
   * timeout must NOT shrink this (a 120s review deadline used to kill codex
   * mid-reasoning at 120s of silence). It is only *capped* by the deadline:
   * a 30s deadline shouldn't wait 60s of silence to report.
   */
  protected override resolveTurnIdleTimeoutMs(): number {
    return this.capByDeadline(CODEX_TIMEOUTS.EXEC_TURN_MS);
  }

  /** Short handshake budget before `turn/started`; long budget thereafter.
   * Item boundaries are not liveness boundaries because Codex may reason
   * silently for minutes before emitting its next notification. */
  protected override resolveNotificationIdleTimeoutMs(turnEstablished: boolean): number {
    if (this.contextCostController.runningCompactionTurnId() !== null) {
      return this.capByDeadline(CODEX_TIMEOUTS.COMPACTION_RUNNING_MS);
    }
    const base = turnEstablished
      ? CODEX_TIMEOUTS.NOTIFICATION_IDLE_ACTIVE_MS
      : CODEX_TIMEOUTS.NOTIFICATION_IDLE_MS;
    return this.capByDeadline(base);
  }

  private capByDeadline(budgetMs: number): number {
    const deadlineMs = this.resolveDeadlineMs();
    return deadlineMs === null ? budgetMs : Math.min(budgetMs, deadlineMs);
  }
}
