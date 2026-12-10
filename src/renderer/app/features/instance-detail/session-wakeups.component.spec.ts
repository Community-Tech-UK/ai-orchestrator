import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Automation, AutomationRun } from '../../../../shared/types/automation.types';
import { AutomationStore } from '../../core/state/automation.store';
import { InstanceStore } from '../../core/state/instance.store';
import { SessionWakeupsComponent } from './session-wakeups.component';

const NOW = 1_000_000;

function timer(id: string, systemAction?: NonNullable<Automation['action']['systemAction']>): Automation {
  return {
    id, nextFireAt: NOW + 3_600_000, destination: { kind: 'thread', instanceId: 'i1' },
    action: { prompt: 'Continue.', workingDirectory: '/repo', ...(systemAction ? { systemAction } : {}) },
  } as unknown as Automation;
}

function lines(wakeups: Automation[]): string[] {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  TestBed.configureTestingModule({ providers: [
    { provide: AutomationStore, useValue: { runs: signal<AutomationRun[]>([]), threadWakeupsForInstance: () => wakeups } },
    { provide: InstanceStore, useValue: { getInstance: () => ({ status: 'idle' }) } },
  ] });
  const fixture = TestBed.createComponent(SessionWakeupsComponent);
  fixture.componentRef.setInput('instanceId', 'i1');
  fixture.detectChanges();
  const paragraphs = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('p')).map((p) => p.textContent?.trim() ?? '');
  fixture.destroy();
  return paragraphs;
}

describe('a session\'s timers', () => {
  afterEach(() => { TestBed.resetTestingModule(); vi.useRealTimers(); });

  it('shows its usage-limit resume timer on one line of its own, and an ordinary wake-up on another', () => {
    const shown = lines([
      timer('resume', { type: 'instanceProviderLimitResume', instanceId: 'i1' }),
      timer('ordinary'),
    ]);
    expect(shown).toHaveLength(2);
    expect(shown.filter((line) => line.startsWith('Resumes when the usage limit lifts:'))).toHaveLength(1);
    expect(shown.filter((line) => line.startsWith('Wake-up:'))).toHaveLength(1);
  });

  it('never calls the resume timer a wake-up', () => {
    const shown = lines([timer('resume', { type: 'instanceProviderLimitResume', instanceId: 'i1' })]);
    expect(shown).toHaveLength(1);
    expect(shown[0]).not.toContain('Wake-up');
  });
});
