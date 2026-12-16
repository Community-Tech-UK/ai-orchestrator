/**
 * Activity Status Component
 *
 * Displays the current activity status with a processing spinner and elapsed time.
 * Shows tool-aware messages like "Gathering context" or "Making edits",
 * orchestration activity like "Spawning child: reviewer", and elapsed time.
 */

import {
  Component,
  input,
  computed,
  signal,
  ChangeDetectionStrategy,
  OnDestroy,
  effect,
} from '@angular/core';
import { ProcessingSpinnerComponent } from './processing-spinner.component';
import { InstanceStatus } from '../../core/state/instance.store';
import { AioTooltipDirective } from '../../shared/tooltip/aio-tooltip.directive';
import { copyFor } from '../../shared/tooltip/tooltip-copy';
import type { InstanceWaitReason } from '../../../../shared/types/instance.types';
import { presentInstanceStatus } from '../../../../shared/attention/instance-status-presentation';
import { formatWaitReasonLabel } from './input-panel-formatters';

function formatElapsed(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) {
    return `${minutes}m ${seconds}s`;
  }
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (hours < 24) {
    return `${hours}h ${remainingMinutes}m`;
  }
  const days = Math.floor(hours / 24);
  const remainingHours = hours % 24;
  return `${days}d ${remainingHours}h ${remainingMinutes}m`;
}

/**
 * Harness's own silence and stalled-start notices. They are written into the chat
 * because the session went quiet, so they must never count as the session
 * speaking (LT-1214).
 */
function isHarnessHealthNotice(message: { type?: string; metadata?: Record<string, unknown> }): boolean {
  return message.type === 'system'
    && (message.metadata?.['watchdogWarning'] === true || message.metadata?.['spawnStall'] === true);
}

/**
 * When the newest event reached the chat: the latest output message, but never
 * earlier than the turn start, so a previous turn's output cannot make a new
 * turn look quiet. Status and usage updates are deliberately not events here;
 * they arrive during a silent turn and would hide the quiet state (LT-1019).
 * Harness's own silence notices are skipped for the same reason (LT-1214).
 * Until the turn start is known there is nothing to measure from: the screen marks a send busy about a second before
 * Harness confirms it, and measuring from the previous reply then showed "Working quietly" at once (LT-1233).
 */
export function latestEventTime(
  outputBuffer: readonly { timestamp: number; type?: string; metadata?: Record<string, unknown> }[] | undefined,
  busySince: number | undefined,
): number | undefined {
  if (busySince === undefined) return undefined;
  let newestOutput = 0;
  for (let i = (outputBuffer?.length ?? 0) - 1; i >= 0; i--) {
    const message = outputBuffer![i];
    if (!isHarnessHealthNotice(message)) {
      newestOutput = message.timestamp;
      break;
    }
  }
  return Math.max(newestOutput, busySince);
}

@Component({
  selector: 'app-activity-status',
  standalone: true,
  imports: [ProcessingSpinnerComponent, AioTooltipDirective],
  template: `
    @if (isActive()) {
      <div class="activity-status">
        <app-processing-spinner />
        <span class="activity-text" tabindex="0" [appTooltip]="displayText() === 'Working quietly' ? quietTooltip : ''">{{ displayText() }}</span>
        @if (elapsedText()) {
          <span class="elapsed-time">{{ elapsedText() }}</span>
        }
      </div>
    }
  `,
  styles: [`
    .activity-status {
      display: inline-flex;
      align-items: center;
      gap: var(--spacing-sm, 8px);
      padding: var(--spacing-sm, 8px) var(--spacing-md, 12px);
      background: var(--bg-tertiary, #1a1a2e);
      border-radius: var(--radius-md, 8px);
      border: 1px solid var(--border-color, rgba(255, 255, 255, 0.1));
      height: 36px;
    }

    .activity-text {
      font-size: 13px;
      color: var(--text-secondary, #a0a0a0);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      line-height: 18px;
    }

    .elapsed-time {
      font-size: 12px;
      color: var(--text-tertiary, #666);
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
    }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ActivityStatusComponent implements OnDestroy {
  /** Current instance status */
  status = input.required<InstanceStatus>();

  /** Debounced activity text from store */
  activity = input<string>('');

  /** Timestamp when the instance became busy (for elapsed time) */
  busySince = input<number | undefined>(undefined);
  lastEventAt = input<number | undefined>(undefined);
  readonly quietTooltip = copyFor('workingQuietly');
  waitReason = input<InstanceWaitReason>();

  /** Whether to show the activity status */
  isActive = computed(() => {
    const s = this.status();
    return this.waitReason()?.kind === 'backoff' || s === 'busy'
      || s === 'processing'
      || s === 'thinking_deeply'
      || s === 'initializing'
      || s === 'interrupting'
      || s === 'cancelling'
      || s === 'interrupt-escalating';
  });

  /** Text to display */
  displayText = computed(() => {
    const waitReason = this.waitReason();
    if (waitReason?.kind === 'backoff') return formatWaitReasonLabel(waitReason, this._tick()) ?? '';
    const activity = this.activity();
    if (activity) {
      return activity;
    }

    // Fallback based on status
    const s = this.status();
    const lastEventAt = this.lastEventAt();
    if ((s === 'busy' || s === 'processing') && lastEventAt !== undefined && this._tick() - lastEventAt >= 10_000) {
      return 'Working quietly';
    }
    return presentInstanceStatus(s, waitReason).label;
  });

  /** Elapsed time display text */
  elapsedText = computed(() => {
    const since = this.busySince();
    const tick = this._tick();
    if (!since || !this.isActive() || tick < 0) return '';

    const elapsed = Date.now() - since;
    // Only show after 3 seconds to avoid flashing for quick operations
    if (elapsed < 3000) return '';
    return formatElapsed(elapsed);
  });

  // Internal tick signal that forces re-computation every second
  private _tick = signal(Date.now());
  private _timerHandle: ReturnType<typeof setInterval> | null = null;

  constructor() {
    // Start/stop the timer based on active state
    effect(() => {
      const active = this.isActive();
      if (active && !this._timerHandle) {
        this._tick.set(Date.now());
        this._timerHandle = setInterval(() => {
          this._tick.set(Date.now());
        }, 1000);
      } else if (!active && this._timerHandle) {
        clearInterval(this._timerHandle);
        this._timerHandle = null;
        this._tick.set(-1);
      }
    });
  }

  ngOnDestroy(): void {
    if (this._timerHandle) {
      clearInterval(this._timerHandle);
      this._timerHandle = null;
    }
  }
}
