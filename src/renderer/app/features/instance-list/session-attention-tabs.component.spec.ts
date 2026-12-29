import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InstanceStore } from '../../core/state/instance.store';
import { NeedsYouStore } from '../workboard/needs-you.store';
import { SessionAttentionTabsComponent } from './session-attention-tabs.component';
import { loadStatusFilter, saveStatusFilter } from './instance-list-preferences';

describe('SessionAttentionTabsComponent', () => {
  afterEach(() => { TestBed.resetTestingModule(); localStorage.clear(); });
  it('counts sessions, keeps zero badges hidden and emits each persisted filter', () => {
    const instances = signal([{ id: 'a', status: 'waiting_for_input' }, { id: 'b', status: 'busy' }, { id: 'c', status: 'idle' }]);
    TestBed.configureTestingModule({ imports: [SessionAttentionTabsComponent], providers: [
      { provide: InstanceStore, useValue: { instances } },
      { provide: NeedsYouStore, useValue: { sessionIds: signal(new Set(['a', 'missing'])) } },
    ] });
    const fixture = TestBed.createComponent(SessionAttentionTabsComponent); fixture.detectChanges();
    const buttons = [...fixture.nativeElement.querySelectorAll('button')] as HTMLButtonElement[];
    expect(buttons.map((b) => b.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['Needs you 1', 'Working 1', 'Ready 1', 'All 3']);
    const changed = vi.fn((value) => saveStatusFilter(value)); fixture.componentInstance.changed.subscribe(changed);
    buttons[0].click(); expect(loadStatusFilter()).toBe('attn:needs-you');
    buttons[1].click(); expect(loadStatusFilter()).toBe('attn:working');
    buttons[2].click(); expect(loadStatusFilter()).toBe('attn:idle');
    buttons[3].click(); expect(loadStatusFilter()).toBe('all');
    instances.set([]); fixture.detectChanges(); expect(buttons.some((b) => b.textContent?.includes('0'))).toBe(false);
  });
  it('leaves out sessions the list hides, and counts them again when they are shown, open or in trouble', () => {
    const instances = signal([
      { id: 'mine', status: 'idle' }, { id: 'throwaway', status: 'idle', metadata: { automationHidden: true } },
    ]);
    TestBed.configureTestingModule({ imports: [SessionAttentionTabsComponent], providers: [
      { provide: InstanceStore, useValue: { instances } },
      { provide: NeedsYouStore, useValue: { sessionIds: signal(new Set<string>()) } },
    ] });
    const fixture = TestBed.createComponent(SessionAttentionTabsComponent);
    const all = () => fixture.componentInstance.tabs().find((tab) => tab.value === 'all')!.count;
    expect(all()).toBe(1);
    fixture.componentRef.setInput('showHiddenAutomations', true); expect(all()).toBe(2);
    fixture.componentRef.setInput('showHiddenAutomations', false); fixture.componentRef.setInput('selectedId', 'throwaway');
    expect(all()).toBe(2);
    fixture.componentRef.setInput('selectedId', null);
    instances.set([{ id: 'mine', status: 'idle' }, { id: 'throwaway', status: 'waiting_for_permission', metadata: { automationHidden: true } }]);
    expect(all()).toBe(2);
  });
});
