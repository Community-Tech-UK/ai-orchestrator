/**
 * LT-1321: an approving reviewer's optional suggestions are readable on the
 * loop screen (title, place and body), and absent when there are none.
 */
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';

import type { FreshEyesFindingSummary } from '../../core/services/ipc/loop-ipc.service';
import { LoopStore } from '../../core/state/loop.store';
import { LoopAdvisorySuggestionsComponent } from './loop-advisory-suggestions.component';

describe('LoopAdvisorySuggestionsComponent', () => {
  const byLoop = signal<Record<string, FreshEyesFindingSummary[]>>({});

  beforeEach(() => {
    byLoop.set({});
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{ provide: LoopStore, useValue: { advisorySuggestionsForLoop: (id: string) => () => byLoop()[id] ?? [] } }],
    });
  });

  function render(loopRunId: string | null): HTMLElement {
    const fixture = TestBed.createComponent(LoopAdvisorySuggestionsComponent);
    fixture.componentRef.setInput('loopRunId', loopRunId);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('shows the title, place and body of each suggestion and says they are not sent to the builder', () => {
    byLoop.set({
      'loop-1': [{
        title: 'Stages 2 and 3 appear to have run early',
        severity: 'low',
        file: 'src/stages.ts',
        body: 'They ran before any reviewer findings arrived.',
        advisory: true,
      }],
    });

    const text = render('loop-1').textContent ?? '';

    expect(text).toContain('Optional suggestions from the reviewer (1)');
    expect(text).toContain('Not sent to the builder.');
    expect(text).toContain('Stages 2 and 3 appear to have run early');
    expect(text).toContain('src/stages.ts');
    expect(text).toContain('They ran before any reviewer findings arrived.');
  });

  it('renders nothing when the reviewer left no suggestions or no loop is given', () => {
    byLoop.set({ 'loop-1': [] });
    expect(render('loop-1').querySelector('.adv')).toBeNull();
    expect(render(null).querySelector('.adv')).toBeNull();
  });
});
