import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MailWaitView } from '../../../../shared/types/mail-watch.types';
import { ComposerFocusService } from '../../core/services/composer-focus.service';
import { ElectronIpcService } from '../../core/services/ipc/electron-ipc.service';
import { FakeMailIpc, mailAnswer, mailRefusal } from '../automations/mail-watch.testing';
import { SessionMailWaitsComponent } from './session-mail-waits.component';

const wait = (watchId: string, change: Partial<MailWaitView> = {}): MailWaitView => ({
  watchId, mailbox: 'Work mail: Inbox', purpose: 'build', state: 'watching', expiresAt: Date.now() + 3_600_000, instanceId: 'a', deviceName: null, ...change,
});

describe('SessionMailWaitsComponent', () => {
  let fixture: ComponentFixture<SessionMailWaitsComponent>;
  let ipc: FakeMailIpc;
  const text = () => (fixture.nativeElement.textContent as string).trim();
  const button = (label: string) => [...fixture.nativeElement.querySelectorAll('button')].find((entry) => entry.textContent.trim() === label) as HTMLButtonElement;

  async function settle(ms = 0): Promise<void> {
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
  }
  async function show(answer: unknown, instanceId = 'a'): Promise<void> {
    ipc.answers['mail-watch:session-waits'] = answer;
    fixture = TestBed.createComponent(SessionMailWaitsComponent);
    fixture.componentRef.setInput('instanceId', instanceId);
    await settle();
  }

  beforeEach(() => {
    vi.useFakeTimers();
    ipc = new FakeMailIpc({});
    TestBed.configureTestingModule({ providers: [{ provide: ElectronIpcService, useValue: ipc }] });
  });
  afterEach(() => { fixture.destroy(); vi.useRealTimers(); });

  it('shows nothing when there are no waits, or when email watching can\'t be asked', async () => {
    await show(mailAnswer([]));
    expect(fixture.nativeElement.querySelector('*')).toBeNull();
    ipc.answers['mail-watch:session-waits'] = { success: false, error: { message: 'Not in Electron' } };
    ipc.changed();
    await settle(200);
    expect(fixture.nativeElement.querySelector('*')).toBeNull();
  });

  it('says what it waits for, where and until when, and never that a pending one is watching', async () => {
    await show(mailAnswer([wait('w1')]));
    expect(text()).toMatch(/^Waiting for a build result in Work mail: Inbox until .+\./);
    ipc.answers['mail-watch:session-waits'] = mailAnswer([wait('w1', { state: 'pending' })]);
    ipc.changed();
    await settle(200);
    expect(text()).toContain('Not watching Work mail: Inbox for a build result yet');
  });

  it('keeps to one line until more are asked for', async () => {
    await show(mailAnswer([wait('w1'), wait('w2', { purpose: 'reply' }), wait('w3', { purpose: 'other' })]));
    expect(text()).not.toContain('a reply');
    button('2 more').click();
    await settle();
    expect(text()).toContain('a reply');
    expect(button('Show fewer').getAttribute('aria-expanded')).toBe('true');
  });

  it('cancels a wait and puts the caret back in the message box', async () => {
    await show(mailAnswer([wait('w1')]));
    ipc.answers['mail-watch:session-waits'] = mailAnswer([]);
    button('Cancel wait').click();
    await settle();
    expect(ipc.actions()).toEqual([{ action: 'cancel', watchId: 'w1' }]);
    expect(text()).toBe('');
    expect(TestBed.inject(ComposerFocusService).pending()).toEqual({ target: 'a' });
  });

  it('says why a wait could not be cancelled and lets James try again', async () => {
    await show(mailAnswer([wait('w1')]));
    ipc.answers['mail-watch:act'] = mailRefusal('This has already ended.');
    button('Cancel wait').click();
    await settle();
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toBe('This has already ended.');
    expect(button('Cancel wait').getAttribute('aria-disabled')).toBeNull();
  });

  it('never shows one session\'s waits in another, however late they arrive', async () => {
    const waiting = new Map<string, (answer: unknown) => void>();
    await show(({ instanceId }: { instanceId: string }) => new Promise((resolve) => waiting.set(instanceId, resolve)));
    fixture.componentRef.setInput('instanceId', 'b');
    await settle();
    waiting.get('b')!(mailAnswer([]));
    waiting.get('a')!(mailAnswer([wait('w1')]));
    await settle();
    expect(text()).toBe('');
    expect(ipc.listening).toBe(1);
    fixture.destroy();
    expect(ipc.listening).toBe(0);
  });
});
