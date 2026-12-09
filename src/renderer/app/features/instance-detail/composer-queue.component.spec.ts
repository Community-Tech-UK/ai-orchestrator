import { By } from '@angular/platform-browser';
import { AioTooltipDirective } from '../../shared/tooltip/aio-tooltip.directive';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ɵresolveComponentResources as resolveComponentResources } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ComposerQueueComponent } from './composer-queue.component';
import { glossaryPlain } from '../../../../shared/glossary/glossary';

const specDirectory = dirname(fileURLToPath(import.meta.url));
const template = readFileSync(resolve(specDirectory, './composer-queue.component.html'), 'utf8');
const styles = readFileSync(resolve(specDirectory, './composer-queue.component.scss'), 'utf8');

await resolveComponentResources((url) => {
  if (url.endsWith('composer-queue.component.html')) return Promise.resolve(template);
  if (url.endsWith('composer-queue.component.scss')) return Promise.resolve(styles);
  return Promise.reject(new Error(`Unexpected component resource: ${url}`));
});

describe('ComposerQueueComponent', () => {
  afterEach(() => { TestBed.resetTestingModule(); vi.useRealTimers(); });

  it('ticks an actual wait and lets the user keep waiting or recover the queued message', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(200_000);
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({ imports: [ComposerQueueComponent] }).compileComponents();
    const fixture = TestBed.createComponent(ComposerQueueComponent);
    fixture.componentRef.setInput('messages', [{ message: 'Keep this message' }]);
    fixture.componentRef.setInput('waitReason', { kind: 'interrupt-ack', startedAt: 1000, attempt: 1 });
    const cancelled: number[] = [];
    fixture.componentInstance.cancelMessage.subscribe(index => cancelled.push(index));
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('waiting 199 s');
    const button = (label: string) => [...fixture.nativeElement.querySelectorAll('button')]
      .find((item: unknown) => (item as HTMLButtonElement).textContent?.trim() === label) as HTMLButtonElement | undefined;
    button('Keep waiting')!.click();
    fixture.detectChanges();
    expect(button('Keep waiting')).toBeUndefined();
    vi.advanceTimersByTime(120_000);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('waiting 319 s');
    button('Stop waiting and keep my message')!.click();
    expect(cancelled).toEqual([0]);
    fixture.destroy();
  });

  it('shows the steering definition on keyboard-visible focus', async () => {
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({ imports: [ComposerQueueComponent] }).compileComponents();
    const fixture = TestBed.createComponent(ComposerQueueComponent);
    fixture.componentRef.setInput('messages', [{ message: 'change approach', kind: 'steer' }]);
    fixture.detectChanges();
    const button = fixture.nativeElement.querySelector('app-term button') as HTMLElement;
    const original = button.matches.bind(button);
    vi.spyOn(button, 'matches').mockImplementation(selector => selector === ':focus-visible' || original(selector));
    button.dispatchEvent(new FocusEvent('focus'));
    fixture.detectChanges();
    expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent?.trim())
      .toBe(`${glossaryPlain('steer')} Select for more.`);
    fixture.destroy();
  });
  it('shows one crash-loss warning for multiple unsaved messages and removes it after save', async () => {
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({ imports: [ComposerQueueComponent] }).compileComponents();
    const fixture = TestBed.createComponent(ComposerQueueComponent);
    fixture.componentRef.setInput('messages', [{ message: 'one', notDurable: true }, { message: 'two', notDurable: true }]);
    fixture.detectChanges();
    const warnings = fixture.nativeElement.querySelectorAll('.queue-unsaved-warning');
    expect(warnings).toHaveLength(1);
    expect(warnings[0].textContent).toBe('Not saved yet. If Harness crashes now, the marked message could be lost.');
    expect(warnings[0].getAttribute('role')).toBe('status');
    const chip = fixture.debugElement.query(By.css('.queued-drop-warning'));
    expect(chip.injector.get(AioTooltipDirective).appTooltip()).toBe('Not yet saved for crash recovery — a renderer crash right now could lose this message');
    expect(chip.nativeElement.getAttribute('tabindex')).toBe('0');
    expect(fixture.nativeElement.querySelectorAll('[title]')).toHaveLength(0);
    fixture.componentRef.setInput('messages', [{ message: 'one' }, { message: 'two' }]);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.queue-unsaved-warning')).toBeNull();
    fixture.destroy();
  });

  it('renders queue metadata and emits edit/cancel/steer indexes', async () => {
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({ imports: [ComposerQueueComponent] }).compileComponents();
    const fixture = TestBed.createComponent(ComposerQueueComponent);
    (fixture.componentInstance as unknown as {
      messages: () => unknown[];
      holdReasonLabel: () => string;
      canSteer: () => boolean;
    }).messages = () => [
      { message: 'first', files: [new File(['x'], 'one.txt')] },
      { message: 'second', kind: 'steer', hadAttachmentsDropped: true },
    ];
    (fixture.componentInstance as unknown as {
      holdReasonLabel: () => string;
    }).holdReasonLabel = () => 'Provider limited';
    (fixture.componentInstance as unknown as {
      canSteer: () => boolean;
    }).canSteer = () => true;
    const edits: number[] = [];
    const cancels: number[] = [];
    const steers: number[] = [];
    fixture.componentInstance.editMessage.subscribe(index => edits.push(index));
    fixture.componentInstance.cancelMessage.subscribe(index => cancels.push(index));
    fixture.componentInstance.steerMessage.subscribe(index => steers.push(index));
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.queue-badge').textContent).toContain('2');
    expect(fixture.nativeElement.querySelector('.queue-text').textContent).toContain('messages queued');
    expect(fixture.nativeElement.textContent).toContain('Provider limited');
    expect(fixture.nativeElement.textContent).toContain('1 attached');
    expect(fixture.nativeElement.textContent).toContain('attachments dropped');

    fixture.nativeElement.querySelectorAll('.queued-edit-btn')[1].click();
    fixture.nativeElement.querySelectorAll('.queued-cancel-btn')[0].click();
    fixture.nativeElement.querySelector('.queued-steer-btn').click();

    expect(edits).toEqual([1]);
    expect(cancels).toEqual([0]);
    expect(steers).toEqual([0]);

    // Send now wording: the queued chip on a steer message and the per-message button.
    expect(fixture.nativeElement.querySelector('.queued-kind-steer').textContent.trim()).toBe('Send now');
    const steerButton = fixture.nativeElement.querySelector('.queued-steer-btn') as HTMLElement;
    expect(steerButton.textContent?.trim()).toBe('Send now');
    expect(fixture.debugElement.query(By.css('.queued-steer-btn')).injector.get(AioTooltipDirective).appTooltip())
      .toBe('Moves this message to the front of the queue and asks the current turn to stop so it can send next.');
  });

  it('opens the queued-steer explanation and links it to its trigger', async () => {
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({ imports: [ComposerQueueComponent] }).compileComponents();
    const fixture = TestBed.createComponent(ComposerQueueComponent);
    fixture.componentRef.setInput('messages', [{ message: 'change direction' }]);
    fixture.componentRef.setInput('canSteer', true);
    fixture.detectChanges();

    const trigger = fixture.debugElement.query(By.css('.queued-steer-btn'));
    const tooltip = trigger.injector.get(AioTooltipDirective);
    expect(trigger.nativeElement.hasAttribute('title')).toBe(false);
    tooltip.show();
    fixture.detectChanges();
    const panel = document.querySelector('[role="tooltip"]');
    expect(panel?.textContent).toContain('front of the queue');
    expect(panel?.textContent).toContain('asks the current turn to stop');
    expect(trigger.nativeElement.getAttribute('aria-describedby')).toBe(panel?.id);
    tooltip.hide();
    fixture.destroy();
  });
});

describe('ComposerQueueComponent — parked queue (B7)', () => {
  async function mount(parked: boolean) {
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({ imports: [ComposerQueueComponent] }).compileComponents();
    const fixture = TestBed.createComponent(ComposerQueueComponent);
    const instance = fixture.componentInstance as unknown as {
      messages: () => unknown[];
      parked: () => boolean;
    };
    instance.messages = () => [{ message: 'held back' }];
    instance.parked = () => parked;
    fixture.detectChanges();
    return fixture;
  }

  it('says nothing about pausing while the queue is draining normally', async () => {
    const fixture = await mount(false);
    expect(fixture.nativeElement.querySelector('.queue-parked')).toBeNull();
  });

  it('explains that sending is paused rather than leaving it to look broken', async () => {
    const fixture = await mount(true);
    const banner = fixture.nativeElement.querySelector('.queue-parked') as HTMLElement;
    expect(banner).not.toBeNull();
    expect(banner.textContent).toContain('will not send until you resume');
  });

  it('offers a Resume action and emits it', async () => {
    const fixture = await mount(true);
    let resumed = 0;
    fixture.componentInstance.resumeQueue.subscribe(() => { resumed += 1; });
    (fixture.nativeElement.querySelector('.queue-parked__resume') as HTMLButtonElement).click();
    expect(resumed).toBe(1);
  });

  it('announces the pause rather than only drawing it', async () => {
    const fixture = await mount(true);
    expect((fixture.nativeElement.querySelector('.queue-parked') as HTMLElement).getAttribute('role'))
      .toBe('status');
  });

  it('still lists the held messages, so the user sees what is waiting', async () => {
    const fixture = await mount(true);
    expect(fixture.nativeElement.textContent).toContain('held back');
  });
});

describe('ComposerQueueComponent — held for the restart', () => {
  async function mount(heldForRestart: boolean) {
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({ imports: [ComposerQueueComponent] }).compileComponents();
    const fixture = TestBed.createComponent(ComposerQueueComponent);
    fixture.componentRef.setInput('messages', [{ message: 'waiting for the restart' }]);
    fixture.componentRef.setInput('heldForRestart', heldForRestart);
    fixture.detectChanges();
    return fixture;
  }

  it('says nothing about the restart when the session is not held', async () => {
    const fixture = await mount(false);
    expect(fixture.nativeElement.querySelector('.queue-held-restart')).toBeNull();
  });

  it('explains the hold, announces it, and still lists the message', async () => {
    const fixture = await mount(true);
    const notice = fixture.nativeElement.querySelector('.queue-held-restart') as HTMLElement;
    expect(notice.getAttribute('role')).toBe('status');
    expect(notice.textContent).toContain('Held for the restart');
    expect(notice.textContent).toContain('Queued messages send after you press Resume');
    expect(notice.textContent).toContain('takes this session out of the pause, so Resume will skip it');
    expect(fixture.nativeElement.textContent).toContain('waiting for the restart');
  });

  it('shows one notice, not the Resume from Stop as well, while the restart pause holds the queue', async () => {
    const fixture = await mount(true);
    fixture.componentRef.setInput('parked', true);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('.queue-parked')).toHaveLength(1);
    expect(fixture.nativeElement.querySelector('.queue-held-restart')).not.toBeNull();
  });

  it('emits Send now', async () => {
    const fixture = await mount(true);
    let sent = 0;
    fixture.componentInstance.sendHeldNow.subscribe(() => { sent += 1; });
    (fixture.nativeElement.querySelector('.queue-held-restart__send') as HTMLButtonElement).click();
    expect(sent).toBe(1);
  });
});
