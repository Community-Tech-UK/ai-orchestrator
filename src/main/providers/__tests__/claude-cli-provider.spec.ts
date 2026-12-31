import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'events';
import { ClaudeCliProvider } from '../claude-cli-provider';
import { ClaudeCliAdapter } from '../../cli/adapters/claude-cli-adapter';
import type { ProviderRuntimeEventEnvelope } from '@contracts/types/provider-runtime-events';
import type { UnifiedSpawnOptions } from '../../cli/adapters/adapter-factory.types';
import type { ResolvedAccountRoute } from '../../../shared/types/provider-account.types';
import { resolveClaudeAccountSpawnEnv } from '../../cli/adapters/account-pool/account-adapter-guards';

class FakeAdapter extends EventEmitter {
  async spawn(): Promise<void> { /* no-op */ }
  getSessionId(): string { return 'sess-1'; }
  getPid(): number | null { return 4321; }
  async terminate(): Promise<void> { /* no-op */ }
  async sendInput(): Promise<void> { /* no-op */ }
}

const pooled = vi.hoisted(() => ({ route: undefined as ResolvedAccountRoute | undefined }));
vi.mock('../../instance/lifecycle/account-route-preflight', () => ({
  attachAccountRoute: async (_cliType: string, options: UnifiedSpawnOptions) => ({ ...options, accountRoute: pooled.route }),
}));

vi.mock('../../cli/adapters/account-pool/account-adapter-guards', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../cli/adapters/account-pool/account-adapter-guards')>();
  return { ...original, resolveClaudeAccountSpawnEnv: vi.fn(original.resolveClaudeAccountSpawnEnv) };
});

vi.mock('../../cli/adapters/claude-cli-adapter', () => ({
  ClaudeCliAdapter: vi.fn().mockImplementation(function () { return new FakeAdapter(); }),
}));

describe('ClaudeCliProvider inline translation', () => {
  let provider: ClaudeCliProvider;
  let adapter: FakeAdapter;
  let envelopes: ProviderRuntimeEventEnvelope[];

  beforeEach(async () => {
    provider = new ClaudeCliProvider({ type: 'claude-cli', name: 'test', enabled: true });
    envelopes = [];
    provider.events$.subscribe(e => envelopes.push(e));
    await provider.initialize({ workingDirectory: '/tmp', instanceId: 'i-1' });
    // Grab the fake adapter the provider constructed.
    adapter = (provider as unknown as { adapter: FakeAdapter }).adapter;
  });

  it('assistant output becomes an output envelope', () => {
    const timestamp = 1713340800000;
    adapter.emit('output', { id: 'm1', type: 'assistant', content: 'hi', timestamp, metadata: { foo: 1 } });
    const last = envelopes.at(-1)!;
    expect(last.provider).toBe('claude');
    expect(last.instanceId).toBe('i-1');
    expect(last.event).toEqual({
      kind: 'output',
      content: 'hi',
      messageType: 'assistant',
      messageId: 'm1',
      timestamp,
      metadata: { foo: 1 },
    });
  });

  it('error becomes an error envelope', () => {
    adapter.emit('error', new Error('boom'));
    expect(envelopes.at(-1)!.event).toEqual({ kind: 'error', message: 'boom', recoverable: false, turnEnding: { reason: 'unknown_error', evidence: 'provider_error' } });
  });

  it('complete becomes a complete envelope', () => {
    adapter.emit('complete', { usage: { totalTokens: 42, cost: 0.25, duration: 500 } });
    expect(envelopes.at(-1)!.event).toEqual({
      kind: 'complete',
      tokensUsed: 42,
      costUsd: 0.25,
      durationMs: 500,
      turnEnding: { reason: 'completed', evidence: 'provider_completed' },
    });
  });

  it('exit becomes an exit envelope and clears isActive', () => {
    adapter.emit('exit', 0, null);
    expect(envelopes.at(-1)!.event).toEqual({ kind: 'exit', code: 0, signal: null });
    expect(provider.isRunning()).toBe(false);
  });

  it('spawned becomes a spawned envelope and sets isActive', () => {
    adapter.emit('spawned', 4321);
    expect(envelopes.at(-1)!.event).toEqual({ kind: 'spawned', pid: 4321 });
    expect(provider.isRunning()).toBe(true);
  });

  it('no legacy EventEmitter emission — emit count stays at 0', () => {
    expect('on' in (provider as unknown as Record<string, unknown>)).toBe(false);
    adapter.emit('output', { id: 'm', type: 'assistant', content: 'x', timestamp: Date.now() });
    expect(envelopes.at(-1)!.event).toMatchObject({ kind: 'output', content: 'x' });
  });
});

describe('ClaudeCliProvider one-shot policy forwarding', () => {
  it.each([true, false, undefined])('preserves explicit persistence choice %s at adapter construction', async noSessionPersistence => {
    vi.mocked(ClaudeCliAdapter).mockClear();
    const provider = new ClaudeCliProvider({ type: 'claude-cli', name: 'fixture', enabled: true });
    try {
      await provider.initialize({ workingDirectory: '/tmp', noSessionPersistence, maxBudgetUsd: 0.25 });
      expect(ClaudeCliAdapter).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ noSessionPersistence, maxBudgetUsd: 0.25 }));
    } finally { await provider.terminate(); }
  });
});

describe('ClaudeCliProvider account pool environment', () => {
  beforeEach(() => {
    pooled.route = undefined;
    vi.mocked(ClaudeCliAdapter).mockClear();
  });

  async function adapterEnv(): Promise<Record<string, string> | undefined> {
    const provider = new ClaudeCliProvider({ type: 'claude-cli', name: 'test', enabled: true });
    await provider.initialize({ workingDirectory: '/tmp' });
    return vi.mocked(ClaudeCliAdapter).mock.calls[0]![0]!.env;
  }

  it('hands the pooled account environment to the adapter', async () => {
    pooled.route = { provider: 'claude', profileId: 'legacy', source: 'default', executionNodeId: 'local' };
    expect(await adapterEnv()).toEqual({ CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '1' });
  });

  it('hands over no environment without a pooled account', async () => {
    expect(await adapterEnv()).toBeUndefined();
  });

  it('tells the adapter which account it runs on, as the factory does, and none for the default sign-in', async () => {
    const options = async () => {
      vi.mocked(ClaudeCliAdapter).mockClear();
      const provider = new ClaudeCliProvider({ type: 'claude-cli', name: 'test', enabled: true });
      await provider.initialize({ workingDirectory: '/tmp' });
      return vi.mocked(ClaudeCliAdapter).mock.calls[0]![0]!;
    };
    pooled.route = { provider: 'claude', profileId: 'ltshared--work-1a2b', source: 'default', executionNodeId: 'local' };
    // The folder itself is the resolver's business (live-test-shared-sign-ins.spec.ts); only the handover is checked here.
    vi.mocked(resolveClaudeAccountSpawnEnv).mockReturnValueOnce({ env: { CLAUDE_CONFIG_DIR: '/tmp/work-1a2b' }, envRemove: [] });
    expect(await options()).toMatchObject({ accountProfileId: 'ltshared--work-1a2b', env: { CLAUDE_CONFIG_DIR: '/tmp/work-1a2b' } });
    pooled.route = { provider: 'claude', profileId: 'legacy', source: 'default', executionNodeId: 'local' };
    expect(await options()).not.toHaveProperty('accountProfileId');
  });
});
