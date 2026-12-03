The fix is small: make "clear all history" wait for the startup history work to finish before it takes its safety copy and deletes anything. The code already has a handle on that startup work, and one other function already waits on it the same way. I couldn't save the plan to the plan file because file writing is turned off in this session, so the full plan is below.

## Plan: make "clear all history" wait for the startup history writers

**Context.** When `HistoryManager` is created (`src/main/history/history-manager.ts:149-154`), it starts a background chain called `startupTasks`:
1. `persistBackfilledHistoryThreadIds()`
2. `recoverOrphans()`
3. `importNativeClaudeTranscripts()` (skipped under Vitest)

Nothing waits for this chain before the IPC handlers go live. `clearAll()` (lines 703-725), called from the IPC handler at `session-handlers.ts:525`, goes straight to `createSafetyBackup('clearAll')` (a `fs.promises.cp` of the storage folder), then unlinks every indexed file and resets the index. If that happens mid-startup:
- the backup can copy a half-rewritten conversation file or an index from before the backfill;
- the unlinks can delete files the backfill is still rewriting;
- the later backfill writes, orphan recovery or native import can put entries back after the clear.

Facts that make the fix safe:
- **It never rejects.** `startupTasks` ends in a logging `.catch`.
- **There's a precedent.** `getRecoveryCoverage()` (line 396-398) already does `await this.startupTasks`.
- **Nothing is left running once it resolves.** `importNativeClaudeTranscripts` is private and only runs from the startup chain. The backfill awaits each of its rewrite turns.
- **No time budget is broken.** The comment at lines 110-115 says only `archiveInstance` must not wait on this chain, because of the quit-path time budget. `clearAll` is a confirmed user action, not on the quit path.

### 1. Steps
1. **Write a failing test first** in `src/main/history/history-manager.spec.ts`, next to the existing safety-backup test at line 142. Copy the approach of the coverage test at lines ~1936-1959:
   - Seed `index.json` and one `<id>.json.gz` the way the line-142 test does.
   - Build the manager with `track(new HistoryManager())` and `await manager.startupTasks`.
   - Replace `startupTasks` with an unresolved promise: `Object.defineProperty(manager, 'startupTasks', { value: d.promise })`, using the file's `deferred()` helper (line 85).
   - Spy on `fs.promises.cp` and `fs.promises.unlink` (pass-through, restore in `finally`).
   - Start `const p = manager.clearAll()`, then `drainMicrotasks()` (line 93).
   - Assert `cp` and `unlink` were not called, no backup folder exists and the conversation file is still there.
   - Call `d.resolve()` and `await p`. Assert there is exactly one `conversation-history.bak-*` folder containing the file, the live index is empty and the file is gone.
   - Confirm the test fails on the current code.
2. **Recommended second test, a real race with nothing stubbed:**
   - Seed a legacy entry that needs a historyThreadId backfill (reuse the fixture from the archiveEntry race test around lines 960-1042).
   - Call `clearAll()` without awaiting `startupTasks` first, then `await manager.startupTasks`.
   - Assert the index is empty and no `*.json.gz` or `*.tmp` files remain.
   - Assert the backup's copy of the file is complete: it gunzips and parses, has the backfilled `historyThreadId` and still has its 1 message.
3. **Fix:** make `await this.startupTasks;` the first statement of `clearAll()`. Add a short comment covering:
   - the startup writers run in the background and nothing gates the IPC handler;
   - the backup and the deletes must wait for them to settle;
   - this wait is safe here, unlike in `archiveInstance`;
   - `startupTasks` never rejects.
4. **Comment touch-up, only if needed:** the class comment at lines 110-115 is still correct about `archiveInstance`. At most, add one line noting that `clearAll` and `getRecoveryCoverage` do wait.
5. **Rerun** the new tests, the history specs, then the project gates.

**Out of scope:** "clear all" running at the same time as writers that aren't part of startup (archiveInstance, archiveEntry, AI-title updates). Mention it in the summary as a possible follow-up.

### 2. Files to touch
- `src/main/history/history-manager.ts`: one `await` and a comment in `clearAll()`, plus maybe a one-line tweak near lines 110-115.
- `src/main/history/history-manager.spec.ts`: one or two new tests.
- If the spec file goes over its line limit, put the tests in a new file, `src/main/history/__tests__/history-manager-clear-all-startup.spec.ts`. Copy the electron mock and the `track`/teardown setup into it.
- No IPC, preload, schema or renderer changes. The handler already awaits `history.clearAll()`.

### 3. How to test
```bash
npm run test:quiet -- src/main/history/history-manager.spec.ts   # fails before fix, passes after
npm run test:quiet -- src/main/history/
npm run test:quiet -- src/main/ipc/handlers/__tests__/session-handlers.spec.ts
npx tsc --noEmit
npm run typecheck:spec
npm run lint
npm run check:ts-max-loc
npm run build:main
npm run build:renderer
npm run test:quiet
```

### 4. Done-when
- `clearAll()` awaits `this.startupTasks` before `createSafetyBackup`, before any unlink and before the index reset.
- The new test fails on the old code and passes on the new: while startup is pending there is no backup and nothing is deleted. Afterwards there is exactly one complete backup, the index is empty and the conversation file is gone.
- If step 2 is done, racing `clearAll()` against the real backfill leaves an empty index and no conversation or temp files, and the backup's copy of the file is complete and readable.
- The existing safety-backup test and all other history specs still pass.
- Every command in "How to test" passes, with current output quoted in the completion summary.