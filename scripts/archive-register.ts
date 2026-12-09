/**
 * Moves closed entries of the live-test remediation register into its archive.
 * Read-only unless --apply. Never commits. The archive format is pinned by
 * scripts/__tests__/livetest-register-archive.spec.ts, which this script does not share patterns with.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ARCHIVE_FILE = 'livetest-remediation-register-archive-2026.md';
const DEFAULT_REGISTER = fileURLToPath(new URL('../docs/plans/livetest-remediation-register.md', import.meta.url));
const DEFAULT_ARCHIVE = fileURLToPath(new URL(`../docs/plans/${ARCHIVE_FILE}`, import.meta.url));

/** An index status cell must begin with one of these for its id to count as closed. */
export const CLOSING_WORDS = [
  '**CLOSED',
  '**FIXED + VERIFIED',
  '**FIXED + LIVE VERIFIED',
  '**CONFIRMED FIXED LIVE',
  '**FIXED on main; LIVE CHECKED',
  '**FIXED + REGRESSION-TESTED + LIVE-VERIFIED',
  '**FIXED + REGRESSION-TESTED + CONFIRMED LIVE',
] as const;

/** Any row matching this keeps its id in the register. Deliberately wider than the existing archive spec's own pattern. */
export const OUTSTANDING =
  /live (re-?)?check (pending|on a deployed.*still to do)|live re-?check pending|re-verify after landing|still to do|not yet done|remains open|not re-observed|not rechecked|re-audit not|pending|not repaired|not fixed|\bopen\b|awaiting|re-?check|not (live-)?verified|unverified|partly/i;

export type LeftReason = 'stub' | 'multiple-or-archived' | 'no-section' | 'own-anchor' | 'fenced-heading' | 'index-follows';

export const LEFT_REASON_WORDS: Record<LeftReason, string> = {
  stub: 'already a link stub',
  'multiple-or-archived': 'more than one section, or already in the archive',
  'no-section': 'no section',
  'own-anchor': 'holds an anchor that other entries link to',
  'fenced-heading': 'holds a fenced line that looks like an entry heading',
  'index-follows': 'followed by an index table instead of another entry',
};

export interface ArchivePlan {
  register: string;
  archive: string;
  moved: { id: string; bytes: number }[];
  left: { id: string; reason: LeftReason }[];
}

interface Section {
  id: string;
  start: number;
  /** Last line of text, after trailing blanks and anchors are trimmed off. */
  end: number;
  stoppedAtIndex: boolean;
}

const ANCHOR_LINE = /^<a id="[^"]*"><\/a>\s*$/;
const HEADING = /^#{1,6} /;
const stubLine = (key: string) => `[Read the detail](${ARCHIVE_FILE}#${key}-archived-detail).`;
const STUB_ANY = new RegExp(`^\\[Read the detail\\]\\(${ARCHIVE_FILE.replace(/\./g, '\\.')}#[^)]+\\)\\.$`);

/** True for each line that is inside, or is a marker of, a code fence: such lines are plain text. */
function fencedLines(lines: string[]): boolean[] {
  let inside = false;
  return lines.map(line => {
    if (line.startsWith('```')) {
      inside = !inside;
      return true;
    }
    return inside;
  });
}

function indexHeadings(lines: string[], fenced: boolean[]): Set<number> {
  const result = new Set<number>();
  lines.forEach((line, i) => {
    if (fenced[i] || !line.startsWith('### ')) return;
    for (let j = i + 1; j < lines.length; j++) {
      if (fenced[j]) continue;
      if (HEADING.test(lines[j])) return;
      if (lines[j].startsWith('| ID |')) {
        result.add(i);
        return;
      }
    }
  });
  return result;
}

function findSections(lines: string[], fenced: boolean[], indexAt: Set<number>): Section[] {
  const sections: Section[] = [];
  lines.forEach((line, i) => {
    const id = fenced[i] ? undefined : /^## (LT-\d+)\b/.exec(line)?.[1];
    if (!id) return;
    let stop = i + 1;
    while (stop < lines.length && !((!fenced[stop] && lines[stop].startsWith('## ')) || indexAt.has(stop))) stop++;
    let end = stop - 1;
    while (end > i && (lines[end].trim() === '' || (!fenced[end] && ANCHOR_LINE.test(lines[end])))) end--;
    sections.push({ id, start: i, end, stoppedAtIndex: indexAt.has(stop) });
  });
  return sections;
}

interface Row {
  line: string;
  ids: string[];
  status: string | undefined;
}

function indexRows(lines: string[], fenced: boolean[]): Row[] {
  const rows: Row[] = [];
  lines.forEach((line, i) => {
    if (fenced[i] || !line.startsWith('|')) return;
    const cells = line.split('|').slice(1);
    if (cells.length > 0 && cells[cells.length - 1].trim() === '') cells.pop();
    if (cells.length < 2) return;
    const first = cells[0].trim();
    if (!/^LT-\d+(\s*,\s*LT-\d+)*$/.test(first)) return;
    const afterIds = cells[1].trim();
    rows.push({ line, ids: first.split(',').map(id => id.trim()), status: /^P\d$/.test(afterIds) ? cells[2]?.trim() : afterIds });
  });
  return rows;
}

function closedIds(rows: Row[]): string[] {
  const ids = new Set(rows.flatMap(row => row.ids));
  return [...ids].filter(id => {
    const named = rows.filter(row => row.ids.includes(id));
    return (
      named.some(row => row.ids.length === 1) &&
      named.every(row => row.status !== undefined && CLOSING_WORDS.some(word => row.status!.startsWith(word))) &&
      !named.some(row => OUTSTANDING.test(row.line))
    );
  });
}

const isStub = (sectionLines: string[], fenced: boolean[]) =>
  sectionLines.every((line, i) => fenced[i] === false && (line.trim() === '' || HEADING.test(line) || STUB_ANY.test(line)));

/** Decides what moves and builds both new texts. Pure; nothing is written. */
export function planArchiveMove(registerText: string, archiveText: string): ArchivePlan {
  const lines = registerText.split('\n');
  const fenced = fencedLines(lines);
  const sections = findSections(lines, fenced, indexHeadings(lines, fenced));
  const archivedIds = new Set([...archiveText.matchAll(/^## (LT-\d+)\b/gm)].map(match => match[1]));

  const moving: Section[] = [];
  const left: ArchivePlan['left'] = [];
  for (const id of closedIds(indexRows(lines, fenced))) {
    const own = sections.filter(section => section.id === id);
    const text = (section: Section) => lines.slice(section.start, section.end + 1);
    const flags = (section: Section) => fenced.slice(section.start, section.end + 1);
    let reason: LeftReason | undefined;
    if (own.length === 0) reason = 'no-section';
    else if (own.every(section => isStub(text(section), flags(section)))) reason = 'stub';
    else if (own.length > 1 || archivedIds.has(id)) reason = 'multiple-or-archived';
    else if (text(own[0]).some((line, i) => !flags(own[0])[i] && line.includes('<a id='))) reason = 'own-anchor';
    else if (text(own[0]).some((line, i) => flags(own[0])[i] && /^## LT-\d+\b/.test(line))) reason = 'fenced-heading';
    else if (own[0].stoppedAtIndex) reason = 'index-follows';
    if (reason) left.push({ id, reason });
    else moving.push(own[0]);
  }
  moving.sort((a, b) => a.start - b.start);

  const moved: ArchivePlan['moved'] = [];
  let archive = archiveText;
  if (moving.length > 0 && !archive.endsWith('\n')) archive += '\n';
  for (const section of moving) {
    const body = lines.slice(section.start, section.end + 1).join('\n');
    archive += `\n<a id="${section.id.toLowerCase()}-archived-detail"></a>\n\n${body}\n`;
    moved.push({ id: section.id, bytes: Buffer.byteLength(body) });
  }
  for (const section of [...moving].reverse()) {
    const stub = stubLine(section.id.toLowerCase());
    const kept: string[] = [];
    for (let i = section.start; i <= section.end; i++) if (!fenced[i] && /^#{2,6} /.test(lines[i])) kept.push(lines[i], '', stub, '');
    // The blank line that already follows the section stands in for the stub's own closing blank line.
    if (lines[section.end + 1]?.trim() === '') kept.pop();
    lines.splice(section.start, section.end - section.start + 1, ...kept);
  }
  return { register: lines.join('\n'), archive, moved, left };
}

const keyLines = (text: string) => {
  const lines = text.split('\n');
  const fenced = fencedLines(lines);
  return lines.filter((line, i) => !fenced[i] && (/^#{2,6} /.test(line) || ANCHOR_LINE.test(line)));
};

/** Every reason the move would break a link or an index row; empty when it is safe to write. */
export function checkMove(oldRegister: string, newRegister: string, newArchive: string): string[] {
  const problems: string[] = [];
  const oldKeys = keyLines(oldRegister);
  const newKeys = keyLines(newRegister);
  if (oldKeys.length !== newKeys.length || oldKeys.some((line, i) => line !== newKeys[i])) {
    problems.push('a heading or anchor line of the register would be lost, added or reordered');
  }
  const rowsOf = (text: string) => {
    const lines = text.split('\n');
    return indexRows(lines, fencedLines(lines)).map(row => row.line);
  };
  const oldRows = rowsOf(oldRegister);
  const newRows = rowsOf(newRegister);
  if (oldRows.length !== newRows.length || oldRows.some((row, i) => row !== newRows[i])) problems.push('an index row would change');
  const anchors = new Set([...newArchive.matchAll(/<a id="([^"]+)"><\/a>/g)].map(match => match[1]));
  const missing = [...newRegister.matchAll(new RegExp(`${ARCHIVE_FILE.replace(/\./g, '\\.')}#([a-z0-9-]+)`, 'g'))].map(match => match[1]).filter(anchor => !anchors.has(anchor));
  if (missing.length > 0) problems.push(`a register link points at an archive anchor that does not exist: ${[...new Set(missing)].join(', ')}`);
  const archivedIds = [...newArchive.matchAll(/^## (LT-\d+)\b/gm)].map(match => match[1]);
  if (new Set(archivedIds).size !== archivedIds.length) problems.push('an id would have two entries in the archive');
  return problems;
}

export interface ArchiveRegisterOptions {
  registerPath: string;
  archivePath: string;
  apply: boolean;
  /** Test hook: runs after both files are read and the move is checked, before anything is written. */
  beforeWrite?: () => void;
  /** Test hook: runs after the archive is written, before the register is written. */
  afterArchiveWrite?: () => void;
}

export interface ArchiveRegisterResult extends ArchivePlan {
  applied: boolean;
  registerBytesBefore: number;
  registerBytesAfter: number;
}

function replaceFile(path: string, text: string): void {
  const temporary = `${path}.archive-register.tmp`;
  writeFileSync(temporary, text);
  renameSync(temporary, path);
}

export function archiveRegister(options: ArchiveRegisterOptions): ArchiveRegisterResult {
  const registerText = readFileSync(options.registerPath, 'utf8');
  const archiveText = existsSync(options.archivePath) ? readFileSync(options.archivePath, 'utf8') : '';
  const plan = planArchiveMove(registerText, archiveText);
  const problems = checkMove(registerText, plan.register, plan.archive);
  if (problems.length > 0) throw new Error(`Nothing was written. The move failed its own check: ${problems.join('; ')}.`);
  const result: ArchiveRegisterResult = {
    ...plan,
    applied: false,
    registerBytesBefore: Buffer.byteLength(registerText),
    registerBytesAfter: Buffer.byteLength(plan.register),
  };
  if (!options.apply || plan.moved.length === 0) return result;
  options.beforeWrite?.();
  const readRegister = () => readFileSync(options.registerPath, 'utf8');
  const readArchive = () => (existsSync(options.archivePath) ? readFileSync(options.archivePath, 'utf8') : '');
  if (readRegister() !== registerText || readArchive() !== archiveText) {
    throw new Error('Nothing was written: the register or its archive changed while the script was working. Run it again.');
  }
  replaceFile(options.archivePath, plan.archive);
  options.afterArchiveWrite?.();
  // The archive is written first, so a stop here leaves only extra copies. Both files are checked again before the register is replaced.
  if (readRegister() !== registerText || readArchive() !== plan.archive) {
    throw new Error('The register or its archive changed after the archive was written. The register was not changed; the archive may hold extra copies. Check both files, then run the script again.');
  }
  replaceFile(options.registerPath, plan.register);
  if (readRegister() !== plan.register || readArchive() !== plan.archive) {
    throw new Error('The register or its archive changed just after the register was written. Check that every register link still lands in the archive, then run the script again.');
  }
  return { ...result, applied: true };
}

function describe(result: ArchiveRegisterResult): string[] {
  const bytes = result.moved.reduce((sum, entry) => sum + entry.bytes, 0);
  const count = (reason: LeftReason) => result.left.filter(entry => entry.reason === reason).length;
  const out = [
    result.moved.length === 0
      ? 'Nothing to move.'
      : `${result.applied ? 'Moved' : 'Would move'} ${result.moved.length} closed entries (${bytes} bytes) to the archive.`,
    `Closed entries already link stubs: ${count('stub')}.`,
    ...(Object.keys(LEFT_REASON_WORDS) as LeftReason[])
      .filter(reason => reason !== 'stub')
      .map(reason => `Closed entries left where they are, ${LEFT_REASON_WORDS[reason]}: ${count(reason)}.`),
    `Register size: ${result.registerBytesBefore} bytes before, ${result.registerBytesAfter} bytes after.`,
  ];
  if (result.moved.length > 0) out.push(`Entries: ${result.moved.map(entry => entry.id).join(', ')}.`);
  if (!result.applied && result.moved.length > 0) out.push('Nothing was written. Add --apply to write it.');
  return out;
}

function main(): void {
  const result = archiveRegister({ registerPath: DEFAULT_REGISTER, archivePath: DEFAULT_ARCHIVE, apply: process.argv.includes('--apply') });
  for (const line of describe(result)) console.log(line);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    main();
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
