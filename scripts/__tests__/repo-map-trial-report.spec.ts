import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../repo-map-trial-report.mjs', pathToFileURL(__filename)));
const FIRST_EVENT = '2026-12-10T09:00:00.000Z';
const ENDS_AT = '2027-01-20T00:00:00.000Z';
const LISTED = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts'];

let root = '';
let userdata = '';
let projects = '';
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'repo-map-trial-'));
  userdata = join(root, 'userdata');
  projects = join(root, 'projects');
  mkdirSync(join(userdata, 'session-policy'), { recursive: true });
  mkdirSync(join(projects, 'fixture'), { recursive: true });
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

const jsonl = (rows: unknown[]) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n';

/** One session: an event in the policy file and a Claude transcript that reads `reads` in order. */
function addSession(
  id: string, arm: 'on' | 'off', reads: string[],
  options: { provider?: string; at?: string; transcript?: boolean } = {},
): Record<string, unknown> {
  const at = options.at ?? FIRST_EVENT;
  const event = { at, event: 'repo-map-arm', instanceId: `inst-${id}`, sessionId: id, provider: options.provider ?? 'claude',
    arm, paths: LISTED, trialEndsAt: ENDS_AT };
  if (options.transcript !== false) {
    writeFileSync(join(projects, 'fixture', `${id}.jsonl`), jsonl(reads.map((file, index) => ({
      type: 'assistant', timestamp: at,
      message: { id: `m-${id}-${index}`, role: 'assistant', content: [
        { type: 'text', text: 'Reading.' },
        { type: 'tool_use', id: `t-${index}`, name: 'Read', input: { file_path: file } },
      ] },
    }))));
  }
  return event;
}

/** Writes the events (grouped into day files by their `at`). */
function writeEvents(events: Record<string, unknown>[]): void {
  const byDay = new Map<string, Record<string, unknown>[]>();
  for (const event of events) {
    const day = String(event['at']).slice(0, 10);
    byDay.set(day, [...(byDay.get(day) ?? []), event]);
  }
  for (const [day, rows] of byDay) writeFileSync(join(userdata, 'session-policy', `${day}.jsonl`), jsonl(rows));
}

function report(now: string): string {
  return execFileSync(process.execPath, [script, '--userdata', userdata, '--projects', projects, '--now', now], { encoding: 'utf8' });
}
const verdictOf = (text: string) => text.split('\n')[0];

/** Reads where `listed` of the first ten distinct reads are on the map (`/work/` prefix like a real transcript path). */
const readsWith = (listed: number): string[] => [
  ...LISTED.slice(0, listed).map((path) => `/work/project/${path}`),
  ...Array.from({ length: 10 - listed }, (_, index) => `/work/project/src/other${index}.ts`),
];

function addArms(onCount: number, offCount: number, onListed: number, offListed: number): Record<string, unknown>[] {
  return [
    ...Array.from({ length: onCount }, (_, i) => addSession(`on-${i}`, 'on', readsWith(onListed))),
    ...Array.from({ length: offCount }, (_, i) => addSession(`off-${i}`, 'off', readsWith(offListed))),
  ];
}

describe('npm run audit:repo-map', () => {
  it('says not yet due with no event at all', () => {
    expect(report('2027-01-01')).toContain('Verdict: not yet due');
  });

  it('says not yet due before the due day, whatever the counts, and prints the three days', () => {
    writeEvents(addArms(120, 120, 4, 1));
    const text = report('2026-12-23T23:59:59.000Z');
    expect(verdictOf(text)).toBe('Verdict: not yet due');
    expect(text).toContain('First event: 2026-12-10');
    expect(text).toContain('Due day: 2026-12-24');
    expect(text).toContain('End day: 2027-01-20');
  });

  it('says helps when due, 100 sessions in each arm and the on average is 5 points or more above off', () => {
    writeEvents(addArms(100, 100, 3, 2));
    const text = report('2026-12-24');
    expect(verdictOf(text)).toBe('Verdict: helps');
    expect(text).toContain('Arm on: 100 sessions, average 30.0% of the first ten file reads listed');
    expect(text).toContain('Arm off: 100 sessions, average 20.0% of the first ten file reads listed');
  });

  it('says no difference when due, 100 in each arm and the gap is under 5 points', () => {
    writeEvents([
      ...Array.from({ length: 100 }, (_, i) => addSession(`on-${i}`, 'on', readsWith(i % 2 === 0 ? 2 : 3))),
      ...Array.from({ length: 100 }, (_, i) => addSession(`off-${i}`, 'off', readsWith(i % 2 === 0 ? 2 : 3))),
    ]);
    expect(verdictOf(report('2026-12-24'))).toBe('Verdict: no difference');
  });

  it('says not enough sessions when due, short in an arm, before the end day', () => {
    writeEvents(addArms(100, 99, 4, 1));
    expect(verdictOf(report('2027-01-19T23:00:00.000Z'))).toBe('Verdict: not enough sessions');
  });

  it('says not measurable when short in an arm and the end day has come', () => {
    writeEvents(addArms(100, 99, 4, 1));
    expect(verdictOf(report('2027-01-20'))).toBe('Verdict: not measurable');
  });

  it('counts only Claude sessions with at least three file reads that have a transcript', () => {
    const events = [
      ...addArms(100, 100, 3, 3),
      addSession('codex-1', 'on', readsWith(0), { provider: 'codex' }),
      addSession('short-1', 'off', ['/work/project/src/a.ts', '/work/project/src/x.ts']),
      addSession('missing-1', 'off', readsWith(0), { transcript: false }),
    ];
    writeEvents(events);
    const text = report('2026-12-24');
    expect(text).toContain('Arm on: 100 sessions');
    expect(text).toContain('Arm off: 100 sessions');
  });

  it('measures the first ten distinct reads, and a read counts only when its path ends with / plus a listed path', () => {
    const noise = (n: number) => Array.from({ length: n }, (_, i) => `/work/project/src/other${i}.ts`);
    writeEvents([
      // Repeats of one listed file count once; a read of "xsrc/a.ts" is not "src/a.ts"; reads after the tenth are ignored.
      addSession('s-1', 'on', ['/work/project/src/a.ts', '/work/project/src/a.ts', '/work/project/xsrc/b.ts',
        ...noise(8), '/work/project/src/c.ts']),
    ]);
    const text = report('2026-12-24');
    expect(text).toContain('Arm on: 1 sessions, average 10.0% of the first ten file reads listed');
  });
});
