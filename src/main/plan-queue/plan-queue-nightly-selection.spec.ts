import { describe, expect, it } from 'vitest';
import { defectIsOpen, describeLeftOut, describeLivetestChange, leaveOutOfNightly, NOTHING_NEW_RESULT, type NightlyAttempt, type NightlyInput } from './plan-queue-nightly-selection';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-10T21:00:00Z');

const REGISTER = [
  '| ID | Priority | Current status |',
  '| --- | --- | --- |',
  '| LT-1 | P2 | **OPEN — reproduced live.** Something is wrong. |',
  '| LT-2 | **REPRODUCED LIVE 2026-11-01.** Older layout. |',
  '| LT-3 | P1 | **REOPENED after the fix.** |',
  '| LT-4 | P1 | **NOT FIXED on current source.** |',
  '| LT-5 | Grok half **REOPENED → FIXED IN CODE** |',
  '| LT-6 | P2 | **FIXED ON MAIN; re-verify.** |',
  '| LT-7 | **FIXED ON MAIN.** Older layout. |',
  '| LT-8 | P2 | **NOT REPRODUCED ON CURRENT SOURCE.** |',
  '| LT-9 | P2 | **PARTLY FIXED IN CODE.** |',
  '| LT-652, LT-656 | **LIVE RECHECKED + CANONICAL PASS.** |',
  '| LT-70, LT-71 | **OPEN, reproduced.** |',
  '| LT-10 | Renumbered from LT-710. Timeout diagnostic implemented. |',
  '| LT-10 | P2 | **OPEN — reproduced live.** |',
].join('\n');

describe('defectIsOpen', () => {
  it.each(['LT-1', 'LT-2', 'LT-3', 'LT-4'])('is open for %s: OPEN, REPRODUCED, REOPENED and NOT FIXED, in either layout', id => {
    expect(defectIsOpen(REGISTER, id)).toBe(true);
  });

  it.each([
    ['LT-5', 'words before the marker in the cell'],
    ['LT-6', 'FIXED ON MAIN, new layout'],
    ['LT-7', 'FIXED ON MAIN, old layout'],
    ['LT-8', 'NOT REPRODUCED'],
    ['LT-9', 'PARTLY FIXED (the list is the whole rule)'],
  ])('is closed for %s (%s)', id => {
    expect(defectIsOpen(REGISTER, id, '2026-12-01', NOW)).toBe(false);
  });

  it('answers for every id in a row that lists several, and finds an id only by its whole name', () => {
    expect(defectIsOpen(REGISTER, 'LT-652', '2026-12-09', NOW)).toBe(false);
    expect(defectIsOpen(REGISTER, 'LT-656', '2026-12-09', NOW)).toBe(false);
    expect(defectIsOpen(REGISTER, 'LT-70')).toBe(true);
    expect(defectIsOpen(REGISTER, 'LT-71')).toBe(true);
    // `LT-65` is a prefix of `LT-652`, not that row: with no row of its own it is judged by the date.
    expect(defectIsOpen(REGISTER, 'LT-65', '2026-12-09', NOW)).toBe(true);
    expect(defectIsOpen(REGISTER, 'LT-65', '2026-11-01', NOW)).toBe(false);
  });

  it('is open when any row for the id is open (an older table and the current one)', () => {
    expect(defectIsOpen(REGISTER, 'LT-10', '2026-11-01', NOW)).toBe(true);
  });

  it('with no row: open on day 13 after the Failed date and closed on day 15', () => {
    const failed = '2026-12-01';
    const failedAt = Date.parse(failed);
    expect(defectIsOpen(REGISTER, 'LT-999', failed, failedAt + 13 * DAY)).toBe(true);
    expect(defectIsOpen(REGISTER, 'LT-999', failed, failedAt + 15 * DAY)).toBe(false);
  });

  it('called with two arguments: open with no row, and by the row\'s status when there is one', () => {
    expect(defectIsOpen(REGISTER, 'LT-999')).toBe(true);
    expect(defectIsOpen(REGISTER, 'LT-1')).toBe(true);
    expect(defectIsOpen(REGISTER, 'LT-6')).toBe(false);
  });

  it('treats a Failed date it cannot read as no date', () => {
    expect(defectIsOpen(REGISTER, 'LT-999', 'last Tuesday', NOW)).toBe(true);
  });
});

describe('leaveOutOfNightly', () => {
  const FILE = '/root/docs/plans/a_plan_livetest.md';
  const box = (title: string, ...lines: string[]): string => [`- [ ] ${title}`, ...lines.map(line => `  ${line}`)].join('\n');

  function select(texts: Record<string, string>, extra: Partial<NightlyInput<{ ref: string }>> = {}) {
    return leaveOutOfNightly({
      documents: Object.keys(texts).map(ref => ({ ref })),
      readText: async ref => texts[ref],
      registerText: REGISTER,
      latestAttempt: () => null,
      latestResult: () => null,
      now: NOW,
      ...extra,
    });
  }

  describe('rule 1: every open check is waiting', () => {
    it('leaves out a file whose open checks all say Needs you', async () => {
      const text = [box('first', '> Needs you (2026-12-08): a device'), box('second', '> Needs you (2026-12-08): an account')].join('\n');
      const { kept, leftOut } = await select({ [FILE]: text });
      expect(kept).toEqual([]);
      expect(leftOut).toEqual([{ path: FILE, reason: expect.stringContaining('waits for James') }]);
    });

    it('keeps a file with one waiting check and one untouched check', async () => {
      const text = [box('first', '> Needs you (2026-12-08): a device'), box('second')].join('\n');
      expect((await select({ [FILE]: text })).kept).toHaveLength(1);
    });

    it('ignores ticked boxes', async () => {
      const text = ['- [x] done', box('open', '> Needs you (2026-12-08): a device')].join('\n');
      expect((await select({ [FILE]: text })).leftOut).toHaveLength(1);
    });

    it('leaves out a Failed line whose defect the register still lists as open, and keeps one whose row is closed or missing', async () => {
      const failed = (id: string) => box('check', `> Failed (2026-12-09): ${id}`);
      expect((await select({ [FILE]: failed('LT-1') })).leftOut).toHaveLength(1);
      expect((await select({ [FILE]: failed('LT-6') })).kept).toHaveLength(1);
      // No row, and the Failed date is 15 days back: closed.
      expect((await select({ [FILE]: box('check', '> Failed (2026-11-25): LT-999') })).kept).toHaveLength(1);
      // No row, 1 day back: open.
      expect((await select({ [FILE]: failed('LT-999') })).leftOut).toHaveLength(1);
    });

    it('keeps a file with no tick boxes (rule 1 cannot read it)', async () => {
      expect((await select({ [FILE]: '# Checks\n\n> Needs you (2026-12-08): a device\n' })).kept).toHaveLength(1);
    });

    it('keeps a file it cannot read', async () => {
      const { kept } = await select({ [FILE]: '' }, { readText: async () => { throw new Error('gone'); } });
      expect(kept).toHaveLength(1);
    });
  });

  describe('rule 2: the last nightly job stopped for setup or for James', () => {
    const attempt = (parkReason: string | null, daysAgo: number, hadWindow = true): NightlyAttempt => ({ hadWindow, parkReason, parkedAt: NOW - daysAgo * DAY });

    it.each(['needs-setup', 'needs-james'])('leaves out a file set aside as %s three days ago, keeps it eight days ago', async reason => {
      expect((await select({ [FILE]: box('x') }, { latestAttempt: () => attempt(reason, 3) })).leftOut).toHaveLength(1);
      expect((await select({ [FILE]: box('x') }, { latestAttempt: () => attempt(reason, 8) })).kept).toHaveLength(1);
    });

    it('keeps a file whose job the end time cancelled, so it goes first the next night', async () => {
      expect((await select({ [FILE]: box('x') }, { latestAttempt: () => attempt('cancelled', 0.1) })).kept).toHaveLength(1);
    });

    it('keeps a file whose last job was in a run with no end time', async () => {
      expect((await select({ [FILE]: box('x') }, { latestAttempt: () => attempt('needs-setup', 1, false) })).kept).toHaveLength(1);
    });
  });

  describe('rule 3: the last nightly job found nothing new', () => {
    const result = (text: string, daysAgo: number) => ({ text, at: NOW - daysAgo * DAY });
    const nightly: NightlyAttempt = { hadWindow: true, parkReason: null, parkedAt: null };

    it('leaves out a file with no tick boxes whose job three days ago counted nothing, and keeps it eight days ago', async () => {
      const text = '# Checks\n\nSome prose, no boxes.\n';
      expect((await select({ [FILE]: text }, { latestAttempt: () => nightly, latestResult: () => result(NOTHING_NEW_RESULT, 3) })).leftOut).toHaveLength(1);
      expect((await select({ [FILE]: text }, { latestAttempt: () => nightly, latestResult: () => result(NOTHING_NEW_RESULT, 8) })).kept).toHaveLength(1);
    });

    it('keeps a file whose last job counted something', async () => {
      expect((await select({ [FILE]: box('x') }, { latestAttempt: () => nightly, latestResult: () => result('passed 1; failed 0; needs you 0', 3) })).kept).toHaveLength(1);
    });
  });

  it('keeps the order of the files it keeps and names each one it leaves out', async () => {
    const waiting = box('x', '> Needs you (2026-12-08): a device');
    const { kept, leftOut } = await select({ '/a.md': box('1'), '/b.md': waiting, '/c.md': box('3') });
    expect(kept.map(file => file.ref)).toEqual(['/a.md', '/c.md']);
    expect(leftOut.map(file => file.path)).toEqual(['/b.md']);
  });
});

describe('describeLivetestChange', () => {
  it('gives what the file gained', () => {
    expect(describeLivetestChange({ passed: 1, failed: 0, needsYou: 2 }, { passed: 3, failed: 1, needsYou: 2 })).toBe('passed 2; failed 1; needs you 0');
  });

  it('never gives a negative number', () => {
    expect(describeLivetestChange({ passed: 5, failed: 2, needsYou: 4 }, { passed: 1, failed: 0, needsYou: 0 })).toBe(NOTHING_NEW_RESULT);
  });
});

describe('describeLeftOut', () => {
  it('gives the count and the first five names', () => {
    const files = Array.from({ length: 7 }, (_, index) => ({ path: `/root/docs/plans/file-${index}_livetest.md` }));
    const note = describeLeftOut(files);
    expect(note).toContain('7 live-check files were left out');
    expect(note).toContain('file-0_livetest.md, file-1_livetest.md, file-2_livetest.md, file-3_livetest.md, file-4_livetest.md and 2 more');
    expect(note).not.toContain('file-5');
  });

  it('reads right for one file', () => {
    expect(describeLeftOut([{ path: '/x/a_livetest.md' }])).toContain('1 live-check file was left out');
  });
});
