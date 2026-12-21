import { DestroyRef, Injectable, effect, inject, signal, untracked } from '@angular/core';
import { runReplyEnding, wasTaughtReplyEnding } from '../../../../shared/automations/run-reply-ending';
import type { AutomationRun, AutomationRunChangedEvent } from '../../../../shared/types/automation.types';
import { isAutomationAttentionStatus } from '../../../../shared/types/instance-status-policy';
import { isGenuineUserPrompt, retainedPromptsMissingFrom } from '../../../../shared/utils/prompt-retention';
import { isTerminalStatus } from '../state/instance/instance-messaging-queue-utils';
import type { Instance } from '../state/instance/instance.types';
import { InstanceStore } from '../state/instance.store';
import { DraftService } from './draft.service';
import { AutomationIpcService } from './ipc/automation-ipc.service';
import { BrowserGatewayIpcService } from './ipc/browser-gateway-ipc.service';
import { InstanceIpcService } from './ipc/instance-ipc.service';
import { MobileGatewayIpcService } from './ipc/mobile-gateway-ipc.service';

/** How long the window may take to catch up with a run's end before the session is left open. */
export const CATCH_UP_LIMIT_MS = 60_000;

/**
 * A run whose session may close: a scheduled job's run that succeeded in its own session after being taught the
 * closing lines (`run-reply-ending.ts`), and that did not report that James must look. Whether its reply really ended
 * with a closing line is read from the session itself (`finishedSessionVerdict`).
 */
export function mayCloseAfter(run: AutomationRun): run is AutomationRun & { instanceId: string } {
  return run.status === 'succeeded'
    && run.instanceId !== null
    && !run.loopRunId
    && wasTaughtReplyEnding(run)
    && run.outcome !== 'partial'
    && run.result?.outcome !== 'needs_attention';
}

export interface FinishedSessionView {
  /** Every session under the job's, at any depth. Closing the job closes them too. */
  helpers: readonly Instance[];
  isOpenOnScreen(id: string): boolean;
  hasUnsentInput(id: string): boolean;
}

/**
 * What to do with the session of a run that may close, as far as this window can tell. `close` it, which files it and its helpers in the closed list
 * with their unread dots, like the × button, only when its last reply ends with a closing line and nothing followed it.
 * `keep` it open for good when it carried on after that reply, when any helper has not ended (an idle helper's report
 * is still on its way to the job, which may act on it), or when it or a helper is on screen, was typed into, has
 * something unsent, needs James, or is still working in the background or waiting to wake up. `wait` while the window
 * catches up. Question cards and browser approvals live in the main process, so `closeUnlessAsking` checks those last.
 */
export function finishedSessionVerdict(instance: Instance | undefined, view: FinishedSessionView): 'close' | 'wait' | 'keep' {
  if (!instance || view.isOpenOnScreen(instance.id) || instance.backgroundWork) return 'keep';
  if (isAutomationAttentionStatus(instance.status) || isTerminalStatus(instance.status)) return 'keep';
  const ending = replyEnding(instance);
  if (ending === 'carried-on') return 'keep';
  if (ending === 'not-yet' || instance.status !== 'idle' || instance.activeTurnId || instance.waitReason) return 'wait';
  if (instance.hasLoadedTranscript !== true || genuinePrompts(instance).length > 1) return 'keep';
  if (view.helpers.some(helper => !ENDED_QUIETLY.has(helper.status))) return 'keep';
  return [instance, ...view.helpers].some(session => holdsSomethingForJames(session, view)) ? 'keep' : 'close';
}

/** A helper closed, cancelled or replaced has ended and been dealt with; a failed one keeps the job open for James. */
const ENDED_QUIETLY = new Set<Instance['status']>(['terminated', 'cancelled', 'superseded']);

function holdsSomethingForJames(session: Instance, view: FinishedSessionView): boolean {
  return view.isOpenOnScreen(session.id) || view.hasUnsentInput(session.id)
    || (isAutomationAttentionStatus(session.status) && !ENDED_QUIETLY.has(session.status))
    || Boolean(session.backgroundWork) || session.wakeupDueAt !== undefined || Boolean(session.pendingApprovalCount)
    || genuinePrompts(session).some(prompt => prompt.metadata?.inputOrigin?.kind === 'person');
}

/**
 * Read by position, never by clock, since a session on another computer stamps its own messages. `carried-on` when a
 * reply with a closing line was followed by more (a background task finishing, a Harness note such as a helper's
 * report, which the runner stores as a system message); `not-yet` when no
 * reply ends with one, which is how a reply that has not reached this window yet looks. Empty replies are skipped, as
 * the runner skips them.
 */
function replyEnding(instance: Instance): 'closing-line' | 'carried-on' | 'not-yet' {
  let laterTurn = false;
  for (let i = instance.outputBuffer.length - 1; i >= 0; i -= 1) {
    const message = instance.outputBuffer[i]!;
    const harnessNote = message.type === 'system'
      && (message.metadata?.['internalInput'] !== undefined || message.metadata?.['source'] === 'orchestration');
    if (message.type !== 'assistant' && message.type !== 'user' && !harnessNote) continue;
    if (message.type === 'assistant' && !message.content.trim()) continue;
    if (message.type === 'assistant' && runReplyEnding(message.content) !== null) return laterTurn ? 'carried-on' : 'closing-line';
    laterTurn = true;
  }
  return 'not-yet';
}

/**
 * Prompts sent into the session other than Harness notices. In the job's session anything beyond its own prompt (James
 * typing, a steer, a resend) means someone took over.
 */
function genuinePrompts(instance: Instance) {
  return [...retainedPromptsMissingFrom(instance.retainedPrompts, instance.outputBuffer), ...instance.outputBuffer]
    .filter(isGenuineUserPrompt);
}

function descendantsOf(id: string, all: readonly Instance[]): Instance[] {
  const found: Instance[] = [];
  const parents = new Set([id]);
  for (let added = true; added;) {
    added = false;
    for (const instance of all) {
      if (instance.parentId && parents.has(instance.parentId) && !parents.has(instance.id)) {
        parents.add(instance.id);
        found.push(instance);
        added = true;
      }
    }
  }
  return found;
}

/**
 * Closes a scheduled job's session once its run has finished with nothing left for James, so finished jobs move into
 * the closed list instead of piling up in the open one. A run that finished while this window was not open is left as
 * it is. Created once at startup.
 */
@Injectable({ providedIn: 'root' })
export class FinishedAutomationSessionCloser {
  private readonly instances = inject(InstanceStore);
  private readonly drafts = inject(DraftService);
  private readonly instanceIpc = inject(InstanceIpcService);
  private readonly browserGateway = inject(BrowserGatewayIpcService);
  /** Sessions whose run may close, until each is closed, kept, or not caught up with in time. */
  private readonly pending = signal<ReadonlySet<string>>(new Set());
  private readonly catchUpTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /**
   * Sessions James opened, dismissed or wrote to on his phone. The phone does not say when he leaves one, so any of
   * these counts as looking at it for good. Job sessions are never reused, so this holds one id per phone visit.
   */
  private readonly touchedOnPhone = signal<ReadonlySet<string>>(new Set());

  constructor() {
    const stopPhone = inject(MobileGatewayIpcService).onCompletionViewed((id) => {
      if (!this.touchedOnPhone().has(id)) this.touchedOnPhone.update(ids => new Set(ids).add(id));
    });
    const unsubscribe = inject(AutomationIpcService).onRunChanged((event) => {
      const { run, updateKind } = event as AutomationRunChangedEvent;
      if (updateKind === 'delivery-evidence' || !mayCloseAfter(run) || this.pending().has(run.instanceId)) return;
      this.pending.update(ids => new Set(ids).add(run.instanceId));
      this.catchUpTimers.set(run.instanceId, setTimeout(() => this.forget([run.instanceId]), CATCH_UP_LIMIT_MS));
    });
    inject(DestroyRef).onDestroy(() => {
      unsubscribe();
      stopPhone();
      for (const timer of this.catchUpTimers.values()) clearTimeout(timer);
    });

    effect(() => {
      const ids = this.pending();
      if (ids.size === 0) return;
      const settled = [...ids].filter(id => {
        const verdict = this.verdict(id);
        if (verdict === 'close') {
          untracked(() => this.closeUnlessAsking(id).catch((error: unknown) => console.warn('[finished-automation-session-closer] close failed', error)));
        }
        return verdict !== 'wait';
      });
      this.forget(settled);
    });
  }

  private verdict(id: string): ReturnType<typeof finishedSessionVerdict> {
    const all = this.instances.instances();
    const selectedId = this.instances.selectedInstanceId();
    const phone = this.touchedOnPhone();
    return finishedSessionVerdict(all.find(instance => instance.id === id), {
      helpers: descendantsOf(id, all),
      isOpenOnScreen: sessionId => sessionId === selectedId || phone.has(sessionId),
      hasUnsentInput: sessionId => this.hasUnsentInput(sessionId),
    });
  }

  /**
   * Closes the job unless it or a helper has a question card or browser approval open, and only if nothing changed
   * here while main was asked. Unable to tell, or kept by either check, it stays open for good.
   */
  private async closeUnlessAsking(id: string): Promise<void> {
    const sessionIds = [id, ...descendantsOf(id, this.instances.instances()).map(helper => helper.id)];
    const asking = await Promise.all(sessionIds.map(async (sessionId) => {
      const [cards, approvals] = await Promise.all([
        this.instanceIpc.listUserActionRequestsForInstance(sessionId),
        this.browserGateway.listApprovalRequests({ instanceId: sessionId, status: 'pending' }),
      ]);
      return !cards.success || !Array.isArray(cards.data) || cards.data.length > 0
        || !approvals.success || (approvals.data?.data ?? []).length > 0;
    }));
    if (!asking.includes(true) && this.verdict(id) === 'close') await this.instances.terminateInstance(id);
  }

  private forget(ids: readonly string[]): void {
    for (const id of ids) {
      clearTimeout(this.catchUpTimers.get(id));
      this.catchUpTimers.delete(id);
    }
    if (ids.some(id => this.pending().has(id))) {
      this.pending.update(current => new Set([...current].filter(id => !ids.includes(id))));
    }
  }

  private hasUnsentInput(id: string): boolean {
    return this.drafts.hasDraft(id) || this.drafts.hasPendingFiles(id) || this.drafts.getPendingFolders(id).length > 0
      || this.instances.getQueuedMessageCount(id) > 0;
  }
}
