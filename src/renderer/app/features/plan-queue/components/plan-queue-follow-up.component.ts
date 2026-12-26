import { ChangeDetectionStrategy, Component, ElementRef, Injector, afterNextRender, computed, effect, inject, input, model, output } from '@angular/core';
import type { PlanQueueItemDto, PlanQueueRunDto, PlanQueueSetAsideGroup, PlanQueueSetAsideProgress, PlanQueueSetAsideStartResult } from '@contracts/schemas/plan-queue';
import { AioTooltipDirective } from '../../../shared/tooltip/aio-tooltip.directive';
import { copyFor } from '../../../shared/tooltip/tooltip-copy';
import { PlanQueueSetAsideStore } from '../../../core/state/plan-queue-set-aside.store';
import { pluralise } from '../../../../../shared/utils/plan-queue-item-display';
import { SET_ASIDE_GROUP, SET_ASIDE_GROUP_ORDER, SET_ASIDE_SETTLED_GROUPS, SET_ASIDE_STATUS, setAsideGroupCount, setAsideSummaryLine } from '../../../../../shared/utils/plan-queue-set-aside-status';
import { projectName } from '../plan-queue-project-name';

/** A project's set-aside session from before presses were recorded; Harness follows no jobs for it. */
export interface PlanQueueSetAsideAgentView {
  state: 'working' | 'finished' | 'stopped';
  instanceId: string;
}

/** `reopened`: the session has gone, and its conversation is open again as another one. */
type AgentStatus = PlanQueueSetAsideProgress['agent']['status'] | 'reopened';

/** The session's own state. It says nothing about the jobs, which have their own line. */
const SESSION: Record<AgentStatus, string> = {
  none: 'No session yet',
  starting: 'Session starting…',
  working: 'Session working…',
  asking: 'Session waiting for you',
  idle: 'Session finished its turn',
  failed: 'Session stopped with an error',
  gone: 'Session closed',
  reopened: 'Session open',
};
const LEGACY_SESSION: Record<PlanQueueSetAsideAgentView['state'], AgentStatus> = { working: 'working', finished: 'idle', stopped: 'failed' };

interface ProjectRow {
  folder: string;
  name: string;
  /** Jobs on the Set aside list now. */
  jobs: number;
  progress: PlanQueueSetAsideProgress | null;
  problem: string | null;
  session: AgentStatus | null;
  instanceId: string | null;
  starting: boolean;
  open: boolean;
  canCheckAgain: boolean;
}

/** Go with your recommendations, how the work it started stands, and each project's session and report. */
@Component({
  selector: 'app-plan-queue-follow-up',
  standalone: true,
  imports: [AioTooltipDirective],
  templateUrl: './plan-queue-follow-up.component.html',
  styleUrl: './plan-queue-follow-up.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlanQueueFollowUpComponent {
  protected readonly store = inject(PlanQueueSetAsideStore);
  private readonly host: HTMLElement = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);

  /** Every job on the Set aside list, whatever the list's search shows. */
  readonly items = input<readonly PlanQueueItemDto[]>([]);
  readonly runs = input<readonly PlanQueueRunDto[]>([]);
  readonly agents = input<ReadonlyMap<string, PlanQueueSetAsideAgentView>>(new Map());
  /** Jobs whose question is asked on the Now tab. */
  readonly answerable = input<ReadonlySet<string>>(new Set());
  /** The status the lists below are narrowed to; null shows everything. */
  readonly group = model<PlanQueueSetAsideGroup | null>(null);
  /** The open session of each conversation, for one brought back from History. */
  readonly openThreads = input<ReadonlyMap<string, string>>(new Map());
  /** A closed session is being brought back from History. */
  readonly reopening = input(false);
  readonly openAgent = output<string>();
  readonly showQuestions = output<void>();

  protected readonly copyFor = copyFor;
  protected readonly pluralise = pluralise;
  protected readonly session = SESSION;
  protected readonly groupWords = SET_ASIDE_GROUP;

  protected readonly rows = computed<ProjectRow[]>(() => {
    const folderOf = new Map(this.runs().map((run) => [run.id, run.workspaceCwd]));
    const jobs = new Map<string, number>();
    for (const item of this.items()) {
      const folder = folderOf.get(item.runId);
      if (folder) jobs.set(folder, (jobs.get(folder) ?? 0) + 1);
    }
    const followed = new Map(this.store.projects().map((project) => [project.folder, project]));
    const agents = this.agents(), starting = this.store.startingFolders();
    return [...new Set([...jobs.keys(), ...followed.keys()])].map((folder): ProjectRow => {
      const { progress = null, problem = null } = followed.get(folder) ?? {}, legacy = progress ? undefined : agents.get(folder);
      const open = progress?.state === 'open';
      return {
        folder, name: projectName(folder) || folder, jobs: jobs.get(folder) ?? 0, progress, problem, open,
        ...(progress ? this.sessionOf(progress) : { session: legacy ? LEGACY_SESSION[legacy.state] : null, instanceId: legacy?.instanceId ?? null }),
        starting: starting.has(folder) || (this.store.startingAll() && jobs.has(folder)),
        canCheckAgain: open && (!!progress.agent.problem || progress.jobs.some((job) => job.canCheckAgain)),
      };
    }).sort((a, b) => b.jobs - a.jobs || a.folder.localeCompare(b.folder));
  });

  protected readonly hasSetAsideWork = computed(() => this.rows().some((row) => row.jobs > 0));
  protected readonly summary = computed(() => this.store.current().length ? setAsideSummaryLine(this.store.counts()) : null);
  protected readonly startSummary = computed(() => startSummary(this.store.lastStart()));
  /** A status stays on offer while it is chosen, even once nothing has it. */
  protected readonly filters = computed(() => SET_ASIDE_GROUP_ORDER
    .map((group) => ({ group, count: this.store.counts()[group] ?? 0 }))
    .filter(({ group, count }) => count > 0 || group === this.group()));
  protected readonly questions = computed(() => this.store.current().filter((progress) => progress.state === 'open')
    .flatMap((progress) => progress.questions.map((question) => ({
      ...question, key: `${progress.workspaceCwd}#${question.need}#${question.question}`, project: projectName(progress.workspaceCwd), ...this.sessionOf(progress), next: progress.jobs.find((job) => job.itemId === question.itemIds[0])?.next ?? null,
      onNow: question.itemIds.some((id) => this.answerable().has(id)),
    }))));
  /** Shown without opening Each project: something James may have to act on. */
  protected readonly troubles = computed(() => this.rows().flatMap((row) => {
    const text = row.problem ?? (row.open ? row.progress?.agent.problem : null);
    const asking = row.open && row.session === 'asking' ? 'The agent needs your permission or an answer before it can carry on.' : null;
    return [...(asking ? [{ row, text: asking, action: 'open' as const }] : []), ...(text ? [{ row, text, action: row.problem ? 'reload' as const : 'check' as const }] : [])];
  }));

  constructor() {
    effect(() => {
      this.rows(); this.troubles(); this.questions(); this.filters(); this.store.loadError();
      this.keepFocus();
    });
  }

  /** Runs before the page is redrawn. If the button in use goes, focus moves to what is left of its project, or to the progress line. */
  private keepFocus(): void {
    const used = document.activeElement;
    if (!used || !this.host.contains(used)) return;
    const project = used.closest('.pq-sort-out-project');
    afterNextRender(() => {
      if (used.isConnected) return;
      const next = (project?.isConnected ? project.querySelector<HTMLElement>('button') : null) ?? this.host.querySelector<HTMLElement>('#pq-follow-line') ?? this.host.querySelector<HTMLElement>('button');
      next?.focus();
    }, { injector: this.injector });
  }

  private sessionOf({ agent }: PlanQueueSetAsideProgress): { session: AgentStatus; instanceId: string | null } {
    const open = agent.status === 'gone' && agent.threadId ? this.openThreads().get(agent.threadId) : undefined;
    return open ? { session: 'reopened', instanceId: open } : { session: agent.status, instanceId: agent.instanceId };
  }

  protected startAll(): void { void this.store.start(); }
  protected toggle(group: PlanQueueSetAsideGroup): void { this.group.set(this.group() === group ? null : group); }
  protected summaryOf(progress: PlanQueueSetAsideProgress): string { return setAsideSummaryLine(progress.counts); }
  protected linkedOf({ linked }: PlanQueueSetAsideProgress): string | null {
    if (!linked.jobs) return null;
    const parts = SET_ASIDE_GROUP_ORDER.flatMap((group) => linked.counts[group] ? [setAsideGroupCount(group, linked.counts[group])] : []);
    return `${pluralise(linked.jobs, 'repair or other linked job', 'repairs and other linked jobs')}: ${parts.join(', ')}.`;
  }
  protected stateOf(progress: PlanQueueSetAsideProgress): string {
    const ended = progress.endedAt === null ? '' : ` ${new Date(progress.endedAt).toLocaleString()}`;
    if (progress.state === 'open') return 'Harness is following these jobs.';
    if (progress.state === 'stopped') return `Follow-up stopped${ended}.`;
    return `Every job reached an outcome${ended}.${progress.jobs.every((job) => SET_ASIDE_SETTLED_GROUPS.has(SET_ASIDE_STATUS[job.status].group)) ? '' : ' Harness stopped following then, and some have moved since.'}`;
  }
  protected openLabel(status: AgentStatus | null): string {
    return status === 'working' || status === 'starting' ? 'Watch it work' : status === 'idle' ? 'Read its report' : status === 'gone' ? 'Reopen its session' : 'Open its session';
  }
}

/** What a press did, in one or two sentences, with every project it could not start named. */
function startSummary(results: readonly PlanQueueSetAsideStartResult[]): string | null {
  if (!results.length) return null;
  const of = (...outcomes: PlanQueueSetAsideStartResult['outcome'][]): PlanQueueSetAsideStartResult[] => results.filter(({ outcome }) => outcomes.includes(outcome));
  const names = (rows: readonly PlanQueueSetAsideStartResult[]): string => new Intl.ListFormat('en-GB').format(rows.map(({ workspaceCwd }) => projectName(workspaceCwd)));
  const started = of('started'), joined = of('joined'), included = of('already-active');
  return [
    ...(started.length ? [`Started following ${pluralise(started.reduce((sum, { jobs }) => sum + jobs, 0), 'job')} in ${names(started)}.`] : []),
    ...(joined.length ? [`Added ${pluralise(joined.reduce((sum, { added }) => sum + added, 0), 'job')} in ${names(joined)}.`] : []),
    ...(included.length ? [`Every set-aside job in ${names(included)} was already included.`] : []),
    ...of('paused', 'empty').map(({ workspaceCwd, message }) => `${projectName(workspaceCwd)}: ${message ?? 'Nothing was started.'}`),
    ...of('failed').map(({ workspaceCwd, message }) => `${projectName(workspaceCwd)} could not be started. ${message ?? ''}`.trim()),
  ].join(' ');
}
