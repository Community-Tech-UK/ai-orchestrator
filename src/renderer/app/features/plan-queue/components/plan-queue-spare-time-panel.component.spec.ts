import { ɵresolveComponentResources as resolveComponentResources } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SpareTimeClaimRow, SpareTimeList, SpareTimeWaitingRow } from '@contracts/schemas/spare-time';
import { SpareTimeIpcService } from '../../../core/services/ipc/spare-time-ipc.service';
import { SpareTimeStore } from '../../../core/state/spare-time.store';
import { PlanQueueSpareTimePanelComponent } from './plan-queue-spare-time-panel.component';

const specDirectory = dirname(fileURLToPath(import.meta.url));
const template = readFileSync(resolve(specDirectory, './plan-queue-spare-time-panel.component.html'), 'utf8');
const styles = readFileSync(resolve(specDirectory, './plan-queue-spare-time-panel.component.scss'), 'utf8');

await resolveComponentResources((url) => {
  if (url.endsWith('plan-queue-spare-time-panel.component.html')) return Promise.resolve(template);
  if (url.endsWith('plan-queue-spare-time-panel.component.scss')) return Promise.resolve(styles);
  if (url.endsWith('.html') || url.endsWith('.scss')) return Promise.resolve('');
  return Promise.reject(new Error(`Unexpected resource: ${url}`));
});

const HOSTILE = '<img src="https://example.test/x.png"> and <script>window.hacked = true</script> [a link](https://example.test)\nsecond line';

function waiting(overrides: Partial<SpareTimeWaitingRow> = {}): SpareTimeWaitingRow {
  return { linearId: 'lin-1', identifier: 'COM-1', title: 'Look at the login page', teamName: 'Community Tech', priority: 0, position: 1, reason: null, ...overrides };
}

function claim(overrides: Partial<SpareTimeClaimRow> = {}): SpareTimeClaimRow {
  return {
    claimId: 'claim-1', linearId: 'lin-1', identifier: 'COM-1', title: 'Look at the login page', teamName: 'Community Tech', priority: 0,
    account: { provider: 'claude', accountProfileId: 'acc', label: 'Work Claude' }, runId: 'run-1', reason: null, linearWriteFailed: false, claimedAt: 1, finishedAt: null,
    ...overrides,
  };
}

function list(overrides: Partial<SpareTimeList> = {}): SpareTimeList {
  return {
    status: 'read', note: null, readAt: Date.now(), ageMs: 0, startNote: null, nextStartAt: null,
    teams: [], waiting: [], running: [], landed: [], handedBack: [],
    ...overrides,
  };
}

describe('PlanQueueSpareTimePanelComponent', () => {
  let fixture: ComponentFixture<PlanQueueSpareTimePanelComponent>;
  const ipc = {
    list: vi.fn(), refresh: vi.fn(), accounts: vi.fn(), stop: vi.fn(),
    onChanged: vi.fn(() => () => { /* noop */ }),
  };

  async function settle(): Promise<void> {
    for (let pass = 0; pass < 4; pass++) {
      await fixture.whenStable();
      fixture.detectChanges();
    }
  }

  async function open(result: SpareTimeList): Promise<void> {
    ipc.list.mockResolvedValue({ success: true, data: result });
    fixture = TestBed.createComponent(PlanQueueSpareTimePanelComponent);
    fixture.detectChanges();
    await settle();
  }

  const el = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const text = (): string => el().textContent ?? '';
  const button = (selector: string): HTMLButtonElement => el().querySelector<HTMLButtonElement>(selector)!;
  const stateWords = (): string[] => Array.from(el().querySelectorAll('.pq-spare-state-text'), (node) => node.textContent?.trim() ?? '');
  const headings = (): string[] => Array.from(el().querySelectorAll('h3'), (node) => node.textContent?.trim() ?? '');
  const buttonWords = (): string[] => Array.from(el().querySelectorAll('button'), (node) => node.textContent?.trim() ?? '');

  beforeEach(() => {
    for (const mock of Object.values(ipc)) mock.mockReset();
    ipc.onChanged.mockImplementation(() => () => { /* noop */ });
    TestBed.configureTestingModule({
      imports: [PlanQueueSpareTimePanelComponent],
      providers: [{ provide: SpareTimeIpcService, useValue: ipc }, SpareTimeStore],
    });
  });

  afterEach(() => {
    document.body.querySelectorAll('[data-spare-test-run]').forEach((node) => node.remove());
  });

  describe('the waiting queue', () => {
    it('shows each ticket read-only with its place in the queue', async () => {
      await open(list({ waiting: [
        waiting(),
        waiting({ linearId: 'lin-2', identifier: 'ORC-9', title: 'Second', teamName: null, position: 2 }),
        waiting({ linearId: 'lin-3', identifier: 'COM-3', title: 'Third', position: 3 }),
      ] }));
      expect(headings()).toEqual(['Waiting']);
      const rows = Array.from(el().querySelectorAll('.pq-spare-summary'), (row) =>
        Array.from(row.children, (part) => part.textContent?.trim()));
      expect(rows).toEqual([
        ['COM-1', 'Look at the login page', 'Community Tech'],
        ['ORC-9', 'Second', 'Unknown team'],
        ['COM-3', 'Third', 'Community Tech'],
      ]);
      expect(stateWords()).toEqual(['Next in the queue', 'Number 2 in the queue', 'Number 3 in the queue']);
    });

    it('says why a ticket is not starting yet, and gives a plain line when Harness gave no reason', async () => {
      await open(list({ waiting: [
        waiting({ position: null, reason: 'This team does not allow Claude tickets.' }),
        waiting({ linearId: 'lin-2', identifier: 'COM-2', position: null, reason: null }),
        waiting({ linearId: 'lin-3', identifier: 'COM-3', position: 2, reason: 'Harness passed it over: the brief is too long.' }),
      ] }));
      expect(stateWords()).toEqual(['Not starting yet', 'Not starting yet', 'Number 2 in the queue']);
      const reasons = Array.from(el().querySelectorAll('.pq-spare-row .pq-spare-reason'), (node) => node.textContent?.trim());
      expect(reasons).toEqual([
        'This team does not allow Claude tickets.',
        'Harness cannot take it right now.',
        'Harness passed it over: the brief is too long.',
      ]);
    });

    it('says why nothing is starting and when the next start is expected', async () => {
      await open(list({
        waiting: [waiting()], startNote: 'Every account is in use.',
        nextStartAt: new Date(2099, 0, 3, 14, 0).getTime(),
      }));
      expect(el().querySelector('.pq-spare-start-note')?.textContent).toBe('Every account is in use.');
      expect(el().querySelector('.pq-spare-next-start')?.textContent).toMatch(/^Next start expected about \w+ 14:00\.$/);
    });

    it('leaves out the next start time once it has passed', async () => {
      await open(list({ waiting: [waiting()], nextStartAt: Date.now() - 60_000 }));
      expect(el().querySelector('.pq-spare-next-start')).toBeNull();
    });

    it('says which teams cannot be taken yet and why, and leaves the ready ones out', async () => {
      await open(list({ teams: [
        { teamName: 'ORC', ready: false, reasons: ['One other person is a member and is not on the list.'] },
        { teamName: 'COM', ready: true, reasons: [] },
        { teamName: 'ABC', ready: false, reasons: [] },
      ] }));
      const blocked = Array.from(el().querySelectorAll('.pq-spare-team-blocked'), (row) =>
        Array.from(row.children, (part) => part.textContent?.trim()));
      expect(blocked).toEqual([
        ['ORC', 'One other person is a member and is not on the list.'],
        ['ABC', 'Harness cannot take its tickets yet.'],
      ]);
    });

    it('says so in one line when nothing is waiting', async () => {
      await open(list());
      expect(el().querySelector('.pq-spare-empty')?.textContent).toBe('No approved tickets are waiting.');
      expect(el().querySelector('.pq-spare-rows')).toBeNull();
    });

    it('shows the queue as text only: no button but Refresh, no confirm, no Take back, no Read and confirm', async () => {
      await open(list({ waiting: [waiting(), waiting({ linearId: 'lin-2', identifier: 'COM-2', position: null, reason: 'No.' })] }));
      expect(buttonWords()).toEqual(['Refresh']);
      expect(el().querySelector('.pq-spare-confirm, .pq-spare-take-back, .pq-spare-read, .pq-spare-reading')).toBeNull();
      expect(text()).not.toMatch(/confirm|take back|read and/i);
    });
  });

  describe('running', () => {
    it('shows the account and a link to the run', async () => {
      await open(list({ running: [claim()] }));
      expect(headings()).toEqual(['Waiting', 'Running']);
      expect(stateWords()).toEqual(['Running on Work Claude']);
      expect(button('.pq-spare-show-run').getAttribute('aria-label')).toBe('Show run for COM-1');
    });

    it('says when the account is no longer listed', async () => {
      await open(list({ running: [claim({ account: { provider: 'claude', accountProfileId: 'gone', label: null } })] }));
      expect(stateWords()).toEqual(['Running on an account that is no longer listed']);
    });

    it('scrolls to the run under Runs and moves focus to it', async () => {
      const run = document.createElement('div');
      run.id = 'pq-run-run-1';
      run.tabIndex = -1;
      run.setAttribute('data-spare-test-run', '');
      const scrollIntoView = vi.fn();
      run.scrollIntoView = scrollIntoView;
      document.body.appendChild(run);
      await open(list({ running: [claim()] }));
      button('.pq-spare-show-run').click();
      await settle();
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(run);
      expect(el().querySelector('[role="alert"]')).toBeNull();
    });

    it('says so when the run is not in the Runs list', async () => {
      await open(list({ running: [claim()] }));
      button('.pq-spare-show-run').click();
      await settle();
      expect(el().querySelector('.pq-spare-row [role="alert"]')?.textContent).toBe('This run is not in the Runs list right now.');
    });
  });

  describe('Stop', () => {
    it('is on a running row only, and says what it does beside the button', async () => {
      await open(list({
        waiting: [waiting({ linearId: 'lin-w', identifier: 'COM-W' })],
        running: [claim({ linearId: 'lin-r', identifier: 'COM-R' })],
        landed: [claim({ claimId: 'c-l', linearId: 'lin-l', identifier: 'COM-L', finishedAt: 2 })],
        handedBack: [claim({ claimId: 'c-h', linearId: 'lin-h', identifier: 'COM-H', reason: 'It changed.', finishedAt: 2 })],
      }));
      const stops = el().querySelectorAll('.pq-spare-stop');
      expect(stops).toHaveLength(1);
      expect(stops[0].closest('li')?.querySelector('.pq-spare-identifier')?.textContent).toBe('COM-R');
      expect(stops[0].closest('li')?.textContent).toContain('Stops the run now and sets its work aside. The ticket goes back to Linear and needs approving again.');
    });

    it('sends exactly one call, the stop for that ticket', async () => {
      await open(list({ running: [claim({ linearId: 'lin-r' })] }));
      ipc.stop.mockResolvedValue({ success: true, data: { kind: 'stopping' } });
      button('.pq-spare-stop').click();
      await settle();
      expect(ipc.stop).toHaveBeenCalledTimes(1);
      expect(ipc.stop).toHaveBeenCalledWith('lin-r');
      expect(ipc.list).toHaveBeenCalledTimes(1); // the first read, not a second one
      expect(ipc.refresh).not.toHaveBeenCalled();
      expect(el().querySelector('.pq-spare-row [role="alert"]')).toBeNull();
    });

    it('does not send a second stop while the first is still going', async () => {
      await open(list({ running: [claim()] }));
      let release: (value: unknown) => void = () => { /* set below */ };
      ipc.stop.mockReturnValue(new Promise((resolveStop) => { release = resolveStop; }));
      button('.pq-spare-stop').click();
      await settle();
      expect(button('.pq-spare-stop').disabled).toBe(true);
      expect(button('.pq-spare-stop').textContent?.trim()).toBe('Stopping…');
      button('.pq-spare-stop').click();
      release({ success: true, data: { kind: 'stopping' } });
      await settle();
      expect(ipc.stop).toHaveBeenCalledTimes(1);
    });

    it('shows the reason when Harness refuses to stop', async () => {
      await open(list({ running: [claim()] }));
      ipc.stop.mockResolvedValue({ success: true, data: { kind: 'refused', reason: 'This ticket has already finished.' } });
      button('.pq-spare-stop').click();
      await settle();
      expect(el().querySelector('.pq-spare-row [role="alert"]')?.textContent).toBe('This ticket has already finished.');
    });
  });

  describe('landed and handed back', () => {
    it('shows a landed ticket with the account it used', async () => {
      await open(list({ landed: [claim({ finishedAt: 5 })] }));
      expect(headings()).toEqual(['Waiting', 'Landed']);
      expect(stateWords()).toEqual(['Landed']);
      expect(el().querySelector('.pq-spare-row[data-state="landed"] .pq-spare-reason')?.textContent).toBe('Used Work Claude.');
    });

    it('shows the reason on each handed-back ticket, and a plain line when none was recorded', async () => {
      await open(list({ handedBack: [
        claim({ claimId: 'c-1', identifier: 'COM-1', reason: 'This ticket changed while Harness was working on it.', finishedAt: 5 }),
        claim({ claimId: 'c-2', linearId: 'lin-2', identifier: 'COM-2', reason: null, finishedAt: 4 }),
      ] }));
      expect(headings()).toEqual(['Waiting', 'Handed back']);
      expect(stateWords()).toEqual(['Handed back', 'Handed back']);
      const reasons = Array.from(el().querySelectorAll('.pq-spare-handed-back-reason'), (node) => node.textContent?.trim());
      expect(reasons).toEqual(['This ticket changed while Harness was working on it.', 'No reason was recorded.']);
      expect(el().querySelectorAll('.pq-spare-stop, .pq-spare-show-run')).toHaveLength(0);
    });

    it('says on the ticket\'s row when Harness could not update it in Linear, and only there', async () => {
      await open(list({ handedBack: [
        claim({ claimId: 'c-1', identifier: 'COM-1', reason: 'Stopped.', linearWriteFailed: true, finishedAt: 5 }),
        claim({ claimId: 'c-2', linearId: 'lin-2', identifier: 'COM-2', reason: 'Stopped.', finishedAt: 4 }),
      ] }));
      const rows = Array.from(el().querySelectorAll('.pq-spare-row[data-state="handed-back"]'));
      expect(rows.map((row) => row.querySelector('.pq-spare-linear-write-failed')?.textContent?.trim() ?? null))
        .toEqual(['Harness could not update this ticket in Linear.', null]);
    });

    it('leaves out a section that has nothing in it', async () => {
      await open(list({ waiting: [waiting()] }));
      expect(headings()).toEqual(['Waiting']);
    });
  });

  describe('text from a ticket', () => {
    it('shows markup in a title and a reason as typed, with no element, link or image made from it', async () => {
      await open(list({
        waiting: [waiting({ title: HOSTILE, position: null, reason: HOSTILE })],
        running: [claim({ claimId: 'c-r', title: HOSTILE })],
        landed: [claim({ claimId: 'c-l', title: HOSTILE })],
        handedBack: [claim({ claimId: 'c-h', title: HOSTILE, reason: HOSTILE })],
        teams: [{ teamName: HOSTILE, ready: false, reasons: [HOSTILE] }],
        startNote: HOSTILE,
        note: HOSTILE,
      }));
      const titles = Array.from(el().querySelectorAll('.pq-spare-title'), (node) => node.textContent);
      expect(titles).toEqual([HOSTILE, HOSTILE, HOSTILE, HOSTILE]);
      expect(Array.from(el().querySelectorAll('.pq-spare-handed-back-reason'), (node) => node.textContent)).toEqual([HOSTILE]);
      expect(el().querySelector('.pq-spare-row[data-state="waiting"] .pq-spare-reason')?.textContent).toBe(HOSTILE);
      expect(el().querySelector('.pq-spare-team-name')?.textContent).toBe(HOSTILE);
      expect(el().querySelector('img, script, a, iframe')).toBeNull();
      expect((window as unknown as { hacked?: boolean }).hacked).toBeUndefined();
    });

    it('has no link anywhere on the section', async () => {
      await open(list({ waiting: [waiting()], running: [claim()], landed: [claim({ claimId: 'c-l' })], handedBack: [claim({ claimId: 'c-h', reason: 'x' })] }));
      expect(el().querySelector('a, [href], img')).toBeNull();
    });
  });

  describe('when Linear work is held or Linear cannot be read', () => {
    it.each([
      ['held', 'Linear work is paused. Resume it on the Setup tab.'],
      ['unreadable', 'Harness could not read Linear just now.'],
    ] as const)('shows the reason when the status is %s, and no queue, but still the claims', async (status, note) => {
      await open(list({ status, note, readAt: null, ageMs: null, running: [claim()] }));
      expect(el().querySelector('.pq-spare-note[role="status"]')?.textContent).toBe(note);
      expect(el().querySelector('.pq-spare-age')?.textContent).toBe('Not read from Linear.');
      expect(headings()).toEqual(['Running']);
      expect(el().querySelector('.pq-spare-empty')).toBeNull();
    });

    it('shows the reason when the read itself fails', async () => {
      ipc.list.mockResolvedValue({ success: false, error: { message: 'Linear is not connected yet.' } });
      fixture = TestBed.createComponent(PlanQueueSpareTimePanelComponent);
      fixture.detectChanges();
      await settle();
      expect(el().querySelector('[role="alert"]')?.textContent).toBe('Linear is not connected yet.');
    });
  });

  it('refreshes from Linear and says how old the list is', async () => {
    await open(list({ waiting: [waiting()], readAt: Date.now() - 5 * 60_000 }));
    expect(el().querySelector('.pq-spare-age')?.textContent).toBe('Read from Linear 5 minutes ago.');
    ipc.refresh.mockResolvedValue({ success: true, data: list({ waiting: [waiting()] }) });
    button('.pq-spare-refresh').click();
    await settle();
    expect(ipc.refresh).toHaveBeenCalledTimes(1);
    expect(el().querySelector('.pq-spare-age')?.textContent).toBe('Read from Linear just now.');
  });
});
