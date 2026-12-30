import { ChangeDetectionStrategy, Component, Injector, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import type { LoopAnswerOutstandingPayload } from '@contracts/schemas/loop';
import type { NeedsYouEntry } from '../../../../shared/attention/needs-you';
import type { Automation } from '../../../../shared/types/automation.types';
import { sideChatParentKey } from '../../../../shared/types/side-chat.types';
import { LoopIpcService } from '../../core/services/ipc/loop-ipc.service';
import { SessionNavigator } from '../../core/services/session-navigator.service';
import { SideChatStore } from '../../core/state/side-chat.store';
import { PermissionApprovalsStore } from '../../core/state/permission-approvals.store';
import { LoopQuestionRowComponent } from '../loop/loop-question-row.component';
import { NeedsYouStore } from './needs-you.store';
import { DocReviewStore } from '../doc-review/doc-review.store';
import { MemoryReviewStore } from '../memory-review/memory-review.store';
import { ToolLoopAlertStore } from '../../core/state/tool-loop-alert.store';
import { SessionWatcherStore } from '../../core/state/session-watcher.store';
import { AutomationStore } from '../../core/state/automation.store';
import { TOOL_LOOP_CONTINUE_CONSEQUENCE } from '../../../../shared/tool-loop-summary';

/** Shown beside every "Yes, go ahead": the click approves whatever the agent asked, which is quoted above it. */
const YES_CONSEQUENCE = 'This approves the step the agent asked about.';

/** Only for requests whose title is a bare name; the others already say what they ask. */
const REQUEST_KIND_LABELS: Partial<Record<NeedsYouEntry['source'], string>> = {
  'permission-request': 'Permission request',
  'doc-review': 'Document waiting for your review',
  'memory-review': 'Memory waiting for your review',
  'sidechat': 'Sidechat',
  'automation-note': 'Scheduled job note',
  'mail-fault': 'Problem with email',
};

@Component({
  selector: 'app-needs-you-request-row', standalone: true, imports: [LoopQuestionRowComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (loopItem(); as item) {
      <app-loop-question-row [item]="item" [busy]="busy()" (answerRequested)="answer($event)" />
    } @else {
      <article class="request-row">
        @if (kindLabel(); as label) { <span class="request-kind">{{ label }}</span> }
        <strong class="request-title">{{ entry().title }}</strong>
        @if (entry().detail) { <p>{{ entry().detail }}</p> }
        @if (entry().source === 'tool-loop') { <p>{{ continueConsequence }}</p> }
        @if (yesFlag(); as flag) { <p class="request-closing">{{ flag.closing }}</p> }
        @if (expiry()) { <span class="request-expiry">{{ expiry() }}</span> }
        <div class="request-actions">
          @if (entry().source === 'tool-loop') {
            <button type="button" [attr.aria-label]="(toolLoopStopping() ? 'Stopping' : 'Stop this turn') + ': ' + entry().title" [disabled]="toolLoopStopping()" (click)="stopToolLoop()">{{ toolLoopStopping() ? 'Stopping…' : 'Stop this turn' }}</button>
            <button type="button" [attr.aria-label]="'Let it continue: ' + entry().title" [disabled]="toolLoopStopping()" (click)="letToolLoopContinue()">Let it continue</button>
          }
          @if (yesFlag(); as flag) {
            <button type="button" [attr.aria-label]="'Yes, go ahead: ' + entry().title" [attr.aria-describedby]="consequenceId()" [disabled]="busy()" (click)="answerYes()">Yes, go ahead</button>
            <span class="request-consequence" [id]="consequenceId()">{{ yesConsequence }}</span>
          }
          <button type="button" [attr.aria-label]="openLabel() + ' ' + entry().title" (click)="open()">{{ openLabel() }}</button>
          @if (entry().kind === 'check') { <button type="button" (click)="store.markSeen(entry().key)">Got it</button> }
          @if (entry().source === 'automation-note') {
            @if (canPutBackNote()) {
              <button type="button" [attr.aria-label]="'Put it back: ' + entry().title" [disabled]="busy()" (click)="dismissNote(true)">Put it back</button>
            }
            <button type="button" [attr.aria-label]="'Got it: ' + entry().title" [disabled]="busy()" (click)="dismissNote()">Got it</button>
          }
        </div>
      </article>
    }
    @if (error() ?? toolLoopError(); as message) { <p role="alert">{{ message }}</p> }
  `,
  styles: [`
    .request-row { display:flex; flex-direction:column; gap:4px; padding:12px; border:1px solid var(--border-color); border-radius:var(--radius-md,8px); background:var(--bg-secondary); font-size:12px; }
    .request-kind { color:var(--text-muted); font-size:11px; }
    .request-title { overflow-wrap:anywhere; }
    p { margin:0; color:var(--text-secondary); overflow-wrap:anywhere; }
    .request-expiry { color:var(--text-secondary); }
    .request-closing { white-space:pre-wrap; }
    .request-consequence { align-self:center; color:var(--text-secondary); }
    .request-actions { display:flex; flex-wrap:wrap; gap:4px; margin-top:4px; }
    button { font-size:11px; font-weight:600; padding:3px 10px; border-radius:var(--radius-sm,6px); border:1px solid var(--border-color); background:var(--bg-tertiary); color:var(--text-primary); cursor:pointer; }
    button:hover:not(:disabled) { background:var(--bg-hover); }
    button:disabled { cursor:default; opacity:0.6; }
    button:focus-visible { outline:2px solid var(--border-focus, var(--primary-color)); outline-offset:2px; }
  `],
})
export class NeedsYouRequestRowComponent {
  readonly entry = input.required<NeedsYouEntry>();
  readonly store = inject(NeedsYouStore);
  private readonly ipc = inject(LoopIpcService);
  private readonly navigator = inject(SessionNavigator);
  private readonly router = inject(Router);
  private readonly sidechats = inject(SideChatStore);
  private readonly clock = inject(PermissionApprovalsStore).now;
  private readonly injector = inject(Injector);
  private readonly watcher = inject(SessionWatcherStore);
  readonly busy = signal(false);
  protected readonly continueConsequence = TOOL_LOOP_CONTINUE_CONSEQUENCE;
  protected readonly yesConsequence = YES_CONSEQUENCE;
  /** Ties the consequence line to its button, so a screen reader reads both. */
  protected readonly consequenceId = computed(() => `yes-consequence-${this.entry().key.replace(/[^A-Za-z0-9_-]/g, '-')}`);
  /** The watcher's flag behind a session question, when a plain yes would answer it. Other flags only get Open. */
  readonly yesFlag = computed(() => {
    const entry = this.entry();
    const flag = entry.source === 'session-question' ? this.watcher.flagFor(entry.instanceId) : undefined;
    return flag?.acceptsYes ? flag : null;
  });
  /** Read from the store, so a stop started anywhere (the session bar, the notification centre) disables this too. */
  readonly toolLoopStopping = computed(() => this.entry().source === 'tool-loop'
    && this.injector.get(ToolLoopAlertStore).isStopping(this.entry().instanceId));
  readonly error = signal<string | null>(null);
  /** Tied to the detection it was about (entry version), so a newer one never shows an old failure. */
  private readonly toolLoopErrorState = signal<{ key: string; version: string } | null>(null);
  readonly toolLoopError = computed(() => {
    const state = this.toolLoopErrorState();
    const entry = this.entry();
    return state && state.key === entry.key && state.version === entry.version
      ? 'Could not stop this turn. Open the session and use Stop.' : null;
  });
  readonly loopItem = computed(() => ['loop-question', 'loop-decision'].includes(this.entry().source)
    ? this.store.outstanding().find((item) => `${this.entry().source}:${item.id}` === this.entry().key) ?? null : null);
  /** What kind of request this is, so a bare document title still says what is being asked. */
  readonly kindLabel = computed(() => REQUEST_KIND_LABELS[this.entry().source] ?? null);
  readonly openLabel = computed(() => ['doc-review', 'memory-review'].includes(this.entry().source) ? 'Review' : 'Open');
  readonly expiry = computed(() => {
    const deadline = this.entry().deadlineAt;
    return deadline ? `Expires in ${Math.max(0, Math.ceil((deadline - this.clock()) / 60_000))} min` : '';
  });
  open(): void {
    const entry = this.entry();
    if (entry.kind === 'check') this.store.markSeen(entry.key);
    if (entry.source === 'doc-review') this.injector.get(DocReviewStore).select(entry.key.slice('doc-review:'.length));
    if (entry.source === 'memory-review') void this.injector.get(MemoryReviewStore).select(entry.key.slice('memory-review:'.length));
    if (entry.source === 'sidechat') {
      const target = this.sidechats.attentionList().find((item) => `sidechat:${sideChatParentKey(item.parent)}` === entry.key);
      if (target) this.sidechats.requestOpen(target.parent, target.targetChatId);
      void this.router.navigateByUrl('/');
    } else if (entry.source === 'automation-note') this.openNoteSession();
    else if (entry.instanceId) this.navigator.openSession(entry.instanceId);
    else if (entry.route) void this.router.navigateByUrl(entry.route);
  }
  /** Same as Stop in the session; the entry leaves the list once the alert is cleared. */
  async stopToolLoop(): Promise<void> {
    const { instanceId, key, version } = this.entry();
    if (!instanceId) return;
    this.toolLoopErrorState.set(null);
    try {
      if (!await this.injector.get(ToolLoopAlertStore).stopTurn(instanceId)) this.toolLoopErrorState.set({ key, version });
    } catch { this.toolLoopErrorState.set({ key, version }); }
  }
  letToolLoopContinue(): void {
    const instanceId = this.entry().instanceId;
    this.toolLoopErrorState.set(null);
    if (instanceId) this.injector.get(ToolLoopAlertStore).letContinue(instanceId);
  }
  /** The user's own yes. The entry leaves the list when main clears the flag. */
  async answerYes(): Promise<void> {
    const flag = this.yesFlag();
    if (!flag || this.busy()) return;
    this.busy.set(true); this.error.set(null);
    try { this.error.set(await this.watcher.answerYes(flag)); }
    catch { this.error.set('Could not send your answer.'); }
    finally { this.busy.set(false); }
  }
  /** A note about something Harness changed in the job (its model, or its instructions) can be undone as well as dismissed. */
  protected readonly canPutBackNote = computed(() => ['model-moved', 'instructions-changed'].includes(this.entry().noteKind ?? ''));
  /** The scheduled job this note is on. */
  private noteJob(noteId: string): Automation | undefined {
    return this.injector.get(AutomationStore).automations().find(item => item.notes?.some(note => note.id === noteId));
  }
  /** A session in the job's own project, with the note quoted in the message box, so the user can ask about it or say what to do. */
  private openNoteSession(): void {
    const job = this.noteJob(this.entry().key.slice('automation-note:'.length));
    if (!job) return;
    this.navigator.openNewSessionAbout(`About the scheduled job "${job.name}". Harness left me this note:\n\n> ${this.entry().title}`,
      job.action.workingDirectory, job.action.forceNodeId ?? null);
  }
  /** Dismisses the job's note, undoing the change it describes when `putBack`; the entry leaves the list once the refreshed job has no open note. */
  async dismissNote(putBack = false): Promise<void> {
    const noteId = this.entry().key.slice('automation-note:'.length);
    const automation = this.noteJob(noteId);
    if (!automation || this.busy()) return;
    const failure = putBack ? 'Could not put this back.' : 'Could not dismiss this note.';
    this.busy.set(true); this.error.set(null);
    try {
      if (!await this.injector.get(AutomationStore).update(automation.id, { resolveNote: putBack ? { id: noteId, putBack: true } : { id: noteId } })) this.error.set(failure);
    } catch { this.error.set(failure); }
    finally { this.busy.set(false); }
  }
  async answer(payload: LoopAnswerOutstandingPayload): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true); this.error.set(null);
    try {
      const result = await this.ipc.answerOutstanding(payload);
      if (!result.success || !result.data?.ok) this.error.set('Could not save your answer.');
      else await this.store.refreshOutstanding();
    } catch { this.error.set('Could not save your answer.'); }
    finally { this.busy.set(false); }
  }
}
