import { describe, expect, it, vi } from 'vitest';
import type { PlanQueueVerdict } from '@contracts/schemas/plan-queue';
import { endNoteFor, landOnNeedsYou, landOnSetupFindings, owesFullChecks, setupChecks, type SetupLandingInput } from './plan-queue-setup-landing';

const environment = (summary: string, missing?: string) => ({ severity: 'high' as const, kind: 'environment' as const, confidence: 90, summary, ...(missing ? { missing } : {}) });
const human = (summary: string, missing: string) => ({ severity: 'high' as const, kind: 'needs-human' as const, confidence: 90, summary, missing });
const code = (summary: string) => ({ severity: 'high' as const, kind: 'code' as const, confidence: 90, summary });
const fail = (findings: PlanQueueVerdict['findings'], extra: Partial<PlanQueueVerdict> = {}): PlanQueueVerdict =>
  ({ verdict: 'FAIL', findings, gatesRun: [], documentComplete: true, needJames: [], ...extra });

function input(over: { verdict?: PlanQueueVerdict; run?: Record<string, unknown>; item?: Record<string, unknown>; repair?: boolean; throwsCanPass?: boolean;
  machineProblem?: string | null; checksLeftOut?: boolean } = {}): SetupLandingInput {
  return {
    host: { assertCanPass: vi.fn(() => { if (over.throwsCanPass) throw new Error('Report independent evidence'); }),
      store: { capabilities: { forRepairItem: () => (over.repair ? { id: 'repair' } : undefined) } } } as unknown as SetupLandingInput['host'],
    run: { kind: 'plans', config: { verifierGates: ['npm test'] }, ...over.run } as unknown as SetupLandingInput['run'],
    item: { id: 'item', section: null, workerReport: null, ...over.item } as unknown as SetupLandingInput['item'],
    verdict: over.verdict ?? fail([environment('No test computer is free.', 'A free test Mac')]),
    machineProblem: over.machineProblem ?? null,
    checksLeftOut: over.checksLeftOut ?? false,
  };
}

describe('landing a plan job whose checks passed when only setup is left', () => {
  it('returns a PASS built from the environment findings', () => {
    const landed = landOnSetupFindings(input({ verdict: fail([environment('No test computer is free.', 'A free test Mac'), environment('No device.', 'A paired iPhone')]) }));
    expect(landed).toMatchObject({
      verdict: 'PASS', documentComplete: true, criteriaTotal: 2,
      deferredChecks: [{ title: 'A free test Mac', whyDeferred: 'No test computer is free.' }, { title: 'A paired iPhone', whyDeferred: 'No device.' }],
    });
    expect(landed?.findings).toHaveLength(2);
  });

  it('keeps a larger criteria total from the reviewer, and never goes below the number of checks', () => {
    expect(landOnSetupFindings(input({ verdict: fail([environment('a', 'A')], { criteriaTotal: 6 }) }))?.criteriaTotal).toBe(6);
    expect(landOnSetupFindings(input({ verdict: fail([environment('a', 'A'), environment('b', 'B')], { criteriaTotal: 1 }) }))?.criteriaTotal).toBe(2);
  });

  it('gives a whole-plan job a closed document and a step job an open one', () => {
    expect(landOnSetupFindings(input())?.documentComplete).toBe(true);
    expect(landOnSetupFindings(input({ item: { section: 4 } }))?.documentComplete).toBe(false);
  });

  it('titles a finding with no `missing` by its summary, and cuts a long `missing` to 500 characters', () => {
    expect(landOnSetupFindings(input({ verdict: fail([environment('The signing gate cannot run here.')]) }))?.deferredChecks)
      .toEqual([{ title: 'The signing gate cannot run here.', whyDeferred: 'The signing gate cannot run here.' }]);
    const long = landOnSetupFindings(input({ verdict: fail([environment('s', 'x'.repeat(900))]) }));
    expect(long?.deferredChecks?.[0].title).toHaveLength(500);
  });

  it('counts two findings with the same title as one check', () => {
    expect(landOnSetupFindings(input({ verdict: fail([environment('a', 'A paired iPhone'), environment('b', 'a  paired iPhone')]) }))?.deferredChecks).toHaveLength(1);
  });

  it.each([
    ['a code finding', { verdict: fail([environment('a', 'A'), code('A bug.')]) }],
    ['a needs-human finding', { verdict: fail([environment('a', 'A'), human('Approve it.', 'James\'s approval')]) }],
    ['no findings', { verdict: fail([]) }],
    ['a PASS', { verdict: { ...fail([]), verdict: 'PASS' as const } }],
    ['a machine problem (checks for another commit, or the document changed during review)', { machineProblem: 'The source document changed while the checker was reviewing it.' }],
    ['a job whose checks were left out, even with a gatesRun list in the verdict', { checksLeftOut: true, verdict: fail([environment('a', 'A')], { gatesRun: [{ command: 'npm test', exitCode: 0 }] }) }],
    ['a repair plan run', { run: { config: { verifierGates: ['npm test'], capabilityRepairId: 'repair' } } }],
    ['a repair plan\'s own job', { repair: true }],
    ['a job that cannot pass yet (a retried original check with no evidence at this checkpoint)', { throwsCanPass: true }],
    ['a folder with no checks', { run: { config: { verifierGates: [] } } }],
    ['a spare-time run', { run: { config: { verifierGates: ['npm test'], linear: { spareTime: true } } } }],
    ['a live-check run', { run: { kind: 'livetests' } }],
  ])('returns null for %s', (_label, over) => {
    expect(landOnSetupFindings(input(over as Parameters<typeof input>[0]))).toBeNull();
  });

  it('says a left-out job would land if its checks had run, only when the other rules hold', () => {
    const left = { checksLeftOut: true };
    expect(owesFullChecks(input(left))).toBe(true);
    expect(owesFullChecks(input({ ...left, verdict: fail([code('A bug.')]) }))).toBe(false);
    expect(owesFullChecks(input({ ...left, repair: true }))).toBe(false);
    expect(owesFullChecks(input({ ...left, run: { config: { verifierGates: [] } } }))).toBe(false);
    expect(owesFullChecks(input({ ...left, throwsCanPass: true }))).toBe(false);
    expect(owesFullChecks(input({ checksLeftOut: false }))).toBe(false);
  });
});

describe('the checks a setup-only FAIL leaves open', () => {
  const report = { summary: 's', asBuilt: 'a', checksRun: [], followUps: [],
    deferredChecks: [{ title: 'A paired iPhone', steps: 'Pair it, then open the app.', expectedResult: 'The app opens.', whyDeferred: 'No phone.' }] } as unknown as PlanQueueVerdict & Parameters<typeof setupChecks>[1];

  it('takes steps and expected result from the worker\'s report when it lists that title', () => {
    expect(setupChecks([environment('No phone is paired.', 'a paired iphone')], report)).toEqual([
      { title: 'a paired iphone', whyDeferred: 'No phone is paired.', steps: 'Pair it, then open the app.', expectedResult: 'The app opens.' }]);
  });

  it('otherwise builds them from the finding: its evidence or summary, its file, and the missing thing', () => {
    expect(setupChecks([{ ...environment('The gate cannot run.', 'The signing identity'), evidence: 'npm run sign exits 1', file: 'scripts/sign.ts' }], null)).toEqual([
      { title: 'The signing identity', whyDeferred: 'The gate cannot run.', steps: 'npm run sign exits 1\nFile: scripts/sign.ts', expectedResult: 'Passes once this is in place: The signing identity.' }]);
    expect(setupChecks([environment('The gate cannot run.')], null)).toEqual([
      { title: 'The gate cannot run.', whyDeferred: 'The gate cannot run.', steps: 'The gate cannot run.', expectedResult: 'Passes once the setup this finding names is in place.' }]);
  });
});

describe('a live-check job whose findings all need James', () => {
  const live = { run: { kind: 'livetests', config: { verifierGates: [] } } };
  const needs = fail([human('Face ID needs a phone.', 'A paired iPhone'), human('Push needs a key.', 'An APNs key')], { documentComplete: true, criteriaTotal: 5 });

  it('returns a PASS with no deferred checks, and never lets the file close, even when the reviewer said it could', () => {
    const ended = landOnNeedsYou(input({ ...live, verdict: needs }));
    expect(ended).toMatchObject({ verdict: 'PASS', documentComplete: false });
    expect(ended?.deferredChecks).toBeUndefined();
    expect(ended?.criteriaTotal).toBeUndefined();
    expect(ended?.findings).toHaveLength(2);
  });

  it.each([
    ['a plan run', { verdict: needs }],
    ['a code finding too', { ...live, verdict: fail([human('a', 'A'), code('A bug.')]) }],
    ['an environment finding too', { ...live, verdict: fail([human('a', 'A'), environment('b', 'B')]) }],
    ['a machine problem', { ...live, verdict: needs, machineProblem: 'The source document changed while the checker was reviewing it.' }],
    ['a check a repair was for, still unproved', { ...live, verdict: needs, throwsCanPass: true }],
  ])('returns null for %s', (_label, over) => {
    expect(landOnNeedsYou(input(over as Parameters<typeof input>[0]))).toBeNull();
  });
});

describe('the end note', () => {
  it('counts the live checks a landed PASS leaves open', () => {
    const pass = (n: number): PlanQueueVerdict => ({ verdict: 'PASS', findings: [], gatesRun: [], documentComplete: true, needJames: [],
      deferredChecks: Array.from({ length: n }, (_, i) => ({ title: `c${i}`, whyDeferred: 'w' })), criteriaTotal: n });
    expect(endNoteFor({ kind: 'plans' }, pass(2))).toBe('Landed, 2 live checks open.');
    expect(endNoteFor({ kind: 'plans' }, pass(1))).toBe('Landed, 1 live check open.');
    expect(endNoteFor({ kind: 'plans' }, { ...pass(0), deferredChecks: undefined })).toBeNull();
    expect(endNoteFor({ kind: 'plans' }, null)).toBeNull();
  });

  it('counts the checks a live-check job leaves for James', () => {
    const ended = landOnNeedsYou(input({ run: { kind: 'livetests', config: { verifierGates: [] } },
      verdict: fail([human('a', 'A'), human('b', 'B')]) }));
    expect(endNoteFor({ kind: 'livetests' }, ended)).toBe('2 checks need you.');
    expect(endNoteFor({ kind: 'livetests' }, { ...ended!, findings: ended!.findings.slice(0, 1) })).toBe('1 check needs you.');
  });
});
