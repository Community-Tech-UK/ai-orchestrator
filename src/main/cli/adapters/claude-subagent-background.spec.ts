/**
 * Background helpers outlive the main conversation's turns. Frame shapes below
 * are the ones Claude Code 2.1.337 sends (`is_backgrounded`, `written_at`).
 */
import { EventEmitter } from 'node:events';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ClaudeSubagentUsageTracker,
  FINAL_SETTLE_MS,
  drainClaudeSubagentUsage,
  observeClaudeSubagentUsage,
} from './claude-subagent-usage';
import type { ClaudeTranscriptLocation } from './claude-subagent-meta';

let root = '';
let location: ClaudeTranscriptLocation;
let helperDir = '';

beforeEach(() => {
  vi.useFakeTimers();
  root = mkdtempSync(join(tmpdir(), 'aio-subagent-background-'));
  const cwd = '/example/project';
  location = { cwd, sessionId: 'session-1', configDir: root };
  helperDir = join(root, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), 'session-1', 'subagents');
  mkdirSync(helperDir, { recursive: true });
  writeFileSync(join(helperDir, 'agent-a1.meta.json'), JSON.stringify({ requestShape: 'background', spawnDepth: 1, model: 'sonnet' }));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

const startedAt = '2026-11-14T10:00:00.000Z';
const started = (background: boolean, toolUseId = 'toolu_1', writtenAt = startedAt) => ({
  type: 'system', subtype: 'task_started', task_type: 'local_agent', task_id: 'a1', tool_use_id: toolUseId,
  is_backgrounded: background, spawn_depth: 1, written_at: writtenAt,
});
const progress = (toolUseId = 'toolu_1') => ({
  type: 'system', subtype: 'task_progress', task_id: 'a1', tool_use_id: toolUseId,
  usage: { total_tokens: 900, tool_uses: 3, duration_ms: 40 },
});
const notice = (toolUseId = 'toolu_1') => ({ ...progress(toolUseId), subtype: 'task_notification', status: 'completed' });

function line(id: string, output: number, timestamp: string): string {
  return `${JSON.stringify({
    type: 'assistant', timestamp,
    message: { id, model: 'claude-sonnet-5-5', usage: { input_tokens: 2, output_tokens: output } },
  })}\n`;
}
const transcript = () => join(helperDir, 'agent-a1.jsonl');

function track(onFinal = vi.fn()): ClaudeSubagentUsageTracker {
  const tracker = new ClaudeSubagentUsageTracker({ onFinal });
  tracker.setLocation(location);
  return tracker;
}

describe('a background helper at the end of a main turn', () => {
  it('is not finalised, stays listed as unfinished, and is summed in full when it finishes', () => {
    const onFinal = vi.fn();
    const tracker = track(onFinal);
    tracker.observe(started(true));
    writeFileSync(transcript(), line('msg_1', 100, '2026-11-14T10:00:01.000Z'));
    tracker.observe(progress());

    expect(tracker.flush()).toEqual([]);
    expect(tracker.getStoppedHelpers()).toEqual([{ toolUseId: 'toolu_1', agentId: 'a1', toolUses: 3 }]);

    appendFileSync(transcript(), line('msg_2', 40, '2026-11-14T10:05:00.000Z'));
    tracker.observe(notice());
    vi.advanceTimersByTime(FINAL_SETTLE_MS);
    expect(onFinal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      toolUseId: 'toolu_1', final: true, transcriptUsage: expect.objectContaining({ inputTokens: 4, outputTokens: 140 }),
    }));
    expect(tracker.getStoppedHelpers()).toEqual([]);
  });

  it('keeps waiting for its own settle delay when the main turn ends just after it finished', () => {
    const onFinal = vi.fn();
    const tracker = track(onFinal);
    tracker.observe(started(true));
    writeFileSync(transcript(), line('msg_1', 100, '2026-11-14T10:00:01.000Z'));
    tracker.observe(notice());

    expect(tracker.flush()).toEqual([]);
    appendFileSync(transcript(), line('msg_2', 40, '2026-11-14T10:00:02.000Z'));
    vi.advanceTimersByTime(FINAL_SETTLE_MS);
    expect(onFinal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      transcriptUsage: expect.objectContaining({ outputTokens: 140 }),
    }));
  });

  it('is recognised when a foreground helper is moved to the background later', () => {
    const tracker = track();
    tracker.observe(started(false));
    tracker.observe(progress());
    tracker.observe({ type: 'system', subtype: 'task_updated', task_id: 'a1', patch: { is_backgrounded: true } });
    expect(tracker.flush()).toEqual([]);
    expect(tracker.getStoppedHelpers()).toHaveLength(1);
  });

  it('leaves running a helper that another helper started, which reports itself as foreground', () => {
    const tracker = track();
    tracker.observe({ ...started(false), spawn_depth: 2 });
    tracker.observe(progress());
    expect(tracker.flush()).toEqual([]);
    expect(tracker.getStoppedHelpers()).toHaveLength(1);
  });

  it('still finalises a foreground helper at the end of the turn', () => {
    const tracker = track();
    tracker.observe(started(false));
    tracker.observe(progress());
    expect(tracker.flush()).toEqual([expect.objectContaining({ toolUseId: 'toolu_1', final: true })]);
    expect(tracker.getStoppedHelpers()).toEqual([]);
  });
});

describe('a helper that is still running when its process ends', () => {
  it('is listed as stopped even before it has reported any progress', () => {
    const tracker = track();
    tracker.observe(started(true));
    expect(tracker.getStoppedHelpers()).toEqual([{ toolUseId: 'toolu_1', agentId: 'a1', toolUses: 0 }]);
  });

  it('is not listed once it has sent a finish notice without usage figures', () => {
    const tracker = track();
    tracker.observe(started(true));
    tracker.observe({ type: 'system', subtype: 'task_notification', task_id: 'a1', tool_use_id: 'toolu_1', status: 'completed' });
    expect(tracker.getStoppedHelpers()).toEqual([]);
  });

  it('has what it spent recorded exactly once', () => {
    const host = new EventEmitter();
    const seen = vi.fn();
    host.on('subagent_usage', seen);
    observeClaudeSubagentUsage(host, started(true), location);
    writeFileSync(transcript(), line('msg_1', 100, '2026-11-14T10:00:01.000Z'));

    drainClaudeSubagentUsage(host);
    drainClaudeSubagentUsage(host);

    expect(seen).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      toolUseId: 'toolu_1', final: true, transcriptUsage: expect.objectContaining({ outputTokens: 100 }),
    }));
  });

  it('records nothing for a helper that had not spent anything yet', () => {
    const tracker = track();
    tracker.observe(started(true));
    expect(tracker.drain()).toEqual([]);
  });
});

describe('a background helper the CLI stops while its process lives on', () => {
  // An interrupt or a stop request: the finish notice carries no usage figures.
  const stopped = { type: 'system', subtype: 'task_notification', task_id: 'a1', tool_use_id: 'toolu_1', status: 'stopped' };

  it('has what it spent recorded once, with its last reported counts, without waiting for the process to end', () => {
    const onFinal = vi.fn();
    const tracker = track(onFinal);
    tracker.observe(started(true));
    writeFileSync(transcript(), line('msg_1', 100, '2026-11-14T10:00:01.000Z'));
    tracker.observe(progress());

    tracker.observe(stopped);
    expect(tracker.flush()).toEqual([]);
    vi.advanceTimersByTime(FINAL_SETTLE_MS);

    expect(onFinal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      toolUseId: 'toolu_1', final: true, toolUses: 3, transcriptUsage: expect.objectContaining({ outputTokens: 100 }),
    }));
    expect(tracker.getStoppedHelpers()).toEqual([]);
    expect(tracker.drain()).toEqual([]);
  });

  it('is recorded even when it had not reported any progress', () => {
    const onFinal = vi.fn();
    const tracker = track(onFinal);
    tracker.observe(started(true));
    writeFileSync(transcript(), line('msg_1', 100, '2026-11-14T10:00:01.000Z'));

    tracker.observe(stopped);
    vi.advanceTimersByTime(FINAL_SETTLE_MS);

    expect(onFinal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      toolUseId: 'toolu_1', toolUses: 0, transcriptUsage: expect.objectContaining({ outputTokens: 100 }),
    }));
  });
});

describe('a helper that is resumed', () => {
  it('counts only what the new run spent, so earlier runs are not counted twice', () => {
    const onFinal = vi.fn();
    const tracker = track(onFinal);
    tracker.observe(started(true));
    writeFileSync(transcript(), line('msg_1', 100, '2026-11-14T10:00:01.000Z'));
    tracker.observe(progress());
    tracker.observe(notice());
    vi.advanceTimersByTime(FINAL_SETTLE_MS);

    tracker.observe(started(true, 'toolu_2', '2026-11-14T10:10:00.000Z'));
    appendFileSync(transcript(), line('msg_2', 7, '2026-11-14T10:10:01.000Z'));
    tracker.observe(notice('toolu_2'));
    vi.advanceTimersByTime(FINAL_SETTLE_MS);

    expect(onFinal.mock.calls.map((call) => [call[0].toolUseId, call[0].transcriptUsage.outputTokens]))
      .toEqual([['toolu_1', 100], ['toolu_2', 7]]);
  });

  it('counts only what the new run spent when an account switch replaced the adapter and its tracker', () => {
    const firstAdapter = vi.fn();
    const before = track(firstAdapter);
    before.observe(started(true));
    writeFileSync(transcript(), line('msg_1', 100, '2026-11-14T10:00:01.000Z'));
    before.observe(progress());
    before.observe(notice());
    vi.advanceTimersByTime(FINAL_SETTLE_MS);

    // The switch ends the old adapter; the new one starts a fresh tracker over the same shared helper file.
    const secondAdapter = vi.fn();
    const after = track(secondAdapter);
    after.observe(started(true, 'toolu_2', '2026-11-14T10:10:00.000Z'));
    appendFileSync(transcript(), line('msg_2', 7, '2026-11-14T10:10:01.000Z'));
    after.observe(notice('toolu_2'));
    vi.advanceTimersByTime(FINAL_SETTLE_MS);

    expect(firstAdapter.mock.calls.map((call) => call[0].transcriptUsage.outputTokens)).toEqual([100]);
    expect(secondAdapter.mock.calls.map((call) => [call[0].toolUseId, call[0].transcriptUsage.outputTokens]))
      .toEqual([['toolu_2', 7]]);
  });
});
