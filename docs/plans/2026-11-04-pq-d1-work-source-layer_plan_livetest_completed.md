# Work-source layer (Phase 6): live check

Status: all four checks passed on 12 November 2026 and were re-run on 16 December 2026 against current code (evidence runs at the end of this file); no defect found. On 21 December 2026 James accepted the rebuilt before-and-after as enough for check 1, so nothing is waiting for him. The code, tests and gates are recorded in
[the implementation plan](2026-11-04-pq-d1-work-source-layer_plan_completed.md) (steps 6.1 to 6.5 of the
[programme plan](2026-11-03-plan-queue-autonomy-and-linear_plan.md)).

Prerequisites: rebuild and restart Harness from the branch that holds Phase 6, so the running app has migration 044
(`source_kind` and `sort_key`), the work-source layer, the `workspace` argument of `plan_queue_start` and the new
"Folders a session may start a run in" panel on the Plan Queue page. Restarting interrupts live sessions, so do it
when none matter. The first check uses the real installed app (it is the one whose database gets the migration); the
others can use the dev app (`npm run dev` with its own user-data folder) and a scratch repository. Browser work is not
needed.

Remediation flow: before running a campaign, read [the campaign runbook](livetest-campaign-runbook.md). A reproduced
defect needs a new LT-NNN index row and full entry in [the remediation register](livetest-remediation-register.md),
plus its matching implementation-status section in an active remediation plan. Keep per-check evidence here.
Rename this file `_livetest_completed.md` only after every check passes.

## Why this cannot run now

The migration runs when the installed app starts, on James's real database. The worker that wrote this code ran in a
sandboxed session that could not rebuild or restart Harness, and restarting it would interrupt live sessions. The
migration itself was tested on a read-only copy of the real database (see the plan's as-built notes); what is left is
seeing it happen in the running app. The folder-list panel is covered by unit tests and a successful renderer build,
but only a running app shows the real page and a real session's `plan_queue_start` call.

## Checks

1. **Migration 044 applies to the live queue database on restart**
   Steps: note the numbers on the Plan Queue page (runs, and the items in a finished run, in order). Rebuild and
   restart Harness from the Phase 6 branch. Reopen the Plan Queue page. Then read the database without changing it:
   `sqlite3 -readonly "$HOME/Library/Application Support/harness/loop-mode/loop-mode.db" "select version, name from loop_migrations where version = 44; select count(*) from plan_queue_items where source_kind != 'markdown' or sort_key != ''; select count(*) from plan_queue_items;"`
   Expected: one row, `44|044_plan_queue_item_source_sort`; the second count is 0; the third count is the number of
   jobs the page showed (2,388 when this was written, plus any newer). The page lists the same runs and jobs, in the
   same order, as before the restart.
   Superseded on 21 December 2026: James accepted the rebuilt before-and-after in place of a screen record of the
   installed app's page from before and after the restart, which no longer exists. See the 21 December evidence run.
   > Passed (16 December 2026): real before-and-after on a pre-migration copy of the live queue database; see the 16 December evidence run. James accepted this as enough to close the check on 21 December 2026.
2. **A session starts a run in another folder only when James has listed it**
   Steps: in a session whose folder is not the scratch repository, call `plan_queue_start` with `kind: "plans"` and
   `workspace` set to the scratch repository's top folder (full path). Then, on the Plan Queue page, open the Setup tab,
   add that folder under "Folders a session may start a run in", and press Save. Call `plan_queue_start` again with the
   same `workspace`.
   Expected: the first call is refused with a sentence saying the folder is not on James's Plan Queue folder list and
   that only James can add one, on the Plan Queue page; no run starts. After saving, the second call starts a run
   whose folder is the scratch repository. Naming a folder inside the project (not its top folder) is refused with a
   sentence naming the project's top folder.
   > Passed (16 December 2026): re-run on current code in a dev app on the test Mac; see the 16 December evidence run.
3. **The folder list can be changed only on the Plan Queue page**
   Steps: from a session's shell, run `$AIO_MCP settings set planQueueFolders '["/tmp"]'`, and call the `set_setting`
   tool with the same key.
   Expected: both are refused (the setting is operator-only); the list on the page is unchanged.
   Superseded on 14 November 2026: James had the folder list opened to `$AIO_MCP settings set`, so only the
   `set_setting` refusal still holds. Check 2's refusal sentence changed the same day: it now also names that command.
   Verified the same day on a dev app on the test Mac (data `/tmp/aio-lt-pqfolders`): from a session's shell,
   `settings set planQueueFolders '["shop"]'` and a duplicate-folder list were refused (exit 1, list unchanged);
   `'["/tmp/aio-lt-pqfolders-repo"]'` printed `ok ... oldValue=[] newValue=["/tmp/aio-lt-pqfolders-repo"]` (exit 0)
   and app.out logged `privileged_set` for `planQueueFolders`; `set_setting` returned `Setting is read-only via tools:
   planQueueFolders`; `plan_queue_start` on the listed folder passed the folder check (it then stopped only because
   that copy had no second provider to check with), and an unlisted folder got the new refusal sentence; the Setup
   tab showed the folder and the new sentence without a reload.
   > Passed (16 December 2026): the `set_setting` refusal and the CLI's refusal of invalid lists re-proved; see the 16 December evidence run.
4. **A new run keeps its names and order**
   Steps: start a plan run in the scratch repository with three one-line plans, then let one land.
   Expected: the jobs start in file-name order; each worker's session is named `Queue · <file name without .md>`; its
   branch is `queue/<name without _plan>-<six characters>`; a checkpoint commit on it carries a `Document: <full path>`
   line; the landing commit's first line is `Plan: <file name without .md>` and its last line is `Item: <id>`.
   > Passed (16 December 2026): two runs on the test Mac copy, one with three worker slots and one with a single slot; see the 16 December evidence run.

## Evidence run, 12 November 2026

Run by a Plan Queue livetest worker (item `f4d210c8`) from the branch `queue/2026-11-04-pq-d1-work-source-l-47ee7a`, which holds Phase 6 (HEAD `50b2a4287` plus main). Dev app built from that worktree (`npm run build:main`, `ng serve --configuration development` on port 4869), launched with `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-1f47ee7a` and `--remote-debugging-port=9569`, driven over CDP with focus emulation on. Scratch repositories `/tmp/aio-lt-1f47ee7a-repo` and `-repo2` (each with three one-line `lt-*_plan.md` files). The dev app was killed once from outside at 08:17 UTC (log: `Shutdown trigger observed`, source `electron-before-quit`, not caused by any check); it was relaunched on the same profile and the saved settings were intact. Load average peaked at about 120 around 08:57 UTC and stalled the first Codex worker (`worker-error`, resumed once the load fell); that was the host, not the code.

### Check 1: Migration 044 on the live queue database: PASS (with a corrected expectation)

The installed app had already been restarted on Phase 6 code, so the migration was read from the real database, read-only (no restart of the installed app, which would interrupt live sessions):

- `select version, name, applied_at from loop_migrations where version = 44` returned `44|044_plan_queue_item_source_sort`, applied at 1794269761727 ms (10 Nov 2026 00:16:01 UTC). Later migrations (045, 050 to 054) are present too.
- `select count(*) from plan_queue_items` returned 2,697; 2,395 of them were created before the migration and 302 after it.
- Of the 2,395 rows that existed at migration time, **0** have `source_kind != 'markdown'` or `sort_key != ''`: the migration left every existing job on the defaults. All 2,697 rows have `source_kind = 'markdown'`.
- The step's expected second count of 0 is out of date: 302 rows now have a non-empty `sort_key` (for example `9.000000.000000` for the first job of a run), and every one was created after the migration (earliest 10 Nov 00:54 UTC), because new runs assign a sort key to each job. This is the design, not a defect, so the expectation is corrected here instead of filing a defect: the count of rows created before the migration that carry a sort key is 0, and the count of rows created after it that lack one is 0.
- The migration also ran on a brand-new database: the dev app's own profile database (`/tmp/aio-lt-queue-1f47ee7a/loop-mode/loop-mode.db`) shows `44|044_plan_queue_item_source_sort`, and its six jobs have `source_kind = markdown` and sort keys `9.000000.000000` to `.000002` per run, in plan file-name order.
- Not done: opening the Plan Queue page of the installed app to compare run and job order before and after the restart. The installed app was not touched, there is no "before" snapshot to compare with, and the pre-migration rows are provably unchanged (every one still on the defaults), so the old ordering rule still applies to them.

### Check 2: Session starts a run in another folder only when listed: PASS

Parent session `lt-parent-codex` (Codex, folder `/tmp/aio-lt-1f47ee7a-parent`) called the real `plan_queue_start` orchestrator tool:

1. Folder list empty. `{"kind":"plans","workspace":"/tmp/aio-lt-1f47ee7a-repo"}` was refused: `/tmp/aio-lt-1f47ee7a-repo is not on James's Plan Queue folder list, so a session cannot start a run there. Only James can add a folder, on the Plan Queue page. Leave the workspace out to start in this session's own folder.` `planQueueList` showed `runs: []`, so no run started.
2. On the Plan Queue page, Setup tab, "Folders a session may start a run in": typed the folder, pressed Add folder, then Save. The panel said "Saved. A session can now start a run in any of these folders." and `getSetting('planQueueFolders')` returned the folder.
3. With `/tmp/aio-lt-1f47ee7a-repo/sub` also listed (the inside-project test needs the subfolder listed, because an unlisted folder is refused before the disk is looked at), `workspace: "/tmp/aio-lt-1f47ee7a-repo/sub"` was refused: `/tmp/aio-lt-1f47ee7a-repo/sub is a folder inside the project at /private/tmp/aio-lt-1f47ee7a-repo. Give the project's top folder as the workspace, and ask James to list that one.` (The top folder is shown by its real path, `/private/tmp/...`, because `/tmp` is a link on macOS.)
4. `workspace: "/tmp/aio-lt-1f47ee7a-repo"` (after the page save) started run `808b20a7-1774-46bd-b370-74c12ef8f178` with `workspace: "/private/tmp/aio-lt-1f47ee7a-repo"`, base branch `main`, and three jobs. The same call on `-repo2` (added through the settings API, same list) started run `f8b13b48-5238-49d5-a9f8-9cd72dee0517`.

Note for later: the first parent session, on Claude, could not run at all (the dev app reported the Claude weekly allowance used until Friday 13 November 22:00), so Codex was used for the parent and the workers. A first attempt with Codex workers and Codex checkers was refused by the existing "checker on another provider" rule; Copilot as checker failed (`unauthenticated` in the dev profile), and Cursor worked.

### Check 3: Folder list changeable only on the Plan Queue page: PASS

From the same session's shell: `$AIO_MCP settings set planQueueFolders '["/tmp"]'` printed `aio-mcp settings failed: Setting is operator-only and cannot be changed by agents: planQueueFolders` and exited 1. The `set_setting` tool with the same key returned `Mcp error: -32000: Setting is read-only via tools: planQueueFolders`. The saved list was read back afterwards and was unchanged (`/tmp/aio-lt-1f47ee7a-repo`, `/sub`, and later `-repo2`; never `/tmp`).

### Check 4: A new run keeps its names and order: PASS

Run `f8b13b48` in `/tmp/aio-lt-1f47ee7a-repo2` (workers Codex, checkers Cursor), jobs `lt-aa-one_plan.md`, `lt-bb-two_plan.md`, `lt-cc-three_plan.md`:

- Order: the first worker started on `lt-aa-one`, the second job (`lt-bb-two`) only after it had landed, `lt-cc-three` stayed queued; sort keys `9.000000.000000`, `.000001`, `.000002` follow file-name order.
- Session name: `Queue · lt-aa-one_plan` (then `Queue · lt-bb-two_plan`), read from `listInstances`.
- Branch: `queue/lt-aa-one-9d27cc` for item `5eac28fb-e5c6-49e4-9be7-b6b65e9d27cc` (first run), `queue/lt-bb-two-616091` for item `26229454-b6bf-4be0-b3ec-8ce41d616091`: name without `_plan`, then the last six characters of the item id.
- Checkpoint commit on `queue/lt-aa-one-9d27cc`: `Plan queue checkpoint: round 1 work`, then `Item: 5eac28fb-e5c6-49e4-9be7-b6b65e9d27cc` and `Document: /private/tmp/aio-lt-1f47ee7a-repo/docs/plans/lt-aa-one_plan.md`.
- Landing commit `4989301efcd84dccdeb750ed12929a0b79fe1c76` on `main` of the scratch repo: first line `Plan: lt-aa-one_plan`, body `Landed by Plan Queue after 1 verification round(s).`, last line `Item: 3769d911-aa8f-45bd-9e2f-5f9f6d018d44`. `out-one.txt` is on `main`.
- Then the run was cancelled (jobs two and three not wanted): `lt-bb-two` parked, `lt-cc-three` skipped.
- The first run's three jobs parked `verifier-unreliable` because the Copilot checker failed to start (account not signed in on the scratch profile); that is a profile setup problem, not a product defect. The first Codex worker in the second run parked `worker-error` after a 900 s Codex stall while the load average was about 120; `resume-item` on the page's control API started it again and it landed.

### Cleanup

Dev app and `ng serve` stopped, the scratch repositories, the dev profile and `/tmp/aio-lt-1f47ee7a-*` files removed, the Angular compile cache and `_scratch/lt-*` build logs deleted. The tracked file `src/main/cli/adapters/codex/generated/app-server-protocol.gen.ts` was rewritten by `build:main` (Codex version string 0.167.0 to 0.167.2) and was reverted; the worktree has no changes. No defect was found, so nothing was added to the remediation register.

## Evidence run, 7 December 2026 (re-run after the checker's FAIL on check 1)

Run by a Plan Queue livetest worker (item `91f7c8aa`, branch `queue/2026-11-04-pq-d1-work-source-l-0d2096`). The earlier checker (item `f4d210c8`) failed check 1 because the "before and after the restart" comparison of the Plan Queue page was not done. Only check 1 was open; checks 2 to 4 keep their 12 and 14 November evidence (their code paths are unchanged by this re-run, and no code changed in this item).

### Check 1: Migration 044 and unchanged order: PASS on equivalent evidence, literal page comparison impossible

What cannot be done: the installed app was already restarted on Phase 6 code on 10 Nov 2026 (migration applied at 1794269761727 ms, `44|044_plan_queue_item_source_sort`, re-read today), so a screen snapshot taken before the restart no longer exists and cannot be made. Restarting the installed Harness again would not recreate it and would interrupt live sessions. The installed app is also a hard-denied Computer Use target, so its page cannot be read by an agent.

What was done instead: the page lists runs by `started_at DESC` (unchanged by Phase 6) and each run's jobs by the item order. Phase 6 commit `3ca1ad4de` changed the item order in exactly two queries in `plan-queue-store.ts`, from `ORDER BY created_at, id` to `ORDER BY sort_key, created_at, id`; no run ordering changed. So "same order as before" can be tested on the real data by ranking every job under the old rule and the new rule, read-only (`sqlite3 -readonly` on the live database, window function `row_number() over (partition by run_id order by ...)`):

- Jobs created before the migration: 2,395 rows in 257 runs. Rows whose position differs between the old and the new rule: **0**.
- All jobs in all 508 runs (including those made after the migration): rows whose position differs: **0**.
- Runs with jobs on both sides of the migration time: **0**, so no run mixes defaulted and keyed rows.
- Result: every run the page showed before the restart lists its jobs in the same order now. Unit evidence for the migration and the store ordering: `npm run test:quiet -- src/main/plan-queue/plan-queue-store.spec.ts src/main/plan-queue/plan-queue-identity-migration.spec.ts`: 2 files, 57 tests passed.

Residual, stated plainly: nobody looked at the installed app's Plan Queue page before and after. The equivalent evidence above proves the ordering is identical for every existing run, and the earlier section proves the migration row and defaults, but it is not a screen comparison. If James wants the literal screen comparison it cannot be produced retroactively; the check's intent (no run or job reordered) is met.

No defect found; nothing added to the remediation register. No dev app was started (no check needed one), so none needs stopping; nothing was created outside the worktree.

## Evidence run, 16 December 2026 (all four checks re-run on current code)

Run by a Plan Queue livetest worker (item `a2d3ddc0`, branch `queue/2026-11-04-pq-d1-work-source-l-577147`, worktree HEAD `7208cff5f`, tree `f701d335`). Dev app started with `dev-app.js start --port 9715 --data /tmp/aio-lt-queue-a5577147`; it was placed on the test Mac (`ct-test-mac`), reached at `http://127.0.0.1:9715`, driven over CDP with focus emulation on. A fresh profile opens on first-run setup, so `aiorch.setup.completed` was set and the role-choice dismissed before using the page. Parent session `lt-parent-codex` (Codex, yolo, folder `/tmp/aio-lt-a5577147-parent`); scratch repository `/tmp/aio-lt-a5577147-repo` on the test Mac (three one-line `lt-*_plan.md` files). Workers Codex, checkers Cursor (both signed in on that copy). Load average on this Mac was about 30 at the start; the work ran on the test Mac.

### Check 1: Migration 044 on the live queue database: PASS (a real before-and-after, as the 7 December run could not give)

The literal "before the restart" screen no longer exists, so a pre-migration copy of the real database was rebuilt and migrated instead, using the spec's own real-copy block:

- `sqlite3 -readonly "$HOME/Library/Application Support/harness/loop-mode/loop-mode.db" ".backup _scratch/pq044/real-copy.db"` (the live file was only read; 4,390 jobs in 710 runs at that moment).
- On the copy only: `ALTER TABLE plan_queue_items DROP COLUMN source_kind; ... DROP COLUMN sort_key; DELETE FROM loop_migrations WHERE version = 44;` and `PRAGMA journal_mode = delete`. That is a database as it was before 044 (045 to 054 present, 044 absent). `integrity_check` returned `ok`.
- `PLAN_QUEUE_REAL_DB_COPY=<copy> npx vitest run src/main/plan-queue/plan-queue-identity-migration.spec.ts --reporter=verbose`: exit 0, 1 file, **9 of 9 tests passed**, including the three real-copy tests. They show: 044 is missing before and applied once; every row of every `plan_queue_*` table and every old column of every job is identical afterwards (rowids too); 0 rows carry a non-default `source_kind` or `sort_key`; each run's job order from `PlanQueueStore.listItems` and `listRunSnapshots` (the calls the page reads) equals the old `created_at, id` order for all 710 runs; and `listRuns`, `listActiveRuns`, `queueHealth`, `latestAttempts`, `getItem` and the other store queries return the same data before and after.
- A brand-new database also gets it: the dev app's own database (read with `sqlite3 -readonly` through `dev-app.js shell`) lists `44|044_plan_queue_item_source_sort`.
- Still true from earlier runs: the installed app's real database already holds 044 (applied 10 November 2026). The installed app's page was not opened (a hard-denied target) and not restarted.

(An earlier attempt ran the spec through `npm run test:quiet`, which sent it to the Windows PC where the copy does not exist, so the real-copy block was skipped: 6 tests, not counted as evidence. The 9-test run above was local. The first local attempt failed with `SQLITE_CANTOPEN` because the copy was still in WAL mode; switching the copy to `journal_mode = delete` fixed that, a test-setup detail and not a product fault.)

### Check 2: Session starts a run in another folder only when listed: PASS

All through the real `plan_queue_start` orchestrator tool, called by the Codex parent session:

1. List empty (`getSetting('planQueueFolders')` returned `[]`). `{"kind":"plans","workspace":"/tmp/aio-lt-a5577147-repo"}` was refused: `/tmp/aio-lt-a5577147-repo is not on James's Plan Queue folder list, so a session cannot start a run there. James can add it on the Plan Queue page, or, when he asks, a session can add it with `$AIO_MCP settings set planQueueFolders` (keep the folders already listed). Leave the workspace out to start in this session's own folder.` `planQueueList` showed 0 runs. (The sentence now also names `$AIO_MCP`, as the 14 November note says; it still says the folder is not on the list and that James adds it on the page.)
2. Plan Queue page, Setup tab, "Folders a session may start a run in": typed `/tmp/aio-lt-a5577147-repo` and `/tmp/aio-lt-a5577147-repo/sub`, pressed Add folder, then Save. The panel said "Saved. A session can now start a run in any of these folders." and `getSetting` returned both folders.
3. `workspace: "/tmp/aio-lt-a5577147-repo/sub"` was refused: `/tmp/aio-lt-a5577147-repo/sub is a folder inside the project at /private/tmp/aio-lt-a5577147-repo. Give the project's top folder as the workspace, and ask James to list that one.`
4. `workspace: "/tmp/aio-lt-a5577147-repo"` (after the list was reset to the top folder only) started run `ba4f8871` with `workspace: "/private/tmp/aio-lt-a5577147-repo"`, base branch `main`, three jobs.

### Check 3: Folder list changeable only on the Plan Queue page: PASS (as superseded on 14 November)

The original expectation that `$AIO_MCP settings set planQueueFolders` is refused no longer applies (James opened it on 14 November; the doc text above says so). What was run, from the parent session's shell and tools:

- `set_setting` with key `planQueueFolders`: `Mcp error: -32000: Setting is read-only via tools: planQueueFolders`. The list was unchanged by it.
- `$AIO_MCP settings set planQueueFolders '["shop"]'`: `Invalid value for planQueueFolders: 0: Give the full path of the folder, starting with / or a drive letter such as C:\.` exit 1. A list naming the same folder twice: `Each folder can be listed once.` exit 1. The list was unchanged by both.
- `$AIO_MCP settings set planQueueFolders '["/tmp"]'` was accepted (exit 0, `oldValue=["/tmp/aio-lt-a5577147-repo","/tmp/aio-lt-a5577147-repo/sub"] newValue=["/tmp"]`) and the dev app log has `Setting changed via privileged settings CLI` with `action: privileged_set`, `key: planQueueFolders`. That is the designed behaviour since 14 November, not a defect. I put the list back to `["/tmp/aio-lt-a5577147-repo"]` through the settings call the page uses before starting the run.

### Check 4: A new run keeps its names and order: PASS

Run `ba4f8871` (default three worker slots), jobs `lt-aa-one`, `lt-bb-two`, `lt-cc-three`; then run `1f75a8d9` with `worker_slots: 1`, jobs `lt-ma-first`, `lt-mb-second`, `lt-mc-third`.

- Order: sort keys in the dev database were `9.000000.000000`, `.000001`, `.000002` in file-name order, `source_kind` `markdown`. With three slots all three jobs start together (their worktrees were made within 90 ms of each other, so the order among them is not meaningful). With one slot the worktrees were made at 1797446954240 (`lt-ma-first`), 1797447095647 (`lt-mb-second`, after the first finished) and 1797447214477 (`lt-mc-third`): file-name order, one at a time.
- Session names (`listInstances`): `Queue · lt-bb-two_plan`, and `Queue verifier · lt-cc-three_plan (round 1)` for the checker.
- Branches: `queue/lt-bb-two-4465ac` for item `32a7ece0-2092-4aa0-8c6b-6cdd334465ac` and `queue/lt-cc-three-1b2b92` for item `b1e93cbb-...-2b92`; `queue/lt-ma-first-3439cc` for `03023bc9-...-3439cc`: name without `_plan`, then the last six characters of the item id.
- Checkpoint commit on `queue/lt-ma-first-3439cc`: first line `Plan queue checkpoint: round 1 work`, then `Item: 03023bc9-988c-4602-b153-2b8b813439cc` and `Document: /private/tmp/aio-lt-a5577147-repo/docs/plans/lt-ma-first_plan.md` (the same lines on `queue/lt-cc-three-1b2b92`).
- Landing commits on `main` of the scratch repository, for example `761896f Plan: lt-aa-one_plan`, body `Landed by Plan Queue after 1 verification round(s).`, last line `Item: 1c1c65db-e559-4f52-b7eb-97915edea223`; the same shape for `lt-bb-two`, `lt-cc-three`, `lt-mb-second` and `lt-mc-third`. All six jobs but one landed.
- Not a Phase 6 finding: `lt-ma-first` parked, `Nothing was landed: the documents could not be closed (Refusing to close lt-ma-first_plan.md: its Status names other unlanded work (out-ma-first.txt, ma-first).` That is the plan-closing guard reacting to the worker's own Status text in a throwaway plan, unrelated to source kind, sort key or the folder list. Recorded in the follow-ups of the report, not filed.
- I committed the scratch repository's leftover files with `git add -A` once between the two runs (the first run's closed plan files and history files); it is a throwaway repository and only affects the second run's starting point.

### Cleanup

The dev app was stopped, and the scratch repositories and `/tmp/aio-lt-queue-a5577147` / `/tmp/aio-lt-a5577147-*` on the test Mac, the copy of the real queue database under `_scratch/pq044` and the other `_scratch` helper files in the worktree were removed. No code changed, no defect was found, so nothing was added to the remediation register.

## Evidence run, 21 December 2026 (James's decision on check 1)

Run by a Plan Queue livetest worker (item `eb62a29b`, branch `queue/2026-11-04-pq-d1-work-source-l-bdfe1b`, HEAD `f23ef176e`). No live check was run again and no dev app was started: checks 1 to 4 were already marked passed, and what was left was a decision only James could give.

The queue asked him:

> The work-source layer live check has passed on a rebuilt copy and on a before-and-after rebuilt from your real queue database. The one thing a checker keeps asking for is a screen record of the real Plan Queue page from before and after the 10 November restart, and that record no longer exists. Do you accept the rebuilt before-and-after as enough, so this check can be closed?

His answer: **"Accept the rebuilt before-and-after as the evidence and close the check".**

Where this is recorded, read with `sqlite3 -readonly` on the queue database (`loop-mode.db`): the `answer` column of the `plan_queue_items` row `eb62a29b-b1bc-4ef2-8e07-0553e6bdfe1b` holds the question and the answer; `plan_queue_item_events` for that row shows `needs-answer` at 20:01:00 UTC and `queued` at 20:08:31 UTC on 21 December 2026.

What this does and does not change: the installed app's page was never compared on screen before and after the restart, and this run does not claim it was. The evidence accepted is the 16 December before-and-after on a copy of the real database (with the 7 December ordering comparison on the live database).

`npm run register:archive -- --apply` moved nothing. No code changed and no defect was found.

## Waiting (added by the queue)

Nothing is waiting. The three notes here (two dated 16 December, one 21 December 2026) each asked for either a screen record of the installed Plan Queue page from both sides of the 10 November restart, or James's explicit approval of the rebuilt evidence in its place. He gave that approval on 21 December 2026 (see the section above).
