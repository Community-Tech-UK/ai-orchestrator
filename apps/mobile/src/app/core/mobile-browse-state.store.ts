import { Injectable, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { HostStore } from './host-store';
import type { MobileRecentDirDto } from './models';

export type MobileBrowseRoute = '/projects' | '/history' | '/inbox';
export interface MobileBrowseState {
  query: string;
  filter: 'all' | 'active' | 'attention';
  mode: 'project' | 'chronological';
  expandedKeys: string[] | null;
  knownProjects?: string[];
  showAllKeys: string[];
  scrollTop: number;
  /** The host's folders when the list was last open, so returning shows projects in order at once. */
  recentDirs?: MobileRecentDirDto[];
}

function emptyState(): MobileBrowseState {
  return { query: '', filter: 'all', mode: 'project', expandedKeys: null, showAllKeys: [], scrollTop: 0 };
}

/** Only allow known browse destinations from the same paired host. */
export function safeBrowseReturnRoute(
  state: unknown,
  hostId: string | null,
  fallback: MobileBrowseRoute = '/projects',
): MobileBrowseRoute {
  if (!hostId || !state || typeof state !== 'object') return fallback;
  const origin = (state as Record<string, unknown>)['mobileBrowseOrigin'];
  if (!origin || typeof origin !== 'object') return fallback;
  const value = origin as Record<string, unknown>;
  return value['hostId'] === hostId && (value['route'] === '/projects' || value['route'] === '/history' || value['route'] === '/inbox')
    ? value['route'] : fallback;
}

/** In-memory browse preferences; no paths, model selections or draft text cross hosts. */
@Injectable({ providedIn: 'root' })
export class MobileBrowseStateStore {
  private readonly hosts = inject(HostStore);
  private readonly router = inject(Router);
  private focusTarget?: { host: string; route: MobileBrowseRoute; key: string };

  rememberFocus(route: MobileBrowseRoute, key: string): void {
    const host = this.hosts.activeHost()?.id;
    if (host) this.focusTarget = { host, route, key };
  }

  restoreFocus(route: MobileBrowseRoute): void {
    const target = this.focusTarget;
    this.focusTarget = undefined;
    if (!target || target.host !== this.hosts.activeHost()?.id || target.route !== route) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    const buttons = document.querySelectorAll<HTMLButtonElement>('button[data-browse-key]');
    [...buttons].find(button => button.dataset['browseKey'] === target.key)?.focus({ preventScroll: true });
  }

  private readonly branches = signal(new Map<string, boolean>());

  helperExpansion(key: string): boolean | undefined {
    return this.branches().get(JSON.stringify([this.hosts.activeHost()?.id, key]));
  }

  setHelperExpansion(key: string, expanded: boolean): void {
    const host = this.hosts.activeHost();
    if (host) this.branches.update(current => new Map(current).set(JSON.stringify([host.id, key]), expanded));
  }

  // A link between sessions pushes a history entry. Angular can reuse the
  // same component, so consult the current entry for the button and its label.
  private fromRelatedSession(): boolean {
    const state = window.history.state;
    const host = this.hosts.activeHost()?.id;
    return !!host && state?.mobilePreviousHost === host && state.mobileBrowseOrigin?.hostId === host
      && state.mobileBrowseOrigin.route === this.returnRoute(state) && window.history.length > 1;
  }

  backLabel(route: MobileBrowseRoute): string {
    if (this.fromRelatedSession()) return 'Back';
    return route === '/inbox' ? 'Back to inbox' : route === '/history' ? 'Back to history' : 'Back to projects';
  }

  goBack(origin: unknown, fallback: MobileBrowseRoute = '/projects'): void {
    if (this.fromRelatedSession()) {
      window.history.back();
      return;
    }
    const state = window.history.state;
    void this.router.navigate([this.returnRoute(state?.mobileBrowseOrigin ? state : origin, fallback)]);
  }

  private readonly states = new Map<string, MobileBrowseState>();

  read(route: MobileBrowseRoute, hostId = this.hosts.activeHost()?.id ?? null): MobileBrowseState {
    const state = hostId ? this.states.get(JSON.stringify([hostId, route])) : undefined;
    return state ? { ...state, knownProjects: state.knownProjects?.slice(), expandedKeys: state.expandedKeys?.slice() ?? null, showAllKeys: state.showAllKeys.slice() } : emptyState();
  }

  save(route: MobileBrowseRoute, state: MobileBrowseState, hostId = this.hosts.activeHost()?.id ?? null): void {
    if (!hostId) return;
    this.states.set(JSON.stringify([hostId, route]), {
      ...state,
      knownProjects: state.knownProjects?.slice(),
      expandedKeys: state.expandedKeys?.slice() ?? null,
      showAllKeys: state.showAllKeys.slice(),
      scrollTop: Number.isFinite(state.scrollTop) ? Math.max(0, state.scrollTop) : 0,
    });
  }

  navigationState(route: MobileBrowseRoute): { mobileBrowseOrigin: { hostId: string | null; route: MobileBrowseRoute } } {
    return { mobileBrowseOrigin: { hostId: this.hosts.activeHost()?.id ?? null, route } };
  }

  returnRoute(state: unknown, fallback: MobileBrowseRoute = '/projects'): MobileBrowseRoute {
    const hasOrigin = state && typeof state === 'object' && 'mobileBrowseOrigin' in state;
    return safeBrowseReturnRoute(state, this.hosts.activeHost()?.id ?? null, hasOrigin ? '/projects' : fallback);
  }
}
