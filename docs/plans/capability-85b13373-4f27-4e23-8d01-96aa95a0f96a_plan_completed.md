# Capability repair 85b13373-4f27-4e23-8d01-96aa95a0f96a

## Status

On main: yes (this landing commit). Closed on 30 December 2026.
Active. Both controls are built. James accepted the last finding as a known limit (30 December 2026, see "Accepted by James").
Not landed; the originating check has not been re-run. A repaired control never marks its originating check passed.

- Done: every failure of a failed post-merge check is saved, without credentials, and given to the worker; a job on another
  computer gets the file too, once its Harness worker is new enough. `rerun_specs` in a report re-runs named files on the
  computer that failed them. See "Refined proposal".
- Done: a re-run reads the commit once and uses it to check the names, choose the files' tree and record the result, so a
  checkout that moves on part-way cannot give a pass to the wrong commit.
- Done: `main` merged (at b4b507044), both sides kept.
- Done this round: the landing commit's tests failed on one spec outside this repair, `session-restart-recovery.integration.spec.ts`,
  which deleted its temporary folder while a last event-log write was still running. It now waits for that write.
- Next: review with "Probe for the checker", landing, then the coordinator re-runs the originating check.
- Open: verification (pre-review) failures name up to 20 failing tests but carry only the end of the output, and do not
  name a failed hook beside a failed test.
- Known limits: "Limit of hiding credentials" below.
- Round evidence: `capability-85b13373-4f27-4e23-8d01-96aa95a0f96a_plan_history_bbca4d8123700ccc262246db59ebd6b050b824caad5b6ab8f509f8a2eff5d906_completed.md`.

## Accepted by James

On 30 December 2026 James was told the one remaining finding: the saved report drops extra fields a test itself attaches to an
`AssertionError` (`detailsOf` in `scripts/remote-checks/saved-report.mjs`), even when the full output fits. He chose to merge
without it. It is outside this plan and will be fixed separately after this lands: do not fix it here, and it is not a reason to
fail this job. Nothing else is waived: every other requirement, and every check on the merged result, still has to pass.

When merging main, `tool-schema-budgets.spec.ts` needs a fresh measurement: both sides added tools, so keep both notes and set
the ceiling from the measured total.

## Limit of hiding credentials

For the worker and the reviewer. Hiding is best effort and an addition to this repair, not its purpose. Today the
worker already gets the last 6,000 characters of the same output with nothing hidden (`plan-queue-landing.ts`,
`GATE_OUTPUT_TAIL`), and the computers are James's own. What must hold: the text and structures that `inspect`,
`JSON.stringify` (indented or not), Vitest and `node:assert` print, under a credential's name, and the known key shapes. Other
layouts, and the known limits here, are outside this plan.

Known limits: a value printed without its name stays (a difference that starts inside the object, or that has only the changed
value's line, on the line after its name); several unquoted words on the line after a name stay, and a line of one word
there is hidden whatever the word is; in JSON where a header's number is on its line and followed by a name with a space or a dot, an object after
that on later lines can stay; an error without fields after a credential's name keeps its message; an error object inside a
credentials object in a test's name can show what follows it; `credentials=Map(1) {...}` stays; a name such as
`token: expired` loses a word; counts such as `tokensUsed` are hidden; output of `npm run checks` is masked when received.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "queue-worker-windows-test-rerun",
  "check": "`npm run checks` and `npm run test:quiet` pass.",
  "requiredAction": "Let a worker re-run failing specs on the Windows PC and read the whole failure log",
  "platform": "windows",
  "provider": "claude",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Look for remote test configuration and an SSH entry for the Windows PC on ct-test-mac",
      "observedAt": 1798211727348,
      "result": "No remote-checks config.json and no Windows PC host in the SSH configuration."
    },
    {
      "operation": "Run the full suite locally to reproduce the failures",
      "observedAt": 1798211727348,
      "result": "The five real-PowerShell tests are skipped because PowerShell is not present."
    }
  ],
  "alternative": "Reading the spec and the truncated message identifies only 2 of the 6 failures and no cause.",
  "expectedResult": "The worker sees all 6 failures and can re-run them on the PC after a change.",
  "implementation": "Attach the full Windows test log to the post-merge failure message, or configure the Windows PC as a test machine for queue workers on ct-test-mac."
}
</capability_evidence>

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Refined proposal (written before editing code)

Cause, from the code: the post-merge check keeps only the last 6,000 characters of output
(`plan-queue-landing.ts`, `GATE_OUTPUT_TAIL`), the runner shows at most 20 failures at 1,200 characters each, and
the full output is kept nowhere. A job on another computer gets only its prompt, a git pack and planning documents
(`queue-job-remote.ts`), and no Harness tools, so it can neither read a log here nor ask for a run except through its
report file. Configuring the PC's SSH route on ct-test-mac would grant a new credential, so it is not done.

Two controls, both using access the coordinator already has:

A. **Whole output of a failed post-merge check.** Saved per job under the repository's git folder
(`aio-plan-queue/check-logs/<item>.log`, at most 1,300,000 characters for each run: the check's, then the latest
re-run's). With `AIO_TEST_ALL_FAILURES`, which `checks.js` also follows, a run prints up to 1,000,000 characters of
failures, and a test run also prints the end of its log in what is left. No failure is cut unless they do not all fit;
then they share the room, short ones whole, and each cut says so (`scripts/remote-checks/saved-output.js`). Every line of an error or log starts
with `|`, so another run quoted there is never taken for a failure of this one. What failed outside a test, and each
error's cause, diff and fields, come from Vitest itself through a reporter of ours (`scripts/remote-checks/saved-report.mjs`),
which is sent to the test computer with the run, as is `redact-output.js`, so neither the report nor the log leaves it unmasked. Credentials are hidden before anything is cut, saved, quoted to a
worker or sent (`scripts/remote-checks/redact-output.js`), by the name of the field, header or setting and by the shape of
known keys. It is best effort: a bare value with neither cannot be recognised. The message to the worker lists every failing test name and says where the file is. A job on
another computer gets the same file at `harness-check-logs/post-merge.log` in its planning folder; it is never copied
back. Only a worker that says it leaves that folder alone (`queueSendOnlyFiles`) is sent it: an older one would return a
changed copy, and could not return the job's work if the copy had grown too large. The message says so.

B. **Re-run named spec files on the computer that failed them.** The worker adds `rerun_specs` to its report (tool or
report file). Before checking the work, Harness runs exactly those files there against the saved work, forced to that
computer (`AIO_TEST_ON_MACHINE`, never a fallback), and on failure sends the worker the whole new output. Files that
need a Mac (`mac-only.js`) may have run on another computer than the rest: each file goes back to the one that ran it,
one computer after the other, stopping at the first that fails. Those that ran on this Mac cannot be re-run on their own.

Bounds: only spec files in the work folder's saved commit (1 to 20, no options), and every test file Vitest's path
matching would take for a name must itself be named and belong to the same computer; the run is held to that commit's tree. Only for a job whose
post-merge tests failed on a configured test computer, identified by its `host` in the remote checks config (never its
display name); only Harness's own test runner; the computer's pause, test and queue-check switches still apply; at most
3 failed re-runs and 3 unconfirmed tries per saved failure; Pause and Cancel stop a run.

Files: new `plan-queue-check-log.ts`, `plan-queue-spec-rerun.ts`; `plan-queue-landing.ts`, `plan-queue-item-landing.ts`,
`plan-queue-discard.ts`, `plan-queue-start-verification.ts`, `plan-queue-verification.ts`,
`plan-queue-gate-receipts.ts`, `plan-queue-worker-report.ts`, `remote/queue-job-remote.ts`,
`remote/queue-job-planning-docs.ts`, `mcp/plan-queue-tools.ts`, `contracts/schemas/plan-queue.schemas.ts`,
`scripts/run-tests-quiet.js`, `scripts/remote-checks/route.js`, `checks.js`, `remote-run.sh`, `run-remote.js`, `mac-only.js`, `scripts/run-related-tests.mjs`, `saved-output.js`,
`redact-output.js` and `saved-report.mjs` (all new), `plan-queue-process.ts`, `electron-builder.json`, `docs/testing.md`.

Acceptance checks: six long failures all named and readable (fails before the change); the file reaches a job on
another computer and is not copied back; a re-run request is refused for paths outside scope; a re-run is skipped
without a saved failure, fails over nowhere, is bounded, can be cancelled and is not repeated for a passed commit.

## Probe for the checker

From the reviewed checkout, the exact new control is (it needs this Mac's test computer settings). `<host>` is the
Windows PC's `host` in `~/.ai-orchestrator/remote-checks/config.json`:

- `AIO_TEST_ON_MACHINE=<host> AIO_TEST_ALL_FAILURES=1 node scripts/run-tests-quiet.js src/main/plan-queue/plan-queue-check-log.spec.ts`
  should pass, say `Ran on the Windows PC` and print an `AIO_TEST_MACHINE=` line naming that host.
- The same with `src/main/codemem/__tests__/soak.spec.ts` added should exit 1 and say `No test ran in:` that file.
- The same with `AIO_TEST_ON_MACHINE=no-such-host` should say `Not run:` and exit 69, running nothing.
- The same with `AIO_QUEUE_CHECK_TREE=0000000000000000000000000000000000000000` added should say the project changed
  and exit 69.
- With a temporary file of 5,000 type errors, `AIO_TEST_ALL_FAILURES=1 node scripts/remote-checks/checks.js
  "npm run typecheck"` should exit 1 and print all 5,000, about 509,000 characters. Delete the file afterwards.
- A temporary spec with six errors of 40,000 Korean characters each, and one error that holds a request (`headers` with
  `authorization` and `cookie`), run through `runInProcessGroup` and `saveCheckLog`: every character is kept and both values
  read `[hidden]`.
- `plan-queue-spec-rerun.spec.ts` and the post-merge case in `plan-queue-coordinator-landing.spec.ts` cover the queue's
  own path: the report field, the bounds, cancellation, and the saved output reaching the worker.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "`npm run checks` and `npm run test:quiet` pass.",
  "expectedResult": "The worker sees all 6 failures and can re-run them on the PC after a change."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.


> Plan Queue parked work: `queue/capability-85b13373-4f27-4e23-af3ebd` — 40 commit(s), reason: round-limit.
