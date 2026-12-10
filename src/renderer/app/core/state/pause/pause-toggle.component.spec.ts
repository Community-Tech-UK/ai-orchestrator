import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PauseToggleComponent } from './pause-toggle.component';
import { PauseStore } from './pause.store';

describe('PauseToggleComponent', () => {
  const manualPaused = signal(false);
  const setManual = vi.fn();
  beforeEach(() => {
    manualPaused.set(false); setManual.mockClear();
    TestBed.configureTestingModule({ imports: [PauseToggleComponent],
      providers: [{ provide: PauseStore, useValue: { manualPaused, setManual } }] });
  });
  afterEach(() => TestBed.resetTestingModule());

  it('offers to pause network use while running, with a line saying what it does', () => {
    const fixture = TestBed.createComponent(PauseToggleComponent); fixture.detectChanges();
    const button = fixture.nativeElement.querySelector('button') as HTMLButtonElement;
    expect(button.textContent?.trim()).toBe('Pause network use');
    expect(fixture.nativeElement.querySelector('svg')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Holds outgoing requests until you resume.');
    button.click();
    expect(setManual).toHaveBeenCalledWith(true);
  });

  it('offers to resume network use while paused by the user', () => {
    manualPaused.set(true);
    const fixture = TestBed.createComponent(PauseToggleComponent); fixture.detectChanges();
    const button = fixture.nativeElement.querySelector('button') as HTMLButtonElement;
    expect(button.textContent?.trim()).toBe('Resume network use');
    button.click();
    expect(setManual).toHaveBeenCalledWith(false);
  });
});
