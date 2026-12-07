## Snapshot of 2026-11-09-session-switch-freezes_history_completed.md

# Session-switch freezes: evidence

Plan: [2026-11-09-session-switch-freezes_plan_completed.md](2026-11-09-session-switch-freezes_plan_completed.md)

## V3 timings on real data (9 Nov 2026, load average about 22)

Scripts and copies are in `_scratch/perf-freezes/` (disposable). The live files were only read: prompt history was copied first, and the RLM database was opened read-only.

| Measurement | Before (app.log, 6–9 Nov) | After |
|---|---|---|
| Storage health check, sync time | 1.5–28.2 s per call | database measure: median 0.02 ms, worst 2.8 ms (20 calls, live 8.4 GB database, read-only) |
| Content folder size (cleanup window only) | the same 2–4 s sync walk, on every health check | 4.6 s total, async; longest main-thread block 85 ms (2.17 GB, ~156k files) |
| Recording a prompt, sync time | up to 2.0 s | median 0.5 ms, worst 1.0 ms (50 calls) |
| Background save | n/a (every record wrote synchronously) | longest main-thread block 26 ms (13.3 MB written) |
| First-start cleanup, one time | n/a | 261 ms total, longest block 104 ms; 14,561 → 1,653 sessions, 795 → 240 projects, 81.9 → 13.3 MB; backup copy written |
| Startup load of the history file, one time | electron-store re-read it on every access | 226 ms for the 82 MB file; the 13 MB file after cleanup was not timed separately |
| Snapshot sent to the screen at startup | 2.4 s handler, ~80 MB | 2.7 ms, 13.2 MB |

Rerun after the first review's fixes, on a fresh copy: same figures within noise (record median 0.5 ms, worst 1.1 ms; background save longest block 29.5 ms; cleanup 14,561 → 1,653 sessions, 795 → 240 projects).

## Gates

- Round 1: `npm run checks` 7/7 passed; full suite 4 of 47,867 failed, all in `instance-detail-history-preview-restore.spec.ts`, caused by another session's uncommitted `typedByPerson` loop work (`loop.store.ts`), not this change.
- Independent review 1: FAIL (folder walk ENOENT race, trimming before backup, symlink lookup, clear dedupe, doc drift). All fixed.
- Round 2: `npm run checks` 7/7 passed; full suite 47,860 of 47,860 passed (Windows PC, 7m 18s).
- Independent review 2: PASS; low notes recorded in the plan's "Known limits".
