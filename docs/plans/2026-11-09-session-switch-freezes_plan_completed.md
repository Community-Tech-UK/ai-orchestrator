# Stop the app freezing when opening sessions and sending messages

## Status

- **State:** complete (9 Nov 2026). James approved the plan and all three recommended options (cleanup rule as B4, one-time backup, leave the double recording).
- **Done:** Part A and Part B, with as-built changes noted inline; V1–V3 passed (`npm run checks` and the full suite, 47,860 tests, on the Windows PC; timings in [the history file](2026-11-09-session-switch-freezes_history_completed.md)). Two independent reviews: the first failed on four code findings, all fixed; the second passed.
- **Deferred:** V4 and V5 need the rebuilt installed app; see [the livetest doc](2026-11-09-session-switch-freezes_livetest.md).
- **Not committed:** James has not asked for a commit.

## Why the app freezes

James sees the spinning beachball when clicking between sessions, coming back from settings and starting new sessions. The app's logs (`userData/logs/app.log*`, 6–9 Nov 2026) recorded 242 main-process freezes, about 23 minutes in total. All 43 "renderer heartbeat stalled" reports happened at the same moment as a main-process freeze, so the screen is waiting on the main process, not doing slow work itself.

| Cause | Freezes | Total | Worst |
|---|---|---|---|
| `rlm-storage:get-health` | 162 | ~1,318 s | 28.2 s |
| `prompt-history:record` | 35 matched (241 slow calls logged) | ~281 s | 2.0 s |
| Other (wake from sleep, overloaded machine) | 45 | ~150 s | 11.7 s |

`IpcHandlerTiming` measures only the synchronous part of a handler (`src/main/ipc/ipc-handler-timing*`), so these are real main-thread blocks.

### Cause 1: the storage health check walks 156,000 files

- `RlmStorageMaintenanceService.getHealth()` (`src/main/rlm/rlm-storage-maintenance.ts:109`) calls `RlmMaintenanceDatabaseAdapter.measure()` (`src/main/rlm/rlm-storage-maintenance-database.ts:30`), which calls `getDirectorySize()` (`src/main/persistence/rlm/rlm-content.ts:152`): a recursive `readdirSync` + `statSync` over `userData/rlm/content`.
- On James's machine that folder holds ~156,000 files (2.3 GB). The same walk took 2.1–3.7 s on 9 Nov with the load average around 35.
- The trigger: `<app-rlm-storage-maintenance>` is inside `<app-loop-control>`, which sits on every session page (`instance-detail.component.html:190`) and chat page (`chat-detail.component.html:167`). Its `refreshOnLoopChange` effect (`rlm-storage-maintenance.component.ts:217`) calls `refreshHealth()` when the page appears and on every loop status or step change.
- The result is not used: the banner reads only `level` and `databaseSizeBytes`. `externalContentSizeBytes` from the health check is never shown; the cleanup dialog shows the preview's own value instead (`rlm-storage-maintenance.component.ts:66`). The database is 7.8 GB, under the 10 GiB warning level, so right now the check decides to show nothing.

### Cause 2: every message rewrites an 82 MB history file several times

- `prompt-history.json` is 82 MB: 14,552 session records (11,232 hold a single opening instruction, mostly sessions the app started itself) plus a 21.6 MB `byProject` copy covering 795 folders, 741 of them queue worktrees and 728 of them no longer on disk.
- The file is read through electron-store (`conf` 15.1). Its `store` getter does `readFileSync` + `JSON.parse` on every access (`node_modules/conf/dist/source/index.js:208`), and `set` reads it again before an atomic sync write. `PromptHistoryService.record()` (`src/main/prompt-history/prompt-history-service.ts:140`) does one `get` and one `setMany`, so each call does about three full parses and one full write.
- `record()` also rebuilds every project list from all 25,406 entries, calling `normalizeProjectMemoryKey()`, which does a `realpathSync` on each entry.
- A typed message is recorded twice: once from the composer over IPC (`input-panel.component.ts:1965` → `PromptHistoryStore.record`) and once in `InstanceManager.sendInput` (`instance-manager.ts:1631`). A new session's opening instruction is recorded in `instance-lifecycle.ts:1388`.
- Nothing ever removes records: `pruneOnStart()` only removes duplicate entries.
- The screen gets the whole file at startup (`prompt-history:get-snapshot`, up to 2.4 s), and `PromptHistoryStore.rebuildProjectAliases()` rebuilds every project list from every session on each send.

## Goals

1. Opening a session or chat page, or returning from settings, does no file-system walk on the main thread.
2. Recording a prompt does no full-file read, parse or write on the main thread.
3. The message-history file stops growing without limit, and project recall still works for real projects.
4. No change to what James sees, apart from the freezes stopping.

## Out of scope

- The other ~150 s of freezes (waking from sleep, machine overload). They have no single cause; V5 re-measures them afterwards.
- `session.save` slow-operation reports (up to 25 s). That time is async file-sync wall time, not a main-thread block, and no freeze matched it.
- `rlm-backup.ts:58` also uses `getDirectorySize()`, but only during a cleanup run the user started, which already shows progress.
- Moving prompt history into SQLite.

## Part A: storage health check

A1. Split the measurement port in `RlmMaintenanceDatabasePort`:
- `measureDatabase(): { databaseSizeBytes; reclaimableDatabaseBytes }`: synchronous, three pragmas plus two `statSync` calls; well under 1 ms.
- `measureExternalContent(): Promise<number>`: an async folder walk.

Delete `measure()` and update every caller (no compatibility shim).

A2. `getHealth()` uses `measureDatabase()` only. Remove `externalContentSizeBytes` from `RlmStorageHealth` (`src/shared/types/rlm-maintenance.types.ts:23`). It is an IPC type shared by main, preload and renderer in one build, and nothing reads the field.

A3. `preview()` becomes `async` and awaits `measureExternalContent()`; `RlmMaintenancePreview` keeps `externalContentSizeBytes` because the dialog shows it. `run()` uses the async content measure for its before/after numbers. The IPC handler is already async; `RlmStorageMaintenanceStore.openPreview()` already awaits it.

A4. Add an async `getDirectorySizeAsync(dirPath)` (a file or folder deleted while it runs counts as 0, since RLM section deletes can interleave with an async walk; a missing root still rejects) beside `getDirectorySize` in `rlm-content.ts`: `fs.promises.readdir({ withFileTypes: true })` per folder, `fs.promises.stat` in batches of 64 so the main thread is never held for long. As built, the adapter keeps today's behaviour of measuring an unreadable or missing folder as 0 (the old `directorySize()` wrapper did the same). Making the error visible would also fail a cleanup run after its pruning had already succeeded, which is out of scope here.

A5. No renderer change is needed beyond the type: health becomes cheap, so refreshing on page mount and loop change is fine.

Tests: update `rlm-storage-maintenance.spec.ts`, `rlm-storage-maintenance-database.spec.ts`, `rlm-storage-maintenance.integration.spec.ts`, `rlm-storage-maintenance.backups.spec.ts`, `rlm-storage-maintenance.store.spec.ts`, `rlm-storage-maintenance.component.spec.ts` and `src/preload/__tests__/rlm-storage-maintenance-domain.spec.ts` for the new port and type. Add:
- a database-adapter test that `measureDatabase()` never reads the content folder (spy on `fs.readdirSync`/`statSync`, or point the content folder at a path that throws on read);
- a test that `getDirectorySizeAsync` sums nested folders and treats a missing root as 0.

## Part B: message history

B1. **In-memory store with background saves.** Replace `createPromptHistoryElectronStore()` in `src/main/prompt-history/prompt-history-store.ts` with a small JSON file backend:
- Load `userData/prompt-history.json` once at construction (one sync read at startup, as today).
- Serve `get` from memory.
- `set`/`setMany` update memory and schedule a save: a 1 s debounce, then `JSON.stringify` + async atomic write (temp file, fsync, rename), with at most one write in flight; changes made during a write trigger one more.
- `flush(): Promise<void>` for shutdown, registered with `registerCleanup` (`src/main/util/cleanup-registry.ts`).
- Same file name, same `PromptHistoryStoreV1` shape, no indentation in the output.
- A missing file starts empty, as today. A file that fails to parse is renamed to `prompt-history.corrupt-<timestamp>.json` and the store starts empty, with a logged warning. Today electron-store throws on a bad file; starting empty but keeping the bad file is the closest safe behaviour.

The `PromptHistoryStoreBackend` interface stays, plus `flush()`; tests keep injecting fakes.

B2. **Project lists updated in place.** `record()` merges the new entry into its one project list (newest first, deduped by text, capped at `PROMPT_HISTORY_MAX`), computing `normalizeProjectMemoryKey()` once per call. `clearForInstance()` removes that session's entry ids from its project lists, then takes back matching prompts from the sessions that remain, because lists are deduped by text and a removed entry can stand for the same prompt elsewhere. `buildProjectAliases()` is deleted. `byProject` becomes stored data rather than something derived from `byInstance`, so pruning sessions (B4) does not lose project recall.

B3. **The screen stops rebuilding all project lists.** `PromptHistoryDelta` gains `projectAliases?: PromptHistoryProjectAlias[]`: every list the change touched, under main's normalised key, with an empty list meaning "removed". A list rather than one alias, because clearing a session can touch several projects. `PromptHistoryDeltaPayloadSchema` gains the field too, so the main-to-renderer event validation (which checks the payload, then forwards the original) describes the real shape. `PromptHistoryStore.applyDelta()` stores the lists instead of calling `rebuildProjectAliases()`. `insertLocal()` merges the optimistic entry into its one project list. `clearForInstance()` removes that session's entry ids from project lists. `rebuildProjectAliases()` is deleted. `getEntriesForProject()` looks up the trimmed path, `normalizeCrossPlatformPath(path)` (`src/shared/utils/cross-platform-path.ts`), and, through a computed index of the folder path each entry was recorded with, the realpath key main stored it under. A session in a folder reached through a symlink still finds its project's prompts (the old renderer rebuild keyed lists by recorded path; the review found that case regressed and it is covered by a store spec).

B4. **Cleanup rule**, run by `pruneOnStart()` and again whenever the session count passes the cap:
- Recording only trims sessions once the startup cleanup has finished, so nothing is removed before the backup copy exists.
- Keep a session record if it is one of the 200 most recently updated, or it holds 2+ prompts and was updated in the last 90 days. Hard cap: 2,000 records, newest first.
- Keep a project list if its newest entry is under 90 days old and either its folder still exists or its newest entry is under 7 days old. That keeps recent work on other computers whose paths don't exist on this Mac, and drops finished queue worktrees. The startup existence check uses async `fs.promises.access`, so it doesn't block.
- Log before/after session and project counts once.
- On James's file this keeps ~1,650 sessions and ~240 projects: about 13 MB, with `JSON.stringify` taking ~40 ms (measured 9 Nov at load ~35; today's full stringify is ~210 ms, and each record also does three parses).
- Before the first cleanup that removes anything, copy the current file once to `prompt-history.before-cleanup.json`. Cleanup cannot be undone otherwise; the copy is written once and never overwritten.

B4a. **Fallback project lookup (added while building).** `getForProject()` falls back to scanning every session when a project has no list yet, and it ran `normalizeProjectMemoryKey()` (a `realpath`) on every entry. It now resolves each distinct path once per call.

B5. **Recorded twice:** the double recording (composer IPC + `sendInput`) stays. After B1–B3 the second call costs microseconds and is deduped by text. Removing either path risks missing prompts from mobile, channel or retry routes. Noted, not changed (D5).

Tests: update `src/main/prompt-history/__tests__/prompt-history-service.spec.ts`, and add:
- backend: load once (spy confirms `get` does no file read); debounced write coalesces several `set`s into one write; `flush()` writes pending changes; a corrupt file is renamed aside and the store starts empty; written output round-trips through `JSON.parse` as `PromptHistoryStoreV1`;
- service: `record()` updates only its project list; `clearForInstance()` removes entries from project lists; the B4 rule keeps and drops the right sessions and projects (fixed clock, temp folders for "exists");
- renderer store spec: a delta with `projectAlias` replaces that list without touching others; project lookup finds an entry under the normalised key.

Also check `webhook-suggestion-service.ts` (reads all sessions' prompts), `project-memory-brief.ts` (`getForProject`) and `global-pause-runtime.ts` (`getForInstance`). All keep working against memory; their specs must stay green.

## Decisions

- D1. Health no longer measures the content folder at all, rather than caching it. Nothing uses the number, and a cache would still freeze on its first fill.
- D2. Async walk for the dialog rather than a worker thread: 156k `stat` calls on the libuv pool keep the main thread free, and this needs no new worker plumbing.
- D3. Keep the JSON file and its format rather than moving to SQLite: smallest change that removes the cost, and older builds can still read the file.
- D4. Drop electron-store for this one file only. Its read-on-every-access design is the cost. Other electron-store users are small files and out of scope.
- D5. Leave the double recording (B5).
- D6. Cleanup thresholds as in B4. Single-entry records are mostly app-started sessions; `initialPromptOrigin` can't be used to filter them because the normal new-session path doesn't set it.
- D7. One-time backup copy before the first cleanup (B4), because removing history cannot be undone.

## Known limits (from the second review, not fixed)

- The one-time backup protects the history as it was before the first cleanup (D7). Later trimming at the 2,000-session ceiling is the approved rule working as intended and takes no further copy.
- If the rule ever keeps exactly 2,000 sessions, each new session re-runs the session cleanup over all of them. It is bounded and costs milliseconds at today's sizes; James's data keeps about 1,650 sessions.

## What could break

- Prompt recall (up-arrow and history search) for the current session or project. Covered by the service and renderer store specs and the V4 check.
- History lost on a crash: up to ~1 s of prompts not yet saved. Clean quits flush. Accepted.
- Cleanup removing history James wanted: the B4 rule keeps every multi-prompt session from the last 90 days, and the backup copy (D7) allows recovery.
- Cleanup dialog: `preview()` is now async. Covered by the store and component specs and V4.

## Verification

- V1. Focused specs while working: `npm run test:quiet -- src/main/rlm/rlm-storage-maintenance` and `src/main/prompt-history`, and the renderer store/component specs above.
- V2. Gates: `npm run checks` and `npm run test:quiet`.
- V3. Timing on real data (copies in `_scratch/`, never the live files):
  - the health measure, read-only against the live RLM database (too large to copy): must not touch the content folder and must take <10 ms;
  - `PromptHistoryService.record()` against a copy of today's 82 MB file: first-run cleanup result logged, then each `record()` <5 ms of synchronous time and each background save <60 ms of synchronous time.
- V4 and V5 (app checks and a day of real use) moved to [2026-11-09-session-switch-freezes_livetest.md](2026-11-09-session-switch-freezes_livetest.md): the dev app needs a visible window on James's Mac, and the checks need his real data.
