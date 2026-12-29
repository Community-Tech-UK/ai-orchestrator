import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NavigationEnd, Router } from '@angular/router';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SettingsStore } from '../../core/state/settings.store';
import { navigationHubs } from './navigation-hubs';
import { PageVisitsService, SESSIONS_SCREEN_VISIT_ID } from './page-visits.service';

const DAY = 24 * 60 * 60 * 1000;
const START = new Date('2026-12-09T10:00:00.000Z');

describe('PageVisitsService', () => {
  const events = new Subject<unknown>();

  /** A fresh service, as after an app start (the service reads local storage once, when it is created). */
  const observationMemoryEnabled = signal(false);
  function start(): PageVisitsService {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: Router, useValue: { events } },
        { provide: SettingsStore, useValue: { settings: () => ({ observationMemoryEnabled: observationMemoryEnabled() }) } },
      ],
    });
    return TestBed.inject(PageVisitsService);
  }
  const menuPageIds = () => navigationHubs(observationMemoryEnabled()).flatMap((hub) => hub.pages.map((page) => page.id));
  const openEverythingExcept = (service: PageVisitsService, unopened: readonly string[]) => {
    for (const id of menuPageIds()) if (!unopened.includes(id)) service.record(id);
  };

  beforeEach(() => {
    localStorage.clear();
    observationMemoryEnabled.set(false);
    vi.useFakeTimers();
    vi.setSystemTime(START);
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
  });

  it('counts each visit and stamps when the page was last opened', () => {
    const service = start();
    service.record('cost');
    vi.setSystemTime(new Date(START.getTime() + DAY));
    service.record('cost');
    service.record('logs');

    const stored = JSON.parse(localStorage.getItem('page-visits:v1') ?? '{}') as { value: { pages: Record<string, { count: number; last: string }> } };
    expect(stored.value.pages['cost']).toEqual({ count: 2, last: new Date(START.getTime() + DAY).toISOString() });
    expect(stored.value.pages['logs'].count).toBe(1);
  });

  it('records a visit from every navigation, by the page the address opens', () => {
    const service = start();
    const visit = (url: string) => events.next(new NavigationEnd(1, url, url));
    visit('/memory/stats?tab=1');
    visit('/memory/stats');
    visit('/nowhere');
    visit('/campaigns');

    const stored = JSON.parse(localStorage.getItem('page-visits:v1') ?? '{}') as { value: { pages: Record<string, { count: number }> } };
    expect(Object.fromEntries(Object.entries(stored.value.pages).map(([id, visit]) => [id, visit.count])))
      .toEqual({ 'memory-stats': 2, campaigns: 1 });
    expect(service.moved()).toEqual([]);
  });

  it('counts a visit to the sessions screen, with or without a query or fragment', () => {
    start();
    const visit = (url: string) => events.next(new NavigationEnd(1, url, url));
    visit('/');
    visit('/?x=1');
    visit('/#top');
    visit('');

    const stored = JSON.parse(localStorage.getItem('page-visits:v1') ?? '{}') as { value: { pages: Record<string, { count: number }> } };
    expect(SESSIONS_SCREEN_VISIT_ID).toBe('sessions');
    expect(Object.keys(stored.value.pages)).toEqual(['sessions']);
    expect(stored.value.pages['sessions'].count).toBe(4);
  });

  it('never offers or moves the sessions screen', () => {
    const service = start();
    openEverythingExcept(service, ['logs']);
    vi.setSystemTime(new Date(START.getTime() + 28 * DAY));
    expect(service.unusedList()).toEqual(['logs']);

    service.moveUnused();

    expect(service.moved()).toEqual(['logs']);
  });

  it('offers the list on the first start to a count stored 29 days ago, before the wait was four weeks', () => {
    localStorage.setItem('page-visits:v1', JSON.stringify({
      __v: 1,
      value: {
        since: new Date(START.getTime() - 29 * DAY).toISOString(),
        pages: { cost: { count: 3, last: START.toISOString() } },
        moved: [],
        listAnswered: false,
      },
    }));

    const list = start().unusedList();

    expect(list).toContain('logs');
    expect(list).not.toContain('cost');
  });

  it('keeps the counts across a restart', () => {
    start().record('cost');
    start().record('cost');

    const stored = JSON.parse(localStorage.getItem('page-visits:v1') ?? '{}') as { value: { pages: Record<string, { count: number }> } };
    expect(stored.value.pages['cost'].count).toBe(2);
  });

  it('offers no list before four weeks, at 27 days', () => {
    const service = start();
    vi.setSystemTime(new Date(START.getTime() + 27 * DAY));

    expect(service.unusedList()).toBeNull();
  });

  it('after 28 days lists only unopened menu pages, never Settings or Work', () => {
    const service = start();
    service.record('cost');
    service.record('campaigns');
    vi.setSystemTime(new Date(START.getTime() + 28 * DAY));

    const list = service.unusedList();
    expect(list).not.toBeNull();
    expect(list).not.toContain('cost');
    expect(list).not.toContain('settings');
    expect(list).not.toContain('workboard');
    // Hidden pages and pages behind a setting are not in the menu, so they are not offered.
    expect(list).not.toContain('campaigns');
    expect(list).not.toContain('workflows');
    expect(list).not.toContain('observations');
    expect(list).toContain('logs');
    expect(list).toEqual(menuPageIds().filter((id) => !['cost', 'settings', 'workboard'].includes(id)));
  });

  it('offers an unopened Observations page only while observation memory is on', () => {
    observationMemoryEnabled.set(true);
    const service = start();
    openEverythingExcept(service, ['observations']);
    vi.setSystemTime(new Date(START.getTime() + 28 * DAY));

    expect(service.unusedList()).toEqual(['observations']);
    observationMemoryEnabled.set(false);
    expect(service.unusedList()).toBeNull();
  });

  it('shows the list to an app left open across the 28th day, with no visit in between', () => {
    const service = start();
    openEverythingExcept(service, ['logs']);
    const list = TestBed.runInInjectionContext(() => computed(() => service.unusedList()));
    expect(list()).toBeNull();

    vi.advanceTimersByTime(29 * DAY);

    expect(list()).toEqual(['logs']);
  });

  it('settles an empty list by itself when the app stays open past 28 days', () => {
    const service = start();
    openEverythingExcept(service, []);

    vi.advanceTimersByTime(29 * DAY);

    const stored = JSON.parse(localStorage.getItem('page-visits:v1') ?? '{}') as { value: { listAnswered: boolean } };
    expect(stored.value.listAnswered).toBe(true);
    expect(service.unusedList()).toBeNull();
  });

  it('settles at start, without a list, when every menu page has been opened', () => {
    const service = start();
    openEverythingExcept(service, []);
    vi.setSystemTime(new Date(START.getTime() + 29 * DAY));

    expect(service.unusedList()).toBeNull();
    const restarted = start();
    expect(restarted.unusedList()).toBeNull();
    const stored = JSON.parse(localStorage.getItem('page-visits:v1') ?? '{}') as { value: { listAnswered: boolean } };
    expect(stored.value.listAnswered).toBe(true);
  });

  it('settles an empty list on the next visit when the app stays open past 28 days', () => {
    const service = start();
    openEverythingExcept(service, []);
    vi.setSystemTime(new Date(START.getTime() + 29 * DAY));
    service.record('cost');

    const stored = JSON.parse(localStorage.getItem('page-visits:v1') ?? '{}') as { value: { listAnswered: boolean } };
    expect(stored.value.listAnswered).toBe(true);
  });

  it('moveUnused moves the listed pages and settles the list for good', () => {
    const service = start();
    openEverythingExcept(service, ['logs', 'replay']);
    vi.setSystemTime(new Date(START.getTime() + 28 * DAY));
    expect(service.unusedList()).toEqual(['logs', 'replay']);

    service.moveUnused();

    expect(service.moved()).toEqual(['logs', 'replay']);
    expect(service.unusedList()).toBeNull();
    expect(start().unusedList()).toBeNull();
    expect(start().moved()).toEqual(['logs', 'replay']);
  });

  it('leaveUnused moves nothing and settles the list for good', () => {
    const service = start();
    openEverythingExcept(service, ['logs']);
    vi.setSystemTime(new Date(START.getTime() + 28 * DAY));

    service.leaveUnused();

    expect(service.moved()).toEqual([]);
    expect(service.unusedList()).toBeNull();
    vi.setSystemTime(new Date(START.getTime() + 400 * DAY));
    expect(start().unusedList()).toBeNull();
  });

  it('puts a moved page back the first time it is opened', () => {
    const service = start();
    openEverythingExcept(service, ['logs', 'replay']);
    vi.setSystemTime(new Date(START.getTime() + 28 * DAY));
    service.moveUnused();

    events.next(new NavigationEnd(1, '/logs', '/logs'));

    expect(service.moved()).toEqual(['replay']);
  });

  it('falls back to an empty state when the stored value is corrupt', () => {
    for (const bad of ['not json', JSON.stringify({ __v: 1, value: { since: 5 } }), JSON.stringify({ __v: 2, value: {} }),
      JSON.stringify({ __v: 1, value: { since: '', pages: { cost: { count: -1, last: 'x' } }, moved: [], listAnswered: false } })]) {
      localStorage.setItem('page-visits:v1', bad);
      const service = start();
      expect(service.moved()).toEqual([]);
      expect(service.unusedList()).toBeNull();
    }
    expect(JSON.parse(localStorage.getItem('page-visits:v1') ?? '{}')).toMatchObject({ __v: 1, value: { pages: {}, listAnswered: false } });
  });
});
