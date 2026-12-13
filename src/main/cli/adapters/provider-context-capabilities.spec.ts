import { describe, expect, it, vi } from 'vitest';
import type { ProviderContextCapabilities } from '@contracts/types/context-evidence';
import { ClaudeCliAdapter } from './claude-cli-adapter';
import { CodexCliAdapter } from './codex-cli-adapter';
import { AntigravityCliAdapter } from './antigravity-cli-adapter';
import { createCopilotAdapter } from './adapter-factory';

const postRetentionBase = {
  toolResultControl: 'post-retention',
  toolResultVisibility: 'full',
  cumulativeReporting: 'available',
} as const;

const expected = {
  codexAppServer: {
    ...postRetentionBase,
    transcriptControl: 'native-compaction',
    occupancyReporting: 'current',
    interruptProof: 'observed',
    compactionProof: 'observed',
    sameThreadContinuation: true,
    providerAutoCompaction: 'inline',
  },
  codexExec: {
    ...postRetentionBase,
    transcriptControl: 'none',
    occupancyReporting: 'aggregate-only',
    interruptProof: 'none',
    compactionProof: 'none',
    sameThreadContinuation: false,
  },
  claudeResident: {
    ...postRetentionBase,
    transcriptControl: 'none',
    occupancyReporting: 'current',
    interruptProof: 'acknowledged-only',
    compactionProof: 'observed',
    sameThreadContinuation: true,
  },
  claudeNonresident: {
    ...postRetentionBase,
    transcriptControl: 'none',
    occupancyReporting: 'aggregate-only',
    interruptProof: 'none',
    compactionProof: 'none',
    sameThreadContinuation: false,
  },
  antigravityStateless: {
    toolResultControl: 'none',
    toolResultVisibility: 'none',
    cumulativeReporting: 'none',
    transcriptControl: 'none',
    occupancyReporting: 'none',
    interruptProof: 'none',
    compactionProof: 'none',
    sameThreadContinuation: false,
  },
  copilotAcp: {
    ...postRetentionBase,
    transcriptControl: 'none',
    occupancyReporting: 'aggregate-only',
    interruptProof: 'none',
    compactionProof: 'none',
    sameThreadContinuation: false,
  },
} satisfies Record<string, ProviderContextCapabilities>;

/**
 * Every Copilot spawn requires a resolved account route — the factory fails
 * closed without one. The legacy profile keeps the pre-existing Copilot home,
 * so this changes nothing these tests assert.
 */
const COPILOT_TEST_ROUTE = {
  profileId: 'legacy',
  source: 'legacy',
  executionNodeId: 'local',
} as const;

describe('provider context-capability matrix', () => {
  it('locks Codex app-server and exec to different proof-backed capabilities', () => {
    const adapter = new CodexCliAdapter();

    expect(adapter.getContextCapabilities()).toEqual(expected.codexExec);

    (adapter as unknown as { useAppServer: boolean }).useAppServer = true;
    expect(adapter.getContextCapabilities()).toEqual(expected.codexAppServer);
  });

  it('declares pre-retention tool results after the isolated app-server output limit applies', () => {
    const adapter = new CodexCliAdapter();
    (adapter as unknown as { useAppServer: boolean }).useAppServer = true;
    (adapter as unknown as { appServerClient: { getOutputLimitState: () => string } }).appServerClient = {
      getOutputLimitState: () => 'applied',
    };

    expect(adapter.getContextCapabilities().toolResultControl).toBe('pre-retention');
    expect(adapter.getContextCapabilities()).toMatchObject({
      occupancyReporting: 'current',
      transcriptControl: 'native-compaction',
    });
  });

  it('drops Codex app-server proof after terminate, runtime exit, or unavailable fallback', async () => {
    const terminated = new CodexCliAdapter();
    (terminated as unknown as { useAppServer: boolean }).useAppServer = true;
    await terminated.terminate();
    expect(terminated.getContextCapabilities()).toEqual(expected.codexExec);

    const exited = new CodexCliAdapter();
    (exited as unknown as { useAppServer: boolean }).useAppServer = true;
    (exited as unknown as { handleAppServerRuntimeExit(error: Error | null): void })
      .handleAppServerRuntimeExit(new Error('synthetic disconnect'));
    expect(exited.getContextCapabilities()).toEqual(expected.codexExec);

    const fallback = new CodexCliAdapter();
    (fallback as unknown as { useAppServer: boolean }).useAppServer = true;
    vi.spyOn(fallback, 'checkStatus').mockResolvedValue({
      available: true,
      metadata: { appServerAvailable: false },
    });
    await fallback.spawn();
    expect(fallback.getContextCapabilities()).toEqual(expected.codexExec);
    await fallback.terminate();
  });

  it('locks Claude compaction observation separately from interrupt acknowledgement and drops proof without residency', () => {
    const adapter = new ClaudeCliAdapter({ residentClaude: true });

    expect(adapter.getContextCapabilities()).toEqual(expected.claudeNonresident);

    adapter.getAdapterCapabilities = () => ({
      residentSession: true,
      liveInterrupt: true,
      liveSteer: true,
    });
    expect(adapter.getContextCapabilities()).toEqual(expected.claudeResident);
    expect(adapter.getContextCapabilities().interruptProof).toBe('acknowledged-only');

    adapter.getAdapterCapabilities = () => ({
      residentSession: false,
      liveInterrupt: false,
      liveSteer: false,
    });
    expect(adapter.getContextCapabilities()).toEqual(expected.claudeNonresident);
  });

  it('locks stateless Antigravity to the unproven default', () => {
    const adapter = new AntigravityCliAdapter();

    expect(adapter.getContextCapabilities()).toEqual(expected.antigravityStateless);
  });

  it('locks the factory-produced Copilot ACP adapter without upgrading generic ACP', () => {
    const adapter = createCopilotAdapter({
      workingDirectory: '/tmp',
      copilotAccountRoute: COPILOT_TEST_ROUTE,
    });

    expect(adapter.getName()).toBe('copilot-acp');
    expect(adapter.getContextCapabilities()).toEqual(expected.copilotAcp);
  });

  it('never treats provider thread/session identifiers as proof', () => {
    const codex = new CodexCliAdapter();
    const antigravity = new AntigravityCliAdapter();
    const copilot = createCopilotAdapter({
      workingDirectory: '/tmp',
      copilotAccountRoute: COPILOT_TEST_ROUTE,
    });

    for (const adapter of [codex, antigravity, copilot]) {
      const before = adapter.getContextCapabilities();
      adapter.setSessionId('provider-returned-thread-or-session-id');
      expect(adapter.getContextCapabilities()).toEqual(before);
      expect(adapter.getContextCapabilities().interruptProof).toBe('none');
      expect(adapter.getContextCapabilities().compactionProof).toBe('none');
    }
  });
});
