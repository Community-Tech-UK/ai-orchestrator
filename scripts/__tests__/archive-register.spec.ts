import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { archiveRegister, checkMove, CLOSING_WORDS, OUTSTANDING, planArchiveMove } from '../archive-register';

const FILE = 'livetest-remediation-register-archive-2026.md';
const stub = (key: string) => `[Read the detail](${FILE}#${key}-archived-detail).`;
const ARCHIVE = `Agents do not read this archive unless a register index row points here.

# Archive

<a id="lt-9100-archived-detail"></a>


## LT-9100: Archived before

Old detail.
`;

const closed = (date = '2026-01-01') => `**CLOSED ${date}** done`;
const indexTable = (...rows: string[]) => ['### Items', '', '| ID | P | Status |', '| --- | --- | --- |', ...rows, ''].join('\n');
const register = (rows: string[], entries: string[]) =>
  ['# Register', '', '## Remediation Index', '', indexTable(...rows), '## Detail', '', ...entries].join('\n');
const section = (id: string, body = `Body text of ${id}, long enough that a stub is shorter than the detail it replaces.`) => `## ${id}: Title\n\n${body}\n\n### Required behaviour\n\nMore text for ${id}.\n`;
const rowOf = (id: string, status = closed()) => `| ${id} | P1 | ${status} |`;

const move = (text: string, archive = ARCHIVE) => planArchiveMove(text, archive);
const rowsOf = (text: string) => text.split('\n').filter(line => /^\| LT-/.test(line));
const leftOf = (plan: ReturnType<typeof move>) => Object.fromEntries(plan.left.map(entry => [entry.id, entry.reason]));

describe('planArchiveMove', () => {
  it('moves a closed entry, leaving the heading stubs and adding the archive anchor and verbatim section', () => {
    const text = register([rowOf('LT-9001')], [section('LT-9001'), section('LT-9500')]);
    const plan = move(text);
    expect(plan.moved.map(entry => entry.id)).toEqual(['LT-9001']);
    expect(plan.register).toContain(
      `## LT-9001: Title\n\n${stub('lt-9001')}\n\n### Required behaviour\n\n${stub('lt-9001')}\n\n## LT-9500: Title`,
    );
    expect(plan.register).not.toContain('Body text of LT-9001');
    expect(plan.register).toContain('More text for LT-9500.');
    expect(plan.archive).toContain(`\n<a id="lt-9001-archived-detail"></a>\n\n${section('LT-9001').trimEnd()}\n`);
    expect(plan.archive.startsWith(ARCHIVE)).toBe(true);
    expect(checkMove(text, plan.register, plan.archive)).toEqual([]);
  });

  it('moves a linked entry whose anchor line and index row stay exactly where they were', () => {
    const rows = [rowOf('LT-9003', '**FIXED + VERIFIED 2026-01-02** [Detail](#lt-9003)')];
    const text = register(rows, [section('LT-9500'), '<a id="lt-9003"></a>\n', section('LT-9003')]);
    const plan = move(text);
    expect(plan.moved.map(entry => entry.id)).toEqual(['LT-9003']);
    expect(plan.register).toContain(`<a id="lt-9003"></a>\n\n## LT-9003: Title\n\n${stub('lt-9003')}\n`);
    expect(rowsOf(plan.register)).toEqual(rowsOf(text));
    expect(plan.register).toContain('More text for LT-9500.');
  });

  it('keeps every index row byte for byte, whatever it names', () => {
    const rows = [rowOf('LT-9001'), rowOf('LT-9002', '**CLOSED** | extra | cells | here'), '| LT-9001–LT-9003 | P1 | a range row |'];
    const text = register(rows, [section('LT-9001'), section('LT-9002')]);
    const plan = move(text);
    expect(plan.moved).toHaveLength(2);
    expect(rowsOf(plan.register)).toEqual(rowsOf(text));
  });

  it('leaves an entry whose row says a check is pending, and one for each added outstanding word', () => {
    const words = ['live check pending', 'pending', 'not repaired', 'not fixed', 'still open', 'awaiting deploy', 're-check', 'recheck', 'not live-verified', 'not verified', 'unverified', 'partly done', 'still to do'];
    const rows = words.map((word, i) => rowOf(`LT-92${String(i).padStart(2, '0')}`, `**CLOSED 2026-01-01** ${word}`));
    const entries = words.map((_, i) => section(`LT-92${String(i).padStart(2, '0')}`));
    const plan = move(register(rows, entries));
    expect(plan.moved).toEqual([]);
    expect(plan.register).toContain('Body text of LT-9200');
    for (const word of words) expect(OUTSTANDING.test(word), word).toBe(true);
  });

  it('only treats the listed leading words as closing', () => {
    expect(CLOSING_WORDS).toContain('**FIXED + VERIFIED');
    const rows = [rowOf('LT-9301', '**FIXED IN CODE 2026-01-01** done'), rowOf('LT-9302', 'Plain text **CLOSED** later in the cell')];
    expect(move(register(rows, [section('LT-9301'), section('LT-9302')])).moved).toEqual([]);
  });

  it('leaves an id with two rows when one is outstanding, and one shared with an id that is not closed', () => {
    const rows = [
      rowOf('LT-9004'),
      rowOf('LT-9004', '**CLOSED** but live check pending'),
      rowOf('LT-9006'),
      '| LT-9007, LT-9008 | P1 | **FIXED IN CODE** not closed |',
      rowOf('LT-9007'),
      rowOf('LT-9008'),
    ];
    const plan = move(register(rows, [section('LT-9004'), section('LT-9006'), section('LT-9007'), section('LT-9008')]));
    expect(plan.moved.map(entry => entry.id)).toEqual(['LT-9006']);
  });

  it('needs one row that names the id alone', () => {
    const plan = move(register(['| LT-9010, LT-9011 | P1 | **CLOSED** both |'], [section('LT-9010'), section('LT-9011')]));
    expect(plan.moved).toEqual([]);
  });

  it('reads the status from a 2-cell row and from a 5-cell row with a priority', () => {
    const rows = ['| LT-9020 | **CLOSED 2026-01-01** two cells |', '| LT-9021 | P2 | **CLOSED 2026-01-01** five | [link](x.md) | note |', '| LT-9022 | P2 | text first | **CLOSED** |'];
    const plan = move(register(rows, [section('LT-9020'), section('LT-9021'), section('LT-9022')]));
    expect(plan.moved.map(entry => entry.id)).toEqual(['LT-9020', 'LT-9021']);
  });

  it('does not cut an entry at a "Current state" sub-heading; the text under it moves with the entry', () => {
    const body = '### Current state in this tree (read 2026-01-01)\n\nCurrent text.\n\n- A list item.';
    const text = register([rowOf('LT-9030')], [section('LT-9030', body), section('LT-9500')]);
    const plan = move(text);
    expect(plan.moved.map(entry => entry.id)).toEqual(['LT-9030']);
    expect(plan.archive).toContain('Current text.');
    expect(plan.register).not.toContain('Current text.');
    expect(plan.register).toContain(`### Current state in this tree (read 2026-01-01)\n\n${stub('lt-9030')}\n`);
  });

  it('ends an entry at an index heading and leaves that entry where it is', () => {
    const entry = `${section('LT-9040')}\n### New findings\n\nA paragraph.\n\n| ID | P | Status |\n| --- | --- | --- |\n| LT-9041 | P1 | **CLOSED** new |\n`;
    const text = register([rowOf('LT-9040')], [entry]);
    const plan = move(text);
    expect(plan.moved).toEqual([]);
    expect(leftOf(plan)).toEqual({ 'LT-9040': 'index-follows', 'LT-9041': 'no-section' });
    expect(plan.register).toBe(text);
  });

  it('leaves an entry with two sections, one already in the archive, and one with an anchor of its own', () => {
    const rows = [rowOf('LT-9050'), rowOf('LT-9100'), rowOf('LT-9052'), rowOf('LT-9053')];
    const entries = [
      section('LT-9050'),
      section('LT-9050', 'Second section.'),
      section('LT-9100'),
      section('LT-9052', '<a id="lt-9052-extra"></a>\n\nHas its own anchor.'),
      section('LT-9053'),
    ];
    const plan = move(register(rows, entries));
    expect(leftOf(plan)).toEqual({ 'LT-9050': 'multiple-or-archived', 'LT-9100': 'multiple-or-archived', 'LT-9052': 'own-anchor' });
    expect(plan.moved.map(entry => entry.id)).toEqual(['LT-9053']);
  });

  it('counts a closed entry that is already a stub, and one with no section', () => {
    const stubbed = `## LT-9060: Title\n\n${stub('lt-9060')}\n`;
    const plan = move(register([rowOf('LT-9060'), rowOf('LT-9061')], [stubbed]));
    expect(leftOf(plan)).toEqual({ 'LT-9060': 'stub', 'LT-9061': 'no-section' });
    expect(plan.moved).toEqual([]);
  });

  it('does not treat a fenced "## LT-9002" line as a section, and holds back an entry that contains one', () => {
    const fence = '```\n## LT-9002: not a section\n```';
    const text = register([rowOf('LT-9002'), rowOf('LT-9070')], [section('LT-9070', fence), section('LT-9500', fence)]);
    const plan = move(text);
    expect(leftOf(plan)).toEqual({ 'LT-9002': 'no-section', 'LT-9070': 'fenced-heading' });
    expect(plan.moved).toEqual([]);
  });

  it('ignores a heading, row or anchor inside a code fence', () => {
    const fence = '```\n| LT-9080 | P1 | **CLOSED** fake |\n### Fake index\n| ID | x |\n```';
    const text = register([rowOf('LT-9081')], [section('LT-9081', fence)]);
    const plan = move(text);
    expect(plan.moved.map(entry => entry.id)).toEqual(['LT-9081']);
    expect(plan.register).not.toContain('Fake index');
    expect(checkMove(text, plan.register, plan.archive)).toEqual([]);
  });

  it('moves nothing the second time', () => {
    const text = register([rowOf('LT-9001'), rowOf('LT-9003', '**CLOSED** [Detail](#lt-9003)')], ['<a id="lt-9003"></a>\n', section('LT-9003'), section('LT-9001')]);
    const first = move(text);
    expect(first.moved).toHaveLength(2);
    const second = move(first.register, first.archive);
    expect(second.moved).toEqual([]);
    expect(second.register).toBe(first.register);
    expect(second.archive).toBe(first.archive);
    expect(leftOf(second)).toEqual({ 'LT-9001': 'stub', 'LT-9003': 'stub' });
  });
});

describe('checkMove', () => {
  const text = register([rowOf('LT-9001')], [section('LT-9001')]);
  const plan = move(text);

  it('passes a genuine move', () => {
    expect(checkMove(text, plan.register, plan.archive)).toEqual([]);
  });

  it('refuses a result in which a heading line is missing', () => {
    const doctored = plan.register.replace('### Required behaviour\n', '');
    expect(checkMove(text, doctored, plan.archive)).toEqual(['a heading or anchor line of the register would be lost, added or reordered']);
  });

  it('refuses a result in which an anchor line is missing, an index row changes, or a link has no anchor', () => {
    const withAnchor = text.replace('## Detail', '<a id="lt-9001"></a>\n\n## Detail');
    expect(checkMove(withAnchor, plan.register, plan.archive)).toHaveLength(1);
    expect(checkMove(text, plan.register.replace('**CLOSED 2026-01-01**', '**CLOSED**'), plan.archive)).toEqual(['an index row would change']);
    expect(checkMove(text, plan.register, 'no anchors here\n')).toEqual([expect.stringContaining('lt-9001-archived-detail')]);
  });

  it('refuses a result in which an id has two entries in the archive', () => {
    expect(checkMove(text, plan.register, `${plan.archive}\n## LT-9001: again\n`)).toEqual(['an id would have two entries in the archive']);
  });
});

describe('archiveRegister', () => {
  let dir: string;
  let registerPath: string;
  let archivePath: string;
  const text = register([rowOf('LT-9001')], [section('LT-9001', 'Detail line. '.repeat(60))]);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'archive-register-'));
    registerPath = join(dir, 'register.md');
    archivePath = join(dir, 'archive.md');
    writeFileSync(registerPath, text);
    writeFileSync(archivePath, ARCHIVE);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('writes nothing without apply, and says what it would move', () => {
    const result = archiveRegister({ registerPath, archivePath, apply: false });
    expect(result.applied).toBe(false);
    expect(result.moved.map(entry => entry.id)).toEqual(['LT-9001']);
    expect(readFileSync(registerPath, 'utf8')).toBe(text);
    expect(readFileSync(archivePath, 'utf8')).toBe(ARCHIVE);
  });

  it('writes both files with apply, and a second run changes nothing', () => {
    const result = archiveRegister({ registerPath, archivePath, apply: true });
    expect(result.applied).toBe(true);
    expect(result.registerBytesAfter).toBeLessThan(result.registerBytesBefore);
    const registerAfter = readFileSync(registerPath, 'utf8');
    const archiveAfter = readFileSync(archivePath, 'utf8');
    expect(registerAfter).toContain(stub('lt-9001'));
    expect(archiveAfter).toContain('<a id="lt-9001-archived-detail"></a>');
    const again = archiveRegister({ registerPath, archivePath, apply: true });
    expect(again.applied).toBe(false);
    expect(readFileSync(registerPath, 'utf8')).toBe(registerAfter);
    expect(readFileSync(archivePath, 'utf8')).toBe(archiveAfter);
  });

  it('refuses to write when the register changed between reading and writing', () => {
    expect(() =>
      archiveRegister({ registerPath, archivePath, apply: true, beforeWrite: () => writeFileSync(registerPath, `${text}\nA late edit.\n`) }),
    ).toThrow(/changed while the script was working/);
    expect(readFileSync(registerPath, 'utf8')).toBe(`${text}\nA late edit.\n`);
    expect(readFileSync(archivePath, 'utf8')).toBe(ARCHIVE);
  });

  it('refuses to write when the archive changed between reading and writing', () => {
    expect(() => archiveRegister({ registerPath, archivePath, apply: true, beforeWrite: () => writeFileSync(archivePath, `${ARCHIVE}\nLate.\n`) })).toThrow(
      /changed while the script was working/,
    );
    expect(readFileSync(registerPath, 'utf8')).toBe(text);
  });

  it('leaves the register alone when the archive is edited after the archive write', () => {
    expect(() =>
      archiveRegister({ registerPath, archivePath, apply: true, afterArchiveWrite: () => writeFileSync(archivePath, '# Someone else rewrote the archive\n') }),
    ).toThrow(/changed after the archive was written/);
    expect(readFileSync(registerPath, 'utf8')).toBe(text);
  });

  it('leaves the register alone when the register is edited after the archive write', () => {
    expect(() =>
      archiveRegister({ registerPath, archivePath, apply: true, afterArchiveWrite: () => writeFileSync(registerPath, `${text}\nA late edit.\n`) }),
    ).toThrow(/changed after the archive was written/);
    expect(readFileSync(registerPath, 'utf8')).toBe(`${text}\nA late edit.\n`);
  });

  it('writes nothing and names the failed check when the move would drop an index row', () => {
    const body = '| LT-9090 | P1 | **CLOSED** a row-shaped line inside the detail |';
    writeFileSync(registerPath, register([rowOf('LT-9001')], [section('LT-9001', body)]));
    expect(() => archiveRegister({ registerPath, archivePath, apply: true })).toThrow(/Nothing was written.*an index row would change/);
    expect(readFileSync(archivePath, 'utf8')).toBe(ARCHIVE);
  });
});
