## Snapshot of 2026-12-06-dec-12-measure-first_history.md

# Measure first (December plan 12): round history

## Round 1 (queue worker, 8 December 2026)

Built all three steps in the worktree `queue/2026-12-06-dec-12-measure-firs-54d8f0`. Fixtures only; no real data was read.

### Evidence
- `npm run test:quiet -- scripts/__tests__/token-leak-count.spec.ts scripts/__tests__/rtk-trial-report.spec.ts scripts/__tests__/rtk-trial-report.unknown-cost.integration.spec.ts scripts/__tests__/rtk-trial-report.effort.integration.spec.ts`: 4 files, 130 tests passed (the three rtk report specs 88, existing tests unchanged plus the new settingAnswer cases; token-leak spec 42).
- `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer): all exit 0. The first run failed typecheck on three index-signature accesses in my own spec; fixed in the spec.
- `npm run audit:token-leaks -- repeat-reads` without `--since`: exit 1, one plain line, no stack.
- No generators needed: no IPC, alias or architecture-inventory input changed (`rtk-trial-report` is not in `docs/generated/architecture-inventory.json`).
- Not run: the full `npm run test:quiet` (a worker leaves the full suite to the verifier), and the real reports (they read James's data; they are the two live checks).

### Choices
- `settingAnswer(recommendation, verdicts, sessions)`: `sessions?.withHook > 0 && withoutHook > 0` is required, otherwise `no-data`, so a missing or malformed count is a failed read, never `wait`.
- The existing seeded fixtures are dated October, so a test run with no `--until` is a stopped trial (`inconclusive`, G2 passes, `sessions-only`). The `wait` text-and-JSON case pins `--until 2026-10-19`.
- Token-leak counter details the plan left open:
  - Time window: every entry keeps its own `w` (in-window) flag. Counts use only in-window entries; earlier reads, edits and shortenings still feed the cover state, so a repeat of a read made before `--since` is counted. Transcript files not modified since `--since` are skipped.
  - Version filter applies to `repeat-reads` only, to requests and Read calls. Edits and shortenings are honoured whatever their version (that can only lower the repeat count). A read with an error result, or no result, never covers a later read.
  - Shares are compared in whole numbers (`n * 100 >= d * percent`) so the 3% and 25% boundaries have no float noise. Warm peer window is inclusive at exactly 5 minutes before.
  - A first turn with `cacheRead` 0 and no input or write tokens is `unknown`, not a miss.
  - Printed labels are limited to short enum-like strings; anything else prints as `other` (attachment types, provider, kind). Versions print because the plan wants them.
  - `first-request` per-group "first turns" counts every non-skipped-provider first turn in the window before the warm-peer test.
- Two small clarifications written into the live-check file (check 1 and 2 text otherwise word for word): the coverage line says `read nothing`, and where to read the model-differs figures.

### Open for the verifier
- The last Step 3 box (full `npm run test:quiet`).
- Real-transcript assumptions the plan could not confirm (a `version` on every entry, the skill list as an `attachment` entry, the first Claude request being the real opening request) are printed by the tool for the live check; none is assumed in a verdict beyond what the plan states.

### Verification round 1
- Finding: `readCostRows` swallowed an unreadable cost `.jsonl` silently. Fix: `coverage.unreadable` counted and printed (`files that could not be read: N`); `first-request` turns `build-nothing` into `cannot-tell` when N > 0. New spec case (a directory named `broken.jsonl`). `token-leak-count.spec.ts` 43 pass; `npm run checks` all 7 pass.
