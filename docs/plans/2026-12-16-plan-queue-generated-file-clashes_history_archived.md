# History: generated-file clashes (round 1)

## Design decisions
- Generators read the git index (see memory: committed generated artifacts read the index), so the register is settled and everything staged before they run; conflicting generated files take main's side first only so the index holds no unmerged entry, then are rebuilt.
- The list comes from `loadGeneratedFiles(worktree, 'HEAD', 'MERGE_HEAD')`: only files listed on both branches count, generators are main's.
- Generators run inside the Git write queue (the caller of `resolveSyncConflict` holds it); worst case 3 x 2 minute limits.
- Restore uses `git checkout -m` (Git's resolve-undo record) for each clashing file, then `git checkout --` for files a generator changed; verified by tests that the merge is back to `UU` with markers and `MERGE_HEAD` kept.
- Call sites (`plan-queue-item-landing.ts` before landing, `plan-queue-start-verification.ts`, `plan-queue-check-groups.ts`, `plan-queue-resume-base.ts`) all call `syncItemWithBase` -> `resolveSyncConflict`; each treats `merged` identically (checkpoint, then checks owed). Their specs mock `syncItemWithBase`, so the real-Git proof is in `plan-queue-sync-clash.spec.ts`.

## Checks (all run on the Windows PC via the remote runner)
- `npm run test:quiet -- plan-queue-sync-clash.spec.ts`: 11 passed. With the wiring reverted to register-only, 3 of 11 failed (the three that expect a merge); with the restore step removed, 4 of 11 failed.
- Related specs (landing, doc-merge x3, generated-files, markdown-source, sync-clash): 7 files, 176 passed.
- `npm run checks -- typecheck, typecheck:spec, lint, check:ts-max-loc, build:main`: all passed.
- `generate:aliases`, `generate:ipc`, `generate:architecture`: no change to committed files.

# Round 2: verifier round 1 findings

1. Grouped landing skipped the post-merge check after a settled clash: `SyncResult` merged now carries `settledClash`, and `buildAndPromoteMeasured` drops the group's coverage when it is set. New real-Git test in `plan-queue-group-landing.spec.ts` (a pre-commit hook rebuilds the artifact on landing the first member); with the fix reverted it fails (no post-merge run), with it passes.
2. Markers in a file that merged cleanly: every present artifact (and the register) is scanned before staging, not only the clashing files.
3. Rollback: new untracked files are removed, rebuilt files are checked out from the index (an abort refuses them otherwise), then `git merge --abort` and the same merge again, so index and disk are as Git made them. The clashing files are no longer counted as "already dirty" (git diff lists unmerged paths), which had left the rebuilt copy in place.
4. Modify/delete: a file with no stage 3 (main deleted it) is removed with `git rm` and recreated by the generators; the final `add` covers only files that exist.
5. Empty generator list: the clash is sent to a worker, since nothing would rebuild the file.

## Checks (Windows PC remote runner)
- `plan-queue-sync-clash.spec.ts`: 17 passed. Related specs (landing, resume-base, check-groups, doc-merge, generated-files, planning-files-landing, group-landing, sync-clash): 10 files, 239 passed.
- `npm run checks` (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main, build:renderer): all passed.

# Round 3: verifier round 2 findings

1. Marker width: the marker check reads each file's `conflict-marker-size` (`git check-attr`, default 7) and flags a run of at least that width followed by a space or line end. Test uses a 40-wide marker via `.gitattributes`.
2. Staged changes to hand-written files: `git write-tree` is taken once the merge is settled; after the generators, both `git diff <tree>` and `git diff --cached <tree>` are compared against the generated-file list. Test: a generator that writes and `git add`s `source.ts`.
3. Job-side change to the list: before anything is touched, the merged list's blob must equal `MERGE_HEAD`'s, else the merge goes to a worker untouched. Test: only the job reorders the generators.
4. Generator removes an artifact: the final stage is `git add -A` over the files that exist plus the listed files still in the index but gone from disk. Test: the inventory generator deletes the file; HEAD has no inventory and the tree is clean.
5. Paths with spaces: `syncItemWithBase` takes conflicted paths from `git ls-files -u -z`, not quoted `status --porcelain`. Tests: a generated file with a space settles; a hand-written conflicted file with a space is reported by its real name.
6. Ignored output on rollback: ignored files are listed before the attempt (`--directory`, so a large ignored directory is one entry) and new ones removed on restore. Limit: a new file inside a directory that was already wholly ignored is not noticed. Test: generator writes an ignored file, a later generator fails.

## Checks (Windows PC remote runner)
- `plan-queue-sync-clash.spec.ts`: 24 passed. `plan-queue-group-landing.spec.ts` and `plan-queue-landing.spec.ts`: 99 passed.
- `npm run typecheck`, `typecheck:spec`, `check:ts-max-loc`, eslint on the three changed source files: clean.

Not fixed, outside this job: `unresolvedMergeFiles` (`plan-queue-git.ts`) and the squash conflict list (`plan-queue-squash.ts`) still read quoted `status --porcelain` paths.
