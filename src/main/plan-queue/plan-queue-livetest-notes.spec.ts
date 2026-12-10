import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addNeedsYouLines, appendLiveChecks, checkNamedIn, countMarks, fileOnlyNeedsYou, LIVETEST_HEADER, markLines, markNeedsYou, uncheckedChecks, WAITING_HEADING,
} from './plan-queue-livetest-notes';

/** Set to a file path: the next read of it is followed at once by another writer's change, as if saved between our read and our write. */
const race = vi.hoisted(() => ({ file: null as string | null }));
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>();
  return { ...actual, readFile: (async (...args: Parameters<typeof actual.readFile>) => {
    const bytes = await actual.readFile(...args);
    if (race.file && args[0] === race.file) { const file = race.file; race.file = null; await actual.appendFile(file, 'Saved by someone else.\n'); }
    return bytes;
  }) as typeof actual.readFile };
});

const check = (title: string, extra: Partial<Record<'steps' | 'expectedResult' | 'whyDeferred', string>> = {}) =>
  ({ title, steps: 'Open the app.', expectedResult: 'It works.', whyDeferred: 'No test computer.', ...extra });

describe('writing unmet checks beside a plan', () => {
  let dir: string; let plan: string; let file: string;
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'pq-livetest-notes-')));
    plan = join(dir, '2026-12-06-example_plan.md');
    file = join(dir, '2026-12-06-example_plan_livetest.md');
    writeFileSync(plan, '# Example\n');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('creates the file with the header, a link back to the plan and one section per check', async () => {
    expect(await appendLiveChecks(plan, [check('Face ID unlock'), check('Signed build')])).toEqual(['Face ID unlock', 'Signed build']);
    const text = readFileSync(file, 'utf8');
    expect(text).toContain(LIVETEST_HEADER);
    expect(text).toContain('Plan: [2026-12-06-example](2026-12-06-example_plan.md)');
    expect(text).toContain('## Face ID unlock');
    expect(text).toContain('## Signed build');
    expect(text).toContain('**Steps:** Open the app.');
    expect(text).toContain('**Expected result:** It works.');
    expect(text).toContain('**Why it could not run now:** No test computer.');
  });

  it('adds to an existing file, keeps what is there and does not repeat a title', async () => {
    writeFileSync(file, '# Mine\n\nKeep this.\n\n## Face ID unlock\n\nAlready here.\n');
    expect(await appendLiveChecks(plan, [check('Face ID unlock'), check('Signed build')])).toEqual(['Signed build']);
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('Keep this.');
    expect(text.match(/Face ID unlock/g)).toHaveLength(1);
    expect(text).toContain('## Signed build');
    expect(await appendLiveChecks(plan, [check('Signed build')])).toEqual([]);
  });

  it('uses the file beside a completed plan name, and the name without _plan when that one exists', async () => {
    const bare = join(dir, '2026-12-06-example_livetest.md');
    writeFileSync(bare, '# Bare\n');
    await appendLiveChecks(join(dir, '2026-12-06-example_plan_completed.md'), [check('A check')]);
    expect(readFileSync(bare, 'utf8')).toContain('## A check');
    expect(existsSync(file)).toBe(false);
  });

  it('keeps the file\'s own line endings', async () => {
    writeFileSync(file, '# Mine\r\n\r\nText\r\n');
    await appendLiveChecks(plan, [check('Signed build')]);
    expect(readFileSync(file, 'utf8')).not.toMatch(/[^\r]\n/);
  });

  it('never overwrites a file that was saved between the read and the write', async () => {
    writeFileSync(file, '# Mine\n');
    race.file = file;
    await expect(appendLiveChecks(plan, [check('Signed build')])).rejects.toThrow(/changed/);
    expect(readFileSync(file, 'utf8')).toContain('Saved by someone else.');
    expect(readFileSync(file, 'utf8')).not.toContain('Signed build');
  });

  it('leaves no copy of the live-check file in the plan\'s folder but the retained original', async () => {
    writeFileSync(file, '# Mine\n');
    await appendLiveChecks(plan, [check('Signed build')]);
    expect(readdirSync(dir).filter(name => name.endsWith('.md')).sort()).toEqual(['2026-12-06-example_plan.md', '2026-12-06-example_plan_livetest.md']);
  });
});

describe('reading a live-check file', () => {
  const boxes = [
    '# Live checks', '', '- [ ] Face ID unlock', '  Needs a phone.', '> Needs you (2026-12-06): A paired iPhone', '',
    '- [x] Signed build', '> Passed (2026-12-05)', '', '- [ ] Push alert', '  Steps here.', '', '## Notes', 'Text.', '```', '- [ ] not a box', '> Needs you (2026-12-06): inside a fence', '```',
  ].join('\n');

  it('reads the open boxes with the lines under them, and ignores a code fence', () => {
    expect(uncheckedChecks(boxes)).toEqual([
      { title: 'Face ID unlock', block: 'Needs a phone.\n> Needs you (2026-12-06): A paired iPhone' },
      { title: 'Push alert', block: 'Steps here.' },
    ]);
  });

  it('gives no open checks for a file with no tick boxes', () => {
    expect(uncheckedChecks('# Checks\n\n## Check 1\n\nText\n')).toEqual([]);
  });

  it('reads the three line forms under a box', () => {
    const text = `${boxes}\n`;
    expect(markLines(text)).toEqual([
      { kind: 'needs-you', date: '2026-12-06', text: 'A paired iPhone', check: 'Face ID unlock', boxTicked: false },
      { kind: 'passed', date: '2026-12-05', text: '', check: 'Signed build', boxTicked: true },
    ]);
  });

  it('reads the three line forms under a heading in a file with no boxes', () => {
    const text = ['# Checks', '', '## Check 1: login', '', 'Steps.', '> Failed (2026-12-04): LT-12', '', '## Check 2: export', '> Needs you (2026-12-06): A signed-in account', '',
      '## Check 3: logout', '> Passed (2026-12-03)', ''].join('\n');
    expect(markLines(text)).toEqual([
      { kind: 'failed', date: '2026-12-04', text: 'LT-12', check: 'Check 1: login', boxTicked: null },
      { kind: 'needs-you', date: '2026-12-06', text: 'A signed-in account', check: 'Check 2: export', boxTicked: null },
      { kind: 'passed', date: '2026-12-03', text: '', check: 'Check 3: logout', boxTicked: null },
    ]);
  });

  it('counts ticked boxes and Passed lines (a box and its own line once), Failed lines and Needs you lines', () => {
    expect(countMarks(boxes)).toEqual({ passed: 1, failed: 0, needsYou: 1 });
    const headings = '## A\n> Passed (2026-12-01)\n## B\n> Failed (2026-12-01): LT-1\n## C\n> Needs you (2026-12-01): x\n';
    expect(countMarks(headings)).toEqual({ passed: 1, failed: 1, needsYou: 1 });
  });

  it('is only waiting for James when it has open boxes and every one has a Needs you line', () => {
    expect(fileOnlyNeedsYou(boxes)).toBe(false);
    expect(fileOnlyNeedsYou('- [ ] One\n> Needs you (2026-12-06): a\n- [ ] Two\n> Needs you (2026-12-06): b\n- [x] Done\n')).toBe(true);
    expect(fileOnlyNeedsYou('## No boxes\n> Needs you (2026-12-06): a\n')).toBe(false);
  });
});

describe('marking what needs James', () => {
  const date = '2026-12-06';
  it('adds the line at the end of the matching box, ignoring case and spacing', () => {
    const text = '- [ ] Face   ID unlock\n  Steps.\n\n- [ ] Push alert\n';
    const out = markNeedsYou(text, 'face id', 'A paired iPhone', date);
    expect(out).toBe('- [ ] Face   ID unlock\n  Steps.\n\n> Needs you (2026-12-06): A paired iPhone\n\n- [ ] Push alert\n');
    expect(markLines(out)).toMatchObject([{ kind: 'needs-you', check: 'Face   ID unlock', boxTicked: false }]);
  });

  it('adds under the matching heading when the file has no boxes', () => {
    const out = markNeedsYou('# C\n\n## Check 2: export\n\nSteps.\n\n## Check 3\n', 'check 2', 'A signed-in account', date);
    expect(markLines(out)).toMatchObject([{ kind: 'needs-you', text: 'A signed-in account', check: 'Check 2: export' }]);
    expect(out.indexOf('Needs you')).toBeLessThan(out.indexOf('## Check 3'));
  });

  it('adds under the end-of-file heading when nothing matches or no check is given, creating it once', () => {
    let out = markNeedsYou('# C\n\n- [ ] One\n', 'something else', 'First thing', date);
    out = markNeedsYou(out, null, 'Second thing', date);
    expect(out.split(WAITING_HEADING)).toHaveLength(2);
    expect(markLines(out).map(mark => [mark.text, mark.check])).toEqual([['First thing', 'Waiting (added by the queue)'], ['Second thing', 'Waiting (added by the queue)']]);
  });

  it('does not repeat a line with the same text, in a box or under the end-of-file heading', () => {
    const once = markNeedsYou('- [ ] One\n', 'one', 'A thing', date);
    expect(markNeedsYou(once, 'one', 'a   thing', date)).toBe(once);
    const waiting = markNeedsYou('# C\n', null, 'A thing', date);
    expect(markNeedsYou(waiting, null, 'A thing', date)).toBe(waiting);
  });

  it('files a finding under the first box or heading its summary names', () => {
    const text = '## Check 1: login\n- [ ] Face ID unlock\n';
    expect(checkNamedIn(text, 'The Face ID unlock needs a phone')).toBe('Face ID unlock');
    expect(checkNamedIn(text, 'Check 1: login cannot start')).toBe('Check 1: login');
    expect(checkNamedIn(text, 'Nothing here')).toBeNull();
  });
});

describe('writing Needs you lines into a live-check file', () => {
  let dir: string; let file: string;
  beforeEach(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'pq-needs-you-'))); file = join(dir, 'x_livetest.md'); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('adds one line per finding, under its check or at the end, and skips one the file already says', async () => {
    writeFileSync(file, '# L\n\n- [ ] Face ID unlock\n> Needs you (2026-12-05): A paired iPhone\n\n- [ ] Push alert\n');
    const added = await addNeedsYouLines(file, [
      { summary: 'Face ID unlock needs a phone', missing: 'A paired iPhone' },
      { summary: 'Push alert needs an APNs key', missing: 'An APNs key' },
      { summary: 'Something unrelated', missing: 'A VPN' },
    ], '2026-12-06');
    expect(added).toBe(2);
    expect(markLines(readFileSync(file, 'utf8')).map(mark => [mark.text, mark.check])).toEqual([
      ['A paired iPhone', 'Face ID unlock'], ['An APNs key', 'Push alert'], ['A VPN', 'Waiting (added by the queue)'],
    ]);
  });
});
