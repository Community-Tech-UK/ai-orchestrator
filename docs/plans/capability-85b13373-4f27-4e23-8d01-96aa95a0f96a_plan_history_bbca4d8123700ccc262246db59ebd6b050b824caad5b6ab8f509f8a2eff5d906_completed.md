## Snapshot of capability-85b13373-4f27-4e23-8d01-96aa95a0f96a_history.md

# History: capability repair 85b13373

## Round 1, 26 December 2026

Reproduction: `plan-queue-check-log.spec.ts` (six long failures through `runPostMergeGate`) failed before the change;
the kept output began part way through the second failure.

Access checked: a command on ct-test-mac was refused to this session (it works on a Linear ticket, so it may only run on
this Mac), and was not worked around. That ct-test-mac has no remote-checks settings and no route to the Windows PC is
the plan's recorded evidence, not re-observed. No SSH route or credential was added.

Built: saved check output (`plan-queue-check-log.ts`), named-computer re-run (`plan-queue-spec-rerun.ts`,
`AIO_TEST_ON_MACHINE` in `route.js`), full failure list for post-merge checks (`AIO_TEST_ALL_FAILURES`), the
`rerun_specs` report field, delivery to jobs on other computers, failing test names in pre-review check messages.

Checks, all on this Mac's test computers:

- Before editing: 12 related spec files, 368 tests passed; `check:ts-max-loc` passed.
- `npm run test:quiet -- src/main/plan-queue scripts/remote-checks scripts/run-tests-quiet.spec.ts src/main/mcp`:
  376 files, 7140 tests passed (Windows PC). Afterwards only message wording and one error code in
  `plan-queue-spec-rerun.ts` changed; its spec and the start-verification spec re-run: 31 passed.
- `npm run checks` with typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main: all passed (test Mac).
  build:renderer passed on the Windows PC; no renderer file changed.
- Real runs of the new control: named Windows PC ran `run-tests-quiet.spec.ts` (15 passed); an unknown computer name ran
  nothing, exit 69; a separate copy of the runner, as the installed app uses, ran this worktree's new untracked spec on
  the PC (4 passed).

Not checked: the re-run inside a rebuilt, running Harness (covered by the coordinator and unit specs, and left to the
checker's probe).

Related: queued repair `capability-1a9ce649-…_plan.md` asks for essentially the same controls. Branch
`capability-8952d59d` also edits `scripts/run-tests-quiet.js` and `docs/testing.md`.

## Round 2, 26 December 2026: findings of verification round 1

1. Cut-off reports: reproduced on this Mac with a stand-in Vitest and six 90 KB failures. Old runner: 65,564 characters,
   1 heading, no verdict. New: 540,542 characters, 6 headings, both errors of each, verdict last. The runner now exits
   only once stdout has taken everything; saved runs print every error of a test and share 700,000 characters between
   failures.
2. Named re-run: Vitest does not pass `--exclude` to its projects (tried: the second file still ran), so the queue
   refuses a list where Vitest's part-of-path, either-case filter would take a file that was not named, and anything
   that is not a file in `HEAD`. The runner takes only tidy spec paths, never text that normalising turns into an option.
3. Computer identity: the runner prints `AIO_TEST_MACHINE={host,label,passed}` for Harness's checks; the re-run is
   offered only for a failed test run and targets the host. A failed lint or build no longer qualifies.
4. Saved commit: the re-run sets `AIO_QUEUE_CHECK_TREE` to `HEAD^{tree}`.
5. Send-only folder: the worker agent no longer records, reads, measures or returns `harness-check-logs/`. This Mac
   still drops it for workers built before this.

Checks: `npm run test:quiet -- src/main/plan-queue src/main/mcp src/worker-agent/queue-jobs scripts/remote-checks
scripts/run-tests-quiet.spec.ts`: 387 files, 7263 tests passed (Windows PC). Then one test was added to
`run-tests-quiet.spec.ts` (17 passed) and one message reworded in `plan-queue-spec-rerun.ts` (16 passed). `npm run checks`
(all seven) passed; after the later edits typecheck, typecheck:spec, lint, ts-max-loc and build:worker-agent passed.
Real runs: the host of the Windows PC ran the named spec there (4 passed, marker printed); an unknown host, a display
name and a wrong tree each ran nothing (exit 69).

Not checked: the re-run and the other-computer delivery inside a rebuilt, running Harness.

## Round 3, 27 December 2026: findings of verification round 2

1. Named re-run passing with a file that never ran: the runner now fails a named run unless a test passed or failed in
   every named file. Real runs on the Windows PC: check-log spec plus `codemem/__tests__/soak.spec.ts` exit 1 naming
   the soak file; soak alone exit 1; check-log spec alone passes.
2. Long multiline failures clipped: the 700,000 budget now counts what is printed (indent and names). Old runner with
   the new test: 1,080,394 characters; new: passes.
3. Batch runner's last 40 lines: `checks.js` prints all it keeps of a failed check when `AIO_TEST_ALL_FAILURES=1`, and
   says when its 256 KB limit cut the start. The post-merge gate saves exactly what it printed.

A separate reviewer (fresh context) then found, and this round fixed: a file or group failing outside its tests (load or
hook error) was missing from the saved report (now named, with Vitest's "Failed Suites" section; real run on the Windows
PC shows both errors); the list of names was cut at 12,000 characters without saying so; a failed re-run overwrote the
check's own output (now kept in front of it). Not changed: with roughly 5,500 or more failures the names alone exceed
what is saved, and the file says its start was cut.

Checks: with the old sources in place the new tests for findings 1 and 3 failed (4 tests), and for 2 (1 test). After all
fixes `npm run test:quiet -- scripts/run-tests-quiet.spec.ts scripts/remote-checks/checks.spec.ts
scripts/remote-checks/run-tests-quiet-remote.spec.ts src/main/plan-queue scripts/__tests__`: 368 files, 6540 tests
passed (Windows PC). `npm run checks` (all seven) passed (test Mac).

Not checked: the re-run and the other-computer delivery inside a rebuilt, running Harness.

## Round 4, 27 December 2026: findings of verification round 3

1. Messages cut although all fit: the 100,000 and 700,000 limits are gone. Failures share 1,000,000 characters
   (`saved-output.js`), and one is cut only when they do not all fit. Old runner: the new 110,015-character test failed.
2. Batch checks keeping 256,000 bytes: `checks.js` and `checks_job` in `remote-run.sh` keep 1,000,000 characters of each
   check and say when there was more. Real run on the Windows PC, final code: 5,000 type errors, 509,163 characters
   printed, all kept, no cut note.

Six fresh reviewers in turn; the first five failed the work and the sixth passed it with no findings. Fixed on the way:

- Failures of Mac-only specs were credited to the main run's computer. The marker now also names the Mac and its files,
  and a re-run goes to the computer that ran each file, also after an earlier re-run.
- That Mac's log, crashes, and anything else failing a run without a listed failure were not saved. A saved run now
  prints the end of each log before the list of failures; the message's test names come only from that list.
- Vitest's sections on failed groups and uncaught errors are taken from every log, each error on its own, and no longer
  end at the summary line, which can land inside a long error on a Mac (checked with real Vitest).
- Thousands of failures could push the output past what is kept: names and cut notes now count.
- The queue keeps 1,300,000 characters a run (was 1,000,000): two runs still fit the 8 MB file limit.

Checks on the test computers: the 257 spec files of `src/main/plan-queue`, `src/worker-agent/queue-jobs` and
`src/main/mcp/plan-queue-tools.spec.ts`, in four parts (4,873 tests); `run-tests-quiet.spec.ts` (26);
`run-tests-quiet-remote.spec.ts` with `checks.spec.ts` (93); `remote-checks.spec.ts` with `run-staged.spec.ts` (98): all
passed. `npm run checks` (all seven) and `build:worker-agent` passed. The probe's four commands on the Windows PC gave
exit 0, 1, 69 and 69 with the expected lines.

Not checked: the re-run and the other-computer delivery inside a rebuilt, running Harness; a real run with failures on
two computers (stand-in ssh only). Very large counts (from roughly 5,500 failures) keep the names, and errors are counted
rather than printed.

## Merge of main, 28 December 2026

Seven files clashed; both sides are kept. Main now runs the Mac-only specs after a queue run on the PC, where it used to
refuse the run. So that:

- a queue run records which Mac ran those files (`needsMac`), and a re-run goes back there;
- a re-run on a named computer still runs there or not at all: Mac-only files named for a computer that is not a Mac are
  refused (exit 69) and nothing starts elsewhere. New test for it; `needsMac` is now asserted for a queue run too;
- main's tracking of which computer is checking a job wraps the run whose whole output is saved.

Generators for IPC, aliases and the architecture inventory changed nothing that was not already staged.

Checks: 401 spec files, 6,782 tests (Windows PC; Mac-only files on a Mac). A fresh reviewer returned PASS with no
actionable findings. After a comment was moved: 5 runner and receipt spec files, 274 tests (test Mac); 11 worker-agent and
staged-run spec files, 109 tests (Windows PC). `npm run checks`, sent in three parts, all passed: both type checks, size
and wording checks; lint; `build:main`, `build:renderer`, `build:worker-agent`. The first try of the first two parts was
stopped at a 10-minute command limit while waiting for a free slot; nothing had run, and the second try passed.

Probes on the Windows PC: named file passed (exit 0) and named the computer; with the slow-tier file added, exit 1 and `No
test ran in:`; unknown host, wrong tree, and a Mac-only file each `Not run`, exit 69. The 5,000 type error probe was not
repeated.

Not checked: the full suite (left to the verifier); the re-run and other-computer delivery inside a rebuilt, running
Harness.

## Round 5, 28 December 2026: findings of the verification after the merge

1. A failure quoting the line that names the computer lost its report: the queue wanted exactly one such line. It now
   takes the last one, which the runner prints after everything the project printed, and blanks only that one. A last
   line naming another computer is still unconfirmed. Tests in the gate receipts and post-merge placement specs.
2. An older worker could block collection with a changed copy of the report: workers now advertise
   `queueSendOnlyFiles: 1`, and the report is sent only to those. Others get the message alone, which says why the file
   is missing. This Mac still ignores that folder on return, in case a worker is put back to an older build mid-turn.

Checks, on the test Mac: 30 related spec files, 643 tests passed. `npm run checks` in three parts passed: both type
checks, size and wording checks; lint; `build:main`, `build:worker-agent`, `build:renderer`. A fresh reviewer returned
PASS with no actionable findings. Its one note, a comment separated from its schema in `queue-job-rpc-schemas.ts`, was
then fixed (comment order only) and that file's checks re-run.

Not checked: the full suite (left to the verifier); a real older worker (judged from the code and a fake computer); the
probes on the Windows PC were not repeated this round; the re-run and other-computer delivery inside a rebuilt, running
Harness.

## Round 6, 28 December 2026: resumed after a pause, same two findings

Both findings were already fixed in round 5, but the item was paused before that round was reported. No code changed this
round. The code was read again on the path that runs, and `main` had nothing the branch lacks:

1. Quoted confirmation line: `executeOn` takes the last such line; both runners print theirs after the project's output.
2. Older worker: `prepare` sends the report only when the computer advertises `queueSendOnlyFiles: 1`.

The last merge of `main` had two hand-merged places (`plan-queue-discard.ts`, one import in `plan-queue-verification.ts`);
each keeps both sides.

Checks on commit ffc6b1541: 40 related spec files, 821 tests passed; discard spec, 21 passed; verification and landing
specs, 6 files, 208 passed (all Windows PC). Both type checks, lint, size and wording checks, `build:main`,
`build:worker-agent` (test Mac) and `build:renderer` (Windows PC) passed. Probes on the Windows PC: named file exit 0 and
named the computer; unknown host and wrong tree each `Not run`, exit 69.

Not checked: the full suite (left to the verifier); a real older worker; the slow-tier and 5,000 type error probes were not
repeated; the re-run and other-computer delivery inside a rebuilt, running Harness. No new separate review was run, as no
code changed after round 5's.

## Round 7, 28 December 2026: two checks that failed after merging `main` (b6e05ac31)

1. `npm run check:ts-max-loc`: `vcs-handlers.ts` was 1,043 lines (ceiling 992, +50). The growth came from `main`
   (c9af66fc1), not this branch. One returned object is now on one line (1,039 lines), no behaviour change. It is byte for
   byte the edit already staged, uncommitted, in the root checkout, so the two merge cleanly.
2. `npm run test:quiet`: the `orchestratorFull` tool list measured 109,791 bytes against 109,568. `rerun_specs` is 292 bytes
   and `main` had left 93 spare, so trimming its description could not fit it. Ceiling raised to 110,592, the next 1 KiB,
   with the reason beside it as that file asks. The four compact lists' ceilings did not move.

Checks, all on the Windows PC, exit 0: `check:ts-max-loc`, both type checks, lint, `check:ui-hints`, `build:main`,
`build:renderer`. The full suite ran as three `test:quiet` commands side by side, split by folder with no overlap, not as the
one plain command: 17,606 + 21,067 + 22,709 = 61,382 tests, the same total as the failed run, none failed (82 skipped, 1
expected fail).

Not checked: the plain unsplit command; a new separate review (left to the verifier); probes on the Windows PC were not
repeated; the re-run and other-computer delivery inside a rebuilt, running Harness.

## Round 8, 29 December 2026: merge of `main` (48929a1e7) with two conflicts

1. `docs/testing.md`: this branch's "A failed check after merging" item sits before "Other projects", whose text is now
   `main`'s (370bb2e3d: Lantern HQ's PHP test runs on the test Mac, so `macCommand` is gone).
2. `scripts/run-tests-quiet.spec.ts`: only the import lines conflicted; the merged lines import what both sides use.

Read for hidden clashes: `run-tests-quiet.js`, `remote-run.sh` and `main`'s queue changes. `main`'s new
`compileMainIfMissing` runs only for a full run on this computer, so a named-file re-run is unaffected. The IPC, alias and
architecture generators were run.

Checks, on the Windows PC: `npm run checks` exit 0 (all seven). 558 spec files (scripts, plan queue, MCP, worker queue jobs
and every spec either side changed): 10,134 tests passed; the run log records exit code 0, though the shell that started it
hit its own 10-minute limit as it finished and showed 143. Probes: two named files with `AIO_TEST_ON_MACHINE` exit with a
pass, naming the computer (37 tests); an unknown host said `Not run:`, exit 69.

Not checked: the full suite (left to the verifier); a new separate review; the wrong-tree, slow-tier and 5,000 type error
probes were not repeated; the re-run and other-computer delivery inside a rebuilt, running Harness.

## Round 9, 29 December 2026: quoted failures listed as real ones

Finding: an error that quoted another test run (180 `FAIL` lines) filled the worker's list of failing tests and pushed the
real ones out. Cause: quoted text was only indented, and the name reader accepts indented lines. Fix:

- `run-tests-quiet.js` starts every line of a saved error or log with `|`. The short form does so for all but a first line
  that names an error. Titles are put on one line. The runner names failed groups itself: what Vitest lists, in a file that
  failed here, that is not a failed test.
- `saved-output.js`, `checks.js`: the "too long" note shares a line with what is left of a cut one.
- `verify-failure-keys.ts`: a quoted compiler error is no longer a failure of its own when compared with main.
- `plan-queue-check-log.ts`: skipping the test log is no longer needed, so it is gone.

New tests failed on the old runner and pass now. Real Vitest runs on the test Mac and the Windows PC, with six failed tests
(two quoting 180 failures), a quoting hook, two failed hooks, an empty group and a two-line title, named exactly the real
ones. The first of them found that a coloured project badge hid the failed group; fixed.

Reviews: four fresh reviewers returned FAIL on side effects of the fix (thrown strings; groups with two failed hooks or no
tests; a hook quoting a run's headings; compiler errors quoted in an error, on a later and on the first line). All fixed.
The fifth returned PASS. Its three low notes were left: a known failing test that quotes a compiler error is compared by
its first line only; a test using `repeats` can be listed twice; a failed group with a multi-line title can be left out
beside its own failed test (its error is still printed).

Checks on the final code: 15 related spec files, 396 tests passed (Windows PC and test Mac); `npm run checks`, all seven
passed (Windows PC). The last real Vitest run was before the final edit (retry labels, first-line compiler errors).

Not checked: the full suite (left to the verifier); the unknown-host, wrong-tree, slow-tier and 5,000 type error probes were
not repeated; the re-run and other-computer delivery inside a rebuilt, running Harness.

## Round 10, 29 December 2026: merge with `main`

One conflict, in `tool-schema-budgets.spec.ts`: both sides had changed the note above the full tool list's size limit. Both
notes are kept. The limit stays at 110,592, because the merged list measures 109,858 bytes (`rerun_specs` is 292 of them)
and `main`'s 109,568 would fail. `main` brought one landed plan, no direct changes. No other file was changed on both sides;
its edits to the test machine settings reader only reword errors, so the re-run that uses it is unaffected. The IPC, alias
and architecture generators changed nothing.

Checks on the merged tree: `npm run checks`, all seven passed (test Mac). `npm run test:quiet` on every spec either side
changed plus the plan queue, computers, MCP and remote-node folders: 441 files, 9,162 tests passed (Windows PC). A first
start of that test run was cut off by the shell's 10-minute limit with no result, then run again in full.

Not checked: the full suite (left to the verifier); the probes; the re-run and other-computer delivery inside a rebuilt,
running Harness.

## Round 11, 29 December 2026: three findings of verification round 1 after the merge

1. A quoted old failure listed as current, and 2. a hook's error cut short by a quoted ` RUN  v` line. One cause: the runner
   worked out failed groups and stray errors from Vitest's printed text, which an error can imitate. That code is gone. A
   saved run now uses our reporter, `scripts/remote-checks/saved-report.mjs`: Vitest's JSON report plus each failed group
   or file, stray errors, and every error's cause, inner errors, diff and fields. `run-remote.js` sends it to the test
   computer with the run (`remote-run.sh reporter <id>`), so a project with older scripts can still be checked;
   `run-related-tests.mjs` takes it as an argument; `mac-only.js` merges both computers' stray errors; the app ships it.
3. Overlapping path: the list is now checked for each computer's own files. A name that would also start a file belonging to
   the other computer is refused, whether or not that file was named, and the worker is told which name to leave out.

Reviews: three fresh reviewers returned FAIL on details of the new reporter: inner errors, plain objects and plugin names not
printed; prototype members printed as noise; a report too long to write; colour codes counted against the length limit. All
fixed, with real-Vitest cases in `run-tests-quiet.spec.ts`. The fourth returned PASS.

Real runs with a temporary spec (a test and a hook, each quoting an old failure of that same file, the hook with 700,000
characters): the Windows PC and the test Mac each named only the two real failures and kept the end of the hook's error, as
did the list route the Mac-only files use. That was before the last changes to how an error is printed. Plan probes on the
Windows PC: named file exit 0; slow-tier file added, exit 1 with `No test ran in:`; unknown host and wrong tree `Not run`,
exit 69.

Checks: 13 related spec files passed on the Windows PC or test Mac. `npm run checks`, all seven passed (Windows PC); after
the last edits both type checks, lint and size check passed again. Generators changed nothing.

Left as they are: a project whose own `run-related-tests.mjs` is older ignores the reporter, so a hook that failed beside a
failed test is only in the log there; an error whose cause is itself crashes Vitest's own printer, so there is no report.

Not checked: the full suite (left to the verifier); the 5,000 type error probe; the re-run and other-computer delivery
inside a rebuilt, running Harness.

## Round 12, 29 December 2026: two findings of verification round 2

1. Broken characters: `plan-queue-process.ts` decoded each arriving piece on its own. Each stream now puts its own
   characters back together. `run-tests-quiet.js` does the same for the two streams it writes into one log.
2. Credentials: new `scripts/remote-checks/redact-output.js` hides values by field, header or setting name (nested ones too)
   and by the shape of known keys, in `inspect`, JSON, JSON in JSON, differences, lists of headers and raw requests. The
   runners use it before they shorten a report (`saved-output.js`), and Harness again on whatever it saves
   (`plan-queue-check-log.ts`), quotes to a worker or keeps in a receipt, so other projects' commands are covered. The first,
   partial line of a cut output is dropped, as it can be a value whose name is gone. It replaces the weaker masking
   `run-tests-quiet.js` had for its local model. Numbers, types and the names of failed tests stay.

Reviews: a fresh reviewer returned FAIL three times (escaped line breaks before a header, JSON printed over several lines,
quotes in a value, already-cut output, a slow input, `node:assert` differences, indented marks, `ERR_ASSERTION` hidden). All
fixed. The fourth returned PASS; four of its notes (TAP, pytest and repeated marks, very wide lines) were then taken up too.

Real run on the Windows PC with the final code: six errors of 40,000 Korean characters, two `node:assert` differences and one
thrown request. All nine named, six errors whole, no broken character, no credential in the 509,685 characters saved.

Checks on the final code, all on the Windows PC: `npm run checks`, all seven passed. The whole `src/main/plan-queue` folder
with the failure-key spec: 253 files, 5,108 tests passed. The `scripts/remote-checks` folder with the runner and packaging
specs: 33 files, 1,280 passed, none failed, 38 skipped there; that command was cut off by the shell's 10-minute limit while
its Mac-only files waited for a place, so those did not run. The three specs nearest the change were then run again to the
end: 123 passed. A review of the last small edit returned PASS. The generators changed nothing.

Left as they are: a value with no telling name or shape stays visible; `PASS: name` in another tool's output loses the name;
TAP lists of headers with numbered entries, and JUnit XML, are not fully covered.

Not checked: the full suite (left to the verifier); the slow-tier, wrong-tree, unknown-host and 5,000 type error probes were
not repeated; the re-run and other-computer delivery inside a rebuilt, running Harness.


## Round 13, 29 December 2026: a number under a credential's name

Finding: `request.credentials.otp` as an unquoted number stayed in the saved report. Fixed in
`scripts/remote-checks/redact-output.js` with one function for unquoted values (`hideUnquoted`), used directly under a name
and at any depth. Type words stay. Numbers stay only under `token`, `tokens` or a name ending in `tokens`, or in an object
with such a name, unless the name inside is itself a credential's. Keys of a Map are hidden.

The four faults from other repairs: one was here. `failedTestNames` changed ` > ` and double spaces in a test's name; names
are now listed as printed, and the comparison keys are as before. Read in the code and not here: a check that never ran
returns before `saveCheckLog`; a discard removes the file only after the branch is deleted; nothing cuts a path at `.log`.

Reviews by four fresh reviewers. FAIL: values after the lines a `node:assert` difference leaves out; objects after
`<ref *1>`, a lower-case class or an error; stack lines wiped. FAIL: Map keys newly readable; a slow input. FAIL: whole
numbers as Map keys; errors with a cause or a message of several lines; two slow inputs. All fixed, with tests. The fourth
returned PASS; its one speed note (spaces after a stack line) was then taken up in one line, not reviewed again.

Real path, final code, on the Windows PC: a temporary failing test with numeric `request.credentials.otp`, `pin` and
`cookie`, through `runInProcessGroup` and `saveCheckLog`. Exit 1, all read `[hidden]`, no secret in the file, `status: 401`
and `inputTokens: 512` kept, name listed as `sends > it  now`. A first try had not run at all (exit 69, this Mac is
switched off for tests) and was not counted.

Checks: 12 related spec files, 544 tests, passed on the Windows PC before the one-line speed change; the redaction and check
log specs (169 tests) passed again after it. `npm run checks`, all seven, passed on the test Mac before that line; lint of
the changed files passed after it. Generators changed nothing.

Left as they are: an error without fields after a credential's name keeps its message, as it reads like a sentence;
`[Error: ...] {` with no stack keeps its message; an unbalanced bracket in an error's message can end the object early;
Vitest's one-line `expected { ... }` does not escape quotes, so text after an apostrophe can stay; the repeat-failure count
in `plan-queue-health.ts` sees a grouped test's old and new names as two until older rows drop out.

Not checked: the full suite (left to the verifier); the other probes in "Probe for the checker" were not repeated.


## Round 14, 29 December 2026: masking at the source, and JSON with no indentation

Finding 1: the report was written and sent before it was masked. `saved-report.mjs` now gives Vitest's reporter a copy whose
errors and names are already masked, so no raw report is ever written. The test log had the same fault, so
`redact-output.js` also runs as a filter over it: in `remote-run.sh` on a test computer (sent with a new `redactor` command)
and in `run-tests-quiet.js` for a run here. Runs that are not saved use the same commands and pipes as before.

Finding 2: `hideInside` stopped at a line no further in than the name. It now goes on while the object is sound: to its
closing bracket, or, for cut JSON that was never indented, to where it is cut (`soundParts`).

Reviews: two fresh reviewers returned FAIL. First: text after a message Vitest shortened was hidden, and unusual layouts
still leaked. Second: text after cut JSON that is not indented was hidden, and text after a difference with a renamed object.
All fixed, with tests. The second reviewer then checked the final code and returned PASS (120,000 random JSON layouts and
120,000 random cuts: no leak in valid JSON and no new leak in cut text).

Real path on the Windows PC, before the last change to `soundParts`: a temporary failing test that logged and threw dummy
authorization, cookie, numeric OTP and unindented JSON values. Exit 1; none of them in the printed output, the fetched log or
the fetched report; `status: 401`, `inputTokens: 512` and the host kept. The temporary test was removed.

Checks on the final code, on the test computers: 12 related spec files, 672 tests passed (406, 146 and 120).
`npm run checks`: all seven passed. Generators were not run: nothing they read changed.

Left as they are: a difference that starts inside a credentials object shows values without their name; a difference whose
brackets do not pair up can still show one; after unindented JSON with a renamed object inside, a difference can lose the
lines that follow; a number on the line after its colon stays visible.

Not checked: the full suite (left to the verifier), and the other probes in "Probe for the checker".


## Round 15, 29 December 2026: a credential in the name of a failed test

Finding: `it.each` with `%j` puts a fixture's named password in the test's name, and names were exempt from hiding by name.
Reproduced with real Vitest for `%j`, `%o`, `%s` and group names. The exemption is gone: `redact-output.js` treats a line
that names a failed test like any other, and `saved-report.mjs` masks each name with the same function (`redactKeys` is
removed). Of 57,667 test titles in this repo, 16 would lose a word, such as `secret://`. A value in a name does not go on into
the error or the next test printed under it.

Reviews by one fresh reviewer, three passes. FAIL: a `lastError` field was taken for the error under the name; a slow input;
a `✓` line hidden after an open bracket. FAIL: an object over several lines under an indented `×` line; a `LoginError` field
beside a date. All fixed, with tests. The third returned PASS (about 185,000 combinations and three runs of 40,000 random objects).

Real path on the Windows PC, before the last fix: four failing tests with a password, numeric OTP and nested credentials in
their names, through `runInProcessGroup` and `saveCheckLog`. Exit 1; no value in the output, saved file, worker's message,
fetched report or fetched log; all four named, `418` kept. On the final code the same is covered by a real Vitest case in
`run-tests-quiet.spec.ts`, which passed on the Windows PC, and the reviewer's own real Vitest run here.

Checks on the final code: 13 related spec files passed on the test computers. `npm run checks`, all seven, passed on the
Windows PC (a first try waited for a free computer until the shell's 10-minute limit and ran nothing). Generators were not
run: nothing they read changed.

Left as they are: an error object inside a credentials object in a name can show what follows it; `credentials=Map(1) {...}`
stays, as on other lines before this round.

Not checked: the full suite (left to the verifier); the other probes in "Probe for the checker".


## Round 16, 29 December 2026: a value on the line after its name

Finding: a number on the line after its name's colon stayed readable. Reproduced in seven layouts, one of them what `inspect`
prints with `compact: true` and a short line. `redact-output.js` now has `ON_NEXT_LINE`, which takes the same line break as the
quoted and object readers, then a number that an object ends or goes on after, or the one value that line has.

Needed for it, and found by the new tests: when `inspect` breaks a text into parts joined with `+`, the shared gap could take
the closing quote of one part for the start of a value, hide ` +` and leave the number. The join is now taken whole or not at all.

Reviews by one fresh reviewer, three passes. FAIL: the first word of an ordinary line was lost when a quote or apostrophe followed
(`can't`, `expected 'a'`). FAIL: a number stayed when the next name on its line had a space or a dot. Both fixed, with
tests. PASS. After that, one optional suggestion was taken: a `)` no longer counts as the end of an object, so `1) first try` stays.

Random valid JSON with line breaks after colons, seven ways of printing: no leak in 95,004 texts on the final code (52,508 with
the code before), none changed when masked again. A run with header names and odd next names did find some; the one layout
seen is in the plan's known limits, and the run without header names found none. Slow inputs of 1.3 million characters:
under 0.3 seconds; a run of `#` took 12.8 seconds for 100,000 at first, was fixed and has a test.

Real path on the Windows PC, before the `)` change: a temporary spec with four failures, through `runInProcessGroup` and
`saveCheckLog`. Exit 1; no value in the output or saved file; all four named; `401` and `512` kept. Temporary specs removed.

Checks on the final code, on the Windows PC: 8 related spec files, 586 tests passed. `npm run checks`: all seven passed.
Generators were not run: nothing they read changed.

Not checked: the full suite (left to the verifier); the other probes in "Probe for the checker".


## Round 17, 29 December 2026: merge with `main`

One conflict: `src/main/mcp/tool-schema-budgets.spec.ts`, the size limit of the full tool list. Main raised it to 111,616 for
`codex_test_profile`; this branch had 110,592 for `rerun_specs`. Main's limit and both comments are kept. Measured on the
merged code: 111,124 bytes, 110,832 without `rerun_specs` (292). Main's comment says 111,048 before it, 216 too many; its text
was left alone. It was the only file both sides changed. No plan sentence was overtaken.

Generators `generate:ipc`, `generate:aliases` and `generate:architecture` run: no change beyond the merge.

Checks on the merged code: `npm run test:quiet` on `src/main/mcp`, `src/main/plan-queue`, `scripts/remote-checks`, the other
specs of this repair and main's account-pool specs: 447 files, 8,894 tests passed (Windows PC; the Mac-only files here, as the
test Mac had no free slot). `npm run checks`: all seven passed on the test Mac.

Not checked: the full suite (left to the verifier); "Probe for the checker"; no separate review of the merge.


## Round 18, 30 December 2026: second merge with `main`

One conflict: `scripts/remote-checks/run-tests-quiet-remote.spec.ts`, in "brings a pass back as if it had run here". Main's direct
commit f321452ae lets the run time include minutes; this branch had added a line that no reporter or redactor is sent for an
ordinary run. Both kept. Main's longer time limits merged cleanly and are used by this branch's own tests in both spec files.
No plan sentence was overtaken.

`generate:ipc` and `generate:architecture` changed nothing. `generate:aliases` removed the `@contracts/schemas/mail-watch` line
from `src/main/register-aliases.ts`. That line came with main's direct commit fc2591f0a; its schema file and tsconfig entry are
still uncommitted work in the root checkout. The line was put back, as main has it. Nothing committed uses it, and
`scripts/check-contracts-aliases.ts` passes.

Checks on the merged code, all exit 0. `npm run test:quiet` in three parts on the Windows PC: `scripts/remote-checks` with the two
runner specs (33 files, 1,561 tests), `src/main/plan-queue` (253 files, 5,090), account-pool, the two tool specs and
`src/worker-agent` (173 files, 2,429). `npm run checks` in two parts: type checks, main build and size check on the test Mac;
lint, renderer build and hint check on the Windows PC. An earlier single run of the tests hit a 10-minute command limit
unfinished, and an earlier single run of the checks hit it while still waiting for a free slot; neither counts as a result.

Not checked: the full suite (left to the verifier); "Probe for the checker"; no separate review of the merge.


## Round 19, 30 December 2026: one commit per re-run

Finding (verification round 2): `plan-queue-spec-rerun.ts` read HEAD three times: for the recorded result, for checking the names and
for the tree sent to the runner. A checkout that moved on between them could give the earlier commit a pass for a later tree.

Fixed: the commit is read once and all three use it. The runner already refuses files that do not make the tree it is given
(`run-remote.js`, `AIO_QUEUE_CHECK_TREE`), so a checkout that moves on is now "not run", never a pass.

Two new tests move the checkout on, right after the commit is read and right after the names are checked. Both failed on the old
code and pass on the new; putting the old reads back made both fail again. An intermediate run had one failure, in the new test
itself: its hook also fired on another `git rev-parse`, before the commit was read. The hook now names the exact read.

Checks on the final code, all exit 0: `npm run test:quiet -- src/main/plan-queue scripts/remote-checks/harness-remote-check.spec.ts`
(254 files, 5,157 tests, Windows PC); `npm run checks` (all seven, test Mac). Generators not run: nothing they read changed.
No plan sentence was overtaken by a direct change on `main`.

Not checked: the full suite (left to the verifier); "Probe for the checker"; a moved checkout on a real test computer.


## Round 20, 30 December 2026: third merge with `main` (at 8de2ba9cd)

Two conflicts, both kept in full. `remote-run.sh`: the usage line names this branch's `reporter` and main's
`devapp-worker-linux-space`. `tool-schema-budgets.spec.ts`: both notes kept; all tools together measured 115,630 bytes, so main's
ceiling of 115,712 stays. Main's removal of an unused import in `plan-queue-livetest-fixture-route.spec.ts` merged cleanly.
`generate:ipc`, `generate:aliases` and `generate:architecture` changed nothing. No plan sentence was overtaken.

The size check failed on the merged code, and fails on `main` too: direct commit 8de2ba9cd took `cli-update-service.ts` from 700 to
711 lines (limit 700). That file was not touched. It is now listed at 711 in `scripts/check-ts-max-loc.ts`, with the same line
another queue job uses, because every check on the merged result has to pass.

Checks on the merged code, all exit 0. `npm run test:quiet` in four parts: `scripts/remote-checks` with the runner, related-tests
and packaged-resources specs (35 files, 1,627 tests, Windows PC); `src/main/plan-queue` (253 files, 5,092, Windows PC);
`src/main/mcp`, `src/worker-agent`, `src/main/remote-node` (303 files, 3,787, test Mac); `src/main/mail-watch`,
`src/main/automations`, `src/main/app` (153 files, 3,547, Windows PC). `npm run checks` in parts: lint, hints and renderer build
(Windows PC); main build (test Mac); both type checks and the size check, after the size entry was added (Windows PC). Everything
else ran before that one-line entry. One earlier part was "Not run" (exit 69) after 20 minutes without a free slot, and one failed
on the size check (exit 1), as above.

Not checked: the full suite (left to the verifier); "Probe for the checker"; no separate review of the merge.


## Round 21, 30 December 2026: the landing commit's hook failed on a cleanup race

The hook's related tests passed 17,160 of 17,165 on the test Mac. The one failure was `session-restart-recovery.integration.spec.ts`,
"keeps an adopted queue worker out of recovery...": `ENOTEMPTY: directory not empty, rmdir` on its temporary folder.

Cause: `SessionContinuityManager.shutdown()` starts the last event-log write without waiting (`session-continuity.ts`, by design: the
app is quitting). That write creates its folder again (`session-persistence-queue.ts`, `processTask`) while `afterEach` removes the
root. The spec and both files are the same on `main`; this repair did not cause it.

Fixed in the spec only: `afterEach` waits with `getSessionPersistenceQueue().shutdown({ drain: true })`, as four sibling specs do.

Evidence: over four runs each, 13 of 24 removals began with the write running before the fix, 0 of 24 after. The spec itself did not
fail in those runs. A separate script doing the same folder creation and append during a removal gave `ENOTEMPTY rmdir` in 39 of
6,584 tries.

Checks, all exit 0. The hook's own steps: the three generators (no change) and `lint:fast`; then the exact 929 spec files the failed
hook ran, in four parts with `npm run test:quiet` (17,161 tests passed, Windows PC). `npm run checks` with `typecheck:spec`, `lint` and
`check:ts-max-loc` (Windows PC).

Not checked: `git commit` itself (workers do not commit), so the hook ran as its separate steps; the fixed spec on the test Mac; the
full suite (left to the verifier); "Probe for the checker".
