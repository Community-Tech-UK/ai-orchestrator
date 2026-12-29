import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { filter } from 'rxjs';

import { SettingsStore } from '../../core/state/settings.store';
import { readStorage, writeStorage, type StorageField } from '../utils/typed-storage';
import { navigationHubs, surfaceIdOfUrl } from './navigation-hubs';

interface PageVisit { count: number; last: string }

interface PageVisitsState {
  /** Date of the first start with this service, which the four weeks count from. */
  since: string;
  pages: Record<string, PageVisit>;
  /** Pages moved under More, until they are opened again. */
  moved: string[];
  /** Set once the four-weeks list has been answered (or turned out empty), so it is never asked again. */
  listAnswered: boolean;
}

const UNUSED_AFTER_MS = 28 * 24 * 60 * 60 * 1000;
/** How often an open app looks at the clock again, so the end of the four weeks is noticed without a page visit. */
const CLOCK_CHECK_MS = 60 * 60 * 1000;
/** These two are never offered for moving: Settings is how everything else is changed and Work holds what needs you. */
const NEVER_MOVED: ReadonlySet<string> = new Set(['settings', 'workboard']);
/**
 * The key that visits to the sessions screen (route `''`) are counted under. It is not a menu page, and `unusedList()`
 * reads only menu pages, so it can never be offered or moved.
 */
export const SESSIONS_SCREEN_VISIT_ID = 'sessions';

function isDate(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}
function isVisit(value: unknown): value is PageVisit {
  if (typeof value !== 'object' || value === null) return false;
  const visit = value as Record<string, unknown>;
  return typeof visit['count'] === 'number' && Number.isSafeInteger(visit['count']) && visit['count'] >= 0
    && isDate(visit['last']);
}

const STORAGE: StorageField<PageVisitsState> = {
  key: 'page-visits:v1',
  version: 1,
  defaultValue: { since: '', pages: {}, moved: [], listAnswered: false },
  validate: (value): value is PageVisitsState => {
    if (typeof value !== 'object' || value === null) return false;
    const data = value as Record<string, unknown>;
    const pages = data['pages'];
    return (data['since'] === '' || isDate(data['since']))
      && typeof pages === 'object' && pages !== null && !Array.isArray(pages) && Object.values(pages).every(isVisit)
      && Array.isArray(data['moved']) && data['moved'].every((id) => typeof id === 'string')
      && typeof data['listAnswered'] === 'boolean';
  },
};

/**
 * A private count of how often each Control Center page and the sessions screen are opened. It lives in this
 * renderer's local storage, is never sent anywhere, and is used for one thing: after four weeks the menu offers once to
 * move pages nobody opened under More. The menu never rearranges itself otherwise.
 */
@Injectable({ providedIn: 'root' })
export class PageVisitsService {
  private readonly state = signal(readStorage(STORAGE));
  private readonly settings = inject(SettingsStore);
  /** Bumped by the hourly clock check; reading it is what makes the list notice that time has passed. */
  private readonly clockChecks = signal(0);
  /** Pages moved under More. */
  readonly moved = computed(() => this.state().moved);

  constructor() {
    if (!this.state().since) this.update({ ...this.state(), since: new Date().toISOString() });
    this.settleIfNothingToOffer();
    const clock = setInterval(() => {
      this.clockChecks.update((count) => count + 1);
      this.settleIfNothingToOffer();
    }, CLOCK_CHECK_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(clock));
    inject(Router).events
      .pipe(filter((event): event is NavigationEnd => event instanceof NavigationEnd), takeUntilDestroyed(inject(DestroyRef)))
      .subscribe((event) => {
        const id = surfaceIdOfUrl(event.urlAfterRedirects);
        if (id) {
          this.record(id);
          return;
        }
        const path = event.urlAfterRedirects.split(/[?#]/)[0];
        if (path === '/' || path === '') this.record(SESSIONS_SCREEN_VISIT_ID);
      });
  }

  /** Counts one visit. A moved page goes back to its old place the first time it is opened. */
  record(surfaceId: string): void {
    const state = this.state();
    const count = Object.hasOwn(state.pages, surfaceId) ? state.pages[surfaceId].count : 0;
    this.update({
      ...state,
      pages: { ...state.pages, [surfaceId]: { count: Math.min(Number.MAX_SAFE_INTEGER, count + 1), last: new Date().toISOString() } },
      moved: state.moved.filter((id) => id !== surfaceId),
    });
    this.settleIfNothingToOffer();
  }

  /**
   * The menu pages never opened, once four weeks have passed and the list is not yet answered; otherwise null (also
   * null when every menu page has been opened). The pages are the ones the menu shows, so Observations counts only
   * while observation memory is on.
   */
  unusedList(): string[] | null {
    this.clockChecks();
    const state = this.state();
    if (state.listAnswered || !this.pastFourWeeks()) return null;
    const unused = navigationHubs(this.settings.settings().observationMemoryEnabled, new Set(state.moved)).flatMap((hub) => hub.pages)
      .filter((page) => !NEVER_MOVED.has(page.id) && !(Object.hasOwn(state.pages, page.id) && state.pages[page.id].count > 0))
      .map((page) => page.id);
    return unused.length ? unused : null;
  }

  moveUnused(): void {
    const unused = this.unusedList();
    if (!unused) return;
    this.update({ ...this.state(), moved: unused, listAnswered: true });
  }

  leaveUnused(): void {
    this.update({ ...this.state(), listAnswered: true });
  }

  /**
   * Past four weeks with nothing to offer (every menu page opened), the list is settled for good. A computed value
   * must not write, so this runs at start, on each visit and on the hourly clock check.
   */
  private settleIfNothingToOffer(): void {
    if (this.pastFourWeeks() && !this.state().listAnswered && this.unusedList() === null) {
      this.update({ ...this.state(), listAnswered: true });
    }
  }

  private pastFourWeeks(): boolean {
    return Date.now() - Date.parse(this.state().since) >= UNUSED_AFTER_MS;
  }

  private update(next: PageVisitsState): void {
    this.state.set(next);
    writeStorage(STORAGE, next);
  }
}
