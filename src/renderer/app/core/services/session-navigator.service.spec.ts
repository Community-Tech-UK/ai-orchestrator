import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HistoryRailService } from '../../features/instance-list/history-rail.service';
import { InstanceStateService } from '../state/instance/instance-state.service';
import { InstanceStore } from '../state/instance.store';
import { SideChatStore } from '../state/side-chat.store';
import { ChatStore } from '../state/chat.store';
import { ChatIpcService } from './ipc/chat-ipc.service';
import { HistoryStore } from '../state/history.store';
import { ComposerFocusService } from './composer-focus.service';
import { NewSessionDraftService } from './new-session-draft.service';
import { ToastService } from './toast.service';
import type { ChatRecord } from '../../../../shared/types/chat.types';
import { SessionNavigator } from './session-navigator.service';

describe('SessionNavigator', () => {
  afterEach(() => TestBed.resetTestingModule());
  it('selects the session before navigating home from a secondary page', () => {
    const calls: string[] = [];
    const setSelectedInstance = vi.fn((id) => calls.push(id));
    const navigate = vi.fn(() => { calls.push('/'); return Promise.resolve(true); });
    TestBed.configureTestingModule({ providers: [
      { provide: InstanceStore, useValue: { setSelectedInstance, getInstance: vi.fn((id: string) => ({ id })) } },
      { provide: SideChatStore, useValue: { requestOpenForRuntime: vi.fn(() => false) } }, { provide: Router, useValue: { navigate } },
      { provide: HistoryStore, useValue: { clearSelection: () => calls.push('history cleared') } },
    ] });
    TestBed.inject(SessionNavigator).openSession('a');
    expect(calls).toEqual(['history cleared', 'a', '/']); expect(navigate).toHaveBeenCalledWith(['/']);
  });
  it.each(['processing', 'waiting_for_input'])(
    'opens the parent panel for a hidden sidechat %s request without selecting its runtime', async (status) => {
      const parent = { kind: 'session' as const, historyThreadId: 'parent-thread', originNodeId: null };
      const sidechat: ChatRecord = {
        id: 'side-chat', name: 'Release question', provider: 'claude', model: null, reasoningEffort: null,
        currentCwd: '/work', projectId: null, yolo: false, ledgerThreadId: 'side-thread',
        currentInstanceId: 'hidden-runtime', createdAt: 1, lastActiveAt: 1, archivedAt: null,
        sideChatParentKey: 'session:parent-thread',
      };
      const setSelectedInstance = vi.fn();
      const navigate = vi.fn().mockResolvedValue(true);
      TestBed.configureTestingModule({ providers: [
        { provide: InstanceStore, useValue: { setSelectedInstance,
          getInstance: vi.fn(() => ({ status, metadata: { hideFromProjectRail: true, sideChatId: 'side-chat' } })) } },
        { provide: ChatStore, useValue: { chats: signal([sidechat]), details: signal(new Map()) } },
        { provide: ChatIpcService, useValue: {
          onChatEvent: vi.fn(() => () => undefined),
          sideChatAttentionAll: vi.fn().mockResolvedValue({ success: true, data: [{
            parent, parentTitle: 'Parent session', total: 1, running: 0, unread: 0,
            needsAttention: 0, attentionSince: null, targetChatId: null,
          }] }),
        } },
        { provide: Router, useValue: { navigate } },
      ] });
      const sidechats = TestBed.inject(SideChatStore);
      await sidechats.initialize();
      expect(sidechats.attentionList()).toEqual([]);

      TestBed.inject(SessionNavigator).openSession('hidden-runtime');

      expect(sidechats.openRequest()).toMatchObject({ parent, chatId: 'side-chat' });
      const first = sidechats.openRequest()?.id;
      expect(sidechats.requestOpenForThread('another-thread')).toBe(false);
      expect(sidechats.openRequest()?.id).toBe(first);
      expect(sidechats.requestOpenForThread('side-thread')).toBe(true);
      expect(sidechats.openRequest()).toMatchObject({ parent, chatId: 'side-chat' });
      expect(sidechats.openRequest()?.id).not.toBe(first);
      expect(setSelectedInstance).not.toHaveBeenCalled();
      expect(navigate).toHaveBeenCalledWith(['/']);
      sidechats.disposeForTesting();
    },
  );

  it.each([true, false])('loads the chats before deciding on a sidechat in a new window (parent known: %s)', async (known) => {
    const parent = { kind: 'session' as const, historyThreadId: 'parent-thread', originNodeId: null };
    const setSelectedInstance = vi.fn();
    const chats = signal<unknown[]>([]);
    let finishAttention!: (reply: unknown) => void;
    TestBed.configureTestingModule({ providers: [
      { provide: InstanceStore, useValue: { setSelectedInstance, selectedInstanceId: signal(null), loading: signal(false),
        instances: signal([]), getInstance: vi.fn(() => ({ metadata: { hideFromProjectRail: true, sideChatId: 'side-chat' } })) } },
      { provide: ChatStore, useValue: { chats, details: signal(new Map()), selectedChatId: signal(null),
        loadChats: vi.fn(async () => chats.set([{ id: 'side-chat', currentInstanceId: 'hidden-runtime',
          ledgerThreadId: 'side-thread', sideChatParentKey: 'session:parent-thread' }])) } },
      { provide: ChatIpcService, useValue: { onChatEvent: vi.fn(() => () => undefined),
        sideChatAttentionAll: vi.fn(() => new Promise(resolve => { finishAttention = resolve; })) } },
      { provide: HistoryStore, useValue: { loadHistory: vi.fn().mockResolvedValue(undefined), previewEntryId: signal(null) } },
      { provide: Router, useValue: { navigate: vi.fn() } },
    ] });
    const sidechats = TestBed.inject(SideChatStore);
    // The dashboard has already started this load.
    void sidechats.initialize();

    TestBed.inject(SessionNavigator).openSession('hidden-runtime');
    await new Promise(resolve => setTimeout(resolve));
    expect(TestBed.inject(ToastService).toasts()).toEqual([]);
    finishAttention({ success: true, data: known ? [{ parent, parentTitle: 'Parent', total: 1, running: 0, unread: 1,
      needsAttention: 0, attentionSince: null, targetChatId: null }] : [] });
    await new Promise(resolve => setTimeout(resolve));

    expect(setSelectedInstance).not.toHaveBeenCalled();
    if (known) expect(sidechats.openRequest()).toMatchObject({ parent, chatId: 'side-chat' });
    else expect(TestBed.inject(ToastService).toasts()[0]?.text).toContain('Could not open this sidechat');
    sidechats.disposeForTesting();
  });

  describe('a session that is not listed', () => {
    const entry = (id: string, endedAt: number, originalInstanceId = 'closed', historyThreadId = 'thread') =>
      ({ id, endedAt, originalInstanceId, historyThreadId });
    const setup = (options: { entries?: unknown[]; open?: unknown[]; chats?: unknown[]; error?: string; loads?: boolean;
      closed?: Record<string, { threadId: string; parentId: string | null }>; arrives?: string; sidechatThread?: string } = {}) => {
      const selected = signal<string | null>('current');
      const listed = new Map((options.open ?? []).map(open => [(open as { id: string }).id, open]));
      const previewEntryId = signal<string | null>(null);
      const requestOpenForThread = vi.fn((thread: string) => thread === options.sidechatThread);
      const setSelectedInstance = vi.fn((id: string | null) => selected.set(id));
      const refreshInstances = vi.fn(async () => { if (options.arrives) listed.set(options.arrives, { id: options.arrives }); });
      const loadConversation = vi.fn(async (id: string): Promise<object | null> => {
        previewEntryId.set(id);
        return options.loads === false ? null : {};
      });
      const select = vi.fn().mockResolvedValue(undefined), clearSelection = vi.fn();
      const clearThreadUnread = vi.fn(), markHistoryEntriesSeen = vi.fn(), navigate = vi.fn().mockResolvedValue(true);
      TestBed.configureTestingModule({ providers: [
        { provide: InstanceStore, useValue: { setSelectedInstance, refreshInstances, loading: signal(!!options.arrives),
          getInstance: vi.fn((id: string) => listed.get(id)),
          selectedInstanceId: selected, instances: signal(options.open ?? []) } },
        { provide: InstanceStateService, useValue: { closedSession: (id: string) => options.closed?.[id] } },
        { provide: HistoryRailService, useValue: { clearThreadUnread, markHistoryEntriesSeen } },
        { provide: ChatStore, useValue: { chats: signal(options.chats ?? []), select, selectedChatId: signal(null), loadChats: vi.fn().mockResolvedValue(undefined) } },
        { provide: HistoryStore, useValue: { loadHistory: vi.fn().mockResolvedValue(undefined), loadConversation, clearSelection, previewEntryId,
          entries: signal(options.entries ?? []), error: signal(options.error ?? null) } },
        { provide: SideChatStore, useValue: { requestOpenForRuntime: vi.fn(() => false), requestOpenForThread,
          initialize: vi.fn().mockResolvedValue(undefined) } },
        { provide: Router, useValue: { navigate } },
      ] });
      const toast = () => TestBed.inject(ToastService).toasts()[0]?.text;
      return { selected, previewEntryId, requestOpenForThread, setSelectedInstance, refreshInstances, loadConversation, select, clearThreadUnread,
        markHistoryEntriesSeen, navigate, toast, navigator: TestBed.inject(SessionNavigator) };
    };
    const settle = () => new Promise(resolve => setTimeout(resolve));

    it('shows its newest saved conversation as opened, without starting it', async () => {
      const newest = entry('new', 2);
      const s = setup({ entries: [entry('old', 1), newest, entry('other', 3, 'someone-else', 'elsewhere')] });
      s.navigator.openSession('closed');
      await settle();
      expect(s.loadConversation).toHaveBeenCalledExactlyOnceWith('new', { selectForPreview: true });
      expect(s.selected()).toBeNull();
      expect(s.clearThreadUnread).toHaveBeenCalledWith(newest);
      expect(s.markHistoryEntriesSeen).toHaveBeenCalledWith([newest]);
      expect(s.toast()).toBeUndefined();
    });

    it('finds a conversation that was reopened and closed again under a newer session', async () => {
      const s = setup({ entries: [entry('saved', 1, 'newer-session')], closed: { closed: { threadId: 'thread', parentId: null } } });
      s.navigator.openSession('closed');
      await settle();
      expect(s.loadConversation).toHaveBeenCalledExactlyOnceWith('saved', { selectForPreview: true });
    });

    it('goes to the lead of a helper that has finished', async () => {
      const s = setup({ open: [{ id: 'lead', status: 'busy' }], closed: {
        helper: { threadId: 'h', parentId: 'middle' }, middle: { threadId: 'm', parentId: 'lead' },
      } });
      s.navigator.openSession('helper');
      await settle();
      expect(s.selected()).toBe('lead');
      expect(s.toast()).toBeUndefined();
    });

    it('goes to the lead named by the notice when this window never saw the helper close', async () => {
      const s = setup({ open: [{ id: 'lead', status: 'idle' }] });
      s.navigator.openSession('helper', 'lead');
      await settle();
      expect(s.selected()).toBe('lead');
      expect(s.toast()).toBeUndefined();
    });

    it('goes to the saved conversation of a helper\'s lead once that has closed too', async () => {
      const s = setup({ entries: [entry('saved', 1, 'lead')], closed: {
        helper: { threadId: 'h', parentId: 'lead' }, lead: { threadId: 'thread', parentId: null },
      } });
      s.navigator.openSession('helper');
      await settle();
      expect(s.loadConversation).toHaveBeenCalledExactlyOnceWith('saved', { selectForPreview: true });
    });

    it('goes to the session it was reopened as', async () => {
      const s = setup({ entries: [entry('saved', 1)], open: [
        { id: 'ended', historyThreadId: 'thread', status: 'terminated' },
        { id: 'reopened', historyThreadId: 'thread', status: 'idle' },
      ] });
      s.navigator.openSession('closed');
      await settle();
      expect(s.selected()).toBe('reopened');
      expect(s.loadConversation).not.toHaveBeenCalled();
    });

    it('opens the panel of a sidechat that has since replaced its runtime, never the hidden runtime', async () => {
      const s = setup({ entries: [entry('saved', 1)], sidechatThread: 'thread',
        open: [{ id: 'replacement', historyThreadId: 'thread', status: 'idle', metadata: { sideChatId: 'side' } }] });
      s.navigator.openSession('closed');
      await settle();
      expect(s.requestOpenForThread).toHaveBeenCalledExactlyOnceWith('thread');
      expect(s.setSelectedInstance).not.toHaveBeenCalled();
      expect(s.loadConversation).not.toHaveBeenCalled();
    });

    it('keeps what was opened while a slow conversation loads', async () => {
      const s = setup({ entries: [entry('slow', 1), entry('next', 1, 'other', 'elsewhere')] });
      let finish!: (value: object) => void;
      s.loadConversation.mockImplementationOnce((id: string) => {
        s.previewEntryId.set(id);
        return new Promise<object>(resolve => { finish = resolve; });
      });
      s.navigator.openSession('closed');
      await settle();
      s.navigator.openSession('other');
      await settle();
      s.selected.set('picked');
      finish({});
      await settle();
      expect(s.selected()).toBe('picked');
      expect(s.markHistoryEntriesSeen).toHaveBeenCalledOnce();
      expect(s.markHistoryEntriesSeen.mock.calls[0][0]).toMatchObject([{ id: 'next' }]);
    });

    it('waits for the session list in a window that has just opened', async () => {
      const s = setup({ arrives: 'running' });
      s.navigator.openSession('running');
      await settle();
      expect(s.refreshInstances).toHaveBeenCalledOnce();
      expect(s.selected()).toBe('running');
      expect(s.toast()).toBeUndefined();
    });

    it('leaves a session picked while History loads on screen', async () => {
      const s = setup({ entries: [entry('saved', 1)] });
      s.navigator.openSession('closed');
      s.selected.set('picked');
      await settle();
      expect(s.selected()).toBe('picked');
      expect(s.loadConversation).not.toHaveBeenCalled();
    });

    it('opens the chat a loop belongs to', async () => {
      const s = setup({ chats: [{ id: 'chat-1' }] });
      s.navigator.openSession('chat-1');
      await settle();
      expect(s.select).toHaveBeenCalledExactlyOnceWith('chat-1');
      expect(s.selected()).toBeNull();
      expect(s.toast()).toBeUndefined();
    });

    it.each([['automation:a:run', '/automations'], ['campaign:c:node', '/campaigns']])(
      'opens the page that owns %s', async (id, page) => {
        const s = setup();
        s.navigator.openSession(id);
        await settle();
        expect(s.navigate).toHaveBeenCalledExactlyOnceWith([page]);
        expect(s.selected()).toBe('current');
        expect(s.toast()).toBeUndefined();
      });

    it.each([
      [{}, 'could not be found in History'],
      [{ error: 'Failed to load history' }, 'Could not read History'],
      [{ entries: [entry('saved', 1)], loads: false }, 'Could not open that closed session'],
    ])('says so and keeps the current session when it cannot be shown (%#)', async (options, message) => {
      const s = setup(options);
      s.navigator.openSession('closed');
      await settle();
      expect(s.toast()).toContain(message);
      expect(s.selected()).toBe('current');
    });
  });

  describe('openNewSessionAbout', () => {
    const setup = (waiting: string) => {
      const prompt = signal(waiting);
      const open = vi.fn(), deselect = vi.fn(), clearSelection = vi.fn(), setSelectedInstance = vi.fn();
      const navigate = vi.fn().mockResolvedValue(true);
      TestBed.configureTestingModule({ providers: [
        { provide: NewSessionDraftService, useValue: { open, prompt, setPrompt: (text: string) => prompt.set(text) } },
        { provide: ChatStore, useValue: { deselect } }, { provide: HistoryStore, useValue: { clearSelection } },
        { provide: InstanceStore, useValue: { setSelectedInstance } }, { provide: Router, useValue: { navigate } },
      ] });
      return { prompt, open, deselect, clearSelection, setSelectedInstance, navigate, navigator: TestBed.inject(SessionNavigator) };
    };

    it('shows the new-session screen for that project with the text ready to add to', () => {
      const s = setup('');
      s.navigator.openNewSessionAbout('About this note', '/work/a', 'pc');
      expect(s.open).toHaveBeenCalledWith('/work/a', 'pc');
      expect(s.prompt()).toBe('About this note\n\n');
      expect(s.deselect).toHaveBeenCalled();
      expect(s.clearSelection).toHaveBeenCalled();
      expect(s.setSelectedInstance).toHaveBeenCalledWith(null);
      expect(TestBed.inject(ComposerFocusService).pending()).toEqual({ target: 'new' });
      expect(s.navigate).toHaveBeenCalledWith(['/']);
    });

    it('keeps text already waiting there, and adds nothing when opened again', () => {
      const s = setup('Half a thought\n');
      s.navigator.openNewSessionAbout('About this note', '/work/a', null);
      expect(s.prompt()).toBe('Half a thought\n\nAbout this note\n\n');
      s.prompt.update((text) => `${text}Why so many?`);
      s.navigator.openNewSessionAbout('About this note', '/work/a', null);
      expect(s.prompt()).toBe('Half a thought\n\nAbout this note\n\nWhy so many?');
    });
  });
});
