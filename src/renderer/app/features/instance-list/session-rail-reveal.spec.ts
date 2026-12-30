import { CUSTOM_ELEMENTS_SCHEMA, computed, signal, ɵresolveComponentResources as resolveComponentResources } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { NgTemplateOutlet } from '@angular/common';
import { DragDropModule } from '@angular/cdk/drag-drop';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { InstanceListComponent } from './instance-list.component';
import { InstanceRowComponent } from './instance-row.component';
import { InstanceStore, type Instance } from '../../core/state/instance.store';
import { TerminateConfirmStore } from '../../shared/terminate-confirm/terminate-confirm.store';
import { ChatStore } from '../../core/state/chat.store';
import { HistoryStore } from '../../core/state/history.store';
import { LoopStore } from '../../core/state/loop.store';
import { SideChatStore } from '../../core/state/side-chat.store';
import { RemoteNodeStore } from '../../core/state/remote-node.store';
import { NotificationCenterStore } from '../../core/state/notification-center.store';
import { NeedsYouStore } from '../workboard/needs-you.store';
import { NewSessionDraftService } from '../../core/services/new-session-draft.service';
import { ScratchDirectoryService } from '../../core/services/scratch-directory.service';
import { RecentDirectoriesIpcService } from '../../core/services/ipc/recent-directories-ipc.service';
import { ElectronIpcService } from '../../core/services/ipc/electron-ipc.service';
import { AioTooltipDirective } from '../../shared/tooltip/aio-tooltip.directive';

await resolveComponentResources(() => Promise.resolve(''));
const originalScroll = HTMLElement.prototype.scrollIntoView;
afterEach(() => {
  TestBed.resetTestingModule();
  HTMLElement.prototype.scrollIntoView = originalScroll;
});

it.each(['main', 'nested'])('reveals the %s row on each desktop notification click and keeps the filters', async kind => {
  const session = { id: 'live', displayName: 'Session', workingDirectory: '/example', provider: 'claude',
    parentId: kind === 'nested' ? 'parent' : null,
    status: 'idle', childrenIds: [], createdAt: 1, lastActivity: 2, historyThreadId: 'thread',
    contextUsage: { used: 0, total: 200000, percentage: 0 }, outputBuffer: [] } as unknown as Instance;
  const parent = { ...session, id: 'parent', historyThreadId: 'parent', parentId: 'root', childrenIds: ['live'] };
  const root = { ...session, id: 'root', historyThreadId: 'root', parentId: null, childrenIds: ['parent'] };
  const instances = kind === 'nested' ? [root, parent, session] : [session];
  const instancesMap = new Map(instances.map(item => [item.id, item]));
  const scroll = vi.fn();
  HTMLElement.prototype.scrollIntoView = scroll;
  const selectedInstanceId = signal<string | null>(null);
  const onNotificationOpenTarget = vi.fn((_open: (target: { instanceId: string }) => void) => () => undefined);
  const api = { onNotificationOpenTarget, notificationList: async () => ({ success: true, data: [] }),
    onNotificationDelta: () => () => undefined };
  const html = (name: string) => readFileSync(join(__dirname, name + '.component.html'), 'utf8');
  TestBed.overrideComponent(InstanceListComponent, { set: { template: html('instance-list'), templateUrl: undefined,
    imports: [NgTemplateOutlet, DragDropModule, AioTooltipDirective, InstanceRowComponent],
    styles: [], styleUrl: undefined, styleUrls: [], schemas: [CUSTOM_ELEMENTS_SCHEMA] } });
  TestBed.overrideComponent(InstanceRowComponent, { set: { template: html('instance-row'), templateUrl: undefined, styleUrl: undefined, styleUrls: [], styles: [] } });
  TestBed.configureTestingModule({ providers: [
    { provide: TerminateConfirmStore, useValue: {} },
    { provide: Router, useValue: { navigate: vi.fn() } },
    { provide: ElectronIpcService, useValue: { getApi: () => api, invoke: vi.fn(), on: () => () => undefined } },
    { provide: InstanceStore, useValue: { selectedInstanceId, selectedInstance: computed(() => selectedInstanceId() ? session : null),
      instances: signal(instances), instancesMap: signal(instancesMap),
      rootInstances: signal(instances.filter(item => !item.parentId)), liveActivities: signal(new Map()),
      getInstance: (id: string) => instancesMap.get(id), setSelectedInstance: selectedInstanceId.set } },
    { provide: HistoryStore, useValue: { entries: signal([]), previewEntryId: signal(null), loadHistory: vi.fn(), clearSelection: vi.fn() } },
    { provide: LoopStore, useValue: { runningChatIds: signal(new Set()), ensureWired: vi.fn() } },
    { provide: ChatStore, useValue: {} },
    { provide: SideChatStore, useValue: { requestOpenForRuntime: () => false, attentionFor: () => null } },
    { provide: RemoteNodeStore, useValue: { hasNodes: signal(false) } },
    { provide: NeedsYouStore, useValue: { sessionIds: signal(new Set()), entries: signal([]), reasonBySession: signal(new Map()) } },
    { provide: NewSessionDraftService, useValue: { revision: signal(0), hasSavedDraftFor: () => false, getDraftUpdatedAt: () => null } },
    { provide: ScratchDirectoryService, useValue: { isScratch: () => false } },
    { provide: RecentDirectoriesIpcService, useValue: { getDirectories: async () => [{ path: '/example' }] } },
  ] });
  const notices = TestBed.inject(NotificationCenterStore);
  notices.init();
  const click = onNotificationOpenTarget.mock.calls[0][0];
  const fixture = TestBed.createComponent(InstanceListComponent);
  const list = fixture.componentInstance;
  list.filterInput.set('elsewhere');
  list.filterText.set('elsewhere');
  list.statusFilter.set('attn:working');
  list.locationFilter.set('remote');
  list.collapsedProjectKeys.set(new Set(['/example']));
  if (kind === 'nested') list.collapsedIds.set(new Set(['root', 'parent', 'unrelated']));
  fixture.detectChanges();
  await fixture.whenStable();
  expect(list.projectGroups()).toEqual([]);
  click({ instanceId: 'live' });
  fixture.detectChanges();
  await fixture.whenStable();
  const row = fixture.nativeElement.querySelector('.instance-row.selected') as HTMLElement;
  expect(row?.getAttribute('aria-current')).toBe('true');
  expect([list.filterInput(), list.statusFilter(), list.locationFilter()]).toEqual(['elsewhere', 'attn:working', 'remote']);
  expect(scroll.mock.contexts).toContain(row);
  if (kind === 'nested') {
    list.onToggleExpand('parent');
    list.onToggleExpand('root');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.instance-row.selected')).toBeNull();
  }
  scroll.mockClear();
  click({ instanceId: 'live' });
  fixture.detectChanges();
  await fixture.whenStable();
  if (kind === 'nested') expect(list.collapsedIds()).toEqual(new Set(['unrelated']));
  expect(scroll.mock.contexts).toContain(fixture.nativeElement.querySelector('.instance-row.selected'));
  expect(scroll).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
  list.statusFilter.set('all');
  fixture.detectChanges();
  await fixture.whenStable();
  expect(list.projectGroups()).toEqual([]);
  notices.dispose();
});
