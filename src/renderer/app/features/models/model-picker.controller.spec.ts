import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatStore } from '../../core/state/chat.store';
import type { ChatRecord } from '../../../../shared/types/chat.types';
import { ModelPickerController } from './model-picker.controller';
import { ModelUsageMemoryService } from './model-usage-memory.service';

describe('ModelPickerController', () => {
  const chatStore = {
    setProvider: vi.fn(async () => undefined),
    setModel: vi.fn(async () => undefined),
    setReasoning: vi.fn(async () => undefined),
  };
  const modelUsageMemory = {
    record: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.configureTestingModule({
      providers: [
        ModelPickerController,
        { provide: ChatStore, useValue: chatStore },
        { provide: ModelUsageMemoryService, useValue: modelUsageMemory },
      ],
    });
  });

  function chatRecord(overrides: Partial<ChatRecord> = {}): ChatRecord {
    return {
      id: 'chat-1',
      name: 'Picker',
      provider: 'claude',
      model: 'sonnet',
      reasoningEffort: null,
      currentCwd: '/repo',
      projectId: null,
      yolo: false,
      ledgerThreadId: 'thread-1',
      currentInstanceId: null,
      createdAt: 1,
      lastActiveAt: 1,
      archivedAt: null,
      ...overrides,
    };
  }

  it('exposes provider-specific reasoning options for Claude and Codex', () => {
    const controller = TestBed.inject(ModelPickerController);
    controller.setMode('live-instance');
    controller.setChat(chatRecord({ provider: 'claude' }), false);
    TestBed.tick();
    // Claude has no separate "Default" row — High *is* the default, and
    // `xhigh` is surfaced as "Extra" to match Claude's own picker.
    expect(controller.reasoningOptions().map((o) => o.id)).toEqual([
      'low', 'medium', 'high', 'xhigh', 'max', 'workflow',
    ]);
    expect(controller.reasoningOptions().find((o) => o.id === 'high')?.isDefault).toBe(true);
    expect(controller.reasoningOptions().find((o) => o.id === 'xhigh')?.label).toBe('Extra');

    controller.setChat(chatRecord({ provider: 'codex' }), false);
    TestBed.tick();
    expect(controller.reasoningOptions().map((o) => o.id)).toEqual([
      'default',
    ]);
    expect(controller.reasoningOptions()[0]?.isDefault).toBeUndefined();
  });

  it('says in plain words that Max and Workflow use much more of the allowance', () => {
    const controller = TestBed.inject(ModelPickerController);
    const claude = controller.reasoningOptionsForProvider('claude');
    const note = (id: string) => claude.find((option) => option.id === id)?.description;

    expect(note('max')).toBe(
      'Thinks as long as it can on every step and uses much more of your allowance. Keep it for the hardest problems.',
    );
    expect(note('workflow')).toBe(
      'Splits every task across many helper agents; each one uses its own allowance.',
    );
    // The old wording described the setting without ever saying it costs more.
    expect(claude.map((option) => option.description).join(' ')).not.toMatch(/ultracode|session-only/i);
    // Only the costly efforts carry the short note shown in the menu item.
    expect(claude.filter((option) => option.costNote).map((option) => option.id)).toEqual(['max', 'workflow']);
  });

  it('uses model capabilities for Codex options and a supported default', () => {
    const controller = TestBed.inject(ModelPickerController);
    const model = { id: 'gpt-6-astra', name: 'Astra', tier: 'powerful' as const,
      reasoning: { supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const, defaultEffort: 'medium' as const } };
    const options = controller.reasoningOptionsForProvider('codex', {
      ...model, reasoning: { ...model.reasoning, supportedEfforts: [...model.reasoning.supportedEfforts] },
    });
    expect(options.map(o => [o.id, o.label])).toEqual([
      ['default', 'Provider'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'],
      ['xhigh', 'XHigh'], ['max', 'Max'], ['ultra', 'Ultra'],
    ]);
    expect(options.filter(o => o.isDefault).map(o => o.id)).toEqual(['medium']);
    expect(options.find(o => o.id === 'ultra')?.description).toBe('Lets Codex start helper agents by itself; uses much more of your allowance.');
    expect(options.filter(o => o.costNote).map(o => o.id)).toEqual(['ultra']);
    expect(controller.reasoningOptionsForProvider('codex', {
      ...model, reasoning: { supportedEfforts: ['low', 'medium'], defaultEffort: 'medium' },
    }).filter(o => o.isDefault).map(o => o.id)).toEqual(['medium']);
  });

  it('returns no reasoning options for providers that do not support reasoning', () => {
    const controller = TestBed.inject(ModelPickerController);
    controller.setMode('live-instance');
    controller.setChat(chatRecord({ provider: 'antigravity' }), false);
    TestBed.tick();
    expect(controller.reasoningOptions()).toEqual([]);
  });

  it('offers a fixed low/medium/high/xhigh effort set for Copilot', () => {
    const controller = TestBed.inject(ModelPickerController);
    const options = controller.reasoningOptionsForProvider('copilot');
    expect(options.map((o) => o.id)).toEqual(['default', 'low', 'medium', 'high', 'xhigh']);
    // Copilot has no app-level default effort, so no row is badged.
    expect(options.some((o) => o.isDefault)).toBe(false);
  });

  describe('disabledReasonFor', () => {
    it('disables provider switch when chat has messages and provider already set', () => {
      const controller = TestBed.inject(ModelPickerController);
      controller.setMode('live-instance');
      controller.setChat(chatRecord({ provider: 'claude' }), true);

      expect(controller.disabledReasonFor({ provider: 'codex' })).toContain('before the first message');
    });

    it('allows provider switch when chat has no messages', () => {
      const controller = TestBed.inject(ModelPickerController);
      controller.setMode('live-instance');
      controller.setChat(chatRecord({ provider: 'claude' }), false);

      expect(controller.disabledReasonFor({ provider: 'codex' })).toBeUndefined();
    });

    it('rejects model commit when no provider is set', () => {
      const controller = TestBed.inject(ModelPickerController);
      controller.setMode('live-instance');
      controller.setChat(chatRecord({ provider: null }), false);

      expect(controller.disabledReasonFor({ modelId: 'sonnet' })).toBe('Pick a provider first');
    });

    it('rejects reasoning commit when no provider is set', () => {
      const controller = TestBed.inject(ModelPickerController);
      controller.setMode('live-instance');
      controller.setChat(chatRecord({ provider: null }), false);

      expect(controller.disabledReasonFor({ reasoning: 'high' })).toBe('Pick a provider first');
    });

    it('returns undefined for any target in pending-create mode', () => {
      const controller = TestBed.inject(ModelPickerController);
      controller.setMode('pending-create');
      controller.setSelection({ provider: 'claude', model: null, reasoning: null });

      expect(controller.disabledReasonFor({ provider: 'codex' })).toBeUndefined();
      expect(controller.disabledReasonFor({ modelId: 'sonnet' })).toBeUndefined();
      expect(controller.disabledReasonFor({ reasoning: 'high' })).toBeUndefined();
    });
  });

  describe('commitSelection in live-instance mode', () => {
    it('routes provider/model/reasoning through chatStore', async () => {
      const controller = TestBed.inject(ModelPickerController);
      controller.setMode('live-instance');
      controller.setChat(chatRecord({ provider: 'claude', model: 'sonnet', reasoningEffort: null }), false);

      await controller.commitSelection({
        provider: 'codex',
        modelId: 'gpt-5.5',
        reasoning: 'high',
        trackUsage: true,
      });

      expect(chatStore.setProvider).toHaveBeenCalledWith('chat-1', 'codex');
      expect(chatStore.setModel).toHaveBeenCalledWith('chat-1', 'gpt-5.5');
      expect(chatStore.setReasoning).toHaveBeenCalledWith('chat-1', 'high');
      expect(modelUsageMemory.record).toHaveBeenCalledWith('codex', 'gpt-5.5');
    });

    it('model-only target does not call setProvider or setReasoning', async () => {
      const controller = TestBed.inject(ModelPickerController);
      controller.setMode('live-instance');
      controller.setChat(chatRecord({ provider: 'claude', model: 'sonnet' }), false);

      await controller.commitSelection({ modelId: 'opus', trackUsage: true });

      expect(chatStore.setModel).toHaveBeenCalledWith('chat-1', 'opus');
      expect(chatStore.setProvider).not.toHaveBeenCalled();
      expect(chatStore.setReasoning).not.toHaveBeenCalled();
      expect(modelUsageMemory.record).toHaveBeenCalledWith('claude', 'opus');
    });

    it('reasoning-only target does not call setProvider or setModel', async () => {
      const controller = TestBed.inject(ModelPickerController);
      controller.setMode('live-instance');
      controller.setChat(chatRecord({ provider: 'codex', reasoningEffort: null }), false);

      await controller.commitSelection({ reasoning: 'high' });

      expect(chatStore.setReasoning).toHaveBeenCalledWith('chat-1', 'high');
      expect(chatStore.setProvider).not.toHaveBeenCalled();
      expect(chatStore.setModel).not.toHaveBeenCalled();
      expect(modelUsageMemory.record).not.toHaveBeenCalled();
    });

    it('skips chatStore calls when target field already matches the chat', async () => {
      const controller = TestBed.inject(ModelPickerController);
      controller.setMode('live-instance');
      controller.setChat(chatRecord({ provider: 'claude', model: 'sonnet' }), false);

      await controller.commitSelection({ provider: 'claude', modelId: 'sonnet', trackUsage: true });

      expect(chatStore.setProvider).not.toHaveBeenCalled();
      expect(chatStore.setModel).not.toHaveBeenCalled();
      expect(modelUsageMemory.record).not.toHaveBeenCalled();
    });

    it('does not record usage for provider switches without trackUsage', async () => {
      const controller = TestBed.inject(ModelPickerController);
      controller.setMode('live-instance');
      controller.setChat(chatRecord({ provider: 'claude', model: 'sonnet' }), false);

      await controller.commitSelection({ provider: 'codex', modelId: 'gpt-5.5' });

      expect(chatStore.setProvider).toHaveBeenCalledWith('chat-1', 'codex');
      expect(chatStore.setModel).toHaveBeenCalledWith('chat-1', 'gpt-5.5');
      expect(modelUsageMemory.record).not.toHaveBeenCalled();
    });

    it('refuses a disabled target without calling backend', async () => {
      const controller = TestBed.inject(ModelPickerController);
      controller.setMode('live-instance');
      controller.setChat(chatRecord({ provider: 'claude' }), true);

      const ok = await controller.commitSelection({ provider: 'codex' });

      expect(ok).toBe(false);
      expect(chatStore.setProvider).not.toHaveBeenCalled();
    });
  });

  describe('commitSelection in pending-create mode', () => {
    it('forwards merged selection via callback, no chatStore call', async () => {
      const controller = TestBed.inject(ModelPickerController);
      controller.setMode('pending-create');
      controller.setSelection({ provider: 'claude', model: null, reasoning: null });
      const emitted: { provider: string; model: string | null; reasoning: string | null }[] = [];
      controller.setSelectionChangeCallback((s) => emitted.push(s));

      await controller.commitSelection({ modelId: 'opus', reasoning: 'high', trackUsage: true });

      expect(emitted).toEqual([{ provider: 'claude', model: 'opus', reasoning: 'high' }]);
      expect(chatStore.setModel).not.toHaveBeenCalled();
      expect(chatStore.setReasoning).not.toHaveBeenCalled();
      expect(modelUsageMemory.record).toHaveBeenCalledWith('claude', 'opus');
    });

    it('partial target merges with current selection', async () => {
      const controller = TestBed.inject(ModelPickerController);
      controller.setMode('pending-create');
      controller.setSelection({ provider: 'codex', model: 'gpt-5.5', reasoning: 'medium' });
      const emitted: { provider: string; model: string | null; reasoning: string | null }[] = [];
      controller.setSelectionChangeCallback((s) => emitted.push(s));

      await controller.commitSelection({ reasoning: 'high' });

      expect(emitted).toEqual([{ provider: 'codex', model: 'gpt-5.5', reasoning: 'high' }]);
      expect(modelUsageMemory.record).not.toHaveBeenCalled();
    });

    it('forwards local-model runtime targets in pending-create mode', async () => {
      const controller = TestBed.inject(ModelPickerController);
      const modelRuntimeTarget = {
        kind: 'local-model' as const,
        source: 'worker-node' as const,
        selectorId: 'lm://worker-node/node-win/ollama/ollama/qwen',
        nodeId: 'node-win',
        endpointProvider: 'ollama' as const,
        endpointId: 'ollama',
        modelId: 'qwen',
      };
      controller.setMode('pending-create');
      controller.setSelection({ provider: 'claude', model: null, reasoning: null });
      const emitted: unknown[] = [];
      controller.setSelectionChangeCallback((s) => emitted.push(s));

      await controller.commitSelection({
        provider: 'local-model',
        modelId: modelRuntimeTarget.selectorId,
        reasoning: null,
        modelRuntimeTarget,
      });

      expect(emitted).toEqual([{
        provider: 'local-model',
        model: modelRuntimeTarget.selectorId,
        reasoning: null,
        modelRuntimeTarget,
      }]);
    });
  });

  it('mirror effect copies chat into rendering signals', () => {
    const controller = TestBed.inject(ModelPickerController);
    controller.setMode('live-instance');
    controller.setChat(chatRecord({ provider: 'codex', model: 'gpt-5.5', reasoningEffort: 'high' }), false);
    TestBed.tick();

    expect(controller.selectedProviderId()).toBe('codex');
    expect(controller.selectedModelId()).toBe('gpt-5.5');
    expect(controller.selectedReasoningEffort()).toBe('high');
  });

  it('mirror effect copies pending selection into rendering signals', () => {
    const controller = TestBed.inject(ModelPickerController);
    controller.setMode('pending-create');
    controller.setSelection({ provider: 'antigravity', model: 'Gemini 3.8 Flash (High)', reasoning: null });
    TestBed.tick();

    expect(controller.selectedProviderId()).toBe('antigravity');
    expect(controller.selectedModelId()).toBe('Gemini 3.8 Flash (High)');
    expect(controller.selectedReasoningEffort()).toBeNull();
  });

  it('substitutes the provider default for an empty pending model', () => {
    const controller = TestBed.inject(ModelPickerController);
    controller.setMode('pending-create');
    controller.setSelection({ provider: 'claude', model: null, reasoning: null });
    TestBed.tick();

    // An unset model shows the provider's first catalog model so the chip is
    // never blank. Hosts that must not display an unpersisted model (e.g. the
    // automations editor) instead avoid rendering the picker until a model is
    // pinned, rather than asking the picker to behave differently.
    expect(controller.selectedModelId().length).toBeGreaterThan(0);
  });
});
