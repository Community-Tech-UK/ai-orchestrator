import { NgTemplateOutlet } from '@angular/common';
import { DragDropModule } from '@angular/cdk/drag-drop';
import { CUSTOM_ELEMENTS_SCHEMA, signal, ɵresolveComponentResources as resolveComponentResources } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileIpcService } from '../../core/services/ipc/file-ipc.service';
import { HistoryIpcService } from '../../core/services/ipc/history-ipc.service';
import { RecentDirectoriesIpcService } from '../../core/services/ipc/recent-directories-ipc.service';
import { NewSessionDraftService } from '../../core/services/new-session-draft.service';
import { ScratchDirectoryService } from '../../core/services/scratch-directory.service';
import { VisibleInstanceResolver } from '../../core/services/visible-instance-resolver.service';
import { ChatStore } from '../../core/state/chat.store';
import { HistoryStore } from '../../core/state/history.store';
import { InstanceStore, type Instance } from '../../core/state/instance.store';
import { CrossSessionMessagingStore } from '../../core/state/instance/cross-session-messaging.store';
import { LoopStore } from '../../core/state/loop.store';
import { RemoteNodeStore } from '../../core/state/remote-node.store';
import { TerminateConfirmStore } from '../../shared/terminate-confirm/terminate-confirm.store';
import { AioTooltipDirective } from '../../shared/tooltip/aio-tooltip.directive';
import type { ConversationHistoryEntry } from '../../../../shared/types/history.types';
import { NeedsYouStore } from '../workboard/needs-you.store';
import { HiddenSessionMatchesComponent } from './hidden-session-matches.component';
import { InstanceListComponent } from './instance-list.component';
import { ProjectRailBuilderService, type ProjectRailBuildInput } from './project-rail-builder.service';

const template = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), './instance-list.component.html'), 'utf8');
await resolveComponentResources(() => Promise.resolve(''));

const folder = '/private/tmp/check';
const chat = (id: string, displayName: string, metadata?: Record<string, unknown>) => ({
  id, displayName, createdAt: 1000, lastActivity: 1000, historyThreadId: `thread-${id}`, parentId: null, childrenIds: [],
  provider: 'codex', status: 'idle', sessionId: `session-${id}`, workingDirectory: folder, outputBuffer: [], metadata,
}) as unknown as Instance;
const hiddenChat = (id: string, displayName: string) => chat(id, displayName, { automationHidden: true });
const closedHiddenChat = (id: string, displayName: string) => ({
  id, displayName, createdAt: 1000, endedAt: 1000, workingDirectory: folder, messageCount: 2, firstUserMessage: '',
  lastUserMessage: '', status: 'completed', originalInstanceId: `instance-${id}`, parentId: null, sessionId: `session-${id}`,
  provider: 'codex', isHiddenAutomation: true,
}) as unknown as ConversationHistoryEntry;

function railInput(overrides: Partial<ProjectRailBuildInput> = {}): ProjectRailBuildInput {
  return {
    instances: [], historyEntries: [], recentDirectories: [], filter: 'review', status: 'all', location: 'all',
    historyVisibility: 'relevant', historyTimeWindow: 'all', selectedId: null, selectedHistoryEntryId: null,
    collapsed: new Set(), collapsedProjects: new Set(), collapsedHistoryParentIds: new Set(),
    historySortMode: 'last-interacted', rootInstanceOrder: [], showEmptyProjects: false, showHiddenAutomations: false,
    ...overrides,
  };
}

describe('HiddenSessionMatchesComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        { provide: NeedsYouStore, useValue: { sessionIds: () => new Set(), entries: () => [], reasonBySession: () => new Map() } },
        { provide: NewSessionDraftService, useValue: { hasSavedDraftFor: () => false, getDraftUpdatedAt: () => null } },
        { provide: ScratchDirectoryService, useValue: { isScratch: () => false } },
      ],
    });
  });
  afterEach(() => TestBed.resetTestingModule());

  /** The real list builder runs, so the number is of sessions its own rules let in. */
  function mount(input: ProjectRailBuildInput, revealed = false) {
    const fixture = TestBed.createComponent(HiddenSessionMatchesComponent);
    fixture.componentRef.setInput('revealed', revealed);
    const show = (next: ProjectRailBuildInput) => {
      fixture.componentRef.setInput('railInput', next);
      fixture.componentRef.setInput('shownGroups', TestBed.inject(ProjectRailBuilderService).buildProjectGroups(next));
      fixture.detectChanges();
    };
    show(input);
    const host = fixture.nativeElement as HTMLElement;
    return { fixture, host, show, text: () => host.textContent?.replace(/\s+/g, ' ').trim() ?? '' };
  }

  it('counts only the hidden sessions that match the search, open and closed', () => {
    const { text } = mount(railInput({
      instances: [chat('a', 'Review the plan'), hiddenChat('b', 'Review check 1'), hiddenChat('c', 'Other work')],
      historyEntries: [closedHiddenChat('d', 'Review check 2')],
    }));

    expect(text()).toBe('2 hidden sessions match. Show them');
  });

  it.each([['hidden', { automationHidden: true }, 2], ['shown', undefined, 1]] as const)(
    'counts a closed hidden session under a %s open one', (_parent, metadata, expected) => {
      const { text } = mount(railInput({
        instances: [chat('p', 'Review check 1', metadata)],
        historyEntries: [{ ...closedHiddenChat('d', 'Review check 2'), parentId: 'p' }],
      }));

      expect(text()).toMatch(new RegExp(`^${expected} hidden`));
    });

  it('says it plainly for one match, and tells its parent when the button is used', () => {
    const { fixture, host, text } = mount(railInput({ instances: [hiddenChat('b', 'Review check 1')] }));

    expect(text()).toBe('1 hidden session matches. Show it');
    host.querySelector('button')!.click();
    expect(fixture.componentInstance.revealed()).toBe(true);
  });

  it('counts the ones it has shown, because some may be behind "Show more" or in a closed project, and can hide them', () => {
    const instances = [chat('a', 'Review the plan'), hiddenChat('b', 'Review check 1'), hiddenChat('c', 'Review check 2')];
    const { fixture, host, text } = mount(railInput({ instances, showHiddenAutomations: true }), true);

    expect(text()).toBe('2 hidden sessions included. Hide them');
    host.querySelector('button')!.click();
    expect(fixture.componentInstance.revealed()).toBe(false);
  });

  it.each([
    ['there is no search', { filter: '  ' }],
    ['hidden sessions already show', { showHiddenAutomations: true }],
    ['none of them match', { filter: 'invoice' }],
    ['another filter leaves them out', { location: 'remote' as const }],
  ])('says nothing when %s', (_when, overrides) => {
    const { host, text } = mount(railInput({ instances: [hiddenChat('b', 'Review check 1')], ...overrides }));

    expect(text()).toBe('');
    expect(host.querySelector('button')).toBeNull();
  });

  it('announces a change from inside a region that was already on the page', () => {
    const { host, show } = mount(railInput());
    const region = host.querySelector('[role="status"]');
    expect(region).not.toBeNull();

    show(railInput({ instances: [hiddenChat('b', 'Review check 1')] }));
    expect(host.querySelector('[role="status"]')).toBe(region);
    expect(region!.textContent).toContain('1 hidden session matches.');
  });
});

describe('a project list search that matches hidden sessions', () => {
  beforeEach(() => {
    localStorage.clear();
    // The real template, list builder and notice; the rows and unrelated controls stay plain elements.
    TestBed.overrideComponent(InstanceListComponent, { set: { template, templateUrl: undefined, styles: [], styleUrl: undefined,
      imports: [NgTemplateOutlet, DragDropModule, AioTooltipDirective, HiddenSessionMatchesComponent], schemas: [CUSTOM_ELEMENTS_SCHEMA] } });
    TestBed.configureTestingModule({ providers: [
      { provide: NeedsYouStore, useValue: { sessionIds: () => new Set(), entries: () => [], reasonBySession: () => new Map() } },
      { provide: NewSessionDraftService, useValue: { revision: signal(0), hasSavedDraftFor: () => false, getDraftUpdatedAt: () => null } },
      { provide: ScratchDirectoryService, useValue: { isScratch: () => false } },
      { provide: CrossSessionMessagingStore, useValue: {} },
      { provide: TerminateConfirmStore, useValue: {} },
      { provide: ChatStore, useValue: { deselect: vi.fn() } },
      { provide: InstanceStore, useValue: { selectedInstanceId: signal(null), selectedInstance: signal(null),
        instances: signal([]), rootInstances: signal([]), instancesMap: signal(new Map()) } },
      { provide: HistoryStore, useValue: { entries: signal([closedHiddenChat('d', 'Review check 2')]), previewEntryId: signal(null), loadHistory: vi.fn() } },
      { provide: LoopStore, useValue: { runningChatIds: signal(new Set()), ensureWired: vi.fn() } },
      { provide: RemoteNodeStore, useValue: { hasNodes: signal(false) } },
      { provide: VisibleInstanceResolver, useValue: { setProjectGroupsSource: vi.fn(), clearProjectGroupsSource: vi.fn() } },
      { provide: RecentDirectoriesIpcService, useValue: { getDirectories: async () => [], addDirectory: vi.fn(async () => true) } },
      { provide: FileIpcService, useValue: { editorGetDefault: vi.fn(async () => ({ success: false })) } },
      { provide: HistoryIpcService, useValue: {} },
    ] });
  });
  afterEach(() => { vi.useRealTimers(); localStorage.clear(); TestBed.resetTestingModule(); });

  it('shows them on request, and hides them again once the search is cleared', () => {
    vi.useFakeTimers();
    const fixture = TestBed.createComponent(InstanceListComponent);
    const host = fixture.nativeElement as HTMLElement;
    document.body.appendChild(host);
    try {
      const search = host.querySelector<HTMLInputElement>('.filter-input')!;
      const searchFor = (text: string) => {
        search.value = text;
        search.dispatchEvent(new Event('input'));
        vi.advanceTimersByTime(300);
        fixture.detectChanges();
      };
      const rows = () => host.querySelectorAll('.history-entry').length;
      fixture.detectChanges();

      searchFor('review');
      expect(rows()).toBe(0);
      const show = host.querySelector<HTMLButtonElement>('.hidden-matches-show')!;
      expect(show.textContent?.trim()).toBe('Show it');
      const list = fixture.componentInstance;

      show.focus();
      show.click();
      fixture.detectChanges();
      expect(rows()).toBe(1);
      expect(show.textContent?.trim()).toBe('Hide it');
      expect(document.activeElement).toBe(show);
      expect(list.showHiddenAutomations()).toBe(false);
      // The Ready and All counts are of the same sessions as the list. The tabs are a plain element here.
      expect((host.querySelector('app-session-attention-tabs') as unknown as { showHiddenAutomations: boolean }).showHiddenAutomations).toBe(true);

      search.value = '';
      search.dispatchEvent(new Event('input'));
      vi.advanceTimersByTime(100);
      fixture.detectChanges();
      expect(rows()).toBe(1); // the old search still applies for a moment, so nothing jumps
      searchFor('check');
      expect(rows()).toBe(1); // still the same search, in other words

      searchFor('');
      expect(rows()).toBe(0);
      searchFor('review');
      expect(rows()).toBe(0);
      expect(host.querySelector('.hidden-matches-show')?.textContent?.trim()).toBe('Show it');

      host.querySelector<HTMLButtonElement>('.hidden-matches-show')!.click();
      list.onShowHiddenAutomationsChange({ target: { checked: true } } as unknown as Event);
      fixture.detectChanges();
      expect(rows()).toBe(1); // the saved choice takes over, so there is nothing here to hide
      expect(host.querySelector('.hidden-matches-show')).toBeNull();
    } finally { fixture.destroy(); host.remove(); }
  });
});
