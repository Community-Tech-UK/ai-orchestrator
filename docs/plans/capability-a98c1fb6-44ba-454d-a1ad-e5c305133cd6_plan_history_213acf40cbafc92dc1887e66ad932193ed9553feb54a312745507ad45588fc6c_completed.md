## Snapshot of capability-a98c1fb6-44ba-454d-a1ad-e5c305133cd6_history.md

# Capability repair a98c1fb6: round evidence

## Round 1, 26 December 2026

Tree `9478c545b9304ac3954e045d74ef4692840b4d19` (branch at `593996412`, no changes).

**This job's own session (coordinating Mac).** `/bin/ps -p $$` was refused: `operation not permitted: /bin/ps`.

**The existing route from the same session.** `npm run test:quiet -- scripts/remote-checks/dev-app.spec.ts scripts/remote-checks/disposable-worker.spec.ts scripts/remote-checks/opencode-fixture.spec.ts` ran on the Windows PC: 3 files, 397 tests passed, exit 0, 4m 35s. This Mac's test settings have `useThisMac: false`, so named-file runs go to a test computer too.

**Where the originating job ran.** The newdec-10 upkeep history records "resumed queue job on the test Mac" with 95 failures, 89 of them in these three files.

**Test Mac reproduction** (disposable `--mac` copy, port 9871, started 14:05:27Z):

| Probe | Result |
| --- | --- |
| `~/.ai-orchestrator/remote-checks/config.json` | does not exist |
| `ps` outside any sandbox | exit 0 |
| `ps` inside the current `SIGNAL_FENCE_POLICY` | exit 126, `/bin/ps: Operation not permitted` |
| The three spec files inside that policy | 3 files failed; 90 failed, 306 passed, 1 skipped |

The copy was stopped and `/tmp/aio-lt-a98c1fb6-ps` removed from the test Mac.

**The existing repair.** `git diff HEAD...queue/capability-8952d59d-6ee2-4ede-d6eead -- src/main/sandbox/signal-fence.ts` adds one rule letting `/bin/ps` start outside the fence. Its own history reports these three files passing inside the new policy on the test Mac (their run, 25 December; not repeated here). Its queue item was at round 2, waiting for a free work folder.

**Not done.** No code, so no static checks, no checker probe and no receipt. No test ran with 8952d59d's rule in this job.

## Round 2, 27 December 2026

Tree `3c1f50da91ab44f0198c6f9bf6d6b5086463452b` (branch at `0f8f3d491`, equal to `main`, no changes).

**Dependency.** `src/main/sandbox/signal-fence.ts` on `main` carries the `/bin/ps` rule (commit `b938162a1`, repair ade24a9b). Non-hardened CLI spawns get it through `base-cli-adapter.ts` -> `resolveHardenedSpawn` -> `applySignalFence`.

**This job's own session (coordinating Mac).** `/bin/ps -p $$` now succeeds (refused in round 1).

**Installed test Mac worker.** Reports build `1fd164f57`, which contains `b938162a1`. The process started 27 December 19:08 (test Mac clock); its `dist/worker-agent/index.js` has the rule at line 6142. The three spec files and their scripts do not differ between `1fd164f57` and `main`.

**Check 2.** The three-file command from this job ran on the Windows PC: 3 files, 406 tests passed, exit 0, 7m 34s.

**Test Mac session through `run_on_node`.** Refused before anything started: "This session works on a Linear ticket, so it can only run on this Mac, where Harness can take Linear's tools away from it." No agent was started there by another route.

**Test Mac, inside the fence** (disposable `--mac` copy of this tree, port 9871, started 19:51:48Z; `sandbox-exec -p` with the copy's compiled `SIGNAL_FENCE_POLICY`, from a plain `dev-app.js shell`, 19:58:05Z to 20:03:59Z):

| Probe | Result |
| --- | --- |
| `~/.ai-orchestrator/remote-checks/config.json` | does not exist (run stays local) |
| `ps` | exit 0 |
| `/usr/bin/top` (control, another setuid program) | exit 126, `Operation not permitted` |
| The three spec files | 3 files, 405 tests passed, exit 0, 354s |
| `Operation not permitted` lines in the test log | 0 |

The fenced shell itself ended with exit 1 only because its last command, `grep -c`, found nothing.

**Fence specs** on the same copy, outside any sandbox: `signal-fence.spec.ts` 13 tests passed, including the `ps`, other-setuid and signal-isolation cases.

The copy was stopped, `/tmp/aio-lt-a98c1fb6` removed from the test Mac, and nothing listens on 9871.

**Standard checks** (`npm run checks`, Windows PC): typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer all passed. Worktree clean afterwards.

## Diagnosis from the Set aside session, 28 December 2026 (after checker round 1)

**Test Mac.** Reachable again: SSH answered, `dev-app.js status` listed ready copies, and Harness showed the worker connected. The probe has not been run.

**`plan-queue-set-aside-journey.spec.ts` failures: a fault in the spec, reproduced.** The "after its turn is ended by ..." cases can finish while the stand-in agent's second turn is still between its read and its report. `beforeEach` then replaces the coordinator and empties `agentFaults`, so the late report is refused by the new coordinator and fails the next test. A 400 ms delay before that report made the next test fail with the reported error and stack (Windows PC, 1 of 8 failed). `PlanQueueSetAsideScope.sorting` was right to refuse. Suggested fix: keep the promise of every stand-in agent turn started in `scripts()` and wait for them in the spec's `afterEach`. Do not loosen the refusal.

**`code-index-manager.spec.ts` failure: cause of the closed-database error read in the code, not reproduced.** `CodeIndexWatcher.stopWorkspace` cancels a waiting flush but does not wait for a `flushWorkspaceChanges` already running, so the database can close under it. Suggested fix: `stopWorkspace` waits for the running flush, with a test that stops during one. Why the change event arrived later than 3 seconds is not known.

## Round 3, 28 December 2026 (resume after park)

Tree: branch at `c9af66fc1` (equal to `main`) plus the uncommitted changes below.

**Set aside journey spec (checker finding).** Reproduced with a temporary 400 ms delay before the "pause" case's report: the next test ("stops for good") failed with `This session is not sorting out a Set aside list` (Windows PC, 1 of 8). Fix: the spec keeps every stand-in turn's promise and its `afterEach` waits for them. With the delay still in, 8 of 8 passed. Delay removed. The refusal in production code is unchanged.

**Code index watcher (checker finding).** `code-index-watcher.ts`: `stop` now resolves only once nothing more will be applied. A batch already being applied ends after its current file (the next warm reconciles the rest), a polling scan still running at close queues nothing, and a stop of everything includes folders that have changes but no watcher. A failed batch is now logged as a warning instead of being an unhandled rejection. This also covers `index-worker-main.ts`, which closes or clears the database straight after `stop`. New `code-index-watcher.spec.ts`: all 3 tests failed before the change and pass after. The "start watches the workspace" wait went from 3 s to 10 s: the closed-database error means the edit had been seen and was still waiting or being indexed when the 3 s ran out (inferred from the stack, not reproduced). The assertion is unchanged.

**Tests.** `npm run test:quiet -- src/main/codemem src/main/plan-queue/plan-queue-set-aside-journey.spec.ts`: 34 files, 334 tests passed, exit 0 (Windows PC). Full suite not run (the checker's).

**Standard checks** (`npm run checks`, test Mac): typecheck, typecheck:spec, lint, check:ui-hints, build:main, build:renderer passed. `check:ts-max-loc` failed on two files this branch does not change, so it fails on `main` too: `base-cli-adapter.ts` 1040 lines (limit 1038) and `vcs-handlers.ts` 1043 (limit 1042). `npm run generate:architecture` left no diff.

**Probe.** The test Mac answers and ran the checks above. This job also tried its own disposable copy (`start --mac --remote-only --port 9871`): three 10-minute waits, each cut off by the command time limit while the computer was busy (load 23 to 34; the threshold is 15). No copy started, no data folder, nothing left running. The probe is still the checker's.

## Round 4, 29 December 2026 (resume after park)

Tree: branch at `9f15acc41` plus the uncommitted changes below.

**Stop of every watcher (checker finding).** New test in `code-index-watcher.spec.ts`: two folders, the first still applying a file, the second released. Before the change `applyFileChange` ran 3 times, not 2 (Windows PC). Fix: `stop()` stops all folders at once, and `stopWorkspace` drops waiting changes and marks the running batch before it awaits the watcher's close. The cap's eviction uses the same method. 4 of 4 pass.

**Set aside journey spec (checker finding).** Reproduced with a temporary late error in the pause case's second turn: 8 of 8 passed. `afterEach` now also checks `agentFaults`. It uses `expect.soft`: a plain `expect` threw, which skipped the shared teardown, and the next case then saw an extra turn. With the soft check only the faulty case failed. Temporary error removed. A first attempt (a report naming an unknown job) was not refused, so it proved nothing.

**Tests.** `npm run test:quiet -- src/main/plan-queue/plan-queue-set-aside-journey.spec.ts src/main/codemem`: 34 files, 336 tests passed, exit 0 (Windows PC). The watcher spec was rerun after one added assertion: 4 passed.

**Standard checks** (`npm run checks`, test Mac): all seven passed, including `check:ts-max-loc`, which failed last round. `typecheck:spec` and `lint` rerun after the added assertion: passed.

**Test Mac load** (read only). Load averages 131/134/101 at 07:11 and 54/98/92 at 07:14 on 10 processors; the busiest processes were other jobs' node runs. It also had 151 `tail -n +1 -f .../remote-checks/runs/*/out.log` processes with parent 1, some 7 days old, at 0% CPU. Not touched; cause not tested.

