# Capability repair cd33bb0f: `account_trial` (reserve accounts, start a chat on one, restore), live checks

Status: all checks 0-6 passed. Checks 1-6 passed 2026-12-08; check 0 failed 2026-12-09 on LT-1139 (deferred-permission resume) and PASSED 2026-12-11 on a rebuilt test Mac copy after that repair landed in this branch (see the 2026-12-11 section). No open defects. Root-owned active live-test document; only the queue coordinator may close it.
Prerequisites: the change landed and an app copy built from it. Run on a disposable copy only
(`node scripts/remote-checks/dev-app.js start --port <owned-port> --data /tmp/aio-lt-account-trial --needs claude`) on the
Windows PC or the test Mac; never against James's own app or his real account settings. The calling session must be a
live, active local session in that copy (every orchestrator tool is refused with "unknown orchestrator-tools instance"
for any other session; call `list_remote_nodes` first as a control). Check the copy's build contains
`src/main/providers/account-pool/account-trial-lease-service.ts` before starting.
Owner: [capability repair plan](capability-cd33bb0f-a777-4078-9e83-728e0fd3ee60_plan.md).
Remediation flow: [campaign runbook](livetest-campaign-runbook.md),
[standing register](livetest-remediation-register.md). Register a reproduced defect there; do not reopen a closed plan.

Fixture accounts (in the copy only, over its page with `electronAPI`): `acknowledgeProviderAccountOwnership('claude')`, then
`createProviderAccount({provider:'claude', label:'LT trial A', automationPolicy:'disabled'})` and
`createProviderAccount({provider:'claude', label:'LT trial B', automationPolicy:'allow-routed'})`. They are not signed in.
Read policies back with `listProviderAccounts('claude')`. None of this touches a real account.

## 0. Approval path in an ordinary session

- [x] From an ask-first (not Auto-approve) live Claude session in the copy, call `account_trial {action:"status"}`, approve its
  waiting card once.
- Expected: the call runs after the one approval and returns an empty lease list (no "unknown orchestrator-tools instance").
  Why: the restarted session replays the approved call while the session is still marked restarting.
- Why deferred: needs the rebuilt app and a person-approved card (round 1 of verification failed here).

## 1. Reserve saves, sets manual-only and logs

- [x] `account_trial {action:"reserve", profiles:[A, B]}` (provider `claude`, ids from the list), then `status`.
- Expected: receipt shows `previousPolicy` `disabled` and `allow-routed`, both now `manual-only` in
  `listProviderAccounts`; `status` shows `restoreTo` `disabled` / `allow-routed`; the copy's `app.log` has an
  `account_trial reserved` line with both ids. `<data>/account-trial-leases.json` exists.
- Why deferred: needs a rebuilt app and a live session calling the tool.

## 2. A chat starts on the named account, or is refused with a plain reason

- [x] `account_trial {action:"start_session", leaseId, provider:"claude", profileId:A, prompt:"say ok"}`.
- Expected: either a session whose `accountProfileId` is A (read with `read_session`), or, because the fixture is not
  signed in, an error beginning "The session could not start on that account" that names the reason and leaves no
  session behind (the account route is only checked in the session's background start, which the tool waits for, up to
  120 seconds); the lease is still listed by `status` either way. An
  account outside the lease (a third fixture, or `codex` `legacy`) is refused with "not part of this lease".
- Why deferred: needs the rebuilt app; sign-in state of the copy decides which of the two outcomes is seen.

## 3. Release restores and stops sessions

- [x] `account_trial {action:"release", leaseId}`.
- Expected: `complete: true`, `restored` for both; `listProviderAccounts` shows `disabled` and `allow-routed`; any
  session from check 2 is stopped; `status` is empty and the lease file lists no leases.
- Why deferred: needs the rebuilt app.

## 4. Cancel: the owning session ends

- [x] Reserve again, then end the calling session (terminate it). Wait up to 40 seconds.
- Expected: both policies are back to their saved values with no further call; `app.log` has an `account_trial ended`
  line with reason `owner-gone`.
- Why deferred: needs the rebuilt app and a second session to read the result.

## 5. Recovery: the app restarts with a lease open

- [x] Reserve, then stop the copy with `dev-app.js stop --port <owned-port>` and start it again with the same `--data`.
- Expected: `listProviderAccounts` shows the saved policies on first read, and `app.log` shows an `account_trial ended`
  line with reason `startup` (or `released` by the shutdown hook). For a harder case, kill the copy's process instead
  of stopping it; the restart must still restore.
- Why deferred: needs the rebuilt app and a restart of the owned copy.

## 6. A hand edit during a lease is respected

- [x] Reserve A, change A's policy to `allow-routed` with `updateProviderAccount`, then release.
- Expected: A's outcome is `left-changed-by-someone-else` and its policy stays `allow-routed`.
- Why deferred: needs the rebuilt app.

## Cleanup

Release any lease, `dev-app.js stop --port <owned-port>`, delete `/tmp/aio-lt-account-trial`. The MiMo "subs" account is
not in Harness; this repair does not create it, so that arm of the originating check stays blocked until James adds it.

## Evidence run — 2026-12-08

Build: queue worktree tree `19e3c7d35ab3cb314ff3b6918d830d19c64649f6` (contains `account-trial-lease-service.ts`), dev copy on the
test Mac (`ct-test-mac`), port 9727, data `/tmp/aio-lt-queue-242b5920`, started with `--needs claude`. Fixtures made in the copy
only: `lt-trial-a-9107` (A, `disabled`) and `lt-trial-b-ef4d` (B, `allow-routed`), not signed in.
Caller: a disposable ask-first **Codex** session in the copy (Claude is not signed in there). Its tool bridge was driven by
speaking the orchestrator-tools RPC as that session (runbook method; `list_remote_nodes` first as the control, answered
`totalCount 0` for caller `x9j8nxjgn`). No real account, no James app touched.

- **Check 0: OPEN, not run.** The copy reports `provider.claude` "Claude isn't signed in" (`problem: not-signed-in`, read twice,
  04:16 and after the restarts). The check is about the Claude print-mode deferred-permission replay with a person-approved
  card; a Codex session does not exercise that path and a scripted stand-in would not either, so nothing was substituted.
  Needs a copy with a signed-in Claude (test Mac sign-in, or `--mac`, which this unattended run may not use). Reported as a
  setup gap.
- **Check 1: PASS.** `reserve` returned `previousPolicy` `disabled`/`allow-routed`, both `policy manual-only`;
  `listProviderAccounts` read `manual-only` for both; `status` showed `restoreTo` `disabled`/`allow-routed`;
  `account-trial-leases.json` existed (mode 600, one lease, `originalPolicy` saved); `app.log`:
  `account_trial reserved ... from disabled to manual-only ... from allow-routed to manual-only` with both ids.
- **Check 2: PASS (second outcome).** `start_session` on A returned in 2 s:
  "The session could not start on that account: The LT trial A account needs sign-in. Open Settings → Accounts and sign in
  again." `listInstances` showed only the owner session (no session left behind); `status` still listed the lease. `codex`
  `legacy` and `claude` `legacy` were each refused: "The ... account "legacy" is not part of this lease." The first outcome
  (a session with `accountProfileId` A) was not seen because the fixture is unsigned, as the check allows.
- **Check 3: PASS.** `release` → `complete: true`, A `restored` to `disabled`, B `restored` to `allow-routed`; policies read back
  `disabled`/`allow-routed`; `status` `leases: []`; lease file `"leases": []`; log `account_trial ended ... reason released`.
  "Any session from check 2 is stopped" had nothing to stop (check 2 left no session).
- **Check 4: PASS.** Reserved (both `manual-only`), `terminateInstance` on the owner at 04:19:00; the first poll 5 s later
  already read `disabled`/`allow-routed`; lease file empty; log `account_trial ended ... reason owner-gone ... restored`.
- **Check 5: PASS, both cases.** (a) Reserved, `dev-app.js stop`, `start` with the same `--data`: first read after restart
  `disabled`/`allow-routed`, lease file empty, log `account_trial ended ... reason startup` (the stop did not release it
  itself). (b) Reserved again, verified the pid was the copy's Electron main (command line and `AIO_DEV_USER_DATA_PATH` matched),
  `kill -9`, `start` again: policies `disabled`/`allow-routed` on first read, log `account_trial ended ... reason startup`.
- **Check 6: PASS.** Reserved A only (`manual-only`), `updateProviderAccount` set A to `allow-routed`, `release` →
  `outcome: left-changed-by-someone-else`, `currentPolicy: allow-routed`; read back `allow-routed`.
- **Defects:** none reproduced; nothing added to the remediation register.
- **Cleanup:** owner sessions terminated, helper scripts and work folder removed on the test Mac, copy stopped
  (`stop` answered "stopped", CDP port closed). The data folder under `/tmp` on the test Mac stays until that computer clears
  `/tmp`; it holds only fixtures and logs (no secrets). The MiMo "subs" arm remains blocked as already noted.

## Evidence run — 2026-12-09 (check 0 only)

Build: queue worktree tree `311eeb2d7d4f482a5bf9cf9e9ed211b6eacc5a2f` (contains `account-trial-lease-service.ts`), dev copy on the test Mac
(`ct-test-mac`), port 9727, data `/tmp/aio-lt-queue-242b5920`, started `--needs claude --mac --remote-only` (no browser or window on James's Mac).
The setup gap from 2026-12-08 is gone: `getStartupCapabilities()` now reports `provider.claude` **ready** ("Claude is ready", overall `healthy`).
Sessions were created in the copy with `createInstance({provider:'claude', yoloMode:false})` over CDP (focus emulation on); the permission card was read from
`onInputRequired` and answered with `respondToInputRequired(..., 'allow', 'once')`, which is what the card's "Allow this once" button calls.

- **Check 0: FAIL (defect LT-1139, already filed; recurrence recorded there).** Session `c1n5z7ysk` (ask-first Claude) was asked to call `account_trial {action:"status"}`.
  The card "Claude wants to run mcp__orchestrator__account_trial" appeared at 00:51:08Z (`tool_input {"action":"status"}`, `permissionMode workspace_write`,
  default action `ask`). I allowed it once at 00:51:50Z. The call did not run: `respondToInputRequired` returned `INPUT_REQUIRED_RESPOND_FAILED`
  "Native resume did not stabilize after deferred permission" at 00:51:57Z, the session went to `error`, and the copy's `app.log` has no `account_trial reserved`
  line for it. Log order: `Resuming after deferred permission` (00:51:50.767), old process `exitCode 143` / `Adapter exited during a recovery respawn`
  (00:51:52.190), `Native resume attempted but unconfirmed within probe window; treating as inconclusive` (00:51:57.291), `Failed to resume after deferred
  permission` (00:51:57.294). Because it never reached the replayed call, the thing check 0 exists to test (the replayed call being accepted while the instance is
  marked restarting, i.e. no "unknown orchestrator-tools instance") was **not exercised**; neither a pass nor a regression of the round-2 fix is shown.
- **Repeats and controls** (all `yoloMode:false`, same copy): `celfja974`, `account_trial` allowed straight away: same failure after 5.9 s. `c84yjwbb2`, `Bash`
  `echo lt-control-ok` allowed straight away: same failure after 5.9 s. `c4p3g216p`, Bash allowed after a 30 s wait: same failure after 5.5 s. `c07h3lcri`, Bash
  allowed after 2 s: same failure (00:55:33Z). Five of five deferred-permission resumes failed, with and without a delay, for an MCP tool and for Bash. The
  copy's `app.log` has 10 `Native resume did not stabilize` lines in all (two lines per failure: the handler's and the request reply's).
  This differs from the 14 November note in LT-1139 (Bash resumed cleanly there), so the fault is wider than MCP cards, or has regressed, or the test Mac's Claude
  CLI differs; which of these is not established. I did not measure whether the replacement process was alive at the 5 s mark (one attempt to sample processes
  missed the window), and nothing was changed to test a fix: repairing it is outside a live-check worker's remit.
- **Defect:** LT-1139 (existing row; no new identifier reserved). Index row and section updated in the standing register in the queue worktree with this recurrence.
- **Gap report:** none filed. The "signed-in Claude copy" gap behind capability repair `5a549a21` no longer holds (Claude was ready on the test Mac this time), so that
  repair has nothing left to add; the blocker is now the product defect above, not a missing control.
- **Needs James:** no. Remaining action is an engineering repair of LT-1139 (deferred-permission resume in `deferred-permission-handler.ts` / `waitForResumeHealth`),
  then rerun check 0 on a rebuilt copy.
- **Cleanup:** all five sessions terminated (`listInstances` empty); the copy is stopped before this item ends; owned helper scripts under `/tmp/aio-lt-q242` on this
  Mac removed. The copy's data folder on the test Mac (`/tmp/aio-lt-queue-242b5920`, plus `-work`) holds only fixtures and logs, no secrets.

## Evidence run — 2026-12-11 (check 0 only)

Build: queue worktree tree `975575953a11d8499f2e4b03627acb727aa24619` (merged main, includes the LT-1139 repair from capability repair `5a549a21`: an
alive-but-unconfirmed resume is `inconclusive` and no longer fails the replay, `deferred-permission-handler.ts:395-403`). Dev copy on the test Mac
(`ct-test-mac`), port 9727, data `/tmp/aio-lt-queue-242b5920`, started `--needs claude --mac --remote-only` (nothing on James's Mac). The copy's
`getStartupCapabilities()` reported `provider.claude` **ready**. Focus emulation was on (`document.hidden` false) before any call. The same data folder
was reused from 9 December, so its `app.log` still holds that day's 10 failure lines (timestamps 1796777xxx); all later lines below are this run's.

- **Check 0: PASS.** Fresh session `c52delkng`, `createInstance({provider:'claude', yoloMode:false})`, first message asking for one
  `mcp__orchestrator__account_trial {"action":"status"}` call. The card "Permission required: Claude wants to run mcp__orchestrator__account_trial"
  arrived via `onInputRequired` (`tool_input {"action":"status"}`, `permissionMode workspace_write`, default action `ask`); status
  `waiting_for_permission`. I answered it once with `respondToInputRequired(..., 'allow', 'once')` (what "Allow this once" calls) at 04:01:56Z. The reply was
  `{success:true, responded:true, resumed:true}` after 1.6 s (it was `INPUT_REQUIRED_RESPOND_FAILED` after about 6 s on 9 December). `app.log`:
  `Resuming after deferred permission` (toolName `mcp__orchestrator__account_trial`), then `Resumed after deferred permission successfully` (pid 38353) 1.6 s
  later. The session ran the tool and went `idle`; its answer was `{"leases":[],"otherActiveLeases":0}`, an empty lease list, so the replayed call was
  accepted while the instance was marked restarting. No "unknown orchestrator-tools instance" in the log (0 matches) and no new "did not stabilize" line.
- **Not run this time:** a Bash control and the other 9 December repeats; the one MCP-tool card is the check as written, and the repair's own live
  verification (register LT-1139) already covers Bash.
- **Defects:** none new. LT-1139 is already marked fixed in the register; this run is a further live confirmation, so the row is unchanged.
- **Cleanup:** session terminated (`listInstances` empty), copy stopped (`stop` answered "stopped", debugging port closed), helper scripts and scratch log
  removed. The copy's data folder on the test Mac (`/tmp/aio-lt-queue-242b5920`, plus `-work`) holds only fixtures and logs, no secrets, and goes when that
  computer clears `/tmp`. No leases were created. The MiMo "subs" arm of the originating check stays blocked as already noted.

> Closure history: `capability-cd33bb0f-a777-4078-9e83-728e0fd3ee60_livetest_history_eef88c1969450d90a0a2d8aff9eda820da3e21a247fab1732c9cc705c3dbbf1f_completed.md`.
