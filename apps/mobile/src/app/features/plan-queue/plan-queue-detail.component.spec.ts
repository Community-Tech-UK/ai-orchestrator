import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { Router } from '@angular/router';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GatewayClient } from '../../core/gateway-client.service';
import { HostStore } from '../../core/host-store';
import type { MobilePlanQueueItemDto, MobilePlanQueueRunDto } from '../../core/models';
import { PlanQueueDetailComponent } from './plan-queue-detail.component';
import { PlanQueueComponent } from './plan-queue.component';
import { PlanQueueStore } from './plan-queue.store';

const DETAIL = 'Not landed: this job would undo a change made directly on the base branch on 15 Nov ("Quota strip codes", 234b7e405) in title-bar-quota.component.ts.';

function item(overrides: Partial<MobilePlanQueueItemDto> = {}): MobilePlanQueueItemDto {
  return {
    id: 'item-1', runId: 'run-1', title: 'phase-e_plan.md', sourceRef: '/repo/docs/plans/phase-e_plan.md',
    state: 'parked', round: 2, question: null, answer: null, parkReason: 'undoes-direct-change', detail: DETAIL,
    verdict: 'PASS', workerInstanceId: null, updatedAt: 1, ...overrides,
  };
}

function runWith(items: MobilePlanQueueItemDto[]): MobilePlanQueueRunDto {
  return { id: 'run-1', kind: 'plans', status: 'running', workspaceCwd: '/repo', startedAt: 0, endedAt: null,
    workerProvider: null, workerModel: null, items };
}

function gateway(items: MobilePlanQueueItemDto[]) {
  return {
    online: signal(true),
    planQueueEvent: signal(0),
    planQueue: vi.fn().mockResolvedValue({ runs: [runWith(items)] }),
    planQueueDiffstat: vi.fn().mockResolvedValue({ diffstat: '' }),
    controlPlanQueue: vi.fn().mockResolvedValue({ ok: true }),
    choosePlanQueueDirectChange: vi.fn().mockResolvedValue({ ok: true }),
  };
}

let mounted: ComponentFixture<unknown> | null = null;

async function mount<T>(component: new (...args: never[]) => T, client: ReturnType<typeof gateway>, prepare?: (fixture: ComponentFixture<T>) => void): Promise<HTMLElement> {
  TestBed.configureTestingModule({
    imports: [component],
    providers: [
      { provide: GatewayClient, useValue: client },
      { provide: HostStore, useValue: { activeHost: signal({ id: 'host' }) } },
      { provide: Router, useValue: { navigate: vi.fn() } },
    ],
  });
  const fixture = TestBed.createComponent(component);
  mounted = fixture;
  prepare?.(fixture);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

function buttonsOf(element: HTMLElement): HTMLButtonElement[] {
  return [...element.querySelectorAll('button')].filter((button) => button.textContent?.trim() !== '');
}

afterEach(() => TestBed.resetTestingModule());

describe('plan queue job that would undo a direct change, on the phone', () => {
  it.each([
    ['Keep that change', 'keep-change'],
    ["Take the job's version", 'take-job-version'],
  ])('shows the change and both choices, and "%s" sends %s', async (label, choice) => {
    const client = gateway([item()]);
    const element = await mount(PlanQueueDetailComponent, client, (fixture) => fixture.componentRef.setInput('id', 'item-1'));
    expect(element.querySelector('h2')?.textContent).toBe('Choose which version to keep');
    expect(element.textContent).toContain(DETAIL);
    const choices = buttonsOf(element).map((button) => button.textContent!.trim());
    expect(choices).toEqual(['Keep that change', "Take the job's version"]);
    buttonsOf(element).find((button) => button.textContent!.trim() === label)!.click();
    await vi.waitFor(() => expect(client.choosePlanQueueDirectChange).toHaveBeenCalledWith('item-1', choice));
    expect(client.choosePlanQueueDirectChange).toHaveBeenCalledTimes(1);
  });

  it('says what each choice does next to it, and passes axe', async () => {
    const element = await mount(PlanQueueDetailComponent, gateway([item()]), (fixture) => fixture.componentRef.setInput('id', 'item-1'));
    const take = buttonsOf(element).find((button) => button.textContent!.includes('job'))!;
    expect(element.querySelector(`#${take.getAttribute('aria-describedby')}`)?.textContent).toContain('undoes that change');
    const results = await axe.run(element, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] },
      rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
    });
    expect(results.violations.map((violation) => violation.id)).toEqual([]);
  });

  it('shows progress on the chosen button while the choice is sent', async () => {
    const client = gateway([item()]);
    let finish: () => void = () => undefined;
    client.choosePlanQueueDirectChange.mockReturnValue(new Promise((resolve) => { finish = () => resolve({ ok: true }); }));
    const element = await mount(PlanQueueDetailComponent, client, (fixture) => fixture.componentRef.setInput('id', 'item-1'));
    const store = TestBed.inject(PlanQueueStore);
    buttonsOf(element).find((button) => button.textContent!.includes('job'))!.click();
    await vi.waitFor(() => expect(store.pending()).toBe(true));
    mounted!.detectChanges();
    expect(buttonsOf(element).map((button) => [button.textContent!.trim(), button.disabled]))
      .toEqual([['Keep that change', true], ["Taking the job's version…", true]]);
    finish();
    await vi.waitFor(() => expect(store.pending()).toBe(false));
    await mounted!.whenStable();
    mounted!.detectChanges();
    expect(buttonsOf(element).map((button) => button.textContent!.trim())).toEqual(['Keep that change', "Take the job's version"]);
  });

  it('offers no choice for a job set aside for any other reason', async () => {
    const client = gateway([item({ parkReason: 'round-limit', detail: 'Ran out of rounds.' })]);
    const element = await mount(PlanQueueDetailComponent, client, (fixture) => fixture.componentRef.setInput('id', 'item-1'));
    expect(element.textContent).not.toContain('Keep that change');
    expect(buttonsOf(element)).toEqual([]);
  });

  it('marks the job in the list as needing a choice', async () => {
    const element = await mount(PlanQueueComponent, gateway([item(), item({ id: 'item-2', title: 'other_plan.md', parkReason: 'round-limit' })]));
    const states = [...element.querySelectorAll('li button span:last-child')].map((span) => span.textContent!.replace(/\s+/g, ' ').trim());
    expect(states).toEqual(['parked · needs your choice', 'parked']);
  });
});

describe('queue controls', () => {
  it('resumes only the selected job and refreshes its state, with no repeat tap while waiting', async () => {
    const job = item({ parkReason: 'round-limit', canResume: true, detail: 'Ran out of rounds.' });
    const client = gateway([job]);
    const element = await mount(PlanQueueDetailComponent, client, fixture => fixture.componentRef.setInput('id', job.id));
    const [resume] = buttonsOf(element);
    expect(resume.textContent?.trim()).toBe('Resume job');
    client.planQueue.mockResolvedValue({ runs: [runWith([{ ...job, state: 'queued', canResume: false }])] });
    resume.click();
    mounted!.detectChanges();
    expect(resume.disabled).toBe(true);
    expect(resume.textContent).toContain('Resuming job');
    resume.click();
    expect(client.controlPlanQueue).toHaveBeenCalledExactlyOnceWith(job.id, 'resume-item');
    await vi.waitFor(() => expect(TestBed.inject(PlanQueueStore).pending()).toBe(false));
    mounted!.detectChanges();
    expect(buttonsOf(element)).toEqual([]);
    expect(element.textContent).toContain('queued');
  });

  it('disables job resume offline', async () => {
    const client = gateway([item({ parkReason: 'round-limit', canResume: true })]);
    const element = await mount(PlanQueueDetailComponent, client, fixture => fixture.componentRef.setInput('id', 'item-1'));
    client.online.set(false);
    mounted!.detectChanges();
    const [resume] = buttonsOf(element);
    expect(resume.disabled).toBe(true);
    resume.click();
    expect(client.controlPlanQueue).not.toHaveBeenCalled();
  });

  it('does not accept a cached cancel while disconnected, and re-enables controls after refresh', async () => {
    const client = gateway([]);
    const element = await mount(PlanQueueComponent, client);
    buttonsOf(element).find(button => button.textContent === 'Cancel')!.click();
    mounted!.detectChanges();
    client.online.set(false);
    mounted!.detectChanges();
    const cancel = buttonsOf(element).find(button => button.textContent === 'Cancel the run');
    expect(cancel?.disabled ?? true).toBe(true);
    expect(buttonsOf(element).find(button => button.textContent === 'Pause')!.disabled).toBe(true);
    client.online.set(true);
    mounted!.detectChanges(); await mounted!.whenStable(); mounted!.detectChanges();
    expect(buttonsOf(element).find(button => button.textContent === 'Pause')!.disabled).toBe(false);
  });

  it('disables direct-change choices offline', async () => {
    const client = gateway([item()]);
    const element = await mount(PlanQueueDetailComponent, client, fixture => fixture.componentRef.setInput('id', 'item-1'));
    client.online.set(false); mounted!.detectChanges();
    expect(buttonsOf(element).map(button => button.disabled)).toEqual([true, true]);
    buttonsOf(element)[0].click();
    expect(client.choosePlanQueueDirectChange).not.toHaveBeenCalled();
  });


  it.each([
    ['running', ['Pause', 'Cancel']], ['paused', ['Resume', 'Cancel']], ['cancelled', []], ['completed', []],
  ] as const)('only offers valid actions when %s', async (status, expected) => {
    const client = gateway([]);
    client.planQueue.mockResolvedValue({ runs: [{ ...runWith([]), status }] });
    const element = await mount(PlanQueueComponent, client);
    expect(buttonsOf(element).map(button => button.textContent)).toEqual(expected);
  });

  it('keeps a computer-only question visible without offering its choices', async () => {
    const question = { question: 'Accept ticket changes?', jamesOnly: true, options: [{ id: 'yes', label: 'Accept' }] };
    const element = await mount(PlanQueueDetailComponent, gateway([item({ state: 'needs-answer', question })]),
      fixture => fixture.componentRef.setInput('id', 'item-1'));
    expect(element.textContent).toContain(question.question);
    expect(element.textContent).toContain('Answer on the computer');
    expect(buttonsOf(element)).toHaveLength(0);
  });

  it('retries a failed refresh and removes stale owner jobs for a restricted profile', async () => {
    const snapshot = signal({ isOwner: true });
    const client = Object.assign(gateway([item()]), { snapshot });
    client.planQueue.mockRejectedValueOnce(new Error('Could not refresh'));
    const element = await mount(PlanQueueComponent, client);
    expect(element.querySelector('[role=alert]')?.textContent).toContain('Could not refresh');
    buttonsOf(element).find(button => button.textContent === 'Retry')!.click();
    await mounted!.whenStable(); mounted!.detectChanges();
    expect(element.textContent).toContain(item().title);
    snapshot.set({ isOwner: false });
    mounted!.detectChanges();
    expect(element.textContent).not.toContain(item().title);
    expect(client.planQueue).toHaveBeenCalledTimes(2);
  });
});
