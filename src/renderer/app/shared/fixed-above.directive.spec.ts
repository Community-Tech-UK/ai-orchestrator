import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { FixedAboveDirective } from './fixed-above.directive';

@Component({
  standalone: true,
  imports: [FixedAboveDirective],
  template: `<div class="anchor" #anchor></div><div class="popup" [appFixedAbove]="anchor"></div>`,
})
class HostComponent {}

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

describe('FixedAboveDirective (LT-1344)', () => {
  it('pins the popup above its anchor, spanning it, within the room above it', () => {
    const fixture = TestBed.createComponent(HostComponent);
    const anchor = fixture.nativeElement.querySelector('.anchor') as HTMLElement;
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue(rect(30, 150, 500, 40));
    fixture.detectChanges();

    const popup = fixture.nativeElement.querySelector('.popup') as HTMLElement;
    expect(popup.style.position).toBe('fixed');
    expect(popup.style.left).toBe('30px');
    expect(popup.style.width).toBe('500px');
    expect(popup.style.bottom).toBe(`${window.innerHeight - 150 + 8}px`);
    // Only 150 px above the anchor, so the 260 px default is cut to the room left.
    expect(popup.style.maxHeight).toBe('134px');
  });

  it('follows the anchor when the window is resized', () => {
    const fixture = TestBed.createComponent(HostComponent);
    const anchor = fixture.nativeElement.querySelector('.anchor') as HTMLElement;
    const spy = vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue(rect(30, 600, 500, 40));
    fixture.detectChanges();

    spy.mockReturnValue(rect(90, 500, 400, 40));
    window.dispatchEvent(new Event('resize'));
    fixture.detectChanges();

    const popup = fixture.nativeElement.querySelector('.popup') as HTMLElement;
    expect(popup.style.left).toBe('90px');
    expect(popup.style.width).toBe('400px');
    expect(popup.style.bottom).toBe(`${window.innerHeight - 500 + 8}px`);
    expect(popup.style.maxHeight).toBe('260px');
  });
});
