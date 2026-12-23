import { NO_ERRORS_SCHEMA, signal, ɵresolveComponentResources as resolveComponentResources } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GatewayClient } from '../../core/gateway-client.service';
import { HostStore } from '../../core/host-store';
import { MobileBrowseStateStore } from '../../core/mobile-browse-state.store';
import type { MobileHistorySessionDto, MobileRecentDirDto, MobileSnapshot } from '../../core/models';
import { ProjectsComponent } from './projects.component';
import { NeedsYouStore } from '../inbox/needs-you.store';

await resolveComponentResources(() => Promise.resolve(''));

const snapshot: MobileSnapshot = {
  hostName: 'Example host', serverTime: 1, projects: [], prompts: [],
  pause: { isPaused: false, reasons: [], pausedAt: null, lastChange: 0 },
  instances: [{ id: 'session-a', displayName: 'A long session title that should remain readable on a narrow phone', status: 'busy', provider: 'codex', workingDirectory: '/work/example', projectName: 'example', createdAt: 1, lastActivity: 1, pendingApprovalCount: 0, hasUnreadCompletion: false }],
};

/** `recentDirs` is what an earlier visit left behind; null is a first visit, which waits for the host. */
function setup(savedScrollTop = 0, recentDirs: MobileRecentDirDto[] | null = []) {
  const activeHost = signal({ id: 'host-a', name: 'Example host' });
  const gateway = { historyState: signal({ status: 'loaded', error: null }), loadHistory: vi.fn(), dataHostId: () => activeHost().id, snapshot: signal(snapshot), state: signal('connected'), online: signal(true), historySessions: signal<MobileHistorySessionDto[]>([]), pause: signal(snapshot.pause), recentDirs: vi.fn().mockResolvedValue([]), setPause: vi.fn().mockResolvedValue(undefined) };
  const needsYou = { items: signal([{ key: 'host-a:request-a' }]) };
  const navigate = vi.fn();
  TestBed.configureTestingModule({ imports: [ProjectsComponent], providers: [
    { provide: HostStore, useValue: { activeHost } }, { provide: GatewayClient, useValue: gateway },
    { provide: Router, useValue: { navigate } }, { provide: NeedsYouStore, useValue: needsYou },
  ] });
  TestBed.overrideComponent(ProjectsComponent, { set: { imports: [], schemas: [NO_ERRORS_SCHEMA], styleUrls: [], styles: [] } });
  const browse = TestBed.inject(MobileBrowseStateStore);
  browse.save('/projects', { ...browse.read('/projects'), scrollTop: savedScrollTop, recentDirs: recentDirs ?? undefined });
  const fixture = TestBed.createComponent(ProjectsComponent);
  return { fixture, activeHost, gateway, needsYou, navigate, browse: TestBed.inject(MobileBrowseStateStore) };
}

beforeEach(() => { vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined); });
afterEach(() => vi.restoreAllMocks());

describe('Projects browse behavior', () => {
  it('opens the cross-host inbox and records a safe browse origin when opening sessions', async () => {
    const { fixture, navigate } = setup();
    fixture.detectChanges(); await fixture.whenStable();
    fixture.nativeElement.querySelector('.projects-needs-you').click();
    expect(navigate).toHaveBeenCalledWith(['/inbox']);
    fixture.nativeElement.querySelector('app-mobile-session-row').dispatchEvent(new Event('activate'));
    expect(navigate).toHaveBeenCalledWith(['/projects', '/work/example', 'sessions', 'session-a'], { state: { mobileBrowseOrigin: { hostId: 'host-a', route: '/projects' } } });
  });

  it('binds the project folder preset to its originating host', async () => {
    const { fixture, navigate } = setup();
    fixture.detectChanges(); await fixture.whenStable();
    fixture.nativeElement.querySelector('.project-compose').click();
    expect(navigate).toHaveBeenCalledWith(['/new-session'], {
      queryParams: { dir: '/work/example' },
      state: { mobileBrowseOrigin: { hostId: 'host-a', route: '/projects' }, mobileNewSessionPreset: { hostId: 'host-a', directory: '/work/example' } },
    });
  });

  it('restores query and disclosure after returning and keeps the next host clean', async () => {
    const { fixture, activeHost, browse } = setup();
    fixture.detectChanges(); await fixture.whenStable();
    const input: HTMLInputElement = fixture.nativeElement.querySelector('input[type=search]');
    fixture.nativeElement.querySelector('.project-disclosure').click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.project-disclosure').getAttribute('aria-expanded')).toBe('false');
    input.value = 'long session'; input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.project-disclosure').getAttribute('aria-expanded')).toBe('true');
    activeHost.set({ id: 'host-b', name: 'Other host' });
    fixture.detectChanges(); await fixture.whenStable();
    expect(input.value).toBe('');
    expect(browse.read('/projects', 'host-a')).toMatchObject({ query: 'long session', expandedKeys: [] });
    activeHost.set({ id: 'host-a', name: 'Example host' });
    fixture.detectChanges(); await fixture.whenStable();
    expect(input.value).toBe('long session');
    expect(fixture.nativeElement.querySelector('.project-disclosure').getAttribute('aria-expanded')).toBe('true');
    input.value = ''; input.dispatchEvent(new Event('input')); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.project-disclosure').getAttribute('aria-expanded')).toBe('false');
  });

  it('restores saved results and scroll after the browse component is recreated', async () => {
    const geometry = scrollGeometry(1000);
    const { fixture, browse } = setup();
    fixture.detectChanges(); await fixture.whenStable();
    const search: HTMLInputElement = fixture.nativeElement.querySelector('input[type=search]');
    search.value = 'long session'; search.dispatchEvent(new Event('input'));
    geometry.userScroll(740);
    fixture.destroy();
    expect(browse.read('/projects').scrollTop).toBe(740);
    const returned = TestBed.createComponent(ProjectsComponent);
    returned.detectChanges(); await returned.whenStable();
    expect(returned.nativeElement.querySelector('input[type=search]').value).toBe('long session');
    expect(window.scrollTo).toHaveBeenLastCalledWith({ top: 740, behavior: 'instant' });
  });

  it('opens a late parent in a new project without resetting another project', async () => {
    const { fixture, gateway } = setup();
    const child = { ...snapshot.instances[0], parentId: 'late' };
    gateway.snapshot.set({ ...snapshot, instances: [child] });
    fixture.detectChanges(); await fixture.whenStable();
    fixture.nativeElement.querySelector('.project-disclosure').click();
    fixture.detectChanges();
    gateway.snapshot.set({ ...snapshot, instances: [child,
      { ...child, id: 'late', parentId: undefined, projectName: 'parent', workingDirectory: '/parent' }] });
    fixture.detectChanges(); await fixture.whenStable();
    const buttons: HTMLButtonElement[] = [...fixture.nativeElement.querySelectorAll('.project-disclosure')];
    expect(buttons.map(button => button.getAttribute('aria-expanded'))).toEqual(['false', 'true']);
    expect(fixture.nativeElement.querySelectorAll('app-session-helpers')).toHaveLength(1);
  });

  it('collapses every project, then expands them all, from one button that hides while searching', async () => {
    const { fixture, gateway, browse } = setup();
    gateway.snapshot.set({ ...snapshot, instances: [
      ...snapshot.instances,
      { ...snapshot.instances[0], id: 'session-b', workingDirectory: '/work/other', projectName: 'other' },
    ] });
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    const expanded = () => [...fixture.nativeElement.querySelectorAll('.project-disclosure')]
      .map((button) => (button as HTMLButtonElement).getAttribute('aria-expanded'));
    const toggle = () => fixture.nativeElement.querySelector('.projects-collapse-all') as HTMLButtonElement | null;
    expect(expanded()).toEqual(['true', 'true']);

    expect(toggle()!.textContent!.trim()).toBe('Collapse all');
    toggle()!.click(); fixture.detectChanges();
    expect(expanded()).toEqual(['false', 'false']);
    expect(toggle()!.textContent!.trim()).toBe('Expand all');

    toggle()!.click(); fixture.detectChanges();
    expect(expanded()).toEqual(['true', 'true']);

    toggle()!.click(); fixture.detectChanges();
    fixture.destroy();
    expect(browse.read('/projects', 'host-a').expandedKeys).toEqual([]);

    const searching = TestBed.createComponent(ProjectsComponent);
    searching.detectChanges(); await searching.whenStable();
    const search: HTMLInputElement = searching.nativeElement.querySelector('input[type=search]');
    search.value = 'other'; search.dispatchEvent(new Event('input')); searching.detectChanges();
    expect(searching.nativeElement.querySelector('.projects-collapse-all')).toBeNull();
  });

  it('lists projects only once their order is known, and in that order at once on returning', async () => {
    const { fixture, gateway } = setup(0, null);
    const names = (from: typeof fixture) => [...from.nativeElement.querySelectorAll('.project-name')].map((el) => (el as HTMLElement).textContent);
    gateway.snapshot.set({ ...snapshot, instances: [
      ...snapshot.instances, { ...snapshot.instances[0], id: 'session-b', workingDirectory: '/work/other', projectName: 'other' },
    ] });
    let answer!: (value: unknown[]) => void;
    gateway.recentDirs.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    fixture.detectChanges();
    expect(names(fixture)).toEqual([]);
    expect(fixture.nativeElement.textContent).toContain('Loading projects and sessions');
    answer([{ path: '/work/other', displayName: 'other', lastAccessed: 1, isPinned: false, projectOrder: 0 }]);
    await fixture.whenStable(); fixture.detectChanges();
    expect(names(fixture)).toEqual(['other', 'example']);

    fixture.destroy();
    const returned = TestBed.createComponent(ProjectsComponent);
    returned.detectChanges(); await Promise.resolve(); returned.detectChanges();
    expect(names(returned)).toEqual(['other', 'example']);
  });

  it('still lists projects when the folder list cannot be loaded, without remembering that as the order', async () => {
    const { fixture, gateway, browse } = setup(0, null);
    gateway.recentDirs.mockRejectedValue(new Error('offline'));
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.project-name').textContent).toBe('example');
    fixture.destroy();
    expect(browse.read('/projects').recentDirs).toBeUndefined();
  });

  it('holds row updates through pointer-down and reports rejected Pause with Retry', async () => {
    const { fixture, gateway } = setup();
    fixture.detectChanges(); await fixture.whenStable();
    fixture.nativeElement.querySelector('.project-group').dispatchEvent(new Event('pointerdown'));
    gateway.snapshot.set({ ...snapshot, instances: [{ ...snapshot.instances[0], displayName: 'Changed title' }] });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-mobile-session-row').row.title).not.toBe('Changed title');
    fixture.nativeElement.querySelector('.project-group').dispatchEvent(new Event('pointercancel'));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-mobile-session-row').row.title).toBe('Changed title');
    gateway.setPause.mockRejectedValueOnce(new Error('HTTP 503'));
    fixture.nativeElement.querySelector('[aria-label="More options"]').click(); fixture.detectChanges();
    const pause = [...fixture.nativeElement.querySelectorAll('button')].find((button) => (button as HTMLButtonElement).textContent?.includes('Pause agents')) as HTMLButtonElement;
    pause.click(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain('Could not pause agents');
    expect(fixture.nativeElement.textContent).not.toContain('HTTP 503');
    fixture.nativeElement.querySelector('[role="alert"] button').click(); await fixture.whenStable();
    expect(gateway.setPause).toHaveBeenCalledTimes(2);
  });
});

function scrollGeometry(initialMaxScroll: number) {
  let maxScroll = initialMaxScroll;
  let position = 0;
  vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockImplementation(() => window.innerHeight + maxScroll);
  vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => position);
  vi.mocked(window.scrollTo).mockImplementation((options?: ScrollToOptions | number, y?: number) => {
    const requested = typeof options === 'number' ? y ?? 0 : options?.top ?? position;
    position = Math.max(0, Math.min(maxScroll, requested));
    window.dispatchEvent(new Event('scroll'));
  });
  return {
    grow: (height: number) => { maxScroll = height; },
    userScroll: (top: number) => { position = top; window.dispatchEvent(new Event('scroll')); },
  };
}

const delayedArchive: MobileHistorySessionDto = { id: 'past-a', name: 'Delayed history', provider: 'codex', model: null, workingDirectory: '/work/archive', projectName: 'archive', createdAt: 1, lastActiveAt: 1, archived: true, live: false };

describe('Projects delayed scroll restoration', () => {
  it('waits for delayed rows to make the saved position reachable instead of consuming a clamped scroll', async () => {
    const geometry = scrollGeometry(100);
    const { fixture, gateway } = setup(3000);
    gateway.historyState.set({ status: 'loading', error: null });
    fixture.detectChanges(); await fixture.whenStable();
    expect(window.scrollY).toBe(0);
    expect(window.scrollTo).not.toHaveBeenCalled();
    geometry.grow(4000);
    gateway.historySessions.set([delayedArchive]);
    gateway.historyState.set({ status: 'loaded', error: null });
    fixture.detectChanges(); await fixture.whenStable();
    expect(window.scrollY).toBe(3000);
  });

  it('also waits for a delayed recent-directory response when history has already settled', async () => {
    const geometry = scrollGeometry(100);
    const { fixture, gateway } = setup(3000);
    let resolveDirectories!: (value: []) => void;
    gateway.recentDirs.mockReturnValueOnce(new Promise((resolve) => { resolveDirectories = resolve; }));
    fixture.detectChanges(); await fixture.whenStable();
    expect(window.scrollTo).not.toHaveBeenCalled();
    geometry.grow(4000);
    resolveDirectories([]);
    await fixture.whenStable(); fixture.detectChanges();
    expect(window.scrollY).toBe(3000);
  });

  it('uses the reachable position once remaining loads settle with shorter content', async () => {
    scrollGeometry(100);
    const { fixture, gateway, browse } = setup(3000);
    gateway.historyState.set({ status: 'loading', error: null });
    fixture.detectChanges(); await fixture.whenStable();
    expect(window.scrollTo).not.toHaveBeenCalled();
    gateway.historyState.set({ status: 'loaded', error: null });
    fixture.detectChanges(); await fixture.whenStable();
    expect(window.scrollY).toBe(100);
    fixture.destroy();
    expect(browse.read('/projects').scrollTop).toBe(100);
  });

  it.each(['wheel', 'touchmove', 'pointerdown'])('keeps a deliberate %s scroll when delayed history arrives', async (gesture) => {
    const geometry = scrollGeometry(100);
    const { fixture, gateway, browse } = setup(3000);
    gateway.historyState.set({ status: 'loading', error: null });
    fixture.detectChanges(); await fixture.whenStable();
    expect(window.scrollTo).not.toHaveBeenCalled();
    window.dispatchEvent(new Event(gesture));
    geometry.userScroll(60);
    geometry.grow(4000);
    gateway.historySessions.set([delayedArchive]);
    gateway.historyState.set({ status: 'loaded', error: null });
    fixture.detectChanges(); await fixture.whenStable();
    expect(window.scrollY).toBe(60);
    fixture.destroy();
    expect(browse.read('/projects').scrollTop).toBe(60);
  });

  it('keeps a deliberate keyboard scroll when delayed history arrives', async () => {
    const geometry = scrollGeometry(100);
    const { fixture, gateway } = setup(3000);
    gateway.historyState.set({ status: 'loading', error: null });
    fixture.detectChanges(); await fixture.whenStable();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown' }));
    geometry.userScroll(60);
    geometry.grow(4000);
    gateway.historySessions.set([delayedArchive]);
    gateway.historyState.set({ status: 'loaded', error: null });
    fixture.detectChanges(); await fixture.whenStable();
    expect(window.scrollY).toBe(60);
    expect(window.scrollTo).not.toHaveBeenCalled();
  });
});

describe('Projects menu on another person\'s phone', () => {
  const menuLabels = (root: HTMLElement) =>
    [...root.querySelectorAll('.projects-menu button span:last-child')].map((el) => el.textContent?.trim());

  async function openMenu(isOwner: boolean | undefined) {
    const { fixture, gateway } = setup();
    gateway.snapshot.set({ ...snapshot, ...(isOwner === undefined ? {} : { isOwner }) });
    fixture.detectChanges(); await fixture.whenStable();
    fixture.nativeElement.querySelector('[aria-label="More options"]').click();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('keeps Needs you and Hosts and drops everything that is the owner\'s alone', async () => {
    const root = await openMenu(false);
    const labels = menuLabels(root);

    expect(labels).toEqual(['By project', 'Chronological']);
    expect(root.querySelector('.computer')).not.toBeNull();
    expect(root.querySelector('.projects-needs-you')?.textContent).toContain('Inbox');
    for (const owned of ['History', 'Automations', 'Loops', 'Plan queue', 'Reviews']) expect(labels).not.toContain(owned);
    expect(labels.some((label) => label === 'Pause agents' || label === 'Resume agents')).toBe(false);
    expect(root.querySelector('app-usage')).toBeNull();
  });

  it.each([true, undefined])('shows the owner all of it (isOwner %s)', async (isOwner) => {
    const root = await openMenu(isOwner);
    const labels = menuLabels(root);

    for (const owned of ['History', 'Automations', 'Loops', 'Plan queue', 'Reviews', 'Pause agents']) expect(labels).toContain(owned);
  });
});
