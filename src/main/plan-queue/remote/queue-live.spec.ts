import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlanQueueItem, PlanQueueRun } from '../plan-queue.types';
import { portableLive, QUEUE_LIVE_DOCUMENT, runQueueLive, QueueLiveMismatch } from './queue-live';
import { countMarks } from '../plan-queue-livetest-notes';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture(computer = 'pc') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'live-job-')));
  roots.push(root);
  const sourceRef = join(root, 'test_livetest.md');
  const write = (text: string) => writeFileSync(sourceRef, text);
  write(QUEUE_LIVE_DOCUMENT);
  const item = { sourceRef, id: 'item', round: 0, worktreePath: root, livetestPort: 9510 } as PlanQueueItem;
  const run = { id: 'run', kind: 'livetests', config: {} } as PlanQueueRun;
  const current = vi.fn(() => true);
  const send = vi.fn(async (_input: string, _binding: string) => '{"count":0,"matched":true,"repeat":"planQueueLiveTestFixtureList"}');
  const observe = vi.fn(async (_cwd: string, copy: object, _active: () => boolean, confirm: (receipt: unknown) => Promise<string>) => {
    expect(await confirm({ ...copy, count: 0 })).toBe('planQueueLiveTestFixtureList');
  });
  const cleanTree = vi.fn(async () => 'a'.repeat(40));
  const check = () => runQueueLive(item, run, { kind: 'there', nodeId: 'paired', nodeName: computer, label: computer,
    profileId: 'legacy', send }, current, { observe, cleanTree });
  return { item, current, run, send, observe, cleanTree, check, write, read: () => readFileSync(sourceRef, 'utf8') };
}

describe('restricted live checks', () => {
  it.each(['pc', 'mac'])('sends only the observation to the %s worker and records one result', async computer => {
    const f = fixture(computer);
    expect(await f.check()).toMatchObject({ item_id: 'item', checks_run: [{ command: 'planQueueLiveTestFixtureList', exitCode: 0 }] });
    expect(f.observe.mock.calls[0][1]).toMatchObject({ computer, port: 9510 });
    expect(f.send).toHaveBeenCalledOnce();
    expect(f.send.mock.calls[0][0]).not.toMatch(/http|9510|secret|_livetest.md|\/tmp/);
    expect(f.send.mock.calls[0][0].length).toBeLessThan(420);
    expect(f.read()).toContain(computer);
    expect(f.read()).toContain('[x]');
    expect(f.read().match(/> Passed/g)).toHaveLength(1);
    expect(countMarks(f.read())).not.toEqual(countMarks(QUEUE_LIVE_DOCUMENT));
    await expect(f.check()).rejects.toThrow();
    expect(f.send).toHaveBeenCalledOnce();
  });
  it.each(['Open the browser', 'Ask a human', 'Sign in', 'Start a child', 'Use Copilot'])('requires normal controls for %s', step => {
    const f = fixture();
    f.write(QUEUE_LIVE_DOCUMENT + step);
    expect(portableLive(f.item)).toBe(false);
  });
  it('does not start a worker for a wrong copy, cancellation, or a closed window', async () => {
    const f = fixture();
    f.observe.mockImplementationOnce(async (_, copy, _active, confirm) => { await confirm({ ...copy, computer: 'other', count: 0 }); });
    await expect(f.check()).rejects.toThrow();
    f.current.mockReturnValue(false);
    await expect(f.check()).rejects.toThrow();
    f.current.mockReturnValue(true);
    Object.assign(f.run.config, { scheduledWindow: { endsAt: Date.now() - 1 } });
    await expect(f.check()).rejects.toThrow();
    expect(f.observe).toHaveBeenCalledOnce();
    expect(f.send).not.toHaveBeenCalled();
  });
  it('refuses changed documents or trees, extra fields, and a mismatched answer', async () => {
    const f = fixture();
    for (const text of ['yes', '{"count":0,"matched":true}', '{"count":0,"matched":true,"repeat":"other"}',
      '{"count":0,"matched":true,"repeat":"planQueueLiveTestFixtureList"} {}', '{"count":1,"matched":true}', '{"count":0,"matched":true,"extra":1}']) {
      f.send.mockResolvedValueOnce(text);
      await expect(f.check()).rejects.toThrow();
    }
    f.cleanTree.mockResolvedValueOnce('b'.repeat(40));
    await expect(f.check()).rejects.toThrow();
    expect(f.read()).toEqual(QUEUE_LIVE_DOCUMENT);
    f.send.mockImplementationOnce(async () => { f.write('external edit'); return '{"count":0,"matched":true,"repeat":"planQueueLiveTestFixtureList"}'; });
    await expect(f.check()).rejects.toThrow();
    expect(f.read()).toEqual('external edit');
  });
  it('accepts a single wrapped request but waits for confirmed cleanup before marking the document', async () => {
    const f = fixture();
    f.send.mockResolvedValueOnce('Request: {"count":0,"matched":true,"repeat":"planQueueLiveTestFixtureList"}');
    f.observe.mockImplementationOnce(async (_, copy, _active, confirm) => {
      expect(await confirm({ ...copy, count: 0 })).toBe('planQueueLiveTestFixtureList');
      throw new Error('cleanup');
    });
    await expect(f.check()).rejects.toThrow('cleanup');
    expect(f.read()).toEqual(QUEUE_LIVE_DOCUMENT);
  });
  it('keeps a failed check open', async () => {
    const f = fixture();
    f.observe.mockImplementationOnce(async (_, copy, _active, confirm) => { await confirm({ ...copy, count: 1 }); });
    f.send.mockResolvedValueOnce('{"count":1,"matched":false,"repeat":"planQueueLiveTestFixtureList"}');
    await expect(f.check()).rejects.toBeInstanceOf(QueueLiveMismatch);
    expect(f.read()).toEqual(QUEUE_LIVE_DOCUMENT);
  });
});
