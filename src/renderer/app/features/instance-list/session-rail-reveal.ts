import { ElementRef, afterRenderEffect, effect, inject, linkedSignal, untracked } from '@angular/core';
import { SessionNavigator } from '../../core/services/session-navigator.service';
import { HistoryStore } from '../../core/state/history.store';
import type { InstanceListComponent } from './instance-list.component';

/** Keep the user's filters intact. The exception expires on the next selection or filter change. */
export function sessionRailReveal(list: InstanceListComponent) {
  const navigator = inject(SessionNavigator);
  const history = inject(HistoryStore);
  const host = inject(ElementRef<HTMLElement>);
  const reveal = linkedSignal<{ kind: 'live' | 'history'; id: string } | null>(() => {
    list.selectedId();
    history.previewEntryId();
    list.filterInput();
    list.statusFilter();
    list.locationFilter();
    list.historyTimeWindow();
    list.historyVisibilityMode();
    list.showHiddenAutomations();
    return null;
  });
  effect(() => {
    const target = navigator.takeRailReveal();
    if (!target) return;
    untracked(() => {
      const live = list.selectedId();
      if (target.kind === 'live' ? target.id !== live : live !== null || target.id !== history.previewEntryId()) return;
      reveal.set(target);
      const project = list.projectGroups().find(group => target.kind === 'live'
        ? group.hasSelectedInstance : group.historyItems.some(item => item.entry.id === target.id));
      if (!project) return;
      if (!project.isExpanded) list.toggleProjectGroup(project.key);
      // Reopening the selected helper doesn't trigger the selection effect.
      if (target.kind === 'live') list.expandSelectedParents();
    });
  });
  afterRenderEffect({ write: () => {
    const target = reveal();
    if (!target) return;
    host.nativeElement.querySelector(target.kind === 'live' ? '.instance-row.selected' : '.history-entry.selected')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  } });
  return () => !!reveal();
}
