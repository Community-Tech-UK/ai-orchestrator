import { Injectable, Injector, inject } from '@angular/core';
import { Router } from '@angular/router';
import { ChatStore } from '../state/chat.store';
import { HistoryStore } from '../state/history.store';
import { InstanceStore } from '../state/instance.store';
import { SideChatStore } from '../state/side-chat.store';
import { ComposerFocusService } from './composer-focus.service';
import { NewSessionDraftService } from './new-session-draft.service';
import { ToastService } from './toast.service';

@Injectable({ providedIn: 'root' })
export class SessionNavigator {
  private readonly injector = inject(Injector);

  openSession(id: string): void {
    const instances = this.injector.get(InstanceStore);
    const openedSideChat = this.injector.get(SideChatStore).requestOpenForRuntime(id);
    if (!openedSideChat) {
      if (typeof instances.getInstance(id)?.metadata?.['sideChatId'] === 'string') {
        this.injector.get(ToastService).show('Could not open this sidechat. Try again from its session.', 'error');
        return;
      }
      instances.setSelectedInstance(id);
    }
    void this.injector.get(Router).navigate(['/']);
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
