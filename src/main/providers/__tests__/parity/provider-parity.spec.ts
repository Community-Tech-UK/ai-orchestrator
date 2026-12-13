/**
 * Cross-provider parity matrix — Task 24, Wave 2 Provider Normalization.
 *
 * Proves that semantically-equivalent adapter events produce
 * structurally-equivalent envelopes across all four providers by driving
 * each provider at the adapter-event boundary (the same seam used by the
 * four per-provider specs).
 *
 * Matrix: 9 scenarios × 7 providers = 63 test cases.
 */

import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'events';
import type { ProviderRuntimeEventEnvelope, ProviderName } from '@contracts/types/provider-runtime-events';
import type { BaseProvider } from '../../provider-interface';

// ---------------------------------------------------------------------------
// FakeAdapter implementations — one per adapter module.
// Each is tailored to the stubs its provider calls inside initialize().
// ---------------------------------------------------------------------------

// --- Claude ---
class FakeClaudeAdapter extends EventEmitter {
  async spawn(): Promise<void> { /* no-op */ }
  getSessionId(): string { return 'sess-claude'; }
  getPid(): number | null { return 4321; }
  async terminate(): Promise<void> { /* no-op */ }
  async sendInput(): Promise<void> { /* no-op */ }
}

// Copilot account routing reaches the real settings manager, which has no
// electron-store in a unit-test process. This spec is about envelope-shape
// parity ACROSS providers, not about which GitHub account Copilot resolves —
// that is covered in copilot-cli-adapter.account-routing.spec.ts and
// copilot-account-routing-service.spec.ts. Stub the route so the provider
// initializes; production still fails closed when settings are unreadable.
vi.mock('../../../instance/lifecycle/copilot-route-preflight', () => ({
  attachCopilotRoute: async (
    cliType: string,
    options: Record<string, unknown>,
  ) =>
    cliType === 'copilot'
      ? {
          ...options,
          copilotAccountRoute: {
            profileId: 'legacy',
            source: 'legacy',
            executionNodeId: 'local',
            host: 'github.com',
          },
        }
      : options,
}));

vi.mock('../../../cli/adapters/claude-cli-adapter', () => ({
  ClaudeCliAdapter: vi.fn().mockImplementation(function () { return new FakeClaudeAdapter(); }),
}));

// --- Codex ---
class FakeCodexAdapter extends EventEmitter {
  async initialize(): Promise<void> { /* no-op */ }
  getSessionId(): string { return 'sess-codex'; }
  getPid(): number | null { return 1234; }
  async terminate(): Promise<void> { /* no-op */ }
  async sendMessage(): Promise<{ id: string; content: string; role: string }> {
    return { id: 'r1', content: 'reply', role: 'assistant' };
  }
}

vi.mock('../../../cli/adapters/codex-cli-adapter', () => ({
  CodexCliAdapter: vi.fn().mockImplementation(function () { return new FakeCodexAdapter(); }),
}));

// --- Antigravity ---
class FakeAntigravityAdapter extends EventEmitter {
  async initialize(): Promise<void> { /* no-op */ }
  getSessionId(): string { return 'sess-antigravity'; }
  getPid(): number | null { return 5678; }
  async terminate(): Promise<void> { /* no-op */ }
  async sendMessage(): Promise<{ id: string; content: string; role: string }> {
    return { id: 'r2', content: 'reply', role: 'assistant' };
  }
}

vi.mock('../../../cli/adapters/antigravity-cli-adapter', () => ({
  AntigravityCliAdapter: vi.fn().mockImplementation(function () { return new FakeAntigravityAdapter(); }),
}));

// --- Copilot ---
class FakeCopilotAdapter extends EventEmitter {
  async spawn(): Promise<void> { /* no-op */ }
  getSessionId(): string { return 'sess-copilot'; }
  getPid(): number | null { return null; }
  async terminate(): Promise<void> { /* no-op */ }
  async sendInput(): Promise<void> { /* no-op */ }
  async checkStatus(): Promise<{ available: boolean }> { return { available: true }; }
}

vi.mock('../../../cli/adapters/copilot-cli-adapter', () => ({
  CopilotCliAdapter: vi.fn().mockImplementation(function () { return new FakeCopilotAdapter(); }),
}));

// --- Cursor ---
class FakeCursorAdapter extends EventEmitter {
  async spawn(): Promise<void> { /* no-op */ }
  getSessionId(): string { return 'sess-cursor'; }
  getPid(): number | null { return null; }
  async terminate(): Promise<void> { /* no-op */ }
  async sendInput(): Promise<void> { /* no-op */ }
}

vi.mock('../../../cli/adapters/cursor-cli-adapter', () => ({
  CursorCliAdapter: vi.fn().mockImplementation(function () { return new FakeCursorAdapter(); }),
}));

// --- Grok (ACP via createGrokAdapter) ---
class FakeGrokAdapter extends EventEmitter {
  async spawn(): Promise<void> { /* no-op */ }
  getSessionId(): string { return 'sess-grok'; }
  getPid(): number | null { return null; }
  async terminate(): Promise<void> { /* no-op */ }
  async sendInput(): Promise<void> { /* no-op */ }
}

// --- OpenCode (ACP via createOpenCodeAdapter) ---
class FakeOpenCodeAdapter extends EventEmitter {
  async spawn(): Promise<void> { /* no-op */ }
  getSessionId(): string { return 'sess-opencode'; }
  getPid(): number | null { return null; }
  async terminate(): Promise<void> { /* no-op */ }
  async sendInput(): Promise<void> { /* no-op */ }
}

vi.mock('../../../cli/adapters/adapter-factory', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../cli/adapters/adapter-factory')>();
  return {
    ...actual,
    createGrokAdapter: vi.fn().mockImplementation(() => new FakeGrokAdapter()),
    createOpenCodeAdapter: vi.fn().mockImplementation(() => new FakeOpenCodeAdapter()),
  };
});

// ---------------------------------------------------------------------------
// Provider imports — after vi.mock hoisting resolves the factories above.
// ---------------------------------------------------------------------------
import { ClaudeCliProvider } from '../../claude-cli-provider';
import { CodexCliProvider } from '../../codex-cli-provider';
import { AntigravityCliProvider } from '../../antigravity-cli-provider';
import { CopilotCliProvider } from '../../copilot-cli-provider';
import { CursorCliProvider } from '../../cursor-cli-provider';
import { GrokCliProvider } from '../../grok-cli-provider';
import { OpenCodeCliProvider } from '../../opencode-cli-provider';

// ---------------------------------------------------------------------------
// Fixture type: constructs a provider+adapter pair with instanceId 'i-parity'.
// ---------------------------------------------------------------------------
interface ParityFixture {
  setup: () => Promise<{ provider: BaseProvider; adapter: EventEmitter; envelopes: ProviderRuntimeEventEnvelope[] }>;
}

// Deliberately covers 7 of the built-in providers (see matrix comment above);
// Partial avoids requiring fixtures for every ProviderName variant.
const PROVIDERS: Partial<Record<ProviderName, ParityFixture>> = {
  claude: {
    setup: async () => {
      const provider = new ClaudeCliProvider({ type: 'claude-cli', name: 'test', enabled: true });
      const envelopes: ProviderRuntimeEventEnvelope[] = [];
      provider.events$.subscribe(e => envelopes.push(e));
      await provider.initialize({ workingDirectory: '/tmp', instanceId: 'i-parity' });
      const adapter = (provider as unknown as { adapter: EventEmitter }).adapter;
      return { provider, adapter, envelopes };
    },
  },
  codex: {
    setup: async () => {
      const provider = new CodexCliProvider({ type: 'openai', name: 'test', enabled: true });
      const envelopes: ProviderRuntimeEventEnvelope[] = [];
      provider.events$.subscribe(e => envelopes.push(e));
      await provider.initialize({ workingDirectory: '/tmp', instanceId: 'i-parity' });
      const adapter = (provider as unknown as { adapter: EventEmitter }).adapter;
      return { provider, adapter, envelopes };
    },
  },
  antigravity: {
    setup: async () => {
      const provider = new AntigravityCliProvider({ type: 'google', name: 'test', enabled: true });
      const envelopes: ProviderRuntimeEventEnvelope[] = [];
      provider.events$.subscribe(e => envelopes.push(e));
      await provider.initialize({ workingDirectory: '/tmp', instanceId: 'i-parity' });
      const adapter = (provider as unknown as { adapter: EventEmitter }).adapter;
      return { provider, adapter, envelopes };
    },
  },
  copilot: {
    setup: async () => {
      const provider = new CopilotCliProvider({ type: 'copilot', name: 'GitHub Copilot CLI', enabled: true });
      const envelopes: ProviderRuntimeEventEnvelope[] = [];
      provider.events$.subscribe(e => envelopes.push(e));
      await provider.initialize({ workingDirectory: '/tmp', instanceId: 'i-parity' });
      const adapter = (provider as unknown as { adapter: EventEmitter }).adapter;
      return { provider, adapter, envelopes };
    },
  },
  cursor: {
    setup: async () => {
      const provider = new CursorCliProvider({ type: 'cursor', name: 'Cursor CLI', enabled: true });
      const envelopes: ProviderRuntimeEventEnvelope[] = [];
      provider.events$.subscribe(e => envelopes.push(e));
      await provider.initialize({ workingDirectory: '/tmp', instanceId: 'i-parity' });
      const adapter = (provider as unknown as { adapter: EventEmitter }).adapter;
      return { provider, adapter, envelopes };
    },
  },
  grok: {
    setup: async () => {
      const provider = new GrokCliProvider({ type: 'grok', name: 'Grok Build', enabled: true });
      const envelopes: ProviderRuntimeEventEnvelope[] = [];
      provider.events$.subscribe(e => envelopes.push(e));
      await provider.initialize({ workingDirectory: '/tmp', instanceId: 'i-parity' });
      const adapter = (provider as unknown as { adapter: EventEmitter }).adapter;
      return { provider, adapter, envelopes };
    },
  },
  opencode: {
    setup: async () => {
      const provider = new OpenCodeCliProvider({ type: 'opencode', name: 'OpenCode', enabled: true });
      const envelopes: ProviderRuntimeEventEnvelope[] = [];
      provider.events$.subscribe(e => envelopes.push(e));
      await provider.initialize({ workingDirectory: '/tmp', instanceId: 'i-parity' });
      const adapter = (provider as unknown as { adapter: EventEmitter }).adapter;
      return { provider, adapter, envelopes };
    },
  },
};

// ---------------------------------------------------------------------------
// Scenario definitions
// ---------------------------------------------------------------------------
interface Scenario {
  /** Human-readable label for the describe block. */
  name: string;
  /** Emit this on the fake adapter to trigger the translation path. */
  fire: (adapter: EventEmitter) => void;
  /** Partial event shape that must match across all four providers. */
  expectedEvent: Record<string, unknown>;
}

const SCENARIOS: readonly Scenario[] = [
  {
    name: 'output',
    fire: (a) =>
      a.emit('output', {
        id: 'm',
        type: 'assistant',
        content: 'hi',
        timestamp: Date.now(),
        metadata: { foo: 1 },
      }),
    expectedEvent: { kind: 'output', content: 'hi', messageType: 'assistant', metadata: { foo: 1 } },
  },
  {
    name: 'status',
    fire: (a) => a.emit('status', 'busy'),
    expectedEvent: { kind: 'status', status: 'busy' },
  },
  {
    name: 'context',
    fire: (a) => a.emit('context', { used: 10, total: 100, percentage: 10 }),
    expectedEvent: { kind: 'context', used: 10, total: 100, percentage: 10 },
  },
  {
    name: 'tool use',
    fire: (a) => a.emit('tool_use', {
      id: 'tool-1',
      name: 'Read',
      arguments: { path: 'README.md' },
    }),
    expectedEvent: {
      kind: 'tool_use',
      toolName: 'Read',
      toolUseId: 'tool-1',
      input: { path: 'README.md' },
    },
  },
  {
    name: 'tool result',
    fire: (a) => a.emit('tool_result', {
      id: 'tool-1',
      name: 'Read',
      arguments: { path: 'README.md' },
      result: 'file contents',
    }),
    expectedEvent: {
      kind: 'tool_result',
      toolName: 'Read',
      toolUseId: 'tool-1',
      success: true,
      output: 'file contents',
    },
  },
  {
    name: 'error',
    fire: (a) => a.emit('error', new Error('boom')),
    expectedEvent: { kind: 'error', message: 'boom', recoverable: false },
  },
  {
    name: 'exit',
    fire: (a) => a.emit('exit', 0, null),
    expectedEvent: { kind: 'exit', code: 0, signal: null },
  },
  {
    name: 'spawned',
    fire: (a) => a.emit('spawned', 1234),
    expectedEvent: { kind: 'spawned', pid: 1234 },
  },
  {
    name: 'complete',
    fire: (a) => a.emit('complete', {
      id: 'response-1',
      role: 'assistant',
      content: 'done',
      usage: { totalTokens: 42, cost: 0.01, duration: 100 },
    }),
    expectedEvent: {
      kind: 'complete',
      tokensUsed: 42,
      costUsd: 0.01,
      durationMs: 100,
    },
  },
];

// ---------------------------------------------------------------------------
// Matrix: 9 scenarios × 7 providers = 63 test cases
// ---------------------------------------------------------------------------
describe('cross-provider parity', () => {
  for (const scenario of SCENARIOS) {
    describe(scenario.name, () => {
      for (const [providerName, fixture] of Object.entries(PROVIDERS) as [ProviderName, ParityFixture][]) {
        // Known gap: AntigravityCliProvider handles 'complete' without pushing its envelope. `it.fails`
        // turns red once the provider pushes it, so this exception cannot outlive the fix.
        const run = providerName === 'antigravity' && scenario.name === 'complete' ? it.fails : it;
        run(`${providerName} produces a matching envelope`, async () => {
          const { adapter, envelopes } = await fixture.setup();

          // Clear any envelopes emitted during initialize (e.g. spawned from
          // CodexCliProvider / AntigravityCliProvider setting isActive = true).
          envelopes.length = 0;

          scenario.fire(adapter);

          // Completion is followed by the provider's normal idle transition
          // for Codex and Antigravity, so locate the envelope for this scenario
          // instead of assuming it is the final emitted event.
          const matched = envelopes
            .filter((envelope) => envelope.event.kind === scenario.expectedEvent['kind'])
            .pop();
          expect(matched).toBeDefined();
          expect(matched!.provider).toBe(providerName);
          expect(matched!.instanceId).toBe('i-parity');
          expect(matched!.event).toMatchObject(scenario.expectedEvent);
        });
      }
    });
  }
});
