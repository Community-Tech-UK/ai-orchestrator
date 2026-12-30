import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addRerunToCheckLog, checkLogNote, MAX_CHECK_LOG_CHARS, readCheckLog, REMOTE_CHECK_LOG_PATH, removeCheckLog, saveCheckLog,
} from './plan-queue-check-log';
import { runPostMergeGate } from './plan-queue-landing';

let folder: string;

beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'aio-check-log-')); });
afterEach(() => { rmSync(folder, { recursive: true, force: true }); });

/** What the quiet runner prints for six failures with long messages: far more than the message's 6,000 characters. */
function sixLongFailures(): string {
  const failures = Array.from({ length: 6 }, (_, at) =>
    `  ✗ scripts/remote-checks/sample.spec.ts › group > case ${at + 1}\n    ${`reason ${at + 1} `.repeat(150)}\n`);
  return `✗ 6 of 59738 tests failed in 400.0s:\n\n${failures.join('\n')}\nfull log: _scratch/test-run.log\n`;
}

describe('a failed post-merge check', () => {
  it('keeps every one of six long failures, not only the last ones', async () => {
    writeFileSync(join(folder, 'output.txt'), sixLongFailures());

    const gate = await runPostMergeGate(['cat output.txt; exit 1'], folder);

    expect(gate.ok).toBe(false);
    const full = gate.ok ? '' : gate.fullOutput ?? gate.output;
    for (let at = 1; at <= 6; at++) expect(full).toContain(`group > case ${at}\n`);
  });
});

describe('the saved output of a failed check', () => {
  beforeEach(() => { execFileSync('git', ['init', '-q'], { cwd: folder }); });

  it('is kept under the git folder without colour codes until it is removed', async () => {
    const saved = await saveCheckLog(folder, 'item-1', 'npm run test:quiet', '\u001b[31mred\u001b[0m text');

    expect(saved.file).toContain(join('.git', 'aio-plan-queue', 'check-logs', 'item-1.log'));
    expect(await readCheckLog(folder, 'item-1')).toEqual(saved);
    expect(saved.text).toBe('Command: npm run test:quiet\n\nred text');
    await removeCheckLog(folder, 'item-1');
    expect(await readCheckLog(folder, 'item-1')).toBeNull();
  });

  it('holds no credential from a request that a failed test printed, in the file or in the message', async () => {
    const line = "  ✗ a.spec.ts › sends {\"password\":\"placeholder\"}\n|Error: refused\n|{ request: { headers: { authorization: 'Bearer placeholder', cookie: [ 'sid=placeholder' ] } }, status: 401 }\n";
    writeFileSync(join(folder, 'output.txt'), line);

    const gate = await runPostMergeGate(['cat output.txt; exit 1'], folder);
    if (gate.ok) throw new Error('the command should have failed');
    const saved = await saveCheckLog(folder, 'item-1', gate.command, gate.fullOutput!);
    const rerun = await addRerunToCheckLog(folder, 'item-1', saved, 'again', line);

    expect(checkLogNote(rerun, false)).toContain('\na.spec.ts › sends {"password":"[hidden]"}\n');
    for (const text of [gate.output, saved.text, rerun.text]) {
      expect(text).not.toContain('placeholder');
      expect(text).toContain("{ authorization: '[hidden]', cookie: [ '[hidden]' ] } }, status: 401 }");
    }
  });

  it('leaves out the rest of a line whose start was cut off, which can be a credential without its name', async () => {
    const saved = await saveCheckLog(folder, 'item-1', 'check', `placeholder'\n${'x'.repeat(MAX_CHECK_LOG_CHARS)}`);

    expect(saved.text).not.toContain('placeholder');
  });

  it('says so when the start was too long to keep', async () => {
    const saved = await saveCheckLog(folder, 'item-1', 'check', `first words${'x'.repeat(MAX_CHECK_LOG_CHARS)}last words`);

    expect(saved.text).toContain('[The start of this output was too long to keep.]');
    expect(saved.text).not.toContain('first words');
    expect(saved.text.endsWith('last words')).toBe(true);
  });

  it('says how many names are missing when they do not all fit in the message', () => {
    const text = Array.from({ length: 200 }, (_, at) => `  ✗ src/a.spec.ts › a group with a fairly long name > case ${at} ${'n'.repeat(60)}\n`).join('');

    const note = checkLogNote({ file: '/repo/log', text }, false);

    const listed = note.split('\n').filter(line => line.startsWith('src/a.spec.ts › '));
    expect(listed.length).toBeLessThan(200);
    expect(listed.every(line => line.endsWith('n'.repeat(60)))).toBe(true);
    expect(note).toContain(`only ${listed.length} of 200 fit here`);
  });

  it('gives a test\'s name as it is, to be found by', () => {
    const name = 'src/a.spec.ts › a > b  c';

    expect(checkLogNote({ file: '/repo/log', text: `  ✗ ${name}\n` }, false).split('\n')).toContain(name);
  });

  it('names every failing test and both places to read it, and offers a re-run only where one can happen', () => {
    const marker = (passed: boolean) => `AIO_TEST_MACHINE=${JSON.stringify({ host: 'windows-pc', label: 'the Windows PC', passed })}\n`;
    const onPc = { file: '/repo/log', text: `${sixLongFailures()}Ran on the Windows PC in 6m 40s.\n${marker(false)}` };

    const note = checkLogNote(onPc, true);

    for (let at = 1; at <= 6; at++) expect(note).toContain(`sample.spec.ts › group > case ${at}\n`);
    expect(note).toContain('/repo/log');
    expect(note).toContain(REMOTE_CHECK_LOG_PATH);
    expect(note).toContain('If it is not there');
    expect(note).toContain('rerun_specs');
    expect(note).toContain('Those tests failed on the Windows PC.');
    expect(checkLogNote(onPc, false)).not.toContain('rerun_specs');
    const needsMac = { host: 'test-mac', label: 'the test Mac', files: ['src/mac.spec.ts'] };
    const onBoth = `${sixLongFailures()}AIO_TEST_MACHINE=${JSON.stringify({ host: 'windows-pc', label: 'the Windows PC', passed: false, needsMac })}\n`;
    expect(checkLogNote({ file: '/repo/log', text: onBoth }, true))
      .toContain('Those tests ran on the Windows PC, and the files that need a Mac ran on the test Mac.');
    expect(checkLogNote({ file: '/repo/log', text: onBoth }, true)).not.toContain('Leave out');
    expect(checkLogNote({ file: '/repo/log', text: onBoth.replace('"test-mac"', 'null') }, true)).toContain('Leave out the files that ran on the test Mac');
    for (const text of [
      // Run on this Mac, or by a command that is not the test runner: it names a computer but not this way.
      `${sixLongFailures()}Ran on the Mac in 6m.\n`,
      'lint failed\nRan on the Windows PC in 30s.\n',
      // The tests passed there; something after them failed.
      `Ran on the Windows PC in 6m.\n${marker(true)}lint failed\n`,
      // A failure message quoting the line is indented.
      `  ✗ a.spec.ts › case\n    ${marker(false)}`,
    ]) expect(checkLogNote({ file: '/repo/log', text }, true), text).not.toContain('rerun_specs');
  });
});
