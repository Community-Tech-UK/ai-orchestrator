import { ɵresolveComponentResources as resolveComponentResources } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { RecentDirectoriesIpcService } from '../../../core/services/ipc/recent-directories-ipc.service';
import { RecentDirectoriesDropdownComponent } from './recent-directories-dropdown.component';

// The styles are in an external file; these tests check behaviour, not appearance.
await resolveComponentResources(() => Promise.resolve(''));

describe('RecentDirectoriesDropdownComponent dismissal', () => {
  it('skips the backdrop and preserves Escape dismissal from the dropdown search', () => {
    TestBed.configureTestingModule({ providers: [{ provide: RecentDirectoriesIpcService, useValue: { getDirectories: vi.fn(async () => []) } }] });
    const fixture = TestBed.createComponent(RecentDirectoriesDropdownComponent);
    fixture.componentInstance.isOpen.set(true);
    fixture.detectChanges();
    const backdrop = fixture.nativeElement.querySelector('.backdrop') as HTMLButtonElement;
    expect(backdrop.tabIndex).toBe(-1);
    expect(backdrop.getAttribute('aria-hidden')).toBe('true');
    fixture.nativeElement.querySelector('.search-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(fixture.componentInstance.isOpen()).toBe(false);
    fixture.destroy();
  });
});

describe('RecentDirectoriesDropdownComponent window fit (LT-1217)', () => {
  /** Open the list with the button at `triggerLeft` and a list `menuWidth` wide, in a window of the given size. */
  function openWith(triggerLeft: number, menuWidth: number, viewport: { width: number; height: number }) {
    TestBed.configureTestingModule({ providers: [{ provide: RecentDirectoriesIpcService, useValue: { getDirectories: vi.fn(async () => []) } }] });
    const fixture = TestBed.createComponent(RecentDirectoriesDropdownComponent);
    fixture.componentInstance.isOpen.set(true);
    fixture.detectChanges();
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: viewport.width });
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: viewport.height });
    const host = fixture.nativeElement as HTMLElement;
    const trigger = host.querySelector('.trigger-btn') as HTMLElement;
    const menu = host.querySelector('.dropdown-menu') as HTMLElement;
    trigger.getBoundingClientRect = () => ({ left: triggerLeft, right: triggerLeft + 58, top: 160, bottom: 190, width: 58, height: 30 }) as DOMRect;
    menu.getBoundingClientRect = () => ({ width: menuWidth }) as DOMRect;
    return { fixture, menu };
  }

  it('opens under the button when there is room', () => {
    const { fixture, menu } = openWith(570, 280, { width: 1000, height: 800 });
    fixture.componentInstance.fitMenuToWindow();
    fixture.detectChanges();
    expect(fixture.componentInstance.menuPlace()).toEqual({ left: 570, top: 194, maxHeight: 400 });
    expect(menu.style.left).toBe('570px');
    expect(menu.style.top).toBe('194px');
    fixture.destroy();
  });

  it('slides the list left so its right edge is inside the window', () => {
    // Measured live at 200% zoom: button at 453 in a 700px window, list 280px wide.
    const { fixture } = openWith(453, 280, { width: 700, height: 450 });
    fixture.componentInstance.fitMenuToWindow();
    expect(fixture.componentInstance.menuPlace()?.left).toBe(412);
    // Fitting again gives the same answer: the result does not depend on the earlier one.
    fixture.componentInstance.fitMenuToWindow();
    expect(fixture.componentInstance.menuPlace()?.left).toBe(412);
    fixture.destroy();
  });

  it('never pushes the list past the window\'s left edge', () => {
    const { fixture } = openWith(20, 400, { width: 300, height: 450 });
    fixture.componentInstance.fitMenuToWindow();
    expect(fixture.componentInstance.menuPlace()?.left).toBe(8);
    fixture.destroy();
  });

  it('shortens the list when the window is not tall enough for 400px', () => {
    const { fixture } = openWith(100, 280, { width: 700, height: 450 });
    fixture.componentInstance.fitMenuToWindow();
    expect(fixture.componentInstance.menuPlace()?.maxHeight).toBe(248);
    fixture.destroy();
  });

  it('forgets the placement when the list closes', () => {
    const { fixture } = openWith(453, 280, { width: 700, height: 450 });
    fixture.componentInstance.fitMenuToWindow();
    fixture.componentInstance.closeDropdown();
    expect(fixture.componentInstance.menuPlace()).toBeNull();
    fixture.destroy();
  });
});
