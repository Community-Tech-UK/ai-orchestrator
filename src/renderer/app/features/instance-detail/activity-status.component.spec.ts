import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActivityStatusComponent, latestEventTime } from './activity-status.component';

const NOW = 1_700_000_000_000;

describe('ActivityStatusComponent', () => {
  let fixture: ComponentFixture<ActivityStatusComponent>;

  beforeEach(async () => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    await TestBed.configureTestingModule({
      imports: [ActivityStatusComponent],
    }).compileComponents();
    fixture = TestBed.createComponent(ActivityStatusComponent);
    fixture.componentRef.setInput('status', 'busy');
  });

  afterEach(() => {
    fixture.destroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function renderElapsed(elapsedMs: number): string {
    fixture.componentRef.setInput('busySince', NOW - elapsedMs);
    fixture.detectChanges();
    const elapsed = fixture.nativeElement.querySelector('.elapsed-time') as HTMLElement | null;
    return elapsed?.textContent?.trim() ?? '';
  }

  it('shows quiet work only after ten seconds without activity', () => {
    fixture.componentRef.setInput('lastEventAt', NOW - 5000);
    fixture.detectChanges();
    expect(fixture.componentInstance.displayText()).toBe('Working');
    fixture.componentRef.setInput('lastEventAt', NOW - 12000);
    fixture.detectChanges();
    expect(fixture.componentInstance.displayText()).toBe('Working quietly');
    fixture.componentRef.setInput('activity', 'Reading files');
    fixture.detectChanges();
    expect(fixture.componentInstance.displayText()).toBe('Reading files');
    fixture.componentRef.setInput('status', 'idle');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.activity-status')).toBeNull();
  });

  it('shows the running timer once ten quiet seconds have passed', () => {
    fixture.componentRef.setInput('lastEventAt', NOW - 12_000);
    expect(renderElapsed(12_000)).toBe('12s');
    expect(fixture.componentInstance.displayText()).toBe('Working quietly');
  });

  it('finds the newest event without counting a previous turn or status updates', () => {
    expect(latestEventTime([{ timestamp: 100 }, { timestamp: 300 }], 200)).toBe(300);
    expect(latestEventTime([{ timestamp: 100 }], 200)).toBe(200);
    expect(latestEventTime([], 200)).toBe(200);
    expect(latestEventTime(undefined, undefined)).toBeUndefined();
  });

  it('measures nothing before the turn start is known, so a new send never opens on "Working quietly" (LT-1233)', () => {
    // The screen marks a send busy before Harness confirms the turn; the previous reply is far older than ten seconds.
    expect(latestEventTime([{ timestamp: 100, type: 'assistant' }], undefined)).toBeUndefined();
  });

  it('does not count Harness silence or stalled-start notices as the session speaking (LT-1214)', () => {
    const silence = { timestamp: 500, type: 'system', metadata: { watchdogWarning: true } };
    const stall = { timestamp: 600, type: 'system', metadata: { spawnStall: true } };
    expect(latestEventTime([{ timestamp: 300, type: 'assistant' }, silence, stall], 200)).toBe(300);
    expect(latestEventTime([silence], 200)).toBe(200);
    // A system line that is not a Harness health notice still counts.
    expect(latestEventTime([{ timestamp: 300, type: 'assistant' }, { timestamp: 700, type: 'system' }], 200)).toBe(700);
  });

  it('keeps seconds below one minute and minutes plus seconds below one hour', () => {
    expect(renderElapsed(59_999)).toBe('59s');
    expect(renderElapsed(59 * 60_000 + 59_999)).toBe('59m 59s');
  });

  it('switches to hours and minutes at one hour', () => {
    expect(renderElapsed(60 * 60_000)).toBe('1h 0m');
    expect(renderElapsed(23 * 60 * 60_000 + 59 * 60_000 + 59_999)).toBe('23h 59m');
  });

  it('switches to days, hours, and minutes at 24 hours', () => {
    expect(renderElapsed(24 * 60 * 60_000)).toBe('1d 0h 0m');
    expect(renderElapsed((43 * 60 + 50) * 60_000 + 45_999)).toBe('1d 19h 50m');
  });

  it('shows the reported retry countdown in the working row even without queued input', () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    fixture.componentRef.setInput('status', 'respawning');
    fixture.componentRef.setInput('waitReason', { kind: 'backoff', retryAt: NOW + 12_000, attempt: 2 });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Retrying in 12 s');
    vi.advanceTimersByTime(1000);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Retrying in 11 s');
  });
});
