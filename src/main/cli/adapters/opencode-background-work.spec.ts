import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { backgroundChildSessionId, OpenCodeBackgroundWork } from './opencode-background-work';

const launch = (id: string, child: string) => ({
  sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed',
  rawOutput: { metadata: { sessionID: child, status: 'running', truncated: false } },
});
const text = (messageId: string) => ({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text: 'x' } });
const childTool = (id: string, status: string) => ({ sessionUpdate: 'tool_call_update', toolCallId: id, status });

describe('OpenCodeBackgroundWork (LT-1221)', () => {
  let busy: Mock<() => void>;
  let settled: Mock<() => void>;
  let work: OpenCodeBackgroundWork;
  beforeEach(() => {
    vi.useFakeTimers();
    busy = vi.fn<() => void>();
    settled = vi.fn<() => void>();
    work = new OpenCodeBackgroundWork({ onBusy: busy, onSettled: settled }, { quietMs: 5_000, sameTurnMs: 3_000, leaseMs: 600_000 }, () => Date.now());
  });
  afterEach(() => { work.cancel(); vi.useRealTimers(); });

  it('reads only a running background launch', () => {
    expect(backgroundChildSessionId({ metadata: { sessionID: 'c1', status: 'running' } })).toBe('c1');
    expect(backgroundChildSessionId({ metadata: { sessionID: 'c1', status: 'completed' } })).toBeUndefined();
    expect(backgroundChildSessionId({ metadata: { status: 'running' } })).toBeUndefined();
    expect(backgroundChildSessionId('text')).toBeUndefined();
  });

  it('holds the session through two background children and settles after the last answer goes quiet', () => {
    work.promptStarted();
    work.observeParent(text('m1'), true);
    work.observeParent(launch('t1', 'c1'), true);
    work.observeParent(launch('t2', 'c2'), true);
    work.observeChild('c1', childTool('c1:shell', 'in_progress'));
    work.observeChild('c2', childTool('c2:shell', 'in_progress'));
    expect(work.promptEnded()).toBe(true);
    expect(work.isHolding()).toBe(true);

    vi.advanceTimersByTime(6_000);
    work.observeParent(text('m2'), false); // answer to the first child
    vi.advanceTimersByTime(10_000);
    expect(settled).not.toHaveBeenCalled(); // one child still working, silence is fine
    vi.advanceTimersByTime(35_000);
    work.observeParent(text('m3'), false); // answer to the second child
    vi.advanceTimersByTime(4_000);
    expect(settled).not.toHaveBeenCalled();
    work.observeParent(text('m3'), false);
    vi.advanceTimersByTime(5_000);
    expect(settled).toHaveBeenCalledTimes(1);
    expect(work.isHolding()).toBe(false);
    expect(busy).not.toHaveBeenCalled(); // it never went idle in between
  });

  it('does not wait for a child that had finished before the prompt ended', () => {
    work.promptStarted();
    work.observeParent(launch('t1', 'c1'), true);
    work.observeChild('c1', childTool('c1:shell', 'in_progress'));
    work.observeChild('c1', childTool('c1:shell', 'completed'));
    expect(work.promptEnded()).toBe(false);
    expect(work.isHolding()).toBe(false);
  });

  it('waits for a child that had shown no activity yet', () => {
    work.promptStarted();
    work.observeParent(launch('t1', 'c1'), true);
    expect(work.promptEnded()).toBe(true);
  });

  it('counts several messages of one answer as one turn', () => {
    work.promptStarted();
    work.observeParent(launch('t1', 'c1'), true);
    work.observeParent(launch('t2', 'c2'), true);
    expect(work.promptEnded()).toBe(true);
    vi.advanceTimersByTime(6_000);
    work.observeParent(text('a'), false);
    vi.advanceTimersByTime(500);
    work.observeParent(text('b'), false); // a second step of the same answer, within the same-turn window
    vi.advanceTimersByTime(30_000);
    expect(settled).not.toHaveBeenCalled(); // the second child is still waited for
  });

  it('keeps holding while a late answer has a tool open', () => {
    work.promptStarted();
    work.observeParent(launch('t1', 'c1'), true);
    expect(work.promptEnded()).toBe(true);
    vi.advanceTimersByTime(6_000);
    work.observeParent(text('a'), false);
    work.observeParent({ sessionUpdate: 'tool_call', toolCallId: 'p1', status: 'in_progress' }, false);
    vi.advanceTimersByTime(60_000);
    expect(settled).not.toHaveBeenCalled();
    work.observeParent({ sessionUpdate: 'tool_call_update', toolCallId: 'p1', status: 'completed' }, false);
    vi.advanceTimersByTime(5_000);
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it('releases a hold that is still waiting after the lease and on cancel', () => {
    work.promptStarted();
    work.observeParent(launch('t1', 'c1'), true);
    expect(work.promptEnded()).toBe(true);
    vi.advanceTimersByTime(600_000);
    expect(settled).toHaveBeenCalledTimes(1);

    work.promptStarted();
    work.observeParent(launch('t2', 'c2'), true);
    expect(work.promptEnded()).toBe(true);
    work.cancel();
    vi.advanceTimersByTime(600_000);
    expect(settled).toHaveBeenCalledTimes(1);
    expect(work.isHolding()).toBe(false);
  });

  it('carries a waiting child over a new prompt', () => {
    work.promptStarted();
    work.observeParent(launch('t1', 'c1'), true);
    expect(work.promptEnded()).toBe(true);
    work.promptStarted(); // the user typed while the child works
    expect(work.isHolding()).toBe(false); // the prompt owns the status now
    expect(work.promptEnded()).toBe(true);
  });

  it('turns busy for output nobody asked for, then settles; ignores a trailing chunk of a known message', () => {
    work.promptStarted();
    work.observeParent(text('m1'), true);
    expect(work.promptEnded()).toBe(false);
    work.observeParent(text('m1'), false);
    expect(busy).not.toHaveBeenCalled();
    work.observeParent(text('m9'), false);
    expect(busy).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5_000);
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it('holds for a child launched by an unprompted turn', () => {
    work.observeParent(launch('t1', 'c1'), false);
    expect(busy).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(settled).not.toHaveBeenCalled();
    work.observeParent(text('late'), false);
    vi.advanceTimersByTime(5_000);
    expect(settled).toHaveBeenCalledTimes(1);
  });
});
