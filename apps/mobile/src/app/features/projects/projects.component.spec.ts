import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { projectsEmptyStateTitle } from './project-list.view-model';

describe('ProjectsComponent structure', () => {
  const source = readFileSync(resolve('src/app/features/projects/projects.component.ts'), 'utf8');

  it('renders the compact header, modal menu and inline session rows', () => {
    expect(source).toContain('<header class="projects-header">');
    expect(source).toContain('<app-mobile-sheet label="More options"');
    expect(source).toContain('<app-mobile-session-row');
    expect(source).toContain('projectComposeAriaLabel(group.project)');
  });

  it('links the cross-host Needs you inbox from Projects', () => {
    expect(source).toContain(`(click)="openPage('/inbox')"`);
    expect(source).toContain('{{ inbox().waiting }} waiting');
    expect(source).toContain('{{ inbox().finished }} finished');
    expect(source).toContain('void this.router.navigate([path]);');
  });

  it('links the read-and-run Automations surface from Projects', () => {
    expect(source).toContain(`(click)="openPage('/automations')"`);
    expect(source).toContain('<span>Automations</span>');
    expect(source).toContain("'/inbox' | '/history' | '/automations'");
  });

  it('uses a search and New bottom dock instead of rollup pills and a detached fab', () => {
    expect(source).toContain('class="mobile-bottom-dock"');
    expect(source).toContain('aria-label="Search sessions"');
    expect(source).not.toContain('class="rollup"');
    expect(source).not.toContain('class="fab"');
  });

  it('renders an accessible All/Active state filter shared by both organization modes', () => {
    expect(source).toContain('aria-label="Filter sessions by state"');
    expect(source).toContain("[attr.aria-pressed]=\"stateFilter() === 'all'\"");
    expect(source).toContain("[attr.aria-pressed]=\"stateFilter() === 'active'\"");
    expect(source).toContain("(click)=\"setStateFilter('all')\"");
    expect(source).toContain("(click)=\"setStateFilter('active')\"");
    expect(source).toContain('this.stateFilter()');
  });

  it('distinguishes no active results from an empty or unmatched session list', () => {
    expect(projectsEmptyStateTitle('active', '')).toBe('No active sessions');
    expect(projectsEmptyStateTitle('all', 'missing')).toBe('No matching sessions');
    expect(projectsEmptyStateTitle('all', '')).toBe('No projects yet');
  });

  /**
   * A phone whose token expires after months of use still has cached sessions, so
   * it renders the offline banner, not the empty state. Both surfaces (and the
   * header subtitle) must therefore be state-driven rather than hard-coded, or the
   * re-pair prompt never reaches the user who needs it.
   */
  it('drives every offline surface from the connection state', () => {
    expect(source).toContain('{{ offlineBanner() }}');
    expect(source).toContain('{{ connectionHelp() }}');
    expect(source).toContain('offlineBannerText(this.state(), this.gateway.lastServerFrameAt(), this.now())');
    expect(source).toContain('connectionHelpText(this.state())');
    // The header used to interpolate the raw enum, printing "Mac · unauthorized".
    expect(source).toContain('connectionLabel(this.state())');
    expect(source).not.toContain('${this.hostName()} · ${this.state()}');
    expect(source).not.toContain('Offline. Cached sessions remain available; reconnect');
  });

  it('keeps offline recovery and active-press ordering explicit', () => {
    expect(source).toContain('Connection unavailable');
    expect(source).toContain('beginRowPress()');
    expect(source).toContain('releaseRowPress()');
    expect(source).toContain('(pointerup)="scheduleRowPressRelease()"');
    expect(source).toContain('(click)="toggleProject(group.project.key); releaseRowPress()"');
    expect(source).toContain('protected openSession(projectKey: string, session: MobileSessionRowView): void {\n    this.releaseRowPress();');
    expect(source).not.toContain('(pointerup)="releaseRowPress()"');
  });
});
