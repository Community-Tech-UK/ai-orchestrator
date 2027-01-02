import { readFileSync } from 'node:fs';
import { signal, ɵresolveComponentResources as resolveComponentResources } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { By } from '@angular/platform-browser';
import { describe, expect, it, vi } from 'vitest';
import { ApprovalPresentationStore } from '../../core/approval-presentation.store';
import { DraftStore } from '../../core/draft-store';
import { GatewayClient } from '../../core/gateway-client.service';
import { HapticsService } from '../../core/haptics.service';
import { HostStore } from '../../core/host-store';
import { UnconfirmedInputError } from '../../core/mobile-optimistic-echo';
import { AttachmentService } from '../../core/attachment.service';
import type { MobileMessageDto, MobileSnapshot } from '../../core/models';
import { VoiceInputService } from '../../core/voice-input.service';
import { ConversationComponent } from './conversation.component';
import { ConversationComposerComponent } from './conversation-composer.component';

await resolveComponentResources((url) => Promise.resolve(readFileSync(new URL(url, import.meta.url), 'utf8')));

const transcript: MobileMessageDto[] = [
  { id: 'answer', timestamp: 100, type: 'assistant', content: 'Hello **James**' },
  { id: 'tool', timestamp: 101, type: 'tool_use', content: 'Read file' },
];

async function setup(sendInput = vi.fn().mockResolvedValue({ queued: false }), options: {
  status?: string; isLooping?: boolean; online?: boolean; steerInput?: ReturnType<typeof vi.fn>;
  wakeInstance?: ReturnType<typeof vi.fn>;
  sendQueuedNow?: ReturnType<typeof vi.fn>;
} = {}) {
  const host = signal({ id: 'host', name: 'Preview' });
  const messages = signal(transcript);
  const snapshot = signal<MobileSnapshot>({
    hostName: 'Preview', serverTime: 100,
    instances: [{ id: 'session', displayName: 'Agent', status: options.status ?? 'idle', isLooping: options.isLooping, attentionLevel: 'idle',
      provider: 'claude', workingDirectory: '/project', projectName: 'project', createdAt: 1,
      lastActivity: 100, pendingApprovalCount: 0, hasUnreadCompletion: false }],
    projects: [], prompts: [],
    pause: { isPaused: false, reasons: [], pausedAt: null, lastChange: 0 },
  });
  TestBed.configureTestingModule({ imports: [ConversationComponent], providers: [
    { provide: GatewayClient, useValue: {
      snapshot, historySessions: signal([]), online: signal(options.online ?? true), state: signal('connected'), dataHostId: signal('host'),
      messagesFor: messages, messageStateFor: () => ({ status: 'loaded', error: null }),
      hasEarlierFor: () => false, earlierStateFor: () => ({ status: 'idle', error: null }),
      loadMessages: vi.fn(), sendInput, steerInput: options.steerInput ?? vi.fn().mockResolvedValue(undefined), setActiveView: vi.fn(), clearActiveView: vi.fn(),
      wakeInstance: options.wakeInstance, sendQueuedNow: options.sendQueuedNow, pause: () => snapshot().pause,
    } },
    { provide: HostStore, useValue: { activeHost: host } },
    { provide: DraftStore, useFactory: () => Object.assign(new DraftStore(), { load: async () => '', save: vi.fn() }) },
    { provide: ApprovalPresentationStore, useValue: { requests: () => snapshot().prompts, open: vi.fn() } },
    { provide: VoiceInputService, useValue: { available: false, listening: signal(false), text: signal(''), stop: vi.fn() } },
    { provide: AttachmentService, useValue: { available: false } },
    { provide: HapticsService, useValue: { tap: vi.fn(), error: vi.fn(), heavyTap: vi.fn(), success: vi.fn() } },
    { provide: Router, useValue: { getCurrentNavigation: () => null, navigate: vi.fn() } },
  ] });
  await TestBed.compileComponents();
  const fixture = TestBed.createComponent(ConversationComponent);
  fixture.componentRef.setInput('instanceId', 'session');
  await fixture.whenStable();
  return Object.assign(fixture, { snapshot, messages });
}

describe('Conversation rendered split boundary', () => {
  it('shows the decision while preserving Stop and reports only known approval settings', async () => {
    const fixture = await setup(undefined, { status: 'busy' });
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('.session-summary')?.textContent).toContain('Auto-approve unknown');
    expect(root.querySelector('.composer-shortcut')).toBeNull();
    expect(root.querySelector('.typing')).not.toBeNull();
    fixture.snapshot.update(snapshot => ({
      ...snapshot,
      instances: [{ ...snapshot.instances[0]!, model: 'Example', contextPercentage: 0, autoApprove: false }],
      prompts: [{ id: 'p', instanceId: 'session', requestId: 'r', kind: 'permission', title: 'Change file?', message: '', createdAt: 1 }],
    }));
    fixture.detectChanges();
    expect(root.querySelector('.session-summary')?.textContent).toContain('Auto-approve off · Example · Context 0%');
    expect(root.querySelector('.request-entry')?.textContent).toContain('Change file?');
    expect(root.querySelector('.conversation-header')?.textContent).toContain('Needs your OK');
    expect(root.querySelector('.typing')).toBeNull();
    expect(root.querySelector('[aria-label="Stop the agent"]')).not.toBeNull();
    expect(root.querySelector('.send')?.textContent).toContain('Queue');
  });

  for (const status of ['busy', 'processing', 'thinking_deeply', 'waiting_for_permission',
    'idle', 'ready', 'waiting_for_input', 'respawning', 'interrupting', 'cancelling', 'interrupt-escalating',
    'initializing', 'waking', 'hibernating', 'degraded', 'error']) {
    it(`gates steering on the exact ${status} status even when looping`, async () => {
      const fixture = await setup(undefined, { status, isLooping: true });
      const button = (fixture.nativeElement as HTMLElement).querySelector('[aria-label="Steer current turn"]');
      expect(Boolean(button)).toBe(['busy', 'processing', 'thinking_deeply', 'waiting_for_permission'].includes(status));
      const stop = (fixture.nativeElement as HTMLElement).querySelector('[aria-label="Stop the agent"]');
      expect(Boolean(stop)).toBe(['busy', 'processing', 'thinking_deeply', 'waiting_for_input', 'waiting_for_permission'].includes(status));
    });
  }

  it('keeps steering disabled offline', async () => {
    const fixture = await setup(undefined, { status: 'busy', online: false });
    expect((fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[aria-label="Steer current turn"]')?.disabled).toBe(true);
  });

  it('blocks a steer while paused and rounds the context percentage', async () => {
    const fixture = await setup(undefined, { status: 'busy' });
    const root = fixture.nativeElement as HTMLElement;
    fixture.debugElement.query(By.directive(ConversationComposerComponent)).componentInstance.draft.set('Change course');
    fixture.snapshot.update(s => ({ ...s, pause: { ...s.pause, isPaused: true },
      instances: [{ ...s.instances[0]!, contextPercentage: 56.253095 }] }));
    fixture.detectChanges();
    expect(root.querySelector<HTMLButtonElement>('.composer-steer')?.disabled).toBe(true);
    expect(root.querySelector('.session-summary')?.textContent).toContain('Context 56%');
  });

  for (const restore of [false, true]) {
    it(`keeps an unconfirmed message separate until ${restore ? 'explicit recovery' : 'an exact late receipt'}`, async () => {
      const send = vi.fn().mockRejectedValue(new UnconfirmedInputError('mobile-first'));
      const fixture = await setup(send);
      const root = fixture.nativeElement as HTMLElement;
      const controller = fixture.debugElement.query(By.directive(ConversationComposerComponent)).componentInstance;
      const attachment = { name: 'photo.png', type: 'image/png', size: 4, data: 'data:image/png;base64,AAAA' };
      controller.draft.set('Go ahead');
      controller.attachments.set([attachment]);
      await controller.send(new Event('submit'));
      expect(controller.draft()).toBe('');
      controller.draft.set('New text');
      const row: MobileMessageDto = { type: 'user', id: 'mobile-first', timestamp: 102, content: 'Go ahead' };
      fixture.messages.set([...transcript, { ...row, id: 'mobile-other', metadata: { deliveryState: 'accepted' } },
        { ...row, metadata: { deliveryState: 'sending' } }]);
      await fixture.whenStable();
      expect(root.textContent).toContain('Delivery unknown');
      expect(root.querySelector('.message.user small')?.textContent).toContain('Sending');
      if (restore) {
        root.querySelector<HTMLButtonElement>('.mobile-load-state button')!.click();
      } else {
        fixture.messages.set([...transcript, { ...row, metadata: { deliveryState: 'accepted' } }]);
      }
      await fixture.whenStable();
      expect(root.textContent).not.toContain('Delivery unknown');
      expect(controller.draft()).toBe(restore ? 'New text\n\nGo ahead' : 'New text');
      expect(controller.attachments()).toEqual(restore ? [attachment] : []);
      expect(send).toHaveBeenCalledTimes(1);
    });
  }

  async function openQueue(sendQueuedNow: ReturnType<typeof vi.fn>, online = true) {
    const fixture = await setup(undefined, { status: 'busy', sendQueuedNow, online });
    const root = fixture.nativeElement as HTMLElement;
    fixture.snapshot.update(snapshot => ({
      ...snapshot, instances: [{ ...snapshot.instances[0]!, queuedMessages: ['first', 'second'].map(id => ({
        id, message: id, hasAttachments: true, enqueuedAt: 1, attempts: 0,
      })) }],
    }));
    fixture.detectChanges();
    root.querySelector<HTMLButtonElement>('.queue-head')!.click();
    fixture.detectChanges();
    return { fixture, root };
  }

  it('disables Send now offline and hides it when paused or stopping', async () => {
    const sendQueuedNow = vi.fn();
    const { fixture, root } = await openQueue(sendQueuedNow, false);
    const button = root.querySelector<HTMLButtonElement>('.queue-send')!;
    expect(button.disabled).toBe(true);
    button.click();
    expect(sendQueuedNow).not.toHaveBeenCalled();
    fixture.snapshot.update(s => ({ ...s, pause: { ...s.pause, isPaused: true } }));
    fixture.detectChanges();
    expect(root.querySelector('.queue-send')).toBeNull();
    fixture.snapshot.update(s => ({ ...s, pause: { ...s.pause, isPaused: false },
      instances: [{ ...s.instances[0]!, status: 'interrupting' }] }));
    fixture.detectChanges();
    expect(root.querySelector('.queue-send')).toBeNull();
  });

  for (const succeeds of [true, false]) {
    it(`sends the selected queue item once and preserves the draft on ${succeeds ? 'success' : 'failure'}`, async () => {
      let finish!: () => void;
      const delivery = new Promise<void>((resolve, reject) => {
        finish = () => succeeds ? resolve() : reject(new Error('Session paused'));
      });
      const sendQueuedNow = vi.fn(() => delivery);
      const { fixture, root } = await openQueue(sendQueuedNow);
      const controller = fixture.debugElement.query(By.directive(ConversationComposerComponent)).componentInstance;
      expect(root.textContent).toContain('Send now interrupts the current turn');
      const send = root.querySelector<HTMLButtonElement>('[aria-label="Send now, message 2"]')!;
      expect(send.disabled).toBe(false);
      const attachment = { name: 'draft.png', type: 'image/png', size: 4, data: 'data:image/png;base64,AAAA' };
      controller.draft.set('Keep this draft');
      controller.attachments.set([attachment]);
      send.click();
      send.click();
      fixture.detectChanges();
      expect(sendQueuedNow).toHaveBeenCalledExactlyOnceWith('session', 'second');
      expect(root.querySelector('.queue-actions button:enabled, .send:enabled, .composer-steer:enabled')).toBeNull();
      finish();
      await Promise.allSettled([delivery]);
      await fixture.whenStable();
      expect(controller.draft()).toBe('Keep this draft');
      expect(controller.attachments()).toEqual([attachment]);
      expect(root.querySelector('.composer-notice')?.textContent).toContain(succeeds ? 'Message sent' : 'Session paused');
      expect(send.disabled).toBe(false);
    });
  }

  for (const succeeds of [true, false]) {
    it(`uses a distinct steering transaction and ${succeeds ? 'consumes' : 'restores'} text and attachments`, async () => {
      let finish!: () => void;
      let reject!: (reason: Error) => void;
      const steerInput = vi.fn(() => new Promise<void>((resolve, fail) => { finish = resolve; reject = fail; }));
      const sendInput = vi.fn().mockResolvedValue({ queued: true });
      const fixture = await setup(sendInput, { status: 'busy', steerInput });
      const root = fixture.nativeElement as HTMLElement;
      const controller = fixture.debugElement.query(By.directive(ConversationComposerComponent)).componentInstance;
      const attachment = { name: 'photo.png', type: 'image/png', size: 4, data: 'data:image/png;base64,AAAA' };
      controller.draft.set('Change course');
      controller.attachments.set([attachment]);
      fixture.detectChanges();
      const steer = root.querySelector<HTMLButtonElement>('[aria-label="Steer current turn"]')!;
      expect(steer).not.toBeNull();
      steer.click();
      fixture.detectChanges();
      expect(steerInput).toHaveBeenCalledExactlyOnceWith('session', 'Change course', [attachment]);
      expect(sendInput).not.toHaveBeenCalled();
      expect(steer.disabled).toBe(true);
      expect(root.querySelector<HTMLButtonElement>('.send')?.disabled).toBe(true);
      controller.draft.set('Typed meanwhile');
      steer.click();
      root.querySelector<HTMLFormElement>('.composer')!.dispatchEvent(new Event('submit', { cancelable: true }));
      expect(steerInput).toHaveBeenCalledTimes(1);
      expect(sendInput).not.toHaveBeenCalled();
      if (succeeds) finish(); else reject(new Error('Steer refused'));
      await fixture.whenStable();
      expect(controller.attachments()).toEqual(succeeds ? [] : [attachment]);
      expect(controller.draft()).toBe(succeeds ? 'Typed meanwhile' : 'Typed meanwhile\n\nChange course');
      if (!succeeds) expect(root.querySelector('[role="alert"]')?.textContent).toContain('Steer refused');
    });
  }
  it('shows rendered markdown and expands the collapsed tool group', async () => {
    const fixture = await setup();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('.transcript .markdown-body strong')?.textContent).toBe('James');
    const toggle = root.querySelector<HTMLButtonElement>('.tool-toggle');
    expect(toggle?.textContent).toContain('1 activity entry');
    toggle?.click();
    fixture.detectChanges();
    expect(root.querySelector('.tool-entry summary')?.textContent).toContain('Read file');
  });

  it('clears Waking after the wake request resolves', async () => {
    let finish!: () => void;
    const wakeInstance = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const fixture = await setup(undefined, { status: 'hibernated', wakeInstance });
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Waking…');
    finish();
    await fixture.whenStable();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('Waking…');
  });

  it('does not let an older wake clear Waking for a newer hibernated snapshot', async () => {
    const finishes: (() => void)[] = [];
    const wakeInstance = vi.fn(() => new Promise<void>((resolve) => { finishes.push(resolve); }));
    const fixture = await setup(undefined, { status: 'hibernated', wakeInstance });
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Waking…');
    fixture.snapshot.update((current) => ({
      ...current,
      instances: [{ ...current.instances[0]!, status: 'hibernated' }],
    }));
    fixture.detectChanges();
    expect(wakeInstance).toHaveBeenCalledTimes(2);
    finishes[0]?.();
    await fixture.whenStable();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Waking…');
    finishes[1]?.();
    await fixture.whenStable();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('Waking…');
  });

  it('clears Waking when the session leaves hibernation', async () => {
    let finish!: () => void;
    const wakeInstance = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const fixture = await setup(undefined, { status: 'hibernated', wakeInstance });
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Waking…');
    fixture.snapshot.update((current) => ({
      ...current,
      instances: [{ ...current.instances[0]!, status: 'idle' }],
    }));
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('Waking…');
    finish();
    await fixture.whenStable();
  });

  it('keeps the composer usable and shows a queued-send notice', async () => {
    const fixture = await setup(vi.fn().mockResolvedValue({ queued: true }));
    const root = fixture.nativeElement as HTMLElement;
    const textarea = root.querySelector<HTMLTextAreaElement>('.composer textarea')!;
    textarea.value = 'Later';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
    root.querySelector<HTMLFormElement>('.composer')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await fixture.whenStable();
    expect(root.querySelector('.composer-notice')?.textContent).toContain('Queued. It will send when this session is free.');
  });
});
