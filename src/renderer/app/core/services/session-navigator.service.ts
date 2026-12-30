import { Injectable, Injector, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { HistoryRailService } from '../../features/instance-list/history-rail.service';
import { ChatStore } from '../state/chat.store';
import { HistoryStore } from '../state/history.store';
import { InstanceStore } from '../state/instance.store';
import type { Instance } from '../state/instance/instance.types';
import { InstanceStateService } from '../state/instance/instance-state.service';
import { SideChatStore } from '../state/side-chat.store';
import { ComposerFocusService } from './composer-focus.service';
import { NewSessionDraftService } from './new-session-draft.service';
import { ToastService } from './toast.service';

@Injectable({ providedIn: 'root' })
export class SessionNavigator {
  private readonly injector = inject(Injector);
  private openRequests = 0;
  private readonly pendingReveal = signal<{ kind: 'live' | 'history'; id: string } | null>(null);

  /** A notice can arrive before the home page has mounted its session list. */
  takeRailReveal() {
    const target = this.pendingReveal();
    if (target) this.pendingReveal.set(null);
    return target;
  }

  /** Opens what a notice is about: usually a session, but a loop can belong to a chat, an automation or a campaign.
   * `leadId` is the session a helper agent works for, for a window that never saw the helper close. */
  openSession(id: string, leadId?: string): void {
    this.openRequests += 1;
    this.pendingReveal.set(null);
    const page = id.startsWith('automation:') ? '/automations' : id.startsWith('campaign:') ? '/campaigns' : '/';
    if (page === '/' && !this.openListed(id)) void this.openUnlisted(id, leadId);
    void this.injector.get(Router).navigate([page]);
  }

  /** Opens a sidechat, session or chat the window already lists. */
  private openListed(id: string): boolean {
    if (this.injector.get(SideChatStore).requestOpenForRuntime(id)) return true;
    const instances = this.injector.get(InstanceStore);
    const history = this.injector.get(HistoryStore);
    const instance = instances.getInstance(id);
    if (instance) {
      if (this.isSideChatRuntime(instance)) return false;
      history.clearSelection();
      instances.setSelectedInstance(id);
      this.pendingReveal.set({ kind: 'live', id });
      return true;
    }
    const chats = this.injector.get(ChatStore);
    if (!chats.chats().some(chat => chat.id === id && !chat.sideChatParentKey)) return false;
    history.clearSelection();
    instances.setSelectedInstance(null);
    void chats.select(id);
    return true;
  }

  private isSideChatRuntime(instance: Instance | undefined): boolean {
    return typeof instance?.metadata?.['sideChatId'] === 'string';
  }

  /**
   * A window that has just opened may not have its lists yet. Otherwise the session has closed: go to the lead of a
   * helper or the session it was reopened as, or show its saved conversation without starting it.
   */
  private async openUnlisted(id: string, leadId: string | undefined): Promise<void> {
    const history = this.injector.get(HistoryStore);
    const instances = this.injector.get(InstanceStore);
    const chats = this.injector.get(ChatStore);
    const sideChats = this.injector.get(SideChatStore);
    const toast = this.injector.get(ToastService);
    const request = this.openRequests;
    const onScreen = () => [instances.selectedInstanceId(), history.previewEntryId(), chats.selectedChatId()].join('|');
    const atStart = onScreen();
    await Promise.all([
      chats.loadChats(),
      sideChats.initialize(),
      history.loadHistory(),
      instances.loading() ? instances.refreshInstances() : undefined,
    ]);
    // Opening something else while these load wins over this one.
    if (request !== this.openRequests || onScreen() !== atStart || this.openListed(id)) return;

    const closed = this.injector.get(InstanceStateService);
    let target = id;
    const ownLead = closed.closedSession(id) ? closed.closedSession(id)?.parentId : leadId;
    for (let lead = ownLead; lead; lead = closed.closedSession(lead)?.parentId) target = lead;
    if (target !== id && this.openListed(target)) return;
    if (this.isSideChatRuntime(instances.getInstance(target))) {
      toast.show('Could not open this sidechat. Try again from its session.', 'error');
      return;
    }

    const closedThread = closed.closedSession(target)?.threadId;
    const entry = history.entries()
      .filter(candidate => candidate.originalInstanceId === target || (!!closedThread && candidate.historyThreadId === closedThread))
      .sort((a, b) => b.endedAt - a.endedAt)[0];
    const thread = entry?.historyThreadId ?? closedThread;
    if (thread && sideChats.requestOpenForThread(thread)) return;
    const reopened = thread ? instances.instances().find(instance => instance.historyThreadId === thread
      && instance.status !== 'terminated' && instance.status !== 'superseded') : undefined;
    if (reopened && this.openListed(reopened.id)) return;
    if (!entry) {
      toast.show(history.error()
        ? 'Could not read History, so that session could not be opened. Try again.'
        : 'That session has closed and could not be found in History.', 'error');
      return;
    }
    const selected = instances.selectedInstanceId();
    if (!await history.loadConversation(entry.id, { selectForPreview: true })) {
      toast.show('Could not open that closed session. Try again from History.', 'error');
      return;
    }
    if (request !== this.openRequests || instances.selectedInstanceId() !== selected
      || history.previewEntryId() !== entry.id) return;
    const rail = this.injector.get(HistoryRailService);
    rail.clearThreadUnread(entry);
    rail.markHistoryEntriesSeen([entry]);
    instances.setSelectedInstance(null);
    this.pendingReveal.set({ kind: 'history', id: entry.id });
  }

  /**
   * Opens the new-session screen for a project with `text` in its message box, ready for the user to carry on typing.
   * Nothing is sent. Text already waiting there is kept above it, and opening the same `text` again adds nothing.
   */
  openNewSessionAbout(text: string, workingDirectory: string, nodeId: string | null): void {
    const draft = this.injector.get(NewSessionDraftService);
    this.injector.get(ChatStore).deselect();
    this.injector.get(HistoryStore).clearSelection();
    draft.open(workingDirectory, nodeId);
    const waiting = draft.prompt().trimEnd();
    if (!waiting.includes(text)) draft.setPrompt(`${waiting ? `${waiting}\n\n` : ''}${text}\n\n`);
    this.injector.get(InstanceStore).setSelectedInstance(null);
    this.injector.get(ComposerFocusService).request('new');
    void this.injector.get(Router).navigate(['/']);
  }
}
