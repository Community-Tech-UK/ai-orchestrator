import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { injectKeyboardInset } from './keyboard-inset';

describe('injectKeyboardInset', () => {
  afterEach(() => { Reflect.deleteProperty(window, 'visualViewport'); });

  it('follows the keyboard until its owner is destroyed', () => {
    const viewport = Object.assign(new EventTarget(), { height: window.innerHeight, offsetTop: 0 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
    const inset = TestBed.runInInjectionContext(injectKeyboardInset);
    expect(inset()).toBe(0);
    viewport.height = window.innerHeight - 300;
    viewport.dispatchEvent(new Event('resize'));
    expect(inset()).toBe(300);
    viewport.offsetTop = 100; // iOS scrolled the page up by itself
    viewport.dispatchEvent(new Event('scroll'));
    expect(inset()).toBe(200);
    TestBed.resetTestingModule();
    viewport.height = window.innerHeight;
    viewport.dispatchEvent(new Event('resize'));
    expect(inset()).toBe(200);
  });
});
