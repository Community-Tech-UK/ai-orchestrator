import { ɵresolveComponentResources as resolveComponentResources, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { RouterTestingModule } from '@angular/router/testing';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AutomationStore } from '../../core/state/automation.store';
import { DocReviewStore } from '../doc-review/doc-review.store';
import { NeedsYouStore } from '../workboard/needs-you.store';
import { PageVisitsService } from '../../shared/control-surface/page-visits.service';
import { SidebarNavComponent } from './sidebar-nav.component';

const specDirectory = dirname(fileURLToPath(import.meta.url));
const styles = readFileSync(resolve(specDirectory, './sidebar-nav.component.scss'), 'utf8');

await resolveComponentResources((url) => {
  if (url.endsWith('sidebar-nav.component.scss')) {
    return Promise.resolve(styles);
  }
  // Angular's resource resolver is global within the shared Vitest worker.
  // Neighboring specs can leave unrelated component resources pending, so this
  // spec only owns the sidebar stylesheet and harmlessly resolves the rest.
  if (url.endsWith('.html') || url.endsWith('.scss')) {
    return Promise.resolve('');
  }
  return Promise.reject(new Error(`Unexpected resource: ${url}`));
});

describe('SidebarNavComponent', () => {
  let fixture: ComponentFixture<SidebarNavComponent>;
  const needsYouCount = signal(4);

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [SidebarNavComponent, RouterTestingModule.withRoutes([{ path: '**', children: [] }])],
      providers: [
        {
          provide: AutomationStore,
          useValue: {
            unreadCount: signal(2).asReadonly(),
          },
        },
        { provide: DocReviewStore, useValue: { pendingCount: signal(3).asReadonly() } },
        { provide: NeedsYouStore, useValue: { count: needsYouCount } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(SidebarNavComponent);
    fixture.detectChanges();
  });

  it('lists one entry per hub instead of every tool', () => {
    const links = [...fixture.nativeElement.querySelectorAll('a.nav-item')] as HTMLAnchorElement[];
    const names = links.map(link => link.querySelector('.nav-label')?.textContent?.trim());

    expect(names).toEqual([
      'Work', 'Automations', 'Reviews', 'Agents & models', 'Memory & knowledge', 'Code', 'Search',
      'Usage & health', 'Browser', 'Connections', 'Storage',
    ]);
    expect(fixture.nativeElement.textContent).not.toContain('More tools');
  });

  it('opens each hub on its first dashboard page', () => {
    const links = [...fixture.nativeElement.querySelectorAll('a.nav-item')] as HTMLAnchorElement[];
    const href = (label: string) => links.find(link => link.querySelector('.nav-label')?.textContent?.trim() === label)?.getAttribute('href');

    expect(href('Work')).toBe('/work');
    expect(href('Agents & models')).toBe('/models');
    expect(href('Browser')).toBe('/browser');
  });

  it('shows the unread automation count on the Automations hub, and says it in the hub name', () => {
    const link = fixture.nativeElement.querySelector('a[aria-label="Automations, 2 waiting"]');

    expect(link?.querySelector('.nav-badge')?.textContent?.trim()).toBe('2');
  });

  it('shows the needs-you count on the Work entry, and says it in the entry name', () => {
    const work = fixture.nativeElement.querySelector('a[aria-label="Work, 4 waiting"]');
    expect(work?.querySelector('.nav-badge')?.textContent?.trim()).toBe('4');
    // Only the hubs that hold waiting work carry a count: Work, Automations and Reviews.
    expect(fixture.nativeElement.querySelectorAll('a.nav-item .nav-badge')).toHaveLength(3);

    needsYouCount.set(0);
    fixture.detectChanges();
    const quiet = fixture.nativeElement.querySelector('a[aria-label="Work"]');
    expect(quiet).not.toBeNull();
    expect(quiet?.querySelector('.nav-badge')).toBeNull();

    needsYouCount.set(120);
    fixture.detectChanges();
    const busy = fixture.nativeElement.querySelector('a[aria-label="Work, 120 waiting"]');
    expect(busy?.querySelector('.nav-badge')?.textContent?.trim()).toBe('99+');
    needsYouCount.set(4);
  });

  it('has no Tools switch: the hub list is always shown', () => {
    expect(fixture.nativeElement.querySelector('.nav-toggle')).toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain('Tools & Views');
    expect(fixture.nativeElement.querySelector('nav.nav-menu')).not.toBeNull();
  });

  it('says the pending doc review count in the Reviews hub name', () => {
    const link = fixture.nativeElement.querySelector('a[aria-label="Reviews, 3 waiting"]');

    expect(link?.querySelector('.nav-badge')?.textContent?.trim()).toBe('3');
  });

  it('marks the hub of any open page, not only the page it opens on', async () => {
    const active = () => [...fixture.nativeElement.querySelectorAll('a.nav-item[aria-current="true"]')]
      .map(link => link.querySelector('.nav-label')?.textContent?.trim());
    expect(active()).toEqual([]);

    await TestBed.inject(Router).navigateByUrl('/plan-queue');
    fixture.detectChanges();
    expect(active()).toEqual(['Work']);
    expect(fixture.nativeElement.querySelector('a.nav-item.active .nav-label')?.textContent?.trim()).toBe('Work');

    await TestBed.inject(Router).navigateByUrl('/memory/stats?tab=1');
    fixture.detectChanges();
    expect(active()).toEqual(['Memory & knowledge']);
  });

  it('does not render the Control Center Settings route in the Tools menu', () => {
    const settingsLink = fixture.nativeElement.querySelector('a[href="/settings"]') as HTMLAnchorElement | null;

    expect(settingsLink).toBeNull();
  });
});

describe('SidebarNavComponent page visits', () => {
  const moved = signal<string[]>([]);
  const unused = signal<string[] | null>(null);
  const moveUnused = vi.fn();
  const leaveUnused = vi.fn();
  let fixture: ComponentFixture<SidebarNavComponent>;
  const text = () => (fixture.nativeElement as HTMLElement).textContent ?? '';
  const button = (label: string) => [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')]
    .find(b => b.textContent?.trim() === label);

  beforeEach(async () => {
    vi.clearAllMocks();
    moved.set([]);
    unused.set(null);
    await TestBed.configureTestingModule({
      imports: [SidebarNavComponent, RouterTestingModule.withRoutes([{ path: '**', children: [] }])],
      providers: [
        { provide: AutomationStore, useValue: { unreadCount: signal(0).asReadonly() } },
        { provide: DocReviewStore, useValue: { pendingCount: signal(0).asReadonly() } },
        { provide: NeedsYouStore, useValue: { count: signal(0) } },
        { provide: PageVisitsService, useValue: { moved, unusedList: () => unused(), moveUnused, leaveUnused } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(SidebarNavComponent);
    fixture.detectChanges();
  });

  it('shows the four-weeks list only when there is one, with the agreed wording', () => {
    expect(text()).not.toContain('Pages you have not opened');

    unused.set(['logs', 'replay']);
    fixture = TestBed.createComponent(SidebarNavComponent);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('h3')?.textContent?.trim()).toBe('Pages you have not opened');
    expect(fixture.nativeElement.querySelector('.unused-text')?.textContent?.trim())
      .toBe('You have not opened these pages in four weeks: Logs, Replay. Move them under More?');
  });

  it('moves or leaves the listed pages with its two buttons', () => {
    unused.set(['logs']);
    fixture = TestBed.createComponent(SidebarNavComponent);
    fixture.detectChanges();

    button('Move under More')?.click();
    expect(moveUnused).toHaveBeenCalledTimes(1);
    expect(leaveUnused).not.toHaveBeenCalled();
    button('Leave them')?.click();
    expect(leaveUnused).toHaveBeenCalledTimes(1);
  });

  it('has a More entry only when pages have been moved, and opens a link for each', () => {
    expect(button('More')).toBeUndefined();

    moved.set(['logs', 'replay']);
    fixture.detectChanges();
    const more = button('More');
    expect(more?.getAttribute('aria-expanded')).toBe('false');
    expect(fixture.nativeElement.querySelector('a[href="/logs"]')).toBeNull();

    more?.click();
    fixture.detectChanges();
    expect(more?.getAttribute('aria-expanded')).toBe('true');
    const links = [...fixture.nativeElement.querySelectorAll('.moved-item')] as HTMLAnchorElement[];
    expect(links.map(link => [link.textContent?.trim(), link.getAttribute('href')])).toEqual([
      ['Logs', '/logs'], ['Replay', '/replay'],
    ]);
  });

  it('drops a moved page from its hub and the hub when it was the last one', () => {
    const hubNames = () => [...fixture.nativeElement.querySelectorAll('a.nav-item:not(.moved-item) .nav-label')]
      .map(label => (label as HTMLElement).textContent?.trim());
    expect(hubNames()).toContain('Storage');

    moved.set(['snapshots', 'archive']);
    fixture.detectChanges();

    expect(hubNames()).not.toContain('Storage');
  });
});
