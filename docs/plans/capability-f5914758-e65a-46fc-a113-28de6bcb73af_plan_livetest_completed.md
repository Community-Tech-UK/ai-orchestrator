# Live checks: capability repair f5914758 (plan-execute-ab dependency isolation)

Plan: [capability-f5914758-e65a-46fc-a113-28de6bcb73af_plan_completed.md](capability-f5914758-e65a-46fc-a113-28de6bcb73af_plan_completed.md). Prerequisite: the reviewed checkpoint on a test machine with a signed-in Claude CLI. A reproduced defect goes into `docs/plans/livetest-remediation-register.md` (reserve the id with `node scripts/next-lt-id.mjs --reserve`); see `docs/plans/livetest-campaign-runbook.md`.

## A full Claude agent turn runs under dependency isolation

Steps: in a copy of `benchmarks/plan-execute-ab/runner.config.json` add `"isolation": {"mode": "node-permission", "writePaths": ["<HOME>/Library/Application Support/vitest"]}` and leave `workRoot` in the checkout. Run one cheap cell, for example `npx tsx benchmarks/plan-execute-ab/runner.ts run --config <copy> --arms A --tasks <one task> --runs 1`. Open `scoring/<cell>/isolation.json` and the run row.

Expected result: the run row has `isolation.passed: true`, `ancestorsDenied` equal to `ancestorsChecked` and `resolutionProbe.code: ERR_ACCESS_DENIED`; the agent finishes without `ERR_ACCESS_DENIED` errors for its own workspace; hidden tests score normally.

Why deferred: it spends a real Claude turn and needs a signed-in provider; unit tests and the Vitest/npx/`claude --version` checks already pass.

> Passed (2026-12-22)

## Evidence run — 2026-12-22 (Plan Queue live-test worker)

**Result: PASS, after fixing two defects the check exposed (LT-1464, LT-1466).** Both fixes are on this queue
item's branch and land with it.

**Where.** `ct-test-mac`, in a disposable `dev-app.js --mac` copy of branch `queue/capability-f5914758-e65a-46fc-508968`
(port 9861, `/tmp/aio-lt-queue-5e508968`), Node v24.22.1, Claude Code 2.1.355. The runner was started by a small
session inside that copy (`env -i`, then a detached `node`) so Claude could read its keychain sign-in; over plain SSH
`claude auth status` reports signed out. Config: a copy of `runner.config.json` with the check's `isolation` block
(`writePaths: ["/Users/suas/Library/Application Support/vitest"]`), `workRoot` left in the checkout, and
`repoPaths.ai-orchestrator` pointed at the test Mac's own checkout (read by `git archive` only; `git status` there
was clean afterwards). Command: `runner.ts run --config <copy> --arms A --tasks AIO-02 --runs 1`.

**Before any Claude turn: LT-1464.** Node 24.22.1 with the unquoted spaced path reported
`process.permission.has` false for `child`, `addon`, `worker` and for writing the intended folder, while
`proveIsolation` returned `passed: true`. Real Vitest 5.1.0 under that environment on the test Mac exited 1
(`Cannot find native binding` ... `Access to this API has been restricted`); with the fix it exited 0, 1 test passed.

**Cell 1 (12:13:32 to 12:17:30 UTC, with the LT-1464 fix only): FAIL, LT-1466.** `isolation.passed: true`, 11 of 11,
probe `@acemir/cssom` `ERR_ACCESS_DENIED`; the agent finished (20 turns, $0.85) but its own `npx vitest run` was
denied `lstat '/Users'` while loading `vitest.config.ts`, and the hidden test failed the same way (exit 1). Damage
checks passed. Re-scoring that saved patch afterwards through the runner's own export, install and scorer (no model):
without the new preload the hidden command exits 1 on `resource: '/Users'`; with it, 11 of 11 tests pass and
`damageOk: true`. A separate Vitest 3.2.7 probe showed the second half of the defect (denied write to the system temp
folder).

**Cell 2 (finished 13:17:12 UTC, temp folder inside the workspace): PASS.** 11 of 11 ancestors, hidden tests 11 of
11, 18 turns, 178 s, $1.20. That temp folder path was too long for the sockets `tsx` opens, so it moved.

**Cell 3 (13:34:59 to 13:48:36 UTC, temp folder under the system temp folder): the stated checks passed**, but the
agent also ran the project's lint and whole test suite. `ng lint` was refused, the suite failed 808 of 26,750 tests,
its log had `listen EINVAL` on socket paths in that temp folder, and five stray test processes stayed behind (stopped
by hand). The temp folder moved to `/tmp/pxab-*`.

**Cell 4 (14:19:46 to 14:26:48 UTC, final code): PASS.** Same config plus three `readPaths` for Angular CLI's settings.

| Expected | Observed |
| --- | --- |
| `isolation.passed: true` | `true`, `error: null` on the run row |
| `ancestorsDenied` equals `ancestorsChecked` | 11 and 11 |
| `resolutionProbe.code: ERR_ACCESS_DENIED` | `@acemir/cssom`, `ERR_ACCESS_DENIED` |
| Agent finishes with no `ERR_ACCESS_DENIED` for its own workspace | Finished, 37 turns, 374 s, $0.96; the task's test passed (11 of 11) in its own runs. The only denial in its log is a `SessionStart` hook from the test Mac's own Codex plug-in, reading `~/.claude/plugins/...` |
| Hidden tests score normally | 11 of 11 passed, exit 0; both damage checks exit 0, `damageOk: true` |

No temp folder or process from cell 4 was left.

**Wider probe, no model.** A fresh copy of the branch on `ct-test-mac` under the same isolation:

- `ng lint` fails without Angular CLI's three settings paths in `readPaths` and reports "All files pass linting"
  with them. The README says so.
- The whole test suite with a tracer, stopped after more than 800 test files: no socket errors, and apart from
  `symlink` calls and paths a test spells in a different letter case, nothing inside the workspace was refused.
  Many tests are refused outside it, as isolation intends.
- Node refuses every `symlink` call under a partial grant, inside the workspace too (confirmed separately: "fs.symlink
  API requires full fs.read and fs.write permissions"). This is a limit of the chosen mechanism, now in the README: a
  task whose code or hidden tests create links cannot be scored under isolation.

**Not covered.** One task (AIO-02, arm A). The pnpm/Angular tasks (12ST-*) and Codex arms were not run under
isolation. Personal Claude plug-in hooks written in Node do not run inside an isolated cell. The benchmark itself was
stopped on 12 December 2026 (its own live-check file says not to resume it); nothing here resumes it.

**Gates, final code.** Benchmark tests 25 files, 341 passed; `npm run checks` all 7 passed (Windows PC).
`npm run test:quiet` passed 4,336 files, 59,010 tests before the last temp-folder change (that suite excludes
`benchmarks/`). Independent reviews: two found problems, fixed; the third passed. Cleanup: sessions terminated, copy
stopped, its data folder and scratch output removed from the test Mac.

## Verifier fixes — 2026-12-22 (Plan Queue live-test worker)

The queue verifier's first round found two defects. Both are fixed on the branch. The check above was not run again:
no real Claude cell has run on the code with these fixes.

- **LT-1469, no network on Node 26.** Reproduced: benchmark specs 340 of 341 on Node 26.12.1, 341 of 341 on Node
  24.22.1. Node 26 has a network permission, so isolated cells now also get `--allow-net`.
- **LT-1470, a cell could delete a temp folder it did not make.** Reproduced with a spec that plants a folder at the
  old predictable name: the cell removed it. Each proof now makes its own folder with `mkdtemp` (`tempDir` on the
  proof), and the runner removes only that.

**After the fixes.** Benchmark specs 343 of 343 on Node 22.23.4, 24.22.1 and 26.12.1; no `/tmp/pxab-*` folder left.
A throwaway project scored through the real install and scorer under isolation, with no model, passed on Node 24 and
26 with Vitest 3.2.7 and 5.1.0 (it has a `tsconfig.json`, as the task does; without one, Vite searches the denied
parent folders). On Homebrew Node, `npx` is denied until `/opt/homebrew/lib/node_modules` is in `readPaths`; the
README now says so. `npm run checks` all 7 passed; `npm run test:quiet` 4,338 files, 59,074 tests passed (Windows PC).
A fresh read-only review passed both fixes.

## Real runs on the reviewed code — 2026-12-22, verification round 2

The second verifier round found that the pass above rested on a Claude run made before the LT-1469 and LT-1470 fixes.
The check was run again with real Claude turns on the current code. **The pass above now rests on the Node 24 run
below.** No code changed.

**Where.** `ct-test-mac`, a disposable `dev-app.js --mac` copy (port 9861) of branch head `7e5acedd9` (tree
`d526d6678e7446831ab856950a8ef6b4911f59c6`, the same tree the start receipt names), Claude Code 2.1.355, signed in.
A small session inside the copy ran a launch script (`env -i`, detached) for each cell. Config: a copy of
`runner.config.json` with the `isolation` block (`writePaths`: the Vitest folder; `readPaths`: Angular CLI's three
settings paths, plus `/opt/homebrew/lib/node_modules` on Node 26), `workRoot` left in the checkout, and
`repoPaths.ai-orchestrator` pointed at the test Mac's own checkout. Command each time:
`runner.ts run --config <copy> --arms A --tasks AIO-02 --runs 1`.

| Expected | Node 24.22.1 (21:02:10 to 21:04:11 UTC) | Node 26.13.0 (21:05:02 to 21:28:12 UTC) |
| --- | --- | --- |
| `isolation.passed: true` on the run row | `true`, run `error` null | `true`, run `error` null |
| `ancestorsDenied` equals `ancestorsChecked` | 11 and 11 | 11 and 11 |
| `resolutionProbe.code` | `@acemir/cssom`, `ERR_ACCESS_DENIED` | the same |
| Agent finishes, no denial for its own workspace | Finished, 14 turns, $0.72; its own runs of the task test passed 11 of 11; no denied path inside the workspace or temp folder | Finished, 43 turns, $1.16; its runs of the task test passed 11 of 11. It also ran the whole project suite, where link creation was refused (the README limit), so this line is not clean for this run |
| Hidden tests score normally | 11 of 11 passed, exit 0; both damage checks exit 0, `damageOk: true` | Scored: 10 of 11, exit 1, on the patch's own content (below); both damage checks exit 0 |

- **Node 26 hidden test.** The one failure is `expected ... to contain 'git diff --quiet'`. That agent's patch removed
  `git diff --quiet` from `.github/workflows/model-catalog-watch.yml` and changed its own test to match; the task's
  reference test requires it. This is the model's answer being scored, not a refusal by isolation.
- **Denied paths that were printed.** Node 24: a `SessionStart` hook of the test Mac's Codex plug-in, and the agent's
  own attempt to write `/tmp/step-Installdependencies.sh`. Node 26: the same hook, `/tmp`, and
  `/private/tmp/aio-spec-head/vite.config.js` (a scratch copy the agent made). All are outside the workspace.
- **The two later fixes.** Each cell made its own temp folder (`/private/tmp/pxab-qtm61t`, `pxab-Ox4SkD`) and both were
  gone afterwards (LT-1470). The Node 26 proof carries `--allow-net` (LT-1469).
- **Left behind.** The Node 26 agent's whole-suite run left two test processes running (test fixtures under its temp
  folder, parent 1). Both were checked by path and stopped by PID. The Node 24 run left none.
- **Cleanup.** Launcher sessions ended, copy stopped, its data folder and run output removed from the test Mac; the test
  Mac's own checkout was unchanged. Run rows, proofs, patches, configs and runner logs are in the queue worktree's
  `_scratch/pxab-lt-evidence/` while that worktree exists.

**Gates on the same code.** Benchmark specs 343 of 343 on Node 24.22.1 and 26.12.1; `npm run checks` all 7 passed
(Windows PC).

## Merge of `main` — 2026-12-22

`main` was merged into the queue branch. The only conflicts were in the remediation register and its archive, where
both sides had added entries; both were kept. `main` brought no change under `benchmarks/`, so the real runs above
still apply and were not repeated. On the merged tree: benchmark specs 343 of 343 on Node 24.22.1 and 26.12.1,
`npm run checks` all 7 passed (test Mac), `npm run test:quiet` 4,342 files and 59,191 tests passed (Windows PC).
