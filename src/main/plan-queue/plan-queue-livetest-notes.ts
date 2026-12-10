/**
 * Reads and writes a plan's live-check file (`<plan>_livetest.md`) for the queue's own code: the unmet checks of a plan
 * that landed on setup findings, and the "Needs you" lines of a live-check job.
 *
 * Everything here works on the ROOT checkout's copy of that file, never a copy in a job's folder: a planning file is never
 * in a job's folder or a commit, so nothing here is checkpointed. About half of the open live-check files have no tick
 * boxes, in several layouts, so the readers go by the `> Needs you (<date>): ...`, `> Failed (<date>): LT-<n>` and
 * `> Passed (<date>)` lines wherever they sit, and by the nearest tick box or heading above each.
 */
import { access, readFile, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { changeDocumentFile, documentFileIdentity } from './plan-queue-document-mutation';
import { livetestPathsFor, mentions, normalise } from './plan-queue-deferred-checks';

/** One check a plan could not run, as the live-check file records it. */
export interface LiveCheck { title: string; steps: string; expectedResult: string; whyDeferred: string }

/** The remediation header every live-check file carries (`AGENTS.md`, "Live-Test Deferral"). */
export const LIVETEST_HEADER = '> **If a defect is reproduced:** read [the live-test campaign runbook](livetest-campaign-runbook.md), run `node scripts/next-lt-id.mjs --reserve`, '
  + 'record it in [the remediation register](livetest-remediation-register.md) as a new `LT-NNN` item and link an active remediation plan. '
  + 'Never add content to a closed `_completed` plan. Keep per-check evidence here and never record codes, tokens, environment values or credentials.';

/** The heading a "Needs you" line goes under when no check in the file matches it. */
export const WAITING_HEADING = '## Waiting (added by the queue)';

const FENCE = /^\s*(`{3,}|~{3,})/;
const BOX = /^\s*[-*]\s+\[( |x|X)\]\s*(.*)$/;
const HEADING = /^#{1,6}\s+(.*?)\s*#*\s*$/;
const MARK = /^\s*>\s*(Needs you|Failed|Passed)\s*\(([^)]*)\)\s*(?::\s*(.*?))?\s*$/;

export type MarkKind = 'needs-you' | 'failed' | 'passed';
export interface MarkLine { kind: MarkKind; date: string; text: string; check: string | null; boxTicked: boolean | null }
interface Unit { kind: 'box' | 'heading'; line: number; title: string; ticked: boolean; end: number }

const KINDS: Record<string, MarkKind> = { 'Needs you': 'needs-you', Failed: 'failed', Passed: 'passed' };
const eolOf = (text: string): string => (text.includes('\r\n') ? '\r\n' : '\n');
const linesOf = (text: string): string[] => text.split(/\r?\n/);

/** Line numbers outside code fences: `true` where a line is real document text. */
function outsideFences(lines: readonly string[]): boolean[] {
  const real: boolean[] = [];
  let fence: string | null = null;
  for (const line of lines) {
    const opening = FENCE.exec(line)?.[1] ?? null;
    if (fence === null) { real.push(opening === null); if (opening) fence = opening[0]; }
    else { real.push(false); if (opening && opening[0] === fence) fence = null; }
  }
  return real;
}

/** Every tick box and heading, each with the line where its block ends (the next box or heading, or the end of the file). */
function units(lines: readonly string[]): Unit[] {
  const real = outsideFences(lines);
  const found: Omit<Unit, 'end'>[] = [];
  lines.forEach((line, index) => {
    if (!real[index]) return;
    const box = BOX.exec(line);
    if (box) { found.push({ kind: 'box', line: index, title: box[2].trim(), ticked: box[1] !== ' ' }); return; }
    const heading = HEADING.exec(line);
    if (heading) found.push({ kind: 'heading', line: index, title: heading[1].trim(), ticked: false });
  });
  return found.map((unit, at) => ({ ...unit, end: found[at + 1]?.line ?? lines.length }));
}

/** The open tick boxes (outside code fences), each with the lines under it up to the next box or heading. A file with no tick boxes gives an empty list. */
export function uncheckedChecks(text: string): { title: string; block: string }[] {
  const lines = linesOf(text);
  return units(lines).filter(unit => unit.kind === 'box' && !unit.ticked)
    .map(unit => ({ title: unit.title, block: lines.slice(unit.line + 1, unit.end).join('\n').trim() }));
}

/** Every `Needs you`, `Failed` and `Passed` line, wherever it sits, with the tick box or heading it is under. */
export function markLines(text: string): MarkLine[] {
  const lines = linesOf(text);
  const real = outsideFences(lines);
  const all = units(lines);
  const marks: MarkLine[] = [];
  lines.forEach((line, index) => {
    const match = real[index] ? MARK.exec(line) : null;
    if (!match) return;
    const before = all.filter(unit => unit.line < index);
    const box = before.filter(unit => unit.kind === 'box').at(-1);
    const heading = before.filter(unit => unit.kind === 'heading').at(-1);
    const under = box && box.end > index ? box : undefined;
    const nearest = under ?? heading;
    marks.push({ kind: KINDS[match[1]], date: match[2].trim(), text: match[3] ?? '', check: nearest?.title ?? null, boxTicked: under ? under.ticked : null });
  });
  return marks;
}

/**
 * Passed: ticked boxes plus `Passed` lines (a line under a ticked box is the same check, counted once). Failed: `Failed` lines.
 * Needs you: `Needs you` lines.
 */
export function countMarks(text: string): { passed: number; failed: number; needsYou: number } {
  const lines = linesOf(text);
  const marks = markLines(text);
  return {
    passed: units(lines).filter(unit => unit.kind === 'box' && unit.ticked).length + marks.filter(mark => mark.kind === 'passed' && mark.boxTicked !== true).length,
    failed: marks.filter(mark => mark.kind === 'failed').length,
    needsYou: marks.filter(mark => mark.kind === 'needs-you').length,
  };
}

/** True when the file has open tick boxes and every one carries a `Needs you` line: nothing is left that a run could do. */
export function fileOnlyNeedsYou(text: string): boolean {
  const open = uncheckedChecks(text);
  return open.length > 0 && open.every(check => check.block.split('\n').some(line => MARK.exec(line)?.[1] === 'Needs you'));
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** The block of a unit as `[first line, end)`, trimmed of trailing blank lines so a new line goes after the last real one. */
function insertionPoint(lines: readonly string[], unit: Pick<Unit, 'line' | 'end'>): number {
  let at = unit.end;
  while (at > unit.line + 1 && lines[at - 1].trim() === '') at -= 1;
  return at;
}

function hasNeedsYou(lines: readonly string[], unit: Pick<Unit, 'line' | 'end'>, missing: string): boolean {
  return lines.slice(unit.line + 1, unit.end).some(line => {
    const match = MARK.exec(line);
    return match?.[1] === 'Needs you' && normalise(match[3] ?? '') === normalise(missing);
  });
}

function insertLine(lines: string[], at: number, line: string): void {
  const previous = lines[at - 1] ?? '';
  const blank = previous.trim() !== '' && !previous.trimStart().startsWith('>');
  lines.splice(at, 0, ...(blank ? ['', line] : [line]));
}

/** The title of the first tick box, or else heading, whose text the given text contains: where a finding about that check is filed. */
export function checkNamedIn(text: string, summary: string): string | null {
  const wanted = normalise(summary);
  const all = units(linesOf(text)).filter(unit => normalise(unit.title).length >= 3 && wanted.includes(normalise(unit.title)));
  return (all.find(unit => unit.kind === 'box') ?? all[0])?.title ?? null;
}

/**
 * Adds `> Needs you (<date>): <missing>` at the end of the block of the tick box or heading whose text contains `check`
 * (case and spacing ignored); when `check` is null or nothing matches, under `## Waiting (added by the queue)` at the end
 * of the file, created once. A block that already has a `Needs you` line with the same text is left as it is.
 */
export function markNeedsYou(text: string, check: string | null, missing: string, date: string): string {
  const eol = eolOf(text);
  const lines = linesOf(text);
  const line = `> Needs you (${date}): ${oneLine(missing)}`;
  const wanted = check ? normalise(check) : '';
  const all = units(lines);
  const match = wanted ? (all.find(unit => unit.kind === 'box' && normalise(unit.title).includes(wanted))
    ?? all.find(unit => unit.kind === 'heading' && normalise(unit.title).includes(wanted))) : undefined;
  if (match) {
    if (hasNeedsYou(lines, match, missing)) return text;
    insertLine(lines, insertionPoint(lines, match), line);
    return lines.join(eol);
  }
  const waiting = all.find(unit => unit.kind === 'heading' && unit.title === WAITING_HEADING.replace(/^#+\s*/, ''));
  if (waiting) {
    if (hasNeedsYou(lines, waiting, missing)) return text;
    insertLine(lines, insertionPoint(lines, waiting), line);
    return lines.join(eol);
  }
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  return [...lines, '', WAITING_HEADING, '', line, ''].join(eol);
}

const planNameOf = (documentPath: string): string => path.basename(documentPath, '.md').replace(/_completed$/, '').replace(/_plan$/, '');

/** The live-check file beside a plan: the first candidate that exists, otherwise the first name. */
export async function livetestFileFor(documentPath: string): Promise<string> {
  const candidates = livetestPathsFor(documentPath);
  for (const candidate of candidates) {
    try { await access(candidate); return candidate; } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return candidates[0];
}

function sectionFor(check: LiveCheck): string {
  return [`## ${oneLine(check.title)}`, '', `**Steps:** ${check.steps.trim()}`, '', `**Expected result:** ${check.expectedResult.trim()}`, '',
    `**Why it could not run now:** ${check.whyDeferred.trim()}`].join('\n');
}

function newFile(documentPath: string, sections: readonly string[]): string {
  const name = planNameOf(documentPath);
  return [`# Live checks: ${name}`, '', LIVETEST_HEADER, '', `Plan: [${name}](${path.basename(documentPath)})`, '',
    'Prerequisites: each check below could not run when the plan landed, because a tool, account or test computer it needs was not available. '
    + 'Set that up, then run the check with the steps given and record the evidence here.', '', ...sections.flatMap(section => [section, ''])].join('\n');
}

/**
 * Writes the checks into the root checkout's live-check file for this plan: creates it (exclusively, so a file saved at the
 * same moment is never overwritten) or adds to it the way a plan's Status line is changed, so an edit saved in between is
 * never lost. A check whose title the file already holds is not written twice. Returns the titles written.
 */
export async function appendLiveChecks(documentPath: string, checks: readonly LiveCheck[]): Promise<string[]> {
  for (let attempt = 0; ; attempt += 1) {
    const file = await livetestFileFor(documentPath);
    let existing: { identity: ReturnType<typeof documentFileIdentity>; bytes: Buffer } | null = null;
    try {
      const identity = documentFileIdentity(file);
      existing = { identity, bytes: await readFile(file) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const body = existing ? normalise(existing.bytes.toString('utf8')) : '';
    const fresh = checks.filter(check => !mentions(body, check.title));
    if (!fresh.length) return [];
    const sections = fresh.map(sectionFor);
    if (!existing) {
      try { await writeFile(file, newFile(documentPath, sections), { flag: 'wx' }); return fresh.map(check => check.title); } catch (error) {
        // Created by someone else a moment ago: add to it instead.
        if ((error as NodeJS.ErrnoException).code === 'EEXIST' && attempt < 2) continue;
        throw error;
      }
    }
    const before = existing.bytes.toString('utf8');
    const eol = eolOf(before);
    changeDocumentFile(existing.identity, existing.bytes, `${before.replace(/\s+$/, '')}\n\n${sections.join('\n\n')}\n`.replace(/\r?\n/g, eol));
    return fresh.map(check => check.title);
  }
}

/**
 * Adds a `Needs you` line for each thing a live-check job could not settle, to the live-check file the job works on (its
 * document, in the root checkout). A thing the file already says, in any `Needs you` line, is not added again.
 * Returns how many lines were added.
 */
export async function addNeedsYouLines(file: string, needs: readonly { summary: string; missing: string }[], date: string): Promise<number> {
  const identity = documentFileIdentity(file);
  const bytes = await readFile(file);
  const before = bytes.toString('utf8');
  let text = before;
  let added = 0;
  for (const need of needs) {
    if (markLines(text).some(mark => mark.kind === 'needs-you' && normalise(mark.text) === normalise(need.missing))) continue;
    text = markNeedsYou(text, checkNamedIn(text, need.summary), need.missing, date);
    added += 1;
  }
  if (text !== before) changeDocumentFile(identity, bytes, text);
  return added;
}
