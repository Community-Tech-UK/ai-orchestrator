## Snapshot of capability-3abd62fd-c666-4ba3-9d85-bae4f3fa7982_history.md

# History: capability repair 3abd62fd-c666-4ba3-9d85-bae4f3fa7982

## Round 1, 30 December 2026 (worker)

Base commit `b4b507044f5a7417188074638026d3046b70ae03`; changes left uncommitted in the job's work folder.

### Cause

Run `292965c9-aa75-4e78-832d-124ee43a58d4` (live tests, holds
`2026-12-06-portal-sign-in-submit-and-lock-cleanup_livetest.md` check 5) is owned by chat `c3u24x0yx`, a twice-restored
Set aside agent (`c6uphjwo9`, `ch6etr5do`, `c3u24x0yx`). `app.log` shows its job sessions skipping browser and desktop,
including this repair job (`czww0vwmg`). The run's saved config has no Linear flag. Repair run `eb587855` and runs
`c6c7fdf9` and `3f91db37` have the same owner. The restriction is deliberate (5 December rules and security review), so
it was not changed.

### Changes

- Optional `ownerWithholdsBrowser` on the run DTO, set by `withOwnerToolNotice` in `plan-queue-messages.ts` and applied
  by the coordinator's two run reads.
- One `ownerNotice` sentence in `plan_queue_status`.
- One warning line beside Move on the Plan Queue page.
- New `plan-queue-owner-notice.spec.ts`; one new component test.

### Checks

- New specs: 2 files, 24 tests passed.
- `npm run checks`: passed (test Mac).
- `npm run test:quiet` over the coordinator, tool-operations, handover, owner-notice and Plan Queue page specs:
  40 files, 954 tests passed (Windows PC).
- `npm run generate:architecture`: no change.
- Full test suite not run here (left to the verifier).

### Runtime probe (worker's own, not the checker's)

Test Mac dev copy, port 9473, tree `37dd18a3fc03d4f42df42c1ab91ab5b5b25683c1`, stand-in Claude. A run handed to a real
Set aside chat (`c9pjlkdlq`) reported the flag; its next worker (`caok1z8sc`) skipped browser and desktop; the page
showed the warning, read from a screenshot. Handed back to the ordinary chat (`cnt3700qz`), the flag and warning went
and the next worker (`c2v56hsmo`) had no skip line. Fixtures, overrides, the copy and its data folder were removed.

The originating check was not rerun.

### Noticed, not changed

`moveRun` in `plan-queue-tool-operations.ts` appears to let a Linear-marked session that no James "Sort out" press
limits move its own run to an ordinary chat (`aio-mcp plan-queue move`), after which that run's new sessions get Linear
tools and the browser. It refuses only queue sessions, press-limited callers and runs with nothing to move. Read from
the code; not tried at runtime.

## Round 2, 30 December 2026 (worker, resumed after the merge check)

Round 1 is committed as `0fb838c47`. The post-merge `npm run test:quiet` failed one test of 63,162:
`plan-queue-orphan-checkout.spec.ts`, "overlapping Discard: true".

Cause: from round 1. A run read now asks `instances` for the parent session. That spec hand-builds the coordinator's
`deps` without `instances`, so `getRunDto` threw, the announcer logged `reading 'getInstance'` and sent no
`state-changed`, and the test's overlapping Resume was never scheduled. Reproduced with the file alone (1 of 38 failed).

Fix: the spec's stand-in `deps` now has an empty `instances`. `instances` is required by
`PlanQueueCoordinatorDeps`, so no fallback was added to production code; no assertion changed.

Checks:

- The orphan-checkout, owner-notice and announce specs: 3 files, 52 tests passed (Windows PC).
- `npm run checks -- "npm run typecheck:spec" "npm run lint" "npm run check:ts-max-loc"`: passed (Windows PC).
- `npm run test:quiet`: 4,470 files, 63,144 tests passed, exit 0 (Windows PC, Mac-only tests on this Mac). An earlier
  attempt was cut off by the command time limit and is not counted.
