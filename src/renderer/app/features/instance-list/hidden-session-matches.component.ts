/**
 * Session rail notice for a search that also matches hidden sessions.
 *
 * Sessions of hidden automations and throwaway chats stay out of the project list, so a search for one found nothing
 * and gave no sign that it was there.
 */

import { ChangeDetectionStrategy, Component, computed, inject, input, model } from '@angular/core';
import type { ProjectGroup } from './instance-list.types';
import { ProjectRailBuilderService, type ProjectRailBuildInput } from './project-rail-builder.service';
import { flattenRailChildren } from './project-rail-tree.utils';

const countSessions = (groups: readonly ProjectGroup[]) =>
  flattenRailChildren(groups.flatMap((group) => [...group.liveItems, ...group.historyItems])).length;

@Component({
  selector: 'app-hidden-session-matches',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="hidden-matches" [class.has-matches]="count() > 0">
      <span role="status">
        @if (count() > 0) {
          {{ count() === 1 ? '1 hidden session' : count() + ' hidden sessions' }}
          {{ revealed() ? 'included.' : count() === 1 ? 'matches.' : 'match.' }}
        }
      </span>
      @if (count() > 0) {
        <button type="button" class="hidden-matches-show" (click)="revealed.set(!revealed())">
          {{ revealed() ? 'Hide' : 'Show' }} {{ count() === 1 ? 'it' : 'them' }}
        </button>
      }
    </div>
  `,
  styles: [
    `
      :host {
        display: block;
      }

      .hidden-matches.has-matches {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--spacing-xs);
        margin: var(--spacing-sm) var(--spacing-lg) 0;
        font-size: 12px;
        color: var(--text-secondary);
      }

      .hidden-matches-show {
        padding: 4px 0;
        border: 0;
        background: none;
        color: var(--text-primary);
        font: inherit;
        text-decoration: underline;
        cursor: pointer;
      }
    `,
  ],
})
export class HiddenSessionMatchesComponent {
  private readonly builder = inject(ProjectRailBuilderService);
  readonly railInput = input.required<ProjectRailBuildInput>();
  /** The project list built from `railInput`. */
  readonly shownGroups = input.required<ProjectGroup[]>();
  /** Whether hidden sessions are in the list for this search only. */
  readonly revealed = model.required<boolean>();

  /**
   * Hidden sessions this search brings in, under the list's other filters: the difference between the list with them and
   * without. A parent that shows only because a session under it matches counts too, as it does in the project's own count.
   * Some may be behind "Show more" or in a closed project, so the notice stays, saying they are included.
   */
  protected readonly count = computed(() => {
    const railInput = this.railInput();
    if (!railInput.filter.trim() || railInput.showHiddenAutomations !== this.revealed()) return 0;
    const other = this.builder.buildProjectGroups({ ...railInput, showHiddenAutomations: !railInput.showHiddenAutomations });
    return Math.abs(countSessions(other) - countSessions(this.shownGroups()));
  });
}
