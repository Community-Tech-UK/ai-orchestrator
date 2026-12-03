I couldn't save this to the plan file because file writing is turned off in this session, so the full plan is below. One assumption needs your OK first: the task didn't say how to tell whether an earlier archive came from the "same" run. I've defined it as the earlier history entry's original instance id matching either the instance being archived or the instance it was revived from. That keeps the existing tests that expect a replacement passing. To make it work, crash recovery has to start recording which instance it revived; document-review revival already records this.

## Context
`HistoryManager.archiveInstance` (`src/main/history/history-manager.ts:165-373`) builds its message list only from the live instance (`getCompleteArchiveMessages`, :471). It then overwrites `<entryId>.json.gz` for the thread (:327-336).

A revived instance (crash recovery or document-review revival, in `src/main/instance/lifecycle/continuity-revival.ts`) gets a new runtime id, and its buffer can be trimmed:
- document-review revival keeps only 100 messages;
- compaction (`trimBufferRetainingPrompts`) writes nothing to output storage.

When that instance is archived, the trimmed list replaces the fuller archive.

**What counts as the same runtime generation:** the earlier index entry's `originalInstanceId` is either `instance.id` or the revival source id. Any other earlier archive (for example `originalInstanceId: 'prior-generation'` in `history-manager-archive-coverage-integrity.spec.ts`) is replaced outright, as it is today.

## 1. Steps
1. **Record the revival source on crash recovery.** In `reviveCrashRecovery` (`continuity-revival.ts:309-312`), add `sourceInstanceId: request.sourceInstanceId` to `metadata`, matching what `reviveDocReview` already does at :385.

2. **Export the tool-call id helpers.** In `src/main/session/continuity-message-projection.ts`, export `metadataString`, `TOOL_CALL_ID_KEYS` and `TOOL_RESULT_FOR_KEYS` (lines 5 and 64-65). This lets the merge reuse them instead of copying them.

3. **Add a new module, `src/main/history/archive-message-merge.ts`,** containing a pure function `mergeArchivedMessages(previous, current): OutputMessage[]`:
   - **Same id in both:** drop the old copy, so the newer transcript wins.
   - **Fingerprint for the rest:** `type`, exact `timestamp`, `content`, the tool call id (for `tool_use`) and the "result for" id (for `tool_result`). A hibernate/wake round trip renumbers ids but keeps timestamp and content (see `src/shared/utils/prompt-retention.ts:28-39`).
   - **Counting renumbered copies:**
     - Count fingerprints only over current messages whose id did not match an old id. This stops an id-matched message from also cancelling a separate copy.
     - Walk the remaining old messages. If a message's fingerprint count is above zero, decrement it and drop the message as a duplicate. Otherwise keep it as old-only.
   - **Parallel tool calls:** because matching is by count rather than by set, and the call id is part of the fingerprint, calls that share a timestamp are never collapsed.
   - **Output order:** merge the old-only survivors into `current` by timestamp, survivor first when timestamps tie. Never reorder `current` within itself.

4. **Wire it into `archiveInstance`** after `decision.shouldArchive` passes and before `userMessages` (:209):
   - **New private helper:** add `loadSameGenerationArchiveMessages(instance, previousEntries, threadKey)`.
   - **Lineage ids:** `instance.id`, plus `metadata.sourceInstanceId` when `metadata.continuityRevival === true`.
   - **Loading:** for each previous entry in that lineage, use the existing `loadPersistedConversationForCoverage` (:441). It already returns null for a missing or corrupt file.
   - **When to skip an entry and log a warning** (with ids redacted via `redactArchiveIdentifier`):
     - the load returned null;
     - the persisted `historyThreadId` is not `threadKey`;
     - the persisted provider is set and differs from `instance.provider`;
     - `messages` is not an array.
   - **Never fail the archive:** wrap the helper call so any error becomes `[]`.
   - **Use the merged list everywhere after this point:** `messageCount`, previews, `inferUnresolvedNativeResumeFailure`, `resolveArchivedSessionId`, snippets and the saved data. The coverage decision stays on the live messages.
   - **Other generations:** entries outside the lineage are left alone, so they are overwritten or deleted as now.
   - **Logging:** add `mergedFromPreviousArchive: <count>` to the existing "Archived instance" log.

5. Add one line about the merge to the header comment at :7-9.

## 2. Files to touch
- `src/main/history/archive-message-merge.ts` (new)
- `src/main/history/archive-message-merge.spec.ts` (new)
- `src/main/history/history-manager.ts`
- `src/main/history/history-manager.spec.ts` (new cases)
- `src/main/session/continuity-message-projection.ts` (exports only)
- `src/main/instance/lifecycle/continuity-revival.ts` (one metadata field)
- `src/main/instance/lifecycle/continuity-revival.spec.ts` (assert `sourceInstanceId`; update an exact metadata `toEqual` if one breaks, since the behaviour legitimately changed)

## 3. How to test
**Unit tests (`archive-message-merge.spec.ts`):**
- An old-only message in the middle survives, in order.
- On the same id, the current content wins.
- A renumbered copy appears only once.
- An id match doesn't also cancel a separate renumbered copy.
- Two `tool_use` messages with the same timestamp and different `metadata.id`, plus their results, all survive.
- Two identical old copies with no call id against one new copy gives two.
- An empty old list returns the current list unchanged.

**Integration tests (`history-manager.spec.ts`, using the existing `makeInstance`/`message` helpers):**
1. Archive A with m1–m6. Then archive revived B (same thread, `metadata: { continuityRevival: true, sourceInstanceId: 'A' }`) holding m5–m7. Expect m1–m7 in order, `messageCount` 7, and a single `.json.gz` file.
2. Same as test 1, but B also carries m3 under a new id with the same timestamp and content. Expect no duplicate and the right count.
3. B has an old message's id with changed content. Expect B's content.
4. Parallel tool-call pairs that share a timestamp and exist only in the old archive. Expect all four kept.
5. Delete the old archive file, or fill it with junk, before archiving B. Expect no error and B's messages only.
6. B has no lineage, or a `sourceInstanceId` pointing at another id. Expect B's messages only (replaced outright).

**Existing tests that must stay green unchanged:**
- `history-manager-archive-coverage-integrity.spec.ts`
- the "upserts history by stable thread identity…" test
- the fork/superseded cases in `history-manager.spec.ts`

**Commands:**
```bash
npm run test:quiet -- src/main/history/archive-message-merge.spec.ts src/main/history/history-manager.spec.ts src/main/history/history-manager-archive-coverage-integrity.spec.ts src/main/instance/lifecycle/continuity-revival.spec.ts src/main/history/archive-recoverable-sessions.spec.ts
npx tsc --noEmit
npm run typecheck:spec
npm run lint
npm run check:ts-max-loc
npm run build:main
npm run build:renderer
npm run test:quiet
```
If `check:ts-max-loc` flags `history-manager.ts`, move the loader helper into the new module and pass the load function in.

## 4. Done-when
- Re-archiving a revived instance keeps every message that exists only in the old archive, in time order, and the newer copy wins on matching ids.
- Renumbered duplicates appear once, and `entry.messageCount` equals the merged length.
- Tool calls that share a timestamp but have different call ids are all kept.
- A missing, empty, corrupt or mismatched earlier archive file doesn't block archiving; the live messages are saved.
- An earlier archive from a different runtime generation is replaced outright, as before.
- Crash-recovery replacements carry `metadata.sourceInstanceId`.
- Every command above passes. Existing history and revival specs pass unmodified, apart from the continuity-revival metadata expectation.