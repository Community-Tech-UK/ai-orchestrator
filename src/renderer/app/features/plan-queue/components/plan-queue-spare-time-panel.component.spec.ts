import { ɵresolveComponentResources as resolveComponentResources } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SpareTimeList, SpareTimeTicketView } from '@contracts/schemas/spare-time';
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

function ticket(overrides: Partial<SpareTimeTicketView> = {}): SpareTimeTicketView {
  return {
    linearId: 'lin-1', identifier: 'COM-1', title: 'Look at the login page', address: 'https://linear.app/x/issue/COM-1',
    teamName: 'Community Tech', priority: 0, state: 'waiting', reason: null, attempts: 0, canRead: true,
    runningOn: null, startedAt: null, finishedAt: null, result: null,
    ...overrides,
  };
}

function list(tickets: SpareTimeTicketView[], overrides: Partial<SpareTimeList> = {}): SpareTimeList {
  return { status: 'listed', note: null, readAt: Date.now(), ageMs: 0, tickets, ...overrides };
}

describe('PlanQueueSpareTimePanelComponent', () => {
  let fixture: ComponentFixture<PlanQueueSpareTimePanelComponent>;
  const ipc = {
    list: vi.fn(), refresh: vi.fn(), show: vi.fn(), confirm: vi.fn(), unconfirm: vi.fn(), stop: vi.fn(),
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

  async function readFirst(shown: unknown = { kind: 'shown', token: 'tok-1', title: 'Look at the login page', brief: 'The brief text', expiresAt: Date.now() + 600_000 }): Promise<void> {
    ipc.show.mockResolvedValue({ success: true, data: shown });
    button('.pq-spare-read').click();
    await settle();
  }

  beforeEach(() => {
    for (const mock of Object.values(ipc)) mock.mockReset();
    ipc.onChanged.mockImplementation(() => () => { /* noop */ });
    TestBed.configureTestingModule({
      imports: [PlanQueueSpareTimePanelComponent],
      providers: [{ provide: SpareTimeIpcService, useValue: ipc }, SpareTimeStore],
    });
  });

  it.each([
    ['waiting', {}, 'Waiting for your OK'],
    ['cannot-confirm', { canRead: false, reason: 'This team does not allow Claude tickets.' }, 'This team does not allow Claude tickets.'],
    ['confirmed', { canRead: false }, 'Confirmed'],
    ['running', { canRead: false, runningOn: { provider: 'claude', accountProfileId: 'acc', label: 'Work Claude' } }, 'Running on Work Claude'],
    ['running', { canRead: false, runningOn: { provider: 'claude', accountProfileId: 'acc', label: null } }, 'Running on an account that is no longer listed'],
    ['done', { canRead: false, result: 'It works.' }, 'Done'],
    ['changed', {}, 'Changed since you confirmed it'],
    ['stopped', { canRead: false, attempts: 3, reason: 'It reached the five-hour limit.' }, 'Stopped after three tries: It reached the five-hour limit.'],
    ['removed', { canRead: false }, 'No longer on the Spare time list'],
  ] as const)('says the %s state in words', async (state, extra, words) => {
    await open(list([ticket({ state, ...extra })]));
    expect(stateWords()).toEqual([words]);
  });

  it('shows the identifier, title and team on each row', async () => {
    await open(list([ticket(), ticket({ linearId: 'lin-2', identifier: 'ORC-9', title: 'Second', teamName: null })]));
    const rows = Array.from(el().querySelectorAll('.pq-spare-summary'), (row) =>
      Array.from(row.children, (part) => part.textContent?.trim()));
    expect(rows).toEqual([['COM-1', 'Look at the login page', 'Community Tech'], ['ORC-9', 'Second', 'Unknown team']]);
  });

  it('offers Read and confirm only where the ticket can be read', async () => {
    await open(list([ticket(), ticket({ linearId: 'lin-2', identifier: 'ORC-9', state: 'cannot-confirm', canRead: false, reason: 'No.' })]));
    expect(el().querySelectorAll('.pq-spare-read').length).toBe(1);
    expect(button('.pq-spare-read').getAttribute('aria-label')).toBe('Read and confirm COM-1');
  });

  it('opens the brief as plain text, and Confirm sends the token it was shown with', async () => {
    await open(list([ticket()]));
    await readFirst();
    expect(ipc.show).toHaveBeenCalledWith('lin-1');
    expect(el().querySelector('.pq-spare-brief')?.textContent).toBe('The brief text');
    ipc.confirm.mockResolvedValue({ success: true, data: { kind: 'confirmed', linearId: 'lin-1' } });
    button('.pq-spare-confirm').click();
    await settle();
    expect(ipc.confirm).toHaveBeenCalledTimes(1);
    expect(ipc.confirm).toHaveBeenCalledWith('tok-1');
    expect(el().querySelector('.pq-spare-reading')).toBeNull();
  });

  it('puts the auto-approve line beside the Confirm button', async () => {
    await open(list([ticket()]));
    await readFirst();
    const row = el().querySelector('.pq-spare-confirm-row')!;
    expect(row.querySelector('.pq-spare-confirm')).not.toBeNull();
    expect(row.textContent).toContain('Harness will work on this with auto-approve on.');
  });

  it('keeps the brief closed until Read and confirm is pressed, and Close puts it away without confirming', async () => {
    await open(list([ticket()]));
    expect(el().querySelector('.pq-spare-reading')).toBeNull();
    expect(ipc.show).not.toHaveBeenCalled();
    await readFirst();
    button('.pq-spare-close').click();
    await settle();
    expect(el().querySelector('.pq-spare-reading')).toBeNull();
    expect(ipc.confirm).not.toHaveBeenCalled();
  });

  it('shows markup in a title, a brief and a result as typed, with no element, link or image made from it', async () => {
    await open(list([
      ticket({ title: HOSTILE }),
      ticket({ linearId: 'lin-2', identifier: 'COM-2', state: 'done', canRead: false, result: HOSTILE }),
    ]));
    await readFirst({ kind: 'shown', token: 'tok-1', title: HOSTILE, brief: HOSTILE, expiresAt: Date.now() + 600_000 });
    expect(el().querySelectorAll('.pq-spare-title')[0].textContent).toBe(HOSTILE);
    expect(el().querySelector('.pq-spare-brief')?.textContent).toBe(HOSTILE);
    expect(el().querySelector('.pq-spare-result .pq-spare-plain')?.textContent).toBe(HOSTILE);
    expect(el().querySelector('img, script, a, iframe')).toBeNull();
    expect((window as unknown as { hacked?: boolean }).hacked).toBeUndefined();
  });

  it('shows a done row\'s result as text, and no other row has one', async () => {
    await open(list([ticket(), ticket({ linearId: 'lin-2', identifier: 'COM-2', state: 'done', canRead: false, result: 'It works.\nAll good.' })]));
    const results = el().querySelectorAll('.pq-spare-result');
    expect(results.length).toBe(1);
    expect(results[0].querySelector('.pq-spare-plain')?.textContent).toBe('It works.\nAll good.');
  });

  it('says a ticket is too long, shows the text and offers no Confirm', async () => {
    await open(list([ticket()]));
    await readFirst({ kind: 'too-long', title: 'Long one', brief: 'lots of words', message: 'This ticket is too long to send. Shorten it in Linear.' });
    expect(text()).toContain('This ticket is too long to send. Shorten it in Linear.');
    expect(el().querySelector('.pq-spare-confirm')).toBeNull();
  });

  it('says why a ticket cannot be read and offers no Confirm', async () => {
    await open(list([ticket()]));
    await readFirst({ kind: 'refused', reason: 'This ticket is already running or finished.' });
    expect(el().querySelector('[role="alert"]')?.textContent).toContain('This ticket is already running or finished.');
    expect(el().querySelector('.pq-spare-confirm')).toBeNull();
  });

  it('shows why a confirmation was refused and takes the used token away', async () => {
    await open(list([ticket()]));
    await readFirst();
    ipc.confirm.mockResolvedValue({ success: true, data: { kind: 'refused', reason: 'The ticket changed. Read it again.' } });
    button('.pq-spare-confirm').click();
    await settle();
    expect(el().querySelector('.pq-spare-reading [role="alert"]')?.textContent).toContain('The ticket changed. Read it again.');
    expect(el().querySelector('.pq-spare-confirm')).toBeNull();
  });

  it('reads the second ticket in place of the first', async () => {
    await open(list([ticket(), ticket({ linearId: 'lin-2', identifier: 'COM-2', title: 'Second' })]));
    ipc.show.mockResolvedValue({ success: true, data: { kind: 'shown', token: 'tok-2', title: 'Second', brief: 'Second brief', expiresAt: 1 } });
    el().querySelectorAll<HTMLButtonElement>('.pq-spare-read')[0].click();
    el().querySelectorAll<HTMLButtonElement>('.pq-spare-read')[1].click();
    await settle();
    const readings = el().querySelectorAll('.pq-spare-reading');
    expect(readings.length).toBe(1);
    expect(readings[0].textContent).toContain('Second brief');
    expect(readings[0].closest('li')?.querySelector('.pq-spare-identifier')?.textContent).toBe('COM-2');
  });

  it('takes a confirmation back, and says why when it is refused', async () => {
    await open(list([ticket({ state: 'confirmed', canRead: false })]));
    ipc.unconfirm.mockResolvedValue({ success: true, data: { kind: 'refused', reason: 'This ticket is running now. Stop it first.' } });
    ipc.list.mockResolvedValue({ success: true, data: list([ticket({ state: 'running', canRead: false })]) });
    button('.pq-spare-take-back').click();
    await settle();
    expect(ipc.unconfirm).toHaveBeenCalledWith('lin-1');
    expect(text()).toContain('This ticket is running now. Stop it first.');
  });

  it('shows Take back only on a confirmed row and Stop only on a running one', async () => {
    await open(list([
      ticket({ state: 'confirmed', canRead: false }),
      ticket({ linearId: 'lin-2', identifier: 'COM-2', state: 'running', canRead: false, runningOn: { provider: 'codex', accountProfileId: 'a', label: 'Codex' } }),
      ticket({ linearId: 'lin-3', identifier: 'COM-3' }),
    ]));
    expect(el().querySelectorAll('.pq-spare-take-back').length).toBe(1);
    expect(el().querySelectorAll('.pq-spare-stop').length).toBe(1);
    expect(el().querySelector('.pq-spare-stop')?.closest('li')?.textContent).toContain('counts as one of the ticket');
  });

  it('stops a running ticket', async () => {
    await open(list([ticket({ state: 'running', canRead: false, runningOn: { provider: 'codex', accountProfileId: 'a', label: 'Codex' } })]));
    ipc.stop.mockResolvedValue({ success: true, data: { kind: 'stopping' } });
    button('.pq-spare-stop').click();
    await settle();
    expect(ipc.stop).toHaveBeenCalledWith('lin-1');
    expect(el().querySelector('.pq-spare-row [role="alert"]')).toBeNull();
  });

  it('refreshes from Linear and says how old the list is', async () => {
    await open(list([ticket()], { readAt: Date.now() - 5 * 60_000 }));
    expect(el().querySelector('.pq-spare-age')?.textContent).toBe('Read from Linear 5 minutes ago.');
    ipc.refresh.mockResolvedValue({ success: true, data: list([ticket()]) });
    button('.pq-spare-refresh').click();
    await settle();
    expect(ipc.refresh).toHaveBeenCalledTimes(1);
    expect(el().querySelector('.pq-spare-age')?.textContent).toBe('Read from Linear just now.');
  });

  it('says so in one line when there are no labelled tickets', async () => {
    await open(list([]));
    expect(el().querySelector('.pq-spare-empty')?.textContent).toBe('No tickets in your teams have the "Spare time" label.');
    expect(el().querySelector('.pq-spare-rows')).toBeNull();
  });

  it.each([
    ['no label', 'Linear has no label called "Spare time". Create one.'],
    ['more than one label', 'Linear has more than one label called "Spare time". Keep one.'],
  ])('says so in one line when there is %s', async (_name, note) => {
    await open(list([], { status: 'label-problem', note, readAt: null, ageMs: null }));
    expect(el().querySelector('.pq-spare-note')?.textContent).toBe(note);
    expect(el().querySelector('.pq-spare-empty')).toBeNull();
    expect(el().querySelector('.pq-spare-age')?.textContent).toBe('Not read from Linear.');
  });

  it('shows the reason when Linear cannot be read', async () => {
    ipc.list.mockResolvedValue({ success: false, error: { message: 'Linear is not connected yet.' } });
    fixture = TestBed.createComponent(PlanQueueSpareTimePanelComponent);
    fixture.detectChanges();
    await settle();
    expect(el().querySelector('[role="alert"]')?.textContent).toBe('Linear is not connected yet.');
  });
});
