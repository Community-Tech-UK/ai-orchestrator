import { readFileSync } from 'node:fs';
import { ɵresolveComponentResources as resolveComponentResources } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClipboardService } from '../../core/clipboard.service';
import { TranscriptViewComponent } from './transcript-view.component';

await resolveComponentResources(url => Promise.resolve(readFileSync(new URL(url, import.meta.url), 'utf8')));

const copy = vi.fn<(text: string) => Promise<boolean>>();

async function setup() {
  TestBed.configureTestingModule({
    imports: [TranscriptViewComponent],
    providers: [{ provide: ClipboardService, useValue: { copy } }],
  });
  const fixture = TestBed.createComponent(TranscriptViewComponent);
  fixture.componentRef.setInput('messages', [{
    id: 'm', timestamp: 0, seq: 0, type: 'assistant',
    content: 'See [notes](/Users/me/notes.md:12) and [site](https://example.com/page). Jump to [status](#status).',
  }]);
  fixture.componentRef.setInput('state', { status: 'loaded', error: null });
  fixture.componentRef.setInput('emptyText', 'Empty');
  fixture.componentRef.setInput('transcriptKey', 'one');
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const [file, web, heading] = root.querySelectorAll<HTMLAnchorElement>('.markdown-body a');
  return {
    fixture, file, web, heading,
    sheet: () => { fixture.detectChanges(); return root.querySelector('app-link-sheet'); },
    button: () => root.querySelector<HTMLButtonElement>('.link-sheet__copy')!,
  };
}

function pointer(target: Element, type: string, init: PointerEventInit = {}): void {
  target.dispatchEvent(new PointerEvent(type, {
    bubbles: true, pointerType: 'touch', isPrimary: true, clientX: 50, clientY: 50, ...init,
  }));
}

function fire(target: Element, type: string): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

describe('Copying a transcript link', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    copy.mockReset().mockResolvedValue(true);
    // jsdom has no modal dialogs.
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true,
      value(this: HTMLDialogElement) { this.open = true; } });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true,
      value(this: HTMLDialogElement) { this.open = false; } });
  });

  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
  });

  it('holds a file link, copies its path and closes', async () => {
    const { file, sheet, button, fixture } = await setup();
    pointer(file, 'pointerdown');
    vi.advanceTimersByTime(300);
    expect(sheet()).toBeNull();
    vi.advanceTimersByTime(200);
    expect(sheet()?.querySelector('.link-sheet__target')?.textContent).toBe('/Users/me/notes.md');
    expect(button().textContent).toContain('Copy path');
    button().click();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
    expect(copy).toHaveBeenCalledExactlyOnceWith('/Users/me/notes.md');
    expect(button().textContent).toContain('Copied');
    vi.advanceTimersByTime(1000);
    expect(sheet()).toBeNull();
  });

  it('holds a web link without opening it when the finger lifts', async () => {
    const { web, sheet, button } = await setup();
    pointer(web, 'pointerdown');
    vi.advanceTimersByTime(500);
    expect(sheet()?.querySelector('.link-sheet__target')?.textContent).toBe('https://example.com/page');
    expect(button().textContent).toContain('Copy link');
    pointer(web, 'pointerup');
    expect(fire(web, 'touchend').defaultPrevented).toBe(true);
  });

  it('leaves a tap on a web link alone but opens the sheet for a tap on a file link', async () => {
    const { file, web, sheet } = await setup();
    web.addEventListener('click', event => event.preventDefault(), { once: true, capture: true });
    pointer(web, 'pointerdown');
    pointer(web, 'pointerup');
    expect(fire(web, 'touchend').defaultPrevented).toBe(false);
    web.click();
    vi.advanceTimersByTime(1000);
    expect(sheet()).toBeNull();
    expect(fire(file, 'click').defaultPrevented).toBe(true);
    expect(sheet()).not.toBeNull();
  });

  it('stays in the conversation when a link to a heading is tapped', async () => {
    const { heading, sheet } = await setup();
    expect(fire(heading, 'click').defaultPrevented).toBe(true);
    expect(sheet()).toBeNull();
  });

  it.each([
    ['the finger moves', (link: Element) => pointer(link, 'pointermove', { clientY: 70 })],
    ['scrolling takes over', (link: Element) => pointer(link, 'pointercancel')],
    ['a second finger lands', (link: Element) => pointer(link, 'pointerdown', { isPrimary: false })],
    ['the message is replaced', (link: Element) => link.remove()],
  ])('does nothing when %s', async (_name, interrupt) => {
    const { file, sheet } = await setup();
    pointer(file, 'pointerdown');
    vi.advanceTimersByTime(200);
    interrupt(file);
    vi.advanceTimersByTime(1000);
    expect(sheet()).toBeNull();
  });

  it('says so and stays open when copying fails', async () => {
    copy.mockResolvedValue(false);
    const { file, sheet, button } = await setup();
    file.click();
    sheet();
    button().click();
    await vi.advanceTimersByTimeAsync(2000);
    expect(sheet()?.querySelector('[role="alert"]')?.textContent).toContain("Couldn't copy");
    expect(button().textContent).toContain('Copy path');
  });

  it('closes when another conversation is shown', async () => {
    const { file, sheet, fixture } = await setup();
    file.click();
    expect(sheet()).not.toBeNull();
    fixture.componentRef.setInput('transcriptKey', 'two');
    expect(sheet()).toBeNull();
  });
});
