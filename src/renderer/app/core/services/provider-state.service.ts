/**
 * Provider State Service - Shared state for selected provider and model
 *
 * Coordinates between dashboard provider selector and instance creation,
 * and persists selections to settings so they survive app restarts.
 *
 * ## Per-provider model memory
 *
 * Each CLI provider remembers its own last-selected model. Switching from
 * Copilot+Opus to Claude+Sonnet and back to Copilot will restore Opus,
 * not reset to the provider's primary model. The map is persisted in
 * `AppSettings.defaultModelByProvider`; the legacy `defaultModel` field
 * is kept in sync for backward compatibility with code that still reads it.
 */

import { Injectable, signal, computed, inject, effect, untracked } from '@angular/core';
import {
  getPrimaryModelForProvider,
  MAX_MODEL_ID_LENGTH,
  mergeKnownModelCatalogSnapshot,
  normalizeModelForProvider,
  type KnownProviderModelId,
} from '../../../../shared/types/provider.types';
import {
  toAvailableLaunchMode,
  type InstanceLaunchMode,
} from '../../../../shared/types/instance.types';
import { isRetiredGeminiProviderId } from '../../../../shared/utils/retired-gemini-provider';
import { SettingsStore } from '../state/settings.store';
import { SettingsIpcService } from './ipc/settings-ipc.service';

export type ProviderType = 'claude' | 'codex' | 'antigravity' | 'copilot' | 'cursor' | 'grok' | 'opencode' | 'auto';

function normalizeProvider(value: unknown): ProviderType {
  if (value === 'openai') return 'codex';
  // The main process rewrites a saved `gemini` choice; this covers one that arrives before it does.
  if (isRetiredGeminiProviderId(value)) return 'antigravity';
  if (value === 'claude' || value === 'codex' || value === 'antigravity' || value === 'copilot' || value === 'cursor' || value === 'grok' || value === 'opencode' || value === 'auto') {
    return value;
  }
  return 'claude';
}

function isStringRecord(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== 'object') return false;
  for (const v of Object.values(value as Record<string, unknown>)) {
    if (typeof v !== 'string') return false;
  }
  return true;
}

function isBooleanRecord(value: unknown): value is Record<string, boolean> {
  if (!value || typeof value !== 'object') return false;
  for (const v of Object.values(value as Record<string, unknown>)) {
    if (typeof v !== 'boolean') return false;
  }
  return true;
}

function isLaunchMode(value: unknown): value is InstanceLaunchMode {
  return value === 'orchestrated' || value === 'interactive';
}

@Injectable({ providedIn: 'root' })
export class ProviderStateService {
  private settingsStore = inject(SettingsStore);
  private settingsIpc = inject(SettingsIpcService);
  private initialized = false;
  private readonly launchModeStorageKey = 'provider-launch-mode:v1';
  private readonly defaultModel = getPrimaryModelForProvider('claude') ?? 'opus';

  /** Currently selected provider */
  readonly selectedProvider = signal<ProviderType>('claude');

  /** Currently selected model (concrete model id, never 'auto') */
  readonly selectedModel = signal<string>(this.defaultModel);

  /**
   * Last model the user picked for each provider. Lets `setProvider` restore
   * the user's previous selection instead of forcing the provider's primary
   * every time. Persisted to `AppSettings.defaultModelByProvider`.
   */
  private readonly _lastModelByProvider = signal<Record<string, string>>({});
  readonly lastModelByProvider = this._lastModelByProvider.asReadonly();

  /**
   * Last fast-mode preference the user set per provider. Lets a new instance of
   * a provider start with that provider's remembered fast-mode choice instead of
   * the single global default. Persisted to `AppSettings.defaultFastModeByProvider`;
   * a missing entry falls back to `AppSettings.defaultFastMode`.
   */
  private readonly _fastModeByProvider = signal<Record<string, boolean>>({});
  readonly fastModeByProvider = this._fastModeByProvider.asReadonly();

  private readonly _launchModeByProvider = signal<Record<string, InstanceLaunchMode>>(
    this.loadLaunchModeMemory(),
  );

  /** Whether Copilot is the selected provider */
  readonly isCopilot = computed(() => this.selectedProvider() === 'copilot');

  constructor() {
    // Hydrate from persisted settings once. Settings are async-loaded and the
    // store starts on DEFAULT_SETTINGS, so wait for `isInitialized()`:
    // hydrating from the defaults left the per-provider memory empty, and the
    // next pick then persisted that near-empty map over the disk one — erasing
    // every other provider's remembered model (e.g. the OpenCode Token Plan
    // model the quota chip's gate reads) — and reset defaultCli/defaultModel.
    effect(() => {
      const settings = this.settingsStore.settings();
      this.seedCustomModelsIntoKnownCatalog(settings.customModelsByProvider);
      this.seedRememberedModelsIntoKnownCatalog(settings.defaultModelByProvider);
      if (this.initialized || !this.settingsStore.isInitialized()) return;

      const providerByProvider = isStringRecord(settings.defaultModelByProvider)
        ? { ...settings.defaultModelByProvider }
        : {};
      this._lastModelByProvider.set(providerByProvider);

      this._fastModeByProvider.set(
        isBooleanRecord(settings.defaultFastModeByProvider)
          ? { ...settings.defaultFastModeByProvider }
          : {},
      );

      const provider = settings.defaultCli
        ? normalizeProvider(settings.defaultCli)
        : untracked(() => this.selectedProvider());
      const seedModel = this.lookupModelForProvider(provider, settings.defaultModel);
      this.applySelection(provider, seedModel);

      this.initialized = true;
    });

    // Persist provider changes
    effect(() => {
      const provider = this.selectedProvider();
      if (this.initialized) {
        this.settingsIpc.setSetting('defaultCli', provider);
      }
    });

    // Persist model changes — both as the per-provider memory AND as the
    // legacy `defaultModel` field for backward compat.
    effect(() => {
      const model = this.selectedModel();
      if (!this.initialized) return;
      const provider = untracked(() => this.selectedProvider());
      this.settingsIpc.setSetting('defaultModel', model);
      if (provider !== 'auto' && model) {
        this._lastModelByProvider.update((map) => {
          if (map[provider] === model) return map;
          const next = { ...map, [provider]: model };
          // Push the updated map to settings as well (single source of truth).
          this.settingsIpc.setSetting('defaultModelByProvider', next);
          return next;
        });
      }
    });

    // Listen for settings changes from other contexts (multi-window, future
    // remote-config sync, etc.) so this service doesn't go stale.
    this.settingsIpc.onSettingsChanged((data: unknown) => {
      const change = data as { key?: string; value?: unknown; settings?: Record<string, unknown> };
      if (change.key === 'defaultCli' && change.value) {
        this.applySelection(normalizeProvider(change.value), this.selectedModel());
      } else if (change.key === 'defaultModel' && change.value) {
        this.applySelection(this.selectedProvider(), change.value as string);
      } else if (change.key === 'defaultModelByProvider' && isStringRecord(change.value)) {
        this.seedRememberedModelsIntoKnownCatalog(change.value);
        this._lastModelByProvider.set({ ...change.value });
      } else if (change.key === 'defaultFastModeByProvider' && isBooleanRecord(change.value)) {
        this._fastModeByProvider.set({ ...change.value });
      } else if (change.settings) {
        if (isStringRecord(change.settings['defaultModelByProvider'])) {
          this.seedRememberedModelsIntoKnownCatalog(change.settings['defaultModelByProvider']);
          this._lastModelByProvider.set({ ...change.settings['defaultModelByProvider'] });
        }
        if (isBooleanRecord(change.settings['defaultFastModeByProvider'])) {
          this._fastModeByProvider.set({ ...change.settings['defaultFastModeByProvider'] });
        }
        this.applySelection(
          change.settings['defaultCli']
            ? normalizeProvider(change.settings['defaultCli'])
            : this.selectedProvider(),
          typeof change.settings['defaultModel'] === 'string'
            ? (change.settings['defaultModel'] as string)
            : this.selectedModel(),
        );
      }
    });
  }

  /**
   * Set the selected provider. When switching to a different provider, the
   * model is restored from per-provider memory if available, otherwise the
   * provider's primary model is used. Switching to 'auto' preserves the
   * current model so the auto-router has something to fall back to.
   */
  setProvider(provider: ProviderType): void {
    const current = this.selectedProvider();
    if (provider === current) {
      // No-op: keep model selection intact.
      return;
    }

    if (provider === 'auto') {
      // Preserve the current model — auto-router uses it as a hint.
      this.applySelection(provider, this.selectedModel());
      return;
    }

    const remembered = this.lookupModelForProvider(provider, undefined);
    this.applySelection(provider, remembered);
  }

  /**
   * Set the selected model. Normalizes against the current provider's
   * accepted model list. The persistence effect above writes to both
   * `defaultModel` and `defaultModelByProvider[provider]`.
   */
  setModel(model: string): void {
    this.selectedModel.set(this.resolveModel(this.selectedProvider(), model));
  }

  /**
   * Get the last-remembered model for a specific provider, or the primary
   * model if no memory exists. Useful for components that want to preview
   * what the model picker will show without actually switching.
   */
  getLastModelForProvider(provider: ProviderType): string | undefined {
    if (provider === 'auto') {
      return undefined;
    }
    return this.lookupModelForProvider(provider, undefined);
  }

  /**
   * Record a model selection against a specific provider without changing
   * the currently-selected provider/model. Used by the new-session draft
   * composer when the user picks a model for a provider that isn't the
   * current global selection (e.g. drafting a Copilot session while the
   * dashboard is still on Claude).
   */
  rememberModelForProvider(provider: ProviderType, model: string): void {
    if (provider === 'auto' || !model) {
      return;
    }

    this._lastModelByProvider.update((map) => {
      if (map[provider] === model) return map;
      const next = { ...map, [provider]: model };
      if (this.initialized) {
        this.settingsIpc.setSetting('defaultModelByProvider', next);
      }
      return next;
    });
  }

  /**
   * Remembered fast-mode preference for a provider. Falls back to the global
   * `defaultFastMode` when the provider has no per-provider entry. 'auto' has no
   * concrete provider, so it returns the global default.
   */
  getFastModeForProvider(provider: ProviderType): boolean {
    const globalDefault = this.settingsStore.settings().defaultFastMode ?? false;
    if (provider === 'auto') {
      return globalDefault;
    }
    const remembered = this._fastModeByProvider()[provider];
    return typeof remembered === 'boolean' ? remembered : globalDefault;
  }

  /**
   * Record a fast-mode choice against a specific provider (mirrors
   * {@link rememberModelForProvider}). Called when the user toggles fast mode on
   * an instance so future instances of that provider remember the choice.
   */
  rememberFastModeForProvider(provider: ProviderType, fastMode: boolean): void {
    if (provider === 'auto') {
      return;
    }
    this._fastModeByProvider.update((map) => {
      if (map[provider] === fastMode) return map;
      const next = { ...map, [provider]: fastMode };
      if (this.initialized) {
        this.settingsIpc.setSetting('defaultFastModeByProvider', next);
      }
      return next;
    });
  }

  /** Fast-mode preference for a new instance of the currently-selected provider. */
  getFastModeForCreation(): boolean {
    return this.getFastModeForProvider(this.selectedProvider());
  }

  getLaunchModeForProvider(provider: ProviderType): InstanceLaunchMode {
    if (provider !== 'claude') {
      return 'orchestrated';
    }
    return toAvailableLaunchMode(this._launchModeByProvider()[provider] ?? 'orchestrated');
  }

  rememberLaunchModeForProvider(provider: ProviderType, launchMode: InstanceLaunchMode): void {
    if (provider !== 'claude') {
      return;
    }

    this._launchModeByProvider.update((map) => {
      if (map[provider] === launchMode) return map;
      const next = { ...map, [provider]: launchMode };
      this.persistLaunchModeMemory(next);
      return next;
    });
  }

  /**
   * Get the provider for instance creation (converts 'auto' to undefined).
   */
  getProviderForCreation(): ProviderType | undefined {
    const provider = this.selectedProvider();
    return provider === 'auto' ? undefined : provider;
  }

  /**
   * Get the model for instance creation (for all providers).
   */
  getModelForCreation(): string | undefined {
    const provider = this.selectedProvider();
    return provider === 'auto'
      ? undefined
      : this.resolveModel(provider, this.selectedModel());
  }

  private applySelection(provider: ProviderType, model?: string | null): void {
    this.selectedProvider.set(provider);
    this.selectedModel.set(this.resolveModel(provider, model));
  }

  private resolveModel(provider: ProviderType, model?: string | null): string {
    if (provider === 'auto') {
      return model?.trim() || this.selectedModel() || this.defaultModel;
    }

    return normalizeModelForProvider(
      provider,
      model,
      getPrimaryModelForProvider(provider) ?? this.defaultModel,
    ) ?? this.defaultModel;
  }

  /**
   * Pick the best model for `provider`. Tries:
   *   1. Caller-supplied `requested` (used by hydration to honor settings.defaultModel)
   *   2. Last-used model for this provider
   *   3. Provider's primary model
   *
   * The returned id is always a concrete model id, never 'auto' (callers
   * targeting 'auto' should bypass this and pass through the user's choice).
   */
  private lookupModelForProvider(provider: ProviderType, requested?: string): string {
    if (provider === 'auto') {
      return requested?.trim() || this.selectedModel() || this.defaultModel;
    }

    const remembered = this._lastModelByProvider()[provider];
    const candidate = (requested?.trim()) || remembered || getPrimaryModelForProvider(provider) || this.defaultModel;
    return normalizeModelForProvider(
      provider,
      candidate,
      getPrimaryModelForProvider(provider) ?? this.defaultModel,
    ) ?? this.defaultModel;
  }

  private loadLaunchModeMemory(): Record<string, InstanceLaunchMode> {
    if (typeof window === 'undefined') {
      return {};
    }

    try {
      const raw = window.localStorage.getItem(this.launchModeStorageKey);
      if (!raw) {
        return {};
      }

      const parsed = JSON.parse(raw) as Record<string, unknown> | null;
      if (!parsed || typeof parsed !== 'object') {
        return {};
      }

      const claudeMode = parsed['claude'];
      return isLaunchMode(claudeMode) ? { claude: claudeMode } : {};
    } catch {
      return {};
    }
  }

  private persistLaunchModeMemory(map: Record<string, InstanceLaunchMode>): void {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      window.localStorage.setItem(this.launchModeStorageKey, JSON.stringify(map));
    } catch {
      // Keep in-memory launch-mode selection if localStorage is unavailable.
    }
  }

  private seedCustomModelsIntoKnownCatalog(customModelsByProvider: unknown): void {
    if (!customModelsByProvider || typeof customModelsByProvider !== 'object' || Array.isArray(customModelsByProvider)) {
      return;
    }

    const entries: KnownProviderModelId[] = [];
    for (const [provider, models] of Object.entries(customModelsByProvider)) {
      if (!Array.isArray(models)) continue;
      for (const model of models) {
        if (typeof model !== 'string') continue;
        const id = model.trim();
        if (!id || id.length > MAX_MODEL_ID_LENGTH) continue;
        entries.push({ provider, id });
      }
    }

    if (entries.length > 0) {
      mergeKnownModelCatalogSnapshot(entries);
    }
  }

  private seedRememberedModelsIntoKnownCatalog(defaultModelByProvider: unknown): void {
    if (!isStringRecord(defaultModelByProvider)) {
      return;
    }

    const entries: KnownProviderModelId[] = [];
    for (const [provider, model] of Object.entries(defaultModelByProvider)) {
      const id = model.trim();
      if (!id || id.length > MAX_MODEL_ID_LENGTH) continue;
      entries.push({ provider, id });
    }

    if (entries.length > 0) {
      mergeKnownModelCatalogSnapshot(entries);
    }
  }
}
