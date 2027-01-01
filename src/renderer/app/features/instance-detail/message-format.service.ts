import { Injectable } from '@angular/core';
import { DisplayItem } from './display-item-processor.service';
import { OutputMessage } from '../../core/state/instance.store';
import { providerName } from '../../../../shared/display-names';
import { POST_COMPACTION_ESTIMATE_SOURCE } from '../../../../shared/utils/context-occupancy';
import { summariseTurn } from '../../../../shared/summarise-turn';
import { collectTurnToolEvents } from '../../../../shared/turn-tool-events';

@Injectable({ providedIn: 'root' })
export class MessageFormatService {
  /** Summary shown on a collapsed work-cycle header, e.g.
   *  "Thought 7 times · edited 2 files · ran 4 commands · 1 failed". Tool work is counted the way
   *  the note under a turn counts it, so both say the same thing and failures always show. */
  summarizeCycle(item: DisplayItem): string {
    const children = item.children;
    if (!children || children.length === 0) return '';
    let thoughtCount = 0;
    let errorCount = 0;
    const toolMessages: OutputMessage[] = [];
    for (const child of children) {
      if (child.type === 'thought-group') {
        // Count reasoning blocks, not groups: adjacent thinking turns are
        // merged into one thought-group carrying several blocks, so counting
        // groups would under-report (a merged 5-block group would read "1").
        thoughtCount += child.thinking?.length ?? child.thoughts?.length ?? 1;
      } else if (child.type === 'tool-group' && child.toolMessages) {
        toolMessages.push(...child.toolMessages);
      } else if (child.type === 'message' && child.message) {
        if (child.message.type === 'error') errorCount++;
        else if (child.message.type === 'tool_use' || child.message.type === 'tool_result') toolMessages.push(child.message);
      }
    }
    const parts: string[] = [];
    if (thoughtCount > 0) parts.push(`Thought ${thoughtCount} ${thoughtCount === 1 ? 'time' : 'times'}`);
    const tools = summariseTurn(collectTurnToolEvents(toolMessages), 0);
    if (tools) parts.push(tools.text);
    if (errorCount > 0) parts.push(`${errorCount} ${errorCount === 1 ? 'error' : 'errors'}`);
    return parts.length > 0 ? parts.join(' · ') : `${children.length} steps`;
  }

  /** "23s" / "2m 15s" elapsed across the cycle's children; empty if unknown. */
  formatCycleDuration(item: DisplayItem): string {
    const children = item.children;
    if (!children || children.length < 2) return '';
    const firstTs = this.getCycleChildTimestamp(children[0]);
    const lastTs = this.getCycleChildTimestamp(children[children.length - 1]);
    if (firstTs === null || lastTs === null || lastTs <= firstTs) return '';
    const seconds = Math.round((lastTs - firstTs) / 1000);
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    const rem = seconds % 60;
    return rem > 0 ? `${minutes}m ${rem}s` : `${minutes}m`;
  }

  getCycleChildTimestamp(child: DisplayItem): number | null {
    if (child.timestamp) return child.timestamp;
    if (child.message) return child.message.timestamp;
    if (child.response) return child.response.timestamp;
    if (child.toolMessages?.[0]) return child.toolMessages[0].timestamp;
    return null;
  }

  /**
   * Header label for a transcript message. Harness-authored input (LT-657) is
   * labelled as Harness so it can never be mistaken for the user's own words.
   */
  formatMessageLabel(message: Pick<OutputMessage, 'type' | 'metadata'>, provider: string): string {
    if (message.metadata?.internalInput?.source === 'project-session-agent') return 'Agent from another session';
    return message.metadata?.internalInput ? 'Harness (automated)' : this.formatType(message.type, provider);
  }

  /** A "carry on" that "Keep sessions going without me" sent: the judged reply, or the rule-based answer to "shall I carry on?". */
  isKeepGoingReply(message: Pick<OutputMessage, 'metadata'>): boolean {
    const source = message.metadata?.internalInput?.source;
    return source === 'session-watcher' || source === 'continue-question-reply';
  }

  /** Tooltip naming who sent a Harness-authored message; empty for everything else. */
  describeMessageSender(message: Pick<OutputMessage, 'metadata'>): string {
    const internal = message.metadata?.internalInput;
    if (!internal) return '';
    if (internal.source === 'project-session-agent') return 'Another agent wrote this opening message.';
    if (this.isKeepGoingReply(message)) {
      return 'Harness told the agent to carry on, because "Keep sessions going without me" is on. This is not a message from you.';
    }
    if (internal.source === 'second-opinion-follow-up') {
      return 'Harness sent a second opinion\'s concerns to the agent, because "Send concerns to the agent automatically" is on. This is not a message from you.';
    }
    return `Sent to the agent automatically by Harness (${internal.source}). This is not a message from you.`;
  }

  formatType(type: string, provider: string): string {
    if (type === 'assistant') {
      return this.getProviderDisplayName(provider);
    }
    const labels: Record<string, string> = {
      user: 'You',
      system: 'System',
      tool_use: 'Tool',
      tool_result: 'Result',
      error: 'Error'
    };
    return labels[type] || type;
  }

  getProviderDisplayName(provider: string): string {
    return providerName(provider);
  }

  hasContent(message: OutputMessage): boolean {
    // Check if message has meaningful content to display
    if (message.type === 'tool_use' || message.type === 'tool_result') {
      return !!message.metadata || !!message.content;
    }
    // User messages may have attachments without text
    if (message.attachments && message.attachments.length > 0) {
      return true;
    }
    return !!message.content?.trim();
  }

  isCompactionBoundary(message: OutputMessage): boolean {
    return this.isLegacyCompactTurnRejection(message) || (
      message.type === 'system' && (
        !!message.metadata?.['isCompactionBoundary'] ||
        message.metadata?.['threadCompacted'] === true
      )
    );
  }

  isRestoreNotice(message: OutputMessage): boolean {
    return message.type === 'system' && !!message.metadata?.['isRestoreNotice'];
  }

  /**
   * Label for a compaction boundary. `provider` is the session's provider, so
   * the label names whoever compacted. A caller that does not pass it falls
   * back to the provider recorded on the message and then to Codex: the two
   * shapes that name a provider below (the legacy Compact-turn rejection and a
   * self-managed boundary) are emitted only by the Codex adapter today.
   */
  getCompactionLabel(message: OutputMessage, provider?: string): string {
    const subject = this.compactionSubject(message, provider);
    if (this.isLegacyCompactTurnRejection(message)) {
      return `${subject} is compacting its context…`;
    }
    const meta = message.metadata;
    if (!meta) return 'Context compacted';

    const prev = meta['previousUsage'] as { percentage?: number } | undefined;
    const next = meta['newUsage'] as { percentage?: number; source?: string } | undefined;
    // Until a reply is measured, the "new" reading is only a copy of the old one.
    const unmeasured = next?.source === POST_COMPACTION_ESTIMATE_SOURCE;
    const method = meta['method'] as 'native' | 'restart-with-summary' | 'self-managed' | undefined;
    if (method === 'self-managed') {
      if (prev?.percentage !== undefined && next?.percentage !== undefined) {
        return `${subject} compacted its own context (${Math.round(prev.percentage)}% → ${Math.round(next.percentage)}%)`;
      }
      if (prev?.percentage !== undefined) {
        return `${subject} compacted its own context (was ${Math.round(prev.percentage)}%)`;
      }
      return `${subject} compacted its own context (awaiting updated usage)`;
    }
    if (method === 'restart-with-summary') {
      return prev?.percentage !== undefined
        ? `Continued from a summary · was ${Math.round(prev.percentage)}%, new size shows after the next reply`
        : 'Continued from a summary · new size shows after the next reply';
    }
    if (unmeasured && prev?.percentage !== undefined) {
      return `Context compacted in place · was ${Math.round(prev.percentage)}%, new size shows after the next reply`;
    }
    if (prev?.percentage !== undefined && next?.percentage !== undefined) {
      return `Context compacted in place (${Math.round(prev.percentage)}% → ${Math.round(next.percentage)}%)`;
    }
    return 'Context compacted in place';
  }

  getCompactionMarkerId(message: OutputMessage): string | null {
    const markerId = message.metadata?.['compactionMarkerId'];
    return typeof markerId === 'string' && markerId.trim() ? markerId : null;
  }

  formatCompactionReason(reason: string): string {
    const labels: Record<string, string> = {
      hard_limit: 'history threshold',
      background_threshold: 'context budget',
      cooldown: 'cooldown',
      none: 'context update',
      'context-budget': 'context budget',
    };
    const label = labels[reason];
    if (label) return label;

    const fallback = reason.replace(/[_-]+/g, ' ').trim();
    return fallback || 'context update';
  }

  formatCompactionFallbackMode(mode: string): string {
    const labels: Record<string, string> = {
      'in-place': 'in place',
      'snapshot-restore': 'snapshot restore',
      'native-resume': 'native resume',
      'replay-fallback': 'replay fallback',
    };
    return labels[mode] ?? mode.replace(/[_-]+/g, ' ').trim();
  }

  /**
   * Check if a thought-group has any content to display.
   * Returns false if thinking is hidden AND response is empty.
   * @param showThinking - current value of the showThinking input signal
   */
  hasThoughtGroupContent(item: DisplayItem, showThinking: boolean): boolean {
    const hasThinking = (item.thinking && item.thinking.length > 0) ||
                       (item.thoughts && item.thoughts.length > 0);
    const showsThinking = hasThinking && showThinking;
    const hasResponse = !!(item.response && this.hasContent(item.response));

    return showsThinking || hasResponse;
  }

  getToolName(message: OutputMessage): string {
    if (message.metadata && 'name' in message.metadata) {
      return String(message.metadata['name']);
    }
    return message.type === 'tool_use' ? 'Tool Call' : 'Result';
  }

  formatContent(message: OutputMessage): string {
    if (message.metadata) {
      return JSON.stringify(message.metadata, null, 2);
    }
    return message.content || '';
  }

  getMessageSignature(messages: OutputMessage[]): string {
    const lastMessage = messages[messages.length - 1];
    return [
      messages.length,
      lastMessage?.id ?? '',
      lastMessage?.timestamp ?? '',
      lastMessage?.content?.length ?? 0
    ].join(':');
  }

  private compactionSubject(message: OutputMessage, provider?: string): string {
    const recorded = message.metadata?.['provider'];
    const named = provider || (typeof recorded === 'string' && recorded ? recorded : null);
    return providerName(named ?? 'codex');
  }

  private isLegacyCompactTurnRejection(message: OutputMessage): boolean {
    return message.type === 'error'
      && /ActiveTurnNotSteerable|failed to submit turn input/i.test(message.content ?? '')
      && /["']?turn_kind["']?\s*[:=]\s*["']?Compact\b/i.test(message.content ?? '');
  }
}
