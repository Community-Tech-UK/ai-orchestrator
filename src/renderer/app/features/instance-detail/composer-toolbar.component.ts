/**
 * Composer Toolbar Component
 *
 * Compact toolbar shown in the live-instance input panel above the textarea.
 * Provides:
 *   (a) Context-usage ring — small circular SVG indicator of context window % used
 *   (b) Model picker — reuses CompactModelPickerComponent in pending-create mode
 *   (c) Account chip — which Claude/Codex pool account the session runs on, with
 *       an explicit switch (same control as the draft composer), plus the GitHub
 *       account a Copilot session is stamped with
 *   (d) Skills used this session
 *
 * Reasoning effort is owned entirely by the model picker (it exposes the full,
 * provider-aware tier set per model and applies the provider default). The toolbar
 * no longer carries a separate low/med/high effort control — that duplicated the
 * picker's value with a fixed 3-tier vocabulary and a `medium` default that could
 * silently downgrade providers (e.g. Claude defaults to High).
 *
 * Model/effort changes call InstanceIpcService.changeModel() directly (per-instance
 * IPC). This toolbar is the only place the model, account and context show for a
 * session. Per-message model switching is not a distinct backend concept; this wires
 * to the per-instance changeModel,
 * which tears down and respawns the CLI with the new flags and resumes the session,
 * so conversation context is preserved.
 */

import { AioTooltipDirective } from '../../shared/tooltip/aio-tooltip.directive';
import { copyFor } from '../../shared/tooltip/tooltip-copy';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { ContextDetailsPopoverComponent } from './context-details-popover.component';
import { DecimalPipe } from '@angular/common';
import { CompactModelPickerComponent } from '../models/compact-model-picker.component';
import { ProviderAccountChipComponent } from '../../shared/components/provider-account-chip.component';
import { SessionSkillsBadgeComponent } from './session-skills-badge.component';
import { AskAsideMenuComponent } from './ask-aside-menu.component';
import { InstanceStore } from '../../core/state/instance.store';
import { copilotAccountBadgeFor } from './instance-header-presentation';
import { InstanceIpcService } from '../../core/services/ipc';
import { ToastService } from '../../core/services/toast.service';
import type { AccountRouteSource } from '../../../../shared/types/provider-account.types';
import type { IpcResponse } from '../../core/services/ipc/electron-ipc.service';
import type { ContextUsage } from '../../core/state/instance/instance.types';
import type { InstanceProvider, InstanceStatus } from '../../core/state/instance/instance.types';
import type { DesiredRuntime } from '../../../../shared/types/instance.types';
import type {
  InstanceRuntimeSummary,
} from '../../../../shared/types/local-model-runtime.types';
import type { ReasoningEffort } from '../../../../shared/types/provider.types';
import type { PendingSelection, PickerProvider } from '../models/compact-model-picker.types';
import { DEFAULT_INSTANCE_PROVIDERS, PROVIDER_MENU_LABELS } from '../models/provider-menu.constants';
import { UnifiedCatalogStore } from '../models/unified-catalog.store';
import { getModelsForProvider } from '../../../../shared/types/provider.types';
import { describeModelSwitchEffect } from '../models/model-switch-note';
import { HistoryPreviewSessionService, historyEntryIdFromPreview } from './history-preview-session.service';
import { contextSizeAdvice } from './context-size-advice';
import { RuntimeChangeConfirmComponent } from './runtime-change-confirm.component';
import { RuntimeChangePreviewController, changeRequestOf } from './runtime-change-preview.controller';
import { deriveComposerPickerSelection, shouldHydrateComposerPickerSelection } from './composer-picker-selection';

export { deriveComposerPickerSelection, shouldHydrateComposerPickerSelection };

/** Circumference of the SVG ring (r=8, so C ≈ 50.27). */
const RING_CIRCUMFERENCE = 2 * Math.PI * 8;

@Component({
  selector: 'app-composer-toolbar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CompactModelPickerComponent, ProviderAccountChipComponent, SessionSkillsBadgeComponent, AskAsideMenuComponent, RuntimeChangeConfirmComponent, DecimalPipe, ContextDetailsPopoverComponent, AioTooltipDirective],
  providers: [RuntimeChangePreviewController],
  template: `
    <div class="composer-toolbar-row">
      <!-- (a) Context ring -->
      <button
        type="button"
        class="ctx-ring-btn"
        [appTooltip]="ringTooltip()"
        [attr.aria-label]="ringTitle()"
        #contextTrigger
        [attr.aria-expanded]="contextOpen()"
        aria-haspopup="dialog"
        (click)="contextOpen.set(!contextOpen())"
        (keydown.escape)="closeContext($event, contextTrigger)"
      >
        <svg
          class="ctx-ring"
          width="20"
          height="20"
          viewBox="0 0 20 20"
          fill="none"
          aria-hidden="true"
        >
          <circle
            class="ctx-ring__track"
            cx="10" cy="10" r="8"
            stroke-width="2.5"
            stroke-linecap="round"
          />
          <circle
            class="ctx-ring__fill"
            [class.ctx-ring__fill--warning]="ringPct() > 70"
            [class.ctx-ring__fill--danger]="ringPct() > 90"
            cx="10" cy="10" r="8"
            stroke-width="2.5"
            stroke-linecap="round"
            [attr.stroke-dasharray]="ringDash()"
            [attr.stroke-dashoffset]="ringOffset()"
            transform="rotate(-90 10 10)"
          />
        </svg>
        <!-- LT-018: an en dash, not "0%". A confident zero on the one visible
             number is the whole defect — the tooltip alone does not fix what
             the user actually reads. -->
        <span class="ctx-ring__label">{{ occupancyKnown() ? (ringPct() | number:'1.0-0') + '%' : '–' }}</span>
      </button>

      @if (contextDetails()?.warningLabel(); as warning) { <button type="button" class="pending-model-chip" (click)="contextOpen.set(true)">{{ warning }}</button> }
      <app-context-details-popover [instanceId]="instanceId()" [usage]="contextUsage()" [provider]="provider()" [isOpen]="contextOpen()" (closed)="contextOpen.set(false); contextTrigger.focus()" />
      <!-- (b) Model picker -->
      @if (pickerSelection()) {
        <app-compact-model-picker
          mode="pending-create"
          [providers]="pickerProviders"
          [selection]="pickerSelection()!"
          [disabledReason]="modelSwitchDisabledReason()"
          [showSelectionStatus]="false"
          [statusText]="selectionStatus()"
          [switchNoteForProvider]="modelSwitchNoteForProvider"
          [optionNote]="preview.optionNote()"
          (optionPreview)="preview.pointAt(instanceId(), $event)"
          (selectionChange)="onPickerSelectionChange($event)"
        />
      }

      <!-- (c) Claude/Codex account — same switch as the header, next to the
           picker. A history preview picks the account to continue on. -->
      <app-provider-account-chip
        [mode]="historyEntryId() ? 'continuation' : 'session'"
        [provider]="accountRuntime().provider"
        [model]="accountRuntime().model"
        [localModel]="accountRuntime().local"
        [instanceId]="historyEntryId() ? null : instanceId()"
        [accountProfileId]="accountProfileId()"
        [accountRoutingSource]="accountRoutingSource()"
        [chosenProfileId]="continuationAccountId()"
        (accountChosen)="onContinuationAccount($event)"
      />
      <!-- The GitHub account a Copilot session is stamped with; the pool chip above covers Claude and Codex. -->
      @if (copilotAccount(); as account) {
        <span class="copilot-account-badge" tabindex="0" [appTooltip]="account.title">{{ account.label }}</span>
      }
      <app-session-skills-badge [instanceId]="instanceId()" />

      <app-ask-aside-menu [quickAskAvailable]="quickAskAvailable()" (quickAskRequested)="quickAskRequested.emit()" />

      <!-- A change that would re-read a large conversation at full price waits here for a yes (T17). -->
      @if (preview.pendingConfirmation(); as held) {
        <app-runtime-change-confirm [text]="held.text" [confirmLabel]="held.confirmLabel" [cancelLabel]="held.cancelLabel" (confirmed)="preview.confirm(instanceId())" (cancelled)="preview.cancel()" />
      }

      <!-- (d) Queued change badge — a swap requested while busy applies on the
           next idle; clicking the ✕ cancels it. -->
      @if (desiredRuntimeLabel(); as pendingLabel) {
        <button
          type="button"
          class="pending-model-chip"
          [appTooltip]="copy('composer.pendingModelPrefix') + ' ' + pendingLabel + ' ' + copy('composer.pendingModelSuffix')"
          (click)="cancelPendingChange()"
        >
          ⏳ {{ pendingLabel }} <span class="pending-model-chip__x" aria-hidden="true">✕</span>
        </button>
      }
    </div>
  `,
  styles: [`
    :host { display: block; position: relative; }

    .composer-toolbar-row {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 0 8px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.05);
      margin-bottom: 10px;
      flex-wrap: wrap;
    }

    /* ── Context ring ── */
    .ctx-ring-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 0 6px 0 2px;
      background: transparent;
      border: none;
      cursor: pointer;
      color: var(--text-muted);
    }

    .ctx-ring__track {
      stroke: rgba(255, 255, 255, 0.08);
    }

    .ctx-ring__fill {
      stroke: var(--secondary-color, #789482);
      transition: stroke-dashoffset 0.4s ease, stroke 0.3s ease;
    }

    .ctx-ring__fill--warning {
      stroke: var(--warning-color, #eab308);
    }

    .ctx-ring__fill--danger {
      stroke: var(--error-color, #ef4444);
    }

    .ctx-ring__label {
      font: 10px var(--font-mono, monospace);
      color: var(--text-muted);
      min-width: 26px;
      letter-spacing: 0.02em;
    }

    .pending-model-chip {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      height: 26px;
      padding: 0 10px;
      border: 1px dashed var(--warning-color, #eab308);
      border-radius: 13px;
      background: transparent;
      color: var(--warning-color, #eab308);
      font: inherit;
      font-size: 11px;
      cursor: pointer;
      white-space: nowrap;
    }

    .pending-model-chip__x {
      opacity: 0.8;
    }

    .copilot-account-badge {
      display: inline-flex;
      align-items: center;
      max-width: min(100%, 220px);
      padding: 1px 8px;
      border: 1px solid var(--border-color);
      border-radius: 999px;
      font-size: 11px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    app-provider-account-chip {
      display: inline-flex;
      align-items: center;
      max-width: min(100%, 280px);
    }

    .runtime-summary-chip {
      display: inline-flex;
      align-items: center;
      min-height: 26px;
      max-width: min(100%, 360px);
      padding: 0 10px;
      border: 1px solid rgba(20, 184, 166, 0.24);
      border-radius: 999px;
      background: rgba(20, 184, 166, 0.1);
      color: #9ee7dc;
      font: 10px var(--font-mono, monospace);
      font-weight: 600;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  `],
})
export class ComposerToolbarComponent {
  readonly quickAskRequested = output<void>();
  /** A quick ask is allowed while a turn runs, so it is offered for a Claude session that is idle, busy or waiting. */
  protected readonly quickAskAvailable = computed(() => this.provider() === 'claude'
    && ['idle', 'busy', 'waiting_for_input'].includes(this.instanceStatus() ?? ''));
  protected readonly copy = copyFor;
  readonly contextOpen = signal(false);
  readonly contextDetails = viewChild(ContextDetailsPopoverComponent);
  private readonly ipc = inject(InstanceIpcService);
  private readonly toast = inject(ToastService);
  protected readonly preview = inject(RuntimeChangePreviewController);
  private readonly historySessions = inject(HistoryPreviewSessionService);
  private readonly instances = inject(InstanceStore);
  private readonly catalog = inject(UnifiedCatalogStore);
  private readonly liveStatus = signal<{ instanceId: string; text: string } | null>(null);
  private statusTimer: ReturnType<typeof setTimeout> | undefined;
  private selectionRequest = 0;
  /** Tracks which instance the picker was last fully seeded for. */
  private lastSeededInstanceId: string | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      ++this.selectionRequest;
      clearTimeout(this.statusTimer);
    });
    // Re-seed the picker from the bound instance's provider + model whenever the
    // instance changes. The live composer is a single reused node whose
    // [instanceId]/[provider]/[currentModel] inputs swap when you switch
    // sessions, so seeding once (the old ngOnInit) leaked the previous
    // instance's selection into the next — e.g. a Cursor pick showing up as
    // "Cursor · Auto" on a Claude session.
    //
    // On instance switch we always reset. Within a single instance we also
    // hydrate when `currentModel` arrives from Phase-2 spawn (it is absent on
    // the first IPC payload) but only while the picker still shows a placeholder
    // (null / `auto`). That fixes draft→live regressions like "Composer 2.5"
    // flipping to Auto without clobbering an in-flight user pick.
    effect(() => {
      const instanceId = this.instanceId();
      const provider = this.provider();
      const currentModel = this.currentModel();
      const currentReasoning = this.currentReasoningEffort() ?? null;
      this.preview.bind(JSON.stringify([instanceId, this.runtimeIdentity(), provider,
        currentModel, currentReasoning, this.accountProfileId(), this.runtimeSummary(), this.desiredRuntime()]));
      const derived = deriveComposerPickerSelection(
        provider,
        currentModel,
        currentReasoning,
        this.runtimeSummary(),
      );
      const instanceChanged = instanceId !== this.lastSeededInstanceId;

      if (instanceChanged) {
        this.contextOpen.set(false);
        ++this.selectionRequest;
        this.lastSeededInstanceId = instanceId;
        clearTimeout(this.statusTimer);
        this.liveStatus.set(null);
        this.pendingSelection.set(
          this.historySessions.confirmedSelectionForInstance(instanceId, provider, currentModel) ?? derived,
        );
        return;
      }

      const pending = untracked(() => this.pendingSelection());
      if (shouldHydrateComposerPickerSelection(pending, derived)) {
        this.pendingSelection.set(derived);
        return;
      }

      // Reconcile the reasoning effort from backend truth even when the model is
      // unchanged. The picker (pending-create mode) has no other source for the
      // instance's actual effort, so without this it would only ever display the
      // provider default (e.g. Claude's "High"), masking a real Max/Extra/etc.
      // and snapping a just-applied pick back to the default. Only writes when
      // the value genuinely diverges to avoid clobbering an in-flight pick whose
      // backend confirmation has not arrived yet (that confirmation re-runs this
      // effect with a matching value, making it a no-op).
      if (pending && pending.provider === derived.provider && pending.model === derived.model
          && pending.reasoning !== derived.reasoning) {
        this.pendingSelection.set({ ...pending, reasoning: derived.reasoning });
      }
    });
  }

  /** Instance ID — used to call changeModel IPC. */
  instanceId = input.required<string>();
  /** The Copilot account this live session was stamped with; `null` for a history preview or any other provider. */
  protected readonly copilotAccount = computed(() => {
    const instance = this.instances.getInstance(this.instanceId());
    return instance ? copilotAccountBadgeFor(instance) : null;
  });
  readonly runtimeIdentity = input<string | undefined>(); // undefined for an archived preview with no live runtime

  /** Context usage from the running instance. When absent, ring shows 0%. */
  contextUsage = input<ContextUsage | undefined>(undefined);
  hasConversation = input(false);
  residentClaude = input(false);
  remoteExecution = input(false);
  readonly modelSwitchNoteForProvider = (target: PickerProvider) => describeModelSwitchEffect({
    provider: this.runtimeSummary()?.kind === 'local-model' ? 'local-model' : this.provider(), targetProvider: target, hasConversation: this.hasConversation(),
    usedTokens: this.contextUsage()?.occupancyReported && !this.contextUsage()?.occupancyIsAggregate ? this.contextUsage()!.used : null,
    residentClaude: this.residentClaude(), executionLocationType: this.remoteExecution() ? 'remote' : 'local' });

  /** Current provider for the instance (drives picker initial state). */
  provider = input<InstanceProvider>('claude');

  /** Current model for the instance (drives picker initial state). */
  currentModel = input<string | undefined>(undefined);

  /**
   * Current reasoning effort for the instance. The picker is the sole UI for
   * effort on a live instance, so it must reflect the real backend value rather
   * than always re-deriving to the provider default. `null`/`undefined` mean
   * "provider default" (the picker then badges e.g. Claude's High).
   */
  currentReasoningEffort = input<ReasoningEffort | null | undefined>(undefined);

  /** Runtime display metadata from the backend. Local-model sessions use this
   * label instead of pretending the backing CLI provider/model is the runtime. */
  runtimeSummary = input<InstanceRuntimeSummary | undefined>(undefined);

  /** Claude/Codex pool account this live session runs on. */
  accountProfileId = input<string | null | undefined>(undefined);
  /** How that account was chosen, for the chip label. */
  accountRoutingSource = input<AccountRouteSource | null | undefined>(undefined);

  /** Live instance status. Drives gating of the picker. */
  instanceStatus = input<InstanceStatus | undefined>(undefined);

  /**
   * Provider/model change queued while the instance is busy (applied on the
   * next idle). Drives the pending chip next to the picker.
   */
  desiredRuntime = input<DesiredRuntime | undefined>(undefined);

  /**
   * Reason the picker is disabled, or `undefined` when a switch is allowed.
   * The backend queues changes requested while the instance is busy, so only
   * terminal states — where no future idle will ever apply the change —
   * disable the picker.
   */
  readonly modelSwitchDisabledReason = computed(() => {
    if (this.historyEntryId()) return undefined;
    const status = this.instanceStatus();
    if (status === 'terminated' || status === 'failed' || status === 'hibernated') {
      return 'Model changes require a live session.';
    }
    return undefined;
  });

  readonly pickerProviders = DEFAULT_INSTANCE_PROVIDERS;

  /** Compact "Provider · model" label for the queued-change chip. */
  readonly desiredRuntimeLabel = computed<string | null>(() => {
    const pending = this.desiredRuntime();
    if (!pending) return null;
    // A yolo flip or an account move alone keeps the model; their own indicators show them.
    const keepsModel = pending.model === undefined && pending.modelRuntimeTarget === undefined
      && pending.reasoningEffort === undefined && (!pending.provider || pending.provider === this.provider());
    if (keepsModel && (pending.yoloMode !== undefined || pending.accountProfileId !== undefined)) return null;
    const providerLabel = pending.provider
      ? PROVIDER_MENU_LABELS[pending.provider as PickerProvider] ?? pending.provider
      : null;
    if (pending.modelRuntimeTarget?.kind === 'local-model') {
      return `Local · ${pending.modelRuntimeTarget.modelId}`;
    }
    const model = pending.model ?? 'default model';
    return providerLabel ? `${providerLabel} · ${model}` : model;
  });

  /** Holds the user's pending selection in the picker. Initialised in ngOnInit. */
  readonly pendingSelection = signal<PendingSelection | null>(null);

  // ── Computed for the ring ──

  /**
   * LT-018: whether the ring has a real measurement to show, as opposed to the
   * create-time placeholder. Drives the visible label — `ringPct()` returning 0
   * is indistinguishable from a genuine 0 %, so the template must not render a
   * number off it without checking this first.
   */
  readonly occupancyKnown = computed(() => {
    const u = this.contextUsage();
    // LT-034: an aggregate-only provider reports spend, not occupancy, so the
    // ring has no window figure to draw however large `used` grows.
    return Boolean(u && u.total > 0 && u.occupancyReported && !u.occupancyIsAggregate);
  });

  /** LT-034: cumulative turn spend, when that is all the provider reports. */
  readonly aggregateTokens = computed(() => {
    const u = this.contextUsage();
    if (!u?.occupancyIsAggregate || !u.occupancyReported) return null;
    const tokens = u.cumulativeTokens ?? u.used;
    return tokens > 0 ? tokens : null;
  });

  readonly ringPct = computed(() => {
    const u = this.contextUsage();
    // LT-018: an unreported occupancy is unknown, not zero.
    // LT-034: so is an aggregate — `occupancyKnown()` now covers both.
    if (!this.occupancyKnown() || !u) return 0;
    return Math.min((u.used / u.total) * 100, 100);
  });

  readonly ringDash = computed(() => {
    const used = (this.ringPct() / 100) * RING_CIRCUMFERENCE;
    const gap = RING_CIRCUMFERENCE - used;
    return `${used.toFixed(2)} ${gap.toFixed(2)}`;
  });

  /**
   * stroke-dashoffset is always 0 — the ring starts at the 12-o'clock position
   * via `transform="rotate(-90 10 10)"` on the element. We only need dasharray.
   */
  readonly ringOffset = computed(() => 0);

  readonly ringTitle = computed(() => {
    const u = this.contextUsage();
    if (!u || !u.occupancyReported) return 'Context window: no data';
    // LT-034: this provider reports cumulative spend and no window occupancy.
    // Say what the number is instead of dressing it as a percentage of a
    // window it never measured — the aggregate is useful, just not occupancy.
    const aggregate = this.aggregateTokens();
    if (aggregate !== null) {
      return `Tokens used this session: ${aggregate.toLocaleString()} `
        + '(this provider does not report context-window occupancy)';
    }
    if (u.occupancyIsAggregate) return 'Context window: no data';
    const pct = this.ringPct().toFixed(0);
    return `Context window: ${pct}% used (${u.used.toLocaleString()} / ${u.total.toLocaleString()} tokens)`;
  });

  /**
   * What the ring says on hover: the reading, then why a big chat costs more
   * when this one is big enough for that to matter. The spoken name stays just
   * the reading (`ringTitle`).
   */
  readonly ringTooltip = computed(() => {
    const advice = contextSizeAdvice({
      provider: this.provider(),
      tokens: this.occupancyKnown() ? this.contextUsage()?.used : undefined,
      status: this.instanceStatus(),
    });
    return advice ? `${this.ringTitle()}. ${advice}` : this.ringTitle();
  });

  protected readonly historyEntryId = computed(() => historyEntryIdFromPreview(this.instanceId()));
  /** Explicit continuation account, or null to keep the account the thread was archived on. */
  readonly continuationAccountId = computed(() => {
    const entryId = this.historyEntryId();
    return entryId ? this.historySessions.accountChoice(entryId) : null;
  });
  /**
   * What the account picker goes by: the model picked to continue a history preview on, otherwise the one in use. The
   * running session comes first, because the Chats page passes the provider and model its chat was set up with.
   */
  protected readonly accountRuntime = computed(() => {
    const entryId = this.historyEntryId();
    const picked = entryId ? this.historySessions.selection(entryId) : null;
    if (picked) return { provider: this.provider(), model: picked.model, local: picked.provider === 'local-model' };
    const running = this.instances.getInstance(this.instanceId());
    return running
      ? { provider: running.provider, model: running.currentModel ?? null, local: running.runtimeSummary?.kind === 'local-model' }
      : { provider: this.provider(), model: this.currentModel() ?? null, local: this.runtimeSummary()?.kind === 'local-model' };
  });
  readonly pickerSelection = computed<PendingSelection | null>(() => {
    const entryId = this.historyEntryId();
    return (entryId ? this.historySessions.selection(entryId) : null) ?? this.pendingSelection();
  });
  readonly selectionStatus = computed(() => {
    const entryId = this.historyEntryId();
    const pending = entryId ? this.historySessions.selection(entryId) : null;
    if (pending) return `Will use ${this.modelName(pending)} when resumed`;
    const status = this.liveStatus();
    return status?.instanceId === this.instanceId() ? status.text : null;
  });

  private modelName(selection: PendingSelection): string {
    const models = this.catalog.displayModelsForProvider(selection.provider);
    return (models.length ? models : getModelsForProvider(selection.provider))
      .find(model => model.id === selection.model)?.name
      ?? (selection.modelRuntimeTarget?.kind === 'local-model' ? selection.modelRuntimeTarget.modelId : null)
      ?? selection.model ?? 'the provider default';
  }

  onContinuationAccount(profileId: string | null): void {
    const entryId = this.historyEntryId();
    if (!entryId) return;
    if (profileId) this.historySessions.chooseAccount(entryId, profileId);
    else this.historySessions.clearAccountChoice(entryId);
  }

  async onPickerSelectionChange(sel: PendingSelection): Promise<void> {
    const entryId = this.historyEntryId();
    if (entryId) {
      this.historySessions.select(entryId, sel);
      return;
    }
    if (this.modelSwitchDisabledReason()) return;
    if (sel.provider === 'local-model' && !sel.modelRuntimeTarget) return;
    // A change that re-reads a large conversation at full price waits for a yes (T17), bound to this chat: the node is reused across sessions.
    const instanceId = this.instanceId();
    await this.preview.gateSelection(instanceId, sel, () => this.applySelection(instanceId, sel));
  }

  private async applySelection(instanceId: string, sel: PendingSelection): Promise<void> {
    if (this.instanceId() !== instanceId) return;
    this.historySessions.clearConfirmedSelection(instanceId);
    const request = ++this.selectionRequest;
    this.pendingSelection.set(sel);
    clearTimeout(this.statusTimer);
    this.liveStatus.set({ instanceId, text: 'Applying model change…' });
    try {
      const change = changeRequestOf(sel);
      const response = change.modelRuntimeTarget
        ? await this.ipc.changeModel(instanceId, change.model, change.reasoningEffort, change.modelRuntimeTarget)
        : await this.ipc.changeModel(instanceId, change.model, change.reasoningEffort, undefined, change.provider);
      this.settleSelection(instanceId, request, response);
    } catch (error) {
      this.settleSelection(instanceId, request, {
        success: false, error: { message: error instanceof Error ? error.message : String(error) },
      });
    }
  }

  /**
   * Reconcile the optimistic picker label with the backend's answer.
   *
   * The pick above is applied to `pendingSelection` immediately so the picker
   * feels responsive, and the re-seed effect deliberately refuses to clobber an
   * in-flight pick. That combination meant a rejected swap left the picker
   * claiming the target provider while the session kept running the old one —
   * silently, since this component talks to IPC directly and never saw the
   * failure. Roll the label back to backend truth and say what went wrong.
   *
   * A newer request owns the picker. Backend hydration may replace the selection
   * object before IPC resolves, so request ownership must be tracked separately.
   */
  private settleSelection(instanceId: string, request: number, response: IpcResponse): void {
    if (this.instanceId() !== instanceId || this.selectionRequest !== request) return;
    if (response.success) {
      const data = response.data as {
        desiredRuntime?: DesiredRuntime;
        provider?: InstanceProvider;
        currentModel?: string;
        reasoningEffort?: ReasoningEffort | null;
        runtimeSummary?: InstanceRuntimeSummary;
      } | undefined;
      const confirmed = data?.provider && data.currentModel
        ? deriveComposerPickerSelection(data.provider, data.currentModel, data.reasoningEffort, data.runtimeSummary)
        : null;
      if (confirmed && !data?.desiredRuntime) this.pendingSelection.set(confirmed);
      const status = { instanceId, text: data?.desiredRuntime
        ? 'Model change queued until the session is ready'
        : confirmed ? `Switched to ${this.modelName(confirmed)}` : 'Model change accepted' };
      this.liveStatus.set(status);
      this.statusTimer = setTimeout(() => {
        if (this.liveStatus() === status) this.liveStatus.set(null);
      }, 3000);
      return;
    }
    this.liveStatus.set(null);
    this.pendingSelection.set(deriveComposerPickerSelection(
      this.provider(),
      this.currentModel(),
      this.currentReasoningEffort() ?? null,
      this.runtimeSummary(),
    ));
    this.toast.show(
      response.error?.message || 'Could not change model. Please try again.',
      'error',
    );
  }

  closeContext(event: Event, trigger: HTMLButtonElement): void {
    if (!this.contextOpen()) return;
    event.preventDefault(); event.stopPropagation(); this.contextOpen.set(false); trigger.focus();
  }

  /**
   * Cancel a queued model change by re-requesting the live configuration —
   * the backend treats a request matching the current config as a cancel.
   */
  async cancelPendingChange(): Promise<void> {
    if (!this.desiredRuntime()) return;
    const provider = this.provider();
    const model = this.currentModel();
    if (provider === 'ollama') {
      // 'ollama' is not a swap target; cancel via the current model instead.
      if (!model) return;
      await this.ipc.changeModel(this.instanceId(), model, undefined);
      return;
    }
    await this.ipc.changeModel(this.instanceId(), model, undefined, undefined, provider);
  }
}
