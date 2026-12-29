import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HistoryStore } from '../../core/state/history.store';
import { InstanceStore } from '../../core/state/instance.store';
import { UsageStore } from '../../core/state/usage.store';
import { SessionPickerController } from './session-picker.controller';

describe('SessionPickerController', () => {
  const instances = signal([
    {
      id: 'inst-1',
      displayName: 'Live session',
      sessionId: 'session-1',
      providerSessionId: 'codex-own-id' as string | undefined,
      provider: 'claude',
      currentModel: 'sonnet',
      workingDirectory: '/repo',
      lastActivity: 10,
      status: 'busy',
    },
  ]);
  const historyEntries = signal([
    {
      id: 'hist-1',
      displayName: 'History session',
      firstUserMessage: 'first',
      sessionId: 'session-old',
      originalInstanceId: 'closed-inst',
      provider: 'codex',
      workingDirectory: '/repo',
      endedAt: 5,
      createdAt: 1,
      archivedAt: null as number | null,
    },
  ]);
  const instanceStore = {
    instances,
    setSelectedInstance: vi.fn(),
  };
  const historyStore = {
    entries: historyEntries,
    restoreEntry: vi.fn(async () => ({ success: true, instanceId: 'restored-1' })),
  };
  const usageStore = {
    frecency: vi.fn(() => 0),
    record: vi.fn(async () => undefined),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.configureTestingModule({
      providers: [
        SessionPickerController,
        { provide: InstanceStore, useValue: instanceStore },
        { provide: HistoryStore, useValue: historyStore },
        { provide: UsageStore, useValue: usageStore },
      ],
    });
  });

  it('groups live and history sessions', () => {
    const controller = TestBed.inject(SessionPickerController);

    expect(controller.groups().map((group) => [group.id, group.items.length])).toEqual([
      ['needs-you', 0],
      ['live', 1],
      ['history', 1],
      ['archived', 0],
    ]);
  });

  it('selects live sessions without restoring history', async () => {
    const controller = TestBed.inject(SessionPickerController);
    const liveItem = controller.groups()[1].items[0];

    await controller.run(liveItem);

    expect(instanceStore.setSelectedInstance).toHaveBeenCalledWith('inst-1');
    expect(historyStore.restoreEntry).not.toHaveBeenCalled();
  });

  it('finds archived sessions by prompt and restores them from the Archived group', async () => {
    const original = historyEntries();
    historyEntries.set([{ ...original[0], archivedAt: 12 }]);
    try {
      const controller = TestBed.inject(SessionPickerController);
      controller.setQuery('first');
      const history = controller.groups().find((group) => group.id === 'history')!;
      const archived = controller.groups().find((group) => group.id === 'archived')!;
      expect(history.items).toEqual([]);
      expect(archived.items).toHaveLength(1);
      expect(archived.items[0]).toMatchObject({ label: 'History session', badge: 'Archived', detail: 'first' });
      expect(await controller.run(archived.items[0])).toBe(true);
      expect(historyStore.restoreEntry).toHaveBeenCalledExactlyOnceWith('hist-1', '/repo');
      expect(instanceStore.setSelectedInstance).toHaveBeenCalledWith('restored-1');
    } finally { historyEntries.set(original); }
  });

  it('finds capped prompts and shows their excerpt without changing the title', () => {
    const controller = TestBed.inject(SessionPickerController);
    controller.setQuery('first');
    expect(controller.title).toBe('Find session');
    expect(controller.groups()[2].items[0]).toMatchObject({ label: 'History session', detail: 'first' });
    controller.setQuery('/repo');
    expect(controller.groups()[2].items).toHaveLength(1);
  });

  describe('pasting an ID', () => {
    const found = (query: string) => {
      const controller = TestBed.inject(SessionPickerController);
      controller.setQuery(query);
      return controller.groups().flatMap((group) => group.items.map((item) => item.value.id));
    };

    it.each(['inst-1', ' INST-1 ', 'session-1', 'codex-own-id'])('finds an open session by %s', (id) => {
      expect(found(id)).toEqual(['inst-1']);
    });

    it.each(['hist-1', 'session-old', 'closed-inst'])('finds a closed session by %s', (id) => {
      expect(found(id)).toEqual(['hist-1']);
    });

    it('lists only that session, not a newer one whose prompt mentions the ID', () => {
      const original = historyEntries();
      historyEntries.set([...original, { ...original[0], id: 'hist-2', originalInstanceId: 'other', sessionId: 'other-session',
        endedAt: 9_000_000, firstUserMessage: 'What did closed-inst do?' }]);
      try {
        expect(found('closed-inst')).toEqual(['hist-1']);
      } finally { historyEntries.set(original); }
    });

    it('needs the whole ID, so ordinary words do not match random letters inside one', () => {
      expect(found('inst')).toEqual([]);
    });

    it('shows the folder, not an empty prompt excerpt, for a session found by its ID', () => {
      const controller = TestBed.inject(SessionPickerController);
      controller.setQuery('hist-1');
      expect(controller.groups()[2].items[0]).toMatchObject({ label: 'History session', detail: '/repo' });
    });
  });

  describe('WS-C2 Needs You grouping (shared attention scale)', () => {
    it('moves a blocked/failed live session into its own Needs You group, ordered most-urgent first', () => {
      instances.set([
        { id: 'a', displayName: 'Working', sessionId: 's-a', providerSessionId: undefined, provider: 'claude', currentModel: 'sonnet', workingDirectory: '/repo', lastActivity: 10, status: 'busy' },
        { id: 'b', displayName: 'Failed', sessionId: 's-b', providerSessionId: undefined, provider: 'claude', currentModel: 'sonnet', workingDirectory: '/repo', lastActivity: 10, status: 'error' },
        { id: 'c', displayName: 'Blocked', sessionId: 's-c', providerSessionId: undefined, provider: 'claude', currentModel: 'sonnet', workingDirectory: '/repo', lastActivity: 10, status: 'waiting_for_permission' },
      ]);
      const controller = TestBed.inject(SessionPickerController);

      const [needsYou, live] = controller.groups();
      expect(needsYou.id).toBe('needs-you');
      // `blocked` outranks `failed` on the shared scale.
      expect(needsYou.items.map((item) => item.value.id)).toEqual(['c', 'b']);
      expect(live.items.map((item) => item.value.id)).toEqual(['a']);
    });

    it('does not move a merely working or waiting session into Needs You', () => {
      instances.set([
        { id: 'a', displayName: 'Working', sessionId: 's-a', providerSessionId: undefined, provider: 'claude', currentModel: 'sonnet', workingDirectory: '/repo', lastActivity: 10, status: 'busy' },
        { id: 'b', displayName: 'Hibernating', sessionId: 's-b', providerSessionId: undefined, provider: 'claude', currentModel: 'sonnet', workingDirectory: '/repo', lastActivity: 10, status: 'hibernating' },
      ]);
      const controller = TestBed.inject(SessionPickerController);

      const [needsYou, live] = controller.groups();
      expect(needsYou.items).toHaveLength(0);
      expect(live.items.map((item) => item.value.id).sort()).toEqual(['a', 'b']);
    });
  });
});
