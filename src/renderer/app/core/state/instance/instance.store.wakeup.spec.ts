import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InstanceIpcService, IpcEventBusService } from '../../services/ipc';
import { StatsIpcService } from '../../services/ipc/stats-ipc.service';
import { UpdateBatcherService, type StateUpdate } from '../../services/update-batcher.service';
import { ToastService } from '../../services/toast.service';
import { ProviderStateService } from '../../services/provider-state.service';
import { AutomationStore } from '../automation.store';
import { InstanceStore } from './instance.store';
import { InstanceStateService } from './instance-state.service';
import { InstanceListStore } from './instance-list.store';
import { InstanceSelectionStore } from './instance-selection.store';
import { InstanceOutputStore } from './instance-output.store';
import { InstanceMessagingStore } from './instance-messaging.store';
import type { Instance } from './instance.types';

/**
 * Claude's pending wake-up time reaches the session row through the same batched
 * state stream as background work: null clears it, a missing field keeps it.
 */
describe('InstanceStore wake-up time', () => {
  let eventBus: {
    instanceStateUpdate$: Subject<StateUpdate>;
    batchUpdate$: Subject<{ updates: StateUpdate[] }>;
  };
  let stateService: InstanceStateService;
  let batcher: UpdateBatcherService;

  const session = { id: 'claude-1', status: 'idle', provider: 'claude', outputBuffer: [] } as unknown as Instance;
  const wakeupDueAt = () => stateService.getInstance('claude-1')?.wakeupDueAt;

  beforeEach(() => {
    const streams = [
      'batchUpdate$', 'compactStatus$', 'fastToggled$', 'inputRequired$',
      'inputRequiredResolved$', 'inputContextDelivered$', 'instanceCreated$', 'instanceOutput$',
      'instanceRemoved$', 'instanceStateUpdate$', 'instanceTranscriptChunk$', 'orchestrationActivity$', 'yoloToggled$',
    ];
    eventBus = Object.fromEntries(
      streams.map((name) => [name, new Subject<unknown>()]),
    ) as unknown as typeof eventBus;

    TestBed.configureTestingModule({
      providers: [
        { provide: IpcEventBusService, useValue: eventBus },
        { provide: InstanceIpcService, useValue: {} },
        { provide: StatsIpcService, useValue: { statsRecordSessionEnd: vi.fn().mockResolvedValue(undefined) } },
        { provide: ToastService, useValue: {} },
        { provide: ProviderStateService, useValue: {} },
        { provide: AutomationStore, useValue: {} },
        { provide: InstanceListStore, useValue: { loadInitialInstances: vi.fn() } },
        { provide: InstanceSelectionStore, useValue: {} },
        { provide: InstanceOutputStore, useValue: { flushInstanceOutput: vi.fn(), cleanupAll: vi.fn() } },
        {
          provide: InstanceMessagingStore,
          useValue: { processMessageQueue: vi.fn(), clearQueueWithNotification: vi.fn() },
        },
      ],
    });

    TestBed.inject(InstanceStore);
    stateService = TestBed.inject(InstanceStateService);
    batcher = TestBed.inject(UpdateBatcherService);
    stateService.state.update((current) => ({ ...current, instances: new Map([[session.id, session]]) }));
  });

  afterEach(() => TestBed.resetTestingModule());

  it('adopts the wake-up time, keeps it through status-only updates and clears it on null', () => {
    eventBus.batchUpdate$.next({ updates: [{ instanceId: 'claude-1', status: 'idle', wakeupDueAt: 9_000 }] });
    batcher.forceFlush();
    expect(wakeupDueAt()).toBe(9_000);

    eventBus.batchUpdate$.next({ updates: [{ instanceId: 'claude-1', status: 'ready' }] });
    batcher.forceFlush();
    expect(wakeupDueAt()).toBe(9_000);

    eventBus.batchUpdate$.next({ updates: [{ instanceId: 'claude-1', status: 'idle', wakeupDueAt: null }] });
    batcher.forceFlush();
    expect(wakeupDueAt()).toBeUndefined();
  });

  it('keeps the wake-up time when a status-only update lands in the same batching window', () => {
    eventBus.batchUpdate$.next({
      updates: [
        { instanceId: 'claude-1', status: 'idle', wakeupDueAt: 9_000 },
        { instanceId: 'claude-1', status: 'busy' },
      ],
    });
    batcher.forceFlush();
    expect(wakeupDueAt()).toBe(9_000);
  });

  it('applies the wake-up time from an update that skips the batcher', () => {
    eventBus.instanceStateUpdate$.next({ instanceId: 'claude-1', status: 'error', wakeupDueAt: 9_000 });
    expect(wakeupDueAt()).toBe(9_000);
    eventBus.instanceStateUpdate$.next({ instanceId: 'claude-1', status: 'error', wakeupDueAt: null });
    expect(wakeupDueAt()).toBeUndefined();
  });
});
