import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProviderRuntimeService, type ProviderRuntimeAdapterCreator } from './provider-runtime-service';
import { ClaudeCliAdapter } from '../cli/adapters/claude-cli-adapter';
import type { CliAdapter, UnifiedSpawnOptions } from '../cli/adapters/adapter-factory';
import type { CliCapabilities, CliStatus } from '../cli/adapters/base-cli-adapter';
import { DEFAULT_SETTINGS } from '../../shared/types/settings.types';
import {
  _resetHardenedModeScopingForTesting,
  setInstanceHardened,
} from '../instance/lifecycle/hardened-mode-scoping';
import { removeInstanceTaskTools, setInstanceTaskTools } from '../instance/lifecycle/task-tools-scoping';

function makeAdapter(name: string): CliAdapter {
  return {
    getName: () => name,
    getCapabilities: (): CliCapabilities => ({
      streaming: true,
      toolUse: false,
      fileAccess: false,
      shellExecution: false,
      multiTurn: true,
      vision: false,
      codeExecution: false,
      contextWindow: 1,
      outputFormats: ['text'],
    }),
    checkStatus: async (): Promise<CliStatus> => ({ available: true }),
    sendMessage: vi.fn(),
    sendMessageStream: vi.fn(),
    parseOutput: vi.fn(),
    sendInput: vi.fn(),
    spawn: vi.fn(),
    terminate: vi.fn(),
    interrupt: vi.fn(),
    getSessionId: vi.fn(),
    setSessionId: vi.fn(),
    isRunning: vi.fn(),
    getPid: vi.fn(),
    getConfig: vi.fn(),
    getSpawnMode: vi.fn(),
    getRuntimeCapabilities: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
    once: vi.fn(),
    emit: vi.fn(),
  } as unknown as CliAdapter;
}

describe('ProviderRuntimeService adapter creation', () => {
  it('keeps task-enabled Claude on the adapter factory path where its process-local registry is available', () => {
    setInstanceTaskTools('task-chat', true);
    try {
      const service = new ProviderRuntimeService({
        registry: { recordAvailable: vi.fn(), recordUnavailable: vi.fn() } as never,
      });
      const adapter = service.createAdapter({ cliType: 'claude', options: { instanceId: 'task-chat', workingDirectory: '/tmp' } });
      if (!(adapter instanceof ClaudeCliAdapter)) throw new Error('Expected the local Claude factory path');
      expect(adapter.getConfig().env?.['CLAUDE_CODE_ENABLE_TODO_TOOLS']).toBe('1');
    } finally {
      removeInstanceTaskTools('task-chat');
    }
  });

  beforeEach(() => _resetHardenedModeScopingForTesting());
  afterEach(() => _resetHardenedModeScopingForTesting());

  it('adds a default-off settings flag', () => {
    expect(DEFAULT_SETTINGS.enableSpawnWorkerOffload).toBe(false);
  });

  it.each<{ name: string; options: UnifiedSpawnOptions }>([
    { name: 'ordinary Claude', options: { workingDirectory: '/repo', instanceId: 'inst-1' } },
    {
      name: 'read-only Claude review with yolo enabled',
      options: {
        workingDirectory: '/repo',
        instanceId: 'review-1',
        readOnlyReview: true,
        yoloMode: true,
        machineSession: 'review',
        maxTurns: 8,
        contextCeilingTokens: 32_000,
      },
    },
  ])('hands $name to the adapter creator unchanged', ({ options }) => {
    const normal = makeAdapter('normal');
    const createAdapter = vi.fn<ProviderRuntimeAdapterCreator>(() => normal);
    const service = new ProviderRuntimeService({
      registry: {
        recordAvailable: vi.fn(),
        recordUnavailable: vi.fn(),
      } as never,
      createAdapter,
    });
    const input = { cliType: 'claude' as const, options };

    expect(service.createAdapter(input)).toBe(normal);
    expect(createAdapter).toHaveBeenCalledExactlyOnceWith(input);
    expect(createAdapter.mock.calls[0][0]).toBe(input);
    expect(createAdapter.mock.calls[0][0].options).toBe(options);
  });

  it('applies Seatbelt to a hardened Claude session', () => {
    setInstanceHardened('hardened-claude', true);
    const service = new ProviderRuntimeService({
      registry: {
        recordAvailable: vi.fn(),
        recordUnavailable: vi.fn(),
      } as never,
    });

    const adapter = service.createAdapter({
      cliType: 'claude',
      options: { workingDirectory: '/repo', instanceId: 'hardened-claude' },
    }) as unknown as { hardenedMode: { writableRoots: string[] } | null };

    expect(adapter.hardenedMode?.writableRoots).toContain('/repo');
  });
});
