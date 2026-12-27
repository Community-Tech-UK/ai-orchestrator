import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { FileIpcService } from '../../core/services/ipc/file-ipc.service';
import { MarkdownService } from '../../core/services/markdown.service';
import { copyFor } from '../../shared/tooltip/tooltip-copy';
import { AioTooltipDirective } from '../../shared/tooltip/aio-tooltip.directive';
import { buildLinkedFileTarget } from '../instance-detail/output-stream.utils';

/** The marker an agent ends its last reply with; it is for Harness, not part of the answer. */
const DONE_MARKER = /<promise>\s*DONE\s*<\/promise>/gi;

/**
 * A run that finished its work and only waits for the person's sign-off: what it found, and the three things to do
 * about it. Presentational; `isFinishedAwaitingSignOff` decides when it shows. The actions come before the reply, which
 * scrolls on its own, so a long answer never pushes them off screen.
 */
@Component({
  selector: 'app-loop-sign-off-card',
  standalone: true,
  imports: [AioTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="sign-off" aria-labelledby="loop-sign-off-title">
      <div class="sign-off__head">
        <div class="sign-off__words" role="status">
          <strong class="sign-off__title" id="loop-sign-off-title">Finished</strong>
          <span>Check the {{ noun() }}, then accept it. Nothing has checked it automatically.</span>
        </div>
        <div class="sign-off__actions">
          <button type="button" class="sign-off__accept" (click)="accept.emit()" [appTooltip]="copy('loop.acceptCompletion')">Accept as complete</button>
          <button type="button" (click)="moreWork.emit()">Ask for more work</button>
          <button type="button" (click)="stopLoop.emit()" [appTooltip]="copy('loop.stop')">Stop</button>
        </div>
      </div>
      @if (text()) {
        <!-- Focusable so a long reply can be scrolled with the keyboard. -->
        <div
          class="sign-off__answer markdown-content"
          role="region"
          tabindex="0"
          [attr.aria-label]="question() ? 'Answer' : 'Last reply'"
          [innerHTML]="html()"
          (click)="onAnswerClick($event)"
          (keydown.enter)="onAnswerClick($event)"
        ></div>
      } @else {
        <p class="sign-off__empty">The last round saved no reply. Select Inspect to see what it did.</p>
      }
    </section>
  `,
  styleUrl: './loop-sign-off-card.component.scss',
})
export class LoopSignOffCardComponent {
  /** The last round's saved reply, as the agent wrote it. */
  readonly reply = input('');
  /** The goal was a question, so the reply is an answer rather than a report of work done. */
  readonly question = input(false);
  /** The folder the run worked in, which file names in the reply are relative to. */
  readonly folder = input('');
  readonly accept = output<void>();
  readonly moreWork = output<void>();
  readonly stopLoop = output<void>();

  private readonly markdown = inject(MarkdownService);
  private readonly files = inject(FileIpcService);
  protected readonly copy = copyFor;
  protected readonly noun = computed(() => this.question() ? 'answer' : 'work');
  protected readonly text = computed(() => this.reply().replace(DONE_MARKER, '').trim());
  protected readonly html = computed(() => this.markdown.render(this.text()));

  /** Rendered replies leave their file links and code Copy buttons to whatever shows them, as the transcript does. */
  protected onAnswerClick(event: Event): void {
    if (!(event.target instanceof Element)) return;
    const copyId = event.target.closest('[data-copy-id]')?.getAttribute('data-copy-id');
    if (copyId) {
      event.preventDefault(); // Enter on the button would also raise a click, and copy twice.
      void this.markdown.handleCopyClick(copyId);
      return;
    }
    const path = event.target.closest('[data-file-path]')?.getAttribute('data-file-path');
    if (!path) return;
    event.preventDefault();
    const target = buildLinkedFileTarget(path, { workingDirectory: this.folder() });
    if (target.canUseLocalFileActions) void this.files.openPath(target.resolvedPath);
  }
}
