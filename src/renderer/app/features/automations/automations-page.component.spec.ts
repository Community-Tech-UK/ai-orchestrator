import {
  Component,
  EventEmitter,
  Input,
  Output,
  signal,
  ɵresolveComponentResources as resolveComponentResources,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Automation, AutomationExecutionProfile, AutomationRun } from '../../../../shared/types/automation.types';
import type { InstanceProvider } from '../../../../shared/types/instance.types';
import { CLAUDE_MODELS } from '../../../../shared/types/provider.types';
import type { PendingSelection } from '../models/compact-model-picker.types';
import { AutomationStore } from '../../core/state/automation.store';
import { InstanceStore } from '../../core/state/instance/instance.store';
import { AutomationsPageComponent } from './automations-page.component';
import { projectWorkboard } from '../workboard/workboard-projection';
import { WorkboardSourceSummaryComponent } from '../workboard/workboard-source-summary.component';
import { FileIpcService } from '../../core/services/ipc/file-ipc.service';
import { estimateDailyRuns } from '../../../../shared/automations/automation-cadence';

// Pass-through spy: the real estimate runs, but its calls can be counted.
vi.mock('../../../../shared/automations/automation-cadence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../shared/automations/automation-cadence')>();
  return { ...actual, estimateDailyRuns: vi.fn(actual.estimateDailyRuns) };
});
import { AioTooltipDirective } from '../../shared/tooltip/aio-tooltip.directive';
import { AppIconButtonDirective } from '../../shared/tooltip/icon-button.directive';

const specDirectory = dirname(fileURLToPath(import.meta.url));
const componentSource = readFileSync(resolve(specDirectory, './automations-page.component.ts'), 'utf8');
const templateSource = readFileSync(resolve(specDirectory, './automations-page.component.html'), 'utf8');
const styles = readFileSync(resolve(specDirectory, './automations-page.component.css'), 'utf8');

await resolveComponentResources((url) => {
  if (url.endsWith('automations-page.component.html')) return Promise.resolve(templateSource);
  if (url.endsWith('automations-page.component.css')) return Promise.resolve(styles);
  if (url.endsWith('.html') || url.endsWith('.css') || url.endsWith('.scss')) return Promise.resolve('');
  return Promise.reject(new Error(`Unexpected resource: ${url}`));
});

@Component({
  selector: 'app-page-header',
  standalone: true,
  template: '<ng-content select="[actions]"></ng-content>',
})
class PageHeaderStubComponent {
  @Input() heading = '';
  @Input() subtitle: string | null = null;
}

@Component({
  selector: 'app-compact-model-picker',
  standalone: true,
  template: '',
})
class CompactModelPickerStubComponent {
  @Input() mode: unknown;
  @Input() providers: unknown;
  @Input() selection: unknown;
  @Output() selectionChange = new EventEmitter<unknown>();
}

@Component({
  selector: 'app-automation-webhooks-panel',
  standalone: true,
  template: '',
})
class AutomationWebhooksPanelStubComponent {
  @Input() automations: unknown;
}

@Component({
  selector: 'app-automation-authority-panel',
  standalone: true,
  template: '',
})
class AutomationAuthorityPanelStubComponent {
  @Input() authorityInput: unknown;
  @Input() templates: unknown;
  @Output() templateApplied = new EventEmitter<unknown>();
}

@Component({ selector: 'app-automation-execution-profile-selector', standalone: true, template: '' })
class AutomationExecutionProfileSelectorStubComponent {
  @Input() value: AutomationExecutionProfile = 'standard';
  @Input() resolvedProvider: InstanceProvider | undefined;
  @Output() valueChange = new EventEmitter<AutomationExecutionProfile>();
}

function makeAutomation(overrides: Partial<Automation> = {}): Automation {
  return {
    id: 'automation-1',
    name: 'Daily check',
    description: 'Keep the repo healthy',
    enabled: true,
    active: true,
    workspaceId: '/repo',
    schedule: { type: 'cron', expression: '0 9 * * *', timezone: 'UTC' },
    trigger: { kind: 'schedule' },
    missedRunPolicy: 'notify',
    concurrencyPolicy: 'skip',
    destination: { kind: 'newInstance' },
    action: {
      prompt: 'Check the repo',
      workingDirectory: '/repo',
    },
    nextFireAt: 1_900_000_000_000,
    lastFiredAt: null,
    lastRunId: null,
    createdAt: 1_800_000_000_000,
    updatedAt: 1_800_000_000_000,
    unreadRunCount: 0,
    consecutiveFailures: 0,
    lastFailureAt: null,
    lastFailureReason: null,
    ...overrides,
  };
}

describe('AutomationsPageComponent row actions', () => {
  let fixture: ComponentFixture<AutomationsPageComponent>;
  let automations: ReturnType<typeof signal<Automation[]>>;
  let store: {
    automations: ReturnType<typeof signal<Automation[]>>;
    runs: ReturnType<typeof signal<unknown[]>>;
    templates: ReturnType<typeof signal<unknown[]>>;
    preflight: ReturnType<typeof signal<unknown | null>>;
    loading: ReturnType<typeof signal<boolean>>;
    preflightLoading: ReturnType<typeof signal<boolean>>;
    error: ReturnType<typeof signal<string | null>>;
    loadTemplates: ReturnType<typeof vi.fn>;
    clearPreflight: ReturnType<typeof vi.fn>;
    refresh: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
    runNow: ReturnType<typeof vi.fn>;
    cancelPending: ReturnType<typeof vi.fn>;
    markSeen: ReturnType<typeof vi.fn>;
    runPreflight: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    automations = signal([makeAutomation()]);
    store = {
      automations,
      runs: signal([]),
      templates: signal([]),
      preflight: signal(null),
      loading: signal(false),
      preflightLoading: signal(false),
      error: signal(null),
      loadTemplates: vi.fn().mockResolvedValue([]),
      clearPreflight: vi.fn(),
      refresh: vi.fn().mockResolvedValue(undefined),
      update: vi.fn().mockResolvedValue(true),
      delete: vi.fn().mockResolvedValue(undefined),
      runNow: vi.fn().mockResolvedValue(undefined),
      cancelPending: vi.fn().mockResolvedValue(undefined),
      markSeen: vi.fn().mockResolvedValue(undefined),
      runPreflight: vi.fn().mockResolvedValue({
        okToSave: true,
        warnings: [],
        blockers: [],
      }),
      create: vi.fn().mockResolvedValue(true),
    };

    TestBed.overrideComponent(AutomationsPageComponent, {
      set: {
        template: templateSource,
        templateUrl: undefined,
        styles: [styles],
        styleUrl: undefined,
        styleUrls: [],
        imports: [
          CommonModule,
          FormsModule,
          CompactModelPickerStubComponent,
          PageHeaderStubComponent,
          AutomationWebhooksPanelStubComponent,
          AutomationAuthorityPanelStubComponent,
          AutomationExecutionProfileSelectorStubComponent,
          AioTooltipDirective,
          AppIconButtonDirective,
        ],
      },
    });
    await TestBed.configureTestingModule({
      imports: [AutomationsPageComponent],
      providers: [
        provideRouter([{ path: 'automations', component: AutomationsPageComponent }]),
        { provide: AutomationStore, useValue: store },
        { provide: InstanceStore, useValue: { selectedInstance: signal(null) } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(AutomationsPageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
  });

  afterEach(() => vi.useRealTimers());

  function routedPage() {
    // The router creates its own page. Only that page should receive the navigation.
    fixture.destroy();
    return RouterTestingHarness.create();
  }

  function failedWorkSummary(automationId: string) {
    const now = Date.now();
    const run: AutomationRun = {
      id: 'failed-run', automationId, status: 'failed', trigger: 'scheduled',
      scheduledAt: now, startedAt: now, finishedAt: now, instanceId: null, loopRunId: null,
      error: 'Stopped after 10 minutes', outputSummary: null, outputFullRef: null,
      idempotencyKey: null, triggerSource: null, deliveryMode: 'notify', seenAt: null,
      createdAt: now, updatedAt: now, configSnapshot: null, attempt: 1, maxAttempts: 1,
    };
    const [item] = projectWorkboard({
      automationRuns: [run], automations: automations(), now,
      instances: [], loopRuns: [], repoJobs: [], memoryReviews: [],
    });
    const summary = TestBed.createComponent(WorkboardSourceSummaryComponent);
    summary.componentRef.setInput('item', item);
    summary.detectChanges();
    return summary;
  }

  it('keeps the failure but offers no link for a resume timer or a deleted job', () => {
    const timer = makeAutomation({ action: {
      prompt: 'Continue.', workingDirectory: '/repo',
      systemAction: { type: 'instanceProviderLimitResume', instanceId: 'i1' },
    } });
    automations.set([timer]);
    for (const id of [timer.id, 'deleted']) {
      const summary = failedWorkSummary(id);
      expect(summary.nativeElement.textContent).toContain('Stopped after 10 minutes');
      expect(summary.nativeElement.querySelector('.wb-summary-open')).toBeNull();
    }
  });

  it('opens the automation behind a failed Work run and keeps it closed after refresh', async () => {
    const target = makeAutomation({ id: 'job&2', name: 'Agent on the PC', unreadRunCount: 1 });
    automations.set([makeAutomation({ name: target.name }), target]);
    const summary = failedWorkSummary(target.id);
    const navigate = vi.fn<(route: string) => void>();
    summary.componentInstance.openSpecialist.subscribe(navigate);
    summary.nativeElement.querySelector('.wb-summary-open').click();
    expect(navigate).toHaveBeenCalledOnce();

    const harness = await routedPage();
    const page = await harness.navigateByUrl(navigate.mock.calls[0][0], AutomationsPageComponent);
    expect(harness.routeNativeElement?.querySelector('[role="dialog"] h2')?.textContent).toBe(target.name);
    expect(page.selectedId()).toBe(target.id);
    expect(store.markSeen).toHaveBeenCalledExactlyOnceWith(target.id);
    page.closeOverlay();
    automations.set([...automations()]);
    harness.detectChanges();
    expect(harness.routeNativeElement?.querySelector('[role="dialog"]')).toBeNull();
    expect(store.markSeen).toHaveBeenCalledOnce();
  });

  it('waits for the list and ignores links to missing automations', async () => {
    store.loading.set(true);
    const harness = await routedPage();
    const page = await harness.navigateByUrl('/automations?automationId=later', AutomationsPageComponent);
    expect(page.overlay()).toBeNull();
    automations.set([makeAutomation({ id: 'later' })]);
    store.loading.set(false);
    harness.detectChanges();
    expect(page.selectedId()).toBe('later');
    expect(page.overlay()).toBe('detail');

    page.closeOverlay();
    await harness.navigateByUrl('/automations?automationId=gone');
    expect(page.overlay()).toBeNull();
    expect(store.markSeen).not.toHaveBeenCalled();
  });

  it('keeps a form opened while the linked automation was loading', async () => {
    store.loading.set(true);
    const harness = await routedPage();
    const page = await harness.navigateByUrl('/automations?automationId=automation-1', AutomationsPageComponent);
    page.startChat();
    store.loading.set(false);
    harness.detectChanges();
    expect(page.overlay()).toBe('chat');
    page.closeOverlay();
    harness.detectChanges();
    expect(page.overlay()).toBeNull();
  });

  it('shows the Hidden explanation over its label and on checkbox focus', () => {
    const component = fixture.componentInstance;
    component.select(automations()[0]);
    component.editSelected();
    fixture.detectChanges();
    vi.useFakeTimers();
    const input = fixture.nativeElement.querySelector('input[name="hidden"]') as HTMLInputElement;
    const label = input.labels![0];
    label.dispatchEvent(new MouseEvent('mouseenter'));
    vi.advanceTimersByTime(500);
    fixture.detectChanges();
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain("Keeps this automation's sessions out of the project rail.");
    label.dispatchEvent(new MouseEvent('mouseleave'));
    const matches = input.matches.bind(input);
    vi.spyOn(input, 'matches').mockImplementation(selector => selector === ':focus-visible' || matches(selector));
    input.dispatchEvent(new FocusEvent('focus'));
    fixture.detectChanges();
    expect(document.querySelectorAll('[role="tooltip"]')).toHaveLength(1);
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('Runs still appear here with their full output');
  });

  it('spaces the primary create action from its dropdown trigger', () => {
    const createControls = fixture.nativeElement.querySelector('.create') as HTMLElement;

    expect(getComputedStyle(createControls).gap).toBe('var(--spacing-xs)');
  });

  it('pauses an active automation from the row action', async () => {
    const pauseButton = findButton('Pause Daily check');

    pauseButton.click();
    await fixture.whenStable();

    expect(store.update).toHaveBeenCalledWith('automation-1', { enabled: false });
  });

  it('resumes a paused automation from the row action', async () => {
    automations.set([makeAutomation({ enabled: false, nextFireAt: null })]);
    fixture.detectChanges();

    const resumeButton = findButton('Resume Daily check');
    resumeButton.click();
    await fixture.whenStable();

    expect(store.update).toHaveBeenCalledWith('automation-1', { enabled: true });
  });

  it('lists only the person\'s own jobs, not Harness\'s own resume timers', () => {
    automations.set([
      makeAutomation(),
      makeAutomation({ id: 'resume-1', name: 'Resume session', action: { prompt: 'Continue.', workingDirectory: '/repo', systemAction: { type: 'instanceProviderLimitResume', instanceId: 'i1' } } }),
      makeAutomation({ id: 'resume-2', name: 'Resume loop', action: { prompt: 'Continue.', workingDirectory: '/repo', systemAction: { type: 'loopProviderLimitResume', loopRunId: 'l1' } } }),
    ]);
    fixture.detectChanges();
    const names = Array.from(fixture.nativeElement.querySelectorAll('.row-name')).map((el) => (el as HTMLElement).textContent?.trim());
    expect(names).toEqual(['Daily check']);
  });

  it('shows the empty state when only Harness\'s own timers exist', () => {
    automations.set([makeAutomation({ action: { prompt: 'Continue.', workingDirectory: '/repo', systemAction: { type: 'instanceProviderLimitResume', instanceId: 'i1' } } })]);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No automations yet.');
  });

  it('dims paused rows via the row--paused class', () => {
    expect(fixture.nativeElement.querySelector('.row.row--paused')).toBeNull();

    automations.set([makeAutomation({ enabled: false, nextFireAt: null })]);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.row.row--paused')).not.toBeNull();
  });

  it('shows checked-run outcomes in plain words with the raw details and counts', () => {
    const automation = makeAutomation({ action: {
      prompt: 'Check the repo', workingDirectory: '/repo',
      preCheck: { command: 'check-news', onError: 'stop' },
    } });
    automations.set([automation]);
    const run = (id: string, outcome: AutomationRun['outcome'], outputSummary: string): AutomationRun => ({
      // A test that found nothing changed ends the run as skipped; a quiet run is a succeeded one.
      id, automationId: automation.id, status: outcome === 'no-change' ? 'skipped' : 'succeeded', trigger: 'scheduled',
      scheduledAt: 1_900_000_000_000, startedAt: null, finishedAt: null,
      instanceId: outcome === 'quiet' ? 'actually-attached-instance' : null, loopRunId: null, error: null, outputSummary,
      outputFullRef: null, idempotencyKey: null, triggerSource: null,
      deliveryMode: 'notify', seenAt: null, createdAt: 1_900_000_000_000,
      updatedAt: 1_900_000_000_000, configSnapshot: automation,
      outcome, attempt: 1, maxAttempts: 1,
    });
    store.runs.set([run('one', 'no-change', 'same hash'), run('two', 'quiet', 'no update')]);
    fixture.componentInstance.select(automation);
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelectorAll('.run-row--quiet')).toHaveLength(2);
    expect(root.textContent).toContain('Nothing changed');
    expect(root.textContent).toContain('Quiet');
    const details = root.querySelector('details.run-detail');
    expect(details?.querySelector('summary')?.textContent).toBe('Details');
    expect(details?.textContent).toContain('same hash');
    expect(root.textContent).toContain('checked 2 times, started the AI 1 time');
  });

  it('shows a failed run in plain words with the raw error under Details', () => {
    const automation = makeAutomation();
    automations.set([automation]);
    const failed: AutomationRun = {
      id: 'failed-run', automationId: automation.id, status: 'failed', trigger: 'scheduled',
      scheduledAt: 1_900_000_000_000, startedAt: null, finishedAt: null,
      instanceId: null, loopRunId: null, error: 'Instance entered error', outputSummary: null,
      outputFullRef: null, idempotencyKey: null, triggerSource: null,
      deliveryMode: 'notify', seenAt: null, createdAt: 1_900_000_000_000,
      updatedAt: 1_900_000_000_000, configSnapshot: automation,
      attempt: 1, maxAttempts: 1,
    };
    store.runs.set([failed]);
    fixture.componentInstance.select(automation);
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const row = root.querySelector('.run-row--failed') as HTMLElement;
    expect(row.textContent).toContain('Failed');
    expect(row.querySelector('.run-plain')?.textContent).toContain('The session failed.');
    expect(row.querySelector('.run-plain')?.textContent).not.toContain('Instance entered');
    expect(row.querySelector('details.run-detail pre')?.textContent).toBe('Instance entered error');
  });

  it('attaches a HEIC photo as the JPEG the agent can read', async () => {
    const jpeg = new File([new Uint8Array([0xff, 0xd8])], 'IMG_1531.jpg', { type: 'image/jpeg' });
    const convert = vi.spyOn(TestBed.inject(FileIpcService), 'convertHeicToJpeg').mockResolvedValue(jpeg);
    const photo = new File([new Uint8Array([1])], 'IMG_1531.HEIC', { type: 'image/heic' });
    const notes = new File(['hi'], 'notes.txt', { type: 'text/plain' });
    fixture.componentInstance.startCreate();

    await fixture.componentInstance.onFiles({ target: { files: [photo, notes] } } as unknown as Event);

    expect(convert).toHaveBeenCalledExactlyOnceWith(photo);
    expect(fixture.componentInstance.form().attachments.map(({ name, type }) => ({ name, type }))).toEqual([
      { name: 'IMG_1531.jpg', type: 'image/jpeg' },
      { name: 'notes.txt', type: 'text/plain' },
    ]);
    expect(fixture.componentInstance.attachmentError()).toBeNull();
  });

  it('drops a slow conversion when the form changed while it ran', async () => {
    let finish!: (file: File) => void;
    vi.spyOn(TestBed.inject(FileIpcService), 'convertHeicToJpeg')
      .mockReturnValue(new Promise<File>((resolve) => { finish = resolve; }));
    fixture.componentInstance.startCreate();

    const picked = fixture.componentInstance.onFiles({
      target: { files: [new File([new Uint8Array([1])], 'IMG_1531.HEIC', { type: 'image/heic' })] },
    } as unknown as Event);
    fixture.componentInstance.startCreate();
    finish(new File([new Uint8Array([0xff])], 'IMG_1531.jpg', { type: 'image/jpeg' }));
    await picked;

    expect(fixture.componentInstance.form().attachments).toEqual([]);
    expect(fixture.componentInstance.attachmentsLoading()).toBe(false);
  });

  it('opens a reviewed draft without the attachment pick from a cancelled form', async () => {
    let finish!: (file: File) => void;
    vi.spyOn(TestBed.inject(FileIpcService), 'convertHeicToJpeg')
      .mockRejectedValueOnce(new Error('IMG_1.HEIC could not be converted.'))
      .mockReturnValueOnce(new Promise<File>((resolve) => { finish = resolve; }));
    const component = fixture.componentInstance;
    const heic = (name: string) => ({ target: { files: [new File([new Uint8Array([1])], name, { type: 'image/heic' })] } }) as unknown as Event;
    component.startCreate();
    await component.onFiles(heic('IMG_1.HEIC'));
    expect(component.attachmentError()).not.toBeNull();
    const slow = component.onFiles(heic('IMG_2.HEIC'));
    component.closeOverlay();

    component.startChat();
    component.chatWorkingDir.set('/repo');
    component.chatDraft.set({ name: 'Daily check', scheduleType: 'cron', cronExpression: '0 9 * * *', prompt: 'Check the repo' });
    component.useDraft();
    finish(new File([new Uint8Array([0xff])], 'IMG_2.jpg', { type: 'image/jpeg' }));
    await slow;

    expect(component.attachmentError()).toBeNull();
    expect(component.attachmentsLoading()).toBe(false);
    expect(component.form().attachments).toEqual([]);
  });

  it('will not save until picked attachments have finished loading', async () => {
    let finish!: (file: File) => void;
    vi.spyOn(TestBed.inject(FileIpcService), 'convertHeicToJpeg')
      .mockReturnValue(new Promise<File>((resolve) => { finish = resolve; }));
    const component = fixture.componentInstance;
    component.startCreate();
    component.form.update((current) => ({ ...current, name: 'Photo check', workingDirectory: '/repo', prompt: 'Describe the photo' }));
    expect(component.canSave()).toBe(true);

    const picked = component.onFiles({
      target: { files: [new File([new Uint8Array([1])], 'IMG_1531.HEIC', { type: 'image/heic' })] },
    } as unknown as Event);
    expect(component.canSave()).toBe(false);
    fixture.detectChanges();
    const status = (fixture.nativeElement as HTMLElement).querySelector('[role="status"]');
    expect(status?.textContent).toContain('Loading attachments');

    finish(new File([new Uint8Array([0xff])], 'IMG_1531.jpg', { type: 'image/jpeg' }));
    await picked;
    expect(component.canSave()).toBe(true);
    expect(component.form().attachments.map((attachment) => attachment.name)).toEqual(['IMG_1531.jpg']);
  });

  it('says why a HEIC photo could not be attached', async () => {
    const reason = 'IMG_1531.HEIC could not be converted. Save it as JPEG or PNG and attach that instead.';
    vi.spyOn(TestBed.inject(FileIpcService), 'convertHeicToJpeg').mockRejectedValue(new Error('SYNTHETIC_DIAGNOSTIC'));
    fixture.componentInstance.startCreate();

    await fixture.componentInstance.onFiles({
      target: { files: [new File([new Uint8Array([1])], 'IMG_1531.HEIC', { type: 'image/heic' })] },
    } as unknown as Event);
    fixture.detectChanges();

    expect(fixture.componentInstance.form().attachments).toEqual([]);
    const alerts = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('[role="alert"]'));
    expect(alerts.some((alert) => alert.textContent?.includes(reason))).toBe(true);
    expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('SYNTHETIC_DIAGNOSTIC');
  });

  it('drops the previous attachments when a new pick fails, so Save cannot keep them unseen', async () => {
    vi.spyOn(TestBed.inject(FileIpcService), 'convertHeicToJpeg').mockRejectedValue(new Error('SYNTHETIC_DIAGNOSTIC'));
    const component = fixture.componentInstance;
    component.startCreate();
    await component.onFiles({ target: { files: [new File(['hi'], 'notes.txt', { type: 'text/plain' })] } } as unknown as Event);
    expect(component.form().attachments.map((attachment) => attachment.name)).toEqual(['notes.txt']);

    const input = { files: [new File([new Uint8Array([1])], 'IMG_1531.HEIC', { type: 'image/heic' })], value: 'C:\\fakepath\\IMG_1531.HEIC' };
    await component.onFiles({ target: input } as unknown as Event);

    expect(component.form().attachments).toEqual([]);
    expect(component.attachmentError()).toContain('IMG_1531.HEIC could not be converted');
    expect(input.value).toBe('');
  });

  it('keeps the schedule cadence and optional check visible in the form', () => {
    fixture.componentInstance.startCreate();
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.textContent).toContain('Starts the AI about 1 time a day');
    expect(root.textContent).toContain('Skip the run when nothing changed');
    fixture.componentInstance.onPreCheckKindChange('command');
    fixture.detectChanges();
    expect(root.textContent).toContain('If the check fails');
    expect(root.textContent).toContain('Run now runs the check, then starts the AI anyway');
    const profile = fixture.debugElement.query(By.directive(AutomationExecutionProfileSelectorStubComponent))
      .componentInstance as AutomationExecutionProfileSelectorStubComponent;
    expect(profile.value).toBe('standard');
    expect(profile.resolvedProvider).toBe('claude');
    profile.valueChange.emit('contained');
    expect(fixture.componentInstance.form().executionProfile).toBe('contained');
  });

  it('works out the schedule line once per schedule change, not on every render or unrelated edit', () => {
    const component = fixture.componentInstance;
    const root = fixture.nativeElement as HTMLElement;
    component.startCreate();
    fixture.detectChanges();
    const estimate = vi.mocked(estimateDailyRuns);
    estimate.mockClear();

    fixture.detectChanges();
    fixture.detectChanges();
    component.patchForm({ prompt: 'a different prompt' });
    component.patchForm({ name: 'Another name' });
    fixture.detectChanges();
    expect(estimate).not.toHaveBeenCalled();

    component.patchForm({ cronExpression: '*/5 * * * *' });
    fixture.detectChanges();
    fixture.detectChanges();
    expect(estimate).toHaveBeenCalledTimes(1);
    expect(root.textContent).toContain('Starts the AI about 288 times a day');
  });

  it('gives a check example that prints state, so its output changes when the state does', () => {
    fixture.componentInstance.startCreate();
    fixture.detectChanges();
    fixture.componentInstance.onPreCheckKindChange('command');
    fixture.detectChanges();
    const input = fixture.nativeElement.querySelector('input[name="preCheckTarget"]') as HTMLInputElement;
    const placeholder = input.getAttribute('placeholder') ?? '';
    expect(placeholder).toContain('ls -t ~/Maildir/new | head -1');
    // An exit-status test such as `test -s file` prints nothing, so it never changes the output.
    expect(placeholder).not.toMatch(/\btest -[a-z]\b/);
  });

  it('keeps an explicit Opus choice when a new check command is edited', () => {
    const component = fixture.componentInstance;
    component.startCreate();
    component.onModelPicked({ provider: 'claude', model: CLAUDE_MODELS.OPUS, reasoning: null });
    component.onPreCheckKindChange('command');
    expect(component.form().model).toBe(CLAUDE_MODELS.OPUS);
    expect(component.checkModelSuggestionVisible()).toBe(false);
  });

  it('requires row-level confirmation before deleting an automation', async () => {
    findButton('Delete Daily check').click();
    fixture.detectChanges();

    expect(store.delete).not.toHaveBeenCalled();

    findButton('Confirm delete Daily check').click();
    await fixture.whenStable();

    expect(store.delete).toHaveBeenCalledWith('automation-1');
  });

  it('saves a selected model even when preflight returns advisory warnings', async () => {
    store.runPreflight.mockResolvedValue({
      okToSave: true,
      warnings: ['This unattended automation may require network access.'],
      blockers: [],
    });
    const component = fixture.componentInstance;
    const automation = makeAutomation({
      action: {
        prompt: 'Check the repo',
        workingDirectory: '/repo',
        provider: 'claude',
        model: 'claude-fable-5-1',
      },
    });
    automations.set([automation]);
    component.select(automation);
    component.editSelected();
    component.onModelPicked({
      provider: 'claude',
      model: 'opus[1m]',
      reasoning: null,
    });

    await component.save();

    expect(store.update).toHaveBeenCalledWith(
      'automation-1',
      expect.objectContaining({
        action: expect.objectContaining({
          provider: 'claude',
          model: 'opus[1m]',
        }),
      }),
    );
  });

  it('closes the edit window before preflight finishes', async () => {
    let resolvePreflight: ((report: {
      okToSave: boolean;
      warnings: string[];
      blockers: string[];
    }) => void) | undefined;
    store.runPreflight.mockImplementation(() => new Promise((resolve) => {
      resolvePreflight = resolve;
    }));
    const component = fixture.componentInstance;
    const automation = makeAutomation();
    component.select(automation);
    component.editSelected();

    const savePromise = component.save();

    expect(component.overlay()).toBeNull();

    resolvePreflight?.({ okToSave: true, warnings: [], blockers: [] });
    await savePromise;
    expect(store.update).toHaveBeenCalledOnce();
  });

  it('still blocks saving when preflight reports a real blocker', async () => {
    store.runPreflight.mockResolvedValue({
      okToSave: false,
      warnings: [],
      blockers: ['Working directory does not exist.'],
    });
    const component = fixture.componentInstance;
    const automation = makeAutomation();
    component.select(automation);
    component.editSelected();

    await component.save();

    expect(store.update).not.toHaveBeenCalled();
    expect(component.overlay()).toBe('form');
  });

  it('restores the edit window when persistence reports a failure', async () => {
    store.update.mockResolvedValue(false);
    const component = fixture.componentInstance;
    const automation = makeAutomation();
    component.select(automation);
    component.editSelected();

    await component.save();

    expect(component.overlay()).toBe('form');
  });

  it('restores the edit window and propagates an unexpected save error', async () => {
    store.runPreflight.mockRejectedValue(new Error('Preflight unavailable'));
    const component = fixture.componentInstance;
    const automation = makeAutomation();
    component.select(automation);
    component.editSelected();

    await expect(component.save()).rejects.toThrow('Preflight unavailable');

    expect(component.overlay()).toBe('form');
  });

  it('uses the full session provider list and adopts provider changes from the model picker', () => {
    const component = fixture.componentInstance;
    const automation = makeAutomation({
      action: {
        prompt: 'Check the repo',
        workingDirectory: '/repo',
        provider: 'claude',
        model: 'opus[1m]',
      },
    });
    automations.set([automation]);
    component.select(automation);
    component.editSelected();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('app-compact-model-picker')).not.toBeNull();
    expect(component.modelPickerProviders()).toEqual([
      'claude',
      'codex',
      'antigravity',
      'copilot',
      'cursor',
      'grok',
      'opencode',
    ]);
    expect(fixture.nativeElement.querySelector('select[name="provider"]')).toBeNull();

    component.onModelPicked({
      provider: 'codex',
      model: 'gpt-5.6-sol',
      reasoning: 'high',
    } satisfies PendingSelection);

    expect(component.form().provider).toBe('codex');
    expect(component.form().model).toBe('gpt-5.6-sol');
    expect(component.form().reasoningEffort).toBe('high');
  });

  it('pins the model shown by default instead of saving an empty model override', () => {
    const component = fixture.componentInstance;
    component.startCreate();

    expect(component.form().provider).toBe('claude');
    expect(component.form().model).toBe(CLAUDE_MODELS.OPUS);
  });

  it.each([undefined, 'auto', 'claude'] as const)(
    'defaults a generated check to Sonnet and low effort for provider %s',
    (provider) => {
      const component = fixture.componentInstance;
      component.startChat();
      component.chatWorkingDir.set('/repo');
      component.chatDraft.set({
        name: 'Daily check',
        scheduleType: 'cron',
        cronExpression: '0 9 * * *',
        prompt: 'Check the repo',
        provider,
      });

      component.useDraft();

      expect(component.form().provider).toBe('claude');
      expect(component.form().model).toBe(CLAUDE_MODELS.SONNET);
      expect(component.form().reasoningEffort).toBe('low');
    },
  );

  it('leaves an explicitly non-Claude generated draft unpinned', () => {
    const component = fixture.componentInstance;
    component.startChat();
    component.chatWorkingDir.set('/repo');
    component.chatDraft.set({
      name: 'Daily check',
      scheduleType: 'cron',
      cronExpression: '0 9 * * *',
      prompt: 'Check the repo',
      provider: 'codex',
    });

    component.useDraft();

    expect(component.form().provider).toBe('codex');
    expect(component.form().model).toBe('');
  });

  it('shows a concrete-provider + empty-model automation as Auto (not Pinned), never a phantom pinned model', () => {
    const component = fixture.componentInstance;
    const automation = makeAutomation({
      action: { prompt: 'Check the repo', workingDirectory: '/repo', provider: 'claude' },
    });
    automations.set([automation]);
    component.select(automation);
    component.editSelected();
    fixture.detectChanges();

    // The split is on whether a MODEL is pinned, not the provider. A concrete
    // provider with no model is Auto (honest preview), not Pinned-with-phantom.
    expect(component.isModelPinned()).toBe(false);
    expect(fixture.nativeElement.querySelector('.model-choice .hint')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('app-compact-model-picker')).toBeNull();
  });

  it('names the approval checkbox Auto-approve and says what it does beside it', () => {
    const component = fixture.componentInstance;
    const automation = makeAutomation({ action: { prompt: 'Check the repo', workingDirectory: '/repo', provider: 'claude' } });
    automations.set([automation]);
    component.select(automation);
    component.editSelected();
    fixture.detectChanges();

    const label = (fixture.nativeElement.querySelector('input[name="yoloMode"]') as HTMLInputElement).closest('label')!;
    expect(label.querySelector('span')?.textContent?.trim()).toBe('Auto-approve');
    expect(label.querySelector('.hint')?.textContent).toContain('Runs tools and edits without asking');
    expect(fixture.nativeElement.textContent).not.toContain('YOLO');
  });

  it('preserves provider and leaves the model unpinned when saving an untouched claude+empty automation', async () => {
    const component = fixture.componentInstance;
    const automation = makeAutomation({
      action: { prompt: 'Check the repo', workingDirectory: '/repo', provider: 'claude' },
    });
    automations.set([automation]);
    component.select(automation);
    component.editSelected();

    await component.save();

    expect(store.update).toHaveBeenCalledTimes(1);
    const action = store.update.mock.calls[0][1].action as { provider?: string; model?: string };
    expect(action.provider).toBe('claude');
    expect(action.model).toBeUndefined();
  });

  it('greys semantic quiet runs and gives a dismissible model suggestion after ten quiet runs', async () => {
    const a = { ...makeAutomation(), nextFireAt: Date.now() + 40 * 60_000, monitorState: { quietRuns: 10, modelHintDismissed: false, intervalMultiplier: 4, quietTokens: 30_800_000 } };
    automations.set([a]);
    store.runs.set([{ id: 'run-quiet', automationId: a.id, status: 'succeeded', trigger: 'manual', scheduledAt: 1000,
      result: { outcome: 'no_change', notify: false } }]);
    fixture.componentInstance.select(a); fixture.detectChanges();
    const row = fixture.nativeElement.querySelector('.run-row--quiet') as HTMLElement;
    expect(row).not.toBeNull();
    expect(getComputedStyle(row).color).toBe('var(--text-muted)');
    expect(fixture.nativeElement.textContent).toContain('Nothing needed action');
    expect(fixture.nativeElement.textContent).toContain('Next check in 40 min (nothing to report for 10 runs in a row)');
    expect(fixture.nativeElement.textContent).toContain('Sonnet at low effort');
    expect(fixture.nativeElement.textContent).toContain('the quiet runs used about 31 million tokens in the last 30 days. Consider Sonnet at low effort for this job.');
    const dismiss = [...fixture.nativeElement.querySelectorAll('button')].find((button: unknown) => (button as HTMLButtonElement).textContent?.trim() === 'Dismiss suggestion') as HTMLButtonElement;
    expect(dismiss).toBeDefined(); dismiss.click(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('Sonnet at low effort');
    expect(store.update).toHaveBeenCalledWith(a.id, { dismissModelHint: true });
  });
  it('gives no model suggestion for a job Harness has moved to a cheaper model', () => {
    const moved = { ...makeAutomation(), monitorState: { quietRuns: 12, modelHintDismissed: false, intervalMultiplier: 1, quietTokens: 1_000_000, modelMove: 'moved' as const } };
    automations.set([moved]);
    fixture.componentInstance.select(moved); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Quiet runs in a row: 12');
    expect(fixture.nativeElement.textContent).not.toContain('Consider Sonnet at low effort');
    expect(fixture.nativeElement.textContent).not.toContain('Dismiss suggestion');
  });
  it('shows how many quiet runs in a row a job has, and nothing when it has none', () => {
    const a = { ...makeAutomation(), monitorState: { quietRuns: 12, modelHintDismissed: false, intervalMultiplier: 1 } };
    automations.set([a]);
    fixture.componentInstance.select(a); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Quiet runs in a row: 12');
    const none = { ...makeAutomation(), monitorState: { quietRuns: 0, modelHintDismissed: false, intervalMultiplier: 1 } };
    automations.set([none]);
    fixture.componentInstance.select(none); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('Quiet runs in a row');
  });
  it('shows the actual pending retry on an interrupted run and removes the promise when it clears', () => {
    const automation = automations()[0];
    const run = { id: 'interrupted', automationId: automation.id, status: 'failed', trigger: 'scheduled',
      scheduledAt: 1000, error: 'Interrupted by an app restart', nextRetryAt: 1_900_000_015_000 };
    store.runs.set([run]); fixture.componentInstance.select(automation); fixture.detectChanges();
    const row = fixture.nativeElement.querySelector('.run-row') as HTMLElement;
    expect(row.textContent).toContain('Interrupted by an app restart');
    expect(row.querySelector('.run-retry')?.textContent).toContain('Will run again');
    expect(getComputedStyle(row.querySelector('.run-retry')!).gridColumn).toBe('1 / -1');
    expect(row.querySelector('.run-retry')?.textContent).toContain(fixture.componentInstance.formatTime(run.nextRetryAt));
    store.runs.set([{ ...run, nextRetryAt: null }]); fixture.detectChanges();
    expect(row.querySelector('.run-retry')).toBeNull();
    store.runs.set([{ ...run, nextRetryAt: undefined }]); fixture.detectChanges();
    expect(row.querySelector('.run-retry')).toBeNull();
  });
  it('saves run limits and opting in to fewer unchanged checks from the human form', async () => {
    const component = fixture.componentInstance;
    component.select(automations()[0]); component.editSelected();
    component.patchForm({ maxRunMinutes: 120, maxProcessedTokens: 50_000_000, slowWhenUnchanged: true });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('input[name="maxRunMinutes"]')).not.toBeNull();
    await component.save();
    expect(store.update).toHaveBeenCalledWith('automation-1', expect.objectContaining({ action: expect.objectContaining({ maxRunMinutes: 120, maxProcessedTokens: 50_000_000, slowWhenUnchanged: true }) }));
  });
  it('says the time limit stops a job and the token limit keeps its last reply and its timing', () => {
    const component = fixture.componentInstance;
    component.select(automations()[0]); component.editSelected(); fixture.detectChanges();
    const hint = [...fixture.nativeElement.querySelectorAll('p.hint')].find((p: Element) => p.textContent?.includes('token limit'));
    expect(hint?.textContent?.trim()).toBe('At the time limit Harness stops the job and its child sessions and does not retry it. '
      + 'At the token limit it stops the job and keeps the last reply as a partial result; the job keeps its timing.');
  });

  it.each([
    ['one-time schedule', { scheduleType: 'oneTime' }],
    ['contained job', { executionProfile: 'contained' }],
  ] as const)('refuses to save a check on a %s, as the contract would', async (_name, patch) => {
    const component = fixture.componentInstance;
    component.select(automations()[0]); component.editSelected();
    component.patchForm({ triggerKind: 'schedule', preCheckKind: 'command', preCheckTarget: 'ls -t | head -1', ...patch });
    expect(component.canSave()).toBe(false);
    await component.save();
    expect(store.update).not.toHaveBeenCalled();
    component.patchForm({ preCheckKind: 'never', preCheckTarget: '' });
    expect(component.canSave()).toBe(true);
  });

  it('refuses to save run limits outside the allowed range', async () => {
    const component = fixture.componentInstance;
    component.select(automations()[0]); component.editSelected();
    for (const limits of [{ maxRunMinutes: 0 }, { maxRunMinutes: 1.5 }, { maxProcessedTokens: 0 }, { maxProcessedTokens: 2_000_000_000 }]) {
      component.patchForm({ maxRunMinutes: 120, maxProcessedTokens: 50_000_000, ...limits });
      expect(component.canSave()).toBe(false);
      await component.save();
    }
    expect(store.update).not.toHaveBeenCalled();
  });

  it('defaults new manual checks to Sonnet low and preserves a deliberate human model choice', () => {
    const component = fixture.componentInstance;
    component.startCreate(); component.patchForm({ name: 'Server monitor', prompt: 'Check server health' });
    expect(component.form()).toMatchObject({ model: 'sonnet', reasoningEffort: 'low' });
    component.onModelPicked({ provider: 'claude', model: 'opus', reasoning: 'ultra' });
    component.patchForm({ prompt: 'Check the server again' });
    expect(component.form()).toMatchObject({ model: 'opus', reasoningEffort: 'ultra' });
  });

  describe('end date', () => {
    const endsAt = Date.UTC(2099, 0, 31, 23, 59, 59, 999);

    it('shows the end date field for a repeating job and not for a one-time job', () => {
      const component = fixture.componentInstance;
      component.select(automations()[0]);
      component.editSelected();
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain('Ends on (optional)');
      expect(fixture.nativeElement.querySelector('input[name="endsOnLocal"]')).not.toBeNull();
      component.patchForm({ scheduleType: 'oneTime' });
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('input[name="endsOnLocal"]')).toBeNull();
    });

    it('refuses a date that has already passed, with its message, and saves a future one as endsAt', async () => {
      const component = fixture.componentInstance;
      component.select(automations()[0]);
      component.editSelected();
      component.patchForm({ endsOnLocal: '2020-01-01' });
      fixture.detectChanges();
      expect(component.canSave()).toBe(false);
      expect(fixture.nativeElement.textContent).toContain('That end date has already passed.');

      component.patchForm({ endsOnLocal: '2099-01-31' });
      expect(component.canSave()).toBe(true);
      await component.save();
      expect(store.update).toHaveBeenCalledWith('automation-1', expect.objectContaining({
        schedule: { type: 'cron', expression: '0 9 * * *', timezone: 'UTC', endsAt },
      }));
    });

    it('saves no end date when the field is cleared', async () => {
      automations.set([makeAutomation({ schedule: { type: 'cron', expression: '0 9 * * *', timezone: 'UTC', endsAt } })]);
      const component = fixture.componentInstance;
      component.select(automations()[0]);
      component.editSelected();
      expect(component.form().endsOnLocal).toBe('2099-01-31');
      component.patchForm({ endsOnLocal: '' });
      await component.save();
      expect(store.update).toHaveBeenCalledWith('automation-1', expect.objectContaining({
        schedule: { type: 'cron', expression: '0 9 * * *', timezone: 'UTC' },
      }));
    });

    it('shows Ends <date> on the detail view, and Expired once the date has gone and nothing is left to start', () => {
      const past = Date.UTC(2020, 0, 31, 23, 59, 59, 999);
      automations.set([makeAutomation({ schedule: { type: 'cron', expression: '0 9 * * *', timezone: 'UTC', endsAt } })]);
      const component = fixture.componentInstance;
      component.select(automations()[0]);
      fixture.detectChanges();
      const detail = fixture.nativeElement.textContent as string;
      expect(detail).toMatch(/Ends .*2099/);
      expect(detail).toContain('Active');
      expect(detail).not.toContain('Expired');

      automations.set([makeAutomation({ schedule: { type: 'cron', expression: '0 9 * * *', timezone: 'UTC', endsAt: past }, nextFireAt: null })]);
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain('Expired');
    });

    it('says Switched off for a job Harness stopped after five failures in a row, not for one the person paused', () => {
      automations.set([makeAutomation({ enabled: false, nextFireAt: null, consecutiveFailures: 5 })]);
      const component = fixture.componentInstance;
      component.select(automations()[0]);
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain('Switched off');

      automations.set([makeAutomation({ enabled: false, nextFireAt: null, consecutiveFailures: 2 })]);
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).not.toContain('Switched off');
    });

    it('shows no Ends line for a job without an end date', () => {
      const component = fixture.componentInstance;
      component.select(automations()[0]);
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).not.toMatch(/\bEnds\b/);
    });
  });

  describe('a job this form can\'t give a start to', () => {
    const byMail = { trigger: { kind: 'mail', watchId: 'rule-1' }, concurrencyPolicy: 'queue', nextFireAt: 1_900_000_000_000 } as const;
    const text = () => (fixture.nativeElement.textContent as string).replace(/\s+/g, ' ');

    function open(overrides: Partial<Automation>, how: 'list' | 'detail' | 'form'): void {
      automations.set([makeAutomation(overrides)]);
      if (how !== 'list') fixture.componentInstance.select(automations()[0]);
      if (how === 'form') fixture.componentInstance.editSelected();
      fixture.detectChanges();
    }

    it('lists it without a time or a way to run it now', () => {
      open(byMail, 'list');
      expect(text()).toContain('When a matching email arrives');
      expect(text()).not.toContain('Daily at 9:00');
      expect(fixture.nativeElement.querySelector('.row-play, app-automation-countdown')).toBeNull();
      open({ trigger: { kind: 'unsupported' } }, 'list');
      expect(text()).toContain('Set by a newer version of Harness');
      expect(findButton('Pause Daily check').getAttribute('aria-disabled')).toBe('true');
    });

    it('shows no time, countdown or Run now in its details', () => {
      open({ ...byMail, schedule: { type: 'cron', expression: '0 9 * * *', timezone: 'UTC', endsAt: 1_900_000_000_000 } }, 'detail');
      const detail = fixture.nativeElement.querySelector('.modal') as HTMLElement;
      expect(detail.textContent).toContain('When a matching email arrives');
      expect(detail.textContent).not.toMatch(/Daily at|Run now|Next|Ends/);
    });

    it('can\'t be edited when a newer Harness set how it starts', () => {
      open({ trigger: { kind: 'unsupported' } }, 'detail');
      const edit = [...fixture.nativeElement.querySelectorAll('.modal button')].find((button) => button.textContent.trim() === 'Edit') as HTMLButtonElement;
      expect(edit.getAttribute('aria-disabled')).toBe('true');
      edit.click();
      expect(fixture.componentInstance.overlay()).toBe('detail');
    });

    it('hides what email fixes in the form, says so, and saves the start as it was', async () => {
      open(byMail, 'form');
      await fixture.whenStable();
      const form = fixture.nativeElement.querySelector('form.form') as HTMLElement;
      for (const name of ['triggerKind', 'scheduleType', 'cronExpression', 'missedRunPolicy', 'concurrencyPolicy', 'preCheckKind', 'slowWhenUnchanged']) {
        expect(form.querySelector(`[name="${name}"]`)).toBeNull();
      }
      expect(form.querySelector('app-automation-mail-job-notice')).not.toBeNull();
      for (const name of ['yoloMode', 'loopEnabled']) {
        const box = form.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
        expect(box.getAttribute('aria-disabled')).toBe('true');
        box.click();
        expect(box.checked).toBe(false);
      }
      expect(fixture.componentInstance.modelPickerProviders()).toEqual(['claude']);
      fixture.componentInstance.patchForm({ name: 'Renamed' });
      await fixture.componentInstance.save();
      expect(store.update).toHaveBeenCalledWith('automation-1', expect.objectContaining({
        name: 'Renamed', trigger: { kind: 'mail', watchId: 'rule-1' }, concurrencyPolicy: 'queue',
      }));
    });

    it('offers only what the form can set, and points to Email for the rest', () => {
      open({}, 'form');
      expect([...fixture.nativeElement.querySelectorAll('[name="triggerKind"] option')].map((option) => option.value)).toEqual(['schedule', 'webhook']);
      expect(text()).toContain('Then add a rule for it on this page, under Email.');
    });
  });

  function findButton(label: string): HTMLButtonElement {
    const button = fixture.nativeElement.querySelector(
      `button[aria-label="${label}"]`,
    ) as HTMLButtonElement | null;
    expect(button).not.toBeNull();
    return button!;
  }
});

describe('AutomationsPageComponent route header', () => {
  it('uses the shared PageHeaderComponent for the page title while shell owns Back navigation', () => {
    expect(componentSource).toContain('PageHeaderComponent');
    expect(templateSource).toContain('<app-page-header');
    expect(templateSource).toContain('heading="Automations"');
    expect(templateSource).not.toContain('backRoute="/"');
    expect(templateSource).not.toContain('<header class="toolbar">');
  });
});
