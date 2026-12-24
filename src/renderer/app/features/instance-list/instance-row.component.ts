/**
 * Instance Row Component - Single instance in the hierarchical tree list
 */

import {
  afterRenderEffect,
  Component,
  ElementRef,
  input,
  output,
  computed,
  inject,
  effect,
  viewChild,
  ChangeDetectionStrategy,
} from '@angular/core';
import { Instance, InstanceStore } from '../../core/state/instance.store';
import { isTerminalStatus } from '../../core/state/instance/instance-messaging-queue-utils';
import { AioTooltipDirective } from '../../shared/tooltip/aio-tooltip.directive';
import { RemoteNodeStore } from '../../core/state/remote-node.store';
import { MobilePeopleStore } from '../../core/state/mobile-people.store';
import { memberProfileIdOf } from '../../../../shared/utils/mobile-profile-stamp';
import { ToolLoopAlertStore } from '../../core/state/tool-loop-alert.store';
import { isRemoteNodeOnline } from '../../core/state/remote-node-connectivity';
import { SideChatStore } from '../../core/state/side-chat.store';
import { SessionHoverDetailsComponent } from './session-hover-details.component';
import type { SideChatParentRef } from '../../../../shared/types/side-chat.types';
import { sideChatRowBadge } from '../side-chat/side-chat-badge';
import { computerName, providerName } from '../../../../shared/display-names';
import { NeedsYouStore } from '../workboard/needs-you.store';
import { sessionRowState } from './session-row-state';
import {
  describeInstanceStatus,
  presentInstanceStatus,
} from '../../../../shared/attention/instance-status-presentation';

@Component({
  selector: 'app-instance-row',
  standalone: true,
  imports: [AioTooltipDirective, SessionHoverDetailsComponent],
  templateUrl: './instance-row.component.html',
  styleUrl: './instance-row.component.scss',
  styles: [
    '.activity-line { display: block; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-muted); font-size: 11px; }',
    '.needs-you-reason { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; color: var(--warning-color); font-size: 11px; line-height: 1.35; }',
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class InstanceRowComponent {
  private readonly instances = inject(InstanceStore);
  private readonly remoteNodeStore = inject(RemoteNodeStore);
  private readonly toolLoopAlerts = inject(ToolLoopAlertStore);
  private readonly sideChatStore = inject(SideChatStore);
  private readonly mobilePeople = inject(MobilePeopleStore);
  private readonly needsYouStore = inject(NeedsYouStore);

  // Required inputs
  instance = input.required<Instance>();
  displayTitle = input<string | null>(null);

  // Hierarchy inputs
  depth = input<number>(0);
  hasChildren = input<boolean>(false);
  childCount = input<number | null>(null);
  descendantNeedsYou = input(0);
  /** Plain words for why this session is in Needs you; null when it isn't. */
  needsYouReason = input<string | null>(null);
  isExpanded = input<boolean>(false);
  isLastChild = input<boolean>(false);
  parentChain = input<boolean[]>([]);

  // Selection state
  private readonly row = viewChild.required<ElementRef<HTMLElement>>('row');
  isSelected = input<boolean>(false);
  lastActivityLabel = input<string | null>(null);

  // Drag state
  isDraggable = input<boolean>(false);

  /** True when this session has a non-terminal Loop Mode run (running or
   *  paused). Drives a distinct spinner ring so a looping session reads as
   *  busy in the rail even when the underlying CLI is briefly idle between
   *  iterations. */
  isLooping = input<boolean>(false);

  // Outputs
  instanceSelect = output<string>();
  terminate = output<string>();
  restart = output<string>();
  toggleExpand = output<string>();
  contextMenu = output<{ event: MouseEvent; instance: Instance; displayTitle: string }>();
  readonly resolvedDisplayTitle = computed(() => this.displayTitle()?.trim() || this.instance().displayName);
  readonly resolvedChildCount = computed(() => this.childCount() ?? this.instance().childrenIds?.length ?? 0);

  readonly hasPendingApproval = computed(() =>
    (this.instance().pendingApprovalCount ?? 0) > 0
  );

  /** The chip beside a pending permission request reads like the status that asks for it. */
  readonly approvalChipLabel = computed(() => presentInstanceStatus(
    this.instance().status === 'waiting_for_input' ? 'waiting_for_input' : 'waiting_for_permission').label);
  /** A question is never called an approval: the chip says which of the two is waiting. */
  readonly approvalChipTooltip = computed(() => this.instance().status === 'waiting_for_input'
    ? 'This session has a question waiting for your answer' : 'This session is waiting for you to approve something');

  readonly hasDiffStats = computed(() => {
    const stats = this.instance().diffStats;
    return stats && (stats.totalAdded > 0 || stats.totalDeleted > 0)
      && this.instance().status !== 'error';
  });

  readonly diffStatsLabel = computed(() => {
    const stats = this.instance().diffStats;
    if (!stats) return { added: '', deleted: '' };
    return {
      added: stats.totalAdded > 0 ? `+${stats.totalAdded}` : '',
      deleted: stats.totalDeleted > 0 ? `-${stats.totalDeleted}` : '',
    };
  });

  readonly hasUnreadCompletion = computed(() => !!this.instance().hasUnreadCompletion);

  /** The one state this row shows; Finished and Failed last until the session is opened. */
  readonly rowState = computed(() => sessionRowState({
    needsYou: this.needsAttention() || this.needsYouStore.sessionIds().has(this.instance().id),
    working: this.isRunning() || this.waitsInBackground(),
    status: this.instance().status,
    unread: this.hasUnreadCompletion(),
  }));

  private readonly sideChatParent = computed<SideChatParentRef>(() => ({
    kind: 'session',
    historyThreadId: this.instance().historyThreadId,
    originNodeId: this.instance().workerNodeId ?? null,
  }));

  /**
   * This session's sidechat activity, so answers stay discoverable with the
   * panel closed. Needing action outranks unread, which outranks running.
   */
  readonly sideChatBadge = computed(() =>
    sideChatRowBadge(this.sideChatStore.attentionFor(this.sideChatParent())));

  openSideChats(event: Event): void {
    event.stopPropagation();
    const attention = this.sideChatStore.attentionFor(this.sideChatParent());
    this.sideChatStore.requestOpen(this.sideChatParent(), attention?.targetChatId ?? null);
  }

  /**
   * True when this session was spawned by a scheduled automation. Detected via
   * durable instance metadata rather than the "Automation: …" displayName, which
   * AI auto-titling can overwrite. Drives the small clock indicator in the rail.
   */
  readonly isAutomation = computed(() => Boolean(this.instance().metadata?.['automationId']));

  /** Set when the session was started from another person's phone. */
  private readonly mobileProfileId = computed(() => memberProfileIdOf(this.instance().metadata) ?? null);

  /** Whose session this is, when it belongs to someone other than the owner. */
  readonly memberName = computed(() => {
    const profileId = this.mobileProfileId();
    return profileId ? this.mobilePeople.nameOf(profileId) ?? 'Another person' : null;
  });

  constructor() {
    // A banner can select a row outside the viewport or inside a closed project.
    // Track selection alone so incoming messages don't pull the list back.
    afterRenderEffect({ write: () => {
      if (this.isSelected()) {
        this.row().nativeElement.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    } });

    effect(() => {
      if (this.mobileProfileId()) void this.mobilePeople.ensureLoaded();
    });
  }

  /**
   * True when this session was spawned by the Plan Queue coordinator as a
   * triage, worker, or verifier instance. Detected via durable instance
   * metadata, the same mechanism `isAutomation` uses. Drives a small
   * provenance marker in the rail so a Plan Queue session reads as such
   * alongside the automation clock indicator.
   */
  readonly planQueueRole = computed(() => {
    const role = this.instance().metadata?.['planQueueRole'];
    return role === 'worker' || role === 'verifier' || role === 'triage' ? role : null;
  });

  readonly planQueueRoleLabel = computed(() => {
    switch (this.planQueueRole()) {
      case 'worker':
        return 'Plan Queue worker';
      case 'verifier':
        return 'Plan Queue verifier';
      case 'triage':
        return 'Plan Queue triage';
      default:
        return '';
    }
  });

  readonly diffTooltip = computed(() => {
    const stats = this.instance().diffStats;
    if (!stats || Object.keys(stats.files).length === 0) return '';
    const lines: string[] = [];
    for (const entry of Object.values(stats.files)) {
      const a = entry.added > 0 ? `+${entry.added}` : '';
      const d = entry.deleted > 0 ? `-${entry.deleted}` : '';
      lines.push(`${entry.path}  ${a} ${d}`.trim());
    }
    return lines.join('\n');
  });

  readonly providerVisual = computed(() => {
    const { provider, currentModel } = this.instance();
    // OpenCode reads "MiMo" only when the session's model proves it is the MiMo plan.
    const label = providerName(provider, { model: currentModel });
    switch (provider) {
      case 'claude':
        return { icon: 'anthropic', color: '#D97706', label } as const;
      case 'codex':
        return { icon: 'openai', color: '#10A37F', label } as const;
      case 'antigravity':
        return { icon: 'google', color: '#00B8D4', label } as const;
      case 'copilot':
        return { icon: 'github', color: '#B89A66', label } as const;
      case 'ollama':
        return { icon: 'ollama', color: '#7dd3fc', label } as const;
      case 'cursor':
        // Light neutral keeps Cursor's monochrome mark visible on dark surfaces.
        return { icon: 'cursor', color: '#E5E7EB', label } as const;
      case 'grok':
        return { icon: 'grok', color: '#1DA1F2', label } as const;
      case 'opencode':
        return { icon: 'opencode', color: '#D4D4D8', label } as const;
      default:
        return { icon: 'default', color: '#9CA3AF', label } as const;
    }
  });

  /** Words, colour and dot behaviour for the session's status come from the one status presenter. */
  private readonly statusPresentation = computed(() => {
    const { status, waitReason } = this.instance();
    return presentInstanceStatus(status, waitReason);
  });
  /**
   * N2 — a critical tool loop wants a person as much as a blocked prompt does,
   * and it happens mid-turn, so the two prior statuses could never show it: the
   * session looks busy, which is exactly what a loop looks like from outside.
   */
  readonly hasToolLoopAlert = computed(() =>
    this.toolLoopAlerts.hasCriticalAlert(this.instance().id));

  readonly needsAttention = computed(() =>
    this.statusPresentation().needsYou || this.hasToolLoopAlert()
  );
  /** Mid-turn or in a loop run: the two reasons for a spinning ring. */
  private readonly isRunning = computed(() =>
    this.isLooping() || this.statusPresentation().inProgress
  );
  /** Idle between turns while the provider still owns a background shell or agent, or Claude has a wake-up set. */
  private readonly waitsInBackground = computed(() => {
    const { status, backgroundWork, wakeupDueAt } = this.instance();
    return ((backgroundWork?.count ?? 0) > 0 || wakeupDueAt !== undefined) && (status === 'idle' || status === 'ready');
  });
  /** Every ring on the badge is the Working state, so none shows beside the Needs-you dot. */
  readonly showActivitySpinner = computed(() => this.rowState() === 'working' && this.isRunning());
  readonly showLoopRing = computed(() => this.rowState() === 'working' && this.isLooping());
  readonly isHibernated = computed(() => this.instance().status === 'hibernated');
  /**
   * Idle between turns, but the provider still owns a background shell or
   * agent, or Claude has set itself a wake-up. Not finished, not busy, and not
   * waiting on the user, so it gets its own indicator rather than borrowing the
   * spinner or the amber dot.
   */
  readonly isWaitingOnBackgroundWork = computed(() =>
    this.rowState() === 'working' && !this.isRunning() && this.waitsInBackground()
  );
  private readonly backgroundWorkLabel = computed(() => {
    const { backgroundWork: work, wakeupDueAt } = this.instance();
    const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const hasTasks = (work?.count ?? 0) > 0;
    const parts: string[] = [];
    if (work && hasTasks) {
      const tasks = work.count === 1 ? '1 background task' : `${work.count} background tasks`;
      parts.push(`Waiting on ${tasks} (since ${time(work.since)})`);
    }
    if (wakeupDueAt !== undefined) {
      parts.push(`${hasTasks ? 'wakes up' : 'Waiting to wake up'} at ${time(wakeupDueAt)}`);
    }
    return parts.join(' · ');
  });
  readonly isRemote = computed(() =>
    this.instance().executionLocation?.type === 'remote',
  );

  readonly remoteNodeId = computed(() => {
    const loc = this.instance().executionLocation;
    return loc?.type === 'remote' ? loc.nodeId : '';
  });

  /** The computer's own name, or a plain description when it has none. Never a raw node id. */
  readonly remoteNodeName = computed(() => {
    const nodeId = this.remoteNodeId();
    if (!nodeId) return '';
    const node = this.remoteNodeStore.nodeById(nodeId);
    return computerName({ name: node?.name, platform: node?.platform });
  });

  readonly remoteNodeDisconnected = computed(() => {
    const nodeId = this.remoteNodeId();
    if (!nodeId) return false;
    const node = this.remoteNodeStore.nodeById(nodeId);
    return !node || !isRemoteNodeOnline(node);
  });

  /**
   * The badge's visible text must say the node is offline. Before this it showed
   * the node NAME in both states and signalled "disconnected — session may be
   * interrupted" through an amber class plus a hover tooltip only: colour alone
   * for a sighted user (WCAG 1.4.1), and nothing at all for a keyboard or
   * screen-reader user, who cannot reach a hover on a non-focusable span.
   */
  readonly remoteNodeBadgeLabel = computed(() =>
    (this.remoteNodeDisconnected() ? `${this.remoteNodeName()} · offline` : this.remoteNodeName()));

  readonly remoteNodeBadgeTitle = computed(() => {
    const name = this.remoteNodeName();
    return this.remoteNodeDisconnected()
      ? `${name} is offline — this session may be interrupted`
      : `Running on ${name}`;
  });

  readonly activityLabel = computed(() => {
    const base = this.statusActivityLabel();
    if (this.hasToolLoopAlert()) {
      // Leads, because it is the reason the row is asking for attention. The
      // underlying status ("Working") is true and actively misleading on its
      // own here — a looping session looks busy.
      return base ? `Repeating itself · ${base}` : 'Repeating itself';
    }
    if (this.isLooping()) {
      // Surface the loop in the tooltip so the violet ring isn't a mystery.
      // When the underlying status also has a label (e.g. "Working"), append
      // it so we communicate both layers — "Loop running · Working".
      return base ? `Loop running · ${base}` : 'Loop running';
    }
    return base;
  });

  /**
   * UX3 — the leading indicator is a coloured dot doing four jobs at once
   * (provider, activity, hibernated, looping). One structured string names all
   * of them, and doubles as the accessible name so the dot is never
   * colour-only (UX2.2 / G41).
   */
  readonly leadingIndicatorTooltip = computed(() => {
    const parts: string[] = [this.providerVisual().label];
    // A problem reaches none of the computeds below — `needsAttention`,
    // `isRunning` and `isHibernated` all exclude it — so before this
    // an errored instance was announced as just "Claude" and shown as an
    // 8%-opacity red row tint. Colour alone, for the one state a user most
    // needs to notice.
    // A session that is asleep or parked on a usage limit looks idle by status,
    // so the presenter's wait-aware words are what tell the two apart.
    const presentation = this.statusPresentation();
    const settledAsleep = presentation.label === 'Asleep' && !presentation.inProgress;
    if (presentation.label === 'Problem' || settledAsleep) parts.push(describeInstanceStatus(presentation));
    else if (this.needsAttention() || this.isRunning()) parts.push(this.activityLabel());
    else if (this.isWaitingOnBackgroundWork()) parts.push(this.backgroundWorkLabel());
    return parts.filter(Boolean).join(' · ');
  });

  /**
   * The row's own accessible name. It carries the two states that otherwise
   * exist only as a CSS tint, so a screen-reader user learns them on landing
   * rather than by hovering something they cannot hover:
   *  - `error`, previously an 8%-opacity red background and nothing else;
   *  - `yoloMode`, previously a 14%-opacity inset border and nothing else —
   *    and it means tool calls run without asking, which is exactly the kind of
   *    thing a user should not have to infer from a border tint.
   * The row is one button, so the marks inside it (the Finished dot, the
   * waiting ring) are only heard through this name.
   */
  readonly activityLine = computed(() => ['busy', 'processing', 'thinking_deeply'].includes(this.instance().status)
    ? this.instances.liveActivities().get(this.instance().id) ?? null : null);

  readonly rowAriaLabel = computed(() => {
    const states: string[] = [];
    if (this.statusPresentation().label === 'Problem') states.push('problem');
    if (this.instance().yoloMode) states.push('auto-approve mode');
    if (this.needsYouReason()) states.push(`needs you: ${this.needsYouReason()}`);
    if (this.rowState() === 'finished') states.push('finished, not opened yet');
    if (this.isWaitingOnBackgroundWork()) {
      const waiting = this.backgroundWorkLabel();
      states.push(waiting.charAt(0).toLowerCase() + waiting.slice(1));
    }
    if (this.activityLine()) states.push(this.activityLine()!);
    const suffix = states.length > 0 ? ` — ${states.join(', ')}` : '';
    return `Select session ${this.resolvedDisplayTitle()}${suffix}`;
  });

  /** UX3: the tooltip and the accessible name are one string. */
  readonly expandTooltip = computed(() =>
    `${this.isExpanded() ? 'Collapse' : 'Expand'} child sessions`);

  /**
   * Only a root session is archived on close (`archiveRootConversation()` bails
   * on `parentId`), and this same row template renders every child in the tree,
   * so the history half of the sentence has to be earned per row. The live
   * helper count arrives as an argument (template `@let`) so the wording below
   * stays statically readable to the ui-hints measurement while the count
   * itself remains live.
   */
  closeTooltip(helperCount: number): string {
    const base = this.instance().parentId
      ? 'Close session — stops this child agent and removes it from the tree'
      : 'Close session — stops the agent and moves this session to history';
    return helperCount
      ? `${base}. Choose whether to close its ${helperCount} helper ${helperCount === 1 ? 'session' : 'sessions'} too.`
      : base;
  }

  /** Direct helper sessions the close dialog would ask about — live children only. */
  readonly closeHelperCount = computed(() => {
    const children = new Set(this.instance().childrenIds ?? []);
    return children.size ? this.instances.instances().filter(child => children.has(child.id) && !isTerminalStatus(child.status)).length : 0;
  });

  /** Every provider keeps the conversation on restart: native resume, or a replayed transcript. */
  readonly restartLabel = 'Restart and resume the conversation';

  /** Said only while the session is doing something or waiting on you; a settled row stays quiet. */
  private readonly statusActivityLabel = computed(() => {
    const presentation = this.statusPresentation();
    return presentation.inProgress || presentation.needsYou ? describeInstanceStatus(presentation) : '';
  });

  /**
   * Enter or Space on the row (or its focusable name) opens the session. The
   * row's buttons (close, restart, expand) sit inside it, so their key presses
   * bubble here too; opening the session then would also move the cursor into
   * its message box, behind the close confirmation.
   */
  onRowKey(event: Event): void {
    if (event.target instanceof Element && event.target.closest('button')) {
      return;
    }
    this.instanceSelect.emit(this.instance().id);
  }

  onTerminate(event: Event): void {
    event.stopPropagation();
    this.terminate.emit(this.instance().id);
  }

  onRestart(event: Event): void {
    event.stopPropagation();
    this.restart.emit(this.instance().id);
  }

  onToggleExpand(event: Event): void {
    event.stopPropagation();
    this.toggleExpand.emit(this.instance().id);
  }

  onContextMenu(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.contextMenu.emit({
      event,
      instance: this.instance(),
      displayTitle: this.resolvedDisplayTitle(),
    });
  }
}
