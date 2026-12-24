import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { NO_ERRORS_SCHEMA, signal, ɵresolveComponentResources as resolveComponentResources } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { Capacitor } from '@capacitor/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppLockService } from '../../core/app-lock.service';
import { AttachmentService } from '../../core/attachment.service';
import { DraftStore } from '../../core/draft-store';
import { GatewayClient } from '../../core/gateway-client.service';
import { HapticsService } from '../../core/haptics.service';
import { HostStore } from '../../core/host-store';
import type { MobileAttachmentDto } from '../../core/models';
import { VoiceInputService } from '../../core/voice-input.service';
import { AttachMenuComponent } from '../../shared/attach-menu.component';
import { ConversationComposerComponent } from './conversation-composer.component';

vi.mock('@capacitor/preferences', () => ({
  Preferences: { get: vi.fn().mockResolvedValue({ value: null }), set: vi.fn().mockResolvedValue(undefined) },
}));
await resolveComponentResources(() => Promise.resolve(''));

const TEMPLATE = readFileSync(resolve('src/app/features/conversation/conversation-composer.component.html'), 'utf8');
const report: MobileAttachmentDto = { name: 'report.pdf', type: 'application/pdf', size: 3, data: 'data:application/pdf;base64,UERG' };
const keyOf = (id: string) => JSON.stringify(['instance', 'host-a', id]);

describe('Conversation composer attachments', () => {
  beforeEach(() => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    // jsdom has no top layer.
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true,
      value: function (this: HTMLDialogElement) { this.open = true; } });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true,
      value: function (this: HTMLDialogElement) { this.open = false; } });
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
  });

  async function setup() {
    const store = new DraftStore();
    const add = vi.fn<(source: string) => Promise<MobileAttachmentDto[]>>().mockResolvedValue([report]);
    TestBed.overrideComponent(ConversationComposerComponent, { set: {
      template: TEMPLATE, templateUrl: undefined, styleUrls: [],
      imports: [FormsModule, AttachMenuComponent], schemas: [NO_ERRORS_SCHEMA],
    } });
    TestBed.configureTestingModule({ providers: [
      { provide: DraftStore, useValue: store },
      { provide: AppLockService, useValue: { locked: signal(false) } },
      { provide: HostStore, useValue: { activeHost: signal({ id: 'host-a', name: 'Host A' }) } },
      { provide: GatewayClient, useValue: {
        online: signal(true), state: signal('connected'), snapshot: signal(null), dataHostId: signal('host-a'),
      } },
      { provide: HapticsService, useValue: { tap: vi.fn(), error: vi.fn(), success: vi.fn() } },
      { provide: AttachmentService, useValue: { available: true, add } },
      { provide: VoiceInputService, useValue: { available: false, listening: signal(false), text: signal(''), stop: vi.fn().mockResolvedValue(undefined) } },
    ] });
    const fixture = TestBed.createComponent(ConversationComposerComponent);
    fixture.componentRef.setInput('instanceId', 'session-a');
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const choose = async (label: string) => {
      root.querySelector<HTMLButtonElement>('button[aria-label="Add attachment"]')!.click();
      await fixture.whenStable();
      [...root.querySelectorAll<HTMLButtonElement>('dialog button')].find((row) => row.textContent?.trim() === label)!.click();
      await fixture.whenStable();
    };
    return { fixture, root, store, add, choose };
  }

  it('asks for the chosen source and shows the file by name', async () => {
    const { fixture, root, add, choose } = await setup();
    await choose('Files');
    expect(add).toHaveBeenCalledExactlyOnceWith('files');
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(root.querySelector('.chip-file')?.textContent).toContain('report.pdf');
    });
    expect(root.querySelector('button[aria-label="Remove report.pdf"]')).not.toBeNull();
  });

  it('moves up by the height of the keyboard', async () => {
    const viewport = Object.assign(new EventTarget(), { height: window.innerHeight, offsetTop: 0 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
    const { fixture, root } = await setup();
    viewport.height -= 300;
    viewport.dispatchEvent(new Event('resize'));
    await fixture.whenStable();
    Reflect.deleteProperty(window, 'visualViewport');
    expect(root.style.marginBottom).toBe('300px');
  });

  it('refuses more attachments than a message can carry and keeps the ones it has', async () => {
    const { fixture, root, add, choose } = await setup();
    await choose('Files');
    await vi.waitFor(() => { fixture.detectChanges(); expect(root.querySelectorAll('.chip')).toHaveLength(1); });
    add.mockResolvedValue(Array.from({ length: 10 }, () => report));
    await choose('Files');
    await vi.waitFor(() => { fixture.detectChanges(); expect(root.textContent).toContain('up to 10 attachments'); });
    expect(root.querySelectorAll('.chip')).toHaveLength(1);
  });

  it('keeps a late pick for the conversation it was started in, however full the next one is', async () => {
    const { fixture, store, add, choose } = await setup();
    store.saveAttachments(keyOf('session-b'), Array.from({ length: 10 }, () => report));
    let finish!: (value: MobileAttachmentDto[]) => void;
    add.mockReturnValue(new Promise((done) => { finish = done; }));
    await choose('Photos');
    fixture.componentRef.setInput('instanceId', 'session-b');
    await fixture.whenStable();
    const late = { ...report, name: 'late.pdf' };
    finish([late]);
    await vi.waitFor(() => expect(store.attachments(keyOf('session-a'))).toEqual([late]));
    expect(store.attachments(keyOf('session-b'))).toHaveLength(10);
  });
});
