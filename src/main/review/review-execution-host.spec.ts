import { describe, it, expect, beforeEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { subscribeCostAttribution, type CostAttributionRecord } from '../core/system/cost-attribution';
import { CLAUDE_REVIEWER_MAX_TURNS } from '../cli/adapters/claude-machine-session-policy';
import { ProviderReviewExecutionHost, resolveReviewerModelOverride, sendAbortableReviewerMessage } from './review-execution-host';
import { pauseConsults } from '../work-admission/consult-admission';
import { runHeadlessReviewCommand } from '../orchestration/headless-review-runner';

// Mutable holder so each test can configure the per-reviewer model override.
const hostTestState = vi.hoisted(() => ({
  modelByProvider: {} as Record<string, string>,
  createAdapter: vi.fn(),
  quotaSnapshot: null as null | {
    ok: boolean;
    takenAt: number;
    windows: { id: string; label: string; used: number; limit: number }[];
  },
}));

vi.mock('../core/config/settings-manager', () => ({
  getSettingsManager: () => ({
    getAll: () => ({
      crossModelReviewModelByProvider: hostTestState.modelByProvider,
    }),
  }),
}));

// The resolver does not use these, but importing review-execution-host pulls
// them in at module load — stub them so the unit spec stays light and isolated.
vi.mock('../cli/adapters/adapter-factory', () => ({
  resolveCliType: vi.fn(async (provider: string) => provider),
}));
vi.mock('../providers/provider-runtime-service', () => ({
  getProviderRuntimeService: () => ({ createAdapter: hostTestState.createAdapter }),
}));
vi.mock('../core/system/provider-quota-service', () => ({
  getProviderQuotaService: () => ({ getSnapshot: () => hostTestState.quotaSnapshot }),
}));

describe('resolveReviewerModelOverride', () => {
  beforeEach(() => {
    hostTestState.modelByProvider = {};
    hostTestState.createAdapter.mockReset();
    hostTestState.quotaSnapshot = null;
  });

  it('returns undefined when no entry is configured (CLI auto-routes)', () => {
    expect(resolveReviewerModelOverride('copilot')).toBeUndefined();
  });

  it('returns undefined for an empty / whitespace-only value', () => {
    hostTestState.modelByProvider = { copilot: '   ' };
    expect(resolveReviewerModelOverride('copilot')).toBeUndefined();
  });

  it("treats 'auto' as no override (case-insensitive)", () => {
    hostTestState.modelByProvider = { copilot: 'Auto' };
    expect(resolveReviewerModelOverride('copilot')).toBeUndefined();
  });

  it('returns the configured concrete model id, trimmed', () => {
    hostTestState.modelByProvider = { copilot: '  claude-sonnet-46  ' };
    expect(resolveReviewerModelOverride('copilot')).toBe('claude-sonnet-46');
  });

  it('does not fall back to a primary model for a provider without an entry', () => {
    hostTestState.modelByProvider = { copilot: 'gpt-5.5' };
    // antigravity has no entry — must stay on its own CLI routing, not a primary.
    expect(resolveReviewerModelOverride('antigravity')).toBeUndefined();
  });

  it('tolerates a missing override map entirely', () => {
    // Simulate an older persisted settings object with no map at all.
    hostTestState.modelByProvider = undefined as unknown as Record<string, string>;
    expect(resolveReviewerModelOverride('copilot')).toBeUndefined();
  });
});

describe('ProviderReviewExecutionHost', () => {
  beforeEach(() => {
    hostTestState.modelByProvider = {};
    hostTestState.createAdapter.mockReset();
    hostTestState.quotaSnapshot = null;
  });

  it('preserves a deadline while stopping the owned adapter exactly once', async () => {
    const abort = new AbortController();
    const deadline = Object.assign(new Error('Review timed out after 90 seconds'), { name: 'TimeoutError' });
    let rejectSend!: (error: Error) => void;
    const sendMessage = vi.fn(() => new Promise<never>((_resolve, reject) => { rejectSend = reject; }));
    const interrupt = vi.fn();
    const terminate = vi.fn(async () => { rejectSend(new Error('native process stopped')); });
    hostTestState.createAdapter.mockReturnValue({ sendMessage, interrupt, terminate });
    const pending = new ProviderReviewExecutionHost().dispatchReviewerPrompt('claude', 'review', '/repo', abort.signal);
    const rejected = expect(pending).rejects.toBe(deadline);
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
    abort.abort(deadline);
    await rejected;
    await pauseConsults();
    expect(interrupt).toHaveBeenCalledOnce();
    expect(terminate).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('preserves a deadline before dispatch without creating an adapter', async () => {
    const abort = new AbortController();
    const deadline = Object.assign(new Error('Review timed out after 90 seconds'), { name: 'TimeoutError' });
    abort.abort(deadline);
    await expect(new ProviderReviewExecutionHost().dispatchReviewerPrompt('claude', 'review', '/repo', abort.signal)).rejects.toBe(deadline);
    expect(hostTestState.createAdapter).not.toHaveBeenCalled();
    const sendMessage = vi.fn();
    await expect(sendAbortableReviewerMessage({ sendMessage }, { role: 'user', content: 'review' }, abort.signal)).rejects.toBe(deadline);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('keeps ordinary caller cancellation text even with a custom abort reason', async () => {
    const abort = new AbortController();
    abort.abort(new Error('caller stopped the loop'));
    await expect(new ProviderReviewExecutionHost().dispatchReviewerPrompt('claude', 'review', '/repo', abort.signal)).rejects.toThrow('Review cancelled');
  });

  it('preserves a deadline during preflight and tears down without sending', async () => {
    const abort = new AbortController();
    const deadline = Object.assign(new Error('Review timed out after 90 seconds'), { name: 'TimeoutError' });
    const sendMessage = vi.fn();
    const terminate = vi.fn(async () => undefined);
    hostTestState.createAdapter.mockImplementation(() => {
      abort.abort(deadline);
      return { sendMessage, terminate };
    });
    await expect(new ProviderReviewExecutionHost().dispatchReviewerPrompt('claude', 'review', '/repo', abort.signal)).rejects.toBe(deadline);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(terminate).toHaveBeenCalledExactlyOnceWith(false);
  });

  it.each(['deadline', 'caller'] as const)('distinguishes a headless %s abort and stops its reviewer', async kind => {
    vi.useFakeTimers();
    try {
      const caller = new AbortController();
      let rejectSend!: (error: Error) => void;
      const sendMessage = vi.fn(() => new Promise<never>((_resolve, reject) => { rejectSend = reject; }));
      const terminate = vi.fn(async () => { rejectSend(new Error('Native process closed')); });
      const interrupt = vi.fn();
      hostTestState.createAdapter.mockReturnValue({ sendMessage, interrupt, terminate });
      const pending = runHeadlessReviewCommand({
        target: 'HEAD', cwd: process.cwd(), content: 'No changes.', taskDescription: 'Review the change.',
        timeoutSeconds: 1, signal: caller.signal,
      }, {
        host: new ProviderReviewExecutionHost(),
        resolveReviewers: async () => [{ provider: 'claude', rationale: 'unchanged' }],
        localEnabled: false,
        createLocalPlan: () => ({
          run: async () => ({ status: 'skipped', reason: 'No local reviewer configured.' }),
          participant: () => ({ reviewerId: 'local-model', source: 'local', status: 'skipped' }),
        }),
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(sendMessage).toHaveBeenCalledOnce();
      if (kind === 'caller') caller.abort();
      else await vi.advanceTimersByTimeAsync(1000);
      const result = await pending;
      const reason = kind === 'deadline' ? 'Review timed out after 1 second' : 'Review cancelled';
      expect(result.reviewers).toEqual([expect.objectContaining({ status: 'failed', reason })]);
      expect(result.infrastructureErrors).toEqual([`claude: ${reason}`]);
      expect(interrupt).toHaveBeenCalledOnce();
      expect(terminate).toHaveBeenCalledWith(false);
      expect(caller.signal.aborted).toBe(kind === 'caller');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps cancellation immediate but waits for actual adapter teardown before restart is safe', async () => {
    const abort = new AbortController();
    let finishTeardown!: () => void;
    const teardown = new Promise<void>(resolve => { finishTeardown = resolve; });
    let rejectSend!: (error: Error) => void;
    const sendMessage = vi.fn(() => new Promise<never>((_resolve, reject) => { rejectSend = reject; }));
    const terminate = vi.fn(() => teardown);
    hostTestState.createAdapter.mockReturnValue({ sendMessage, interrupt: vi.fn(), terminate });
    const pending = new ProviderReviewExecutionHost().dispatchReviewerPrompt('codex', 'review', '/repo', abort.signal);
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalled());
    abort.abort();
    await expect(pending).rejects.toThrow('Review cancelled');
    let stopped = false;
    const pausing = pauseConsults().then(() => { stopped = true; });
    await new Promise<void>(resolve => setImmediate(resolve));
    const stoppedBeforeTeardown = stopped;
    finishTeardown(); rejectSend(new Error('Native process stopped')); await pausing;
    expect(stoppedBeforeTeardown).toBe(false);
    expect(terminate).toHaveBeenCalledOnce();
  });

  it.each(['claude', 'codex'])('requests transcript suppression only for a Claude one-shot reviewer (%s)', async provider => {
    hostTestState.createAdapter.mockReturnValue({
      sendMessage: vi.fn().mockResolvedValue({ content: '{}' }),
      terminate: vi.fn().mockResolvedValue(undefined),
    });
    await new ProviderReviewExecutionHost().dispatchReviewerPrompt(provider, 'review', '/repo', new AbortController().signal);
    const options = hostTestState.createAdapter.mock.calls[0][0].options;
    expect(options.maxBudgetUsd).toBe(provider === 'claude' ? 1 : undefined);
    expect(options.noSessionPersistence).toBe(provider === 'claude' ? true : undefined);
  });

  it('records the successful send with its purpose, correlation and usage', async () => {
    const records: CostAttributionRecord[] = [];
    const stop = subscribeCostAttribution(record => records.push(record));
    hostTestState.createAdapter.mockReturnValue({
      sendMessage: vi.fn().mockResolvedValue({ content: '{}', usage: { inputTokens: 20, outputTokens: 3, cost: 0.01 } }),
      terminate: vi.fn().mockResolvedValue(undefined),
    });
    try {
      await new ProviderReviewExecutionHost().dispatchReviewerPrompt('codex', 'review', '/repo', new AbortController().signal,
        { purpose: 'fresh-eyes-review', correlationId: 'loop-1' });
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({ purpose: 'fresh-eyes-review', correlationId: 'loop-1', costSource: 'provider', usage: { cost: 0.01 } });
    } finally { stop(); }
  });

  it.each(['error', 'cancelled'] as const)('records an unknown-cost %s send once', async outcome => {
    const abort = new AbortController();
    const records: CostAttributionRecord[] = [];
    const stop = subscribeCostAttribution(record => records.push(record));
    let rejectSend: ((error: Error) => void) | undefined;
    const sendMessage = vi.fn(outcome === 'error' ? () => Promise.reject(new Error('provider failed')) : () => new Promise<never>((_resolve, reject) => { rejectSend = reject; }));
    hostTestState.createAdapter.mockReturnValue({ sendMessage, terminate: vi.fn(async () => { rejectSend?.(new Error('native process closed')); }) });
    try {
      const pending = new ProviderReviewExecutionHost().dispatchReviewerPrompt('codex', 'review', '/repo', abort.signal);
      if (outcome === 'cancelled') { await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce()); abort.abort(); }
      await expect(pending).rejects.toThrow();
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({ purpose: 'review-cli', outcome, costSource: 'unknown', costKnown: false });
    } finally { stop(); }
  });

  it('interrupts and force-terminates an in-flight reviewer when cancelled', async () => {
    const abort = new AbortController();
    let rejectSend!: (reason?: unknown) => void;
    const sendMessage = vi.fn(() => new Promise<never>((_resolve, reject) => {
      rejectSend = reject;
    }));
    const interrupt = vi.fn(() => ({ status: 'accepted' as const }));
    const terminate = vi.fn(async () => undefined);
    hostTestState.createAdapter.mockReturnValue({ sendMessage, interrupt, terminate });

    const pending = new ProviderReviewExecutionHost().dispatchReviewerPrompt(
      'codex',
      'review this',
      '/repo',
      abort.signal,
    );
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());

    abort.abort();
    await expect(Promise.race([
      pending,
      new Promise((resolve) => setTimeout(() => resolve('timed-out'), 250)),
    ])).rejects.toThrow('Review cancelled');
    expect(interrupt).toHaveBeenCalledOnce();
    expect(terminate).toHaveBeenCalledWith(false);

    rejectSend(new Error('late adapter rejection'));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  it('still settles cancellation when a non-conforming terminate throws synchronously', async () => {
    const abort = new AbortController();
    const sendMessage = vi.fn(() => new Promise<never>(() => undefined));
    const terminate = vi.fn<() => Promise<void>>(() => { throw new Error('terminate exploded'); });
    hostTestState.createAdapter.mockReturnValue({
      sendMessage,
      interrupt: vi.fn(),
      terminate,
    });

    const pending = new ProviderReviewExecutionHost().dispatchReviewerPrompt(
      'codex', 'review this', '/repo', abort.signal,
    );
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
    expect(() => abort.abort()).not.toThrow();
    await expect(pending).rejects.toThrow('Review cancelled');
    // Failed teardown stays in the restart barrier; a later attempt can recover.
    terminate.mockResolvedValue(undefined);
    await pauseConsults();
  });

  it('reports actual reviewer usage and unknown failed calls exactly once', async () => {
    const usage: unknown[] = [];
    hostTestState.createAdapter.mockReturnValue({ sendMessage: async () => ({ content: '{}', usage: { inputTokens: 10, outputTokens: 20, cost: 0.4 } }), terminate: async () => undefined });
    const host = new ProviderReviewExecutionHost();
    await host.dispatchReviewerPrompt('claude', 'review', '/repo', new AbortController().signal, { onUsage: value => usage.push(value) });
    expect(usage).toEqual([expect.objectContaining({ tokens: 30, costUsd: 0.4, costSource: 'provider' })]);
    hostTestState.createAdapter.mockReturnValue({ sendMessage: async () => { throw new Error('transport'); }, terminate: async () => undefined });
    await expect(host.dispatchReviewerPrompt('claude', 'review', '/repo', new AbortController().signal, { onUsage: value => usage.push(value) })).rejects.toThrow('transport');
    expect(usage).toHaveLength(2); expect(usage[1]).toMatchObject({ tokens: 0, costUsd: null, costSource: 'unknown' });
  });

  describe('reviewer spawn options', () => {
    async function spawnOptionsFor(provider: string): Promise<Record<string, unknown>> {
      let captured: Record<string, unknown> | undefined;
      hostTestState.createAdapter.mockImplementation(({ options }: { options: Record<string, unknown> }) => {
        captured = options;
        return {
          sendMessage: vi.fn().mockResolvedValue({ content: '{}' }),
          terminate: vi.fn().mockResolvedValue(undefined),
        };
      });
      await new ProviderReviewExecutionHost().dispatchReviewerPrompt(
        provider, 'review this', '/repo', new AbortController().signal,
      );
      if (!captured) throw new Error('createAdapter was not called');
      return captured;
    }

    it('Claude reviewer gets readOnlyReview and maxTurns', async () => {
      const options = await spawnOptionsFor('claude');
      expect(options).toMatchObject({
        workingDirectory: '/repo',
        yoloMode: false,
        readOnlyReview: true,
        maxTurns: CLAUDE_REVIEWER_MAX_TURNS,
        maxBudgetUsd: 1,
      });
    });

    it('a non-Claude reviewer gets neither readOnlyReview nor the Claude turn cap', async () => {
      const options = await spawnOptionsFor('codex');
      expect(options['yoloMode']).toBe(false);
      expect(options).not.toHaveProperty('readOnlyReview');
      expect(options).not.toHaveProperty('maxTurns');
      expect(options).not.toHaveProperty('maxBudgetUsd');
    });
  });

  it('routes an exhausted Antigravity Gemini override to Sonnet', async () => {
    hostTestState.modelByProvider = { antigravity: 'Gemini 3.8 Flash (Medium)' };
    hostTestState.quotaSnapshot = {
      ok: true,
      takenAt: Date.now(),
      windows: [
        { id: 'antigravity.gemini-5h', label: 'Gemini · 5-hour', used: 100, limit: 100 },
        { id: 'antigravity.3p-5h', label: 'Claude/GPT · 5-hour', used: 0, limit: 100 },
      ],
    };
    let capturedModel: unknown;
    hostTestState.createAdapter.mockImplementation(({ options }) => {
      capturedModel = options.model;
      return {
        sendMessage: vi.fn().mockResolvedValue({ content: '{}' }),
        terminate: vi.fn().mockResolvedValue(undefined),
      };
    });

    await new ProviderReviewExecutionHost().dispatchReviewerPrompt(
      'antigravity',
      'review this',
      '/repo',
      new AbortController().signal,
    );

    expect(capturedModel).toBe('Claude Sonnet 5.5 (Medium)');
  });
});

describe('sendAbortableReviewerMessage usage ownership', () => {
  it('acknowledges cancellation immediately and records late native usage once after termination', async () => {
    vi.stubEnv('AIO_COST_ATTRIBUTION', '0');
    const abort = new AbortController();
    const rows: CostAttributionRecord[] = [];
    const unsubscribe = subscribeCostAttribution(row => rows.push(row));
    let rejectSend!: (error: Error) => void;
    const sent = new Promise<never>((_resolve, reject) => { rejectSend = reject; });
    const adapter = Object.assign(new EventEmitter(), {
      sendMessage: () => sent,
      terminate: async () => {
        adapter.emit('usage', { inputTokens: 100, outputTokens: 10, cost: 0.25 });
        rejectSend(new Error('closed after cancellation'));
      },
    });

    try {
      const pending = sendAbortableReviewerMessage(adapter, { role: 'user', content: 'review' },
        abort.signal, undefined,
        { purpose: 'cross-model-review', provider: 'claude', model: 'claude-sonnet-4-6-20260401' });
      abort.abort();
      await expect(pending).rejects.toThrow('Review cancelled');
      await vi.waitFor(() => expect(rows).toHaveLength(1));
      expect(rows[0]).toMatchObject({ outcome: 'cancelled', costSource: 'provider',
        costKnown: true, usage: { inputTokens: 100, outputTokens: 10, cost: 0.25 } });
      expect(adapter.listenerCount('usage')).toBe(0);
      expect(adapter.listenerCount('complete')).toBe(0);
    } finally {
      unsubscribe();
      vi.unstubAllEnvs();
    }
  });
});
