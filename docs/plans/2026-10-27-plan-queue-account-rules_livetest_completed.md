# Plan Queue account rules: live checks

**Status:** 2026-12-12 (fifth pass, this Mac, James's real accounts, scratch repositories only): **all ten checks pass.** A verifier found the earlier one-line passes for checks 1, 2, 4, 5, 6 and 8 had no detailed record here, so the fifth pass re-ran those six live and records them below ([Fifth pass](#fifth-pass--2026-12-12-live-evidence-for-checks-1-2-4-5-6-and-8)). Earlier (fourth pass): all ten checks pass. Checks 1 to 9 passed in the
earlier passes (check 3 including its close-to-limit half; check 9 with a placeholder Copilot seat). Check 10 (a replay pool resumes a session on its own
thread when its account is banned) failed in the third pass (LT-1316: a resumed queue worker was reopened on `legacy` whatever account it ran on). LT-1316 is
fixed in `plan-queue-spawn.ts` (the resume now names the recorded account) and check 10 passed live on the rebuilt copy: the banned account's reopen was
refused and a fresh worker started on an allowed account on the same branch, and with no ban the resumed worker stayed on its own account. Check 8's
"set is refused as operator-only" sentence is out of date (James, 4 Dec 2026: the settings command can write every key). Details in
[Fourth pass, 2026-12-12](#fourth-pass--2026-12-12-check-10-after-the-lt-1316-fix),
[Third pass, 2026-12-12](#third-pass--2026-12-12-the-three-still-open-checks), [Evidence run, 2026-12-10](#evidence-run--2026-12-10-plan-queue-livetest-worker-on-this-mac),
[Second pass, 2026-12-10](#second-pass--2026-12-10-after-the-verifiers-first-round) and
[Evidence run, 2026-11-14](#evidence-run--2026-11-14-plan-queue-livetest-worker).
**Plan:** [Implementation plan](2026-10-27-plan-queue-account-rules_plan_completed.md).
**Prerequisites:** an installed build containing this change (main and renderer rebuilt, `npm run build:main` and
`npm run build:renderer`) and a quiet moment, with James's permission, to quit and relaunch Harness. Never restart
Harness while it has live sessions without James. Record the build, app instance and date. Use a disposable scratch
repository for queue runs, never the real backlog. The checks below use real signed-in accounts, so James should
pick the accounts or confirm which ones to use.

**Routing:** browser work uses `windows-pc` through the Browser Gateway after worker/channel preflight. The Plan Queue
page is in the Mac desktop app, so the page checks need James at the Mac or his permission for that task.

**Remediation flow:** read [the campaign runbook](livetest-campaign-runbook.md). Record reproduced defects in
[the remediation register](livetest-remediation-register.md), with a matching implementation-status section in
`2026-07-19-livetest-failure-remediation-followup_plan.md`. Keep per-check evidence here. Rename this file
`_livetest_completed.md` only when every check passes. Do not add requirements to completed documents.

**Why deferred:** the checks need a rebuilt and relaunched Harness with live signed-in Claude, Codex, MiMo and Copilot
accounts, and the Plan Queue page lives in the Mac desktop app. Everything the unit and component tests can reach
(the contract, the account pool and failover selection, Copilot routing, the routing and usage checks, checker
selection, the live hold on a banned account, a pause in progress, and the page panels) is covered in-loop.

## 1. A never-use account is not used by a new worker

Steps:
1. Settings → Accounts: note the label of an account that is signed in and enabled, for example `SuasClaude`.
2. Plan Queue page → Account rules: set that account to **Never use**, save.
3. In a scratch repository with one plan document, start a run from a session that is itself on `SuasClaude`
   (or set the run's workers to Claude with no account ticked).

Expected: the worker session starts on another enabled Claude account. The run status line shows
`Account rules: never use: SuasClaude`. No new session appears on `SuasClaude`.

> Passed (2026-12-12): live, see [Fifth pass](#fifth-pass--2026-12-12-live-evidence-for-checks-1-2-4-5-6-and-8).

## 2. A starting session on a use-last account does not pass that account to the run

Steps:
1. Set the account the starting session runs on to **Use last**, save.
2. Start a run from that session, with no saved workers on the Plan Queue page.

Expected: the run's start message says the starting session's account is on the use-last list and the run picks its
own account. The worker lands on a different account.

> Passed (2026-12-12): live, see the fifth pass.

## 3. A use-last account is used only when nothing else can run

Steps:
1. Put one account (`A`) on **Use last**. Leave the others normal.
2. Force a usage limit on each other account in turn (or use accounts that are genuinely at their limit), then start
   a worker.

Expected: while another account can run, workers use it, even when `A` is close to its limit. Only when every other
account is out of usage does a worker land on `A`. Being close to a limit does not move a worker onto `A`.

> Passed (2026-12-12): both halves live. The close-to-limit half used a lowered pre-emptive threshold in the copy, not a deliberate burn of an account (see the third pass).

## 4. Adding a never-use rule mid-run holds only the affected document

Steps:
1. Start a run in a scratch repository with two plan documents, so two workers run on two accounts (one of them
   `SuasClaude`).
2. While both are working, set `SuasClaude` to **Never use** and save.

Expected: only the document whose worker is on `SuasClaude` is held, its branch and worktree are kept, and its worker
is restarted on another account. The other document keeps running on its account, untouched. The held document's
detail reads that the restart is because the account is on the never-use list.

> Passed (2026-12-12): live, see the fifth pass (two runs, one document each, so the two workers sit on two accounts).

## 5. Adding a use-last rule mid-run stops nothing

Steps: as check 4, but set `SuasClaude` to **Use last**.

Expected: no worker is stopped. The rule applies to the next session the queue starts.

> Passed (2026-12-12): live, see the fifth pass.

## 6. A never-use rule added while the run is pausing

Steps: start a run with a worker on `SuasClaude`. Press Pause, and while the pause is still saving, set `SuasClaude`
to **Never use**.

Expected: the run ends paused. Nothing restarts while it is paused. Press Resume: the document restarts on another
account from the same branch.

> Passed (2026-12-12): live, see the fifth pass.

## 7. Starting a run with a banned choice is refused with a plain reason

Steps: on the Plan Queue page, tick `SuasClaude` in the worker choices of a run, then try to save or start. The save
button is disabled and the message names the account and the never-use list.

Expected: the run does not start with that choice, and nothing is saved.

> Passed (2026-12-10); detailed record in the 2026-11-14 evidence run (check 7), re-run not needed for it.

## 8. The rule is operator-only and survives a relaunch

Steps:
1. Set a never-use rule, quit and relaunch Harness.
2. Run `$AIO_MCP settings get planQueueAccountRules` from an agent session.

Expected: the rule is still there after the relaunch (saved state). The agent can read it but
`$AIO_MCP settings set planQueueAccountRules` is refused as an operator-only key.

> Passed (2026-12-12): saved state after a real quit and relaunch, an agent reading the key with `$AIO_MCP settings get` (exit 0), and the app's own `set_setting` tool refusing the write ("Setting is read-only via tools"). `$AIO_MCP settings set` is accepted (James, 4 Dec 2026: the settings command can write every key), so "set is refused as operator-only" holds only for the `set_setting` tool, not the command. See the fifth pass.

## 9. A Copilot seat on the never-use list for a protected work folder

Steps:
1. Give a folder a protected Copilot rule (a work seat tied to the folder) and put that seat on the never-use list.
2. Start a Plan Queue run in that folder: once with Claude workers (the checker would be the folder's work seat) and once with Copilot
   workers that name no account.

Expected: the run is refused with the seat named and the never-use list given as the reason, and no session starts.

> Passed (2026-12-12): with a scratch folder and a placeholder seat in the copy, not James's real seat or a real work folder. See the third pass.

## 10. A session that a replay pool resumes on its own thread, when its account is banned

Steps:
1. Set the Claude pool to replay (Settings → Accounts). Start a run whose workers may use two accounts, so a worker starts on one of them.
2. Pause the run, put the account the worker ran on on the never-use list, and Resume.

Expected: the queue refuses to reopen the worker's own conversation on a banned account and starts a fresh worker on an allowed account, on
the same branch. Log: `Plan queue: could not reopen the worker conversation; starting fresh`.

> Failed (2026-12-12): LT-1316 (third pass; fixed, see the fourth pass)
> Passed (2026-12-12): re-run after the LT-1316 fix, see the fourth pass.

## Evidence run — 2026-11-14 (Plan Queue livetest worker)

**Build and instance.** Worktree `queue/2026-10-27-plan-queue-account-18adf5` at `f6b4f0f36` (clean; the account-rules code is already in
this base, so no code was changed). Dev app started with `dev-app.js start --port 9808 --data /tmp/aio-lt-queue-9418adf5` on the test Mac
(the runbook's route), driven over CDP with focus emulation on first (`document.hidden` was `false`). Restarted once with `stop` then
`start` on the same data folder for check 8. The packaged Harness on this Mac was not touched and no dev app ran on this Mac, so
James's "restart Harness when no sessions are live" was not used (this session is live).

**What the test Mac copy could use.** `getStartupCapabilities` showed Claude ready and Codex, Antigravity, Cursor not installed and
Copilot not signed in. The profile has one Claude account, "Existing Claude account" (`legacy`, signed in), and one placeholder each
for Codex and Copilot, none signed in. James's other signed-in accounts (SuasClaude and the rest) live on this Mac's real profile and
are not in a test Mac copy. A second sign-in cannot be created without a login, which is a credential step for James. A run also
cannot start there at all: automatic checker selection needs a second installed provider (the same wall as the 2026-11-14 ranked
routing run), and Claude is not a provider that can check itself (`sameProviderCheckerCanDiffer`). Run start is the only way to put a
worker on an account, so checks 3 to 6 could not be run. I did not put a stand-in `codex` command on the test Mac: it is shared with
other live tests' copies, and a stand-in would only fake the start check.

### Check 1 — a never-use account is not used by a new worker: PARTIAL
- Plan Queue page → Setup → Account rules, Claude "Existing Claude account" → Never use → Save. `getSetting('planQueueAccountRules')`
  returned `{ never: [{ provider: "claude", accountId: "legacy" }], last: [] }`; the page read "Saved. New Plan Queue and automation
  sessions follow these rules, and a Plan Queue session already running on a never-use account is restarted on another."
- A parent chat session on that account started a run (`planQueueStart`, workers "same as the session that starts the run"). Refused,
  no run created (`planQueueList` showed zero runs): "Plan Queue worker: every claude account this choice can use is on your never-use
  list. Untick it, or take it off the never-use list on the Plan Queue page. The run took this provider from the session that started
  it; choose Workers on the Plan Queue page, or start it from another session."
- So the rule keeps a new run off the only account when no other is allowed. **Not exercised:** the worker starting on another
  enabled account, and the `Account rules: never use: …` line in the run status. Both need a run to start, which needs a second
  signed-in Claude account and a second installed provider.

### Check 2 — a starting session on a use-last account does not pass that account to the run: PARTIAL
- Set "Existing Claude account" to Use last through `setSetting`, then started a run from the session on it. The account rules did not
  refuse it (unlike never-use): it stopped later at the checker check: "This run cannot start: no installed provider other than claude
  is available for verification (installed: claude)." No run was created.
- **Not exercised:** the start message saying the starting session's account is on the use-last list (it is returned only when a run
  starts) and the worker landing on a different account.

### Check 3 — a use-last account is used only when nothing else can run: NOT RUN
Needs several signed-in accounts and genuine or forced limits, and a run that can start. Not available on the test Mac copy.

### Checks 4, 5, 6 — mid-run ban, mid-run use-last, a ban while pausing: NOT RUN
Each needs a run with workers on two accounts (4 and 5) or on `SuasClaude` (6), restarting on another account. The copy has one
signed-in account and cannot start a run. The in-loop tests for these (`plan-queue-pause-control.spec.ts`,
`plan-queue-account-rules-live.spec.ts`) were re-run today and pass (below), but that is not live evidence.

### Check 7 — starting a run with a banned choice is refused with a plain reason: PASS
- The page cannot tick a banned account fresh: with "Existing Claude account" on Never use, Providers and accounts → Change → Workers
  "Only these, in this order" shows that account's box disabled and labelled "(on your never-use list)". Clicking it left it unticked.
- With the banned account already ticked in the saved choice (written with `setSetting('planQueueRouting', …)`, which accepts it: the
  setting itself does not refuse, run start does), the page showed "The worker choice 1 account "Existing Claude account" is on your
  never-use list. Untick it." The Save button had `aria-disabled=true` and the tooltip "Fix the routing errors shown above before
  saving." (the page marks it that way, not with a DOM `disabled` attribute). Clicking it changed nothing: the saved value was
  identical before and after.
- `planQueueStart` with that saved choice was refused, no run created: "Plan Queue worker: the claude account "Existing Claude
  account" is on your never-use list. Untick it, or take it off the never-use list on the Plan Queue page."
- Wording difference from the step: the step says to tick the account and see Save disabled. In the app the box cannot be ticked
  at all while the account is banned, and the disabled Save appears when a ticked choice already exists.

### Check 8 — the rule is operator-only and survives a relaunch: PARTIAL (saved state passes; agent refusal not run live)
- Saved state: with the never-use rule saved, ran `dev-app.js stop` then `start` on the same data folder. The relaunched app had a new
  renderer port (`localhost:55046` before, `localhost:55583` after), and `getSetting('planQueueAccountRules')` returned the same
  `{ never: [{ provider: "claude", accountId: "legacy" }], last: [] }`.
- Operator-only: a real agent chat session in the copy (Claude, yolo mode) was asked to run `$AIO_MCP settings get planQueueAccountRules --json`
  and the `settings set`. It reported `$AIO_MCP` is not set, so neither command reached Harness (exit 127). Cause is **LT-1118**
  ([register](livetest-remediation-register.md#lt-1118), already filed today): a copy started by `dev-app.js` runs with working folder `/`.
  I confirmed that here (`lsof` cwd of the copy's processes is `/`). `resolveAioMcpCliPath` looks under `process.cwd()` in a development
  run (`src/main/util/aio-mcp-cli-path.ts:40`) and the binary is in the copy's `dist/aio-mcp-cli-sea/`, and the log warns "Orchestrator-tools MCP not configured — aio-mcp SEA binary, RPC socket or instance capability missing" at `SpawnConfigBuilder` for the
  session. Not a new defect, so no new register row.
- Not run live: the agent can read the key and the `set` is refused as operator-only. The pinned unit test passed today
  (`orchestrator-settings-tools.spec.ts`, 171 tests across the six files below).

### Focused tests re-run today
`npm run test:quiet -- src/main/mcp/orchestrator-settings-tools.spec.ts src/main/plan-queue/plan-queue-account-rules-live.spec.ts src/main/plan-queue/plan-queue-routing.account-rules.spec.ts src/main/plan-queue/plan-queue-pause-control.spec.ts src/renderer/app/features/plan-queue/components/plan-queue-account-rules-panel.component.spec.ts src/renderer/app/features/plan-queue/components/plan-queue-routing-panel.component.spec.ts`:
6 files, 171 tests passed, exit 0.

### Not run here (unchanged)
The two items under "Not run here" above were not attempted.

### Third pass — 2026-12-12 (the three still-open checks)

**Authority.** James's recorded answer: one throwaway copy of Harness on this Mac, his real signed-in accounts, scratch repositories only, for this
task. The copy is on this Mac because the real sign-ins exist only here (the test Mac has one placeholder account and cannot start a run).
Nothing was written to James's real settings (the real settings file was only read, to copy the account list and its order).

**Build and instance.** Worktree `queue/2026-10-27-plan-queue-account-35f374` at `c76e07fc7` (no code change). `npm run build:main`,
`npm run build:aio-mcp-dist` and `npx ng build --configuration development` (exit 0 each); screens served by a small static server. Launched the
same way as the earlier passes: a clean environment (`env -i` keeping HOME, USER, LOGNAME, TMPDIR, SHELL, PATH), `--no-sandbox`,
`--remote-debugging-port=9857`, `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-4e35f374` holding one symlink, `claude-cli-profiles`, to the real folder.
Driven over CDP with focus emulation switched on at the start of every connection. The copy took about four minutes to show its page while the
Mac's load was above 30.

**Accounts in the copy.** Four Claude sign-ins read "authenticated": the existing sign-in (`legacy`, SuasClaude), ClaudeAdapt, ClaudeAdapt-IT and
ClaudeAdapt-3. ClaudeAdapt-2 is the account this worker runs on and was left out of the copy. Real usage when the work began (the copy's
`quotaGetAll().accountSnapshots`): ClaudeAdapt-IT 5-hour window 45% (53% a few minutes later), weekly 75%, usable; ClaudeAdapt and
ClaudeAdapt-3 weekly 100% and not usable; the existing sign-in weekly 2% and no 5-hour window. Copy-only changes (the copy's own settings):
existing sign-in set to allow-routed (it was manual-only), priority order IT first then the existing sign-in, saved worker choice
`claude / haiku` (no account named) for check 3 and `[IT, legacy]` for check 10, pool threshold and mode as stated per check. The starting
session (`lt-parent`) ran on the existing sign-in; every queue worker ran Claude `haiku` doing `sleep 20` items in scratch repositories.

### Check 3 — close to its limit does not move a worker onto the use-last account: PASS (live)
The earlier half-passes (nothing else can run: the use-last account is used; another account can run: it is used) stand from 2026-12-10.
The close-to-limit half, new today:
- No account was burned to reach a high level. ClaudeAdapt-IT was genuinely at 45 to 53% of its 5-hour window, and the pool's pre-emptive
  threshold in the copy was lowered from 99 to 40, so IT counts as "close to its limit" (`over-threshold`) exactly as an account at 90% would.
  The routing check compares the same two numbers (`provider-account-selector.ts` `usageVetoFor`); only the threshold differs from a literal 90%.
- **Control (no rule, threshold 40):** triage (00:29:10) and the worker (00:38:40; it waited while the Mac's load was above the queue's limit of
  30) both started on **legacy**: log `account_route_resolved` `profileId: legacy`, `routingSource: default`. IT was skipped as over the threshold.
- **Rule `last: [legacy]`, same threshold, fresh run, IT's 5-hour window at 53%:** triage (00:38:59) and worker `cq9yem4g3` (00:39:12) started on
  **ClaudeAdapt-IT** (`account_route_resolved` `claudeadapt-it-85e7`, twice; `listInstances` `accountProfileId` the same). The use-last account
  was not used although IT was over the threshold and the use-last account was under it.
- The two logs differ only by the rule, so the rule is what kept the worker off the use-last account. ClaudeAdapt and ClaudeAdapt-3 could
  not run (weekly 100%), so IT was the only other usable account.

### Check 9 — a Copilot seat on the never-use list for a protected folder: PASS (placeholder seat, scratch folder)
- In the copy: a Copilot account "LT work seat" (enterprise, matched-only, allow-routed, not signed in) and a **protected** path-prefix rule for the
  scratch folder `/private/tmp/aio-lt-queue-4e35f374-repo6`. `previewCopilotAccountRoute` for that folder returned that seat
  (`profile-unauthenticated`, so the folder is pinned to it). This is a licence-scoped folder as far as the queue's code can tell
  (`classifyWorkspaceScope`); it is not James's real work folder or his real Copilot seat, and no Copilot call was made.
- Baseline (no never-use rule), Claude workers: the run **started** (then cancelled).
- Seat put on the never-use list (`{ copilot, lt-work-seat }`):
  - Claude workers: `planQueueStart` refused (`PLAN_QUEUE_CHECKER_REFUSED`): "This run cannot start: no reviewer can check this: the work Copilot
    seat "LT work seat" is tied to /private/tmp/aio-lt-queue-4e35f374-repo6 and is on your never-use list. Take it off that list, or choose other
    reviewers on the Plan Queue page."
  - Copilot workers naming no account: refused (`PLAN_QUEUE_START_FAILED`): "The Plan Queue worker: this folder's Copilot account ("LT work seat")
    is on your never-use list. Name another Copilot account for the workers, or take it off the list."
- Wording difference from the step: the run is refused when it starts, with the seat reason, rather than starting and then parking an item. The
  checker is chosen at run start, so the refusal comes first.
- Not tested: the real seat and a real work folder (not needed: the rule path reads only the saved rules and the folder's routing rule).

### Check 10 — a replay pool resumes a session on its own thread when its account is banned: FAIL (LT-1316)
Setup in the copy: Claude pool `continuation: replay` (read back as `"replay"`), saved worker choice `claude / haiku / accounts [IT, legacy]`,
rule `last: [legacy]`. Scratch repository per run.
- **Run A (ban the account the worker ran on).** Worker `cn1w6sklq` started on ClaudeAdapt-IT (log 00:40:05 `claudeadapt-it-85e7`, `default`). After about
  50 s (two items written and checkpointed) I paused the run (`paused`, item `queued`, detail "Paused", no worker), set `never: [IT]`
  and resumed. Log 00:41:13: `Creating instance … resume: true` with the saved `sessionId`, then `account_route_resolved profileId: legacy,
  routingSource: persisted`. The worker `ctokygmsy` ran on **legacy**, on the same branch `queue/doc-3-a352ee`, and wrote `out3.txt` (the old
  conversation was continued, on a different account). It was **not refused**, and no "could not reopen" line was logged.
- **Run B (same, no ban, use-last on legacy).** Worker on IT; Pause; Resume with the rules unchanged: the resumed worker `cq7jqjdga` was on **legacy**
  (log 00:44: `resume: true`, `profileId: legacy`, `routingSource: persisted`). So a resumed worker goes to the use-last account while IT can run.
- **Run C (ban `legacy`, the account the resume lands on).** Worker `cs0t650sr` on IT; Pause; `never: [legacy]`; Resume. Log 00:47:14:
  `Creating instance … resume: true`, then `Plan queue: could not reopen the worker conversation; starting fresh`, then `Creating instance …
  resume: false`, `account_route_resolved claudeadapt-it-85e7 default`. Worker `cmap7vd6h` on IT, same branch `queue/doc-5-ee92c8`. This is the refusal the
  check wants, but it fired for the wrong account.
- Reading: the refusal exists and works, but the reopen always targets `legacy` (cause in LT-1316), so the account the worker really ran on
  is never checked. The check as written (ban the account the session ran on) fails.
- In-loop: `provider-account-routing-service.account-rules.spec.ts` "refuses to move a resumed thread off a never-use account when its pool
  cannot carry the thread" passes today and tests the service with a stamped persisted account, which the queue never supplies.
- Re-run after the fix: Run A should end with the "could not reopen" line, a fresh worker (resume false) on an allowed account, same branch.

### Fourth pass — 2026-12-12 (check 10 after the LT-1316 fix)

**Authority.** The same recorded answer as the third pass: one throwaway copy of Harness on this Mac, James's real signed-in accounts, scratch
repositories only, for this task. Nothing was written to James's real settings.

**Fix under test.** `src/main/plan-queue/plan-queue-spawn.ts`: the resume `createInstance` call now also passes `accountProfileId: session.accountProfileId`
(pooled providers only). Before, the resumed instance had no account stamp, so the resume preflight (`instance-spawn-preflight-chain.ts`,
`persistedProfileId: config.resume ? (config.accountProfileId ?? 'legacy')`) treated it as the legacy account. Worktree `queue/2026-10-27-plan-queue-account-35f374`
with that change; `npm run build:main`, `npm run build:aio-mcp-dist` and `npx ng build --configuration development` exit 0. Copy launched as in the third pass
(clean environment, `--no-sandbox`, `--remote-debugging-port=9857`, a data folder holding one symlink to the real `claude-cli-profiles`), driven over CDP with
focus emulation on (`document.hidden` was `false`). Copy-only settings: four Claude accounts (existing sign-in `legacy`, ClaudeAdapt, ClaudeAdapt-IT, ClaudeAdapt-3),
priority IT then `legacy`, Claude pool `continuation: replay` (read back as `"replay"`), saved worker choice `claude / haiku / accounts [IT, legacy]`, rule
`last: [legacy]`. A run reads a five-step plan (`sleep 20` then write a file) in a scratch repository; its starting session ran on ClaudeAdapt-IT. The run
waited about eight minutes to start because the Mac's five-minute load average was above the queue's 30 limit (a gate, not a fault).

- **Run A (ban the account the worker ran on): PASS.** Worker `csnomeg6i` started on ClaudeAdapt-IT (`account_route_resolved … claudeadapt-it-85e7`,
  `routingSource: default`) and wrote `out1.txt` to `out3.txt`. Pause (run `paused`, item `queued`, detail "Paused", no worker). Rules set to `never: [IT]`. Resume.
  Log 00:39:23: `Creating instance … resume: true`, then `account_route_blocked provider claude, profileId claudeadapt-it-85e7, failureCode automation-disallowed`,
  then `Plan queue: could not reopen the worker conversation; starting fresh`, then `Creating instance … resume: false` and `account_route_resolved profileId legacy,
  routingSource default`. The fresh worker `cetptieuw` ran on `legacy` (the only other account the run allows), on the same branch `queue/lt-ten-c98592`
  (`git worktree list` shows one worker worktree on that branch), and the run carried on to the verify step. The third pass's failure (resumed on `legacy`
  with no refusal and no "could not reopen" line) is gone.
- **Run B (no ban, use-last on `legacy`): PASS.** Worker `csu3uv21z` on ClaudeAdapt-IT wrote `out1.txt` and `out2.txt`. Pause; Resume with the rules unchanged.
  The resumed worker `chgbx58pq` was reopened with `resume: true` and ran on **ClaudeAdapt-IT** (`account_route_resolved … claudeadapt-it-85e7, routingSource: persisted`),
  not on the use-last `legacy` account; it kept the same branch `queue/lt-ten-c9f06b` and carried on to `out4.txt`.
- Both acceptance lines of LT-1316 hold: a resumed worker is on the account it ran on, and with that account banned the reopen is refused and a fresh worker
  starts on an allowed account.
- In-loop: `plan-queue-spawn.spec.ts` gained "reopens the conversation on the account it ran on" and "does not name a pool account for a resumed worker with no recorded
  account" (45 passed before them, the file passes after); `npm run checks` (typecheck, typecheck:spec, lint, max-LOC, ui-hints, build:main, build:renderer) exit 0;
  `npm run test:quiet` full suite: 4296 files, 57609 tests passed.
- Not tested: a Claude pool in `shared-store` mode on this path (the persisted-account stamp does not read the pool mode; the third pass's service-level spec covers the
  shared-store move), and a Codex or Copilot worker resume.

**Cleanup (fourth pass).** Runs cancelled; the copy closed through the debugging port (`Browser.close`; nothing answers on 9857, no Electron process left); the static
server stopped. Deleted: the copy's data folder (symlink removed with `rm`, not `rm -r`), the three scratch repositories, helper scripts and build logs, and the transcript
folders the copy wrote for these scratch folders under `~/.claude/projects` (names containing `aio-lt-queue-4e35f374` only; none left). No real setting was changed.

### Fifth pass — 2026-12-12 (live evidence for checks 1, 2, 4, 5, 6 and 8)

**Why.** The verifier (round 2) found checks 1, 2, 4, 5, 6 and the agent-read half of 8 marked passed with no current dated record. They were re-run live and recorded here. Checks 3, 7, 9 and 10 keep their records above.

**Authority and instance.** James's recorded answer: one throwaway copy of Harness on this Mac, his real signed-in accounts, scratch repositories only, for this task. It is on this Mac because the real sign-ins exist only here. Worktree `queue/2026-10-27-plan-queue-account-35f374` (HEAD `46488dbac`, no code change); `npm run build:main`, `npm run build:aio-mcp-dist` and `npx ng build --configuration development` exit 0. Launched like the third and fourth passes: clean environment (`env -i`), `--no-sandbox`, `--remote-debugging-port=9857`, data folder `/tmp/aio-lt-queue-4e35f374` holding one symlink to the real `claude-cli-profiles`, working folder the worktree (so `$AIO_MCP` exists in sessions), screens from a small static server. Driven over CDP with focus emulation on (`document.hidden` false). First-run setup and the role-choice box dismissed. Nothing written to James's real settings.
In the copy only: Claude accounts `legacy` ("Existing Claude account", the starting session's account), ClaudeAdapt, ClaudeAdapt-IT, ClaudeAdapt-1 and ClaudeAdapt-3 (ClaudeComTech, the account this worker runs on, left out), all allow-routed. ClaudeAdapt had no usage left until 14 Dec ("claude (haiku) has no usage left until 14 Dec, 17:00"), so only `legacy` and ClaudeAdapt-IT could run workers. Queue workers were Claude `haiku` doing `sleep` steps in scratch repositories; the starting session `lt-parent` ran on `legacy`. Rules were set through the Plan Queue page (Setup, Account rules, radio, Save) and read back with `getSetting`. Mac load was 10 to 70 during the pass.
**Deviation for checks 4 to 6.** A single run with a saved or inherited worker choice puts every worker on the same account (a two-document run started both on `legacy`). To get two workers on two accounts, each of those checks used two runs of one document each: run A with workers allowed `[legacy, IT]` (lands on `legacy`), run B with workers allowed `[IT]`. The never-use hold reads every live queue session across runs (`plan-queue-account-rules-live.ts` `liveSessions()`), so the behaviour tested is the same.

**Check 1: PASS.** Starting session on `legacy`; `legacy` set to Never use on the page (status "Saved. New Plan Queue and automation sessions follow these rules…"); run `b34aaa75` started from that session. Start reply `accountNotes`: "The starting session's account "Existing Claude account" is on your never-use list, so the run picks its own account." The worker `csdfh4ba3` ran on **ClaudeAdapt-IT** (`account_route_resolved … claudeadapt-it-85e7`; triage on ClaudeAdapt); no new session on `legacy` (only the starting session). The starting session called `plan_queue_status`: `"accountRules":"never use: Existing Claude account"`. Run cancelled afterwards.

**Check 2: PASS.** `legacy` set to Use last on the page; run `fdb5ba05` started from the session on `legacy` with no saved workers. Start reply `accountNotes`: "The starting session's account "Existing Claude account" is on your use-last list, so the run picks its own account." `startingSessionRoute` still names `legacy`, but the run's workers were Claude haiku with no account named; the worker `cqpqr4vd6` ran on **ClaudeAdapt-IT**.

**Check 4: PASS.** Both workers up at 03:30:10: run A (`3bffe363`) worker `cgg86f2to` on `legacy`, run B (`c0bec239`) worker `cguxr7kma` on IT. `legacy` set to Never use on the page. Item events (`plan_queue_item_events`) for A: worker session ended 03:30:49; 03:30:51 working to queued with detail "Restarting on another account: this account is on your Plan Queue never-use list."; a new worker started (`c4lx6mk2n`, ended at once) and then `csjln1d96` on IT. Log: `account_route_blocked … automation-disallowed`, then "Plan queue: could not reopen the worker conversation; starting fresh". Branch `queue/doc-1-6d095f` and its worktree stayed (`git worktree list` in the scratch repository; the first worker's `out1-1.txt` was in it). Run B: no event after its session start; worker `cguxr7kma` still busy on IT on its own branch `queue/doc-1-409db4`.

**Check 5: PASS.** Run A (`9b427068`, worker `c39wq6qw7` on `legacy`) and run B (`b702774b`, worker `cqytxgeb8` on IT) both working at 04:57:51. At 04:58:25 `legacy` set to Use last on the page. Re-read at once and 20 s later: both workers unchanged and busy, no item event after the session starts. Nothing stopped.

**Check 6: PASS.** Run A paused at 04:58:54 (`planQueueControl` pause took 3.1 s) and `legacy` was set to Never use on the page in the same call, about 0.7 s after the pause began, so while it was still saving. Run A ended `paused`, item `queued`, detail "Paused", no worker; nothing restarted over the next minute. Resume at 04:59:53: log "could not reopen the worker conversation; starting fresh", a new worker `c75i8ggco` on **IT**, same branch `queue/doc-1-40a246`. Run B's worker untouched.

**Check 8: PASS (agent half re-run live).** Rule never-use `legacy` saved. From an agent session (Claude, yolo) in the copy: `$AIO_MCP settings get planQueueAccountRules --json` exit 0, `value` `{"never":[{"provider":"claude","accountId":"legacy"}],"last":[]}`, `writable: false`, `policyTier: "read-only"`; `$AIO_MCP settings set planQueueAccountRules '<same value>' --json` exit 0 (accepted, as the command may write every key since 4 Dec); the app's own `set_setting` tool with `{"never":[],"last":[]}` answered "Setting is read-only via tools: planQueueAccountRules" and the saved value was unchanged. The copy was then quit through the debugging port and started again on the same data folder: `getSetting('planQueueAccountRules')` returned the same rule, and a new agent session's `$AIO_MCP settings get` returned it too (exit 0). Not a defect: the `writable`/`policyTier` flags describe the `set_setting` tool's policy, not the privileged command.

**Cleanup (fifth pass).** All runs cancelled, sessions ended, copy closed through the debugging port, static server stopped; the copy's data folder (symlink removed first), nine scratch repositories, helper scripts and the transcript folders the copy wrote for those scratch folders under `~/.claude/projects` were deleted. The generated Codex protocol file the build rewrote was reverted. No real setting changed.

### Cleanup (third pass)
All runs cancelled; the copy was closed through the debugging port (`Browser.close`; nothing answers on 9857, no Electron or `claude` process left);
the static server stopped. Deleted: the copy's data folder (symlink removed with `rm`, not `rm -r`), six scratch repositories, helper scripts and logs,
and the transcript folders the copy wrote for these scratch folders under each real Claude account home's `projects/` and `~/.claude/projects`
(names containing `aio-lt-queue-4e35f374` only; none left). `src/main/cli/adapters/codex/generated/app-server-protocol.gen.ts`, which the copy
rewrote on start (a Codex version string), was reverted. No real setting was changed. The stray bare Electron from the first pass is gone.
The build output under `dist/` is ignored by git and is removed with the worktree.

## Still open

- Nothing. All ten checks pass (check 10 after the LT-1316 fix, fourth pass). Nothing needs James.
