/**
 * The verdict half of the checker's prompt (step 5.2): what the three finding kinds mean, how a plan's PASS defers
 * checks, and the example call, which differs by kind of run. Livetests keep their meaning: a livetest can PASS with
 * checks left for James (`need_james`) and `document_complete: false`; a plan that passes is always closed.
 */
import type { PlanQueueKind } from '@contracts/schemas/plan-queue';

const FINDING_KIND_RULES = [
  'Give every finding a `kind`:',
  '- `code`: something a worker can fix in the repository. This is the normal kind.',
  '- `environment`: something that stops an agent running its own gates or doing the work here, such as missing setup, a wrong Node version, a missing credential or a gate that cannot run on this computer. Name the exact missing thing in `missing`.',
  '- `needs-human`: an approval or a fact only James can give. Name the exact missing thing in `missing`.',
  'A FAIL whose findings are all `environment` or `needs-human` starts no new worker round. A plan job whose checks passed and whose findings are all `environment` lands, and each finding is written down as a live check; any `needs-human` finding still sets a plan job aside and shows James what is missing. Any `code` finding keeps the normal fix round. Do not label a code problem `environment` to avoid a fix round; a worker can fix it, and the label is shown to James.',
];

/** The labels on a finding that let Harness count kinds of fault and keep lessons. Live-check runs do neither. */
const FINDING_FAULT_RULES = [
  'Give every `code` finding a `fault`: two or three plain words for the kind of mistake, not the file or the feature (`missing test`, `unhandled error`, `plan step skipped`).',
  'Add `lesson` when a later worker in this repository could make the same mistake: one sentence that tells a worker what to do, with no file name, date or plan name (`Run the type check on spec files before reporting.`). Leave it out for a one-off, a setup problem or a tool that failed.',
];

const PLAN_DEFERRAL_RULES = [
  'A passing plan is always closed. `document_complete` is not a choice for a plan: PASS with `document_complete: false` is refused. If something still fails, report FAIL with findings.',
  'A criterion that can only be proved in a rebuilt or restarted app, by a person or by an outside service is a deferred check, and the PASS can still stand:',
  '- Checks you can run yourself (unit tests, the dev app, the command line) are never deferred.',
  '- List each deferred check under `deferred_checks` with the same title as in the worker\'s report, and why it cannot run now. Give `criteria_total`: how many acceptance criteria you judged in all.',
  '- Each deferred check must already be in the worker\'s report (below) and written in the `_livetest.md` beside the plan. If you find one the worker did not report, or the livetest document does not hold it, FAIL with a finding asking the worker to write it down; the coordinator also turns a PASS into a FAIL when either is missing. A PASS with deferred checks lands.',
];

/** A step job never closes its plan, so the closing rule above does not apply to it. */
const STEP_CLOSING_RULE = 'A step of a plan that runs one job per step never closes the plan, so `document_complete` closes nothing for you: report PASS with `document_complete: false` when this step passes (it is not refused), and `true` only if no other step has anything left. If something in this step still fails, report FAIL with findings.';

/** The rules that follow the criteria. `step` is true for a job that covers one step of a plan. */
export function verdictRules(kind: PlanQueueKind, step = false): string[] {
  const plan = step ? [STEP_CLOSING_RULE, ...PLAN_DEFERRAL_RULES.slice(1)] : PLAN_DEFERRAL_RULES;
  return [...FINDING_KIND_RULES, ...(kind === 'livetests' ? [] : FINDING_FAULT_RULES), ...(kind === 'plans' ? ['', ...plan] : [])];
}

/**
 * A FAIL with one finding of each kind a checker may give, as the call arguments. `labelled` shows the `fault` and
 * `lesson` on the code finding, for the runs whose checker is asked for them.
 */
function failExample(itemId: string, firstGate: string, labelled: boolean) {
  const labels = labelled ? { fault: 'counter not reset', lesson: 'Reset a retry counter on success as well as on failure.' } : {};
  return {
    item_id: itemId,
    verdict: 'FAIL',
    findings: [
      { severity: 'high', kind: 'code', confidence: 90, summary: 'The retry path never resets the attempt counter.', file: 'src/main/example/retry.ts:42', evidence: 'attempts is incremented on line 42 and never cleared on success.', ...labels },
      { severity: 'high', kind: 'environment', confidence: 95, summary: 'The signing gate cannot run on this computer.', missing: 'The CODESIGN_IDENTITY environment variable and the certificate it names', evidence: 'npm run sign exits 1 with "no identity found".' },
    ],
    gates_run: [{ command: firstGate, exitCode: 0 }],
    not_checked: [],
  };
}

/** The example call arguments of a ticket checker: a ticket has no plan to close, so there is no `document_complete` and no deferral. */
export function ticketVerdictExamples(itemId: string, firstGate: string): string[] {
  const pass = { item_id: itemId, verdict: 'PASS', findings: [], gates_run: [{ command: firstGate, exitCode: 0 }], not_checked: [] };
  return ['A ticket that passes:', JSON.stringify(pass, null, 2), '', 'A ticket that fails, with a code finding and an environment finding:', JSON.stringify(failExample(itemId, firstGate, true), null, 2)];
}

/** The example call arguments: the last JSON object in the prompt, which must always be a valid call. */
export function verdictExamples(kind: PlanQueueKind, itemId: string, firstGate: string, step = false): string[] {
  const livetest = kind === 'livetests';
  const fail = {
    ...failExample(itemId, firstGate, !livetest),
    ...(livetest ? { document_complete: false, need_james: [{ check: 'Check 3: Face ID unlock', classification: 'real', reason: 'Needs a physical iPhone with enrolled biometrics.' }] } : {}),
  };
  if (livetest) return [JSON.stringify(fail, null, 2)];
  const pass = {
    item_id: itemId,
    verdict: 'PASS',
    findings: [],
    gates_run: [{ command: firstGate, exitCode: 0 }],
    document_complete: !step,
    deferred_checks: [{ title: 'Each provider calls the report tool', whyDeferred: 'Needs a rebuilt app and a live session on each provider.' }],
    criteria_total: 6,
    stale_plan_text: [{ commit: 'abc1234', step: 2, sentence: 'Show provider names, not codes.' }],
    not_checked: [],
  };
  return [(step ? 'A step' : 'A plan') + ' that passes with one deferred check and one stale plan sentence (leave out either list when empty):', '', JSON.stringify(pass, null, 2), '',
    'A plan that fails, with a code finding and an environment finding:', JSON.stringify(fail, null, 2)];
}
