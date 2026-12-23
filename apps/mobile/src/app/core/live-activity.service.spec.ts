import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GatewayClient } from './gateway-client.service';
import { HostStore } from './host-store';
import { LiveActivityService } from './live-activity.service';

const plugin = vi.hoisted(() => ({
  isAvailable: vi.fn(async () => ({ available: true })),
  start: vi.fn(async () => ({})),
  update: vi.fn(async () => undefined),
  end: vi.fn(async () => undefined),
  addListener: vi.fn(async () => ({ remove: async () => undefined })),
}));

const app = vi.hoisted(() => ({ listener: (_state: { isActive: boolean }): void => undefined }));

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(async (_event: string, listener: typeof app.listener) => {
      app.listener = listener;
      return { remove: async () => undefined };
    }),
  },
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'ios' },
  registerPlugin: () => plugin,
}));

describe('LiveActivityService', () => {
  beforeEach(() => vi.clearAllMocks());

  async function connect(instances: unknown[]) {
    const snapshot = signal({ instances });
    TestBed.configureTestingModule({
      providers: [
        { provide: GatewayClient, useValue: { snapshot } },
        { provide: HostStore, useValue: { activeHost: () => null } },
      ],
    });
    await TestBed.inject(LiveActivityService).init();
    return async (next: unknown[]) => {
      snapshot.set({ instances: next });
      TestBed.tick();
      await new Promise((resolve) => setTimeout(resolve));
    };
  }

  const busy = { id: 'busy', displayName: 'Busy', status: 'busy', lastActivity: 20 };
  const question = { needsYou: true, label: 'Needs your answer', tone: 'attention', line: 'Asked you: Shall I push it?' };

  it.each([
    ['a loop paused for the user', { status: 'idle', isLooping: true, waiting: { ...question, label: 'Loop paused' } }, 'Loop paused'],
    ['a ready session that asked a question', { status: 'idle', waiting: question }, 'Needs your answer'],
    ['a sleeping session that asked a question', { status: 'hibernated', waiting: question }, 'Needs your answer'],
  ])('shows %s ahead of a busier session', async (_name, state, displayLabel) => {
    const instances = [busy, { id: 'yours', displayName: 'Yours', lastActivity: 10, ...state }];
    await connect(instances);
    await vi.waitFor(() => expect(plugin.start).toHaveBeenCalled());
    expect(plugin.start).toHaveBeenCalledWith(expect.objectContaining({
      instanceId: 'yours', status: 'waiting', displayLabel, displayTone: 'attention',
    }));
  });

  const session = { id: 'mine', displayName: 'Mine', lastActivity: 1 };
  const working = { ...session, status: 'busy', attentionLevel: 'working' };
  const asked = { ...session, status: 'idle', attentionLevel: 'idle', waiting: question };

  it('starts again when a turn ends on a question, because the Mac has ended the activity', async () => {
    const show = await connect([working]);
    await vi.waitFor(() => expect(plugin.start).toHaveBeenCalledTimes(1));

    await show([asked]);
    expect(plugin.start).toHaveBeenCalledTimes(2);
    expect(plugin.start).toHaveBeenLastCalledWith(expect.objectContaining({ displayLabel: 'Needs your answer' }));

    await show([working]);
    expect(plugin.start).toHaveBeenCalledTimes(2);
    expect(plugin.update).toHaveBeenLastCalledWith(expect.objectContaining({ displayLabel: 'Working' }));
  });

  it('starts again after each round of a loop, whose words stay the same throughout', async () => {
    const between = { ...session, status: 'idle', attentionLevel: 'idle', isLooping: true };
    const round = { ...working, isLooping: true };
    const show = await connect([between]);
    await vi.waitFor(() => expect(plugin.start).toHaveBeenCalledTimes(1));

    await show([round]);
    expect(plugin.start).toHaveBeenCalledTimes(1);
    await show([between]);
    expect(plugin.start).toHaveBeenCalledTimes(2);
  });

  it('starts again after the app was in the background, even when nothing looks different', async () => {
    const show = await connect([asked]);
    await vi.waitFor(() => expect(plugin.start).toHaveBeenCalledTimes(1));

    app.listener({ isActive: false });
    await show([{ ...asked }]);
    expect(plugin.start).toHaveBeenCalledTimes(1);

    app.listener({ isActive: true });
    await show([{ ...asked }]);
    await show([{ ...asked }]);
    expect(plugin.start).toHaveBeenCalledTimes(2);
  });
});
