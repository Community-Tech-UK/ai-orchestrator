import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppLockService } from '../core/app-lock.service';
import { AttachMenuComponent } from './attach-menu.component';

describe('AttachMenuComponent', () => {
  beforeEach(() => {
    // jsdom has no top layer.
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true,
      value: function (this: HTMLDialogElement) { this.open = true; } });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true,
      value: function (this: HTMLDialogElement) { this.open = false; } });
    TestBed.configureTestingModule({ providers: [{ provide: AppLockService, useValue: { locked: signal(false) } }] });
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
  });

  async function open() {
    const fixture = TestBed.createComponent(AttachMenuComponent);
    document.body.append(fixture.nativeElement);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const trigger = root.querySelector<HTMLButtonElement>('.trigger')!;
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(new DOMRect(33, window.innerHeight - 100, 44, 44));
    trigger.click();
    await fixture.whenStable();
    return { fixture, root, trigger };
  }

  it('offers each source as a menu over the plus button', async () => {
    const { root, trigger } = await open();
    expect([...root.querySelectorAll('.source')].map((row) => row.textContent?.trim()))
      .toEqual(['Camera', 'Photos', 'Files', 'Paste image']);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(root.querySelector('.mobile-sheet__header')).toBeNull();
    const menu = root.querySelector<HTMLElement>('.mobile-sheet')!;
    expect(menu.style.getPropertyValue('--menu-left')).toBe('21px');
    expect(menu.style.getPropertyValue('--menu-bottom')).toBe('44px');
  });

  it('closes, returns focus and reports the choice', async () => {
    const { fixture, root, trigger } = await open();
    const choose = vi.fn();
    fixture.componentInstance.choose.subscribe(choose);
    root.querySelectorAll<HTMLButtonElement>('.source')[2].click();
    await fixture.whenStable();
    expect(choose).toHaveBeenCalledExactlyOnceWith('files');
    expect(root.querySelector('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('closes without a choice from the backdrop or the screen reader close button', async () => {
    const { fixture, root, trigger } = await open();
    const choose = vi.fn();
    fixture.componentInstance.choose.subscribe(choose);
    root.querySelector('dialog')!.click();
    await fixture.whenStable();
    expect(root.querySelector('dialog')).toBeNull();
    trigger.click();
    await fixture.whenStable();
    root.querySelector<HTMLButtonElement>('[aria-label="Close Add attachment"]')!.click();
    await fixture.whenStable();
    expect(root.querySelector('dialog')).toBeNull();
    expect(choose).not.toHaveBeenCalled();
  });

  it('follows the plus button when the keyboard closing moves it', async () => {
    const { fixture, root, trigger } = await open();
    vi.mocked(trigger.getBoundingClientRect).mockReturnValue(new DOMRect(33, window.innerHeight - 60, 44, 44));
    window.dispatchEvent(new Event('resize'));
    await fixture.whenStable();
    expect(root.querySelector<HTMLElement>('.mobile-sheet')!.style.getPropertyValue('--menu-bottom')).toBe('8px');
  });
});
