/**
 * The one composer entry for asking something on the side: Quick ask, the Side chat panel and Ask several
 * models. Each still lives where it did; this menu is the single place to find all three. The two hover
 * sentences are the word list's own (`termTooltip`), written out because the screen-wording check reads
 * template text and cannot read a call that looks them up; the spec keeps them equal.
 */

import { ChangeDetectionStrategy, Component, Injector, inject, input, output, signal } from '@angular/core';
import { Router } from '@angular/router';
import { glossaryLabel } from '../../../../shared/glossary/glossary';
import { ActionDispatchService } from '../../core/services/action-dispatch.service';
import { FixedAboveDirective } from '../../shared/fixed-above.directive';
import { AioTooltipDirective } from '../../shared/tooltip/aio-tooltip.directive';
import { copyFor } from '../../shared/tooltip/tooltip-copy';

@Component({
  selector: 'app-ask-aside-menu',
  standalone: true,
  imports: [AioTooltipDirective, FixedAboveDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button #trigger type="button" class="trigger" aria-haspopup="dialog" appTooltip="Ask a question without interrupting this session."
      [attr.aria-expanded]="open()" (click)="open.set(!open())" (keydown.escape)="close($event, trigger)">Ask aside</button>
    @if (open()) {
      <button type="button" class="backdrop" tabindex="-1" aria-hidden="true" aria-label="Close Ask aside" (click)="open.set(false); trigger.focus()"></button>
      <div class="menu" role="dialog" aria-label="Ask aside" [appFixedAbove]="trigger" (keydown.escape)="close($event, trigger)">
        @if (quickAskAvailable()) {
          <button type="button" class="quick-ask-item" [appTooltip]="copy('quickAsk.button')" (click)="quickAsk()">Quick ask</button>
        }
        <button type="button" class="side-chat-item" appTooltip="A separate conversation beside the main session, so you can ask something without interrupting it." (click)="sideChat()">{{ label('side-chat') }}</button>
        <button type="button" class="several-models-item" appTooltip="Sends one question to several artificial intelligence models at once and shows their answers side by side." (click)="severalModels()">{{ label('ask-several-models') }}</button>
      </div>
    }
  `,
  styles: [`
    :host { position: relative; display: inline-flex; }
    button { font: inherit; color: inherit; background: transparent; cursor: pointer; }
    .trigger { border: 1px solid rgba(255, 255, 255, 0.18); border-radius: 13px; padding: 5px 10px; }
    /* Pinned above the trigger in window coordinates: the message box's panel clips anything drawn outside it. */
    .menu { display: flex; flex-direction: column; min-width: 180px; padding: 4px; background: var(--bg-elevated, #1d2126); border: 1px solid var(--border-color); border-radius: 10px; box-shadow: 0 8px 24px #0006; z-index: 1001; }
    .menu button { border: none; border-radius: 6px; padding: 6px 10px; text-align: left; white-space: nowrap; }
    .menu button:hover, .menu button:focus-visible { background: rgba(255, 255, 255, 0.08); }
    .backdrop { position: fixed; inset: 0; border: 0; padding: 0; z-index: 1000; }
  `],
})
export class AskAsideMenuComponent {
  protected readonly copy = copyFor;
  protected readonly label = glossaryLabel;
  /** Looked up on the click that needs it: the dispatcher pulls in the command store, which a toolbar that never uses this item should not build. */
  private readonly injector = inject(Injector);
  private readonly router = inject(Router);

  /** Quick ask answers from a running Claude conversation, so the toolbar says when it can be offered. */
  readonly quickAskAvailable = input(false);
  readonly quickAskRequested = output<void>();

  protected readonly open = signal(false);

  protected quickAsk(): void {
    this.open.set(false);
    this.quickAskRequested.emit();
  }

  protected sideChat(): void {
    this.open.set(false);
    void this.injector.get(ActionDispatchService).dispatch('toggle-side-chat');
  }

  protected severalModels(): void {
    this.open.set(false);
    void this.router.navigate(['/ask-council']);
  }

  protected close(event: Event, trigger: HTMLButtonElement): void {
    if (!this.open()) return;
    event.preventDefault();
    event.stopPropagation();
    this.open.set(false);
    trigger.focus();
  }
}
