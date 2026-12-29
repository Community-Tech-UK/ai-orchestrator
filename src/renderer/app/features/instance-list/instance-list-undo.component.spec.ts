import { CUSTOM_ELEMENTS_SCHEMA, signal, ɵresolveComponentResources as resolveComponentResources } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NgTemplateOutlet } from '@angular/common';
import { DragDropModule } from '@angular/cdk/drag-drop';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CrossSessionMessagingStore } from '../../core/state/instance/cross-session-messaging.store';
import { TerminateConfirmStore } from '../../shared/terminate-confirm/terminate-confirm.store';
import { InstanceListComponent } from './instance-list.component';
import { InstanceStore } from '../../core/state/instance.store';
import { HistoryStore } from '../../core/state/history.store';
import { LoopStore } from '../../core/state/loop.store';
import { RemoteNodeStore } from '../../core/state/remote-node.store';
import { NewSessionDraftService } from '../../core/services/new-session-draft.service';
import { ComposerFocusService } from '../../core/services/composer-focus.service';
import { ChatStore } from '../../core/state/chat.store';
import { VisibleInstanceResolver } from '../../core/services/visible-instance-resolver.service';
import { RecentDirectoriesIpcService } from '../../core/services/ipc/recent-directories-ipc.service';
import { FileIpcService } from '../../core/services/ipc/file-ipc.service';
import { HistoryIpcService } from '../../core/services/ipc/history-ipc.service';
import { ProjectRailBuilderService } from './project-rail-builder.service';
import { ProjectRailPathService } from './project-rail-path.service';
import { HistoryRailService } from './history-rail.service';
import { ToastService } from '../../core/services/toast.service';
import { ContextMenuComponent } from '../../shared/components/context-menu/context-menu.component';
import { AioTooltipDirective } from '../../shared/tooltip/aio-tooltip.directive';
import type { ProjectGroup } from './instance-list.types';
import type { ConversationHistoryEntry } from '../../../../shared/types/history.types';
import type { Instance } from '../../core/state/instance/instance.types';

const template = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), './instance-list.component.html'), 'utf8');
await resolveComponentResources(() => Promise.resolve(''));
const entry = { id: 'history-1', displayName: 'Example session', sessionId: 'session-1', provider: 'claude', workingDirectory: '/example',
  endedAt: 1, isAutomation: true } as ConversationHistoryEntry;
const group: ProjectGroup = { key: '/example', path: '/example', title: 'Example', subtitle: '/example', createdAt: 1,
  sessionCount: 1, busyCount: 0, hasSelectedInstance: false, isExpanded: true, isPinned: false, hasDraft: true,
  draftUpdatedAt: null, projectStateLabel: 'History', projectStateTone: 'history', lastActivity: 1, liveItems: [],
  historyItems: [{ kind: 'history', entry, hasChildren: true, childrenCount: 1, isExpanded: false, children: [] }] };

describe('Session list actions', () => {
  const restoring = signal(false);
  const archiveEntry = vi.fn(async () => true);
  const unarchiveEntry = vi.fn(async () => true);
  beforeEach(() => {
    localStorage.clear(); restoring.set(false); archiveEntry.mockClear(); unarchiveEntry.mockClear();
    TestBed.overrideComponent(InstanceListComponent, { set: { template, templateUrl: undefined,
      imports: [NgTemplateOutlet, DragDropModule, AioTooltipDirective, ContextMenuComponent], styles: [], styleUrl: undefined,
      styleUrls: [], schemas: [CUSTOM_ELEMENTS_SCHEMA] } });
    const previewEntryId = signal<string | null>(null);
    TestBed.configureTestingModule({ providers: [
      { provide: CrossSessionMessagingStore, useValue: {} },
      { provide: TerminateConfirmStore, useValue: {} },
      { provide: ChatStore, useValue: { deselect: vi.fn() } },
      { provide: InstanceStore, useValue: { selectedInstanceId: signal(null), selectedInstance: signal(null),
        instances: signal([]), rootInstances: signal([]), setSelectedInstance: vi.fn() } },
      { provide: HistoryStore, useValue: { entries: signal([entry]), previewEntryId, loadHistory: vi.fn(), archiveEntry, unarchiveEntry,
        clearSelection: vi.fn(), loadConversation: vi.fn(async (id: string) => { previewEntryId.set(id); return { entry, messages: [] }; }) } },
      { provide: LoopStore, useValue: { runningChatIds: signal(new Set()), ensureWired: vi.fn() } },
      { provide: RemoteNodeStore, useValue: { hasNodes: signal(false) } },
      { provide: NewSessionDraftService, useValue: { revision: signal(0), open: vi.fn() } },
      { provide: VisibleInstanceResolver, useValue: { setProjectGroupsSource: vi.fn(), clearProjectGroupsSource: vi.fn() } },
      { provide: RecentDirectoriesIpcService, useValue: { getDirectories: async () => [{ path: '/example' }], addDirectory: vi.fn(async () => undefined) } },
      { provide: FileIpcService, useValue: { editorGetDefault: vi.fn(async () => ({ success: false })) } }, { provide: HistoryIpcService, useValue: {} },
      { provide: ProjectRailBuilderService, useValue: { buildProjectGroups: () => [group] } },
      { provide: ProjectRailPathService, useValue: {
        getSessionProjectPath: ProjectRailPathService.prototype.getSessionProjectPath,
        getInstanceProjectPath: ProjectRailPathService.prototype.getInstanceProjectPath,
        getInstanceProjectNodeId: ProjectRailPathService.prototype.getInstanceProjectNodeId,
        getProjectKey: (path: string) => path.toLowerCase(),
      } },
      { provide: HistoryRailService, useValue: { historyDisplayLimit: 5, getVisibleHistoryItems: () => group.historyItems,
        restoringHistoryIds: signal(new Set<string>()), clearThreadUnread: vi.fn(),
        getHistoryThreadId: HistoryRailService.prototype.getHistoryThreadId, markHistoryEntriesSeen: vi.fn(),
        isPinnedHistory: () => false, isRestoringHistory: restoring, isThreadUnread: () => true,
        getHistoryProviderVisual: () => ({ label: 'Claude', icon: 'anthropic', color: '#fff' }),
        getHistoryTitle: () => 'The complete history thread name before truncation', getHistoryPreviewTitle: () => 'The complete history thread…',
        getHistoryChangeSummary: () => ({ additions: 2, deletions: 1 }), formatHistoryTime: () => '1m',
      } },
    ] });
  });
  afterEach(() => TestBed.resetTestingModule());

  it('archives immediately from the row action and restores the thread with Undo', async () => {
    const fixture = TestBed.createComponent(InstanceListComponent); fixture.detectChanges();
    const toast = TestBed.inject(ToastService);
    const host = fixture.nativeElement as HTMLElement;
    host.querySelector<HTMLButtonElement>('.history-entry-action')!.click(); fixture.detectChanges();
    expect(archiveEntry).toHaveBeenCalledExactlyOnceWith('history-1');
    await fixture.whenStable();
    expect(toast.toasts()).toHaveLength(1);
    expect(toast.toasts()[0]).toMatchObject({ text: 'Archived "Example session"', type: 'success',
      durationMs: 5000, action: { label: 'Undo' } });
    expect(unarchiveEntry).not.toHaveBeenCalled();
    await toast.toasts()[0].action!.run();
    expect(unarchiveEntry).toHaveBeenCalledExactlyOnceWith('history-1');
    expect(toast.toasts()[0].text).toBe('Restored: Archived "Example session"');
  });
  it('archives from the real thread context menu and restores from its Undo notice', async () => {
    const fixture = TestBed.createComponent(InstanceListComponent);
    try {
      fixture.detectChanges();
      fixture.nativeElement.querySelector('.history-entry').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
      await fixture.whenStable(); fixture.detectChanges();
      const archive = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
        .find((button) => button.textContent?.trim() === 'Archive session');
      expect(archive).toBeDefined();
      expect(archiveEntry).not.toHaveBeenCalled();
      archive!.click();
      await fixture.whenStable(); fixture.detectChanges();
      expect(archiveEntry).toHaveBeenCalledExactlyOnceWith('history-1');
      const toast = TestBed.inject(ToastService).toasts()[0];
      expect(toast).toMatchObject({ text: 'Archived "Example session"', durationMs: 5000, action: { label: 'Undo' } });
      await toast.action!.run();
      expect(unarchiveEntry).toHaveBeenCalledExactlyOnceWith('history-1');
    } finally { fixture.destroy(); }
  });

  it('keeps the project menu open for a click in a confirm box, so the box can hand focus back to the item (LT-1358)', () => {
    const fixture = TestBed.createComponent(InstanceListComponent);
    const overlay = document.createElement('app-confirm-dialog');
    overlay.innerHTML = '<div class="confirm-overlay"><section role="dialog" aria-modal="true">'
      + '<button type="button" data-cancel>Cancel</button></section></div>';
    document.body.appendChild(overlay);
    try {
      fixture.detectChanges();
      const list = fixture.componentInstance;
      list.openProjectMenuKey.set('/example');
      overlay.querySelector('button')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(list.openProjectMenuKey()).toBe('/example');
      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(list.openProjectMenuKey()).toBeNull();
    } finally { overlay.remove(); fixture.destroy(); }
  });

  it('greys out Remove project while a session is open in it, and clicking it removes nothing', async () => {
    const instance = { id: 'live-1', provider: 'claude', status: 'idle', workingDirectory: '/example',
      childrenIds: [], executionLocation: { type: 'local' } } as unknown as Instance;
    // The filters hide the session, so the project shows with history only.
    TestBed.overrideProvider(InstanceStore, { useValue: { selectedInstanceId: signal(null), selectedInstance: signal(null),
      instances: signal([instance]), rootInstances: signal([instance]), setSelectedInstance: vi.fn() } });
    const fixture = TestBed.createComponent(InstanceListComponent);
    try {
      fixture.detectChanges();
      const host = fixture.nativeElement as HTMLElement;
      host.querySelector<HTMLButtonElement>('[aria-label="Project options"]')!.click();
      await fixture.whenStable(); fixture.detectChanges();
      const remove = [...host.querySelectorAll<HTMLButtonElement>('.project-menu-item')]
        .find((button) => button.textContent?.trim() === 'Remove project')!;
      expect(remove.getAttribute('aria-disabled')).toBe('true');
      remove.click();
      await fixture.whenStable(); fixture.detectChanges();
      expect(host.querySelector('.project-menu')).not.toBeNull();
      expect(archiveEntry).not.toHaveBeenCalled();
    } finally { fixture.destroy(); }
  });

  it.each(['claude', 'opencode', 'antigravity'])('offers both restart choices in a %s session\'s menu', async (provider) => {
    // Restart keeps the conversation for every provider (16 Nov 2026), so neither
    // choice may be hidden for providers without native resume.
    const fixture = TestBed.createComponent(InstanceListComponent);
    try {
      fixture.detectChanges();
      const instance = { id: 'live-1', provider, status: 'idle', workingDirectory: '/example',
        childrenIds: [], executionLocation: { type: 'local' } } as unknown as Instance;
      await fixture.componentInstance.onInstanceContextMenu({ event: new MouseEvent('contextmenu'), instance, displayTitle: 'Live' });
      await fixture.whenStable(); fixture.detectChanges();
      const labels = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].map((button) => button.textContent?.trim());
      expect(labels).toEqual(expect.arrayContaining(['Restart and resume', 'Restart (fresh context)']));
    } finally { fixture.destroy(); }
  });

  it.each([
    ['an ordinary session on another computer', { workingDirectory: '/project' }, 'other'],
    ['a Plan Queue job on another computer', { workingDirectory: '/Users/tester/.orchestrator/queue-worktrees/queue/item-1',
      metadata: { planQueueWorkspace: '/project' } }, null],
  ])('records and reopens the project of %s on the computer it is on', async (_name, session, nodeId) => {
    const instance = { id: 'live-1', provider: 'claude', status: 'busy', childrenIds: [],
      executionLocation: { type: 'remote', nodeId: 'other' }, ...session } as unknown as Instance;
    const addDirectory = vi.fn(async () => undefined);
    TestBed.overrideProvider(RecentDirectoriesIpcService, { useValue: { getDirectories: async () => [], addDirectory } });
    TestBed.overrideProvider(InstanceStore, { useValue: { selectedInstanceId: signal(null), selectedInstance: signal(null),
      instances: signal([instance]), rootInstances: signal([instance]), setSelectedInstance: vi.fn() } });
    const fixture = TestBed.createComponent(InstanceListComponent);
    try {
      fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
      expect(addDirectory).toHaveBeenCalledWith('/project', nodeId ? { nodeId } : undefined);
      const live = { ...group, key: '/project', path: '/project', liveItems: [{ kind: 'live', instance }] } as unknown as ProjectGroup;
      fixture.componentInstance.startProjectConversation(live, new MouseEvent('click'));
      expect(TestBed.inject(NewSessionDraftService).open).toHaveBeenCalledWith('/project', nodeId);
    } finally { fixture.destroy(); }
  });

  describe('opening a session puts the cursor in its message box', () => {
    const pending = () => TestBed.inject(ComposerFocusService).pending();

    it('asks for a clicked live session\'s message box', () => {
      const fixture = TestBed.createComponent(InstanceListComponent); fixture.detectChanges();
      fixture.componentInstance.onSelectInstance('live-1');
      expect(pending()).toEqual({ target: 'live-1' });
    });
    it('closes an open chat and asks for the new-session message box from a project\'s new-session button', () => {
      const fixture = TestBed.createComponent(InstanceListComponent); fixture.detectChanges();
      fixture.componentInstance.startProjectConversation(group, new MouseEvent('click'));
      expect(TestBed.inject(ChatStore).deselect).toHaveBeenCalledOnce();
      expect(TestBed.inject(NewSessionDraftService).open).toHaveBeenCalledWith('/example', null);
      expect(pending()).toEqual({ target: 'new' });
    });
    it('asks for the preview message box when a past session is opened', async () => {
      const fixture = TestBed.createComponent(InstanceListComponent); fixture.detectChanges();
      await fixture.componentInstance.onPreviewHistory('history-1');
      expect(pending()).toEqual({ target: 'history-preview:history-1' });
    });
    it('leaves a session opened while a past one loads on screen', async () => {
      const fixture = TestBed.createComponent(InstanceListComponent); fixture.detectChanges();
      vi.mocked(TestBed.inject(HistoryStore).loadConversation).mockResolvedValueOnce({ entry, messages: [] });
      fixture.componentInstance.onSelectInstance('live-1');
      await fixture.componentInstance.onPreviewHistory('history-1');
      expect(TestBed.inject(InstanceStore).setSelectedInstance).toHaveBeenCalledExactlyOnceWith('live-1');
      expect(pending()).toEqual({ target: 'live-1' });
    });
    it('leaves focus alone when a session is right-clicked', async () => {
      const fixture = TestBed.createComponent(InstanceListComponent);
      try {
        fixture.detectChanges();
        const instance = { id: 'live-1', provider: 'claude', status: 'idle', workingDirectory: '/example',
          childrenIds: [], executionLocation: { type: 'local' } } as unknown as Instance;
        await fixture.componentInstance.onInstanceContextMenu({ event: new MouseEvent('contextmenu'), instance, displayTitle: 'Live' });
        expect(TestBed.inject(InstanceStore).setSelectedInstance).toHaveBeenCalledWith('live-1');
        expect(pending()).toBeNull();
      } finally { fixture.destroy(); }
    });
  });
});
