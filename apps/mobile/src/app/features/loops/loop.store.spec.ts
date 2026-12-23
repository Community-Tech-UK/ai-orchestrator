import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GatewayClient } from '../../core/gateway-client.service';
import { HostStore } from '../../core/host-store';
import type { MobileLoopDetailDto, MobileLoopRunDto } from '../../core/models';
import { PlanQueueStore } from '../plan-queue/plan-queue.store';
import { LoopDetailComponent } from './loop-detail.component';
import { LoopStore } from './loop.store';

const run = { id: 'loop', status: 'running', iteration: 1 } as unknown as MobileLoopRunDto;
const detail = { run, outstanding: [] } as unknown as MobileLoopDetailDto;

function setup() {
  const activeHost = signal({ id: 'a', name: 'Host A' });
  const gateway = {
    online: signal(true),
    loopEvent: signal(0),
    planQueueEvent: signal(0),
    loops: vi.fn().mockImplementation(async () => [{ ...run }]),
    loop: vi.fn().mockResolvedValue(detail),
    planQueue: vi.fn().mockImplementation(async () => ({ runs: [{ id: 'run', kind: 'plans', status: 'running', items: [] }] })),
  };
  TestBed.configureTestingModule({ providers: [
    { provide: HostStore, useValue: { activeHost } },
    { provide: GatewayClient, useValue: gateway },
  ] });
  return Object.assign(gateway, { activeHost });
}

function deferred<T>() {
  let resolve!: (value: T) => void; let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

/** Let the refresh effect run, its fetch settle and any effect it re-triggered run again. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) { TestBed.tick(); await new Promise(resolve => setTimeout(resolve, 0)); }
}

afterEach(() => TestBed.resetTestingModule());

describe('phone list stores refresh once per trigger (LT-1297)', () => {
  it('LoopStore does not refetch because its own list changed', async () => {
    const gateway = setup(); const store = TestBed.inject(LoopStore);
    await settle();
    expect(store.runs()).toHaveLength(1);
    expect(gateway.loops).toHaveBeenCalledTimes(1);
    gateway.loopEvent.set(1); await settle();
    expect(gateway.loops).toHaveBeenCalledTimes(2);
  });

  it('PlanQueueStore does not refetch because its own list changed', async () => {
    const gateway = setup(); const store = TestBed.inject(PlanQueueStore);
    await settle();
    expect(store.runs()).toHaveLength(1);
    expect(gateway.planQueue).toHaveBeenCalledTimes(1);
    gateway.planQueueEvent.set(1); await settle();
    expect(gateway.planQueue).toHaveBeenCalledTimes(2);
  });

  it('a loop event during an open does not leave the loop page loading forever', async () => {
    const gateway = setup(); const store = TestBed.inject(LoopStore);
    await settle();
    let release!: (value: MobileLoopDetailDto) => void;
    gateway.loop.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const opening = store.open('loop');
    gateway.loopEvent.set(1); await settle();
    release(detail); await opening;
    expect(store.detail()).toEqual(detail);
  });

  it('the newest open wins when an older one answers last', async () => {
    const gateway = setup(); const store = TestBed.inject(LoopStore);
    await settle();
    const first = deferred<MobileLoopDetailDto>();
    const second = { ...detail, run: { ...run, id: 'other' } } as MobileLoopDetailDto;
    gateway.loop.mockImplementationOnce(() => first.promise).mockResolvedValueOnce(second);
    const opening = store.open('loop'); await store.open('other');
    first.resolve(detail); await opening;
    expect(store.detail()).toEqual(second);
  });

  it('an open answered after a host switch shows neither its loop nor its error', async () => {
    const gateway = setup(); const store = TestBed.inject(LoopStore);
    await settle();
    const ok = deferred<MobileLoopDetailDto>();
    gateway.loop.mockImplementationOnce(() => ok.promise);
    const opening = store.open('loop');
    gateway.activeHost.set({ id: 'b', name: 'Host B' });
    ok.resolve(detail); await opening;
    expect(store.detail()).toBeNull();
    const failing = deferred<MobileLoopDetailDto>();
    gateway.loop.mockImplementationOnce(() => failing.promise);
    const failed = store.open('loop');
    gateway.activeHost.set({ id: 'a', name: 'Host A' });
    failing.reject(new Error('The active host changed.')); await failed;
    expect(store.error()).toBeNull();
  });

  it('a refused Stop keeps its reason after the page reloads', async () => {
    const gateway = Object.assign(setup(), { controlLoop: vi.fn().mockResolvedValue({ ok: false, error: 'Loop already finished' }) });
    const store = TestBed.inject(LoopStore);
    await settle(); await store.open('loop');
    expect(await store.control('loop', 'stop')).toBe(false);
    expect(gateway.loop).toHaveBeenCalledTimes(2);
    expect(store.error()).toBe('Loop already finished');
  });
});

describe('loop page when the loop cannot be loaded', () => {
  it('shows the error instead of loading for ever', () => {
    const loops = { detail: signal(null), error: signal('Loop not found'), pendingId: signal(null), open: vi.fn(), control: vi.fn() };
    TestBed.configureTestingModule({ providers: [{ provide: LoopStore, useValue: loops }, { provide: Router, useValue: { navigate: vi.fn() } }] });
    const fixture = TestBed.createComponent(LoopDetailComponent); fixture.componentRef.setInput('id', 'loop'); fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('[role=alert]')?.textContent).toContain('Loop not found');
    expect(element.textContent).not.toContain('Loading loop');
  });
});

describe('loop controls', () => {
  it('keeps a cached loop readable and disables its controls offline', async () => {
    const gateway = setup();
    const fixture = TestBed.createComponent(LoopDetailComponent);
    fixture.componentRef.setInput('id', 'loop');
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    gateway.online.set(false); fixture.detectChanges();
    const buttons = fixture.nativeElement.querySelectorAll('.actions button') as NodeListOf<HTMLButtonElement>;
    expect([...buttons].map(button => button.disabled)).toEqual([true, true]);
    gateway.online.set(true); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect([...buttons].map(button => button.disabled)).toEqual([false, false]);
  });

  it.each([
    ['running', null, ['Pause', 'Stop']], ['paused', null, ['Resume', 'Stop']],
    ['provider-limit', null, ['Resume', 'Stop']], ['provider-limit', 1, []], ['completed', 1, []],
  ] as const)('applies the controls for %s with end time %s', async (status, endedAt, expected) => {
    const gateway = setup();
    gateway.loop.mockResolvedValue({ ...detail, run: { ...run, status, endedAt } });
    const fixture = TestBed.createComponent(LoopDetailComponent);
    fixture.componentRef.setInput('id', 'loop');
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    const buttons = (fixture.nativeElement as HTMLElement).querySelectorAll('.actions button');
    expect([...buttons].map(button => button.textContent)).toEqual(expected);
  });
});
