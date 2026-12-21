import { TestBed } from '@angular/core/testing';
import { signal, ɵresolveComponentResources as resolveComponentResources } from '@angular/core';
import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PauseStore } from '../pause/pause.store';
import { workControlLabel } from './global-pause-presentation';
import { WorkControlComponent } from './work-control.component';
import { GlobalPauseStore } from './global-pause.store';
import { SettingsStore } from '../settings.store';
import { GlobalPauseIpcService } from '../../services/ipc/global-pause-ipc.service';
import { InstanceStateService } from '../instance/instance-state.service';
import type { GlobalPauseState } from '@contracts/schemas/global-pause';

await resolveComponentResources(url => Promise.resolve(url.endsWith('work-control.component.html')
  ? readFileSync('src/renderer/app/core/state/global-pause/work-control.component.html', 'utf8') : ''));

describe('WorkControlComponent', () => {
  const state = signal<GlobalPauseState>({ phase: 'none', since: null, reason: null, batchId: null,
    heldInstanceIds: [], entries: [], completedNotes: 0, totalNotes: 0, resumeInterrupted: false, stale: false, summary: null });
  const command = vi.fn();
  const set = vi.fn();
  const pauseFeatureEnabled = signal(false);
  const setManual = vi.fn();
  const buttonLabels = (el: HTMLElement) => [...el.querySelectorAll('button')].map(b => b.textContent?.trim());
  beforeEach(() => {
    pauseFeatureEnabled.set(false);
    vi.clearAllMocks();
    state.update(s => ({ ...s, phase: 'none', collectionStage: undefined, entries: [], completedNotes: 0, totalNotes: 0, resumeInterrupted: false, runningWork: undefined, collectionFailed: undefined }));
    TestBed.configureTestingModule({ imports: [WorkControlComponent], providers: [
      { provide: GlobalPauseStore, useValue: { state, error: signal(null), command, initialize: vi.fn() } },
      { provide: SettingsStore, useValue: {
        get: (key: string) => key === 'pauseFeatureEnabled' ? pauseFeatureEnabled() : 3, set, isInitialized: () => true } },
      { provide: PauseStore, useValue: { manualPaused: signal(false), setManual } },
      { provide: GlobalPauseIpcService, useValue: { quit: vi.fn() } },
      { provide: InstanceStateService, useValue: { state: signal({ instances: new Map() }) } },
    ] });
  });
  it('offers Resume and no second pause when a saved pause has nothing running', () => {
    state.update(s => ({ ...s, phase: 'ready', runningWork: { sessions: 0, queueJobs: 0, loops: 0 } }));
    const fixture = TestBed.createComponent(WorkControlComponent);
    fixture.detectChanges();
    const labels = buttonLabels(fixture.nativeElement);
    expect(labels).toContain('Resume');
    expect(labels).not.toContain('Pause for restart');
    expect(labels).not.toContain('Pause now without notes');
    expect(fixture.nativeElement.textContent).not.toContain('A session is working again');
  });
  it('puts Resume above a second pause when a session is working again', () => {
    state.update(s => ({ ...s, phase: 'ready', runningWork: { sessions: 1, queueJobs: 0, loops: 0 } }));
    const fixture = TestBed.createComponent(WorkControlComponent);
    fixture.detectChanges();
    const labels = buttonLabels(fixture.nativeElement);
    expect(labels).toContain('Resume');
    expect(labels).toContain('Pause for restart');
    expect(labels.indexOf('Resume')).toBeLessThan(labels.indexOf('Pause for restart'));
    expect(fixture.nativeElement.textContent).toContain('A session is working again');
  });
  it('ignores queue jobs and loops the saved pause has stopped', () => {
    state.update(s => ({ ...s, phase: 'ready', runningWork: { sessions: 0, queueJobs: 2, loops: 1 } }));
    const fixture = TestBed.createComponent(WorkControlComponent);
    fixture.detectChanges();
    expect(buttonLabels(fixture.nativeElement)).not.toContain('Pause for restart');
  });
  it('keeps the pause buttons while holding new work', () => {
    state.update(s => ({ ...s, phase: 'holding' }));
    const fixture = TestBed.createComponent(WorkControlComponent);
    fixture.detectChanges();
    expect(buttonLabels(fixture.nativeElement)).toEqual(expect.arrayContaining(['Pause for restart', 'Pause now without notes', 'Release']));
  });
  it('never offers a pause while resuming, even with sessions working', () => {
    state.update(s => ({ ...s, phase: 'resuming', runningWork: { sessions: 2, queueJobs: 0, loops: 0 } }));
    const fixture = TestBed.createComponent(WorkControlComponent);
    fixture.detectChanges();
    expect(buttonLabels(fixture.nativeElement)).not.toContain('Pause for restart');
  });
  it('offers only Resume the rest after an interrupted resume, even with sessions working', () => {
    state.update(s => ({ ...s, phase: 'resuming', resumeInterrupted: true, runningWork: { sessions: 2, queueJobs: 0, loops: 0 } }));
    const fixture = TestBed.createComponent(WorkControlComponent);
    fixture.detectChanges();
    const labels = buttonLabels(fixture.nativeElement);
    expect(labels).toContain('Resume the rest');
    expect(labels).not.toContain('Pause for restart');
    expect(fixture.nativeElement.textContent).not.toContain('A session is working again');
  });
  it('keeps the pause buttons when nothing is paused yet', () => {
    const fixture = TestBed.createComponent(WorkControlComponent);
    fixture.detectChanges();
    expect(buttonLabels(fixture.nativeElement)).toEqual(expect.arrayContaining(['Pause for restart', 'Pause now without notes']));
  });
  it('offers retry, Resume and Discard after a failed pause, without Skip or Quit', () => {
    state.update(s => ({ ...s, phase: 'collecting', totalNotes: 2, runningWork: { sessions: 2, queueJobs: 0, loops: 0 } }));
    const fixture = TestBed.createComponent(WorkControlComponent);
    fixture.detectChanges();
    expect(buttonLabels(fixture.nativeElement)).not.toContain('Pause for restart');
    expect(buttonLabels(fixture.nativeElement)).not.toContain('Resume');
    state.update(s => ({ ...s, collectionFailed: true }));
    fixture.detectChanges();
    const labels = buttonLabels(fixture.nativeElement);
    expect(labels).toEqual(expect.arrayContaining(['Try again', 'Pause now without notes', 'Resume', 'Discard']));
    expect(fixture.nativeElement.textContent).toContain('Anything still running is left alone.');
    expect(labels).not.toContain('Skip the rest');
    expect(labels).not.toContain('Quit Harness');
    expect(fixture.nativeElement.querySelector('summary').textContent).toContain('Pause did not finish');
  });
  it('has one Try again after a failed pause, and it pauses again', () => {
    TestBed.overrideProvider(GlobalPauseStore, { useValue: { state, error: signal('Checkpoint could not finish'), command, initialize: vi.fn(), refresh: vi.fn() } });
    state.update(s => ({ ...s, phase: 'collecting', collectionFailed: true }));
    const fixture = TestBed.createComponent(WorkControlComponent);
    fixture.detectChanges();
    const retries = [...fixture.nativeElement.querySelectorAll('button')].filter((b: HTMLButtonElement) => b.textContent?.trim() === 'Try again');
    expect(retries).toHaveLength(1);
    retries[0].click();
    expect(command).toHaveBeenCalledWith('restart', { withNotes: true });
  });
  it('shows Quit Harness only once the pause is saved, not after an interrupted resume', () => {
    state.update(s => ({ ...s, phase: 'resuming', resumeInterrupted: true }));
    const interrupted = TestBed.createComponent(WorkControlComponent);
    interrupted.detectChanges();
    expect(buttonLabels(interrupted.nativeElement)).toContain('Resume the rest');
    expect(buttonLabels(interrupted.nativeElement)).not.toContain('Quit Harness');
    expect(interrupted.nativeElement.textContent).not.toContain('Restart it yourself');
    state.update(s => ({ ...s, phase: 'ready', resumeInterrupted: false }));
    interrupted.detectChanges();
    expect(buttonLabels(interrupted.nativeElement)).toContain('Quit Harness');
  });
  it('renders collection progress and allows skipping remaining model calls', () => {
    state.update(s => ({ ...s, phase: 'collecting', completedNotes: 4, totalNotes: 6 }));
    const fixture = TestBed.createComponent(WorkControlComponent);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Writing notes: 4 of 6');
    const button = [...fixture.nativeElement.querySelectorAll('button')].find((b: unknown) => (b as HTMLButtonElement).textContent?.includes('Skip the rest')) as HTMLButtonElement;
    button.click();
    expect(command).toHaveBeenCalledWith('skip-notes', undefined);
  });
  it('explains discard before deleting notes', () => {
    state.update(s => ({ ...s, phase: 'ready' }));
    const fixture = TestBed.createComponent(WorkControlComponent);
    fixture.detectChanges();
    const button = [...fixture.nativeElement.querySelectorAll('button')].find((b: unknown) => (b as HTMLButtonElement).textContent?.trim() === 'Discard') as HTMLButtonElement;
    button.click(); fixture.detectChanges();
    expect(command).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain('Deletes the saved notes');
    expect(fixture.nativeElement.textContent).toContain('stay paused');
    const confirm = [...fixture.nativeElement.querySelectorAll('button')].find((b: unknown) => (b as HTMLButtonElement).textContent?.trim() === 'Delete notes and discard') as HTMLButtonElement;
    confirm.click();
    expect(command).toHaveBeenCalledWith('discard', undefined);
  });
  it('shows background work stopping before note collection starts', () => {
    state.update(s => ({ ...s, phase: 'collecting', collectionStage: 'stopping-work', totalNotes: 15 }));
    const fixture = TestBed.createComponent(WorkControlComponent);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('summary').textContent).toContain('Stopping background work');
    expect(fixture.nativeElement.querySelector('[role="status"]').textContent).toContain('Stopping background work');
    expect(fixture.nativeElement.textContent).not.toContain('Writing notes:');
    state.update(s => ({ ...s, collectionStage: 'writing-notes', completedNotes: 1 }));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('summary').textContent).toContain('Writing notes: 1 of 15');
  });
  it('saves a workload change through the shared setting', () => {
    const fixture = TestBed.createComponent(WorkControlComponent);
    fixture.detectChanges();
    const slider = fixture.nativeElement.querySelector('input[type=range]') as HTMLInputElement;
    slider.value = '1'; slider.dispatchEvent(new Event('change'));
    expect(set).toHaveBeenCalledWith('workloadLevel', 1);
  });
  it('explains a saved first message without displaying internal bookkeeping', () => {
    state.update(s => ({ ...s, phase: 'ready', entries: [{
      id: 'entry', kind: 'session', targetId: 'chat', displayName: 'Starting session', workspace: null,
      provider: null, originalInstanceId: 'chat', historyThreadId: null, providerSessionId: null,
      wasBusy: true, noteText: 'The first message is waiting.', noteKind: 'basic', state: 'ready',
      voidReason: 'initial-prompt-queued', createdAt: 0, updatedAt: 0,
    }] }));
    const fixture = TestBed.createComponent(WorkControlComponent);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('initial-prompt-queued');
    expect(fixture.nativeElement.textContent).toContain('Your first message is saved and will be sent when you resume.');
  });
  it('names the menu Pause everywhere and never Work', () => {
    const fixture = TestBed.createComponent(WorkControlComponent);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('summary')?.textContent?.trim()).toBe('Pause');
    expect(el.querySelector('h2')?.textContent?.trim()).toBe('Pause');
    expect(el.querySelector('section')?.getAttribute('aria-label')).toBe('Pause controls');
    expect(el.querySelector('summary')?.textContent).not.toMatch(/\bWork\b/);
    expect(el.querySelector('h2')?.textContent).not.toMatch(/\bWork\b/);
    expect(workControlLabel(state(), 0)).toBe('Pause');
  });
  it('keeps the Pause name when the workload is not the default', () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ imports: [WorkControlComponent], providers: [
      { provide: GlobalPauseStore, useValue: { state, error: signal(null), command, initialize: vi.fn() } },
      { provide: SettingsStore, useValue: { get: (key: string) => key === 'workloadLevel' ? 1 : false, set, isInitialized: () => true } },
      { provide: PauseStore, useValue: { manualPaused: signal(false), setManual } },
      { provide: GlobalPauseIpcService, useValue: { quit: vi.fn() } },
      { provide: InstanceStateService, useValue: { state: signal({ instances: new Map() }) } },
    ] });
    const fixture = TestBed.createComponent(WorkControlComponent);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('summary').textContent.trim()).toMatch(/^Pause · /);
  });
  it('says pause controls and Try again when the state cannot be read', () => {
    TestBed.resetTestingModule();
    const refresh = vi.fn();
    TestBed.configureTestingModule({ imports: [WorkControlComponent], providers: [
      { provide: GlobalPauseStore, useValue: { state, error: signal('Could not read the pause controls. Reopen the panel to try again.'), command, initialize: vi.fn(), refresh } },
      { provide: SettingsStore, useValue: { get: (key: string) => key === 'pauseFeatureEnabled' ? false : 3, set, isInitialized: () => true } },
      { provide: PauseStore, useValue: { manualPaused: signal(false), setManual } },
      { provide: GlobalPauseIpcService, useValue: { quit: vi.fn() } },
      { provide: InstanceStateService, useValue: { state: signal({ instances: new Map() }) } },
    ] });
    const fixture = TestBed.createComponent(WorkControlComponent);
    fixture.detectChanges();
    const retry = [...fixture.nativeElement.querySelectorAll('button')].find((b: unknown) => (b as HTMLButtonElement).textContent?.trim() === 'Try again') as HTMLButtonElement;
    expect(retry).toBeTruthy();
    expect(fixture.nativeElement.textContent).not.toContain('Retry work controls');
    retry.click();
    expect(refresh).toHaveBeenCalled();
  });
  it('holds the network pause inside the menu only when the setting is on', () => {
    pauseFeatureEnabled.set(true);
    const on = TestBed.createComponent(WorkControlComponent);
    on.detectChanges();
    const button = [...on.nativeElement.querySelectorAll('button')].find((b: unknown) => (b as HTMLButtonElement).textContent?.trim() === 'Pause network use') as HTMLButtonElement;
    expect(button).toBeTruthy();
    expect(on.nativeElement.querySelector('section').contains(button)).toBe(true);
    button.click();
    expect(setManual).toHaveBeenCalledWith(true);
    TestBed.resetTestingModule();
    pauseFeatureEnabled.set(false);
    TestBed.configureTestingModule({ imports: [WorkControlComponent], providers: [
      { provide: GlobalPauseStore, useValue: { state, error: signal(null), command, initialize: vi.fn() } },
      { provide: SettingsStore, useValue: { get: (key: string) => key === 'pauseFeatureEnabled' ? false : 3, set, isInitialized: () => true } },
      { provide: PauseStore, useValue: { manualPaused: signal(false), setManual } },
      { provide: GlobalPauseIpcService, useValue: { quit: vi.fn() } },
      { provide: InstanceStateService, useValue: { state: signal({ instances: new Map() }) } },
    ] });
    const off = TestBed.createComponent(WorkControlComponent);
    off.detectChanges();
    expect(off.nativeElement.querySelector('app-pause-toggle')).toBeNull();
    expect(off.nativeElement.textContent).not.toContain('network use');
  });
});
