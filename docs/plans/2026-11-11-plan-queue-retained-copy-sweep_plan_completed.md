# Plan: Plan Queue clears its old hidden copies of plans

On main: no.

## Status

Completed 12 Nov 2026 in the main checkout (not committed); live checks deferred to the livetest document below. Split out of step 6.4 of
[2026-11-05-plan-queue-reliability_plan.md](/Users/suas/work/orchestrat0r/ai-orchestrator/docs/plans/2026-11-05-plan-queue-reliability_plan.md),
which now points here for this part. The rest of 6.4 stays there: closing the documents that have both an active and a
completed copy, and keeping the last stop reason.
Decision 1 answered by James on 12 Nov: let the sweep delete the old drafts; no copy is kept first.
Done: steps 1 to 5, the tests below, `npm run checks` and the full `npm run test:quiet` (all passed again after the
review fixes, 12 Nov). Changes from
the plan as written: no `source_kind` filter (the only kind is `markdown`); the folders also include each plan's linked-spec
folder (an independent review found closed specs' copies in `docs/specs`); a copy already removed by another app is not
logged as a failure. Corrected numbers are in "Numbers" below. Two independent reviews: the first found the specs
folder gap, the second passed. Live checks: [the livetest document](2026-11-11-plan-queue-retained-copy-sweep_plan_livetest.md).

## In plain English

Every time the Plan Queue edits a plan, it trims it, adds a note, updates its "On main" line or closes it. Before it does,
it moves the old version aside to a hidden file next to the plan, for example `.my_plan.md.aio-retained-<random id>`.
This is on purpose. If an editor was still saving into the old file at that moment, its save goes into the hidden
copy and isn't lost. But nothing ever deletes these copies, so they pile up at about 30 a day.

On 12 November there were 209 in this project's plans folder and about 110 in the Community Tech project. Both
projects now hide them from Git, so they no longer clutter the changes list. They still use disk space, they still show
in file browsers and editors, and any new project the queue works in will show them as new files.

This plan adds an hourly tidy-up to the queue. It deletes any hidden copy that was set aside more than 7 days ago and
hasn't been written to since. By then no editor can still be saving into it. It only touches folders that hold
documents the queue has worked on, and only files whose names match the queue's own pattern exactly.

## Decision for James

1. **The sweep deletes the old drafts.** For most copies, the copy is the only record of an earlier draft of a plan that
   was never committed. The current plans hold what was agreed, and the tidy-up can't tell a draft you might want from
   one you don't. (The question first said about 169 here were already over a week old. That was measured by modified
   time, which is wrong for these files; see "Numbers". By the right measure only about 6 were, and the rest reach a
   week over the following days.)
   **James, 12 Nov: let it delete them.** No copy is kept first.

Settled already, stated as assumptions:

- **7 days.** This comes from step 6.4, which you approved on 5 November.
- **Failed edits are treated the same as successful ones.** When an edit stops partway, Harness's message names the
  hidden copy, and that message is saved with the job. A week is long enough to act on it.
- **No changes to other projects' ignore files.** Both projects in use already ignore these copies. A new project shows
  at most a week's worth.

## How it works (for the implementing agent)

### What creates the files

- `changeDocumentFile` in `src/main/plan-queue/plan-queue-document-mutation.ts` renames the active document to
  `.<name>.aio-retained-<uuid>` and keeps it. If publishing fails partway, it also leaves
  `.<name>.aio-prepared-<uuid>` for recovery.
- Callers: `plan-queue-doc-close.ts` (retiring sources at :347, adding the parked note at :498, removing the parked note
  at :515), `plan-queue-document-status.ts:111` (the "On main" line) and `plan-queue-plan-diet.ts:292-293` (the plan
  and its `_history.md`). They edit root documents beside the queued document, so their copies sit in the folder of some
  `plan_queue_items.document_path`, or beside a history file in that same folder. The exception: closing a plan also
  retires its linked spec, which can be in the sibling `../specs` folder (`linkedSpecPaths` in
  `plan-queue-document-review.ts`), so that copy sits there.
- No code reads a copy back. The only references are the error messages that name the path.

### Age must come from ctime, not mtime

A rename keeps the file's modified time and creation time and only updates its change time. This was checked on this Mac
on 11 Nov: a file with a modified time of 1 Jan 2026 still showed 1 Jan as both modified and created after `mv`, and
showed the moment of the move as its change time. A late write into the copy also updates the change time. So "set
aside more than 7 days ago and not written since" means `ctimeMs < now - 7 days`. Using `mtimeMs` would delete a copy of a
long-unedited plan minutes after it was set aside, while an editor could still be writing into it.

### Steps

1. **Name pattern in one place.** In `plan-queue-document-mutation.ts`, export the two infixes, or one
   `isPlanQueueRecoveryCopyName(name)` that matches exactly `^\..+\.aio-(retained|prepared)-<uuid v4>$`. Build the
   names in `changeDocumentFile` from the same constants. Rewrite the header comment "never ... auto-deleted" to
   say they are removed after 7 days by the sweep in step 2.
2. **The sweep.** New file `src/main/plan-queue/plan-queue-recovery-copies.ts`, shaped like `PlanQueueDiscardedRefs` in
   `plan-queue-discard.ts:121-176`:
   - `RECOVERY_COPY_KEPT_MS = 7 days` and an hourly `sweepDue(folders: () => readonly string[], now = Date.now())` that
     starts an async `sweep()` and logs a warning if it fails.
   - `sweep(folders, now)`: for each folder, `readdir` (skip it if missing or unreadable). For each entry whose name
     matches step 1, `lstat` it, and `unlink` only when it is a regular file (not a symlink or folder) with
     `ctimeMs < now - RECOVERY_COPY_KEPT_MS`. A failure on one file is logged and the sweep moves on.
   - Log one info line per folder that removed anything: the folder and the count. Log nothing when there was nothing to
     remove. That log line is the record of who deleted the copies.
   - No item lock or git queue is needed. `changeDocumentFile` is synchronous in this process, and a 7-day-old copy is not
     part of any edit in progress.
3. **Folders to sweep.** `PlanQueueStore.listDocumentFolders()` returns the folders of
   `SELECT DISTINCT document_path FROM plan_queue_items` and of each document's `linkedSpecPaths`, de-duplicated. Every
   item counts, including ended runs and landed or skipped jobs, because copies outlive their job. No `source_kind`
   filter: `PlanQueueSourceKindSchema` allows only `markdown`.
4. **Wiring.** Construct the sweep in `PlanQueueItemFlow` beside `discardedRefs` (`plan-queue-item-flow.ts:109,124`). Add
   it to the pump's `flow` type (`plan-queue-pump.ts:20`). Call `flow.recoveryCopies.sweepDue(() => store.listDocumentFolders())`
   next to `discardedRefs.sweepDue` in `plan-queue-pump.ts`. The pump timer runs whether or not a run is active, so the
   sweep runs even when the queue is idle. Add the new field to the five spec mocks that build `flow`
   (`rg -l "discardedRefs: \{" src/main`).
5. **Documents.** Change the line in
   [2026-11-08-plan-queue-jobs-on-other-computers_spec_planned.md](/Users/suas/work/orchestrat0r/ai-orchestrator/docs/specs/2026-11-08-plan-queue-jobs-on-other-computers_spec_planned.md)
   that says Harness "keeps it for good". It should say the copies are removed after 7 days, and that tidying them is no
   longer an open question.

### Tests

- `plan-queue-recovery-copies.spec.ts`, using a real temporary folder. Copy ages are set with the `now` argument
  (now + 8 days, now + 6 days), because ctime can't be set directly. Cases:
  - Old copies of both kinds are removed. Young copies are kept.
  - Kept untouched: a real plan, `x.aio-retained-<uuid>` without the leading dot, a name with a non-UUID suffix, a folder
    with a matching name, and a symlink with a matching name whose target survives.
  - A missing folder is skipped. One file failing to unlink doesn't stop the others.
  - `sweepDue` runs at most once an hour.
- Store spec: `listDocumentFolders` returns each folder once, across ended runs and finished jobs, plus a plan's
  sibling `specs` folder.
- Pump spec: the sweep is called on a pump pass and not while shutting down, the same as `discardedRefs`.
- Existing `plan-queue-document-mutation`, `doc-close`, `document-concurrency` and `plan-diet` specs must still pass
  unchanged, which proves the names didn't change.

### Checks

Focused: `npm run test:quiet -- src/main/plan-queue/plan-queue-recovery-copies.spec.ts` plus the specs above. Then
`npm run checks` and `npm run test:quiet`.

Live checks, which need the rebuilt app: [2026-11-11-plan-queue-retained-copy-sweep_plan_livetest.md](2026-11-11-plan-queue-retained-copy-sweep_plan_livetest.md).

### Numbers (12 Nov, corrected)

- The live database had 2,695 items and 899 document paths. With linked-spec folders that is 461 folders to read each
  hour, a `readdir` each.
- By change time, the copies in `docs/plans` date from 4 Nov onwards, about 30 a day. Only about 6 were over a week old,
  so the first sweep removes few and the rest go as they reach a week.

### Risks

- **Deleting something wanted.** The name pattern is exact, the sweep only looks at folders the queue has written to, and
  it never follows links. The 7-day limit on the change time is the safety margin for a late save.
- **Overlap with the jobs-on-other-computers work.** That branch, not yet landed, also edits `plan-queue-item-flow.ts`
  and copies documents back. If its copy-back writes documents outside the queued document's folder or its spec folders,
  their copies won't be swept; check that when it lands.
- **Drives without a separate change time** (for example exFAT) may report change time as modified time, so a copy of a
  long-unedited plan could go within the hour. Queue documents live on the Mac's APFS disk.
