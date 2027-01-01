import { failureGraceLine, monitorSuggestion, monitorSuggestionText, nextCheckExplanation, runStartLabel } from './automation-run-presentation';
import type { AutomationUpdatePayload } from '@contracts/schemas/automation';
import { AUTOMATIONS_CHOOSE_FOLDER, AUTOMATIONS_ENTER_PROMPT, AUTOMATIONS_FIXED_BY_EMAIL, AUTOMATIONS_NEWER_VERSION, AUTOMATIONS_PAUSE_JOB, AUTOMATIONS_PAUSE_SCHEDULE, AUTOMATIONS_RESUME_JOB, AUTOMATIONS_RESUME_SCHEDULE } from './tooltip-copy-automations';
import { AioTooltipDirective } from '../../shared/tooltip/aio-tooltip.directive';
import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, linkedSignal, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { FormsModule } from '@angular/forms';
import type {
  Automation,
  AutomationRun,
} from '../../../../shared/types/automation.types';
import type { FileAttachment } from '../../../../shared/types/instance.types';
import type { AutomationPreflightReport } from '../../../../shared/types/task-preflight.types';
import {
  getPrimaryModelForProvider,
  type ReasoningEffort,
} from '../../../../shared/types/provider.types';
import { NO_WORKSPACE_KEY } from '../../../../shared/utils/workspace-key';
import { AutomationStore, type AutomationDraft } from '../../core/state/automation.store';
import { InstanceStore } from '../../core/state/instance/instance.store';
import { SettingsStore } from '../../core/state/settings.store';
import { ModelFavoritesService } from '../models/model-favorites.service';
import {
  computeAutomationModelPreview,
  type AutomationModelPreview,
} from './automation-model-preview';
import { PageHeaderComponent } from '../../shared/components/page-header/page-header.component';
import { AppIconButtonDirective } from '../../shared/tooltip/icon-button.directive';
import { CompactModelPickerComponent } from '../models/compact-model-picker.component';
import type { PendingSelection, PickerProvider } from '../models/compact-model-picker.types';
import { AutomationWebhooksPanelComponent } from './automation-webhooks-panel.component';
import { AutomationMailJobNoticeComponent } from './automation-mail-job-notice.component';
import { MailWatchSectionComponent } from './mail-watch-section.component';
import { AutomationAuthorityPanelComponent } from './automation-authority-panel.component';
import { AutomationExecutionProfileSelectorComponent } from './automation-execution-profile-selector.component';
import { copyFor } from '../../shared/tooltip/tooltip-copy';
import {
  AUTOMATION_AUTHORITY_TEMPLATES,
  automationToAuthorityInput,
  formToAuthorityInput,
  type AutomationAuthorityInput,
  type AutomationAuthorityTemplateId,
} from './automation-authority';
import {
  emptyForm,
  checkKindPatch,
  endsOnError,
  formToAction,
  formToPreCheck,
  preCheckTargetMissing,
  patchAutomationForm,
  formToTrigger,
  showsCheckModelSuggestion,
  type AutomationFormModel,
} from './automation-form-model';
import { describeCheckStatsLine, describeDailyRunsLine, describeRun, runRowClass } from './automation-run-display';
import { AutomationIpcService } from '../../core/services/ipc/automation-ipc.service';
import { FileIpcService } from '../../core/services/ipc/file-ipc.service';
import { readStagedFiles, StagedFileError } from '../../core/state/instance/instance-attachments';
import type { WebhookRouteConfig } from '../../../../shared/types/webhook.types';
import { automationStatusWord, describeSchedule, describeScheduleEnd, otherStart } from './schedule-format';
import { AutomationCountdownComponent } from '../../shared/components/automation-countdown.component';
import {
  automationByline,
  automationToForm,
  commonWorkingDirectory,
  draftScheduleLabel as draftScheduleLabelImpl,
  draftToForm as draftToFormImpl,
  formToSchedule,
  projectSubtitle as projectSubtitleImpl,
  projectTitle as projectTitleImpl,
  templateToForm,
} from './automation-form-mappers';

type OverlayMode = 'detail' | 'form' | 'chat' | null;

/** A project (workspace) bucket of automations for the grouped list view. */
interface AutomationGroup {
  key: string;
  title: string;
  subtitle: string;
  automations: Automation[];
}

@Component({
  selector: 'app-automations-page',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    CompactModelPickerComponent,
    PageHeaderComponent,
    AutomationWebhooksPanelComponent, AutomationMailJobNoticeComponent, MailWatchSectionComponent,
    AutomationAuthorityPanelComponent, AutomationExecutionProfileSelectorComponent,
    AioTooltipDirective,
    AppIconButtonDirective,
    AutomationCountdownComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown.escape)': 'onEscape()' },
  templateUrl: './automations-page.component.html',
  styleUrl: './automations-page.component.css',
})
export class AutomationsPageComponent {
  protected readonly tooltipChooseFolder = AUTOMATIONS_CHOOSE_FOLDER;
  protected readonly tooltipEnterPrompt = AUTOMATIONS_ENTER_PROMPT;
  protected readonly fixedByEmail = AUTOMATIONS_FIXED_BY_EMAIL;
  protected readonly otherStart = otherStart;
  protected readonly runStartLabel = runStartLabel;

  private readonly instances = inject(InstanceStore);
  private readonly automationIpc = inject(AutomationIpcService);
  private readonly settingsStore = inject(SettingsStore);
  private readonly modelFavorites = inject(ModelFavoritesService);
  private readonly fileIpc = inject(FileIpcService);
  store = inject(AutomationStore);

  /** WS5: webhook routes for the trigger picker (loaded when the form opens). */
  webhookRoutes = signal<WebhookRouteConfig[]>([]);

  selectedId = signal<string | null>(null);
  selectedTemplateId = signal('');
  overlay = signal<OverlayMode>(null);
  menuOpen = signal(false);
  preflightAcknowledged = signal(false);
  form = signal<AutomationFormModel>(emptyForm());
  attachmentError = signal<string | null>(null);
  /** Bumped per file pick and by `replaceForm`, so a slow HEIC conversion cannot land in a newer pick or another form. */
  private attachmentPick = 0;
  /** True while the latest pick is being read (a HEIC photo takes a second or two), so Save cannot drop it. */
  attachmentsLoading = signal(false);
  confirmingDeleteId = signal<string | null>(null);
  readonly nextCheckExplanation = nextCheckExplanation;
  readonly failureGraceLine = failureGraceLine;
  readonly monitorSuggestionText = monitorSuggestionText;
  readonly dismissedMonitorHints = signal<ReadonlySet<string>>(new Set());
  showMonitorSuggestion(automation: Automation): boolean {
    return !this.dismissedMonitorHints().has(automation.id) && monitorSuggestion(automation);
  }
  async dismissMonitorSuggestion(automation: Automation): Promise<void> {
    const updates: AutomationUpdatePayload['updates'] = { dismissModelHint: true };
    if (await this.store.update(automation.id, updates)) this.dismissedMonitorHints.update(ids => new Set(ids).add(automation.id));
  }
  /** Hover copy for the "Hidden" checkbox (see tooltip-copy-automations.ts). */
  readonly hiddenHint = copyFor('automations.hidden');

  // Chat-composer state
  chatText = signal('');
  chatWorkingDir = signal('');
  chatBusy = signal(false);
  chatError = signal<string | null>(null);
  chatDraft = signal<AutomationDraft | null>(null);

  /** Working directory of the currently-active instance/project, if any. */
  currentProjectDir = computed(() => this.instances.selectedInstance()?.workingDirectory ?? '');

  /** Only James's own jobs: Harness's own timers (resume after a usage limit) show under their session instead. */
  readonly ownAutomations = computed(() => this.store.automations().filter((automation) => !automation.action.systemAction));

  /**
   * Automations bucketed by the project (workspace) they target, so each
   * automation appears under the relevant project rather than in one flat list.
   * Within a group, active automations sort before paused ones; groups sort by
   * title with the "No workspace" bucket last.
   */
  groups = computed<AutomationGroup[]>(() => {
    const buckets = new Map<string, Automation[]>();
    for (const automation of this.ownAutomations()) {
      const key = automation.workspaceId || NO_WORKSPACE_KEY;
      const bucket = buckets.get(key);
      if (bucket) {
        bucket.push(automation);
      } else {
        buckets.set(key, [automation]);
      }
    }

    const result: AutomationGroup[] = [];
    for (const [key, automations] of buckets) {
      automations.sort((a, b) => {
        const activeDelta = Number(this.isActive(b)) - Number(this.isActive(a));
        return activeDelta !== 0 ? activeDelta : a.name.localeCompare(b.name);
      });
      const dir = automations[0]?.action.workingDirectory ?? '';
      result.push({
        key,
        title: projectTitleImpl(dir),
        subtitle: projectSubtitleImpl(dir),
        automations,
      });
    }

    result.sort((a, b) => {
      const aNoWs = a.key === NO_WORKSPACE_KEY ? 1 : 0;
      const bNoWs = b.key === NO_WORKSPACE_KEY ? 1 : 0;
      return aNoWs !== bNoWs ? aNoWs - bNoWs : a.title.localeCompare(b.title);
    });
    return result;
  });

  isActive(automation: Automation): boolean {
    return automation.enabled && automation.active;
  }

  readonly scheduleEnd = describeScheduleEnd;
  readonly statusWord = (automation: Automation): string => automationStatusWord(automation, Date.now());
  readonly endsOnError = (): string | null => endsOnError(this.form());

  selected = computed(() =>
    this.store.automations().find((automation) => automation.id === this.selectedId()) ?? null
  );
  selectedRuns = computed(() =>
    this.store.runs().filter((run) => run.automationId === this.selectedId()).slice(0, 20)
  );

  /** WS-C5: live operating-authority contract for the editor form, and for the read-only pre-run detail view. */
  readonly authorityTemplates = AUTOMATION_AUTHORITY_TEMPLATES;
  readonly formAuthorityInput = computed<AutomationAuthorityInput>(() => formToAuthorityInput(this.form()));
  readonly selectedAuthorityInput = computed<AutomationAuthorityInput | null>(() => {
    const automation = this.selected();
    return automation ? automationToAuthorityInput(automation) : null;
  });

  /** Apply a one-click authority preset (WS-C5); it patches real config fields, never hides the resulting contract. */
  applyAuthorityTemplate(id: AutomationAuthorityTemplateId): void {
    const template = AUTOMATION_AUTHORITY_TEMPLATES.find((candidate) => candidate.id === id);
    if (!template) return;
    this.patchForm(template.apply(this.form()));
  }

  constructor() {
    void this.store.loadTemplates();

    // Consume a Work link once. A refresh must not reopen a dismissed detail or replace a form.
    const params = toSignal(inject(ActivatedRoute).queryParamMap);
    const pendingId = linkedSignal(() => params()?.get('automationId'));
    effect(() => {
      const id = pendingId();
      if (!id || (!this.overlay() && this.store.loading())) return;
      pendingId.set(null);
      const automation = this.ownAutomations().find(item => item.id === id);
      if (automation && !this.overlay()) this.select(automation);
    });
  }

  closeOverlay(): void {
    this.overlay.set(null);
    this.preflightAcknowledged.set(false);
    this.store.clearPreflight();
  }

  onEscape(): void {
    if (this.menuOpen()) {
      this.menuOpen.set(false);
      return;
    }
    if (this.confirmingDeleteId()) {
      this.confirmingDeleteId.set(null);
      return;
    }
    if (this.overlay() !== null) {
      this.closeOverlay();
    }
  }

  // --- Chat composer ---------------------------------------------------------

  startChat(): void {
    this.chatText.set('');
    this.chatError.set(null);
    this.chatDraft.set(null);
    this.chatBusy.set(false);
    this.chatWorkingDir.set(this.defaultWorkingDirectory());
    this.overlay.set('chat');
  }

  canGenerate(): boolean {
    return Boolean(this.chatText().trim()) && !this.chatBusy();
  }

  async generateDraft(): Promise<void> {
    if (!this.canGenerate()) return;
    this.chatBusy.set(true);
    this.chatError.set(null);
    try {
      const outcome = await this.store.draftFromText(this.chatText(), {
        workingDirectory: this.chatWorkingDir().trim() || undefined,
      });
      if (outcome.ok) {
        this.chatDraft.set(outcome.draft);
      } else {
        this.chatDraft.set(null);
        this.chatError.set(outcome.error);
      }
    } finally {
      this.chatBusy.set(false);
    }
  }

  /** Move the parsed draft into the standard form, then auto-run preflight. */
  useDraft(): void {
    const draft = this.chatDraft();
    if (!draft) return;
    this.selectedId.set(null);
    this.selectedTemplateId.set('');
    this.preflightAcknowledged.set(false);
    this.store.clearPreflight();
    this.replaceForm(draftToFormImpl(draft, this.chatWorkingDir()));
    this.overlay.set('form');
    if (this.canRunPreflight()) {
      void this.runPreflightForForm();
    }
  }

  draftScheduleLabel(draft: AutomationDraft): string {
    return draftScheduleLabelImpl(draft);
  }

  // --- List ------------------------------------------------------------------

  scheduleLabel(automation: Automation): string {
    return otherStart(automation) ?? describeSchedule(automation.schedule);
  }

  /** Why this job can't be changed here, or null when it can. */
  lockedReason(automation: Automation): string | null {
    return automation.trigger?.kind === 'unsupported' ? AUTOMATIONS_NEWER_VERSION : null;
  }

  pauseHint(automation: Automation): string {
    if (otherStart(automation) !== null) return this.isActive(automation) ? AUTOMATIONS_PAUSE_JOB : AUTOMATIONS_RESUME_JOB;
    return this.isActive(automation) ? AUTOMATIONS_PAUSE_SCHEDULE : AUTOMATIONS_RESUME_SCHEDULE;
  }

  byline(automation: Automation): string {
    return automationByline(automation);
  }

  /** Short project name for a group header (last path segment). */
  projectTitle(workingDirectory: string): string {
    return projectTitleImpl(workingDirectory);
  }

  /** Full project path for a group header, with the home dir collapsed to ~. */
  projectSubtitle(workingDirectory: string): string {
    return projectSubtitleImpl(workingDirectory);
  }

  select(automation: Automation): void {
    this.selectedId.set(automation.id);
    this.overlay.set('detail');
    if ((automation.unreadRunCount ?? 0) > 0) {
      void this.store.markSeen(automation.id);
    }
  }

  /** Per-automation in-flight state for the inline "run now" play button. */
  private readonly runningIds = signal<ReadonlySet<string>>(new Set());
  private readonly togglingIds = signal<ReadonlySet<string>>(new Set());
  private readonly deletingIds = signal<ReadonlySet<string>>(new Set());

  isRunning(automation: Automation): boolean {
    return this.runningIds().has(automation.id);
  }

  isToggling(automation: Automation): boolean {
    return this.togglingIds().has(automation.id);
  }

  isDeleting(automation: Automation): boolean {
    return this.deletingIds().has(automation.id);
  }

  isConfirmingDelete(automation: Automation): boolean {
    return this.confirmingDeleteId() === automation.id;
  }

  /** Pause or resume a scheduled automation without opening the edit form. */
  async togglePaused(automation: Automation): Promise<void> {
    if (this.togglingIds().has(automation.id)) return;
    this.confirmingDeleteId.set(null);
    this.togglingIds.update((ids) => new Set(ids).add(automation.id));
    try {
      const updates: { enabled: boolean; active?: boolean } = this.isActive(automation)
        ? { enabled: false }
        : { enabled: true };
      if (!automation.active) {
        updates.active = true;
      }
      await this.store.update(automation.id, updates);
    } finally {
      this.togglingIds.update((ids) => {
        const next = new Set(ids);
        next.delete(automation.id);
        return next;
      });
    }
  }

  requestDelete(automation: Automation): void {
    this.confirmingDeleteId.set(automation.id);
  }

  cancelDelete(): void {
    this.confirmingDeleteId.set(null);
  }

  async confirmDelete(automation: Automation): Promise<void> {
    if (this.deletingIds().has(automation.id)) return;
    this.deletingIds.update((ids) => new Set(ids).add(automation.id));
    try {
      await this.store.delete(automation.id);
      if (this.selectedId() === automation.id) {
        this.selectedId.set(null);
        this.closeOverlay();
      }
      this.confirmingDeleteId.set(null);
    } finally {
      this.deletingIds.update((ids) => {
        const next = new Set(ids);
        next.delete(automation.id);
        return next;
      });
    }
  }

  /** Trigger an immediate manual run of the automation from the list row. */
  async runNow(automation: Automation): Promise<void> {
    if (this.runningIds().has(automation.id)) return;
    this.confirmingDeleteId.set(null);
    this.runningIds.update((ids) => new Set(ids).add(automation.id));
    try {
      await this.store.runNow(automation.id);
    } finally {
      this.runningIds.update((ids) => {
        const next = new Set(ids);
        next.delete(automation.id);
        return next;
      });
    }
  }

  // --- Create / edit ---------------------------------------------------------

  startCreate(): void {
    this.selectedId.set(null);
    this.selectedTemplateId.set('');
    this.preflightAcknowledged.set(false);
    this.store.clearPreflight();
    this.replaceForm({ ...emptyForm(), workingDirectory: this.defaultWorkingDirectory() });
    this.overlay.set('form');
    void this.loadWebhookRoutes();
  }

  editSelected(): void {
    const automation = this.selected();
    if (!automation) return;
    this.selectedTemplateId.set('');
    this.preflightAcknowledged.set(false);
    this.store.clearPreflight();
    this.replaceForm(automationToForm(automation));
    this.overlay.set('form');
    void this.loadWebhookRoutes();
  }

  /** WS5: routes for the trigger picker; failure keeps the picker empty. */
  async loadWebhookRoutes(): Promise<void> {
    const response = await this.automationIpc.webhookListRoutes();
    if (response.success) {
      this.webhookRoutes.set(response.data ?? []);
    }
  }

  addWebhookFilter(): void {
    this.patchForm({
      webhookFilters: [...this.form().webhookFilters, { path: '', operator: 'equals', value: '' }],
    });
  }

  updateWebhookFilter(index: number, patch: Partial<AutomationFormModel['webhookFilters'][number]>): void {
    const filters = this.form().webhookFilters.map((filter, i) => (i === index ? { ...filter, ...patch } : filter));
    this.patchForm({ webhookFilters: filters });
  }

  removeWebhookFilter(index: number): void {
    this.patchForm({ webhookFilters: this.form().webhookFilters.filter((_, i) => i !== index) });
  }

  patchForm(patch: Partial<AutomationFormModel>): void {
    this.form.update((current) => patchAutomationForm(current, {
      ...(patch.triggerKind === 'webhook' ? checkKindPatch(current, 'never', current.modelExplicitlyChosen) : {}),
      ...patch,
    }));
    this.preflightAcknowledged.set(false);
    this.store.clearPreflight();
  }

  // --- Model picker ----------------------------------------------------------

  /** Same concrete provider set offered by the main-session model picker. */
  readonly modelPickerProviders = computed<PickerProvider[]>(() => this.form().triggerKind === 'mail' ? ['claude'] : [
    'claude',
    'codex',
    'antigravity',
    'copilot',
    'cursor',
    'grok',
    'opencode',
  ]);

  /**
   * Whether the automation pins a concrete model. This — not the provider —
   * drives the Auto/Pinned split: an empty model means "resolve at run time"
   * (Auto, honest preview), a set model means "Pinned" (show the picker). Keying
   * off the model keeps the picker's single existing behaviour (no per-host
   * display flag) and means a legacy `provider: claude` + empty-model automation
   * displays honestly as Auto without silently flipping its provider on save.
   */
  readonly isModelPinned = computed(() => this.form().model.trim().length > 0);

  /**
   * Current picker selection derived from the form. The picker is only rendered
   * for a pinned model; Claude is a defensive fallback while the form is in
   * automatic mode.
   */
  readonly modelPickerSelection = computed<PendingSelection>(() => {
    const model = this.form();
    return {
      provider: model.provider && model.provider !== 'auto'
        ? model.provider as PickerProvider
        : 'claude',
      model: model.model || null,
      reasoning: (model.reasoningEffort || null) as ReasoningEffort | null,
    };
  });

  /**
   * The model an Auto automation would resolve to right now, plus its source —
   * computed with the same resolver the runner uses so the hint is truthful.
   */
  readonly resolvedModelPreview = computed<AutomationModelPreview>(() => {
    const form = this.form();
    const settings = this.settingsStore.settings();
    return computeAutomationModelPreview(
      { provider: form.provider ?? 'auto', model: form.model },
      {
        automationDefaultCli: settings.automationDefaultCli,
        automationDefaultModel: settings.automationDefaultModel,
        modelPickerFavorites: this.modelFavorites.favorites(),
      },
    );
  });

  useAutomaticModelSelection(): void {
    this.patchForm({ provider: 'auto', model: '', reasoningEffort: '', modelExplicitlyChosen: true });
  }

  pinModelSelection(): void {
    // Already pinned (has a concrete model) — nothing to seed.
    if (this.isModelPinned()) return;
    // Seed a concrete model so the picker never has to display an unpersisted
    // one. Keep the current provider when it is concrete (e.g. a legacy
    // claude+empty automation stays on claude); fall back to claude otherwise.
    const current = this.form().provider;
    const provider = current && current !== 'auto' ? current : 'claude';
    this.patchForm({
      provider,
      modelExplicitlyChosen: true,
      model: getPrimaryModelForProvider(provider) ?? '',
      reasoningEffort: '',
    });
  }

  /**
   * The inline model picker committed a selection. Always adopt the model; only
   * adopt reasoning when the user explicitly chose a tier (non-null) so a plain
   * model pick — which the picker reports with `reasoning: null` — preserves any
   * existing effort rather than silently clearing it.
   */
  onModelPicked(selection: PendingSelection): void {
    // Local runtimes require a node/runtime target that automation actions do
    // not currently persist, and are intentionally absent from providers.
    if (selection.provider === 'local-model') return;
    const current = this.form();
    const patch: Partial<AutomationFormModel> = {
      modelExplicitlyChosen: true,
      provider: selection.provider,
      model: selection.model ?? '',
    };
    if (selection.reasoning !== null) {
      patch.reasoningEffort = selection.reasoning as AutomationFormModel['reasoningEffort'];
    } else if (selection.provider !== current.provider) {
      patch.reasoningEffort = '';
    }
    this.patchForm(patch);
  }

  async save(): Promise<void> {
    if (!this.canSave()) return;
    const model = this.form();
    this.closeOverlay();

    let report: AutomationPreflightReport | null;
    try {
      report = await this.runPreflightForForm();
    } catch (error) {
      this.restoreFormOverlay();
      throw error;
    }
    if (!report?.okToSave) {
      this.restoreFormOverlay();
      return;
    }

    const schedule = formToSchedule(model);
    const action = formToAction(model);
    const trigger = formToTrigger(model);

    // Create and update take the same shape; building it once keeps a new
    // field from having to be added in two places (and silently working in
    // only one of them).
    const payload = {
      name: model.name,
      description: model.description || undefined,
      enabled: model.enabled,
      schedule,
      trigger,
      missedRunPolicy: model.missedRunPolicy,
      concurrencyPolicy: model.concurrencyPolicy,
      action,
      hidden: model.hidden,
    };

    let ok: boolean;
    try {
      ok = model.id
        ? await this.store.update(model.id, payload)
        : await this.store.create(payload);
    } catch (error) {
      this.restoreFormOverlay();
      throw error;
    }

    if (!ok) {
      this.restoreFormOverlay();
    }
  }

  private restoreFormOverlay(): void {
    if (this.overlay() === null) {
      this.overlay.set('form');
    }
  }

  canSave(): boolean {
    const model = this.form();
    // WS5: a webhook trigger needs a route. A loop action does NOT need a typed
    // verify command — dispatch adopts the working directory's own verifier and
    // fails the run with the WS6 policy error only when there is none at all.
    if ((model.triggerKind === 'webhook' && !model.webhookRouteId.trim()) || this.pinnedCheckBlocksSave()
      || this.oneTimeCheckBlocksSave() || this.containedCheckBlocksSave() || this.checkTargetMissing() || this.endsOnError()) return false;
    return Boolean(model.name.trim() && model.workingDirectory.trim() && model.prompt.trim() && !this.store.preflightLoading()
      && this.validRunMinutes() && this.validTokenLimit() && !this.attachmentsLoading());
  }

  /** A shell or folder check runs on this computer only, so a job pinned to another computer cannot keep one. */
  pinnedCheckBlocksSave(): boolean {
    const model = this.form();
    return Boolean(model.forceNodeId && formToPreCheck(model) && model.preCheckKind !== 'page');
  }

  /** A check compares with the previous successful run, which a one-time job never has. */
  oneTimeCheckBlocksSave(): boolean {
    const model = this.form();
    return Boolean(model.scheduleType === 'oneTime' && formToPreCheck(model));
  }

  /** A check runs outside the sandbox, so a contained job cannot have one. */
  containedCheckBlocksSave(): boolean {
    const model = this.form();
    return Boolean(model.executionProfile === 'contained' && formToPreCheck(model) && model.preCheckKind !== 'page');
  }

  validRunMinutes(): boolean {
    const minutes = this.form().maxRunMinutes;
    return Number.isInteger(minutes) && minutes >= 1;
  }

  validTokenLimit(): boolean {
    const tokens = this.form().maxProcessedTokens;
    return Number.isInteger(tokens) && tokens >= 1 && tokens <= 1_000_000_000;
  }

  canRunPreflight(): boolean {
    const model = this.form();
    return Boolean(model.workingDirectory.trim() && model.prompt.trim() && !this.store.preflightLoading());
  }

  applySelectedTemplate(): void {
    const template = this.store.applyTemplate(this.selectedTemplateId());
    if (!template) {
      return;
    }
    this.form.update((current) => templateToForm(current, template));
    this.preflightAcknowledged.set(false);
    this.store.clearPreflight();
  }

  async runPreflight(): Promise<void> {
    await this.runPreflightForForm();
  }

  acknowledgePreflight(): void {
    this.preflightAcknowledged.set(true);
  }

  applyPromptEdit(replacementPrompt: string): void {
    this.patchForm({ prompt: replacementPrompt });
  }

  preflightLabel(report: AutomationPreflightReport): string {
    if (!report.okToSave) {
      return 'Preflight blocked';
    }
    if (report.warnings.length > 0) {
      return this.preflightAcknowledged() ? 'Preflight acknowledged' : 'Preflight warnings';
    }
    return 'Preflight ready';
  }

  deleteSelected(): void {
    const automation = this.selected();
    if (!automation) return;
    void this.store.delete(automation.id);
    this.selectedId.set(null);
    this.confirmingDeleteId.set(null);
    this.closeOverlay();
  }

  /** Every route into the form goes through here, so an attachment pick never carries over to another form. */
  private replaceForm(model: AutomationFormModel): void {
    this.form.set(model);
    this.attachmentError.set(null);
    this.attachmentsLoading.set(false);
    this.attachmentPick++;
  }

  async onFiles(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = ''; // so picking the same file again, after fixing it, still fires a change
    this.attachmentError.set(null);
    const pick = ++this.attachmentPick;
    this.attachmentsLoading.set(true);
    try {
      // The agent receives these as images, and no provider accepts HEIC photos.
      const attachments = await readStagedFiles(files, (file) => this.fileIpc.convertHeicToJpeg(file), (file) => this.readAttachment(file));
      if (pick === this.attachmentPick) this.form.update((current) => ({ ...current, attachments }));
    } catch (error) {
      console.warn('Automations: could not prepare attachments', error);
      if (pick === this.attachmentPick) {
        // A pick replaces the attachments, so a failed one must not leave the previous pick in place to be saved.
        this.form.update((current) => ({ ...current, attachments: [] }));
        this.attachmentError.set(error instanceof StagedFileError ? error.visibleMessage : 'The attachments could not be prepared. Try again.');
      }
    } finally {
      if (pick === this.attachmentPick) this.attachmentsLoading.set(false);
    }
  }

  formCronLabel(): string {
    const model = this.form();
    if (model.scheduleType !== 'cron') return '';
    return describeSchedule({ type: 'cron', expression: model.cronExpression, timezone: model.timezone || 'UTC' });
  }

  formatTime(timestamp: number | null): string {
    return timestamp ? new Date(timestamp).toLocaleString() : 'None';
  }

  readonly runDisplay = describeRun;
  readonly runRowClasses = runRowClass;
  readonly checkCommandTooltip = copyFor('automations.checkCommand');
  readonly scheduleCadenceTooltip = copyFor('automations.scheduleCadence');
  readonly checkErrorRuleTooltip = copyFor('automations.checkErrorRule');
  /** A check is chosen but has nothing to look at yet. */
  readonly checkTargetMissing = (): boolean => preCheckTargetMissing(this.form());

  checkStatsLine(): string | null {
    const automation = this.selected();
    if (!automation?.action.preCheck) return null;
    return describeCheckStatsLine(this.store.runs().filter((run: AutomationRun) => run.automationId === automation.id));
  }

  /** The estimate walks a week of fire times, so edits that leave the schedule alone must not rerun it. */
  private readonly formSchedule = computed(() => formToSchedule(this.form()), { equal: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  readonly scheduleCadenceLine = computed(() => describeDailyRunsLine(this.formSchedule()));

  onPreCheckKindChange(kind: AutomationFormModel['preCheckKind']): void {
    this.patchForm(checkKindPatch(this.form(), kind, this.form().modelExplicitlyChosen));
  }

  checkModelSuggestionVisible(): boolean {
    return showsCheckModelSuggestion(this.form(), this.form().modelExplicitlyChosen);
  }

  /**
   * Default working directory for a newly-created automation: the currently
   * active project if one is open, otherwise the most common workspace across
   * existing automations.
   */
  private defaultWorkingDirectory(): string {
    const current = this.currentProjectDir().trim();
    return current || commonWorkingDirectory(this.store.automations());
  }

  private async runPreflightForForm(): Promise<AutomationPreflightReport | null> {
    const model = this.form();
    if (!model.workingDirectory.trim() || !model.prompt.trim()) {
      return null;
    }
    const report = await this.store.runPreflight({
      workingDirectory: model.workingDirectory,
      prompt: model.prompt,
      provider: model.provider === 'auto' ? undefined : model.provider,
      model: model.model || undefined,
      yoloMode: model.yoloMode,
      expectedUnattended: true,
      forceNodeId: model.forceNodeId || undefined,
    });
    if (report && report.warnings.length === 0) {
      this.preflightAcknowledged.set(true);
    }
    return report;
  }

  private readAttachment(file: File): Promise<FileAttachment> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error);
      reader.onload = () => {
        resolve({
          name: file.name,
          type: file.type || 'application/octet-stream',
          size: file.size,
          data: String(reader.result),
        });
      };
      reader.readAsDataURL(file);
    });
  }
}
