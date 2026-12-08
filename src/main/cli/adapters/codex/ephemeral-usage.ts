import { createHash } from 'node:crypto';
import type { CodexCliConfig } from '../codex-adapter-config';
import type { CodexEphemeralUsage, CodexUsageTokens } from '../../../../shared/types/codex-ephemeral-usage.types';
import { CodexEphemeralUsageSchema, CodexUsageIdSchema } from '../../../../shared/validation/codex-ephemeral-usage.schemas';
import { appendCodexEphemeralUsage } from '../../../core/system/codex-ephemeral-usage-store';
import { getLogger } from '../../../logging/logger';
import { CodexCompactionSignalTracker } from './compaction-signals';
import type { AppServerNotification } from './app-server-types';
import type { CodexUsageAccounting } from './usage-accounting';
const logger = getLogger('CodexEphemeralUsage');
const safeId = (value: unknown): string | null => {
  const parsed = CodexUsageIdSchema.safeParse(value); return parsed.success ? parsed.data : null;
};
const addTokens = (a: CodexUsageTokens, b: CodexUsageTokens): CodexUsageTokens => {
  const sum = empty();
  for (const key of ['input', 'cache', 'output', 'reasoning', 'total'] as const) {
    sum[key] = a[key] === null || b[key] === null ? null : a[key]! + b[key]!;
  }
  sum.estimated = a.estimated || b.estimated;
  return sum;
};
const empty = (): CodexUsageTokens => ({ input: null, cache: null, output: null, reasoning: null, total: null, estimated: false });
/** One receipt per root native thread; helper counters occupy a separate bucket. */
export class CodexEphemeralUsageTracker {
  private binding: { threadId: string; startedAt: number; exec: boolean; prior: CodexEphemeralUsage | null } | null = null;
  private readonly finished = new Set<string>();
  private readonly baseline = new Map<string, CodexUsageTokens>();
  private readonly compactions = new Map<string, CodexCompactionSignalTracker>();
  private readonly nativeTurns = new Map<string, string>();
  private compactionCount = 0;
  private requestSamples = 0;
  private maxRequestInput = 0;
  private readonly completedCompactionItems = new Set<string>();
  constructor(private readonly config: CodexCliConfig, private readonly accounting: CodexUsageAccounting) {}

  /** `prior` is the receipt an earlier exec process wrote for this same resumed thread; the new row adds to it. */
  bind(threadId: string, exec = false, prior: CodexEphemeralUsage | null = null): void {
    if (!this.config.ephemeral || this.binding?.threadId === threadId || this.finished.has(threadId)) return;
    this.finish('reopened');
    this.accounting.clearOwnership();
    this.baseline.clear();
    for (const id of this.accounting.accountedThreadIds()) this.baseline.set(id, this.accounting.threadTokens(id));
    this.accounting.trackThread(threadId);
    this.binding = { threadId, startedAt: Date.now(), exec, prior };
    this.compactions.clear(); this.nativeTurns.clear(); this.completedCompactionItems.clear(); this.compactionCount = 0;
    this.requestSamples = 0; this.maxRequestInput = 0;
  }
  observe(notification: AppServerNotification): void {
    if (!this.binding) return;
    const id = notification.params['threadId'];
    if (typeof id !== 'string' || !this.accounting.ownsThread(id)) return;
    if (notification.method === 'thread/tokenUsage/updated' && id === this.binding.threadId) this.noteRequest(notification.params);
    const turn = notification.params['turn'] as { id?: string } | undefined;
    if (notification.method === 'turn/started' && turn?.id) this.nativeTurns.set(id, turn.id);
    const item = notification.params['item'] as { id?: unknown; type?: unknown } | undefined;
    if (notification.method === 'item/completed' && item?.type === 'contextCompaction' && typeof item.id === 'string') {
      const key = `${id}:${item.id}`;
      if (this.completedCompactionItems.has(key)) return;
      this.completedCompactionItems.add(key);
    }
    const tracker = this.compactions.get(id) ?? new CodexCompactionSignalTracker();
    this.compactions.set(id, tracker);
    const signal = tracker.accept(notification, id, this.nativeTurns.get(id) ?? null);
    if (signal === 'completed' || signal === 'observed-running') this.compactionCount++;
    if (notification.method === 'turn/completed') this.nativeTurns.delete(id);
  }
  /** `last` is the latest request's own usage; a root thread's samples show whether any request outgrew the window. */
  private noteRequest(params: Record<string, unknown>): void {
    const tokenUsage = (params['tokenUsage'] ?? params['token_usage']) as Record<string, unknown> | undefined;
    const last = (tokenUsage?.['last'] ?? tokenUsage?.['last_token_usage']) as Record<string, unknown> | undefined;
    const input = last?.['inputTokens'] ?? last?.['input_tokens'];
    if (typeof input !== 'number' || !Number.isSafeInteger(input) || input < 0) return;
    this.requestSamples++;
    this.maxRequestInput = Math.max(this.maxRequestInput, input);
  }
  private tokensSinceBinding(threadId: string): CodexUsageTokens {
    const tokens = this.accounting.threadTokens(threadId);
    const baseline = this.baseline.get(threadId);
    if (!baseline) return tokens;
    for (const key of ['input', 'cache', 'output', 'reasoning', 'total'] as const) {
      if (tokens[key] !== null) tokens[key] = Math.max(0, tokens[key]! - (baseline[key] ?? 0));
    }
    return tokens;
  }
  /** Returns the receipt it built so a caller that resumes the thread can carry it forward. */
  finish(reason: CodexEphemeralUsage['finishReason']): CodexEphemeralUsage | null {
    const binding = this.binding;
    if (!binding) return null;
    // Drop ownership even if storage fails, so a dead runtime cannot keep charging.
    this.binding = null;
    this.finished.add(binding.threadId);
    const childIds = this.accounting.ownedThreadIds().filter(id => id !== binding.threadId);
    const helperTokens = childIds.map(id => this.tokensSinceBinding(id));
    const helpers = empty();
    for (const key of ['input', 'cache', 'output', 'reasoning', 'total'] as const) {
      helpers[key] = childIds.length === 0 && !binding.exec ? 0
        : helperTokens.length && helperTokens.every(tokens => tokens[key] !== null)
          ? helperTokens.reduce((sum, tokens) => sum + tokens[key]!, 0) : null;
    }
    helpers.estimated = helperTokens.some(tokens => tokens.estimated);
    const endedAt = Math.max(binding.startedAt, Date.now());
    const kind = this.config.sessionKind ?? 'chat';
    const own: CodexEphemeralUsage = {
      version: 1, threadId: binding.threadId,
      instanceId: safeId(this.config.instanceId ?? this.config.env?.['AI_ORCHESTRATOR_INSTANCE_ID'] ?? this.config.browserGatewayInstanceId),
      jobId: safeId(this.config.jobId),
      kind, trialKey: this.config.trialKey ? createHash('sha256').update(this.config.trialKey).digest('hex') : null,
      // The thread policy records the arm it applied on the config; a thread that never resolved one is unassigned.
      trialArm: this.config.trialArm ?? 'unassigned',
      // An exec fallback reports only per-turn totals, so it never has request samples.
      requests: !binding.exec && this.requestSamples > 0 ? this.requestSamples : null, requestsAvailable: !binding.exec && this.requestSamples > 0,
      maxRequestInput: !binding.exec && this.requestSamples > 0 ? this.maxRequestInput : null, windowCap: this.config.effectiveContextWindow ?? null,
      tokens: this.tokensSinceBinding(binding.threadId), helpers: { count: binding.exec ? null : childIds.length, tokens: helpers },
      compactions: binding.exec ? null : this.compactionCount, startedAt: binding.startedAt, endedAt,
      durationMs: endedAt - binding.startedAt, finishReason: reason,
    };
    const row = binding.prior ? this.addToPrior(binding.prior, own) : own;
    this.accounting.clearOwnership();
    if (this.config.onEphemeralUsage) {
      try { this.config.onEphemeralUsage(CodexEphemeralUsageSchema.parse(row)); }
      catch { logger.warn('Could not relay temporary Codex usage'); }
      return row;
    }
    // Plain Node unit tests must explicitly inject a scratch file. Production is Electron main.
    if (!this.config.usageLogFile && !process.versions.electron) return row;
    try { appendCodexEphemeralUsage(row, this.config.usageLogFile); }
    catch { logger.warn('Could not save temporary Codex usage'); }
    return row;
  }
  /** The log keeps only the newest row per thread, so a resumed exec thread's row must cover every turn so far. */
  private addToPrior(prior: CodexEphemeralUsage, own: CodexEphemeralUsage): CodexEphemeralUsage {
    const startedAt = Math.min(prior.startedAt, own.startedAt);
    return {
      ...own, startedAt, durationMs: own.endedAt - startedAt,
      tokens: addTokens(prior.tokens, own.tokens),
      helpers: { count: null, tokens: addTokens(prior.helpers.tokens, own.helpers.tokens) },
    };
  }
}
