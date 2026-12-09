/**
 * Workspace Rail - a slim icon rail for global destinations.
 *
 * copilot_todo.md items 6 & 7: lifts global navigation out of the wide
 * session sidebar into a persistent, tooltip-first rail, and gives the
 * control plane a clear, always-visible entry point instead of hiding it
 * behind a "More…" affordance.
 */

import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { countBadgeText, TOOLS_MENU_NAME, WORK_PAGE_NAME } from '../../../../shared/display-names';
import { AutomationStore } from '../../core/state/automation.store';
import { SideChatStore } from '../../core/state/side-chat.store';
import { ActionDispatchService } from '../../core/services/action-dispatch.service';
import { TerminalDrawerStore } from '../../core/state/terminal-drawer.store';
import { ContextMenuComponent, type ContextMenuItem } from '../../shared/components/context-menu/context-menu.component';
import { NeedsYouStore } from '../workboard/needs-you.store';
import { AioTooltipDirective } from '../../shared/tooltip/aio-tooltip.directive';
import { copyFor } from '../../shared/tooltip/tooltip-copy';
import { AppIconButtonDirective } from '../../shared/tooltip/icon-button.directive';

@Component({
  selector: 'app-workspace-rail',
  standalone: true,
  imports: [RouterLink, RouterLinkActive, ContextMenuComponent, AppIconButtonDirective, AioTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav class="workspace-rail" aria-label="Workspace navigation">
      <div class="rail-section">
        <a class="rail-btn" routerLink="/work" routerLinkActive="active"
          [appTooltip]="needsYouTooltip"
          [attr.aria-label]="needsYouCount() ? workName + ': ' + needsYouCount() + ' waiting' : workName + ': nothing waiting'">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 4h16l2 12v4H2v-4L4 4Z"/><path d="M2 16h6l2 3h4l2-3h6"/></svg>
          @if (needsYouCount() > 0) { <span class="rail-badge" aria-hidden="true">{{ badgeText(needsYouCount()) }}</span> }
        </a>
        <button
          type="button"
          class="rail-btn"
          appTooltipPosition="after"
          (click)="findSession()"
          [appTooltip]="findSessionTooltip"
          aria-label="Search"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7" /><path d="m20 20-3.8-3.8" />
          </svg>
        </button>

        <a
          class="rail-btn"
          appTooltipPosition="after"
          routerLink="/automations"
          routerLinkActive="active"
          appTooltip="Scheduled and recurring agent runs"
          aria-label="Automations"
          aria-haspopup="menu"
          [attr.aria-expanded]="automationsMenuVisible() ? 'true' : 'false'"
          (contextmenu)="onAutomationsContextMenu($event)"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" />
          </svg>
          @if (unreadAutomations() > 0) {
            <span class="rail-badge">{{ unreadAutomations() > 99 ? '99+' : unreadAutomations() }}</span>
          }
        </a>

        <a
          class="rail-btn"
          appTooltipPosition="after"
          routerLink="/plan-queue"
          routerLinkActive="active"
          appIconButton="Plan Queue"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3" y="4" width="18" height="4" rx="1" /><rect x="3" y="10" width="18" height="4" rx="1" /><path d="M8 18l3 3 3-3" />
          </svg>
        </a>

        <a
          class="rail-btn"
          appTooltipPosition="after"
          routerLink="/browser"
          routerLinkActive="active"
          appTooltip="Managed Browser Gateway profiles"
          aria-label="Browser"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3" y="4" width="18" height="14" rx="2" /><path d="M8 20h8" /><path d="M12 18v2" />
          </svg>
        </a>

      </div>

      <div class="rail-spacer"></div>

      <div class="rail-section">
        <button
          type="button"
          class="rail-btn"
          appTooltipPosition="after"
          [class.active]="controlPlaneOpen()"
          [attr.aria-expanded]="controlPlaneOpen()"
          (click)="toggleControlPlane.emit()"
          [appTooltip]="toolsName" [appTooltipShowWhenExpanded]="true"
          [attr.aria-label]="toolsName"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3" y="3" width="18" height="18" rx="2" /><path d="M14 3v18" />
          </svg>
        </button>

        <button
          type="button"
          class="rail-btn"
          appTooltipPosition="after"
          [class.active]="sideChatOpen()"
          [attr.aria-expanded]="sideChatOpen()"
          (click)="toggleSideChat.emit()"
          (contextmenu)="onSideChatContextMenu($event)"
          (keydown.shift.f10)="onSideChatContextMenu($event)"
          (keydown.contextmenu)="onSideChatContextMenu($event)"
          [appTooltip]="copy('shell.sidechats')" appTooltipShortcut="toggle-side-chat"
          [appTooltipShowWhenExpanded]="true"
          data-testid="sidechat-toggle"
          data-ui-hints-exempt="local-key"
          [attr.aria-label]="sideChatButtonLabel()"
          aria-haspopup="menu"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
            <path d="M13 3v18" />
          </svg>
          @if (sideChatAttentionBadge() > 0) {
            <span class="rail-badge" aria-hidden="true">{{ sideChatAttentionBadge() > 99 ? '99+' : sideChatAttentionBadge() }}</span>
          } @else if (sideChatRunning() > 0) {
            <span class="rail-activity-dot" aria-hidden="true"></span>
          }
        </button>

        @if (sideChatAttentionFailed()) {
          <button
            type="button"
            class="rail-btn rail-btn--alert"
            aria-haspopup="menu"
            [attr.aria-expanded]="sideChatMenuVisible()"
            (click)="onSideChatContextMenu($event)"
            appIconButton="Sidechat activity did not load. Open to try again."
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 9v4" /><path d="M12 17h.01" /><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
            </svg>
          </button>
        }

        @if (terminalDrawer.isAvailable()) {
          <button
            type="button"
            class="rail-btn"
            appTooltipPosition="after"
            [class.active]="terminalDrawer.isOpen()"
            [attr.aria-expanded]="terminalDrawer.isOpen()"
            (click)="terminalDrawer.toggle()"
            [appIconButton]="copy('shell.remoteTerminal')" [appTooltipShowWhenExpanded]="true"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="3" y="4" width="18" height="16" rx="2" /><path d="m7 9 3 3-3 3" /><path d="M13 15h4" />
            </svg>
          </button>
        }

        <button
          type="button"
          class="rail-btn"
          appTooltipPosition="after"
          (click)="historyClicked.emit()"
          appIconButton="History"
          appTooltipShortcut="toggle-history"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 3v5h5" /><path d="M3.05 13A9 9 0 1 0 6 5.3L3 8" /><path d="M12 7.5v5l4 2" />
          </svg>
        </button>

        <button
          type="button"
          class="rail-btn"
          appTooltipPosition="after"
          (click)="settingsClicked.emit()"
          appIconButton="Settings"
          appTooltipShortcut="toggle-settings"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      </div>
    </nav>
    <app-context-menu
      [items]="automationsMenuItems()"
      [x]="automationsMenuX()"
      [y]="automationsMenuY()"
      [visible]="automationsMenuVisible()"
      (closed)="closeAutomationsMenu()"
    />
    <app-context-menu
      [items]="sideChatAttentionItems()"
      [x]="sideChatMenuX()"
      [y]="sideChatMenuY()"
      [visible]="sideChatMenuVisible()"
      (closed)="closeSideChatMenu()"
    />
  `,
  styleUrl: './workspace-rail.component.scss',
})
export class WorkspaceRailComponent {
  private readonly actions = inject(ActionDispatchService);
  readonly findSessionTooltip = copyFor('findSession');
  findSession(): void { void this.actions.dispatch('open-session-picker'); }
  protected readonly copy = copyFor;
  readonly needsYouCount = inject(NeedsYouStore).count;
  protected readonly workName = WORK_PAGE_NAME;
  protected readonly badgeText = countBadgeText;
  protected readonly toolsName = TOOLS_MENU_NAME;
  readonly needsYouTooltip = copyFor('rail.work');
  private readonly automationStore = inject(AutomationStore);
  private readonly sideChatStore = inject(SideChatStore);
  protected readonly terminalDrawer = inject(TerminalDrawerStore);

  /** Whether the control plane is currently open (drives the active state). */
  readonly controlPlaneOpen = input(false);
  /** Whether the side-chat panel is currently open (drives the active state). */
  readonly sideChatOpen = input(false);

  readonly toggleControlPlane = output<void>();
  readonly toggleSideChat = output<void>();
  readonly historyClicked = output<void>();
  readonly settingsClicked = output<void>();

  readonly unreadAutomations = this.automationStore.unreadCount;

  /** Conversations with unread answers or needing action, across every session. */
  readonly sideChatAttentionBadge = this.sideChatStore.attentionBadgeCount;

  readonly sideChatRunning = computed(() =>
    this.sideChatStore.attentionList().reduce((sum, entry) => sum + entry.running, 0));

  readonly sideChatButtonLabel = computed(() => {
    const attention = this.sideChatAttentionBadge();
    const running = this.sideChatRunning();
    const parts = ['Sidechats'];
    if (attention > 0) parts.push(`${attention} need a look`);
    if (running > 0) parts.push(`${running} running`);
    return parts.join(', ');
  });

  protected readonly automationsMenuVisible = signal(false);
  protected readonly automationsMenuX = signal(0);
  protected readonly automationsMenuY = signal(0);
  protected readonly automationsMenuItems = computed<ContextMenuItem[]>(() => [
    {
      id: 'clear-notifications',
      label: 'Clear notifications',
      disabledReason: this.unreadAutomations() === 0 ? 'There are no unread automation notices.' : undefined,
      action: () => void this.automationStore.markAllSeen(),
    },
  ]);

  protected readonly sideChatMenuVisible = signal(false);
  protected readonly sideChatMenuX = signal(0);
  protected readonly sideChatMenuY = signal(0);

  /**
   * Global attention list naming parent sessions with sidechat activity. Each
   * entry opens that session's panel on the conversation that needs it.
   */
  protected readonly sideChatAttentionFailed = computed(() => this.sideChatStore.attentionLoadState() === 'error');

  protected readonly sideChatAttentionItems = computed<ContextMenuItem[]>(() => {
    const failed = this.sideChatAttentionFailed();
    const failure: ContextMenuItem[] = failed
      ? [
          { id: 'side-chat-attention-failed', label: 'Sidechat activity did not load', disabled: true, action: () => undefined },
          { id: 'side-chat-attention-retry', label: 'Try again', action: () => this.sideChatStore.retryAttentionLoad() },
        ]
      : [];
    const items = this.sideChatStore.attentionList().map((entry): ContextMenuItem => {
      const parts: string[] = [];
      if (entry.needsAttention > 0) parts.push(`${entry.needsAttention} needs action`);
      if (entry.unread > 0) parts.push(`${entry.unread} unread`);
      if (entry.running > 0) parts.push(`${entry.running} running`);
      const key = entry.parent.kind === 'chat' ? entry.parent.chatId : entry.parent.historyThreadId;
      return {
        id: `side-chat-attention-${key}`,
        label: `${entry.parentTitle ?? 'Unavailable session'} — ${parts.join(', ')}`,
        action: () => this.sideChatStore.requestOpen(entry.parent, entry.targetChatId),
      };
    });
    if (items.length > 0) return [...failure, ...items];
    return failed
      ? failure
      : [{ id: 'no-side-chat-activity', label: 'No sidechat activity', disabledReason: 'No sidechat needs attention right now.', action: () => undefined }];
  });

  protected onAutomationsContextMenu(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.automationsMenuX.set(event.clientX);
    this.automationsMenuY.set(event.clientY);
    this.automationsMenuVisible.set(true);
  }

  protected closeAutomationsMenu(): void {
    this.automationsMenuVisible.set(false);
  }

  protected onSideChatContextMenu(event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    if (event instanceof MouseEvent && event.clientX > 0) {
      this.sideChatMenuX.set(event.clientX);
      this.sideChatMenuY.set(event.clientY);
    } else {
      // Keyboard (Shift+F10 / menu key): anchor beside the button.
      const rect = (event.target as HTMLElement).getBoundingClientRect();
      this.sideChatMenuX.set(rect.right);
      this.sideChatMenuY.set(rect.top);
    }
    this.sideChatMenuVisible.set(true);
  }

  protected closeSideChatMenu(): void {
    this.sideChatMenuVisible.set(false);
  }
}
