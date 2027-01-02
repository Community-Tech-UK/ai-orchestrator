import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { WorkCandidate } from './plan-queue-work-source';
import { withRecordedSpellings } from './plan-queue-file-identity';

/** True on a disk that opens one file under any letter case (Mac, Windows). */
const IGNORES_CASE = existsSync(tmpdir().toUpperCase());

let root: string;
let asked: MockInstance<typeof realpathSync.native>;
const candidate = (ref: string) => ({ ref }) as WorkCandidate;

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'queue-file-identity-')));
  mkdirSync(join(root, 'plans'));
  writeFileSync(join(root, 'plans/alpha_plan.md'), '# Plan\n');
  asked = vi.spyOn(realpathSync, 'native');
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe('withRecordedSpellings', () => {
  it('asks the disk nothing when no file was found', () => {
    expect(withRecordedSpellings([], [join(root, 'plans/alpha_plan.md'), join(root, 'plans/beta_plan.md')])).toEqual([]);
    expect(asked).not.toHaveBeenCalled();
  });

  it('asks the disk only about recorded files with a found file\'s name', () => {
    const alpha = join(root, 'plans/alpha_plan.md');
    const unrelated = Array.from({ length: 50 }, (_, n) => join(root, `plans/old-${n}_plan.md`));

    expect(withRecordedSpellings([candidate(alpha)], [...unrelated, alpha])).toEqual([{ ref: alpha, recordedAs: [alpha] }]);
    expect(asked.mock.calls.flat().filter((file) => file !== alpha)).toEqual([]);
  });

  it.skipIf(!IGNORES_CASE)('still matches another letter case in the folder or the file name', () => {
    const alpha = join(root, 'plans/alpha_plan.md');
    const spellings = [join(root, 'PLANS/alpha_plan.md'), join(root, 'plans/ALPHA_plan.md')];

    expect(withRecordedSpellings([candidate(alpha)], spellings)[0].recordedAs).toEqual([alpha, ...spellings]);
  });

  it.skipIf(process.platform !== 'darwin' || !IGNORES_CASE)('still matches a name whose capitals are written with separate accents', () => {
    const lower = join(root, 'plans/\u0390_plan.md');
    writeFileSync(lower, '# Plan\n');
    const upper = join(root, `plans/${'\u0390'.toUpperCase()}_plan.md`);

    expect(withRecordedSpellings([candidate(lower)], [upper])[0].recordedAs).toEqual([lower, upper]);
  });

  it.skipIf(process.platform !== 'darwin')('still matches a file name whose accents were recorded in the other Unicode form', () => {
    const composed = join(root, 'plans/caf\u00e9_plan.md');
    writeFileSync(composed, '# Plan\n');
    const decomposed = join(root, 'plans/cafe\u0301_plan.md');

    expect(withRecordedSpellings([candidate(composed)], [decomposed])[0].recordedAs).toEqual([composed, decomposed]);
  });
});
