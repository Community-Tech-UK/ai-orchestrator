## Snapshot of capability-8952d59d-6ee2-4ede-84e3-3aed178f05a3_history.md

# Capability repair 8952d59d: round evidence

## Round 1, 25 December 2026

**Where the worker ran.** The implementing queue job ran on the coordinating Mac under the installed signal fence (a nested `sandbox-exec` with that exact policy succeeds, any other is refused). `ps` was refused there too.

**Reproduced on the test Mac, outside any other sandbox.** New spec `a fenced process can list processes with ps` before the rule: `/bin/sh: /bin/ps: Operation not permitted`, exit 126. After the rule: `signal-fence.spec.ts` 13 passed, 0 skipped, including "cannot signal a process outside its sandbox" and "still cannot start another setuid program" (`/usr/bin/top`).

**The other 6 original failures.**

- `claude-env-pack.spec.ts`: reproduced by giving the spec a queue session's four `CLAUDE_CODE_*` limits (3 of 28 failed); 28 pass with the variables cleared per test, still with them set.
- `plugin-provider-compiled.spec.ts`: needs `dist/main`. `run-tests-quiet.js` now compiles it before a full run that stays on the computer. It also needs `_scratch/`, which that runner creates.

**Test Mac runtime probe** (disposable copy, tree `19c5e97512fbc64e9e78fe343305b8417f755a66`, port 9852, stopped and its data folder removed). Specs run inside `sandbox-exec` with the compiled `SIGNAL_FENCE_POLICY`, with a queue session's limit variables set:

| Policy | Result |
| --- | --- |
| Without the `ps` line | 92 failed: `dev-app.spec.ts` 29, `disposable-worker.spec.ts` 9, `opencode-fixture.spec.ts` 51 (the original 89), plus 3 plugin tests only because the probe had not made `_scratch/` |
| Shipped | `disposable-worker`, `claude-env-pack`, `plugin-provider-compiled`, `signal-fence`: 123 passed. `dev-app`, `opencode-fixture`: 316 passed, 1 skipped |

Later edits after that tree were comments, a tool description, docs and a spec type annotation; `signal-fence.ts`'s policy did not change.

**Gates.** `npm run checks` on the Windows PC: all passed except `typecheck:spec` (a type on the new spec helper), fixed and rerun: passed. Targeted run of 116 files (runner, sandbox, Codex adapter, host process tools): 1570 passed. The full suite was not run.

## Round 2, 25 December 2026 (post-merge check)

After main was merged into the branch, `npm run test:quiet` failed 1 of 59902 on the Windows PC: `tool-schema-budgets.spec.ts`, `orchestratorFull` 105482 bytes against a ceiling of 105472. Cause: this branch had lengthened the `list_host_processes` description. Fix: reworded it to the length of main's sentence; the ceiling is unchanged.

Rerun on the Windows PC: 59887 passed, 15 skipped, 0 failed, exit 0 (4375 files, 14m 24s). `npm run checks` with typecheck, typecheck:spec, lint and check:ts-max-loc: all passed.

## Round 3, 26 December 2026 (review finding: half-built `dist/main`)

Finding: a full-suite retry skipped the build when a failed `sync-dist.js` had left `dist/main` part laid out, because only the folder's existence was checked.

Reproduced first with a new spec that runs the real `sync-dist.js` in a temporary folder with an empty doc-review asset folder: the retry ran no build and the asset stayed absent (1 failed, 16 passed).

Fix: `sync-dist.js` writes `dist/sync-unfinished` before its first copy and removes it after its last check, so a failed check, a thrown copy error or a killed run all leave it. `compileMainIfMissing` compiles when `dist/main` is missing or the mark is there. A `dist` built before this change has no mark and is left alone, as before.

Checks: runner, `sync-dist` and remote-runner specs on this Mac, 72 passed. `npm run checks` with typecheck, typecheck:spec, lint, check:ts-max-loc and build:main on the Windows PC: all passed. The full suite was not rerun.

## Round 4, 28 December 2026 (review finding: overlapping builds share one mark)

Finding: two overlapping `sync-dist.js` runs in one folder shared `dist/sync-unfinished`, so the second to finish failed with ENOENT after the first removed it.

Reproduced: pairs of the real script started together on a 1000-file tree, 8 with `dist/main` absent and 8 with it there. Merge base: 0 of 16 pairs failed. Round 3 version: 16 of 16. After the fix: 0 of 16.

Fix: each run has its own mark, `dist/sync-unfinished.<process id>`. A finished run removes its own mark and those of runs already dead when it began (it has just replaced their copies), never a live run's. `compileMainIfMissing` compiles when any mark is there. Tried directly: a layout killed with SIGKILL after its first copy left its mark, and the next run exited 0 and cleared it. Only removing the shared mark with `force` was not chosen: one run finishing would hide another's unfinished layout.

New specs in `scripts/__tests__/sync-dist.spec.ts`: a whole second build runs in the middle of the first; dead mark cleared, live mark kept. The same overlap run directly against the round 3 script exits 1 with the reported ENOENT.

Checks: `sync-dist` 3, `run-tests-quiet` 17, `run-tests-quiet-remote` 59, `claude-env-pack` 29, all passed. `npm run checks`, all seven (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer): passed. A separate read-only review agent: PASS, no actionable findings. The full suite was not rerun.

Known and accepted: if a dead run's process id is reused by a long-lived process, its mark counts as live, so full runs recompile until that process ends. That costs time, not correctness.

## Round 5, 28 December 2026 (verifier round 1 finding: an empty compiled file accepted as finished)

Finding: TypeScript empties each file before writing it, and all builds compiled into the same `dist/src`. One build's `sync-dist.js` could copy a file another compiler had just emptied, exit 0 and clear its mark. If that compiler was then stopped, the next full run accepted the empty file.

Reproduced with the real TypeScript compiler in a small temporary project, second compiler paused straight after opening `entry.js`, then killed:

| Version | Layout exit | Shipped `dist/main/entry.js` | Marks left |
| --- | --- | --- | --- |
| Round 4 (`a5a65542e^1`) | 0 | 0 bytes | 0 |
| Now | 0 | 121 bytes (complete) | 0; the killed build's folder was removed by the next build |

Fix: new `scripts/compile-main.js` (now all of `npm run build:main`, and what a full run calls) compiles into its own `dist-compiling.<process id>.*` folder and copies that into `dist` only after the compile succeeded. `sync-dist.js` copies under a system lock (SQLite's, released however the process ends), so one mark, `dist/sync-unfinished`, replaces round 4's mark per process.

A first independent review then found a second overlap fault, reproduced with the real build: a test run's compile overwrote the bundled `dist/preload/preload.js` (258,990 bytes) with TypeScript's unbundled one (12,214 bytes), which the sandboxed window cannot load. Fix: `compile-main.js` bundles the preload into its own folder before the copy, so the bundle is inside the lock and the mark. This also covers a `build:main` killed before bundling, which used to leave the unbundled file with no mark.

Real overlap on this Mac after both fixes, second build started 6 s after the first: both exit 0; `dist/preload/preload.js` was only ever absent or the 258,858 character bundle; 7441 `.js` files, 0 empty; no mark or compile folder left.

Checks: `compile-main`, `sync-dist`, `run-tests-quiet` specs 29 passed; `run-tests-quiet-remote`, `claude-env-pack`, `test-staged` 118 passed (Windows PC). `npm run checks`, all seven, exit 0 (Windows PC). A second, fresh review: PASS, including 17 rounds of 3 overlapping stand-in builds with 26 random kills. The full suite was not rerun.

Two low-severity review notes left as they are, both fail safe: if the compile folder cannot be deleted after its retries, a finished build reports failure; a compile error while Mac-only specs already run on another Mac ends the run without waiting for them.
