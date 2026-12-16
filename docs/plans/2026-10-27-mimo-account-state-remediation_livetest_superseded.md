# MiMo account-state remaining live acceptance

> **Superseded 30 Nov 2026:** James decided to stop using MiMo, so this document is closed without running its remaining work or checks. Nothing in it was verified by this closure; the code already on `main` is unchanged.

Status: OPEN, updated 2026-11-14 (after verifier round 2 of the latest resume: the two build commands were re-run and their output saved as receipts; earlier, after round 3, link fixes only; the Windows inspection receipt was added in a later resume; this branch's register rows were renumbered because LT-1118 and LT-1119 already belonged to other defects). Section 1: three of four items pass with receipts; the
"header and composer both show B" item stays open because the header has no account chip by design (LT-1123).
Section 2: inspection done; execution cases need James to authorise a sign-in on `windows-pc` (it has 0 credentials).
Section 3: open (A has no readable console). Section 4: the dev-app capture passed, but the item asks for the installed
app, which was not exercised, so it stays open; the "report HTTP as unavailable" item passes. Hibernated-session
follow-ups are registered as LT-1122 and LT-1124 (LT-1124 was a stale build; source already guards it). The
coordinator owns completion renames.

Plan: [account-state remediation](2026-10-27-mimo-account-state-remediation_plan_completed.md).
Original campaign: [MiMo multi-account live checks](2026-10-10-mimo-multi-account_livetest_superseded.md).
Remediation flow: [campaign runbook](livetest-campaign-runbook.md). Any newly reproduced
product defect must be registered in [the remediation register](livetest-remediation-register.md)
with observed behaviour, root cause, required behaviour and acceptance. Per-check evidence
belongs here; rename this file only after every check passes. The queue coordinator owns
completion renames. Do not extend completed plans.

Prerequisites: the queue's independently verified change must be in the installed Harness
instance; leave ongoing sessions running until an authorised restart/install is available.
Use only Windows PC Browser Gateway for browser interactions, with worker/channel health
preflight. No local Mac browser or desktop permission is implied. Use existing credentials
through documented CLI/secure-fill routes, without printing or transferring keys.

## 1. Paid continuation after switch and wake

- [x] Establish an account with usable allowance. (2026-11-14: B has allowance, A is still refused; see the evidence run.) The 2026-11-03 isolated real request on
  `xiaomi-token-plan-ams/mimo-v2.6-pro` returned `Internal error: quota exhausted`. This
  establishes only that account's refusal, not another account's current allowance.
- [ ] In a MiMo conversation, choose Low effort, create a user/assistant history marker,
  explicitly switch A to B, then immediately hibernate and wake before sending another turn.
  Check the header and composer native selection both show B, the logical MiMo model stays
  selected, Low remains selected, and history survives. Send a tool-using continuation and
  ask for the marker; verify the native executing account and the corresponding console's
  usage change, not merely the displayed logical model.
  (2026-11-14: everything here passed except "the header ... shows B": the header has no account chip
  by design, LT-1123; A's console is unreadable so "A did not move" rests on the native record. Left open
  until LT-1123 is decided and the check is reworded or the chip restored.)
- [x] Repeat with a real quota-triggered switch; verify the same native process survives the
  in-place switch and the interrupted message completes on the authenticated alternative.
- [x] Check respawn fallback and restart/resume with the current account and history.

Expected: a successful paid response uses B; no turn is sent under A after the handoff, and
native resume uses the retained conversation. No missing allowance is represented as zero.
Reason deferred: successful paid execution requires usable external allowance. Current code,
real lock-held continuity/disk persistence, hibernate/wake, model/effort spawn options and
native cursor preservation were exercised locally; those checks are not deferred.

## 2. Windows account execution

- [x] Inspect the current worker build and current local sign-in state first; do not reuse
  October's inventory as a current observation. If deployment/restart is required, obtain
  authority for that external change and use the normal pipeline.
- [ ] Run original campaign check 6 in full: positive account execution, worker-local
  alternative admission and automatic handoff, controller-missing alternative, and rejection
  when the alternative is absent from the worker. Use the supported secure credential route.

Expected: routing uses the executing worker's actual authenticated account; a rejected
alternative produces no successful switch notice or resend. Reason deferred: external worker
and authenticated worker-local accounts are required. This task does not authorise a worker
deployment, secret transfer, console sign-out or subscription purchase.

## 3. Independent allowance sessions

- [ ] Run original campaign check 7 with two independently authenticated console sessions:
  compare displayed numbers, close/sign-out isolation only when authorised, remove/reassociate
  one account, refresh races, compensation allowance and pre-emptive selection.

Expected: each account's figures derive only from its own authenticated console association.
Reason deferred: independent external usage sessions and their allowance are required.
An absent session alone is not evidence that a human must type credentials; investigate the
authorised saved-login and secure-fill routes first.

## 4. Installed-app provider-event capture

- [ ] Enable the existing provider-event recording setting and run a real failed MiMo prompt
  in the rebuilt installed app. (2026-11-14: captured in a dev app built from this worktree, with the
  expected shape; the installed Harness has not been rebuilt or exercised, so this stays open.) Read its `provider_event_captures` row. Expect raw payload
  `cause.transport = acp-jsonrpc`, the actual JSON-RPC id/code/message, and every safely
  redacted field supplied in `error.data`. Restore the original recording setting afterwards.
- [x] Report the upstream HTTP status/body as unavailable if ACP does not supply them.
  Do not infer HTTP 429 from JSON-RPC -32603 or copy native-store fields into a claimed ACP
  payload. If exact upstream HTTP fields become required, implement a separately supported
  transport with its own credentials/redaction/retention review before claiming them captured.

Current evidence: OpenCode 1.19.5 supplied `error.code = -32603`, message
`Internal error: quota exhausted`, and `data = {service: session, errorName: APIError}`;
it supplied neither HTTP status nor body. The supported transport decision is to retain
that ACP envelope, not invent missing upstream data. Real adapter-to-capture-service-to-SQLite
regressions verify both this observed shape and redaction of supplied HTTP data.
Reason deferred: validating the installed app requires its rebuilt version and a live
provider failure. The transport capture and durable pipeline checks already ran locally.


## Evidence run — 2026-11-14 (queue resume: MiMo allowance available)

Outcome: **OPEN. Section 1: three of four items PASS, the header-and-composer item stays open (LT-1123). Section 4: the
dev-app capture PASSED and the "report HTTP as unavailable" item passes, but the installed-app item is open. Section 2
PARTIAL (inspection only), section 3 OPEN.** Receipts: [2026-11-14 evidence](2026-10-27-mimo-account-state-remediation_evidence/2026-11-14-queue-b68b2497/observations.md)
(an index of every file; the folder is gitignored and sits in the root checkout). No product code changed. After verifier round 1 three register rows were filed (LT-1123, LT-1122, LT-1124).

### Setup

Worktree `build:main` and `build:aio-mcp-dist` exit 0 (receipts with full output and exit codes: [build:main](2026-10-27-mimo-account-state-remediation_evidence/2026-11-14-queue-b68b2497/build-receipt-build-main.txt), [build:aio-mcp-dist](2026-10-27-mimo-account-state-remediation_evidence/2026-11-14-queue-b68b2497/build-receipt-build-aio-mcp-dist.txt), re-run 2026-11-14T16:43Z at commit 5ba2bdc8a). Dev app on profile `/tmp/aio-lt-queue-b68b2497`, debug port 9705, renderer 14905
(`ng serve --prebundle=false`), Electron `--no-sandbox --disable-gpu`, focus emulation on before every DOM read. Run **on this Mac**, not
the test Mac, because the MiMo coding sign-ins are in this Mac's OpenCode store and the test Mac has none (and no key was moved).
Throwaway profile settings only: `pauseOnVpnEnabled` false, `thinClientWsEnabled` false, `recordProviderEvents` true; the signal fence stayed
on and the app ran under it with those flags. Accounts seeded by name: `MiMo Test A` (legacy, Europe) and `MiMo Test B` (`comtechspare-f7a6`,
Europe); the ownership confirmation was acknowledged in the throwaway profile (both are James's own accounts, as recorded on 2026-11-12).
James's readiness answer ("a MiMo account has allowance") held: **B has allowance; A is still refused with `quota exhausted`.**

### Section 1: paid continuation after switch and wake

- **Allowance, and a real quota-triggered switch.** A new session on the default route (account A, Low effort) got one prompt. A refused
  it, the transcript showed the usage-limit notice, then `[System: Account switched: MiMo Test A → MiMo Test B (usage limit)...]`, and the
  held prompt was answered (`PONG`) on B. Native process id 2463 before and after: the in-place switch, no respawn; effort stayed `low`
  ([receipt](2026-10-27-mimo-account-state-remediation_evidence/2026-11-14-queue-b68b2497/check1-quota-switch-first-prompt.json)).
- **Which account executed (native proof).** OpenCode's own record of the session
  ([rows](2026-10-27-mimo-account-state-remediation_evidence/2026-11-14-queue-b68b2497/check1-native-session-rows.json)): the first assistant
  message is `xiaomi-token-plan-ams` with APIError and 0 tokens; every later message is provider `aio-mimo-comtechspare-f7a6`, variant `low`.
  So no turn ran under A after the handoff and the native Low setting survived the switch.
- **Explicit switch, then immediate hibernate and wake.** A has no allowance, so the history marker had to be written on B (the A to B step
  uses B to A to B explicit switches, each writing an `Account switched ... (switched by you)` note with the pid unchanged). Directly after the
  second switch the session was hibernated (pid cleared) and woken: account B kept, new pid 37705, effort Low, logical model
  `xiaomi-token-plan-ams/mimo-v2.6-pro` kept, full transcript kept
  ([receipt](2026-10-27-mimo-account-state-remediation_evidence/2026-11-14-queue-b68b2497/check1-switch-hibernate-wake.json)). DOM after wake
  ([receipt](2026-10-27-mimo-account-state-remediation_evidence/2026-11-14-queue-b68b2497/check1-dom-after-wake.json)): the composer chip's select
  shows `MiMo Test B` (options A and B), the model label `MiMo-V2.6-Pro` and `Thinking: Low`. **The session header has no account chip**
  (`headerChips: 0`): that is deliberate in this tree (`instance-header.component.spec.ts:99-107` asserts the one-row header has none), so the
  "header and composer" requirement is **not met as written**; only the composer shows B. Registered as LT-1123 (reword the check or restore the chip).
- **Tool-using continuation after the wake.** A bash-tool turn (`cat note.txt`) ran and the reply referred to the earlier chat messages. The
  model declined to repeat the marker project name as a "legitimate" name, calling it a prompt-injection pattern, but it named both markers, so
  history did survive ([receipt](2026-10-27-mimo-account-state-remediation_evidence/2026-11-14-queue-b68b2497/check1-tool-continuation.json)); the
  transcript and the native rows hold the same messages.
- **The paying console moved.** B's Xiaomi console is signed in on `windows-pc` (found through the Browser Gateway, read only; B identified by
  matching the masked key start and end against the local B key with a script that printed only true/false). Plan usage read 14,059,836,712
  of 82,000,000,000 credits, I sent one more bash-tool turn on B at 06:43:41Z, and the next read was 14,060,543,812: **+707,100 credits**
  ([receipt](2026-10-27-mimo-account-state-remediation_evidence/2026-11-14-queue-b68b2497/check1-console-B-delta.json)). The per-day usage table
  had not updated yet (the console says daily data is final next day). **Not proven:** A's console is not signed in on either browser computer, so
  "A's console did not move" rests only on the native record (A's one refused request has 0 tokens).
- **Restart and resume.** `restartInstance`: new pid 19612, account B, effort Low, restart count 1, and a no-tools question about the earlier
  chat was answered from the resumed native session ([receipt](2026-10-27-mimo-account-state-remediation_evidence/2026-11-14-queue-b68b2497/check1-restart-resume.json)).
- **Respawn fallback (no process at switch time).** With the session hibernated, an explicit switch to B is **queued** ("Runtime change queued
  (instance not waiting for input)") and applied on wake: new pid 10962, account B, transcript note written, and the next bash-tool turn ran on B
  (native rows: [after respawn](2026-10-27-mimo-account-state-remediation_evidence/2026-11-14-queue-b68b2497/check1-native-session-rows-after-respawn.json),
  [wake](2026-10-27-mimo-account-state-remediation_evidence/2026-11-14-queue-b68b2497/check1-queued-switch-applies-on-wake.json)).

Two things seen on a hibernated session, now registered:
(a) **LT-1122.** The explicit switch call does not return while the session is hibernated (it resolved at 76 s, after the wake at 73 s; the code
says the account call must acknowledge the completed handoff, `desired-runtime-queue.ts`). My driver script hung for that reason twice. Whether the
composer's account control looks busy or stuck for that time was not checked, so the user-visible effect is unconfirmed.
(b) **LT-1124.** Once, right after a hibernate that followed an in-place switch, the idle monitor logged `process_exited_unexpected` and tried to
respawn the hibernated session (`Illegal lifecycle transition blocked: hibernated to initializing`), twice, raising `restartCount` from 1 to 3, then
logged `Recovery attempts exhausted`. Root cause found afterwards: the compiled `dist/main` idle monitor the app ran (built 06:32) had no hibernation
guard, and the branch was fast-forwarded to main at 06:40:51 (reflog), which brought it in (`186958a63`); the old commit has 0 mentions of
`hibernated` in `idle-monitor.ts`, the current source has 4, and `idle-monitor-hibernation.spec.ts` passes (8 tests, exit 0 on the Windows PC). So it was
a stale build, not a defect in current source; a recheck on a rebuilt app is recorded in the register
([log slice](2026-10-27-mimo-account-state-remediation_evidence/2026-11-14-queue-b68b2497/check1-app-log-idle-monitor-after-hibernate.txt)).
A clean hibernate with no queued switch did not do this over 25 s. Wake and later turns still worked.

### Section 2: Windows account execution

- **Inspection (done).** `windows-pc` worker build commit `37829d0f`, started 2026-11-13 17:08 UTC, connected, `opencode` supported. A one-off
  read-only agent on the PC (since terminated) ran `opencode --version` and `opencode auth list`: **OpenCode 1.19.0, 0 credentials** (it was
  told not to open `auth.json`). So the worker has no MiMo sign-in for either account. The first inspection left no output file, so it was
  repeated on 2026-11-14 at 15:40:29 UTC with the raw command output kept as a receipt:
  [section2-windows-worker-inspection.json](2026-10-27-mimo-account-state-remediation_evidence/2026-11-14-queue-b68b2497/section2-windows-worker-inspection.json)
  (worker build `37829d0f` from the node list, `opencode --version` = `1.19.0`, `opencode auth list` = `0 credentials`; also listed in the
  [evidence index](2026-10-27-mimo-account-state-remediation_evidence/2026-11-14-queue-b68b2497/observations.md)). The repeat agent was
  terminated afterwards.
- **Execution cases (not run).** Positive execution, worker-local alternative admission and handoff, controller-missing alternative and the
  rejection case all need at least one MiMo key in the worker's own OpenCode store. Putting it there is a credential transfer (or running the
  Settings sign-in command on the PC), which this task does not authorise and which a Browser Gateway fill cannot do (a gateway approval is
  always operator-approved and this is a terminal sign-in, not a web form). Needs James: authorise the sign-in on `windows-pc` for B (and A
  once it has allowance), or say to skip.

### Section 3: independent allowance sessions

Still OPEN. What exists: one signed-in console (B, on `windows-pc`). What is missing: A's console, so there are not two independent sessions
to compare. The route I checked: Bitwarden holds a `xiaomi.com` login (a communitytech.co.uk mailbox, no authenticator code) and the Gateway can
fill saved logins, but (1) every fill needs a visible operator approval that cannot be given in this run, (2) I cannot tell whether it is A's
account, and (3) signing it in on `windows-pc` would replace B's session in the same Chrome profile (sign-out isolation is not authorised),
and a managed profile would run on this Mac, which is off limits. The app side also needs "Connect usage", which opens a Xiaomi sign-in
window on this Mac. What I did record: both accounts show **"No saved usage login"** in Settings (no `0%` or zero figure is shown for the missing
allowance), and the doctor lists both accounts as bound and authenticated.

### Section 4: provider-event capture

With `recordProviderEvents` on in the throwaway profile, the first prompt (A refused) wrote one `adapter-event:error` row of 210 captured rows
([row](2026-10-27-mimo-account-state-remediation_evidence/2026-11-14-queue-b68b2497/check4-provider-event-capture-row.json), stack removed):
`raw_json.payload.cause = {transport: "acp-jsonrpc", jsonrpc: "2.0", id: "4", error: {code: -32603, message: "Internal error: quota exhausted",
data: {service: "session", errorName: "APIError"}}}`; the normalized event carries `turnEnding.reason: quota`. **No upstream HTTP status or
body is in the row because OpenCode 1.19.5 did not send them over ACP; none was inferred.** This was the dev app built from this worktree, not
the installed Harness; the installed copy has not been exercised, so the installed-app item stays open. The real profile's recording setting was never changed, so nothing to restore.

### Verification and cleanup

- No source file changed, so typecheck, lint and the test suite were not run (the verifier runs them). `build:main` and `build:aio-mcp-dist` exit 0; see the receipts linked under Setup.
- Terminated the dev-app session; deleted its native OpenCode session by its own id (the session list was not scanned). Stopped the app (port
  9705) and the renderer (port 14905); `lsof` shows both ports free and `pgrep` finds no process of this run. Removed the profile, scratch
  folders, the throwaway project folder and helper files under `/tmp`. `node_modules` and build output stay in the worktree.
- Stopped the one-off agent started on `windows-pc`. I left the Browser Gateway tab I opened on B's console page (a plain tab on
  `platform.xiaomimimo.com`); closing a tab needs a destructive grant that cannot be given here.
- Side effects to know: the app's title generation used a **paid fallback** (about $0.01 estimated) for my test session; the dev app wrote its
  log lines into the production `app.log`. No credential moved, no console signed in or out, no commit or rename.

### Deferred checks (same titles as the Checks list above)

| Check title | Why it is still open | Exact remaining action |
| --- | --- | --- |
| Header and composer both show B after switch and wake | The header has no account chip by design (LT-1123), so the check cannot pass as written. | Decide: reword the check to the composer, or restore a header chip; then recheck the DOM after a switch and wake. |
| Provider-event capture in the installed app | Only a dev app was exercised; the installed Harness needs a rebuild and restart, and live sessions must not be restarted. | After an authorised rebuild and install, enable recording, run one failed MiMo prompt, read its `provider_event_captures` row, then restore the setting. |
| Windows account execution | `windows-pc` OpenCode 1.19.0 has 0 credentials; putting a key there is a credential transfer this task does not authorise. | James authorises (or runs) the MiMo sign-in on `windows-pc` for B, then run original campaign check 6: positive turn, worker-local alternative handoff, controller-missing alternative, rejection when the alternative is absent. |
| Independent allowance sessions | Only B's console is signed in; A's is not, and signing it in needs an operator-approved saved-login fill plus a separate browser profile (not B's) and the app's "Connect usage" window. | Sign A's Xiaomi console in on a browser computer in its own profile and connect usage for both accounts in the app; then run original campaign check 7 (displayed numbers, isolation, remove/reassociate, refresh races, compensation, pre-emptive selection). |
