import { describe, it, expect, afterEach, beforeEach, vi, type MockInstance } from 'vitest';
import { EventEmitter } from 'events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { CrossModelReviewService } from './cross-model-review-service';
import { resolveCliType } from '../cli/adapters/adapter-factory';
import {
  getProviderRuntimeService,
  type ProviderRuntimeService,
  type ProviderRuntimeStartInput,
} from '../providers/provider-runtime-service';
import type { CheckerCandidate } from '../review/checker-plan';
import { getCopilotAccountRoutingService } from '../providers/copilot/copilot-account-routing-service';
import type { ReviewDispatchRequest } from './cross-model-review.types';
import type { AggregatedReview, ReviewResult } from '../../shared/types/cross-model-review.types';
import type { ReviewerPool } from './reviewer-pool';
import { SessionDiffTracker } from '../instance/session-diff-tracker';
import { InstanceStateManager } from '../instance/instance-state';
import { getPauseCoordinator } from '../pause/pause-coordinator';
import type { CliType } from '../cli/cli-detection';
import { normalizeReviewerCliList } from './cross-model-review-service.constants';
import type { ProviderQuotaSnapshot } from '../../shared/types/provider-quota.types';
import type { CliAdapter } from '../cli/adapters/adapter-factory';
import { _resetReviewDispatchLedgerForTesting } from './review-dispatch-ledger';
import { _resetAutomationProviderExclusionsForTesting } from '../providers/automation-provider-exclusions';
import { CLAUDE_REVIEWER_MAX_TURNS } from '../cli/adapters/claude-machine-session-policy';
import { subscribeCostAttribution, type CostAttributionRecord } from '../core/system/cost-attribution';
import type { Instance } from '../../shared/types/instance.types';
import { InstanceAsyncWorkRegistry } from '../instance/instance-async-work-registry';
import type { InstanceAnnounceThenHaltContinuationHost } from '../instance/instance-announce-then-halt-continuation';
import { InstanceContinuationDispatch } from '../instance/instance-continuation-dispatch';
import { InstanceSecondOpinionFollowUp } from '../instance/instance-second-opinion-follow-up';
import { createSecondOpinionFollowUpExternals } from './second-opinion-follow-up-wiring';
import { attachReviewStalenessAbort } from './review-staleness-abort';
import { buildReviewReaskPrompt } from './review-prompts';

/**
 * `CliAdapter` is a large union of concrete adapter classes, and
 * `ProviderRuntimeService.createAdapter` is typed to return it. These tests
 * only stub the handful of members (`sendMessage`, `terminate`, `interrupt`)
 * that `executeOneReview` actually calls, so the fakes are intentionally
 * partial test doubles — route every `createAdapter` mock through these two
 * helpers instead of casting at each call site.
 */
function mockCreateAdapter(impl: (input: ProviderRuntimeStartInput) => object): void {
  vi.mocked(getProviderRuntimeService().createAdapter).mockImplementation(
    impl as unknown as (input: ProviderRuntimeStartInput) => CliAdapter,
  );
}

function mockCreateAdapterReturnValue(value: object): void {
  vi.mocked(getProviderRuntimeService().createAdapter).mockReturnValue(value as unknown as CliAdapter);
}

// `CrossModelReviewService` declares these members `private`; intersecting the
// class type directly with an object type re-declaring the same names as
// public collapses the whole intersection to `never` (private members are
// nominally branded, so TS can't reconcile them with a public re-declaration
// even when the value types match). `Omit` first to drop the private
// declarations, then add the public test-only view of them.
type PrivateReviewMembers =
  | 'reviewerPool'
  | 'refreshAvailability'
  | 'parseReviewResponse'
  | 'collectSuccessfulReviews'
  | 'executeOneReview'
  | 'executeReviews'
  | 'detectDisagreement';

type TestReviewService = Omit<CrossModelReviewService, PrivateReviewMembers> & {
  reviewerPool: ReviewerPool;
  refreshAvailability: () => Promise<void>;
  parseReviewResponse: (reviewerId: string, rawResponse: string, reviewDepth: 'structured' | 'tiered', durationMs: number) => ReviewResult | null;
  collectSuccessfulReviews: (request: ReviewDispatchRequest, checkers: CheckerCandidate[], timeoutSeconds: number, signal: AbortSignal) => Promise<ReviewResult[]>;
  executeOneReview: (request: ReviewDispatchRequest, cliType: string, timeoutSeconds: number, signal: AbortSignal) => Promise<ReviewResult | null>;
  executeReviews: (request: ReviewDispatchRequest, reviewerClis: CheckerCandidate[], timeoutSeconds: number) => Promise<void>;
  detectDisagreement: (reviews: ReviewResult[]) => boolean;
};

/** Long enough (>50 chars) and code-fenced so the classifier triggers a review. */
const REVIEWABLE_CONTENT = 'Here is the implementation:\n```ts\nconst x = 1;\nconst y = 2;\n```\nAll done.';

function makeInstanceManager(instance: Record<string, unknown> | undefined) {
  return { getInstance: (id: string) => instance ? { id, ...instance } : undefined,
    getTurnFileChanges: () => ({ seq: 1, changedPaths: ['src/a.ts'], editedPaths: [] as string[], outsideCodePaths: [] as string[], namedPaths: [] as string[] }) };
}

function makeRequest(overrides: Partial<ReviewDispatchRequest> = {}): ReviewDispatchRequest {
  return {
    id: 'review-1',
    instanceId: 'inst-1',
    primaryProvider: 'claude',
    workingDirectory: '/tmp/review-context',
    content: '```ts\nconst x = 1;\n```',
    taskDescription: 'Implement the review service carefully.',
    classification: {
      type: 'code',
      shouldReview: true,
      isComplex: false,
      complexityReasons: [],
      codeLineCount: 1,
      fileCount: 1,
      stepCount: 0,
    },
    reviewDepth: 'structured',
    timestamp: Date.now(),
    ...overrides,
  };
}

function makeReview(overrides: Partial<ReviewResult> = {}): ReviewResult {
  return {
    reviewerId: 'antigravity',
    reviewType: 'structured',
    scores: {
      correctness: { reasoning: 'ok', score: 4, issues: [] },
      completeness: { reasoning: 'ok', score: 4, issues: [] },
      security: { reasoning: 'ok', score: 4, issues: [] },
      consistency: { reasoning: 'ok', score: 4, issues: [] },
    },
    overallVerdict: 'APPROVE',
    summary: 'Looks good',
    timestamp: Date.now(),
    durationMs: 42,
    parseSuccess: true,
    ...overrides,
  };
}

vi.mock('../logging/logger', () => ({
  getLogger: () => ({
    info: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

vi.mock('../cli/adapters/adapter-factory', () => ({
  resolveCliType: vi.fn().mockResolvedValue('antigravity'),
}));

vi.mock('../providers/provider-runtime-service', () => ({
  getProviderRuntimeService: vi.fn(),
}));

const detectionTestState = vi.hoisted(() => ({
  availableClis: ['antigravity', 'codex', 'copilot'] as string[],
}));

vi.mock('../cli/cli-detection', () => ({
  CliDetectionService: {
    getInstance: () => ({
      detectAll: vi.fn().mockResolvedValue({
        available: detectionTestState.availableClis.map((name) => ({ name })),
      }),
    }),
  },
}));

vi.mock('../instance/instance-manager', () => ({
  getInstanceManager: () => ({
    getInstance: () => ({
      displayName: 'Test instance',
      workingDirectory: '/tmp/review-context',
      outputBuffer: [{ type: 'user', content: 'Implement the review service carefully.' }],
    }),
  }),
}));

// Mutable holder so individual tests can configure the per-reviewer model
// override the service reads via resolveReviewerModelOverride(). Reset in
// beforeEach. vi.hoisted lets the (hoisted) vi.mock factory reference it.
const reviewTestState = vi.hoisted(() => ({
  modelByProvider: {} as Record<string, string>,
  providers: [] as string[],
  maxReviewers: 2,
  enabled: true,
  dailyLimit: 20,
  localEnabled: false,
  localSelectorId: '',
  localTimeout: 120,
  localMaxToolRounds: 12,
  qualityModel: '',
  quotaSnapshot: null as ProviderQuotaSnapshot | null,
  excludedFromAutomation: [] as string[],
}));

vi.mock('../core/config/settings-manager', () => ({
  getSettingsManager: () => ({
    getAll: () => ({
      crossModelReviewEnabled: reviewTestState.enabled,
      crossModelReviewDailyLimit: reviewTestState.dailyLimit,
      crossModelReviewDepth: 'structured',
      crossModelReviewMaxReviewers: reviewTestState.maxReviewers,
      crossModelReviewProviders: reviewTestState.providers,
      crossModelReviewTimeout: 30,
      crossModelReviewTypes: ['code', 'plan', 'architecture'],
      crossModelReviewModelByProvider: reviewTestState.modelByProvider,
      crossModelReviewLocalEnabled: reviewTestState.localEnabled,
      crossModelReviewLocalSelectorId: reviewTestState.localSelectorId,
      crossModelReviewLocalTimeout: reviewTestState.localTimeout,
      crossModelReviewLocalMaxToolRounds: reviewTestState.localMaxToolRounds,
      auxiliaryLlmQualityModel: reviewTestState.qualityModel,
      providersExcludedFromAutomation: reviewTestState.excludedFromAutomation,
    }),
  }),
}));

vi.mock('../core/circuit-breaker', () => ({
  getCircuitBreakerRegistry: () => ({
    getBreaker: () => ({
      execute: async <T>(fn: () => Promise<T>) => fn(),
    }),
  }),
}));

vi.mock('../core/system/provider-quota-service', () => ({
  getProviderQuotaService: () => ({
    getSnapshot: () => reviewTestState.quotaSnapshot,
  }),
}));

function makeAntigravityQuotaSnapshot(
  geminiUsed: number,
  thirdPartyUsed = 0,
  takenAt = Date.now(),
): ProviderQuotaSnapshot {
  return {
    provider: 'antigravity',
    takenAt,
    source: 'admin-api',
    ok: true,
    windows: [
      {
        kind: 'rolling-window',
        id: 'antigravity.gemini-5h',
        label: 'Gemini · 5-hour',
        unit: 'requests',
        used: geminiUsed,
        limit: 100,
        remaining: 100 - geminiUsed,
        resetsAt: null,
      },
      {
        kind: 'rolling-window',
        id: 'antigravity.gemini-weekly',
        label: 'Gemini · weekly',
        unit: 'requests',
        used: geminiUsed,
        limit: 100,
        remaining: 100 - geminiUsed,
        resetsAt: null,
      },
      {
        kind: 'rolling-window',
        id: 'antigravity.3p-5h',
        label: 'Claude/GPT · 5-hour',
        unit: 'requests',
        used: thirdPartyUsed,
        limit: 100,
        remaining: 100 - thirdPartyUsed,
        resetsAt: null,
      },
    ],
  };
}

describe('CrossModelReviewService', () => {
  beforeEach(() => {
    CrossModelReviewService._resetForTesting();
    _resetReviewDispatchLedgerForTesting();
    CrossModelReviewService.getInstance().setInstanceManager(makeInstanceManager({ displayName: 'Test', provider: 'claude', workingDirectory: process.cwd(), outputBuffer: [] }) as never);
    reviewTestState.modelByProvider = {};
    reviewTestState.providers = [];
    reviewTestState.maxReviewers = 2;
    reviewTestState.enabled = true;
    reviewTestState.dailyLimit = 20;
    reviewTestState.localEnabled = false;
    reviewTestState.localSelectorId = '';
    reviewTestState.qualityModel = '';
    reviewTestState.quotaSnapshot = null;
    reviewTestState.excludedFromAutomation = [];
    _resetAutomationProviderExclusionsForTesting();
    detectionTestState.availableClis = ['antigravity', 'codex', 'copilot'];
    vi.mocked(resolveCliType).mockImplementation(async (cli) => {
      if (!cli || cli === 'auto' || cli === 'openai') return 'codex';
      return cli as CliType;
    });
    vi.mocked(getProviderRuntimeService).mockReturnValue({
      createAdapter: vi.fn(),
      getCapabilities: vi.fn(),
      interruptTurn: vi.fn(),
      getResumeProof: vi.fn(),
    } as unknown as ProviderRuntimeService);
  });

  it('creates singleton instance', () => {
    const a = CrossModelReviewService.getInstance();
    const b = CrossModelReviewService.getInstance();
    expect(a).toBe(b);
  });

  it('normalizes every supported remote reviewer and the legacy Gemini alias', () => {
    expect(normalizeReviewerCliList(['claude', 'grok', 'gemini'])).toEqual([
      'claude', 'grok', 'antigravity',
    ]);
  });

  it('buffers assistant messages per instance', () => {
    const service = CrossModelReviewService.getInstance();
    service.bufferMessage('inst-1', 'assistant', 'Here is code:\n```ts\nconst x = 1;\n```');
    service.bufferMessage('inst-1', 'user', 'Thanks');
    service.bufferMessage('inst-2', 'assistant', 'Different instance');

    expect(service.getBufferSize('inst-1')).toBe(1);
    expect(service.getBufferSize('inst-2')).toBe(1);
  });

  it('replaces streaming snapshots for the same message instead of token-echoing prefixes', async () => {
    const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
    const instance = {
      displayName: 'Review streaming output',
      workingDirectory: process.cwd(),
      outputBuffer: [
        { id: 'user-old', timestamp: 1, type: 'user', content: 'Old unrelated task' },
        { id: 'user-current', timestamp: 2, type: 'user', content: 'Review the current implementation' },
      ],
      executionLocation: { type: 'local' },
    };
    service.setInstanceManager(makeInstanceManager(instance) as never);

    let reviewerPrompt = '';
    mockCreateAdapter(() => ({
      sendMessage: async ({ content }: { content: string }) => {
        reviewerPrompt = content;
        return {
          content: JSON.stringify({
            correctness: { reasoning: 'ok', score: 4, issues: [] },
            completeness: { reasoning: 'ok', score: 4, issues: [] },
            security: { reasoning: 'ok', score: 4, issues: [] },
            consistency: { reasoning: 'ok', score: 4, issues: [] },
            overall_verdict: 'APPROVE',
            summary: 'approved',
          }),
        };
      },
      terminate: vi.fn().mockResolvedValue(undefined),
    }));

    const firstSnapshot = REVIEWABLE_CONTENT.slice(0, 52);
    service.bufferMessage('inst-stream', 'assistant', firstSnapshot, 'codex', '', 'assistant-1', firstSnapshot);
    service.bufferMessage('inst-stream', 'assistant', REVIEWABLE_CONTENT.slice(52), 'codex', '', 'assistant-1', REVIEWABLE_CONTENT);
    expect(service.getBufferSize('inst-stream')).toBe(1);

    const result = new Promise((resolve) => service.once('review:result', resolve));
    await service.onInstanceIdle('inst-stream');
    await result;

    expect(reviewerPrompt).toContain(REVIEWABLE_CONTENT);
    expect(reviewerPrompt).toContain('Review the current implementation');
    expect(reviewerPrompt).not.toContain('Old unrelated task');
    expect(reviewerPrompt.indexOf(firstSnapshot)).toBe(reviewerPrompt.lastIndexOf(firstSnapshot));
  });

  it('ignores non-assistant messages', () => {
    const service = CrossModelReviewService.getInstance();
    service.bufferMessage('inst-1', 'user', 'Hello');
    service.bufferMessage('inst-1', 'system', 'System msg');
    service.bufferMessage('inst-1', 'tool_use', 'Tool call');
    expect(service.getBufferSize('inst-1')).toBe(0);
  });

  it('clears buffer on instance removal', () => {
    const service = CrossModelReviewService.getInstance();
    service.bufferMessage('inst-1', 'assistant', 'Some output');
    service.clearBuffer('inst-1');
    expect(service.getBufferSize('inst-1')).toBe(0);
  });

  it('stores and retrieves review history', () => {
    const service = CrossModelReviewService.getInstance();
    expect(service.getReviewHistory('inst-1')).toEqual([]);
  });

  it('returns status', () => {
    const service = CrossModelReviewService.getInstance();
    const status = service.getStatus();
    expect(status.enabled).toBe(true);
    expect(status.pendingReviews).toBe(0);
  });

  it('warns and emits review:reviewer-unavailable when a configured reviewer is not detected', async () => {
    // antigravity is configured #1 but not detected; cursor/copilot are.
    detectionTestState.availableClis = ['cursor', 'copilot'];
    reviewTestState.providers = ['antigravity', 'cursor', 'copilot'];

    const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;

    const unavailable = new Promise<{ dropped: { cli: string; error: string }[] }>((resolve) => {
      service.once('review:reviewer-unavailable', resolve as never);
    });

    await service.refreshAvailability();
    const payload = await unavailable;

    expect(payload.dropped.map((d) => d.cli)).toContain('antigravity');
  });

  it('keeps a provider excluded from automation out of the reviewer pool', async () => {
    reviewTestState.excludedFromAutomation = ['copilot'];
    detectionTestState.availableClis = ['cursor', 'copilot'];
    reviewTestState.providers = ['cursor', 'copilot'];

    const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
    await service.refreshAvailability();

    expect(service.reviewerPool.getStatus().map((r) => r.cliType)).toEqual(['cursor']);
  });

  it('does not re-admit an excluded provider when the reviewer list is cleared', async () => {
    // An empty crossModelReviewProviders means "auto-pick whatever is
    // installed" — the exclusion has to survive that branch too.
    reviewTestState.excludedFromAutomation = ['copilot'];
    detectionTestState.availableClis = ['cursor', 'copilot'];
    reviewTestState.providers = [];

    const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
    await service.refreshAvailability();

    expect(service.reviewerPool.getStatus().map((r) => r.cliType)).toEqual(['cursor']);
  });

  it('does not re-emit review:reviewer-unavailable while the dropped set is unchanged', async () => {
    detectionTestState.availableClis = ['cursor', 'copilot'];
    reviewTestState.providers = ['antigravity', 'cursor', 'copilot'];

    const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
    let emits = 0;
    service.on('review:reviewer-unavailable', () => { emits += 1; });

    await service.refreshAvailability();
    await service.refreshAvailability();

    expect(emits).toBe(1);
  });

  it('emits review:reviewer-rate-limited when a reviewer hits a usage cap', async () => {
    const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
    mockCreateAdapter(() => ({
      sendMessage: async () => {
        throw new Error('Grok Build: usage limit reached for your subscription');
      },
      terminate: vi.fn().mockResolvedValue(undefined),
    }));

    const events: { cliType: string }[] = [];
    service.on('review:reviewer-rate-limited', (e) => events.push(e as { cliType: string }));

    const signal = new AbortController().signal;
    await expect(service.executeOneReview(makeRequest(), 'copilot', 30, signal)).rejects.toThrow();

    expect(events).toHaveLength(1);
    expect(events[0]?.cliType).toBe('copilot');
  });

  it('uses Antigravity when a legacy Gemini reviewer is configured and agy is detected', async () => {
    detectionTestState.availableClis = ['antigravity', 'codex'];
    reviewTestState.providers = ['gemini', 'codex'];
    reviewTestState.maxReviewers = 1;
    const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
    service.setInstanceManager(makeInstanceManager({
      displayName: 'Local instance',
      workingDirectory: process.cwd(),
      outputBuffer: [{ type: 'user', content: 'Implement the review service carefully.' }],
      executionLocation: { type: 'local' },
    }) as never);

    const adapterCliTypes: string[] = [];
    mockCreateAdapter(({ cliType }) => {
      adapterCliTypes.push(cliType);
      return {
        sendMessage: async () => ({
          content: JSON.stringify({
            correctness: { reasoning: 'ok', score: 4, issues: [] },
            completeness: { reasoning: 'ok', score: 4, issues: [] },
            security: { reasoning: 'ok', score: 4, issues: [] },
            consistency: { reasoning: 'ok', score: 4, issues: [] },
            overall_verdict: 'APPROVE',
            summary: 'approved',
          }),
        }),
        terminate: vi.fn().mockResolvedValue(undefined),
      };
    });

    const reviewResult = new Promise((resolve) => service.once('review:result', resolve));
    service.bufferMessage('inst-legacy-gemini-reviewer', 'assistant', REVIEWABLE_CONTENT);

    await service.onInstanceIdle('inst-legacy-gemini-reviewer');
    await reviewResult;

    expect(adapterCliTypes).toEqual(['antigravity']);
  });

  it('skips unparsable reviewer responses instead of surfacing concerns', () => {
    const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
    expect(service.parseReviewResponse('antigravity', 'not valid json', 'structured', 42)).toBeNull();
  });

  it('treats low scores with an approve verdict as review concerns', () => {
    const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
    const review = makeReview({
      overallVerdict: 'APPROVE',
      scores: {
        correctness: { reasoning: 'This misses the requested edge case', score: 2, issues: [] },
        completeness: { reasoning: 'ok', score: 4, issues: [] },
        security: { reasoning: 'ok', score: 4, issues: [] },
        consistency: { reasoning: 'ok', score: 4, issues: [] },
      },
    });

    expect(service.detectDisagreement([review])).toBe(true);
  });

  it('does not treat clean approvals as review concerns', () => {
    const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
    expect(service.detectDisagreement([makeReview()])).toBe(false);
  });

  it('uses failover reviewers when an initially selected reviewer fails', async () => {
    const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
    service.reviewerPool.setAvailable(['antigravity', 'codex', 'copilot']);

    mockCreateAdapter(({ cliType, options }) => ({
      sendMessage: async ({ content }: { content: string }) => {
        expect(options.workingDirectory).toBe('/tmp/review-context');
        expect(content).toContain('Implement the review service carefully.');
        if (cliType === 'antigravity') {
          throw new Error('rate limit');
        }
        return {
          content: JSON.stringify({
            correctness: { reasoning: 'ok', score: 4, issues: [] },
            completeness: { reasoning: 'ok', score: 4, issues: [] },
            security: { reasoning: 'ok', score: 4, issues: [] },
            consistency: { reasoning: 'ok', score: 4, issues: [] },
            overall_verdict: 'APPROVE',
            summary: `${cliType} approved`,
          }),
        };
      },
    }));

    // Checkers are (provider, model) candidates, not bare provider names: a
    // licence-pinned plan can hold several checkers on ONE provider.
    const results = await service.collectSuccessfulReviews(
      makeRequest(),
      [
        { provider: 'antigravity', rationale: 'unchanged' },
        { provider: 'codex', rationale: 'unchanged' },
      ],
      30,
      new AbortController().signal,
    );

    expect(results).toHaveLength(2);
    expect(results.map((result) => result.reviewerId)).toEqual(expect.arrayContaining(['codex', 'copilot']));
  });

  it('terminates one-shot reviewer adapters after successful reviews', async () => {
    const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
    const terminate = vi.fn().mockResolvedValue(undefined);

    mockCreateAdapter(() => ({
      sendMessage: async () => ({
        content: JSON.stringify({
          correctness: { reasoning: 'ok', score: 4, issues: [] },
          completeness: { reasoning: 'ok', score: 4, issues: [] },
          security: { reasoning: 'ok', score: 4, issues: [] },
          consistency: { reasoning: 'ok', score: 4, issues: [] },
          overall_verdict: 'APPROVE',
          summary: 'approved',
        }),
      }),
      terminate,
    }));

    await expect(
      service.executeOneReview(makeRequest(), 'copilot', 30, new AbortController().signal)
    ).resolves.toMatchObject({ reviewerId: 'copilot' });

    expect(terminate).toHaveBeenCalledWith(false);
  });

  it('terminates one-shot reviewer adapters when reviews fail', async () => {
    const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
    const terminate = vi.fn().mockResolvedValue(undefined);

    mockCreateAdapter(() => ({
      sendMessage: async () => {
        throw new Error('review failed');
      },
      terminate,
    }));

    await expect(
      service.executeOneReview(makeRequest(), 'copilot', 30, new AbortController().signal)
    ).rejects.toThrow('review failed');

    expect(terminate).toHaveBeenCalledWith(false);
  });

  it('interrupts and force-terminates an in-session reviewer when its signal is cancelled', async () => {
    const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
    const abort = new AbortController();
    let rejectSend!: (reason?: unknown) => void;
    const sendMessage = vi.fn(() => new Promise<never>((_resolve, reject) => {
      rejectSend = reject;
    }));
    const interrupt = vi.fn(() => ({ status: 'accepted' as const }));
    const terminate = vi.fn(async () => undefined);
    mockCreateAdapterReturnValue({
      sendMessage, interrupt, terminate,
    });

    const pending = service.executeOneReview(makeRequest(), 'copilot', 30, abort.signal);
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

  describe('in-session reviewer billing', () => {
    async function collectRows(run: (rows: CostAttributionRecord[]) => Promise<void>): Promise<void> {
      const previous = process.env['AIO_COST_ATTRIBUTION'];
      process.env['AIO_COST_ATTRIBUTION'] = '0';
      const rows: CostAttributionRecord[] = [];
      const unsubscribe = subscribeCostAttribution(row => rows.push(row));
      try { await run(rows); }
      finally {
        unsubscribe();
        if (previous === undefined) delete process.env['AIO_COST_ATTRIBUTION'];
        else process.env['AIO_COST_ATTRIBUTION'] = previous;
      }
    }

    it('announces concerns sent to the agent, records that Harness sent them, and announces a dismissal', async () => collectRows(async rows => {
      const service = CrossModelReviewService.getInstance();
      const sent = vi.fn(); const dismissed = vi.fn();
      service.on('review:follow-up-sent', sent); service.on('review:dismissed', dismissed);
      service.markFollowUpSent('main', 'review-1');
      service.dismissReview('main', 'review-2');
      expect(sent).toHaveBeenCalledWith({ instanceId: 'main', reviewId: 'review-1' });
      expect(dismissed).toHaveBeenCalledWith({ instanceId: 'main', reviewId: 'review-2' });
      expect(rows).toEqual([expect.objectContaining({ reviewLifecycle: true, correlationId: 'review-1', instanceId: 'main', reviewAction: 'auto-ask-primary' })]);
    }));

    it('records initial paid and repair zero receipts as separate review dispatches', async () => collectRows(async rows => {
      const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
      reviewTestState.modelByProvider = { claude: 'claude-sonnet-4-6-20260401' };
      const sendMessage = vi.fn()
        .mockResolvedValueOnce({ content: 'not valid json', usage: { inputTokens: 20, cost: 0.07 } })
        .mockResolvedValueOnce({ content: JSON.stringify({
          correctness: { reasoning: 'ok', score: 4, issues: [] },
          completeness: { reasoning: 'ok', score: 4, issues: [] },
          security: { reasoning: 'ok', score: 4, issues: [] },
          consistency: { reasoning: 'ok', score: 4, issues: [] },
          overall_verdict: 'APPROVE', summary: 'approved',
        }), usage: { inputTokens: 10, cost: 0 } });
      mockCreateAdapterReturnValue({ sendMessage, terminate: vi.fn().mockResolvedValue(undefined) });

      await service.executeOneReview(makeRequest({ id: 'review-bill', instanceId: 'builder-1' }),
        'claude', 30, new AbortController().signal);

      expect(sendMessage).toHaveBeenCalledTimes(2);
      expect(rows).toHaveLength(2);
      expect(rows).toEqual([
        expect.objectContaining({ source: 'one-shot', purpose: 'cross-model-review',
          correlationId: 'review-bill', instanceId: 'builder-1', provider: 'claude',
          model: 'claude-sonnet-4-6-20260401', outcome: 'success', costSource: 'provider', costUsd: 0.07 }),
        expect.objectContaining({ source: 'one-shot', purpose: 'cross-model-review',
          correlationId: 'review-bill', instanceId: 'builder-1', provider: 'claude',
          model: 'claude-sonnet-4-6-20260401', outcome: 'success', costSource: 'provider', costUsd: 0 }),
      ]);
    }));

    it.each([
      ['paid', { inputTokens: 20, cost: 0.09 }, 'provider', 0.09],
      ['unknown', { inputTokens: 20 }, 'unknown', null],
    ] as const)('records a failed reviewer with %s dollars', async (_case, usage, costSource, costUsd) => collectRows(async rows => {
      const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
      const events = new EventEmitter();
      const adapter = Object.assign(events, {
        sendMessage: async () => { events.emit('usage', usage); throw new Error('provider failed'); },
        terminate: vi.fn().mockResolvedValue(undefined),
      });
      mockCreateAdapterReturnValue(adapter);

      await expect(service.executeOneReview(makeRequest({ id: 'review-failed' }),
        'claude', 30, new AbortController().signal)).rejects.toThrow('provider failed');

      expect(rows).toEqual([expect.objectContaining({ purpose: 'cross-model-review',
        correlationId: 'review-failed', provider: 'claude', outcome: 'error', costSource, costUsd })]);
    }));

    it('records native paid usage that arrives while a reviewer is cancelled', async () => collectRows(async rows => {
      const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
      const abort = new AbortController();
      let rejectSend!: (error: Error) => void;
      const events = new EventEmitter();
      const adapter = Object.assign(events, {
        sendMessage: vi.fn(() => new Promise<never>((_resolve, reject) => { rejectSend = reject; })),
        interrupt: vi.fn(),
        terminate: vi.fn(async () => {
          events.emit('usage', { inputTokens: 15, cost: 0.08 });
          rejectSend(new Error('review cancelled by provider'));
        }),
      });
      mockCreateAdapterReturnValue(adapter);

      const pending = service.executeOneReview(makeRequest({ id: 'review-cancelled' }),
        'claude', 30, abort.signal);
      await vi.waitFor(() => expect(adapter.sendMessage).toHaveBeenCalledOnce());
      abort.abort();
      await expect(pending).rejects.toThrow('Review cancelled');
      await vi.waitFor(() => expect(rows).toHaveLength(1));

      expect(rows).toEqual([expect.objectContaining({ purpose: 'cross-model-review',
        correlationId: 'review-cancelled', provider: 'claude', outcome: 'cancelled',
        costSource: 'provider', costUsd: 0.08 })]);
    }));
  });

  it('passes a configured reviewer model override into the adapter options', async () => {
    const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
    reviewTestState.modelByProvider = { copilot: 'claude-sonnet-46' };

    let capturedModel: unknown = 'unset';
    mockCreateAdapter(({ options }) => {
      capturedModel = options.model;
      return {
        sendMessage: async () => ({
          content: JSON.stringify({
            correctness: { reasoning: 'ok', score: 4, issues: [] },
            completeness: { reasoning: 'ok', score: 4, issues: [] },
            security: { reasoning: 'ok', score: 4, issues: [] },
            consistency: { reasoning: 'ok', score: 4, issues: [] },
            overall_verdict: 'APPROVE',
            summary: 'approved',
          }),
        }),
        terminate: vi.fn().mockResolvedValue(undefined),
      };
    });

    await service.executeOneReview(makeRequest(), 'copilot', 30, new AbortController().signal);

    expect(capturedModel).toBe('claude-sonnet-46');
  });

  it('omits the model option when no override is set so the CLI auto-routes', async () => {
    const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
    // reviewTestState.modelByProvider stays {} (reset in beforeEach)

    let modelKeyPresent = true;
    mockCreateAdapter(({ options }) => {
      modelKeyPresent = 'model' in options;
      return {
        sendMessage: async () => ({
          content: JSON.stringify({
            correctness: { reasoning: 'ok', score: 4, issues: [] },
            completeness: { reasoning: 'ok', score: 4, issues: [] },
            security: { reasoning: 'ok', score: 4, issues: [] },
            consistency: { reasoning: 'ok', score: 4, issues: [] },
            overall_verdict: 'APPROVE',
            summary: 'approved',
          }),
        }),
        terminate: vi.fn().mockResolvedValue(undefined),
      };
    });

    await service.executeOneReview(makeRequest(), 'copilot', 30, new AbortController().signal);

    expect(modelKeyPresent).toBe(false);
  });

  describe('Antigravity quota-aware reviewer model routing', () => {
    const GEMINI_MODEL = 'Gemini 3.8 Flash (Medium)';
    const SONNET_MODEL = 'Claude Sonnet 5.5 (Medium)';
    const GPT_OSS_MODEL = 'GPT-OSS 120B (Medium)';
    const validReview = JSON.stringify({
      correctness: { reasoning: 'ok', score: 4, issues: [] },
      completeness: { reasoning: 'ok', score: 4, issues: [] },
      security: { reasoning: 'ok', score: 4, issues: [] },
      consistency: { reasoning: 'ok', score: 4, issues: [] },
      overall_verdict: 'APPROVE',
      summary: 'approved',
    });

    it('keeps the configured Gemini model while its quota windows have capacity', async () => {
      const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
      reviewTestState.modelByProvider = { antigravity: GEMINI_MODEL };
      reviewTestState.quotaSnapshot = makeAntigravityQuotaSnapshot(99);
      const models: unknown[] = [];
      mockCreateAdapter(({ options }) => {
        models.push(options.model);
        return {
          sendMessage: async () => ({ content: validReview }),
          terminate: vi.fn().mockResolvedValue(undefined),
        };
      });

      await service.executeOneReview(makeRequest(), 'antigravity', 30, new AbortController().signal);

      expect(models).toEqual([GEMINI_MODEL]);
    });

    it('routes an exhausted Gemini reviewer to Sonnet', async () => {
      const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
      reviewTestState.modelByProvider = { antigravity: GEMINI_MODEL };
      reviewTestState.quotaSnapshot = makeAntigravityQuotaSnapshot(100);
      const models: unknown[] = [];
      mockCreateAdapter(({ options }) => {
        models.push(options.model);
        return {
          sendMessage: async () => ({ content: validReview }),
          terminate: vi.fn().mockResolvedValue(undefined),
        };
      });

      await service.executeOneReview(makeRequest(), 'antigravity', 30, new AbortController().signal);

      expect(models).toEqual([SONNET_MODEL]);
    });

    it('keeps Gemini when the quota snapshot is stale instead of guessing', async () => {
      const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
      reviewTestState.modelByProvider = { antigravity: GEMINI_MODEL };
      reviewTestState.quotaSnapshot = makeAntigravityQuotaSnapshot(100, 0, Date.now() - 20 * 60_000);
      const models: unknown[] = [];
      mockCreateAdapter(({ options }) => {
        models.push(options.model);
        return {
          sendMessage: async () => ({ content: validReview }),
          terminate: vi.fn().mockResolvedValue(undefined),
        };
      });

      await service.executeOneReview(makeRequest(), 'antigravity', 30, new AbortController().signal);

      expect(models).toEqual([GEMINI_MODEL]);
    });

    it('falls back from malformed Sonnet output to GPT-OSS under the same review operation', async () => {
      const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
      reviewTestState.modelByProvider = { antigravity: GEMINI_MODEL };
      reviewTestState.quotaSnapshot = makeAntigravityQuotaSnapshot(100);
      const models: unknown[] = [];
      mockCreateAdapter(({ options }) => {
        models.push(options.model);
        return {
          sendMessage: options.model === SONNET_MODEL
            ? vi.fn().mockResolvedValue({ content: 'not valid json' })
            : vi.fn().mockResolvedValue({ content: validReview }),
          terminate: vi.fn().mockResolvedValue(undefined),
        };
      });

      const result = await service.executeOneReview(
        makeRequest(),
        'antigravity',
        30,
        new AbortController().signal,
      );

      expect(models).toEqual([SONNET_MODEL, GPT_OSS_MODEL]);
      expect(result).toMatchObject({ reviewerId: 'antigravity', parseSuccess: true });
    });

    it('does not try GPT-OSS after Sonnet reports exhaustion of their shared quota pool', async () => {
      const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
      reviewTestState.modelByProvider = { antigravity: GEMINI_MODEL };
      reviewTestState.quotaSnapshot = makeAntigravityQuotaSnapshot(100);
      const models: unknown[] = [];
      mockCreateAdapter(({ options }) => {
        models.push(options.model);
        return {
          sendMessage: async () => { throw new Error('Claude/GPT quota exceeded'); },
          terminate: vi.fn().mockResolvedValue(undefined),
        };
      });

      await expect(service.executeOneReview(
        makeRequest(),
        'antigravity',
        30,
        new AbortController().signal,
      )).rejects.toThrow('quota exceeded');

      expect(models).toEqual([SONNET_MODEL]);
    });
  });

  it('runs codex at low reasoning effort and forces structured depth even for tiered requests', async () => {
    const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;

    let capturedEffort: unknown = 'unset';
    let capturedPrompt = '';
    mockCreateAdapter(({ options }) => {
      capturedEffort = (options as { reasoningEffort?: unknown }).reasoningEffort;
      return {
        sendMessage: async ({ content }: { content: string }) => {
          capturedPrompt = content;
          return {
            content: JSON.stringify({
              correctness: { reasoning: 'ok', score: 4, issues: [] },
              completeness: { reasoning: 'ok', score: 4, issues: [] },
              security: { reasoning: 'ok', score: 4, issues: [] },
              consistency: { reasoning: 'ok', score: 4, issues: [] },
              overall_verdict: 'APPROVE',
              summary: 'approved',
            }),
          };
        },
        terminate: vi.fn().mockResolvedValue(undefined),
      };
    });

    const result = await service.executeOneReview(
      makeRequest({ reviewDepth: 'tiered' }),
      'codex',
      30,
      new AbortController().signal,
    );

    expect(capturedEffort).toBe('low');
    // A structured prompt asks for the 4-dimension scoring schema, not tiered traces.
    expect(capturedPrompt).not.toContain('traces');
    expect(result?.reviewType).toBe('structured');
  });

  it('gives codex reviewers a longer process deadline than the global review timeout', async () => {
    const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;

    let capturedTimeout: unknown = 0;
    mockCreateAdapter(({ options }) => {
      capturedTimeout = options.timeout;
      return {
        sendMessage: async () => ({
          content: JSON.stringify({
            correctness: { reasoning: 'ok', score: 4, issues: [] },
            completeness: { reasoning: 'ok', score: 4, issues: [] },
            security: { reasoning: 'ok', score: 4, issues: [] },
            consistency: { reasoning: 'ok', score: 4, issues: [] },
            overall_verdict: 'APPROVE',
            summary: 'approved',
          }),
        }),
        terminate: vi.fn().mockResolvedValue(undefined),
      };
    });

    await service.executeOneReview(makeRequest(), 'codex', 120, new AbortController().signal);

    expect(capturedTimeout).toBe(300_000);
  });

  describe('reviewer spawn options', () => {
    async function spawnOptionsFor(cliType: string, request: Partial<ReviewDispatchRequest> = {}): Promise<Record<string, unknown>> {
      const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
      let captured: Record<string, unknown> | undefined;
      mockCreateAdapter(({ options }) => {
        captured = options as Record<string, unknown>;
        return {
          sendMessage: async () => ({
            content: JSON.stringify({
              correctness: { reasoning: 'ok', score: 4, issues: [] },
              completeness: { reasoning: 'ok', score: 4, issues: [] },
              security: { reasoning: 'ok', score: 4, issues: [] },
              consistency: { reasoning: 'ok', score: 4, issues: [] },
              overall_verdict: 'APPROVE',
              summary: 'approved',
            }),
          }),
          terminate: vi.fn().mockResolvedValue(undefined),
        };
      });
      await service.executeOneReview(makeRequest(request), cliType, 30, new AbortController().signal);
      if (!captured) throw new Error('createAdapter was not called');
      return captured;
    }

    it('a Claude second-opinion reviewer carries readOnlyReview and the turn cap', async () => {
      const options = await spawnOptionsFor('claude');
      expect(options).toMatchObject({
        workingDirectory: '/tmp/review-context',
        yoloMode: false,
        readOnlyReview: true,
        maxTurns: CLAUDE_REVIEWER_MAX_TURNS,
        maxBudgetUsd: 1,
      });
    });

    it('a Claude reviewer may read another repository the turn changed; other reviewers already can', async () => {
      const clone = fs.mkdtempSync(path.join(os.tmpdir(), 'review-clone-'));
      try {
        fs.mkdirSync(path.join(clone, '.git'));
        const changedFiles = ['src/a.ts', path.join(clone, 'b.ts')];
        expect((await spawnOptionsFor('claude', { changedFiles }))['readOnlyReviewDirs']).toEqual([clone]);
        expect(await spawnOptionsFor('codex', { changedFiles })).not.toHaveProperty('readOnlyReviewDirs');
      } finally {
        fs.rmSync(clone, { recursive: true, force: true });
      }
    });

    it('a non-Claude reviewer gets neither readOnlyReview nor the Claude turn cap', async () => {
      const options = await spawnOptionsFor('codex');
      expect(options['yoloMode']).toBe(false);
      expect(options).not.toHaveProperty('readOnlyReview');
      expect(options).not.toHaveProperty('maxTurns');
      expect(options).not.toHaveProperty('maxBudgetUsd');
    });
  });

  describe('reviewer timeout floor', () => {
    async function timeoutFor(cliType: string, timeoutSeconds: number): Promise<number> {
      const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
      let capturedTimeout = 0;
      mockCreateAdapter(({ options }) => {
        capturedTimeout = options.timeout ?? 0;
        return {
          sendMessage: async () => ({
            content: JSON.stringify({
              correctness: { reasoning: 'ok', score: 4, issues: [] },
              completeness: { reasoning: 'ok', score: 4, issues: [] },
              security: { reasoning: 'ok', score: 4, issues: [] },
              consistency: { reasoning: 'ok', score: 4, issues: [] },
              overall_verdict: 'APPROVE',
              summary: 'approved',
            }),
          }),
          terminate: vi.fn().mockResolvedValue(undefined),
        };
      });
      await service.executeOneReview(makeRequest(), cliType, timeoutSeconds, new AbortController().signal);
      return capturedTimeout;
    }

    it.each([
      ['antigravity', 120, 300_000],
      ['antigravity', 420, 420_000],
      ['codex', 120, 300_000],
      ['copilot', 120, 120_000],
    ] as const)('resolves the effective timeout for %s at %dsec configured to %dms', async (cliType, seconds, expected) => {
      await expect(timeoutFor(cliType, seconds)).resolves.toBe(expected);
    });
  });

  it('keeps full tiered depth and default effort for non-codex reviewers', async () => {
    const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;

    let effortKeyPresent = true;
    mockCreateAdapter(({ options }) => {
      effortKeyPresent = 'reasoningEffort' in options;
      return {
        sendMessage: async () => ({
          content: JSON.stringify({
            scores: {
              correctness: { reasoning: 'ok', score: 4, issues: [] },
              completeness: { reasoning: 'ok', score: 4, issues: [] },
              security: { reasoning: 'ok', score: 4, issues: [] },
              consistency: { reasoning: 'ok', score: 4, issues: [] },
            },
            overall_verdict: 'APPROVE',
            summary: 'approved',
          }),
        }),
        terminate: vi.fn().mockResolvedValue(undefined),
      };
    });

    const result = await service.executeOneReview(
      makeRequest({ reviewDepth: 'tiered' }),
      'copilot',
      30,
      new AbortController().signal,
    );

    expect(effortKeyPresent).toBe(false);
    expect(result?.reviewType).toBe('tiered');
  });

  describe('format-repair retry and shared operation deadline', () => {
    it('retries once with a format-repair prompt and accepts a valid repaired response', async () => {
      const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
      const sendMessage = vi.fn()
        .mockResolvedValueOnce({ content: 'not valid json' })
        .mockResolvedValueOnce({
          content: JSON.stringify({
            correctness: { reasoning: 'ok', score: 4, issues: [] },
            completeness: { reasoning: 'ok', score: 4, issues: [] },
            security: { reasoning: 'ok', score: 4, issues: [] },
            consistency: { reasoning: 'ok', score: 4, issues: [] },
            overall_verdict: 'APPROVE',
            summary: 'approved after reformat',
          }),
        });
      mockCreateAdapter(() => ({
        sendMessage,
        terminate: vi.fn().mockResolvedValue(undefined),
      }));

      const result = await service.executeOneReview(makeRequest(), 'antigravity', 30, new AbortController().signal);

      expect(sendMessage).toHaveBeenCalledTimes(2);
      expect(sendMessage.mock.calls[1]?.[0].content).toContain('reformat');
      expect(result).toMatchObject({ reviewerId: 'antigravity', parseSuccess: true });
    });

    it('asks for the review again when the first reply is blank, since a reviewer told to reformat nothing invents a review', async () => {
      const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
      const ok = { reasoning: 'ok', score: 4, issues: [] };
      const sendMessage = vi.fn()
        .mockResolvedValueOnce({ content: ' \n' })
        .mockResolvedValueOnce({ content: JSON.stringify({ correctness: ok, completeness: ok, security: ok, consistency: ok,
          overall_verdict: 'APPROVE', summary: 'approved on the second ask' }) });
      mockCreateAdapter(() => ({ sendMessage, terminate: vi.fn().mockResolvedValue(undefined) }));

      const result = await service.executeOneReview(makeRequest(), 'antigravity', 30, new AbortController().signal);

      expect(sendMessage).toHaveBeenCalledTimes(2);
      expect(sendMessage.mock.calls[1]?.[0].content).toBe(buildReviewReaskPrompt(sendMessage.mock.calls[0]?.[0].content));
      expect(sendMessage.mock.calls[1]?.[0].content).not.toContain('reformat');
      expect(result).toMatchObject({ reviewerId: 'antigravity', summary: 'approved on the second ask' });
    });

    it('returns null when the reply is blank both times', async () => {
      const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
      const sendMessage = vi.fn().mockResolvedValue({ content: '' });
      mockCreateAdapter(() => ({ sendMessage, terminate: vi.fn().mockResolvedValue(undefined) }));

      const result = await service.executeOneReview(makeRequest(), 'antigravity', 30, new AbortController().signal);

      expect(result).toBeNull();
      expect(sendMessage).toHaveBeenCalledTimes(2);
    });

    it('returns null when both the initial and the repaired responses fail validation', async () => {
      const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
      const sendMessage = vi.fn().mockResolvedValue({ content: 'still not valid json' });
      mockCreateAdapter(() => ({
        sendMessage,
        terminate: vi.fn().mockResolvedValue(undefined),
      }));

      const result = await service.executeOneReview(makeRequest(), 'antigravity', 30, new AbortController().signal);

      expect(result).toBeNull();
      expect(sendMessage).toHaveBeenCalledTimes(2);
    });

    it('does not attempt a repair when the reviewer plainly refuses', async () => {
      const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
      const sendMessage = vi.fn().mockResolvedValue({ content: 'I cannot fulfill this request.' });
      mockCreateAdapter(() => ({
        sendMessage,
        terminate: vi.fn().mockResolvedValue(undefined),
      }));

      const result = await service.executeOneReview(makeRequest(), 'antigravity', 30, new AbortController().signal);

      expect(result).toBeNull();
      expect(sendMessage).toHaveBeenCalledTimes(1);
    });

    it('force-terminates the adapter via a single operation deadline when the reviewer hangs', async () => {
      vi.useFakeTimers();
      try {
        const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
        const interrupt = vi.fn(() => ({ status: 'accepted' as const }));
        const terminate = vi.fn(async () => undefined);
        const sendMessage = vi.fn(() => new Promise<never>(() => {}));
        mockCreateAdapterReturnValue({ sendMessage, interrupt, terminate });

        const pending = service.executeOneReview(makeRequest(), 'copilot', 5, new AbortController().signal);
        const assertion = expect(pending).rejects.toThrow();
        await vi.advanceTimersByTimeAsync(5000);
        await assertion;

        expect(interrupt).toHaveBeenCalledOnce();
        expect(terminate).toHaveBeenCalledWith(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('shares one deadline across the initial and repair sends instead of resetting it', async () => {
      vi.useFakeTimers();
      try {
        const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
        const interrupt = vi.fn(() => ({ status: 'accepted' as const }));
        const terminate = vi.fn(async () => undefined);
        const sendMessage = vi.fn()
          .mockResolvedValueOnce({ content: 'not valid json' })
          .mockImplementationOnce(() => new Promise<never>(() => {}));
        mockCreateAdapterReturnValue({ sendMessage, interrupt, terminate });

        const pending = service.executeOneReview(makeRequest(), 'copilot', 5, new AbortController().signal);
        const assertion = expect(pending).rejects.toThrow();
        await vi.advanceTimersByTimeAsync(5000);
        await assertion;

        expect(sendMessage).toHaveBeenCalledTimes(2);
        expect(interrupt).toHaveBeenCalledOnce();
      } finally {
        vi.useRealTimers();
      }
    });

    it('still reports "Review cancelled" immediately for an upstream abort, not a deadline error', async () => {
      const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
      const abort = new AbortController();
      const sendMessage = vi.fn(() => new Promise<never>(() => {}));
      const interrupt = vi.fn(() => ({ status: 'accepted' as const }));
      const terminate = vi.fn(async () => undefined);
      mockCreateAdapterReturnValue({ sendMessage, interrupt, terminate });

      const pending = service.executeOneReview(makeRequest(), 'copilot', 300, abort.signal);
      await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
      abort.abort();

      await expect(pending).rejects.toThrow('Review cancelled');
    });
  });

  describe('onInstanceIdle working-directory safety', () => {
    function makeWorkingAdapter(): { sendMessage: () => Promise<{ content: string }>; terminate: () => Promise<void> } {
      return {
        sendMessage: async () => ({
          content: JSON.stringify({
            correctness: { reasoning: 'ok', score: 4, issues: [] },
            completeness: { reasoning: 'ok', score: 4, issues: [] },
            security: { reasoning: 'ok', score: 4, issues: [] },
            consistency: { reasoning: 'ok', score: 4, issues: [] },
            overall_verdict: 'APPROVE',
            summary: 'approved',
          }),
        }),
        terminate: vi.fn().mockResolvedValue(undefined),
      };
    }

    it('skips in-session reviews for remote instances and creates no adapter', async () => {
      const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
      service.setInstanceManager(makeInstanceManager({
        displayName: 'Remote instance',
        workingDirectory: 'C:\\Users\\shutu\\Documents\\Work',
        outputBuffer: [],
        executionLocation: { type: 'remote', nodeId: 'node-1' },
      }) as never);

      const started = vi.fn();
      const allUnavailable = vi.fn();
      service.on('review:started', started);
      service.on('review:all-unavailable', allUnavailable);
      service.bufferMessage('inst-remote', 'assistant', REVIEWABLE_CONTENT);

      await service.onInstanceIdle('inst-remote');

      expect(started).not.toHaveBeenCalled();
      expect(allUnavailable).not.toHaveBeenCalled();
      expect(getProviderRuntimeService().createAdapter).not.toHaveBeenCalled();
    });

    it('falls back to process.cwd() when the working directory does not exist locally', async () => {
      const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
      mockCreateAdapter(() => makeWorkingAdapter());
      service.setInstanceManager(makeInstanceManager({
        displayName: 'Local instance',
        workingDirectory: '/definitely/not/a/real/dir',
        outputBuffer: [],
        executionLocation: { type: 'local' },
      }) as never);

      const started = vi.fn();
      service.on('review:started', started);
      service.bufferMessage('inst-local-bad-dir', 'assistant', REVIEWABLE_CONTENT);

      await service.onInstanceIdle('inst-local-bad-dir');

      expect(started).toHaveBeenCalledTimes(1);
      const { reviewId } = started.mock.calls[0][0] as { reviewId: string };
      expect(service.getReviewContext(reviewId)?.workingDirectory).toBe(process.cwd());
    });

    it('treats a legacy instance without executionLocation as local and proceeds', async () => {
      const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
      mockCreateAdapter(() => makeWorkingAdapter());
      service.setInstanceManager(makeInstanceManager({
        displayName: 'Legacy instance',
        workingDirectory: process.cwd(),
        outputBuffer: [],
      }) as never);

      const started = vi.fn();
      service.on('review:started', started);
      service.bufferMessage('inst-legacy', 'assistant', REVIEWABLE_CONTENT);

      await service.onInstanceIdle('inst-legacy');

      expect(started).toHaveBeenCalledTimes(1);
      const { reviewId } = started.mock.calls[0][0] as { reviewId: string };
      expect(service.getReviewContext(reviewId)?.workingDirectory).toBe(process.cwd());
    });
  });

  it('sends concerns to the reviewed session, reviews the fix it makes, and stops when a reply changes no files', async () => {
    const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
    const ok = { reasoning: 'ok', score: 4, issues: [] };
    let note = 'Retry counter never resets';
    mockCreateAdapter(() => ({
      sendMessage: async () => ({ content: JSON.stringify({
        correctness: { reasoning: 'bug', score: 2, issues: [note] }, completeness: ok, security: ok, consistency: ok,
        overall_verdict: 'CONCERNS', summary: 'One bug',
      }) }),
      terminate: vi.fn().mockResolvedValue(undefined),
    }));
    const instance = { id: 'main', displayName: 'Main chat', parentId: null, launchMode: 'orchestrated', provider: 'claude', sessionId: 'session',
      adapterGeneration: 1, status: 'idle', requestCount: 1, workingDirectory: process.cwd(), executionLocation: { type: 'local' },
      outputBuffer: [{ id: 'user-1', timestamp: 1, type: 'user', content: 'Add a retry counter' }] } as unknown as Instance;
    const turn = { seq: 1, changedPaths: ['src/a.ts'], editedPaths: [] as string[], outsideCodePaths: [] as string[], namedPaths: [] as string[] };
    service.setInstanceManager({ getInstance: (id: string) => (id === 'main' ? instance : undefined), getTurnFileChanges: () => turn } as never);
    const events = new EventEmitter();
    // What the instance manager does with an automatic Harness message: announce it, then record it as a system message.
    const sendInput = vi.fn<InstanceAnnounceThenHaltContinuationHost['sendInput']>(async (_id, prompt, _attachments, options) => {
      events.emit('instance:input-started', { instanceId: 'main', autoContinuation: options?.autoContinuation === true });
      options?.beforeProviderDispatch?.();
      instance.requestCount += 1;
      instance.outputBuffer.push({ id: `harness-${instance.requestCount}`, timestamp: Date.now(), type: 'system', content: prompt,
        metadata: { internalInput: { actor: 'harness', source: 'second-opinion-follow-up' } } });
    });
    const detachStaleness = attachReviewStalenessAbort(events, service);
    const host: InstanceAnnounceThenHaltContinuationHost = { on: events.on.bind(events), off: events.off.bind(events),
      getInstance: (id) => (id === 'main' ? instance : undefined), waitForInstanceSettled: async () => instance, sendInput };
    const dispatch = new InstanceContinuationDispatch(new InstanceAsyncWorkRegistry(), host);
    const followUp = new InstanceSecondOpinionFollowUp(host, dispatch,
      createSecondOpinionFollowUpExternals(service as unknown as CrossModelReviewService, () => true,
        { isParked: () => false, accountMoveSettled: () => null }));
    const started = vi.fn<(event: { instanceId: string; reviewId: string }) => void>();
    const sent = vi.fn<(event: { instanceId: string; reviewId: string }) => void>();
    service.on('review:started', started);
    service.on('review:follow-up-sent', sent);
    // Each agent turn ends well after the last second opinion started, as it does in use.
    const realNow = Date.now.bind(Date);
    let later = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + later);
    const agentTurnEnds = async (changedPaths: string[]): Promise<void> => {
      later += 60_000;
      turn.seq += 1;
      turn.changedPaths = changedPaths;
      service.bufferMessage('main', 'assistant', REVIEWABLE_CONTENT);
      await service.onInstanceIdle('main');
    };
    dispatch.start();
    followUp.start();
    try {
      await agentTurnEnds(['src/a.ts']);
      await vi.waitFor(() => expect(sent).toHaveBeenCalledOnce());
      expect(sent).toHaveBeenLastCalledWith({ instanceId: 'main', reviewId: started.mock.calls[0][0].reviewId });
      expect(sendInput.mock.calls[0][1]).toContain('- Retry counter never resets');
      expect(sendInput.mock.calls[0][3]).toMatchObject({ internalSource: 'second-opinion-follow-up', autoContinuation: true });

      // The automatic message is not a person's turn, so the agent's fix gets its own second opinion.
      // The reviewer cites its evidence in the form the completion gate reads; the agent gets it in words.
      note = 'Counter is not reset after a success\n#EVIDENCE#\n{"file": "src/a.ts", "lines": [4, 4], "quote": "count += 1"}';
      await agentTurnEnds(['src/a.ts']);
      await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(2));
      expect(started).toHaveBeenCalledTimes(2);
      expect(started.mock.calls[1][0].reviewId).not.toBe(started.mock.calls[0][0].reviewId);
      expect(sent).toHaveBeenLastCalledWith({ instanceId: 'main', reviewId: started.mock.calls[1][0].reviewId });
      expect(sendInput.mock.calls[1][1]).toContain('- Counter is not reset after a success\n  Quoted from src/a.ts, line 4: "count += 1"\n</second_opinion>');
      expect(sendInput.mock.calls[1][1]).not.toContain('#EVIDENCE#');

      // A reply that changes no files gets no second opinion, which is what ends the chain.
      await agentTurnEnds([]);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(started).toHaveBeenCalledTimes(2);
      expect(sendInput).toHaveBeenCalledTimes(2);
    } finally {
      clock.mockRestore();
      detachStaleness();
      followUp.stop();
      dispatch.stop();
    }
  });

  it('emits all-unavailable when every reviewer response is unusable', async () => {
    const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
    const allUnavailable = vi.fn();
    const result = vi.fn();
    service.on('review:all-unavailable', allUnavailable);
    service.on('review:result', result);

    mockCreateAdapter(() => ({
      sendMessage: async () => ({ content: 'not valid json' }),
    }));

    await service.executeReviews(makeRequest({
      id: 'review-2',
      instanceId: 'inst-2',
      timestamp: 123,
    }), [{ provider: 'antigravity', rationale: 'unchanged' }], 30);

    expect(allUnavailable).toHaveBeenCalledWith({
      instanceId: 'inst-2',
      reviewId: 'review-2',
      reviewStartedAt: 123,
    });
    expect(result).not.toHaveBeenCalled();
  });

  it('discards a completed review when a newer user turn supersedes its source turn', async () => {
    const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
    const instance = {
      outputBuffer: [
        { id: 'user-1', timestamp: 1, type: 'user', content: 'Original task' },
      ],
    };
    service.setInstanceManager(makeInstanceManager(instance) as never);
    vi.spyOn(service, 'collectSuccessfulReviews').mockImplementation(async () => {
      instance.outputBuffer.push({
        id: 'user-2',
        timestamp: 2,
        type: 'user',
        content: 'Newer task',
      });
      return [makeReview()];
    });
    const result = vi.fn();
    const allUnavailable = vi.fn();
    const discarded = vi.fn();
    service.on('review:result', result);
    service.on('review:all-unavailable', allUnavailable);
    service.on('review:discarded', discarded);

    await service.executeReviews(makeRequest({
      sourceUserMessageId: 'user-1',
      sourceUserMessageTimestamp: 1,
      timestamp: 123,
    }), [{ provider: 'antigravity', rationale: 'unchanged' }], 30);

    expect(result).not.toHaveBeenCalled();
    expect(allUnavailable).not.toHaveBeenCalled();
    expect(discarded).toHaveBeenCalledWith({
      instanceId: 'inst-1',
      reviewId: 'review-1',
      reviewStartedAt: 123,
      reason: 'superseded',
    });
    expect(service.getReviewHistory('inst-1')).toEqual([]);
  });

  it('runs a local concern when zero remote reviewers are available without giving it blocking authority', async () => {
    const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
    const selectorId = 'lm://this-device/ollama/ollama/qwen';
    reviewTestState.localEnabled = true;
    reviewTestState.localSelectorId = '';
    reviewTestState.qualityModel = 'qwen';
    const localReview = makeReview({
      reviewerId: 'local:qwen',
      source: 'local',
      overallVerdict: 'REJECT',
      criticalIssues: ['Local concern'],
    });
    service.setLocalReviewDependenciesForTesting(
      { review: vi.fn().mockResolvedValue({ status: 'used', review: localReview, evidencePaths: ['src/a.ts'] }) },
      { list: () => [{
        selectorId,
        source: 'this-device',
        endpointProvider: 'ollama',
        endpointId: 'ollama',
        modelId: 'qwen',
        displayName: 'Qwen',
        healthy: true,
        loaded: true,
        capabilities: { streaming: true, multiTurn: true, toolUse: 'verified', vision: 'unknown' },
        discoveredAt: 1,
      }] },
    );
    const result = new Promise<AggregatedReview>((resolve) => {
      service.once('review:result', resolve as never);
    });

    await service.executeReviews(makeRequest({ timestamp: 123 }), [], 30);

    await expect(result).resolves.toMatchObject({
      reviews: [{ reviewerId: 'local:qwen', source: 'local' }],
      localReviewer: { status: 'used', selectorId, model: 'qwen' },
      hasDisagreement: false,
    });
  });

  it('emits a visible empty result when the local reviewer failed and no remote reviewer succeeds', async () => {
    const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
    reviewTestState.localEnabled = true;
    reviewTestState.localSelectorId = 'lm://this-device/ollama/ollama/qwen';
    const localReviewer = { review: vi.fn().mockResolvedValue({ status: 'failed', reason: 'endpoint stopped' }) };
    service.setLocalReviewDependenciesForTesting(localReviewer, { list: () => [{
      selectorId: reviewTestState.localSelectorId,
      source: 'this-device',
      endpointProvider: 'ollama',
      endpointId: 'ollama',
      modelId: 'qwen',
      displayName: 'Qwen',
      healthy: true,
      loaded: true,
      capabilities: { streaming: true, multiTurn: true, toolUse: 'verified', vision: 'unknown' },
      discoveredAt: 1,
    }] });
    const allUnavailable = vi.fn();
    service.on('review:all-unavailable', allUnavailable);
    const result = new Promise<AggregatedReview>((resolve) => service.once('review:result', resolve as never));

    await service.executeReviews(makeRequest(), [], 30);

    await expect(result).resolves.toMatchObject({
      reviews: [],
      localReviewer: { status: 'failed', reason: expect.stringContaining('endpoint stopped') },
      hasDisagreement: false,
    });
    expect(allUnavailable).not.toHaveBeenCalled();
  });

  it('routes to all-unavailable (no empty panel) when the local reviewer is skipped and no remote reviewer succeeds', async () => {
    const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
    reviewTestState.localEnabled = true;
    service.setLocalReviewDependenciesForTesting({ review: vi.fn() }, { list: () => [] });
    const allUnavailable = vi.fn();
    service.on('review:all-unavailable', allUnavailable);
    const result = vi.fn();
    service.on('review:result', result);

    await service.executeReviews(makeRequest({ timestamp: 123 }), [], 30);

    expect(allUnavailable).toHaveBeenCalledWith({
      instanceId: 'inst-1',
      reviewId: 'review-1',
      reviewStartedAt: 123,
    });
    expect(result).not.toHaveBeenCalled();
  });

  it('skips the same local selector as the builder while preserving a remote success', async () => {
    const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
    const selectorId = 'lm://this-device/ollama/ollama/qwen';
    reviewTestState.localEnabled = true;
    reviewTestState.localSelectorId = selectorId;
    const localReviewer = { review: vi.fn() };
    service.setLocalReviewDependenciesForTesting(localReviewer, { list: () => [{
      selectorId,
      source: 'this-device',
      endpointProvider: 'ollama',
      endpointId: 'ollama',
      modelId: 'qwen',
      displayName: 'Qwen',
      healthy: true,
      loaded: true,
      capabilities: { streaming: true, multiTurn: true, toolUse: 'verified', vision: 'unknown' },
      discoveredAt: 1,
    }] });
    vi.spyOn(service, 'collectSuccessfulReviews').mockResolvedValue([makeReview({ reviewerId: 'codex' })]);
    const result = new Promise<AggregatedReview>((resolve) => {
      service.once('review:result', resolve as never);
    });

    await service.executeReviews(makeRequest({
      builderModelRuntimeTarget: {
        kind: 'local-model',
        selectorId,
        source: 'this-device',
        endpointProvider: 'ollama',
        endpointId: 'ollama',
        modelId: 'qwen',
      },
    }), [{ provider: 'codex', rationale: 'unchanged' }], 30);

    expect(localReviewer.review).not.toHaveBeenCalled();
    await expect(result).resolves.toMatchObject({
      reviews: [{ reviewerId: 'codex' }],
      localReviewer: { status: 'skipped', reason: expect.stringContaining('builder') },
    });
  });
  describe('deliberate automatic and manual triggers', () => {
    function setup(fields: Record<string, unknown> = {}, changes = ['src/a.ts']) {
      const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
      const manager = makeInstanceManager({ provider: 'claude', workingDirectory: process.cwd(),
        outputBuffer: [{ type: 'assistant', content: 'Saved the requested change.' }], ...fields });
      const turn = { seq: 1, changedPaths: changes, editedPaths: [] as string[], outsideCodePaths: [] as string[], namedPaths: [] as string[] };
      manager.getTurnFileChanges = () => turn;
      service.setInstanceManager(manager as never);
      const execute = vi.spyOn(service, 'executeReviews').mockResolvedValue(undefined);
      return { service, turn, execute };
    }
    it.each([REVIEWABLE_CONTENT, '1. one\n2. two\n3. three\n4. four\n5. five'])('does not review text without file changes: %s', async content => {
      const { service, execute } = setup({}, []);
      service.bufferMessage('main', 'assistant', content);
      await service.onInstanceIdle('main');
      expect(execute).not.toHaveBeenCalled();
    });
    it('reviews a plain reply after a file change once, with its paths and sequence', async () => {
      const { service, execute, turn } = setup();
      service.bufferMessage('main', 'assistant', 'Saved the requested change.');
      await service.onInstanceIdle('main');
      expect(execute).toHaveBeenCalledOnce();
      expect(execute.mock.calls[0][0]).toMatchObject({ changedFiles: ['src/a.ts'], turnSeq: 1, trigger: 'automatic', classification: { type: 'code' } });
      service.bufferMessage('main', 'assistant', REVIEWABLE_CONTENT);
      await service.onInstanceIdle('main');
      turn.seq++;
      turn.changedPaths = [];
      await service.onInstanceIdle('main');
      expect(execute).toHaveBeenCalledOnce();
    });
    describe('with a protected work folder on this computer', () => {
      let protectedFolder: string;
      let classify: MockInstance;
      beforeEach(() => {
        protectedFolder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'review-employer-')));
        classify = vi.spyOn(getCopilotAccountRoutingService(), 'classifyWorkspaceScope').mockImplementation(folder => folder?.startsWith(protectedFolder)
          ? { kind: 'protected', profileId: 'work', profileLabel: 'Work', accountKind: 'enterprise', automationPolicy: 'allow-routed' } : { kind: 'none' });
      });
      afterEach(() => { classify.mockRestore(); fs.rmSync(protectedFolder, { recursive: true, force: true }); });

      it('starts no automatic review of a turn that changed it, even as the last of sixty files, and uses no allowance', async () => {
        const { service, execute, turn } = setup();
        turn.editedPaths = [...Array.from({ length: 60 }, (_, i) => `src/${i}.ts`), path.join(protectedFolder, 'plan.md')];
        service.bufferMessage('main', 'assistant', 'Saved the requested change.');
        await service.onInstanceIdle('main');
        expect(execute).not.toHaveBeenCalled();
        expect(service.getStatus().dailyUsage?.used ?? 0).toBe(0);
      });

      const user = (id: string) => ({ id, type: 'user', content: 'Do it', timestamp: 1 });
      const reply = (id: string) => ({ id, type: 'assistant', content: 'Employer code changed.', timestamp: 2 });
      const tool = (input: unknown) => ({ id: 'tool', type: 'tool_use', content: 'Using tool', metadata: { name: 'Bash', input } });

      it.each([
        ['a shell command', () => ({ command: `sed -i '' s/a/b/ ${protectedFolder}/src/b.ts` })],
        ['a shell command that moves there first', () => ({ command: `cd "${protectedFolder}" && sed -i s/a/b/ b.ts` })],
        ['an edit by a provider whose outside edits are not recorded', () => ({ target_file: path.join(protectedFolder, 'b.ts') })],
        ['a many-file edit', () => ({ changes: [{ path: 'src/a.ts' }, { path: path.join(protectedFolder, 'b.ts') }] })],
        ['a relative path', () => ({ command: `cat ${path.relative(process.cwd(), protectedFolder)}/b.ts` })],
      ])('starts no review, automatic or asked for, of a reply whose turn reached it through %s', async (_label, input) => {
        const { service, execute } = setup({ outputBuffer: [user('u1'), tool(input()), reply('r1')] });
        service.bufferMessage('main', 'assistant', 'Employer code changed.', 'claude', '', 'r1');
        await service.onInstanceIdle('main');
        await expect(service.requestReview('main')).resolves.toEqual({ status: 'no-reviewers' });
        expect(execute).not.toHaveBeenCalled();
      });

      it('starts no second opinion on an earlier turn\'s reply, after a later turn that wrote nothing', async () => {
        const { service, execute } = setup({ outputBuffer: [user('u1'), tool({ file_path: path.join(protectedFolder, 'b.ts') }), reply('r1'), user('u2'), tool({ file_path: 'src/a.ts' })] });
        await expect(service.requestReview('main')).resolves.toEqual({ status: 'no-reviewers' });
        expect(execute).not.toHaveBeenCalled();
      });

      it('reviews a later turn as usual', async () => {
        const { service, execute } = setup({ outputBuffer: [user('u1'), tool({ file_path: path.join(protectedFolder, 'b.ts') }), reply('r1'),
          user('u2'), tool({ command: 'npm test && cat src/main/index.ts ../ /tmp https://example.com/a/b' }), reply('r2')] });
        await expect(service.requestReview('main')).resolves.toMatchObject({ status: 'started' });
        expect(execute).toHaveBeenCalledOnce();
      });

      it('never sends a reply left unreviewed from an earlier turn along with the next turn\'s', async () => {
        const { service, execute } = setup();
        service.bufferMessage('main', 'assistant', 'Employer code changed.', 'claude', '', 'r1');
        service.abortSupersededReviews('main', true);
        service.bufferMessage('main', 'assistant', 'My own code changed.', 'claude', '', 'r2');
        await service.onInstanceIdle('main');
        expect(execute).toHaveBeenCalledOnce();
        expect(execute.mock.calls[0][0].content).toBe('My own code changed.');
      });
    });
    describe('edits left unreviewed by a message sent straight after them (LT-1565)', () => {
      const chat = 'main';
      let project: string;
      let elsewhere: string;
      let classify: MockInstance;
      let state: InstanceStateManager;
      beforeEach(() => {
        state = new InstanceStateManager();
        project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'review-missed-')));
        elsewhere = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'review-employer-')));
        classify = vi.spyOn(getCopilotAccountRoutingService(), 'classifyWorkspaceScope').mockImplementation(folder => folder?.startsWith(elsewhere)
          ? { kind: 'protected', profileId: 'work', profileLabel: 'Work', accountKind: 'enterprise', automationPolicy: 'allow-routed' } : { kind: 'none' });
      });
      afterEach(() => {
        vi.useRealTimers(); classify.mockRestore(); state.destroy();
        for (const folder of [project, elsewhere]) fs.rmSync(folder, { recursive: true, force: true });
      });

      function conversation() {
        vi.useFakeTimers({ toFake: ['Date'] });
        const service = CrossModelReviewService.getInstance() as unknown as TestReviewService;
        const instance = { id: chat, status: 'idle', provider: 'claude', workingDirectory: project, outputBuffer: [] as unknown[] };
        state.setInstance(instance as unknown as Instance);
        state.setDiffTracker(chat, new SessionDiffTracker(project));
        const tracker = () => state.getDiffTracker(chat)!;
        const manager = { getInstance: (id: string) => state.getInstance(id),
          getTurnFileChanges: (_id: string, since?: number) => state.getDiffTracker(chat)?.getTurnChanges(since)
            ?? { seq: 0, changedPaths: [], editedPaths: [], outsideCodePaths: [], namedPaths: [] } };
        service.setInstanceManager(manager as never);
        const sent: { request: ReviewDispatchRequest; finish: (reviews?: ReviewResult[]) => void }[] = [];
        vi.spyOn(service, 'collectSuccessfulReviews').mockImplementation((request, _checkers, _timeout, signal) => new Promise(resolve => {
          sent.push({ request, finish: (reviews = [makeReview({ reviewerId: 'codex' })]) => resolve(reviews) });
          signal.addEventListener('abort', () => resolve([]), { once: true });
        }));
        let turn = 0;
        return {
          service, instance, tracker, sent,
          say: () => {
            turn++;
            service.abortSupersededReviews(chat, true);
            instance.outputBuffer.push({ id: `u${turn}`, type: 'user', content: `Request ${turn}`, timestamp: turn });
          },
          /** What the agent does in the turn: the files it edits, and anything else its tools name. */
          work: (files: string[], named?: string, how: 'finished' | 'stopped' | 'steered' = 'finished') => {
            for (const file of files) tracker().captureBaseline(file, { editIntent: true });
            if (named) instance.outputBuffer.push({ id: `t${turn}`, type: 'tool_use', content: 'Using tool', metadata: { name: 'Read', input: { file_path: named } } });
            instance.outputBuffer.push({ id: `r${turn}`, type: 'assistant', content: `Reply ${turn}`, timestamp: turn });
            service.bufferMessage(chat, 'assistant', `Reply ${turn}`, 'claude', '', `r${turn}`);
            if (how === 'finished') tracker().computeDiff(instance.outputBuffer as never);
            state.queueUpdate(chat, how === 'steered' ? 'busy' : 'idle');
          },
          sleep: () => state.deleteDiffTracker(chat),
          wake: () => state.setDiffTracker(chat, new SessionDiffTracker(project)),
          idle: async () => {
            await service.onInstanceIdle(chat);
            await new Promise(resolve => setTimeout(resolve, 0));
          },
          later: () => vi.setSystemTime(Date.now() + 60_000),
          reviewed: () => sent.map(({ request }) => request.changedFiles),
        };
      }

      it('reviews them with the next turn\'s, without sending the earlier reply', async () => {
        const c = conversation();
        c.say(); c.work(['a.ts']);
        c.say(); c.work(['b.ts']); await c.idle();
        expect(c.reviewed()).toEqual([['b.ts', 'a.ts']]);
        expect(c.sent[0].request.content).toBe('Reply 2');
      });

      it('reviews them after the next turn even when that one changes nothing, once', async () => {
        const c = conversation();
        c.say(); c.work(['a.ts']);
        c.say(); c.work([]); await c.idle(); await c.idle();
        expect(c.reviewed()).toEqual([['a.ts']]);
        c.sent[0].finish(); c.later(); await c.idle();
        c.say(); c.work([]); await c.idle();
        c.say(); c.work(['b.ts']); await c.idle();
        expect(c.reviewed()).toEqual([['a.ts'], ['b.ts']]);
      });

      it('adds the files of a review a new message cancelled to the next one, and starts none for them alone', async () => {
        const c = conversation();
        c.say(); c.work(['a.ts']); await c.idle(); c.later();
        c.say(); c.work([]); await c.idle(); c.later();
        expect(c.reviewed()).toEqual([['a.ts']]);
        c.say(); c.work(['b.ts']); await c.idle(); c.later();
        c.say(); c.work(['c.ts']); await c.idle();
        expect(c.reviewed()).toEqual([['a.ts'], ['b.ts', 'a.ts'], ['c.ts', 'a.ts', 'b.ts']]);
      });

      it('adds the files of a review no reviewer answered to the next one', async () => {
        const c = conversation();
        c.say(); c.work(['a.ts']); await c.idle(); c.sent[0].finish([]); await c.idle(); c.later();
        c.say(); c.work(['b.ts']); await c.idle();
        expect(c.reviewed()).toEqual([['a.ts'], ['b.ts', 'a.ts']]);
      });

      it('reviews them later when a message overtakes the review before it starts, or it comes too soon after the last', async () => {
        const c = conversation();
        c.say(); c.work(['a.ts']);
        const refresh = vi.spyOn(c.service, 'refreshAvailability').mockImplementationOnce(async () => { c.say(); });
        await c.idle();
        expect(refresh).toHaveBeenCalledOnce();
        expect(c.sent).toHaveLength(0);
        c.work([]); await c.idle(); c.sent[0].finish(); await c.idle();
        c.say(); c.work(['b.ts']); await c.idle();
        expect(c.reviewed()).toEqual([['a.ts']]);
        c.later(); c.say(); c.work([]); await c.idle();
        expect(c.reviewed()).toEqual([['a.ts'], ['b.ts']]);
      });

      it('keeps them while the chat sleeps', async () => {
        const c = conversation();
        c.say(); c.work(['a.ts']); await c.idle(); c.later();
        c.say(); c.work([]); await c.idle();
        c.sleep(); c.wake();
        c.say(); c.work(['b.ts']); await c.idle();
        expect(c.reviewed()).toEqual([['a.ts'], ['b.ts', 'a.ts']]);
      });

      it('leaves out edits made while second opinions were off', async () => {
        const c = conversation();
        reviewTestState.enabled = false;
        c.say(); c.work(['a.ts']); await c.idle();
        reviewTestState.enabled = true;
        c.say(); c.work(['b.ts']); await c.idle();
        expect(c.reviewed()).toEqual([['b.ts']]);
      });

      it('sends none of them to general reviewers when their turn read a protected work folder, and reviews the turn after as usual', async () => {
        const c = conversation();
        c.say(); c.work(['a.ts'], path.join(elsewhere, 'secret.ts'));
        c.say(); c.work(['b.ts']); await c.idle();
        expect(c.sent).toHaveLength(0);
        c.say(); c.work(['c.ts']); await c.idle();
        expect(c.reviewed()).toEqual([['c.ts']]);
      });

      it.each(['trimmed its messages', 'slept and lost their details'])('still knows what they read once the chat has %s', async how => {
        const c = conversation();
        c.say(); c.work(['a.ts'], path.join(elsewhere, 'secret.ts'));
        if (how.startsWith('trimmed')) c.instance.outputBuffer.splice(0, 2);
        else { c.sleep(); c.instance.outputBuffer = c.instance.outputBuffer.map(message => ({ ...message as object, metadata: undefined })); c.wake(); }
        c.say(); c.work(['b.ts']); await c.idle();
        expect(c.sent).toHaveLength(0);
      });

      it.each(['finished', 'stopped'] as const)('does not hold back a turn because the %s one before it, which changed nothing, read a protected work folder', async how => {
        const c = conversation();
        c.say(); c.work([]); await c.idle();
        c.say(); c.work([], path.join(elsewhere, 'secret.ts'), how);
        c.say(); c.work(['a.ts']); await c.idle();
        expect(c.reviewed()).toEqual([['a.ts']]);
      });

      it.each(['stopped', 'steered'] as const)('sends no general reviewer what a %s first turn changed after reading a protected work folder', async how => {
        const c = conversation();
        c.say(); c.work(['a.ts'], path.join(elsewhere, 'secret.ts'), how); await c.idle();
        c.say(); c.work(['b.ts']); await c.idle();
        expect(c.sent).toHaveLength(0);
      });

      it('sends no general reviewer the reply of a turn that changed nothing but read a protected work folder before it was steered', async () => {
        const c = conversation();
        c.say(); c.work(['a.ts']);
        c.say(); c.work([], path.join(elsewhere, 'secret.ts'), 'steered');
        c.say(); c.work([]); await c.idle();
        expect(c.sent).toHaveLength(0);
      });

      it.each([false, true])('reviews a stopped turn\'s edits with the next turn\'s, and not by themselves (slept between: %s)', async slept => {
        const c = conversation();
        c.say(); c.work(['a.ts'], undefined, 'stopped'); await c.idle();
        if (slept) { c.sleep(); c.wake(); await c.idle(); }
        expect(c.sent).toHaveLength(0);
        c.say(); c.work(['b.ts']); await c.idle(); c.sent[0].finish(); await c.idle(); c.later();
        c.say(); c.work(['c.ts']); await c.idle();
        expect(c.reviewed()).toEqual([['a.ts', 'b.ts'], ['c.ts']]);
      });

      it('lists a stopped turn\'s edits in one review only, after others finished while the chat rested', async () => {
        const c = conversation();
        c.say(); c.work(['a.ts']);
        c.say(); c.work(['b.ts'], undefined, 'stopped'); await c.idle();
        c.sent[0].finish(); await c.idle(); c.later();
        await c.service.requestReview(chat); await c.idle(); c.sent[1].finish(); await c.idle(); c.later();
        c.say(); c.work([]); await c.idle(); c.sent[2].finish(); await c.idle(); c.later();
        c.say(); c.work([]); await c.idle();
        expect(c.sent.map(({ request }) => [request.trigger, request.changedFiles])).toEqual([
          ['automatic', ['a.ts']], ['manual', ['a.ts']], ['automatic', ['b.ts']]]);
      });

      it('adds the files of a review that pausing Harness cancelled to the next one', async () => {
        const c = conversation();
        c.say(); c.work(['a.ts']); await c.idle(); c.later();
        getPauseCoordinator().emit('pause'); getPauseCoordinator().emit('resume'); await c.idle();
        c.say(); c.work(['b.ts']); await c.idle();
        expect(c.reviewed()).toEqual([['a.ts'], ['b.ts', 'a.ts']]);
      });

      it('leaves files waiting when a second opinion asked for by hand finishes while the chat sleeps', async () => {
        const c = conversation();
        c.say(); c.work(['a.ts', path.resolve(project, '../clone/c.ts')]);
        c.say(); c.work([]);
        Object.assign(c.instance, { diffStats: { files: { 'a.ts': {} } } });
        await c.service.requestReview(chat); await c.idle();
        c.sleep(); c.sent[0].finish(); await c.idle(); c.wake(); c.later();
        c.say(); c.work(['b.ts']); await c.idle();
        expect(c.reviewed()[1]).toEqual(['b.ts', '../clone/c.ts', 'a.ts']);
      });

      it.each([['all of them', ['a.ts'], [['b.ts']]], ['only some of them', ['a.ts', '../clone/c.ts'], [['b.ts', '../clone/c.ts', 'a.ts']]]])(
        'counts a finished second opinion asked for by hand that covered %s', async (_label, edits, expected) => {
          const c = conversation();
          c.say(); c.work(edits.map(file => path.resolve(project, file)));
          c.say(); c.work([]);
          Object.assign(c.instance, { diffStats: { files: { 'a.ts': {} } } });
          await expect(c.service.requestReview(chat)).resolves.toMatchObject({ status: 'started' });
          await c.idle(); c.sent[0].finish(); await new Promise(resolve => setTimeout(resolve, 0)); c.later();
          c.say(); c.work(['b.ts']); await c.idle();
          expect(c.reviewed().slice(1)).toEqual(expected);
        });

      it('reviews them after a later turn when the next one ended while their review was still waiting to start', async () => {
        const c = conversation();
        c.say(); c.work(['a.ts']);
        vi.spyOn(c.service, 'refreshAvailability').mockImplementationOnce(async () => { c.say(); c.work([]); await c.service.onInstanceIdle(chat); });
        await c.idle();
        expect(c.sent).toHaveLength(0);
        c.say(); c.work([]); await c.idle();
        expect(c.reviewed()).toEqual([['a.ts']]);
      });

      it('leaves the reply out when a turn too soon after the last review is continued without a new message', async () => {
        const c = conversation();
        c.say(); c.work(['a.ts']); await c.idle(); c.sent[0].finish(); await c.idle();
        c.say(); c.work(['b.ts']); await c.idle(); c.later();
        c.service.bufferMessage(chat, 'assistant', 'Carried on.', 'claude', '', 'r2b');
        c.tracker().computeDiff(c.instance.outputBuffer as never);
        await c.idle();
        expect(c.reviewed()).toEqual([['a.ts'], ['b.ts']]);
        expect(c.sent[1].request.content).toBe('Carried on.');
      });

      it('does not hold an earlier, finished turn\'s reading against them', async () => {
        const c = conversation();
        c.say(); c.work([], path.join(elsewhere, 'secret.ts')); await c.idle();
        c.say(); c.work([]); await c.idle();
        c.say(); c.work(['a.ts']);
        c.say(); c.work(['b.ts']); await c.idle();
        expect(c.reviewed()).toEqual([['b.ts', 'a.ts']]);
      });
    });
    // The notes say "an earlier reply" when the agent has replied since this time, and it can reply while the review waits to start.
    it.each(['automatic', 'manual'] as const)('dates a review (%s) from when its reply was read, not from when the reviewers start', async trigger => {
      const { service, execute, turn } = setup();
      Object.assign(turn, { outsideCodePaths: ['../clone/b.ts'] });
      let waitedUntil = 0;
      vi.spyOn(service as unknown as { refreshAvailability: () => Promise<void> }, 'refreshAvailability').mockImplementation(async () => {
        await new Promise(resolve => setTimeout(resolve, 20));
        waitedUntil = Date.now();
      });
      service.bufferMessage('main', 'assistant', 'Saved the requested change.');
      await (trigger === 'automatic' ? service.onInstanceIdle('main') : service.requestReview('main'));
      expect(execute).toHaveBeenCalledOnce();
      expect(execute.mock.calls[0][0].timestamp).toBeLessThan(waitedUntil);
      expect(execute.mock.calls[0][0].changedFiles).toContain('../clone/b.ts');
    });
    it.each([
      { parentId: 'parent' }, { metadata: { planQueueRunId: 'queue' } },
      { metadata: { automationId: 'automation' } }, { metadata: { pingPongReviewer: true } },
      { executionLocation: { type: 'remote', nodeId: 'worker' } },
    ])('skips automatic buffers and reviews but allows a manual review: %j', async fields => {
      const { service, execute } = setup(fields);
      service.bufferMessage('main', 'assistant', REVIEWABLE_CONTENT);
      expect(service.getBufferSize('main')).toBe(0);
      await service.onInstanceIdle('main');
      expect(execute).not.toHaveBeenCalled();
      await expect(service.requestReview('main')).resolves.toMatchObject({ status: 'started' });
      expect(execute).toHaveBeenCalledOnce();
    });
    it('does not buffer missing sessions or active loops; a manual loop review still works', async () => {
      const { service, execute } = setup();
      service.setActiveLoopPredicate(() => true);
      service.bufferMessage('main', 'assistant', REVIEWABLE_CONTENT);
      await service.onInstanceIdle('main');
      expect(service.getBufferSize('main')).toBe(0);
      expect(execute).not.toHaveBeenCalled();
      await expect(service.requestReview('main')).resolves.toMatchObject({ status: 'started' });
      service.setInstanceManager(makeInstanceManager(undefined) as never);
      service.bufferMessage('missing', 'assistant', REVIEWABLE_CONTENT);
      expect(service.getBufferSize('missing')).toBe(0);
    });
    it('emits daily-limit skipped with usage, allows a manual review with automatic disabled, and counts it', async () => {
      const { service, execute } = setup({ parentId: 'parent' });
      reviewTestState.dailyLimit = 0;
      service.setInstanceManager(makeInstanceManager({ provider: 'claude', workingDirectory: process.cwd(), outputBuffer: [{ type: 'assistant', content: 'reply' }] }) as never);
      const skipped = vi.fn(); service.on('review:skipped', skipped);
      service.bufferMessage('main', 'assistant', 'Changed a file.');
      await service.onInstanceIdle('main');
      expect(skipped).toHaveBeenCalledWith(expect.objectContaining({ reason: 'daily-limit', dailyUsage: expect.objectContaining({ used: 0, limit: 0 }) }));
      reviewTestState.enabled = false;
      await expect(service.requestReview('main')).resolves.toMatchObject({ status: 'started' });
      expect(execute).toHaveBeenCalledOnce();
      expect(service.getStatus().dailyUsage?.used).toBe(1);
    });
    it('reports no-output without creating a review when no assistant reply exists', async () => {
      const { service, execute } = setup({ outputBuffer: [{ type: 'user', content: 'question' }] });
      await expect(service.requestReview('main')).resolves.toEqual({ status: 'no-output' });
      expect(execute).not.toHaveBeenCalled();
    });
  });

});
