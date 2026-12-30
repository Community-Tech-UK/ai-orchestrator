import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import type { Automation } from '../../../../shared/types/automation.types';
import type { MailFolderView, MailRuleView, MailWatchAction, MailWatchOverview } from '../../../../shared/types/mail-watch.types';
import { MailWatchIpcService, mailProblem } from '../../core/services/ipc/mail-watch-ipc.service';
import { AutomationStore } from '../../core/state/automation.store';

/** A switched-off or finished job isn't started by an email, whatever its rule says. */
export function jobIsOn(job: Pick<Automation, 'enabled' | 'active'>): boolean { return job.enabled && job.active; }

/** What the Email section shows. The section provides it, so nothing is read or listened to while the section is closed. */
@Injectable()
export class MailWatchStore {
  private readonly ipc = inject(MailWatchIpcService);
  private readonly automations = inject(AutomationStore);
  private readonly overviewState = signal<MailWatchOverview | null>(null);
  private readonly loadErrorState = signal<string | null>(null);
  private readonly busyState = signal<ReadonlySet<string>>(new Set());
  private readonly failureState = signal<ReadonlyMap<string, string>>(new Map());
  private readonly refresh = this.ipc.keepFresh(() => this.ipc.overview(), (response) => {
    if (response.success && response.data) {
      this.overviewState.set(response.data);
      this.loadErrorState.set(null);
    } else {
      this.loadErrorState.set(mailProblem(response, 'Harness couldn\'t read the email settings.'));
    }
  });

  readonly overview = this.overviewState.asReadonly();
  readonly loadError = this.loadErrorState.asReadonly();
  /** Folders this computer reads. The others can only be changed where they are read. */
  readonly localFolders = computed(() => (this.overviewState()?.folders ?? []).filter((folder) => folder.readBy === null));
  readonly jobs = computed(() => this.automations.automations().filter((job) => !job.action.systemAction));

  constructor() {
    inject(DestroyRef).onDestroy(() => this.refresh.stop());
  }

  reload(): Promise<void> { return this.refresh.now(); }

  isBusy(key: string): boolean { return this.busyState().has(key); }

  /** What went wrong with the last thing tried on this item, until it is tried again. */
  failure(key: string): string | null { return this.failureState().get(key) ?? null; }

  /** `key` is the item the control belongs to: it shows the progress and any failure. A second click while it runs does nothing. */
  async act(key: string, action: MailWatchAction): Promise<boolean> {
    if (this.isBusy(key)) return false;
    this.busyState.update((keys) => new Set(keys).add(key));
    this.failureState.update((all) => new Map([...all].filter(([entry]) => entry !== key)));
    try {
      const response = await this.ipc.act(action);
      if (!response.success) {
        this.failureState.update((all) => new Map(all).set(key, mailProblem(response, 'That didn\'t work. Try again.')));
        return false;
      }
      await this.refresh.now();
      return true;
    } finally {
      this.busyState.update((keys) => new Set([...keys].filter((entry) => entry !== key)));
    }
  }

  clearFailure(key: string): void {
    this.failureState.update((all) => new Map([...all].filter(([entry]) => entry !== key)));
  }

  /** The name of the job this rule starts today, or null while the job still runs on its schedule. */
  jobStartedBy(watchId: string | undefined): string | null {
    if (watchId === undefined) return null;
    return this.jobs().find(({ trigger }) => trigger?.kind === 'mail' && trigger.watchId === watchId)?.name ?? null;
  }

  rulesOn(folder: MailFolderView): MailRuleView[] {
    return (this.overviewState()?.rules ?? []).filter((rule) => rule.scopeRef === folder.scopeRef);
  }
}
