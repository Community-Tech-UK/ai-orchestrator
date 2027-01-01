# Plan: the Plan Queue settles clashes in generated files itself

## Status

Not built; closed on 17 December 2026. The clashes came from one part of `docs/generated/architecture-inventory.json`, the list of large files with their line counts, which nothing read. That list was removed on main ("Architecture inventory: drop the large-file line counts..."), so ordinary edits no longer change the file. The queue-side repair had failed three reviews and was cleared. Don't restart this unless clashes in generated files become common again.

## What happens

When bringing main into a job's branch clashes, `resolveSyncConflict` (`plan-queue-markdown-source.ts`) calls `resolveRegisterClash` (`plan-queue-doc-merge.ts`), which only acts when the live-test register is the one clashing file. A clash in a generated file goes back to a worker, followed by a full set of checks and a new review.

On 16 December 2026 that sent jobs `29592580` (twice), `54a0a4da` and `b6b714cd` back with nothing else wrong, because `docs/generated/architecture-inventory.json` records the register's line count and nearly every live check changes the register. While they were being redone, other jobs merged and the clash came back.

## Required behaviour

1. When every clashing file is a generated file or the live-test register, the queue settles the merge itself. The register keeps its present rules. Generated files are rebuilt with the repository's own generators, in the job's folder, after the other files are settled, then committed with the merge.
2. The list of generated files and generators comes from `scripts/generated-artifacts.json` through `plan-queue-generated-files.ts`. No second list, and nothing for a repository without that file.
3. If any other file clashes, or a generator fails, is missing its dependencies or times out, the merge is put back as Git left it and goes to a worker as it does now. A half-settled merge is never committed, and no conflict marker can reach a commit.
4. The result is checked the same way as any other merge of main: settling the clash doesn't skip a check or a review the job would otherwise get.

## Acceptance

- Tests that fail first, with real Git repositories: a clash in a generated file alone, with the register, with an ordinary source file, a generator that fails, and a repository without the list.
- Both places main is brought in are covered: before checking and before merging.
- The project's checks and full test suite pass.

## Not in scope

Changing what the inventory records, and resolving clashes in any hand-written file.


> Plan Queue parked work: `queue/2026-12-16-plan-queue-generate-fe8a6e` — 6 commit(s), reason: cancelled.
