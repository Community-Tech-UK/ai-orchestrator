import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LoopCoordinator, type LoopChildResult } from './loop-coordinator';
import { CompletedFileWatcher } from './loop-completion-detector';
import { defaultLoopConfig } from '../../shared/types/loop.types';
import type { LoopState } from '../../shared/types/loop.types';
import type { ProviderQuotaSnapshot, ProviderQuotaWindow } from '../../shared/types/provider-quota.types';
import { ScriptedCliAdapter } from '../cli/adapters/scripted-cli-adapter';
import { CliDetectionService } from '../cli/cli-detection';
import { tokenPacedTurn } from '../cli/adapters/scripted-cli-adapter.test-helpers';
import { LoopAccountFailover, _resetLoopAccountFailoverForTesting } from '../providers/account-pool/loop-account-failover';
import { getModelRouter } from '../routing/model-router';
import { ProviderLimitLedger, createProviderLimitLedgerSchema } from '../core/system/provider-limit-ledger';
import Database from 'better-sqlite3';
import type { SqliteDriver } from '../db/sqlite-driver';

const loopSettings = vi.hoisted(() => ({ model: undefined as string | undefined }));
vi.mock('../core/config/settings-manager', () => ({
  getSettingsManager: () => ({ get: () => undefined, getAll: () => ({
    defaultCli: 'claude', loopModelByProvider: { opencode: loopSettings.model },
    providerAccountProfiles: [], providerAccountPools: {}, auxiliaryLlmRoutingClassificationEnabled: false,
  }) }),
}));


let workspace: string;
let coordinator: LoopCoordinator;

beforeEach(() => {
  loopSettings.model = undefined;
  workspace = mkdtempSync(join(tmpdir(), 'loop-usage-throttle-'));
  writeFileSync(join(workspace, 'STAGE.md'), 'IMPLEMENT\n');
  writeFileSync(join(workspace, 'package.json'), '{"name":"loop-usage-throttle"}\n');
  vi.spyOn(CompletedFileWatcher.prototype, 'start').mockImplementation(() => undefined);
  vi.spyOn(CompletedFileWatcher.prototype, 'stop').mockResolvedValue();
  vi.spyOn(CompletedFileWatcher.prototype, 'scanOnce').mockReturnValue(null);
  coordinator = new LoopCoordinator();
});

afterEach(async () => {
  for (const loop of coordinator.getActiveLoops()) {
    try { await coordinator.cancelLoop(loop.id); } catch { /* noop */ }
  }
  vi.restoreAllMocks();
  try { rmSync(workspace, { recursive: true, force: true }); } catch { /* noop */ }
});

describe('LoopCoordinator usage-aware throttling', () => {
  it('reactive backstop: a provider-notice iteration terminates as provider-limit (no resume info)', async () => {
    let invokeCount = 0;
    const events: unknown[] = [];
    coordinator.on('loop:provider-limit', (e) => events.push(e));
    coordinator.setQuotaSnapshotProvider(() => null); // no reset info → terminate
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as { prompt?: string; callback: (r: LoopChildResult) => void };
      invokeCount += 1;
      p.callback(iterationResult("You've hit your session limit · resets 6:30pm"));
    });

    const state = await startLoop('chat-notice-terminate');
    try {
      await waitForCondition(() => coordinator.getLoop(state.id)?.status === 'provider-limit', 5000);
      expect(coordinator.getLoop(state.id)?.status).toBe('provider-limit');
      // The notice iteration must NOT be counted as real work.
      expect(coordinator.getLoop(state.id)?.totalIterations ?? 0).toBe(0);
      expect(invokeCount).toBe(1);
      expect(events).toHaveLength(1);
      expect((events[0] as { source: string }).source).toBe('notice');
      expect(coordinator.resumeLoop(state.id)).toBe(false);
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it.each([
    ['a limit notice in the output', "You've hit your session limit · resets 6:30pm", {}],
    ["Claude's structured 429 signal with clean output", '', { providerQuotaExhausted: true }],
  ])('account pool: %s moves the loop to another account and the next attempt starts a fresh session', async (_label, limitedOutput, limitedOverrides) => {
    const calls: { forceContextReset: boolean }[] = [];
    coordinator.setQuotaSnapshotProvider(() => null);
    const handler = (coordinator as unknown as { providerLimitHandler: { setLoopAccountFailover(f: unknown): void } }).providerLimitHandler;
    const trySwitch = vi.fn(() => true);
    handler.setLoopAccountFailover({ currentProfileId: () => 'max-a', trySwitch });
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as { forceContextReset: boolean; callback: (r: LoopChildResult) => void };
      calls.push({ forceContextReset: p.forceContextReset });
      p.callback(calls.length === 1 ? iterationResult(limitedOutput, limitedOverrides) : iterationResult('real work on the new account'));
    });

    const state = await startLoop('chat-account-switch');
    try {
      await waitForCondition(() => calls.length >= 2, 5000);
      expect(trySwitch).toHaveBeenCalledTimes(1);
      expect(coordinator.getLoop(state.id)?.status).not.toBe('provider-limit');
      // The new account runs a brand-new CLI session, so it must get the full bootstrap prompt.
      expect(calls[1].forceContextReset).toBe(true);
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it.each([
    ['usage-limit wording', { error: "You've hit your usage limit. Try again later.", status: 429, headers: { 'retry-after': '60' } }],
    ['only the structured quota flag', { error: 'turn failed', status: 429, headers: { 'retry-after': '60' }, quota: { exhausted: true } }],
  ])('account pool: a thrown plan limit (%s) switches accounts and retries even with no degraded-retry budget', async (_label, thrown) => {
    const calls: { forceContextReset: boolean }[] = [];
    coordinator.setQuotaSnapshotProvider(() => null);
    const handler = (coordinator as unknown as { providerLimitHandler: { setLoopAccountFailover(f: unknown): void } }).providerLimitHandler;
    const trySwitch = vi.fn(() => true);
    handler.setLoopAccountFailover({ currentProfileId: () => 'max-a', trySwitch });
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as { forceContextReset: boolean; callback: (r: LoopChildResult | typeof thrown) => void };
      calls.push({ forceContextReset: p.forceContextReset });
      if (calls.length === 1) {
        p.callback(thrown);
        return;
      }
      p.callback(iterationResult('real work on the new account'));
    });

    const state = await coordinator.startLoop('chat-account-switch-thrown', {
      initialPrompt: 'keep going',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 3 },
      blockSanityProbe: { enabled: false },
      degradedIterationRetry: { enabled: true, maxRetries: 0 },
      completion: {
        ...defaultLoopConfig(workspace, 'x').completion,
        verifyCommand: 'false',
        runVerifyTwice: false,
        requireCompletedFileRename: false,
        crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
      },
    });
    try {
      await waitForCondition(() => calls.length >= 2 || coordinator.getLoop(state.id)?.status === 'error', 5000);
      expect(coordinator.getLoop(state.id)?.status).not.toBe('error');
      expect(trySwitch).toHaveBeenCalledTimes(1);
      expect(calls).toHaveLength(2);
      expect(calls[1].forceContextReset).toBe(true);
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it('reactive backstop: parks (auto-resume) when the quota snapshot has a future reset', async () => {
    const resetsAt = Date.now() + 60_000;
    let invokeCount = 0;
    const scheduler = vi.fn(() => () => { /* noop */ });
    coordinator.setProviderLimitResumeScheduler(scheduler);
    // Headroom so the preventive ladder does not park before the iteration runs;
    // the reactive path still derives resumeAt from this window's resetsAt.
    coordinator.setQuotaSnapshotProvider(() => snapshot([win({ used: 20, resetsAt })]));
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as { callback: (r: LoopChildResult) => void };
      invokeCount += 1;
      p.callback(iterationResult(invokeCount === 1 ? 'usage limit reached' : 'real work after resume'));
    });

    const state = await startLoop('chat-notice-park');
    try {
      await waitForCondition(() => coordinator.getLoop(state.id)?.status === 'provider-limit', 5000);
      expect(coordinator.getLoop(state.id)).toMatchObject({
        status: 'provider-limit',
        endedAt: null,
      });
      expect(scheduler).toHaveBeenCalledWith(expect.objectContaining({
        loopRunId: state.id,
        resumeAt: resetsAt,
        reason: expect.stringContaining('provider usage/limit notice'),
        source: 'notice',
      }));
      expect(invokeCount).toBe(1);
      expect(coordinator.resumeLoop(state.id)).toBe(true);
      await waitForCondition(() => invokeCount >= 2, 5000);
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it('reactive backstop: refreshes quota on a 5-hour limit notice before deciding whether to terminate', async () => {
    const resetsAt = Date.now() + 60_000;
    const scheduler = vi.fn(() => () => { /* noop */ });
    const refresh = vi.fn(async () => snapshot([win({
      id: 'claude.5h',
      label: '5-hour session',
      used: 100,
      remaining: 0,
      resetsAt,
    })]));
    coordinator.setProviderLimitResumeScheduler(scheduler);
    (coordinator as LoopCoordinator & {
      setQuotaSnapshotRefresher: (fn: typeof refresh) => void;
    }).setQuotaSnapshotRefresher(refresh);
    coordinator.setQuotaSnapshotProvider(() => null);
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as { callback: (r: LoopChildResult) => void };
      p.callback(iterationResult('5-hour limit reached'));
    });

    const state = await startLoop('chat-notice-refresh-park');
    try {
      await waitForCondition(() => coordinator.getLoop(state.id)?.status === 'provider-limit', 5000);
      expect(refresh).toHaveBeenCalledWith('claude', null);
      expect(coordinator.getLoop(state.id)).toMatchObject({
        status: 'provider-limit',
        endedAt: null,
      });
      expect(scheduler).toHaveBeenCalledWith(expect.objectContaining({
        loopRunId: state.id,
        resumeAt: resetsAt,
        source: 'notice',
        windowId: 'claude.5h',
      }));
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it.each([null, 'opencode/big-pickle'])(
    'persists the accepted next MiMo quota scope through actual coordinator parking (previous model %s)', async (oldModel) => {
      const routingEnabled = getModelRouter().getConfig().enabled;
      getModelRouter().updateConfig({ enabled: false });
      loopSettings.model = 'xiaomi-token-plan-ams/mimo-v2.6-pro';
      const accounts = new LoopAccountFailover();
      _resetLoopAccountFailoverForTesting(accounts);
      const db = new Database(':memory:');
      let loopId: string | undefined;
      try {
        createProviderLimitLedgerSchema(db as unknown as SqliteDriver);
        const ledger = new ProviderLimitLedger(db as unknown as SqliteDriver);
        ledger.record({ provider: 'opencode', model: 'opencode/big-pickle', detectedAt: Date.now(),
          resumeAt: Date.now() + 600_000, source: 'unrelated native control', instanceId: null });
        coordinator.setProviderLimitLedger(ledger);
        coordinator.setProviderLimitResumeScheduler(() => vi.fn());
        coordinator.setQuotaSnapshotProvider(() => {
          loopSettings.model = 'opencode/big-pickle'; // changes after the evaluator accepted NEXT MiMo
          return { ...snapshot([win({ used: 100, resetsAt: Date.now() + 600_000 })]), provider: 'opencode' };
        });
        coordinator.on('loop:started', ({ loopRunId }: { loopRunId: string }) => {
          loopId = loopRunId;
          if (oldModel) accounts.noteIterationAdapter(loopRunId, {}, { provider: 'opencode', model: oldModel });
        });
        const invoked = vi.fn();
        coordinator.on('loop:invoke-iteration', invoked);
        const state = await coordinator.startLoop('chat-next-mimo-scope', {
          initialPrompt: 'keep going', workspaceCwd: workspace, provider: 'opencode',
          caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 1 },
          blockSanityProbe: { enabled: false },
          completion: { ...defaultLoopConfig(workspace, 'x').completion, verifyCommand: 'false',
            requireCompletedFileRename: false, crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' } },
        });
        await waitForCondition(() => coordinator.getLoop(state.id)?.status === 'provider-limit', 5000);
        expect(invoked).not.toHaveBeenCalled();
        expect(ledger.list().map((row) => row.model).sort()).toEqual([null, 'opencode/big-pickle'].sort());
        expect(ledger.list().filter((row) => row.model === null)).toHaveLength(1);
        // Manual resume must consume the accepted MiMo scope even while CURRENT is absent/native.
        coordinator.cancelProviderLimitResume(state.id);
        expect(coordinator.resumeLoop(state.id)).toBe(true);
        expect(ledger.list().map((row) => row.model)).toEqual(['opencode/big-pickle']);
      } finally {
        if (loopId) await coordinator.cancelLoop(loopId);
        db.close();
        _resetLoopAccountFailoverForTesting();
        getModelRouter().updateConfig({ enabled: routingEnabled });
      }
    },
  );

  it.each(['xiaomi-token-plan-ams/mimo-v2.6-pro', null])('actual initial coordinator dispatch honors historical/account-wide MiMo gate %s', async (gateModel) => {
    const routingEnabled = getModelRouter().getConfig().enabled;
    getModelRouter().updateConfig({ enabled: false });
    loopSettings.model = 'xiaomi-token-plan-ams/mimo-v2.6-pro';
    _resetLoopAccountFailoverForTesting(new LoopAccountFailover());
    const db = new Database(':memory:') as unknown as SqliteDriver;
    let loopId: string | undefined;
    try {
      createProviderLimitLedgerSchema(db);
      const ledger = new ProviderLimitLedger(db);
      const gate = ledger.record({ provider: 'opencode', model: gateModel, accountProfileId: 'legacy',
        detectedAt: Date.now() - 1000, resumeAt: Date.now() + 600_000,
        source: 'historical regular refusal', instanceId: null });
      const native = ledger.record({ provider: 'opencode', model: 'opencode/big-pickle', accountProfileId: null,
        detectedAt: Date.now(), resumeAt: Date.now() + 600_000, source: 'native sibling', instanceId: null });
      coordinator.setProviderLimitLedger(ledger);
      coordinator.setProviderLimitResumeScheduler(() => vi.fn());
      coordinator.setQuotaSnapshotProvider(() => null);
      const invoked = vi.fn();
      coordinator.on('loop:invoke-iteration', invoked);
      coordinator.on('loop:started', ({ loopRunId }: { loopRunId: string }) => { loopId = loopRunId; });
      const state = await coordinator.startLoop('chat-historical-mimo-gate', {
        initialPrompt: 'placeholder', workspaceCwd: workspace, provider: 'opencode',
        caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 1 },
        blockSanityProbe: { enabled: false },
        completion: { ...defaultLoopConfig(workspace, 'x').completion, requireCompletedFileRename: false,
          crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' } },
      });
      await waitForCondition(() => coordinator.getLoop(state.id)?.status === 'provider-limit', 5000);
      expect(invoked).not.toHaveBeenCalled();
      expect(ledger.list().map((row) => row.id)).toEqual([gate.id, native.id]);
      loopSettings.model = 'opencode/big-pickle';
      coordinator.cancelProviderLimitResume(state.id);
      expect(coordinator.resumeLoop(state.id)).toBe(true);
      expect(ledger.list().map((row) => row.id)).toEqual([native.id]);
    } finally {
      if (loopId) await coordinator.cancelLoop(loopId);
      db.close();
      _resetLoopAccountFailoverForTesting();
      getModelRouter().updateConfig({ enabled: routingEnabled });
    }
  });

  it('preventive: parks before spawning the first iteration when the window is >= 90%', async () => {
    let invokeCount = 0;
    const events: unknown[] = [];
    coordinator.on('loop:provider-limit', (e) => events.push(e));
    coordinator.setQuotaSnapshotProvider(() =>
      snapshot([win({ used: 95, resetsAt: Date.now() + 120_000 })]),
    );
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as { callback: (r: LoopChildResult) => void };
      invokeCount += 1;
      p.callback(iterationResult('work'));
    });

    const state = await startLoop('chat-preventive-park');
    try {
      await waitForCondition(() => coordinator.getLoop(state.id)?.status === 'provider-limit', 5000);
      expect(coordinator.getLoop(state.id)).toMatchObject({
        status: 'provider-limit',
        endedAt: null,
      });
      expect(invokeCount).toBe(0); // never spawned a paid iteration
      expect(events.length).toBeGreaterThanOrEqual(1);
      expect((events[0] as { source: string }).source).toBe('quota');
      expect((events[0] as { action: string }).action).toBe('throttle');
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  /**
   * Regression: a failover-enabled loop parked for ~45h on a Claude limit
   * before its first iteration. Provider failover was reachable only from a
   * crashed iteration, never from a provider-limit park.
   */
  it('preventive: switches to a failover provider instead of parking when failover is enabled', async () => {
    const detection = {
      detected: ['claude', 'codex'].map((name) => ({ name, command: name, displayName: name, installed: true })),
      available: [],
      unavailable: [],
      timestamp: new Date(),
    };
    vi.spyOn(CliDetectionService.prototype, 'detectAll').mockResolvedValue(detection);
    vi.spyOn(CliDetectionService.prototype, 'peekCachedResult').mockReturnValue(detection);
    const parks: unknown[] = [];
    coordinator.on('loop:provider-limit', (e) => parks.push(e));
    coordinator.setProviderLimitResumeScheduler(() => () => { /* noop */ });
    coordinator.setQuotaSnapshotProvider((provider) => provider === 'claude'
      ? snapshot([win({ used: 95, resetsAt: Date.now() + 120_000 })])
      : null);
    const invokedProviders: string[] = [];
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as { loopRunId: string; callback: (r: LoopChildResult) => void };
      invokedProviders.push(coordinator.getLoop(p.loopRunId)?.config.provider ?? 'unknown');
      p.callback(iterationResult('work'));
    });

    const state = await coordinator.startLoop('chat-preventive-failover', {
      initialPrompt: 'keep going',
      workspaceCwd: workspace,
      provider: 'claude',
      failover: { enabled: true, providers: ['codex'], maxSwitches: 1 },
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 1 },
      blockSanityProbe: { enabled: false },
      completion: {
        ...defaultLoopConfig(workspace, 'x').completion,
        verifyCommand: 'false',
        runVerifyTwice: false,
        requireCompletedFileRename: false,
        crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
      },
    });
    try {
      await waitForCondition(() => invokedProviders.length >= 1 || coordinator.getLoop(state.id)?.status === 'provider-limit', 5000);
      expect(coordinator.getLoop(state.id)?.status).not.toBe('provider-limit');
      expect(parks).toHaveLength(0);
      expect(invokedProviders[0]).toBe('codex');
      expect(coordinator.getLoop(state.id)?.failoverSwitches).toBe(1);
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  /**
   * Regression: resumeLoop() cleared only the durable ledger gate, so the
   * pre-flight re-read the same live snapshot and re-parked within a few
   * milliseconds. In the field that produced "Loop resumed" immediately
   * followed by "Loop parked on provider limit", three clicks in a row, and a
   * Resume button that looked completely dead.
   */
  it('manual resume actually spawns an iteration despite a still-parking snapshot', async () => {
    let invokeCount = 0;
    coordinator.setQuotaSnapshotProvider(() =>
      snapshot([win({ used: 95, resetsAt: Date.now() + 120_000 })]),
    );
    coordinator.setProviderLimitResumeScheduler(() => () => { /* noop */ });
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as { callback: (r: LoopChildResult) => void };
      invokeCount += 1;
      p.callback(iterationResult('work'));
    });

    const state = await startLoop('chat-manual-resume');
    try {
      await waitForCondition(() => coordinator.getLoop(state.id)?.status === 'provider-limit', 5000);
      expect(invokeCount).toBe(0);

      expect(coordinator.resumeLoop(state.id)).toBe(true);

      // The override is one-shot, so the loop parks again after the iteration
      // it was granted — but it must actually get that iteration.
      await waitForCondition(() => invokeCount > 0, 5000);
      expect(invokeCount).toBe(1);
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  /**
   * Fresh-eyes gate finding (HIGH): `resumeLoop()` never called
   * `reconcileRestoredLoopState`, so only a checkpoint restore cleared the
   * cached clean fresh-eyes verdict. A loop parked on a provider limit
   * observes nothing for however long the limit lasts — hours — which is the
   * same exposure as the app being closed. Before this, it kept its cached
   * verdict across that window and a later "done" on a tree edited in the
   * meantime could be accepted without a real review.
   */
  it('a resume clears the cached clean fresh-eyes verdict', async () => {
    coordinator.setQuotaSnapshotProvider(() =>
      snapshot([win({ used: 95, resetsAt: Date.now() + 120_000 })]),
    );
    coordinator.setProviderLimitResumeScheduler(() => () => { /* noop */ });
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as { callback: (r: LoopChildResult) => void };
      p.callback(iterationResult('work'));
    });

    const state = await startLoop('chat-resume-clears-fresh-eyes');
    try {
      await waitForCondition(() => coordinator.getLoop(state.id)?.status === 'provider-limit', 5000);
      // Seed the LIVE state, not `getLoop()`'s broadcast clone — mutating the
      // clone would leave the real flag unset and the test would pass without
      // resume having cleared anything.
      const live = (coordinator as unknown as {
        lifecycle: { getState(id: string): LoopState | undefined };
      }).lifecycle.getState(state.id);
      expect(live).toBeDefined();
      // A clean review had been cached before the loop parked.
      live!.freshEyesCleanForWorkState = true;
      live!.freshEyesCleanWorkspaceDigest = 'digest-from-before-the-park';

      expect(coordinator.resumeLoop(state.id)).toBe(true);

      expect(live!.freshEyesCleanForWorkState).toBe(false);
      expect(live!.freshEyesCleanWorkspaceDigest).toBeUndefined();
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it('parks before spawning when another runtime recorded an active provider-limit gate', async () => {
    const resumeAt = Date.now() + 120_000;
    const scheduler = vi.fn(() => () => { /* noop */ });
    const accountLimit = {
      id: 'regular-session-limit',
      provider: 'claude' as const,
      model: null,
      detectedAt: Date.now() - 1_000,
      resumeAt,
      source: 'provider-limit-signal',
      instanceId: 'interactive-instance',
    };
    const ledger = {
      getActive: vi.fn(() => accountLimit),
      listActive: vi.fn(() => [accountLimit]),
      record: vi.fn(),
      clearActive: vi.fn(() => 0),
    };
    let invokeCount = 0;
    coordinator.setProviderLimitResumeScheduler(scheduler);
    coordinator.setProviderLimitLedger(ledger);
    coordinator.setQuotaSnapshotProvider(() => snapshot([win({ used: 20 })]));
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as { callback: (r: LoopChildResult) => void };
      invokeCount += 1;
      p.callback(iterationResult('this must not run while the ledger gate is active'));
    });

    const state = await startLoop('chat-ledger-preflight');
    try {
      await waitForCondition(() => coordinator.getLoop(state.id)?.status === 'provider-limit', 5000);
      expect(invokeCount).toBe(0);
      // A Claude lookup reads every limit on the account, so a limit saved under
      // any name of the loop's model also parks it (LT-1244, LT-1361); the
      // account-wide gate parks it here.
      expect(ledger.listActive).toHaveBeenCalledWith(expect.objectContaining({
        provider: 'claude',
        accountProfileId: null,
        now: expect.any(Number),
      }));
      expect(scheduler).toHaveBeenCalledWith(expect.objectContaining({
        loopRunId: state.id,
        resumeAt,
        reason: expect.stringContaining('recorded provider limit'),
      }));
      expect(ledger.record).not.toHaveBeenCalled();
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it('records a newly observed loop provider limit for other runtimes', async () => {
    const resumeAt = Date.now() + 120_000;
    const scheduler = vi.fn(() => () => { /* noop */ });
    const ledger = {
      getActive: vi.fn(() => null),
      listActive: vi.fn(() => []),
      record: vi.fn(),
      clearActive: vi.fn(() => 0),
    };
    coordinator.setProviderLimitResumeScheduler(scheduler);
    coordinator.setProviderLimitLedger(ledger);
    coordinator.setQuotaSnapshotProvider(() => snapshot([win({ used: 95, resetsAt: resumeAt })]));

    const state = await startLoop('chat-ledger-record');
    try {
      await waitForCondition(() => coordinator.getLoop(state.id)?.status === 'provider-limit', 5000);
      expect(ledger.record).toHaveBeenCalledWith(expect.objectContaining({
        provider: 'claude',
        model: null,
        resumeAt,
        source: 'loop-quota',
        instanceId: state.id,
      }));
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it('preventive: downshifts to sonnet before spawning when weekly all-model usage is high', async () => {
    let invokeCount = 0;
    const models: (string | undefined)[] = [];
    const events: unknown[] = [];
    coordinator.on('loop:provider-limit', (e) => events.push(e));
    coordinator.setQuotaSnapshotProvider(() =>
      snapshot([
        win({ id: 'claude.weekly', label: 'Weekly (all models)', used: 95, resetsAt: Date.now() + 120_000 }),
        win({ id: 'claude.weekly-sonnet', label: 'Weekly (Sonnet)', used: 7, resetsAt: Date.now() + 120_000 }),
      ]),
    );
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as { callback: (r: LoopChildResult) => void; model?: string };
      invokeCount += 1;
      models.push(p.model);
      p.callback(iterationResult('work'));
    });

    const state = await startLoop('chat-downshift');
    try {
      await waitForCondition(() => invokeCount >= 1, 5000);
      expect(models[0]).toBe('sonnet');
      expect(events).toEqual([]);
      expect(coordinator.getLoop(state.id)?.status).not.toBe('provider-limit');
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it('LT-1361: when a Sonnet downshift ends with no usage reading, the loop meets its own model\'s saved limit', async () => {
    const db = new Database(':memory:');
    const models: (string | undefined)[] = [];
    let state: LoopState | undefined;
    try {
      createProviderLimitLedgerSchema(db as unknown as SqliteDriver);
      const ledger = new ProviderLimitLedger(db as unknown as SqliteDriver);
      coordinator.setProviderLimitLedger(ledger);
      coordinator.setProviderLimitResumeScheduler(() => vi.fn());
      let reading: ProviderQuotaSnapshot | null = snapshot([
        win({ id: 'claude.weekly-opus', label: 'Weekly (Opus)', used: 95, resetsAt: Date.now() + 600_000 }),
        win({ id: 'claude.weekly-sonnet', label: 'Weekly (Sonnet)', used: 7, resetsAt: Date.now() + 600_000 }),
      ]);
      coordinator.setQuotaSnapshotProvider(() => reading);
      const opusResets = Date.now() + 3_600_000;
      coordinator.on('loop:invoke-iteration', (payload: unknown) => {
        const p = payload as { callback: (r: LoopChildResult) => void; model?: string };
        models.push(p.model);
        // Another session spends the Opus week (saved under the router's name), then the usage reading goes missing.
        ledger.record({ provider: 'claude', model: 'opus', detectedAt: Date.now(), resumeAt: opusResets, source: 'other session', instanceId: null });
        reading = null;
        p.callback(iterationResult('work'));
      });

      state = await coordinator.startLoop('chat-downshift-ends', {
        initialPrompt: 'keep going', workspaceCwd: workspace, model: 'claude-opus-5-5',
        caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 3 },
        blockSanityProbe: { enabled: false },
        completion: { ...defaultLoopConfig(workspace, 'x').completion, verifyCommand: 'false', runVerifyTwice: false,
          requireCompletedFileRename: false, crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' } },
      });
      const loopId = state.id;
      await waitForCondition(() => coordinator.getLoop(loopId)?.status === 'provider-limit', 5000);
      expect(models).toEqual(['sonnet']);
      expect(ledger.listActive({ provider: 'claude', accountProfileId: null }).map((row) => row.model)).toEqual(['opus']);
    } finally {
      if (state) await coordinator.cancelLoop(state.id);
      db.close();
    }
  });

  it('LT-1361: the automatic resume at a park\'s recorded reset keeps a newer limit on the same model', async () => {
    const db = new Database(':memory:');
    const invoked = vi.fn();
    const parks: unknown[] = [];
    let state: LoopState | undefined;
    try {
      createProviderLimitLedgerSchema(db as unknown as SqliteDriver);
      const ledger = new ProviderLimitLedger(db as unknown as SqliteDriver);
      coordinator.setProviderLimitLedger(ledger);
      coordinator.setProviderLimitResumeScheduler(() => undefined); // the handler's own in-process timer
      coordinator.setQuotaSnapshotProvider(() => null);
      ledger.record({ provider: 'claude', model: 'claude-opus-5-5', detectedAt: Date.now(), resumeAt: Date.now() + 300,
        source: 'earlier session', instanceId: null });
      coordinator.on('loop:invoke-iteration', invoked);
      coordinator.on('loop:provider-limit', (e) => parks.push(e));

      state = await coordinator.startLoop('chat-newer-limit', {
        initialPrompt: 'keep going', workspaceCwd: workspace, model: 'claude-opus-5-5',
        caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 3 },
        blockSanityProbe: { enabled: false },
        completion: { ...defaultLoopConfig(workspace, 'x').completion, verifyCommand: 'false', runVerifyTwice: false,
          requireCompletedFileRename: false, crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' } },
      });
      const loopId = state.id;
      await waitForCondition(() => coordinator.getLoop(loopId)?.status === 'provider-limit', 5000);
      // While parked, another session saves a newer Opus limit (under the router's name) with ten minutes left.
      ledger.record({ provider: 'claude', model: 'opus', detectedAt: Date.now(), resumeAt: Date.now() + 600_000,
        source: 'other session', instanceId: null });
      // The timer fires 5 s after the first reset; the resumed loop must meet the newer limit and park again.
      await waitForCondition(() => parks.length >= 2 || invoked.mock.calls.length > 0, 10_000);
      expect(invoked).not.toHaveBeenCalled();
      expect(coordinator.getLoop(loopId)?.status).toBe('provider-limit');
      expect(ledger.listActive({ provider: 'claude', accountProfileId: null }).map((row) => row.model)).toEqual(['opus']);
    } finally {
      if (state) await coordinator.cancelLoop(state.id);
      db.close();
    }
  }, 20_000);

  it('LT-1361: a loop does not downshift onto Sonnet while a saved Sonnet limit holds', async () => {
    const db = new Database(':memory:');
    const models: (string | undefined)[] = [];
    let state: LoopState | undefined;
    try {
      createProviderLimitLedgerSchema(db as unknown as SqliteDriver);
      const ledger = new ProviderLimitLedger(db as unknown as SqliteDriver);
      coordinator.setProviderLimitLedger(ledger);
      coordinator.setProviderLimitResumeScheduler(() => vi.fn());
      // Another session spent the Sonnet week; the usage reading has not caught up.
      ledger.record({ provider: 'claude', model: 'sonnet', detectedAt: Date.now(), resumeAt: Date.now() + 3_600_000,
        source: 'other session', instanceId: null });
      coordinator.setQuotaSnapshotProvider(() => snapshot([
        win({ id: 'claude.weekly-opus', label: 'Weekly (Opus)', used: 95, resetsAt: Date.now() + 600_000 }),
        win({ id: 'claude.weekly-sonnet', label: 'Weekly (Sonnet)', used: 7, resetsAt: Date.now() + 600_000 }),
      ]));
      coordinator.on('loop:invoke-iteration', (payload: unknown) => {
        const p = payload as { callback: (r: LoopChildResult) => void; model?: string };
        models.push(p.model);
        p.callback(iterationResult('work'));
      });

      state = await coordinator.startLoop('chat-downshift-saved-sonnet', {
        initialPrompt: 'keep going', workspaceCwd: workspace, model: 'claude-opus-5-5',
        caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 3 },
        blockSanityProbe: { enabled: false },
        completion: { ...defaultLoopConfig(workspace, 'x').completion, verifyCommand: 'false', runVerifyTwice: false,
          requireCompletedFileRename: false, crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' } },
      });
      const loopId = state.id;
      await waitForCondition(() => coordinator.getLoop(loopId)?.status === 'provider-limit' || models.length > 0, 5000);
      expect(models).toEqual([]);
      expect(coordinator.getLoop(loopId)?.status).toBe('provider-limit');
      expect(ledger.listActive({ provider: 'claude', accountProfileId: null }).map((row) => row.model)).toEqual(['sonnet']);
    } finally {
      if (state) await coordinator.cancelLoop(state.id);
      db.close();
    }
  });

  it.each([
    ['before its first round', false, []],
    ['after a Sonnet round', true, ['sonnet']],
  ] as const)('LT-1361: a saved Sonnet limit that moves a pooled loop to another account %s re-checks that account first', async (_when, afterFirstRound, expected) => {
    const db = new Database(':memory:');
    const models: (string | undefined)[] = [];
    let state: LoopState | undefined;
    try {
      createProviderLimitLedgerSchema(db as unknown as SqliteDriver);
      const ledger = new ProviderLimitLedger(db as unknown as SqliteDriver);
      coordinator.setProviderLimitLedger(ledger);
      coordinator.setProviderLimitResumeScheduler(() => vi.fn());
      let profile = 'max-a';
      // The pool moves the loop from account A to account B once; B has no further account to move to.
      const trySwitch = vi.fn(() => {
        if (profile !== 'max-a') return false;
        profile = 'max-b';
        return true;
      });
      const handler = (coordinator as unknown as { providerLimitHandler: { setLoopAccountFailover(f: unknown): void } }).providerLimitHandler;
      handler.setLoopAccountFailover({ currentProfileId: () => profile, trySwitch });
      // Both accounts get a saved Sonnet limit (before the loop starts, or once it is running on Sonnet);
      // neither shows it in its usage reading yet.
      const saveSonnetLimits = () => {
        for (const accountProfileId of ['max-a', 'max-b']) {
          ledger.record({ provider: 'claude', model: 'sonnet', accountProfileId, detectedAt: Date.now(), resumeAt: Date.now() + 3_600_000,
            source: 'other session', instanceId: null });
        }
      };
      if (!afterFirstRound) saveSonnetLimits();
      coordinator.setQuotaSnapshotProvider(() => snapshot([
        win({ id: 'claude.weekly-opus', label: 'Weekly (Opus)', used: 95, resetsAt: Date.now() + 600_000 }),
        win({ id: 'claude.weekly-sonnet', label: 'Weekly (Sonnet)', used: 7, resetsAt: Date.now() + 600_000 }),
      ]));
      coordinator.on('loop:invoke-iteration', (payload: unknown) => {
        const p = payload as { callback: (r: LoopChildResult) => void; model?: string };
        models.push(p.model);
        if (afterFirstRound && models.length === 1) saveSonnetLimits();
        p.callback(iterationResult('work'));
      });

      state = await coordinator.startLoop('chat-downshift-switch-account', {
        initialPrompt: 'keep going', workspaceCwd: workspace, model: 'claude-opus-5-5',
        caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 3 },
        blockSanityProbe: { enabled: false },
        completion: { ...defaultLoopConfig(workspace, 'x').completion, verifyCommand: 'false', runVerifyTwice: false,
          requireCompletedFileRename: false, crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' } },
      });
      const loopId = state.id;
      await waitForCondition(() => coordinator.getLoop(loopId)?.status === 'provider-limit' || models.length > expected.length, 5000);
      expect(models).toEqual(expected);
      expect(trySwitch).toHaveBeenCalledTimes(2);
      expect(coordinator.getLoop(loopId)?.status).toBe('provider-limit');
    } finally {
      if (state) await coordinator.cancelLoop(state.id);
      db.close();
    }
  });

  it('LT-1361: the automatic resume at a recorded reset reads usage first and parks on a spent week', async () => {
    const db = new Database(':memory:');
    const invoked = vi.fn();
    const parks: unknown[] = [];
    let state: LoopState | undefined;
    try {
      createProviderLimitLedgerSchema(db as unknown as SqliteDriver);
      const ledger = new ProviderLimitLedger(db as unknown as SqliteDriver);
      coordinator.setProviderLimitLedger(ledger);
      coordinator.setProviderLimitResumeScheduler(() => undefined); // the handler's own in-process timer
      let reading: ProviderQuotaSnapshot | null = null;
      coordinator.setQuotaSnapshotProvider(() => reading);
      ledger.record({ provider: 'claude', model: 'claude-opus-5-5', detectedAt: Date.now(), resumeAt: Date.now() + 300,
        source: 'earlier session', instanceId: null });
      coordinator.on('loop:invoke-iteration', invoked);
      coordinator.on('loop:provider-limit', (e) => parks.push(e));

      state = await coordinator.startLoop('chat-wake-reads-usage', {
        initialPrompt: 'keep going', workspaceCwd: workspace, model: 'claude-opus-5-5',
        caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 3 },
        blockSanityProbe: { enabled: false },
        completion: { ...defaultLoopConfig(workspace, 'x').completion, verifyCommand: 'false', runVerifyTwice: false,
          requireCompletedFileRename: false, crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' } },
      });
      const loopId = state.id;
      await waitForCondition(() => coordinator.getLoop(loopId)?.status === 'provider-limit', 5000);
      // While parked, the latest reading shows the Opus week spent with a later reset, and no limit was saved for it.
      reading = snapshot([win({ id: 'claude.weekly-opus', label: 'Weekly (Opus)', used: 100, resetsAt: Date.now() + 600_000 })]);
      // The timer fires 5 s after the saved reset; the woken loop must read usage and park again.
      await waitForCondition(() => parks.length >= 2 || invoked.mock.calls.length > 0, 10_000);
      expect(invoked).not.toHaveBeenCalled();
      expect(coordinator.getLoop(loopId)?.status).toBe('provider-limit');
    } finally {
      if (state) await coordinator.cancelLoop(state.id);
      db.close();
    }
  }, 20_000);

  it('LT-1361: a timed wake does not let an expired window hide a second spent window', async () => {
    const db = new Database(':memory:');
    const invoked = vi.fn();
    const parks: unknown[] = [];
    let state: LoopState | undefined;
    try {
      createProviderLimitLedgerSchema(db as unknown as SqliteDriver);
      const ledger = new ProviderLimitLedger(db as unknown as SqliteDriver);
      coordinator.setProviderLimitLedger(ledger);
      coordinator.setProviderLimitResumeScheduler(() => undefined); // the handler's own in-process timer
      let reading: ProviderQuotaSnapshot | null = null;
      coordinator.setQuotaSnapshotProvider(() => reading);
      ledger.record({ provider: 'claude', model: 'claude-opus-5-5', detectedAt: Date.now(), resumeAt: Date.now() + 300,
        source: 'earlier session', instanceId: null });
      coordinator.on('loop:invoke-iteration', invoked);
      coordinator.on('loop:provider-limit', (e) => parks.push(e));

      state = await coordinator.startLoop('chat-wake-expired-window', {
        initialPrompt: 'keep going', workspaceCwd: workspace, model: 'claude-opus-5-5',
        caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 3 },
        blockSanityProbe: { enabled: false },
        completion: { ...defaultLoopConfig(workspace, 'x').completion, verifyCommand: 'false', runVerifyTwice: false,
          requireCompletedFileRename: false, crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' } },
      });
      const loopId = state.id;
      await waitForCondition(() => coordinator.getLoop(loopId)?.status === 'provider-limit', 5000);
      // The latest reading: a full five-hour bucket that resets before the wake, and a spent Opus week ten minutes later.
      reading = snapshot([
        win({ used: 100, resetsAt: Date.now() + 1_000 }),
        win({ id: 'claude.weekly-opus', label: 'Weekly (Opus)', used: 100, resetsAt: Date.now() + 600_000 }),
      ]);
      await waitForCondition(() => parks.length >= 2 || invoked.mock.calls.length > 0, 10_000);
      expect(invoked).not.toHaveBeenCalled();
      expect(coordinator.getLoop(loopId)?.status).toBe('provider-limit');
    } finally {
      if (state) await coordinator.cancelLoop(state.id);
      db.close();
    }
  }, 20_000);

  it('LT-1361: a usage reading that moves a pooled loop to another account checks that account\'s saved limits first', async () => {
    const db = new Database(':memory:');
    const models: (string | undefined)[] = [];
    let state: LoopState | undefined;
    try {
      createProviderLimitLedgerSchema(db as unknown as SqliteDriver);
      const ledger = new ProviderLimitLedger(db as unknown as SqliteDriver);
      coordinator.setProviderLimitLedger(ledger);
      coordinator.setProviderLimitResumeScheduler(() => vi.fn());
      let profile = 'max-a';
      const trySwitch = vi.fn(() => {
        if (profile !== 'max-a') return false;
        profile = 'max-b';
        return true;
      });
      const handler = (coordinator as unknown as { providerLimitHandler: { setLoopAccountFailover(f: unknown): void } }).providerLimitHandler;
      handler.setLoopAccountFailover({ currentProfileId: () => profile, trySwitch });
      // Account B's Opus week is spent (saved by another session); B has no usage reading yet.
      ledger.record({ provider: 'claude', model: 'opus', accountProfileId: 'max-b', detectedAt: Date.now(), resumeAt: Date.now() + 3_600_000,
        source: 'other session', instanceId: null });
      coordinator.setQuotaSnapshotProvider((_provider, accountProfileId) => accountProfileId === 'max-a'
        ? snapshot([win({ id: 'claude.weekly-opus', label: 'Weekly (Opus)', used: 100, resetsAt: Date.now() + 600_000 })])
        : null);
      coordinator.on('loop:invoke-iteration', (payload: unknown) => {
        const p = payload as { callback: (r: LoopChildResult) => void; model?: string };
        models.push(p.model);
        p.callback(iterationResult('work'));
      });

      state = await coordinator.startLoop('chat-quota-switch-account', {
        initialPrompt: 'keep going', workspaceCwd: workspace, model: 'claude-opus-5-5',
        caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 3 },
        blockSanityProbe: { enabled: false },
        completion: { ...defaultLoopConfig(workspace, 'x').completion, verifyCommand: 'false', runVerifyTwice: false,
          requireCompletedFileRename: false, crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' } },
      });
      const loopId = state.id;
      await waitForCondition(() => coordinator.getLoop(loopId)?.status === 'provider-limit' || models.length > 0, 5000);
      expect(models).toEqual([]);
      expect(trySwitch).toHaveBeenCalledTimes(2);
      expect(coordinator.getLoop(loopId)?.status).toBe('provider-limit');
    } finally {
      if (state) await coordinator.cancelLoop(state.id);
      db.close();
    }
  });

  it('LT-1361: a usage-limit error that moves a pooled loop to another account checks that account before the retry', async () => {
    const db = new Database(':memory:');
    const models: (string | undefined)[] = [];
    let state: LoopState | undefined;
    try {
      createProviderLimitLedgerSchema(db as unknown as SqliteDriver);
      const ledger = new ProviderLimitLedger(db as unknown as SqliteDriver);
      coordinator.setProviderLimitLedger(ledger);
      coordinator.setProviderLimitResumeScheduler(() => vi.fn());
      coordinator.setQuotaSnapshotProvider(() => null);
      let profile = 'max-a';
      const trySwitch = vi.fn(() => {
        if (profile !== 'max-a') return false;
        profile = 'max-b';
        return true;
      });
      const handler = (coordinator as unknown as { providerLimitHandler: { setLoopAccountFailover(f: unknown): void } }).providerLimitHandler;
      handler.setLoopAccountFailover({ currentProfileId: () => profile, trySwitch });
      // Account B's Opus week is spent (saved by another session).
      ledger.record({ provider: 'claude', model: 'opus', accountProfileId: 'max-b', detectedAt: Date.now(), resumeAt: Date.now() + 3_600_000,
        source: 'other session', instanceId: null });
      coordinator.on('loop:invoke-iteration', (payload: unknown) => {
        const p = payload as { callback: (r: LoopChildResult | { error: string }) => void; model?: string };
        models.push(p.model);
        // Account A's plan allowance runs out during the round.
        p.callback({ error: 'turn failed', status: 429, headers: { 'retry-after': '60' }, quota: { exhausted: true } } as never);
      });

      state = await coordinator.startLoop('chat-error-switch-account', {
        initialPrompt: 'keep going', workspaceCwd: workspace, model: 'claude-opus-5-5',
        caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 3 },
        blockSanityProbe: { enabled: false },
        completion: { ...defaultLoopConfig(workspace, 'x').completion, verifyCommand: 'false', runVerifyTwice: false,
          requireCompletedFileRename: false, crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' } },
      });
      const loopId = state.id;
      await waitForCondition(() => coordinator.getLoop(loopId)?.status === 'provider-limit' || models.length > 1, 5000);
      expect(models).toEqual(['claude-opus-5-5']);
      expect(trySwitch).toHaveBeenCalledTimes(2);
      expect(coordinator.getLoop(loopId)?.status).toBe('provider-limit');
    } finally {
      if (state) await coordinator.cancelLoop(state.id);
      db.close();
    }
  });

  it('preventive: overage guard fires when paid credits are the only usable quota signal', async () => {
    let invokeCount = 0;
    coordinator.setQuotaSnapshotProvider(() =>
      snapshot([
        win({ id: 'claude.credits', label: 'Credits', unit: 'usd', used: 10, limit: 100, remaining: 90 }),
      ]),
    );
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as { callback: (r: LoopChildResult) => void };
      invokeCount += 1;
      p.callback(iterationResult('work'));
    });

    const state = await startLoop('chat-overage-guard');
    try {
      // No reset on the credits window → terminates as provider-limit.
      await waitForCondition(() => coordinator.getLoop(state.id)?.status === 'provider-limit', 5000);
      expect(invokeCount).toBe(0);
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it('preventive: cumulative paid credits do not block when the normal window has headroom', async () => {
    let invokeCount = 0;
    coordinator.setQuotaSnapshotProvider(() =>
      snapshot([
        win({ used: 50 }),
        win({ id: 'claude.credits', label: 'Credits', unit: 'usd', used: 10, limit: 100, remaining: 90 }),
      ]),
    );
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as { callback: (r: LoopChildResult) => void };
      invokeCount += 1;
      p.callback(iterationResult('work'));
    });

    const state = await startLoop('chat-overage-headroom');
    try {
      await waitForCondition(() => invokeCount >= 1, 5000);
      expect(invokeCount).toBeGreaterThanOrEqual(1);
      expect(coordinator.getLoop(state.id)?.status).not.toBe('provider-limit');
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it('preventive: does NOT terminate on a stale snapshot whose window reset has already passed', async () => {
    // Simulates the post-auto-resume state: used is still 100% but the window's
    // own resetsAt is now in the past, so the data predates the reset. The loop
    // must run, not re-terminate on stale numbers.
    let invokeCount = 0;
    coordinator.setQuotaSnapshotProvider(() =>
      snapshot([win({ used: 100, resetsAt: Date.now() - 10_000 })]),
    );
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as { callback: (r: LoopChildResult) => void };
      invokeCount += 1;
      p.callback(iterationResult('real work happened'));
    });

    const state = await startLoop('chat-stale-snapshot');
    try {
      await waitForCondition(() => invokeCount >= 1, 5000);
      expect(invokeCount).toBeGreaterThanOrEqual(1);
      expect(coordinator.getLoop(state.id)?.status).not.toBe('provider-limit');
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it('allows the loop to run normally with quota headroom', async () => {
    let invokeCount = 0;
    coordinator.setQuotaSnapshotProvider(() => snapshot([win({ used: 20 })]));
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as { callback: (r: LoopChildResult) => void };
      invokeCount += 1;
      p.callback(iterationResult('real work happened'));
    });

    const state = await startLoop('chat-headroom');
    try {
      await waitForCondition(() => invokeCount >= 1, 5000);
      expect(invokeCount).toBeGreaterThanOrEqual(1);
      // Did not park/terminate on a provider limit.
      expect(coordinator.getLoop(state.id)?.status).not.toBe('provider-limit');
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it('records provider-reported iteration cost instead of a flat token estimate', async () => {
    coordinator.setQuotaSnapshotProvider(() => snapshot([win({ used: 20 })]));
    coordinator.on('loop:invoke-iteration', async (payload: unknown) => {
      const p = payload as { callback: (r: LoopChildResult) => void; prompt?: string };
      const scripted = new ScriptedCliAdapter();
      scripted.enqueueTurn(tokenPacedTurn('billable work happened', {
        inputTokens: 800_000,
        outputTokens: 100_000,
        cacheReadTokens: 50_000,
        cacheWriteTokens: 40_000,
        reasoningTokens: 10_000,
        cost: 0.42,
        contextWindowTokens: 1_000_000,
        contextSteps: 1,
      }));
      const response = await scripted.sendMessage({ role: 'user', content: p.prompt ?? 'loop iteration' });
      p.callback({
        ...iterationResult(response.content, { tokens: response.usage?.totalTokens ?? 0 }),
        costUsd: response.usage?.cost,
      } as LoopChildResult);
    });

    const state = await startLoop('chat-provider-cost', { maxIterations: 1 });
    try {
      await waitForCondition(() => (coordinator.getLoop(state.id)?.totalIterations ?? 0) >= 1, 5000);
      expect(coordinator.getLoop(state.id)?.totalTokens).toBe(1_000_000);
      expect(coordinator.getLoop(state.id)?.totalCostCents).toBe(42);
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });
});

async function startLoop(chatId: string, capOverrides: Partial<ReturnType<typeof defaultLoopConfig>['caps']> = {}) {
  return coordinator.startLoop(chatId, {
    initialPrompt: 'keep going',
    workspaceCwd: workspace,
    caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 3, ...capOverrides },
    blockSanityProbe: { enabled: false },
    completion: {
      ...defaultLoopConfig(workspace, 'x').completion,
      verifyCommand: 'false',
      runVerifyTwice: false,
      requireCompletedFileRename: false,
      crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
    },
  });
}

function win(overrides: Partial<ProviderQuotaWindow>): ProviderQuotaWindow {
  return {
    kind: 'rolling-window',
    id: 'claude.5h',
    label: '5-hour session',
    unit: 'messages',
    used: 0,
    limit: 100,
    remaining: 100,
    resetsAt: null,
    ...overrides,
  };
}

function snapshot(windows: ProviderQuotaWindow[]): ProviderQuotaSnapshot {
  return { provider: 'claude', takenAt: Date.now(), source: 'admin-api', ok: true, windows };
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('condition was not met before timeout');
}

function iterationResult(output: string, overrides?: Partial<LoopChildResult>): LoopChildResult {
  return {
    childInstanceId: null,
    output,
    tokens: 1,
    filesChanged: [],
    toolCalls: [],
    errors: [],
    testPassCount: null,
    testFailCount: null,
    exitedCleanly: true,
    ...overrides,
  };
}
