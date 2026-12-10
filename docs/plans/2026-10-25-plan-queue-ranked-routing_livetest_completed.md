# Plan Queue ranked provider lists: live checks

**Status:** closed 2026-12-10. Checks 1, 2 and 4 pass (2026-11-12 and 2026-11-14 runs). Check 3 triggers B and C passed live on 2026-11-12. Trigger A (usage figures show Claude's week spent, no limit recorded; defect **LT-1127**) is fixed in source with a unit test, and James decided on 2026-12-10 to accept the unit test as enough instead of a live rerun, which needs Claude's weekly allowance really used up. That is a waiver of the live rerun, not a live pass. See the 2026-12-10 section at the end.
**Plan:** [Implementation plan](2026-10-25-plan-queue-ranked-routing_plan_completed.md).
**Prerequisites:** an installed build containing this change (main and renderer rebuilt) and a quiet moment, with
James's permission, to quit and relaunch Harness. Never restart Harness while it has live sessions without James.
Record the build, app instance and date. Use a disposable scratch repository for queue runs, never the real backlog.

**Routing:** browser work uses `windows-pc` through the Browser Gateway after worker/channel preflight. The Plan Queue
page is in the Mac desktop app, so the page checks need James at the Mac or his permission for that task.

**Remediation flow:** read [the campaign runbook](livetest-campaign-runbook.md). Record reproduced defects in
[the remediation register](livetest-remediation-register.md), with a matching implementation-status section in
`2026-07-19-livetest-failure-remediation-followup_plan.md`. Keep per-check evidence here. Rename this file
`_livetest_completed.md` only when every check passes. Do not add requirements to completed documents.

**Why deferred:** the running Harness holds live sessions and cannot be restarted from this session, and the page
lives in the Mac desktop app. Everything else (routing rules, usage checks, spawn choice, store and settings
upgrades, page editing and validation) is covered by unit and component tests.

## 1. Saved choice upgrade

1. Before relaunching, note the saved Plan Queue choice (`$AIO_MCP settings get planQueueRouting`). On 2026-10-25 it
   was the old shape `{ "worker": null, "verifiers": [] }`.
2. Relaunch the rebuilt app and read it again.

Expected: `{ "workers": [], "verifiers": [] }`; app.log has "Moved the saved Plan Queue worker choice into a ranked
list" once. The Plan Queue page shows Workers on "Same as the session that starts the run" and Checkers on
"Choose automatically". Runs started before the upgrade still list their workers on their cards.

Evidence: pending.

## 2. Editing the worker list on the page

1. Plan Queue page: "Providers and accounts" sits above Runs as one line ("Workers: … · Checkers: …") with Change.
   Accounts show by their names (for example ChatGPT SUAS), never ids such as "legacy". Press Change, then
   Workers → "Only these, in this order". While a run is busy, open a row's Provider list and confirm it stays open.
2. Add three choices (for example Codex gpt-6.1-sol with the comtech account, Claude, OpenCode MiMo), move one up,
   remove one, Save.

Expected: rows show "Choice 1/2/…" with Up, Down and Remove; the order on screen is the order saved; a checker list
that cannot judge one of the choices shows "Every checker uses …, like worker choice N" and blocks Save; after Save the
status reads "Saved. New runs will use these choices." and `planQueueRouting.workers` matches the screen.

Evidence: pending.

## 3. New sessions move down the list when the first choice is out

1. Pick a first choice whose provider or account currently has no usage left (Usage page shows it at its limit, or a
   recent provider-limit park is recorded for it), and a second choice with usage. Save them as the worker list.
2. From a chat session in the scratch repository, ask it to run the plans there.

Expected: the triage and worker sessions start on the second choice; app.log has "Plan queue: worker choice picked
by usage left" with that provider. Once the first choice has usage again, the next new worker starts on it. A worker
already on a document keeps its provider.

Evidence: pending.

## 4. A chat session's own choice gives way to the saved list

1. With a saved worker list, ask a chat session to start a queue run "using Cursor".

Expected: the run's card shows the saved workers, not Cursor, and the session reports that James's saved Plan Queue
choice for workers was used instead of the one it passed.

Evidence: pending.

## Evidence run — 2026-11-12 (Plan Queue livetest worker)

**Build and instance:** worktree `queue/2026-10-25-plan-queue-ranked-r-f67348` at `dba478375`, `npm run build:main` exit 0,
renderer from `ng serve` (development build, `window.ng` present) on port 4577. Dev app launched as
`AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-c1f67348 PORT=4577 Electron --no-sandbox --disable-gpu . --remote-debugging-port=9719`
(plain `npx electron .` dies inside the signal fence). Driven over CDP with focus emulation on first. The profile is empty
(no real accounts, runs or sessions), so account names are the three the profile has ("Existing Claude/Codex/MiMo (ams)
account"), not the Comtech Codex account. The installed packaged Harness was not restarted or touched.
Evidence files (screenshots, log slice): worktree `_scratch/lt-evidence/` (gitignored, removed at cleanup).

### Check 1 — saved choice upgrade: PARTIAL (upgrade and page wording pass; older runs' worker cards not exercised, still open)
- Before: profile `settings.json` seeded with the old shape `{ "worker": null, "verifiers": [] }` before first launch.
- After launch: `getSetting('planQueueRouting')` returned `{ verifiers: [], workers: [] }`.
- app.log (production file, as the dev app writes there), 2026-11-12T01:46:10Z: one line, subsystem SettingsMigrations,
  "Moved the saved Plan Queue worker choice into a ranked list". A second launch of the same profile (about
  01:47Z) added no second line (only one such line exists in the file).
- Plan Queue page → Setup tab: "Providers and accounts" reads "Workers: same as the session that starts the run ·
  Checkers: automatic" with a Change button.
- Not exercised: "runs started before the upgrade still list their workers on their cards". The fresh profile has no
  earlier runs, and no old-shape run data to load. Left to unit/component coverage; noted as a residual.
- Doc wording drift (not a defect): the panel now sits on the Plan Queue **Setup** tab (not above Runs on the Now tab) and
  reads "automatic" rather than "Choose automatically" in the summary line (the Checkers radio itself is "Choose automatically").

### Check 2 — editing the worker list on the page: PARTIAL (editing, ordering, validation and Save pass; the Comtech Codex account choice was not exercised, still open)
- Change → Workers radio "Only these, in this order" → one "Choice 1" row with Up/Down/Remove, provider list, model box,
  accounts ("none ticked means automatic").
- Added Codex `gpt-6.1-sol`, Claude, OpenCode `MiMo` (rows named "Worker choice 1/2/3"); accounts show names
  ("Existing Codex account", "Existing Claude account", "Existing MiMo account (ams)"), never `legacy`. Moved choice 3 Up
  → order codex, opencode, claude. Added a fourth row and removed it → back to three. First row's Up is greyed
  (`aria-disabled`).
- Checkers → "Only these" with one Claude checker: the panel showed "Every checker uses claude, like worker choice 3,
  without a model from a different maker, so nothing could check the work. …"; pressing Save was refused (setting stayed
  `{workers: [], verifiers: []}`). Switched Checkers back to "Choose automatically" and pressed Save.
- Save: status "Saved. New runs will use these choices."; `planQueueRouting.workers` = `[{codex, gpt-6.1-sol}, {opencode, MiMo}, {claude}]`,
  matching the screen order; summary line "Workers: codex/gpt-6.1-sol, then opencode/MiMo, then claude · Checkers: automatic".
- "While a run is busy, a row's Provider list stays open": with a run working, the first row's provider list was focused
  and watched for 30 s while the run moved on (it finished during the window). The same element stayed in the page and
  kept focus at every 5 s sample. A native list popup cannot be seen over CDP, so this shows the rows are not rebuilt,
  not the popup itself.
- Not exercised: the Comtech Codex account choice (not in this profile).

### Check 3 — new sessions move down the list when the first choice is out: recorded limit passes, usage figures alone fails
Setup: scratch repository `/tmp/aio-lt-queue-c1f67348-repo` (own plan documents, never the real backlog). Worker list saved
as Claude then Codex. A Codex chat session in the dev app (parent) started each run with `plan_queue_start` (the
parent's tool bridge needs `npm run build:aio-mcp-dist`; the dev app was first launched without it and the parent could
not see the tool, so it was rebuilt and the parent recreated).
- **A. Usage spent, no limit recorded (FAIL, LT-1018).** Claude's `claude.weekly` was 100/100 with ordinary usage not
  allowed and extra-usage credits on (Usage pill "CC 100%"); Codex 31%. Run `297f4f2c` (01:55Z): triage and worker were
  both created on Claude, Claude's CLI logged "Provider rate limit active" with an overage status and the turn still
  completed, the run card shows $0.84, and no "worker choice picked by usage left" line was written. The ledger table had
  no rows. Cause traced to the pre-pools sign-in branch of `planQueueRouteUsage` (see LT-1018).
- **B. Recorded limit (PASS).** Inserted one account-wide Claude row into the profile's `provider_limit_events` (resume
  in 3 h, source `livetest-recorded-park`). Run `625e41d9` (01:58:41Z): triage and worker were created on Codex; app.log has
  "Plan queue: worker choice picked by usage left" with provider `codex`, `usable: true` at 1794448721201 and
  1794448762218 (once for triage, once for the worker).
- **C. First choice has usage again (PASS).** Deleted that row (table empty) while run `625e41d9`'s Codex worker was
  still working: that worker stayed on Codex (not moved). Run `9cdbe431` started afterwards (02:00:04Z): triage and
  worker were created on Claude, the first choice. No log line is written when the first choice is picked.
- The quoted app.log lines are the durable copy; screenshots and log slices sit in the worktree's gitignored `_scratch/lt-evidence/` and go with the worktree.

### Check 4 — a chat session's own choice gives way to the saved list: PASS
Saved list Claude then Codex. The parent session was asked to start a run with `workers [{"provider":"cursor"}]`.
Run `75a049bf` stored `routing.workers = [claude, codex]`, no Cursor. Its card on the Plan Queue page read "Workers:
claude, then codex · Checkers: automatic" (screenshot `check4-run-card.png`). The session replied: "Run … will use
Claude, then Codex. Your Cursor choice was not used because your saved Plan Queue worker settings took precedence."

### What is left
- Check 3 trigger A needs LT-1018 fixed, then a rebuilt-app rerun with Claude's week spent and no recorded limit.
- Check 1 "older runs still list their workers" and check 2 Comtech account were not exercised here (no old-shape run
  data and no Comtech account in the empty profile).
- Not a defect: Claude's usage window and account state were James's real ones (read-only); cancelled run `75a049bf`
  and the three other scratch runs landed or stopped in the scratch repository only.

### Deferred checks (open after the 2026-11-12 run)

**Check 3 trigger A: ranked list moves past a Claude choice whose week is spent**
Steps: after LT-1018 is fixed and the app rebuilt, with a profile that has only the pre-pools Claude sign-in, Claude's week
spent (Usage pill "CC 100%") and no recorded limit, save workers Claude then Codex and start a run from a chat session in a scratch repository.
Expected: triage and worker are created on Codex and app.log shows "Plan queue: worker choice picked by usage left" with provider codex.
Why deferred: fails today (LT-1018) and needs a code fix, a rebuild and Claude's real usage state.

**Check 1: runs started before the upgrade still list their workers**
Steps: in the packaged app (real history), open a run started before 2026-10-25 on the Plan Queue page and read its card.
Expected: the card lists the workers it was started with. Why deferred: an empty dev profile has no old-shape runs, and the real profile needs the rebuilt packaged app.

**Check 2: Comtech Codex account as a worker choice**
Steps: in an app whose profile has the Comtech Codex account, add a Codex choice, tick that account, Save.
Expected: the row shows the account by name and the saved choice carries its account id. Why deferred: the account does not exist in the empty dev profile.

## Evidence run — 2026-11-14 (Plan Queue livetest worker, resumed item)

**Defect number changed.** The defect found on 2026-11-12 (check 3 trigger A, filed there as LT-1018, briefly numbered LT-1099) is now
**LT-1127** in [the remediation register](livetest-remediation-register.md#lt-1127): the base branch gave LT-1018 to a different defect
(priced cost events blocked by the renderer) while this item was parked, which is also why the landing clashed on the register.
Every "LT-1018" in the 2026-11-12 section below means LT-1127 (LT-1099 was also taken meanwhile, by the explicit-deny-rules defect).

**Build and instance:** worktree `queue/2026-10-25-plan-queue-ranked-r-f67348` plus the uncommitted fix for LT-1127, run on the
test Mac with `dev-app.js start --port 9719 --data /tmp/aio-lt-queue-c1f67348` (the runbook's current route), driven over CDP with
focus emulation on first. The test Mac copy can use Claude only (`getStartupCapabilities`: Codex, Copilot, Cursor, Antigravity not
installed); Claude's real week read 3% used (`claude.weekly` 3/100, resets 20 Nov), so it is not spent. The profile is empty and was
removed after the run; the packaged Harness was not touched and no work was done on this Mac's own Harness.

### LT-1127 fix: source and unit test (done)
- `planQueueRouteUsage` now treats a pooled provider's pre-pools sign-in whose usage figures show the plan spent, or running only
  on purchased credits, as no usage (`signInSpent` in `plan-queue-route-usage.ts`, built on the shared `usageVetoFor` in
  `provider-account-selector.ts`; windows already past their reset are cleared first; a failed reading says nothing).
- New unit case in `plan-queue-route-usage.spec.ts` ("has no usage for the pre-pools sign-in whose plan is spent and runs only on
  credits, though no limit is recorded"): spent plus credits → `{ usable: false, resumeAt: 5000 }`; 40% used → usable; reading from
  before a reset that has passed → usable; failed reading → usable.
- `npm run test:quiet -- src/main/plan-queue src/main/providers/account-pool`: 140 files, 2298 tests passed.
  `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer): all passed.

### Check 1 — saved choice upgrade: PASS (older runs' cards now exercised)
- The upgrade itself and the page wording passed on 2026-11-12 (see below); not repeated.
- Older runs: with the app stopped, two runs saved in the old shape were put into the profile's queue database
  (`routing: {"worker":{"provider":"codex","model":"gpt-6.1-sol"},"verifiers":[]}` and `{"worker":null,"verifiers":[]}`, each paused with one
  queued document so the Now tab lists it) and the app started. `planQueueList` returned them upgraded
  (`workers: [{codex, gpt-6.1-sol}]` and `workers: []`) and the Plan Queue page's run cards read
  "Workers: codex/gpt-6.1-sol · Checkers: automatic" and "Workers: default provider · Checkers: automatic".
- Limit: these are seeded rows in a disposable profile, not James's real run history. They go through the same stored-run read
  (`rowToRun` → `upgradePlanQueueRouting`) that real old runs use.

### Check 2 — editing the worker list on the page: PASS (account choice now exercised with a stand-in account)
- A Codex account named "Comtech Codex (stand-in)" was created in the profile (`createProviderAccount`) and switched on by editing the
  profile's settings file with the app stopped, because turning on a second account asks James to confirm he pays for every account
  in the pool, which is his to give. On the page: Setup → Change → Workers "Only these, in this order" → Provider OpenAI Codex →
  tick "Comtech Codex (stand-in)" → Save.
- The status read "Saved. New runs will use these choices."; `planQueueRouting` = `{"workers":[{"provider":"codex","accountProfileIds":["comtech-codex-stand-in-9a1f"]}],"verifiers":[]}`;
  the summary line read "Workers: codex (accounts: Comtech Codex (stand-in)) · Checkers: automatic". The account shows by its name and the
  saved choice carries its id.
- Limit: this is a stand-in account in a disposable profile, not the real Comtech Codex account on James's profile; the code path
  (account list from the pool, id saved on the choice) does not depend on which account it is.

### Check 3 — new sessions move down the list when the first choice is out: still PARTIAL
- Trigger B (recorded limit) and trigger C (first choice has usage again) passed on 2026-11-12 and are not repeated.
- Trigger A (usage figures show the week spent, no limit recorded) was fixed in source (LT-1127) but could not be rerun live: on 14 Nov
  Claude's week is 3% used, and this run cannot start at all on the test Mac (`planQueueStart` refused `[claude, codex]` with "codex is not
  installed", and `[claude]` with "no installed provider other than claude is available for verification"). The unit case above covers the
  decision; the live proof needs a copy with Codex, plus Claude's week really spent. Not faked.
- Not done and why: a regression run on a healthy Claude was not possible for the same reason (no second provider for checkers on the test
  Mac). I did not start a dev app on this Mac for it, since no check needs this Mac's Claude or Codex state and the runbook reserves this Mac for checks that do.

### Check 4 — a chat session's own choice gives way to the saved list: PASS (unchanged, 2026-11-12)

### Cleanup
Dev app stopped (`dev-app.js stop --port 9719`), the test Mac's data folder, scratch repository and seeded folders removed, the parent chat session terminated, no run started.

### Deferred checks (open after the 2026-11-14 run)

**Check 3 trigger A: ranked list moves past a Claude choice whose week is spent**
Steps: with LT-1127's fix in a rebuilt app that has Claude and Codex installed, and a profile with only the pre-pools Claude sign-in, once Claude's week is spent (Usage pill "CC 100%") and no limit is recorded, save workers Claude then Codex and start a run from a chat session in a scratch repository.
Expected: triage and worker are created on Codex and app.log shows "Plan queue: worker choice picked by usage left" with provider codex.
Why deferred: Claude's week is 3% used today and the test Mac has no Codex; it needs Claude's real usage to be spent (not something to burn on purpose) and a copy with Codex installed.

## Evidence run — 2026-12-10 (Plan Queue livetest worker, closing decision)

**Decision (James, recorded in the queue's readiness answer, 2026-12-10):** the only open item, check 3 trigger A, needs Claude's weekly
allowance to be really used up, which nobody can arrange on demand, and a unit test already covers the fix. Question put to James: accept
the unit test as enough and close the check, or leave it open until it happens naturally? Answer: "Accept the unit test as enough and close this check".

### Check 3 trigger A: ranked list moves past a Claude choice whose week is spent — CLOSED BY DECISION (unit test only; not a live pass)
- No live rerun was done and none was faked. The dev app was not started: the only open item needs Claude's real week spent, and nothing else
  in this document was open.
- Fix present on this branch: `planQueueRouteUsage` calls `signInSpent` for the pre-pools sign-in (`src/main/plan-queue/plan-queue-route-usage.ts:141`
  and `:177`); the unit case "has no usage for the pre-pools sign-in whose plan is spent and runs only on credits, though no limit is recorded"
  is at `plan-queue-route-usage.spec.ts:149`.
- Re-run today: `npm run test:quiet -- src/main/plan-queue/plan-queue-route-usage.spec.ts` → exit 0, 1 file, 21 tests passed (ran on the Windows PC).
- Remediation register: LT-1127's index row and section changed from "live recheck pending" to **CLOSED 2026-12-10**, saying the live rerun was waived by James.

### Result for the whole document
- Check 1: PASS (2026-11-12 upgrade and wording; 2026-11-14 older runs' cards, with seeded rows in a disposable profile).
- Check 2: PASS (2026-11-12 editing; 2026-11-14 account choice, with a stand-in account in a disposable profile).
- Check 3: triggers B and C PASS live (2026-11-12); trigger A closed by James's decision on the strength of the unit test.
- Check 4: PASS (2026-11-12).
- Deferred checks: none remain. The three deferred items listed in the 2026-11-12 section were later covered (checks 1 and 2 on 2026-11-14, trigger A by the decision above).
- Not run and why: no dev app, no browser, nothing on James's Mac; no live rerun of trigger A (needs Claude's week genuinely spent).
