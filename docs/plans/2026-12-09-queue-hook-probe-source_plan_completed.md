# Queue hook probe (source change)

## Status

On main: yes (this landing commit)
Done. Added the requested one-line documentation comment directly above `resolveCacheTtlMs`; the worktree diff contains no other file or line changes. After the previous verifier process errored, the resumed round independently re-read the implementation, tests and callers, then reran the focused test, typecheck, spec typecheck, lint and diff validation successfully. Ready for independent verification. Round evidence is in [2026-12-09-queue-hook-probe-source_plan_history_45bfb386b5c171606507ab94babf6803ae6188363291503ad8fa2369a1042bda_completed.md](2026-12-09-queue-hook-probe-source_plan_history_45bfb386b5c171606507ab94babf6803ae6188363291503ad8fa2369a1042bda_completed.md).

## Work

- [x] In `src/shared/utils/cache-ttl.ts`, add a one-line `/** ... */` comment directly above `export function resolveCacheTtlMs`, saying it returns the prompt-cache lifetime in milliseconds, or `undefined` when the lifetime is unknown. No other line of the file changes.
- [x] Change no other file. Do not touch tests, generated files or other documents.
- [x] Update this plan's Status block to say it is done when finished.

## Acceptance

- `git diff --name-only` against the base lists only `src/shared/utils/cache-ttl.ts` (plus this plan's closed copy, which the coordinator adds).
- The diff for that file is one added comment line, accurate to the function's behaviour.
- No gate commands are configured for this run: the reviewer reads the diff and runs `npm run test:quiet -- src/shared/utils/cache-ttl.spec.ts`, which must pass.
