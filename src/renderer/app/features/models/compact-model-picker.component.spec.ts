import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { By } from '@angular/platform-browser';
import { AioTooltipDirective } from '../../shared/tooltip/aio-tooltip.directive';
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import {
  CompactModelPickerComponent,
  filterLocalModelsForSelectedNode,
} from './compact-model-picker.component';
import { InstanceStore } from '../../core/state/instance.store';
import { ChatStore } from '../../core/state/chat.store';
import { ProviderStateService } from '../../core/services/provider-state.service';
import { UsageStore } from '../../core/state/usage.store';
import {
  getModelsForProvider,
  type ModelDisplayInfo,
  type ReasoningEffort,
} from '../../../../shared/types/provider.types';
import type { ChatRecord } from '../../../../shared/types/chat.types';
import type { PendingSelection } from './compact-model-picker.types';
import type { UnifiedSelection } from './model-selection.types';
import { DynamicModelCatalogService } from './dynamic-model-catalog.service';
import { UnifiedCatalogStore } from './unified-catalog.store';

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

describe('CompactModelPickerComponent', () => {
  let fixture: ComponentFixture<CompactModelPickerComponent>;

  const selectedInstance = signal<unknown>(null);
  const instanceStore = {
    selectedInstance,
    changeModel: vi.fn(async () => undefined),
    changeAgentMode: vi.fn(async () => undefined),
  };
  const providerState = { selectedProvider: signal('claude') };
  const usageStore = { record: vi.fn(async () => undefined) };
  const chatStore = {
    setProvider: vi.fn(async () => undefined),
    setModel: vi.fn(async () => undefined),
    setReasoning: vi.fn(async () => undefined),
  };
  let unifiedModelsByProvider: Record<string, ModelDisplayInfo[]>;
  const dynamicCatalog = {
    ensureLoaded: vi.fn(),
    modelsFor: vi.fn((provider: string) => getModelsForProvider(provider)),
  };
  const unifiedCatalog = {
    ensureLoaded: vi.fn(),
    displayModelsForProvider: vi.fn((provider: string) => unifiedModelsByProvider[provider] ?? []),
    lastBuiltAt: signal<number | null>(null),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    selectedInstance.set(null);
    unifiedModelsByProvider = { codex: [
      { id: 'gpt-5.5', name: 'GPT-5.5', tier: 'powerful', reasoning: { supportedEfforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium' } },
      { id: 'gpt-5.5-mini', name: 'GPT-5.5 Mini', tier: 'fast', reasoning: { supportedEfforts: ['low', 'medium', 'high'], defaultEffort: 'medium' } },
    ] };
    unifiedCatalog.lastBuiltAt.set(null);
    TestBed.configureTestingModule({
      imports: [CompactModelPickerComponent],
      providers: [
        { provide: InstanceStore, useValue: instanceStore },
        { provide: ChatStore, useValue: chatStore },
        { provide: ProviderStateService, useValue: providerState },
        { provide: UsageStore, useValue: usageStore },
        { provide: DynamicModelCatalogService, useValue: dynamicCatalog },
        { provide: UnifiedCatalogStore, useValue: unifiedCatalog },
      ],
    });
    fixture = TestBed.createComponent(CompactModelPickerComponent);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders one chip showing provider, model, and chevron', () => {
    fixture.componentRef.setInput('mode', 'live-instance');
    fixture.componentRef.setInput('chat', chatRecord({ provider: 'claude', model: 'sonnet' }));
    fixture.detectChanges();

    const chips = fixture.nativeElement.querySelectorAll('.compact-picker__chip');
    expect(chips.length).toBe(1);

    const labels = Array.from(fixture.nativeElement.querySelectorAll('.compact-picker__label'))
      .map((el) => (el as HTMLElement).textContent?.trim());
    // First label is provider name, second is model name.
    expect(labels[0]).toBe('Claude');
    expect(labels[1]).toBe('Sonnet latest');

    const chevron = fixture.nativeElement.querySelector('.compact-picker__chevron');
    expect(chevron).not.toBeNull();
  });

  it('uses unified catalog rows for strict-provider catalog-only selected models', () => {
    unifiedModelsByProvider['claude'] = [
      { id: 'claude-future-opus', name: 'Future Opus', tier: 'powerful', family: 'Opus' },
    ];
    fixture.componentRef.setInput('mode', 'live-instance');
    fixture.componentRef.setInput('chat', chatRecord({
      provider: 'claude',
      model: 'claude-future-opus',
    }));
    fixture.detectChanges();

    const labels = Array.from(fixture.nativeElement.querySelectorAll('.compact-picker__label'))
      .map((el) => (el as HTMLElement).textContent?.trim());
    expect(labels[1]).toBe('Future Opus');
    expect(dynamicCatalog.modelsFor).not.toHaveBeenCalled();
  });

  it('shows provider-default thinking and updates to the explicit level', () => {
    fixture.componentRef.setInput('mode', 'live-instance');
    fixture.componentRef.setInput('chat', chatRecord({ provider: 'claude', model: 'sonnet', reasoningEffort: null }));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.compact-picker__reasoning-suffix')?.textContent)
      .toContain('Thinking: Provider default');

    fixture.componentRef.setInput('chat', chatRecord({ provider: 'claude', model: 'sonnet', reasoningEffort: 'high' }));
    fixture.detectChanges();
    const suffix = fixture.nativeElement.querySelector('.compact-picker__reasoning-suffix') as HTMLElement;
    expect(suffix?.textContent).toContain('High');
  });

  describe('the note on the chip about what the chosen effort costs', () => {
    function chipNote(): string | null {
      return fixture.debugElement
        .query(By.directive(AioTooltipDirective))
        .injector.get(AioTooltipDirective)
        .appTooltip() ?? null;
    }

    it('warns that Max uses much more of the allowance', () => {
      fixture.componentRef.setInput('mode', 'live-instance');
      fixture.componentRef.setInput('chat', chatRecord({ provider: 'claude', model: 'sonnet', reasoningEffort: 'max' }));
      fixture.detectChanges();

      expect(chipNote()).toBe(
        'Max: Thinks as long as it can on every step and uses much more of your allowance. Keep it for the hardest problems.',
      );
    });

    it('warns that Workflow splits the work across helpers that each use their own allowance', () => {
      fixture.componentRef.setInput('mode', 'live-instance');
      fixture.componentRef.setInput('chat', chatRecord({ provider: 'claude', model: 'sonnet', reasoningEffort: 'workflow' }));
      fixture.detectChanges();

      expect(chipNote()).toBe(
        'Workflow: Splits every task across many helper agents; each one uses its own allowance.',
      );
    });

    it('has nothing to add when the provider decides the effort', () => {
      fixture.componentRef.setInput('mode', 'live-instance');
      fixture.componentRef.setInput('chat', chatRecord({ provider: 'claude', model: 'sonnet', reasoningEffort: null }));
      fixture.detectChanges();

      expect(chipNote()).toBeNull();
    });

    it('leaves the explanation to the disabled-reason text when the picker is locked', () => {
      fixture.componentRef.setInput('mode', 'live-instance');
      fixture.componentRef.setInput('chat', chatRecord({ provider: 'claude', model: 'sonnet', reasoningEffort: 'max' }));
      fixture.componentRef.setInput('disabledReason', 'Model changes are only available while the instance is waiting');
      fixture.detectChanges();

      expect(chipNote()).toBeNull();
    });
  });

  it.each([
    { provider: 'codex', reasoning: null, expected: 'Thinking: Provider default' },
    { provider: 'codex', reasoning: 'ultra', expected: 'Thinking: Ultra' },
    { provider: 'codex', reasoning: 'none', expected: 'Thinking: Off' },
    { provider: 'antigravity', reasoning: null, expected: null },
  ] as const)('renders pending thinking for $provider / $reasoning', ({ provider, reasoning, expected }) => {
    fixture.componentRef.setInput('mode', 'pending-create');
    fixture.componentRef.setInput('selection', { provider, model: 'test-model', reasoning });
    fixture.detectChanges();
    const suffix = fixture.nativeElement.querySelector('.compact-picker__reasoning-suffix');
    if (expected) expect(suffix?.textContent).toContain(expected);
    else expect(suffix).toBeNull();
  });

  it('opens the unified menu when the chip is clicked', () => {
    fixture.componentRef.setInput('mode', 'live-instance');
    fixture.componentRef.setInput('chat', chatRecord());
    fixture.detectChanges();

    const chip = fixture.nativeElement.querySelector('.compact-picker__chip') as HTMLButtonElement;
    chip.click();
    fixture.detectChanges();
    expect(chip.getAttribute('aria-expanded')).toBe('true');
  });

  it('disables the chip and refuses to open when disabledReason is set', () => {
    fixture.componentRef.setInput('mode', 'live-instance');
    fixture.componentRef.setInput('chat', chatRecord());
    fixture.componentRef.setInput('disabledReason', 'Busy — try again when idle');
    fixture.detectChanges();

    const chip = fixture.nativeElement.querySelector('.compact-picker__chip') as HTMLButtonElement;
    expect(chip.disabled).toBe(false);
    expect(chip.getAttribute('aria-disabled')).toBe('true');
    expect(chip.hasAttribute('title')).toBe(false);
    const matches = chip.matches.bind(chip);
    vi.spyOn(chip, 'matches').mockImplementation(selector => selector === ':focus-visible' || matches(selector));
    chip.dispatchEvent(new FocusEvent('focus'));
    fixture.detectChanges();
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('Busy — try again when idle');

    chip.click();
    fixture.detectChanges();
    expect(chip.getAttribute('aria-expanded')).toBe('false');

    // Re-enabling lets it open again.
    fixture.componentRef.setInput('disabledReason', null);
    fixture.detectChanges();
    expect(chip.disabled).toBe(false);
    expect(chip.hasAttribute('aria-disabled')).toBe(false);
    chip.click();
    fixture.detectChanges();
    expect(chip.getAttribute('aria-expanded')).toBe('true');
  });

  it('chip stays clickable even when the chat is locked-on-messages', () => {
    // Locking is now applied at the menu level (per-provider rows) rather
    // than at the chip — clicking the chip must still open the menu so the
    // user can change model/reasoning within the same provider after the
    // first message.
    fixture.componentRef.setInput('mode', 'live-instance');
    fixture.componentRef.setInput('chat', chatRecord({ provider: 'claude' }));
    fixture.componentRef.setInput('hasMessages', true);
    fixture.detectChanges();

    const chip = fixture.nativeElement.querySelector('.compact-picker__chip') as HTMLButtonElement;
    expect(chip.disabled).toBe(false);
    chip.click();
    fixture.detectChanges();
    expect(chip.getAttribute('aria-expanded')).toBe('true');
  });

  it('exposes the blocked picker reason to keyboard focus without opening the menu', () => {
    fixture.componentRef.setInput('disabledReason', 'Wait for the session to finish recovering.');
    fixture.detectChanges();
    const chip = fixture.nativeElement.querySelector('.compact-picker__chip') as HTMLButtonElement;
    const matches = chip.matches.bind(chip);
    vi.spyOn(chip, 'matches').mockImplementation(value => value === ':focus-visible' || matches(value));
    chip.focus();
    fixture.detectChanges();
    expect(document.activeElement).toBe(chip);
    expect(chip.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(chip.getAttribute('aria-describedby')!)?.textContent)
      .toContain('Wait for the session to finish recovering.');
    chip.click();
    fixture.detectChanges();
    expect(chip.getAttribute('aria-expanded')).toBe('false');
  });

  it('emits selectionChange in pending-create mode when a model is committed', async () => {
    fixture.componentRef.setInput('mode', 'pending-create');
    fixture.componentRef.setInput('selection', {
      provider: 'codex',
      model: null,
      reasoning: null,
    } satisfies PendingSelection);
    fixture.detectChanges();

    const emitted: PendingSelection[] = [];
    fixture.componentInstance.selectionChange.subscribe((s) => emitted.push(s));

    // Simulate the unified menu emitting a model selection within the
    // currently-selected provider (codex).
    await (fixture.componentInstance as unknown as {
      onUnifiedSelect: (s: UnifiedSelection) => Promise<void>;
    }).onUnifiedSelect({ kind: 'model', provider: 'codex', modelId: 'gpt-5.5' });

    expect(emitted).toEqual([
      { provider: 'codex', model: 'gpt-5.5', reasoning: 'high' },
    ]);
    // pending-create should NOT touch chatStore.
    expect(chatStore.setModel).not.toHaveBeenCalled();
  });

  it.each([
    { reasoning: { supportedEfforts: ['low', 'medium'] as const, defaultEffort: 'medium' as const }, expected: 'medium' },
    { reasoning: undefined, expected: null },
  ])('commits a supported model default or provider default when metadata is missing', async ({ reasoning, expected }) => {
    unifiedModelsByProvider['codex'] = [{ id: 'limited-model', name: 'Limited', tier: 'fast',
      ...(reasoning ? { reasoning: { ...reasoning, supportedEfforts: [...reasoning.supportedEfforts] } } : {}),
    }];
    fixture.componentRef.setInput('mode', 'pending-create');
    fixture.componentRef.setInput('selection', { provider: 'codex', model: null, reasoning: null });
    fixture.detectChanges();
    const emitted: PendingSelection[] = [];
    fixture.componentInstance.selectionChange.subscribe(s => emitted.push(s));
    await (fixture.componentInstance as unknown as {
      onUnifiedSelect: (s: UnifiedSelection) => Promise<void>;
    }).onUnifiedSelect({ kind: 'model', provider: 'codex', modelId: 'limited-model' });
    expect(emitted).toEqual([{ provider: 'codex', model: 'limited-model', reasoning: expected }]);
  });

  it.each([true, false])('selects Astra at medium with catalog capabilities: %s', async (hasCapabilities) => {
    unifiedModelsByProvider['codex'] = [{ id: 'gpt-6-astra', name: 'Astra', tier: 'powerful',
      ...(hasCapabilities ? { reasoning: { supportedEfforts: ['low', 'medium', 'high', 'ultra'] as ReasoningEffort[], defaultEffort: 'medium' as const } } : {}),
    }];
    fixture.componentRef.setInput('mode', 'pending-create');
    fixture.componentRef.setInput('selection', { provider: 'codex', model: 'gpt-5.5', reasoning: 'high' });
    fixture.detectChanges();
    const emitted: PendingSelection[] = [];
    fixture.componentInstance.selectionChange.subscribe(s => emitted.push(s));
    const picker = fixture.componentInstance as unknown as {
      onUnifiedSelect: (s: UnifiedSelection) => Promise<void>;
      reasoningOptionsForProviderFn: (provider: string, model: ModelDisplayInfo) => { id: string; isDefault?: boolean; costNote?: string }[];
    };
    await picker.onUnifiedSelect({ kind: 'model', provider: 'codex', modelId: 'gpt-6-astra' });
    fixture.detectChanges();
    expect(emitted).toEqual([{ provider: 'codex', model: 'gpt-6-astra', reasoning: 'medium' }]);
    expect(fixture.nativeElement.querySelector('.compact-picker__chip')?.textContent).toContain('Thinking: Medium');
    if (hasCapabilities) {
      expect(picker.reasoningOptionsForProviderFn('codex', unifiedModelsByProvider['codex'][0])
        .filter(option => option.isDefault).map(option => option.id)).toEqual(['medium']);
      // The short cost note reaches the menu, so Ultra says what it costs before it is chosen.
      expect(picker.reasoningOptionsForProviderFn('codex', unifiedModelsByProvider['codex'][0])
        .find(option => option.id === 'ultra')?.costNote).toBe('may start helpers, much more allowance');
    }
  });

  it('cross-provider model commit restores provider default reasoning', async () => {
    fixture.componentRef.setInput('mode', 'pending-create');
    fixture.componentRef.setInput('selection', {
      provider: 'codex',
      model: 'gpt-5.5',
      reasoning: 'high',
    } satisfies PendingSelection);
    fixture.detectChanges();

    const emitted: PendingSelection[] = [];
    fixture.componentInstance.selectionChange.subscribe((s) => emitted.push(s));

    await (fixture.componentInstance as unknown as {
      onUnifiedSelect: (s: UnifiedSelection) => Promise<void>;
    }).onUnifiedSelect({ kind: 'model', provider: 'claude', modelId: 'sonnet' });

    expect(emitted).toEqual([
      { provider: 'claude', model: 'sonnet', reasoning: 'high' },
    ]);
  });

  it('live provider row commits the unified-catalog default model with default reasoning', async () => {
    unifiedModelsByProvider['codex'] = [
      { id: 'gpt-live-codex', name: 'Live Codex', tier: 'powerful', family: 'GPT', reasoning: { supportedEfforts: ['low', 'high'] } },
      { id: 'gpt-5.5', name: 'GPT 5.5', tier: 'balanced', family: 'GPT' },
    ];
    fixture.componentRef.setInput('mode', 'live-instance');
    fixture.componentRef.setInput('chat', chatRecord({ provider: 'claude', model: 'sonnet', reasoningEffort: null }));
    fixture.detectChanges();

    await (fixture.componentInstance as unknown as {
      onUnifiedSelect: (s: UnifiedSelection) => Promise<void>;
    }).onUnifiedSelect({ kind: 'provider', provider: 'codex' });

    expect(chatStore.setProvider).toHaveBeenCalledWith('chat-1', 'codex');
    expect(chatStore.setModel).toHaveBeenCalledWith('chat-1', 'gpt-live-codex');
    expect(chatStore.setReasoning).toHaveBeenCalledWith('chat-1', 'high');
  });

  it('live model row commits the selected model and restores provider default reasoning', async () => {
    fixture.componentRef.setInput('mode', 'live-instance');
    fixture.componentRef.setInput('chat', chatRecord({
      provider: 'codex',
      model: 'gpt-5.2',
      reasoningEffort: 'medium',
    }));
    fixture.detectChanges();

    await (fixture.componentInstance as unknown as {
      onUnifiedSelect: (s: UnifiedSelection) => Promise<void>;
    }).onUnifiedSelect({ kind: 'model', provider: 'codex', modelId: 'gpt-5.5-mini' });

    expect(chatStore.setProvider).not.toHaveBeenCalled();
    expect(chatStore.setModel).toHaveBeenCalledWith('chat-1', 'gpt-5.5-mini');
    expect(chatStore.setReasoning).toHaveBeenCalledWith('chat-1', 'high');
  });

  it('reasoning-leaf commit emits provider+model+reasoning together', async () => {
    fixture.componentRef.setInput('mode', 'pending-create');
    fixture.componentRef.setInput('selection', {
      provider: 'claude',
      model: 'sonnet',
      reasoning: null,
    } satisfies PendingSelection);
    fixture.detectChanges();

    const emitted: PendingSelection[] = [];
    fixture.componentInstance.selectionChange.subscribe((s) => emitted.push(s));

    await (fixture.componentInstance as unknown as {
      onUnifiedSelect: (s: UnifiedSelection) => Promise<void>;
    }).onUnifiedSelect({
      kind: 'reasoning',
      provider: 'claude',
      modelId: 'opus',
      level: 'high',
    });

    expect(emitted).toEqual([
      { provider: 'claude', model: 'opus', reasoning: 'high' },
    ]);
  });

  it('emits a local-model runtime target when a local-model row is selected', async () => {
    const selectorId = 'lm://worker-node/node-win/ollama/ollama/qwen';
    unifiedModelsByProvider['local-model'] = [
      { id: selectorId, name: 'qwen on windows-pc', tier: 'balanced', family: 'Ollama' },
    ];
    fixture.componentRef.setInput('mode', 'pending-create');
    fixture.componentRef.setInput('providers', ['local-model']);
    fixture.componentRef.setInput('selection', {
      provider: 'local-model',
      model: null,
      reasoning: null,
    } satisfies PendingSelection);
    fixture.detectChanges();

    const emitted: PendingSelection[] = [];
    fixture.componentInstance.selectionChange.subscribe((s) => emitted.push(s));

    await (fixture.componentInstance as unknown as {
      onUnifiedSelect: (s: UnifiedSelection) => Promise<void>;
    }).onUnifiedSelect({ kind: 'model', provider: 'local-model', modelId: selectorId });

    expect(emitted[0]).toMatchObject({
      provider: 'local-model',
      model: selectorId,
      reasoning: null,
      modelRuntimeTarget: {
        kind: 'local-model',
        source: 'worker-node',
        nodeId: 'node-win',
        nodeName: 'windows-pc',
        endpointProvider: 'ollama',
        endpointId: 'ollama',
        modelId: 'qwen',
      },
    });
  });

  it('filters local-model rows to the selected draft node when provided', () => {
    const nodeWinSelector = 'lm://worker-node/node-win/ollama/ollama/qwen';
    const nodeMacSelector = 'lm://worker-node/node-mac/ollama/ollama/qwen';
    const localSelector = 'lm://this-device/ollama/ollama/llama3';
    const models: ModelDisplayInfo[] = [
      { id: nodeWinSelector, name: 'qwen on windows-pc', tier: 'balanced', family: 'Ollama' },
      { id: nodeMacSelector, name: 'qwen on mac-mini', tier: 'balanced', family: 'Ollama' },
      { id: localSelector, name: 'llama3 on This device', tier: 'balanced', family: 'Ollama' },
    ];

    expect(filterLocalModelsForSelectedNode(models, null).map((model) => model.id)).toEqual([
      nodeWinSelector,
      nodeMacSelector,
      localSelector,
    ]);
    expect(filterLocalModelsForSelectedNode(models, 'node-mac').map((model) => model.id)).toEqual([
      nodeMacSelector,
    ]);
  });

  it('provider-only commit clears reasoning and picks the primary default model', async () => {
    fixture.componentRef.setInput('mode', 'pending-create');
    fixture.componentRef.setInput('selection', {
      provider: 'claude',
      model: 'sonnet',
      reasoning: 'high',
    } satisfies PendingSelection);
    fixture.detectChanges();

    const emitted: PendingSelection[] = [];
    fixture.componentInstance.selectionChange.subscribe((s) => emitted.push(s));

    await (fixture.componentInstance as unknown as {
      onUnifiedSelect: (s: UnifiedSelection) => Promise<void>;
    }).onUnifiedSelect({ kind: 'provider', provider: 'antigravity' });

    expect(emitted.length).toBe(1);
    const next = emitted[0];
    expect(next.provider).toBe('antigravity');
    expect(next.reasoning).toBeNull();
    // The exact default-model id comes from PROVIDER_MODEL_LIST['antigravity'][0].id.
    expect(next.model).toBeTruthy();
  });

  it('flashes a status pill after commit and clears it after 2 seconds', async () => {
    vi.useFakeTimers();
    fixture.componentRef.setInput('mode', 'live-instance');
    fixture.componentRef.setInput('chat', chatRecord({ provider: 'claude', model: 'sonnet' }));
    fixture.detectChanges();

    await (fixture.componentInstance as unknown as {
      onUnifiedSelect: (s: UnifiedSelection) => Promise<void>;
    }).onUnifiedSelect({ kind: 'model', provider: 'claude', modelId: 'opus' });
    fixture.detectChanges();

    let pill = fixture.nativeElement.querySelector('.compact-picker__status') as HTMLElement;
    expect(pill?.textContent).toContain('Switched to Opus latest');

    vi.advanceTimersByTime(2000);
    fixture.detectChanges();
    pill = fixture.nativeElement.querySelector('.compact-picker__status') as HTMLElement;
    expect(pill).toBeNull();
  });

  it('shows catalog freshness inside the open picker, as plain text rather than a live status region, and keeps it current', () => {
    fixture.destroy();
    vi.useFakeTimers();
    const builtAt = 1_000_000;
    vi.setSystemTime(builtAt);
    unifiedCatalog.lastBuiltAt.set(builtAt);
    fixture = TestBed.createComponent(CompactModelPickerComponent);
    fixture.componentRef.setInput('mode', 'live-instance');
    fixture.componentRef.setInput('chat', chatRecord({ provider: 'claude', model: 'sonnet' }));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.compact-picker__catalog')).toBeNull();
    (fixture.nativeElement.querySelector('.compact-picker__chip') as HTMLButtonElement).click();
    fixture.detectChanges();

    let freshness = document.querySelector('.model-picker-freshness') as HTMLElement;
    expect(freshness?.textContent).toContain('just now');
    expect(freshness.getAttribute('role')).toBeNull();
    expect(freshness.closest('[role="status"]')).toBeNull();

    vi.setSystemTime(builtAt + 60_000);
    vi.advanceTimersByTime(60_000);
    fixture.detectChanges();

    freshness = document.querySelector('.model-picker-freshness') as HTMLElement;
    expect(freshness?.textContent).toContain('2m ago');

    fixture.destroy();
    vi.advanceTimersByTime(60_000);
  });
  it('leaves document Tab behavior unchanged when modal trapping is not requested', async () => {
    fixture.componentRef.setInput('mode', 'pending-create');
    fixture.componentRef.setInput('selection', { provider: 'claude', model: 'sonnet', reasoning: null });
    fixture.detectChanges();
    (fixture.nativeElement.querySelector('.compact-picker__chip') as HTMLButtonElement).click();
    fixture.detectChanges();
    await fixture.whenStable();
    const search = document.querySelector('.model-picker-search__input') as HTMLInputElement;
    expect(document.activeElement).toBe(search);
    const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    search.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

});
