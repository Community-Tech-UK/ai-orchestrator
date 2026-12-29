import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { HistoryStore } from '../../core/state/history.store';
import { InstanceStore } from '../../core/state/instance.store';
import { UsageStore } from '../../core/state/usage.store';
import { SessionPickerHostComponent } from './session-picker-host.component';

afterEach(() => TestBed.resetTestingModule());

it('opens with an empty box, so a pasted ID is not added to the last search', () => {
  TestBed.configureTestingModule({
    providers: [
      { provide: InstanceStore, useValue: { instances: signal([]), selectedInstance: signal(null), setSelectedInstance: vi.fn() } },
      { provide: HistoryStore, useValue: { entries: signal([]) } },
      { provide: UsageStore, useValue: { frecency: () => 0 } },
    ],
  });
  const open = () => {
    const fixture = TestBed.createComponent(SessionPickerHostComponent);
    fixture.detectChanges();
    return { fixture, box: (fixture.nativeElement as HTMLElement).querySelector('input')! };
  };

  const first = open();
  first.box.value = 'review';
  first.box.dispatchEvent(new Event('input'));
  first.fixture.detectChanges();
  first.fixture.destroy();

  expect(open().box.value).toBe('');
});
