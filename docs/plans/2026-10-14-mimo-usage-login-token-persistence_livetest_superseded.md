# MiMo usage login/refresh token persistence — Live Test

> **Superseded 30 Nov 2026:** James decided to stop using MiMo, so this document is closed without running its remaining work or checks. Nothing in it was verified by this closure; the code already on `main` is unchanged.

> **Found a defect while running these checks?** Record it in
> `docs/plans/livetest-remediation-register.md` as a new `LT-NNN` item (index row plus observed
> behaviour, root cause, required behaviour, and acceptance), and add a matching implementation
> status section in `docs/plans/2026-07-19-livetest-failure-remediation_plan_completed.md`. Per-check
> evidence stays in this file. Never record cookie values, tokens or login screenshots containing
> secrets.
>
> Before continuing, read `docs/plans/livetest-campaign-runbook.md`.

Plan: [MiMo usage login/refresh token persistence](2026-10-14-mimo-usage-login-token-persistence_plan_completed.md).

Status: pending. Prerequisites: a rebuilt and restarted Harness app containing this fix
(`npm run build:main` + `npm run build:renderer` pass in the checkout; install/restart through the
normal pipeline), James's existing MiMo account configuration and saved usage sessions, and a
natural console-session expiry (the Token Plan console cookies expire on their own — the app's own
quota probe hitting 401/403 is the trigger).

Why deferred: these checks need the rebuilt app, a real Xiaomi session and a natural expiry/rotation
to observe. Nothing here can be forced safely — deliberately breaking James's console session or
signing him out is not an acceptable test step. All agent-runnable gates pass in-loop.

## Check 1 — a natural console expiry renews without a sign-in

- Steps: use the rebuilt app normally on a `xiaomi-token-plan-*` model until the console session
  expires naturally (the probe logs a rejected quota read). Watch `app.log` around the next probe.
- Expected: a `MiMo console session renewed through Xiaomi SSO` info line; **no**
  `MiMo session renewal left the Xiaomi hosts` and no `MiMo session renewal stopped before a
  non-https hop` warning; the OpenCode/MiMo quota row returns to live numbers without the
  `needsReauth` warning and without clicking **Sign in to usage again**.
- Evidence to record: the two log lines (timestamps only) and the quota row state before/after.

## Check 2 — the rotated login/refresh cookies survive renewal

- Steps: after Check 1 has passed once, wait for a second natural expiry (hours to days) and observe
  the next renewal.
- Expected: the second renewal also succeeds with no sign-in. This is the proof that the rotated
  SSO ("refresh") cookies were persisted on the first renewal; without that the second walk would
  fail and surface the sign-in state.
- Evidence to record: both renewal log lines with timestamps and that no sign-in happened between.

## Check 3 — no manual re-login over several expiry cycles

- Steps: over the following days, note any appearance of "MiMo usage login expired" /
  "Sign in to usage again" in Accounts or the quota chip.
- Expected: none while James remains signed in to the Xiaomi account in principle (SSO valid).
  A real Xiaomi logout/password change may still require one manual sign-in — that is expected and
  out of scope.
- Evidence to record: date-stamped observation (or "none seen since \<date\>").

## Check 4 — genuine reauth still works when SSO is gone

- Steps: if it happens naturally (e.g. a real Xiaomi logout), confirm the app shows the existing
  reauth guidance and that **Sign in to usage again** restores the session.
- Expected: unchanged behaviour — the fix must not paper over a truly dead SSO login.
- Evidence to record: the guidance text seen and that the sign-in flow saved the session again.

## Evidence run — 2026-10-27

**Result: 0 of 4 complete checks passed; all four remain open.** Supporting renewal evidence
was collected without expiring cookies, signing out, reconnecting an account, or entering a
credential. No MiMo product defect was reproduced. The dev-app attempt encountered an environment
permission failure, described below; successful builds and unit tests do not close these checks.

Evidence files: [report](2026-10-14-mimo-usage-login-token-persistence_evidence/2026-10-27/report.json),
[command receipts](2026-10-14-mimo-usage-login-token-persistence_evidence/2026-10-27/commands.jsonl),
[sanitized retained log evidence](2026-10-14-mimo-usage-login-token-persistence_evidence/2026-10-27/sanitized-log-evidence.json),
and [integrity manifest](2026-10-14-mimo-usage-login-token-persistence_evidence/2026-10-27/seal.json).
The manifest records file hashes and the incomplete result; it is not an independent verification
verdict. The owning document stays at this root-checkout path and has not been renamed.

### Preconditions and live-app attempt

- Built main and renderer from the assigned queue worktree. Both returned exit 0. The renderer
  build reported its initial-bundle size warning; it did not fail.
- Read the installed `/Applications/Harness.app/Contents/Resources/app.asar` without launching or
  changing the packaged app. Its package version is `0.1.0`. The installed compiled probe, renewer,
  usage-credentials reader and saved-session store are byte-for-byte identical to this run's
  rebuilt modules. This establishes the installed artifact's contents, not which app instance
  emitted each historical log line.
- Read only the relevant non-secret production settings and encrypted-file metadata. OpenCode's
  configured model is `xiaomi-token-plan-ams/mimo-v2.6-pro`; two MiMo accounts and two encrypted
  usage-session files exist. Their encrypted bytes were unchanged between the baseline at
  13:05:13 UTC and the final read at 13:09:19 UTC. Neither file was decrypted, copied, or changed
  by this worker. Existing credentials therefore do not need rediscovery or replacement just to
  continue observing the packaged app.
- Attempted the worktree app with `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-950b1ba6`, debug port
  `9802`, and a worker-owned HTTP server serving the newly built renderer on `4802`. The initial
  executable-path launch reported `sandbox_extension_issue_file_to_process ... Operation not
  permitted`. The normal Electron launcher was then used. Source investigation found that
  `src/main/main-process-bootstrap.ts:1` and `:17` deliberately relaunch when the heap flag is absent,
  so the final attempt included `--js-flags=--max-old-space-size=8192` to keep the real app owned
  by the launch command. That attempt opened its debug listener briefly, then repeatedly logged
  `sandbox initialization failed: Operation not permitted`; GPU and network-service children
  crashed with exit code 6, followed by `GPU process isn't usable. Goodbye.` and `SIGTRAP`.
  The launcher returned exit 1. No sandbox-disabling flags were used.
- No app DOM assertion was made: the renderer did not remain available long enough to attach and
  enable focus emulation. The isolated profile had no saved MiMo usage store. It was not seeded
  with production cookies, so it cannot establish production account continuity.
- Browser Gateway selected the existing MiMo console tab on `windows-pc`, after remote preflight.
  A read-only evaluation at 13:03:43 UTC found `/console/plan-manage`, Token Plan text, and no
  English sign-in prompt or Harness reauth wording. This is a limited page-text observation,
  not proof of a fresh console API response, the identity of its account, or the Harness quota row.
  No browser tab or login state was changed.

### Check 1 — OPEN, supporting renewal messages only

Read all five retained production `app.log*` files as JSON records at 13:05:58 UTC. Their retained
coverage starts at 01:02:52 UTC on 2026-10-27; no JSON lines failed to parse. Preserved these exact
non-secret renewal records before the shared log could rotate further:

| UTC on 2026-10-27 | Original source at capture | Message |
| --- | --- | --- |
| 02:55:37.768 | `app.log.4:28827` | `MiMo console session renewed through Xiaomi SSO` |
| 04:26:39.539 | `app.log.4:50288` | `MiMo console session renewed through Xiaomi SSO` |
| 07:57:47.480 | `app.log.3:40725` | `MiMo console session renewed through Xiaomi SSO` |
| 11:08:03.796 | `app.log.1:36898` | `MiMo console session renewed through Xiaomi SSO` |
| 12:02:34.725 | `app.log.1:48869` | `MiMo console session renewed through Xiaomi SSO` |

Across that retained window, there were zero matches for the exact diagnostics
`MiMo session renewal left the Xiaomi hosts`, `MiMo session renewal stopped before a non-https hop`,
or `MiMo renewed session could not be saved`. Those zero counts apply only to these log records.
They do not prove the quota UI never showed a warning or that a sign-in never occurred.

The source emits the successful diagnostic after a rejected request, successful renewal, quota
retry and save attempt (`src/main/core/system/provider-quota/mimo-token-plan-probe.ts:183`, `:208`,
`:214`). The diagnostic itself carries no account ID, process ID or app-instance ID. It can also
be emitted when a save attempt warned, or for a reader without saved storage. Consequently these
records alone cannot identify a natural expiry in James's particular saved login. No before/after
Harness quota-row state or original rejected-request observation was captured. Keep Check 1 open
until one identified account is observed through that complete transition in a working live app.

### Check 2 — OPEN, account continuity unproven

The five messages above are not proof of two consecutive natural renewals of the same persisted
login. They are unattributed records in a log shared by packaged and development instances, and
this worker cannot establish that no sign-in occurred between them. The two encrypted files'
last-write times before this run were 07:57:47.480 UTC and 11:08:03.795 UTC, close to renewal
records, but timing alone does not prove which cookies were persisted or consumed next.

Remaining check: after Check 1, observe the same account's next natural expiry and successful quota
recovery, with dated evidence of no intervening sign-in. Do not force expiry or clone the live
login into competing renewal writers to manufacture this observation.

### Check 3 — OPEN, several-day observation unavailable

Only the retained part of today's logs and the single Windows page-text observation were checked.
They do not establish absence of Accounts/quota-chip warnings over several days. No claim of
"none seen since" is made. Continue dated observations of the same identified account over natural
expiry cycles; no product choice or new human authorization is needed merely to observe them.

### Check 4 — OPEN, genuine dead-SSO event not observed

No natural Xiaomi logout, password change, dead SSO state, or completed reauthentication was
observed. The source still constructs the guidance `MiMo usage login expired (401/403). Choose
Connect usage in Accounts to sign in again.`
(`src/main/core/system/provider-quota/mimo-usage-credentials-reader.ts:73`), but source text is
not live-flow evidence. Do not sign out or invalidate credentials to provoke it.

Remaining check: when SSO genuinely fails naturally, capture the actual guidance and verify the
existing sign-in flow saves the session again. Use the documented credential CLI and secure-fill
route first if credentials are needed then. An identity/MFA step can be assigned to James only
if the provider actually requires one that the available authorized routes cannot complete.
There is no present request for James to re-login, supply a password, or make a technical choice.

### Verification, scope and cleanup

Current command receipts show exit 0 for `npm run build:main`, `npm run build:renderer`,
`npx tsc --noEmit`, `npm run typecheck:spec`, and the focused MiMo refresh-persistence, probe,
credentials-reader, saved-session-store and renewer suites (76 tests). These support build and
regression confidence only. Full-suite/lint reruns were not performed because no tracked code,
test, configuration or renderer file changed; the natural-expiry checks remain unverified.

No instances or automations were deliberately created, no production settings were changed, and
no source fix or remediation-register item was warranted by this run. All launched app processes
and the HTTP server stopped; the actual app PIDs as well as launchers were checked absent. Ports
4802 and 9802 no longer accepted this worker's local connections. Worker-created compiled output,
temporary profile, scratch scripts and test output were removed after the evidence was saved.
Pre-existing dependencies and AIO-owned worktrees/branches were preserved. No commit, stash,
branch switch, new worktree or document rename was performed. The historical backlog explicitly
says not to add current status there; this owning document remains the current record.

## Evidence run — 2026-10-27 (resumed after verification round 1)

**Result: still INCOMPLETE, 0 of 4 complete checks passed. Do not close this document.**
This continuation rechecked the verifier's findings and collected fresh evidence between
13:16 and 13:22 UTC. It did not manufacture an expiry or reinterpret a unit test as a live pass.

Evidence files: [report](2026-10-14-mimo-usage-login-token-persistence_evidence/2026-10-27-resume-r1/report.json),
[command receipts](2026-10-14-mimo-usage-login-token-persistence_evidence/2026-10-27-resume-r1/commands.jsonl),
[review response](2026-10-14-mimo-usage-login-token-persistence_evidence/2026-10-27-resume-r1/review-response.json),
[app startup and stop receipt](2026-10-14-mimo-usage-login-token-persistence_evidence/2026-10-27-resume-r1/startup-and-stop-receipt.json),
and [integrity manifest](2026-10-14-mimo-usage-login-token-persistence_evidence/2026-10-27-resume-r1/seal.json).
The manifest records integrity and the incomplete result, not independent approval.

### As-built notes and response to the findings

1. **Missing live passes: confirmed, unresolved.** The preceding session's 19 sealed evidence
   files still match their hashes, and this document matched its original sealed hash before
   this continuation was appended. Its report correctly said INCOMPLETE. There is no missing
   successful result to recover from Git. Closing any check would still need the live evidence
   specified below; no implementation change can replace the passage of several days or a
   naturally occurring dead-SSO event.
2. **Empty queue branch: expected for this evidence-only run.** `git log`, the merge base against
   `main`, and both branch and working-tree diffs were checked. HEAD equals the base and the
   worktree has no source changes. The current task expressly requires this document and its
   evidence to remain in the root checkout, forbids copying it into the worktree, and reserves
   commits and the completed rename for the coordinator. Runbook section 5 explicitly permits
   zero commits when no defect is reproduced. `prepareClosedDocuments` reads the supplied
   absolute document path and prepares its completed contents for the coordinator's landing
   commit (`src/main/plan-queue/plan-queue-doc-close.ts:94–120`). Consequently this finding does
   not justify a duplicate document, a dummy code change, a commit, or closing an incomplete test.

No code, tests, configuration or completed plan was changed. No MiMo product defect was
reproduced, so no remediation-register entry was created. The historical backlog was left alone
as its own current instructions require; this document remains the current record.

### Fresh live observations and check-by-check status

- At **13:17:39 UTC** and **13:22:22 UTC**, all five retained production log files were parsed
  again, with no JSON parse failures. The later capture covers **01:02:52.104–13:22:19.730 UTC**
  on 2026-10-27. It contains the same five successful renewal messages already recorded above,
  most recently **12:02:34.725 UTC**. There was no additional renewal message in this new
  observation window. Counts for the two exact host/scheme stop diagnostics, persistence-save
  warning, usage-login-expired text and console-session-rejected text remained zero. These are
  limited log counts, not assertions about the UI or every possible failure.
- Both encrypted saved-session files had the same sizes, ciphertext hashes and last-write times
  as the earlier baseline. Only metadata and ciphertext hashes were read; neither login was
  decrypted, copied into the isolated profile, renewed manually, signed out or changed.
- Windows Browser Gateway preflight selected the existing authenticated MiMo console tab on
  `windows-pc`. A read-only text check at **13:16:56.797 UTC** found `/console/plan-manage`,
  Token Plan text and no English sign-in prompt or Harness reauth wording. This establishes
  neither fresh API data nor which Harness account owns the browser session.

| Check | Status | Remaining evidence |
| --- | --- | --- |
| 1: natural console expiry | **OPEN** | Observe a naturally rejected quota request and recovery for one identified saved account, including Harness quota-row state before and after. No such transition was captured. |
| 2: rotated cookies reused | **OPEN** | After Check 1, observe a second natural renewal of that same saved account and establish no intervening sign-in. The five shared-log messages remain unattributed. |
| 3: several days without re-login | **OPEN** | Continue dated observations of Accounts/quota guidance over several days and expiry cycles. Today's short observations cannot establish that history. |
| 4: genuinely dead SSO and reauth | **OPEN** | Wait for a naturally occurring dead-SSO event, capture the actual guidance and verify sign-in saves the session again. No such event or sign-in occurred. |

None of these remaining prerequisites currently needs a new choice, credential lookup, or action
from James. If a future genuine reauthentication requires an identity step, first try the
documented credential CLI and secure-fill routes; assign only an actually unavoidable identity
step to James. Do not force expiry, invalidate the login, or create competing renewal writers.

### Rebuilt-app retry and verification

Fresh receipts show exit 0 for the five focused MiMo suites (76 tests), `npm run build:main`,
`npm run build:renderer`, `npx tsc --noEmit`, and `npm run typecheck:spec`. The renderer build again
reported a non-fatal initial-bundle size warning. Test-generated renewal messages are retained
in a separate test log and are not counted as production/live renewal evidence.

The worktree app was launched again with the required
`AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-950b1ba6`, debug port `9802`, and the documented heap flag.
A worker-owned HTTP server on `4802` served this worktree's freshly built renderer. Electron
logged `sandbox initialization failed: Operation not permitted` twelve times, then
`GPU process isn't usable. Goodbye.` and an exit with signal `SIGTRAP`. The supervising script
also failed because executing `ps` returned `PermissionError: [Errno 1] Operation not permitted`.
The supervisor's exit 1 is recorded separately; the app's numeric exit code was not captured.
This is a local runtime restriction, not evidence of a MiMo defect. No sandbox-disabling flags
were used and no DOM assertion or focus-emulation attachment was made.

Cleanup recovered through `lsof`: the HTTP listener's process and exact worktree directory were
verified before stopping only its process group. That process and the app process identified in
the crash diagnostic were then absent; neither worker port accepted a connection. Other Codex
and helper processes were preserved. The isolated profile contained no saved MiMo usage login.

Full-suite and lint reruns were not performed: no product code, tests or configuration changed.
The actual quota UI, natural-expiry transitions, multi-day continuity and reauthentication flow
remain untested. Independent completion approval is not claimed. Temporary build/profile/scratch
removal is recorded separately in the final cleanup receipt after this report is sealed.

Cleanup completed at 2026-10-27T13:25:37.238902+00:00: worker-created compiled output, isolated profile, temporary
scripts and scratch test output were removed after the initial report and seal were saved.
The [cleanup receipt](2026-10-14-mimo-usage-login-token-persistence_evidence/2026-10-27-resume-r1/cleanup-receipt.json)
confirms the removals and stopped app/server. Pre-existing dependencies, shared caches and the
AIO-managed checkout were retained. No commit, stash, branch change or completed rename was made.

## Evidence run — 2026-10-27 (resumed after verification round 2)

**Result: INCOMPLETE, 0 of 4 checks passed. All checks stay OPEN; do not close or rename this document.**
The verifier's missing-live-evidence finding remains valid. This run collected fresh observations
at 13:29–13:33 UTC, retried startup with an additional diagnostic option, and recorded the actual
results. Neither elapsed minutes nor passing unit tests establish the required natural events.

Evidence: [report](2026-10-14-mimo-usage-login-token-persistence_evidence/2026-10-27-resume-r2/report.json),
[review response](2026-10-14-mimo-usage-login-token-persistence_evidence/2026-10-27-resume-r2/review-response.json),
[commands](2026-10-14-mimo-usage-login-token-persistence_evidence/2026-10-27-resume-r2/commands.jsonl),
[start/stop receipt](2026-10-14-mimo-usage-login-token-persistence_evidence/2026-10-27-resume-r2/startup-and-stop-receipt.json),
[log evidence](2026-10-14-mimo-usage-login-token-persistence_evidence/2026-10-27-resume-r2/sanitized-log-after.json),
[Windows observation](2026-10-14-mimo-usage-login-token-persistence_evidence/2026-10-27-resume-r2/browser-evidence.json),
[integrity manifest](2026-10-14-mimo-usage-login-token-persistence_evidence/2026-10-27-resume-r2/seal.json),
and [cleanup receipt](2026-10-14-mimo-usage-login-token-persistence_evidence/2026-10-27-resume-r2/cleanup-receipt.json).
The manifest proves file integrity only and carries no independent PASS verdict.

### As-built notes and findings response

- Read the previous dated sections and current runbook; checked Git history, branch/base diff,
  working diff and status. Before this run the worktree was clean and HEAD had no changes against
  `main`. Earlier evidence lives in the root checkout as required; no document was copied into
  the queue worktree. This continuation changes documentation only.
- The fresh production-log captures at 13:30:16 and 13:31:39 UTC contain the same five renewal
  messages already listed above, ending at 12:02:34.725 UTC. No new renewal was captured. A later
  coverage-only re-read spans 01:02:52.104–13:33:21.141 UTC. No JSON parse failures were reported.
  Exact counts for the host/scheme stop messages, save warning and usage-login-expired message
  remain zero within the captures. The successful messages still lack account/process identity;
  they do not prove a rejected request, a Harness row transition or absence of intervening sign-in.
- Both encrypted usage-session files retained the same ciphertext hashes, sizes and last-write
  times as this run's baseline and the prior run's final metadata. No file was decrypted, copied
  to the disposable profile, or changed by the worker.
- Windows Browser Gateway health/preflight succeeded and selected the existing MiMo tab on
  `windows-pc`. At 13:29:43.064 UTC, a read-only observation found `/console/plan-manage`, Token
  Plan text, no English sign-in prompt and no Harness reauth wording. No cookies, local storage,
  API bodies, credentials or unrelated page content were collected. This is page-text evidence
  only, not proof of a fresh quota response or association with a particular Harness account.

| Check | Actual status | Exact remaining observation |
| --- | --- | --- |
| 1: natural console expiry | **OPEN** | For one identified saved login, capture natural quota rejection, SSO renewal and the Harness quota row before and after recovery. |
| 2: rotated cookies reused | **OPEN** | After Check 1, observe the same account's second natural renewal and establish no intervening sign-in. |
| 3: several days without re-login | **OPEN** | Collect dated Accounts/quota observations over several days and expiry cycles. Today's brief observations cannot establish this. |
| 4: genuinely dead SSO and reauth | **OPEN** | Wait for naturally dead SSO, observe actual guidance, then verify the authorized sign-in saves the session. No such event occurred. |

None currently requires a technical choice or action from James. Natural time/events are still
prerequisites. Do not force expiry or logout, copy credentials into a competing renewal writer,
or infer a reauthentication result. If an actual identity step occurs later, use the documented
credential CLI and secure-fill routes before assigning any unavoidable step to James.

### App retry, additional startup defect and verification

Fresh receipts show exit 0 for the five focused MiMo suites (76 tests), both builds,
`npx tsc --noEmit`, and `npm run typecheck:spec`. The renderer bundle-size warning was non-fatal.
Full suite/lint were not rerun because product code, tests and configuration were unchanged.

At 13:31:36–13:31:39 UTC, launched this worktree's rebuilt app with the required isolated profile,
debug port `9802`, heap flag and a worker-owned renderer server on `4802`. Normal startup reported
12 sandbox initialization permission failures; a second attempt adding `--disable-gpu` reported
6. Both launchers returned exit 1 and logged `GPU process isn't usable. Goodbye.` and SIGTRAP.
The second option did not resolve startup. No sandbox-disabling option was used. A usable renderer
page was never available, so focus emulation could not be enabled and **no DOM assertion or live
IPC quota check was made**. The disposable profile held zero saved MiMo usage sessions.
Even a successful empty-profile launch would not prove production saved-login continuity.

The first attempt additionally logged `Failed to initialize: Work controls` at 13:31:37.951 UTC:
`001_add_optimized_indices: UNIQUE constraint failed: _migrations.name`. The immediately following
launch passed Work controls at 13:31:39.264 UTC. This session labelled it LT-708; **that number was
wrong** (correction 2026-11-11: LT-708 in `livetest-remediation-register.md` is the unrelated
warm-adapter approval defect). The duplicate-migration-name startup failure is owned by **LT-710**
(index row at register line 388; LT-1015 is recorded as its duplicate, line 59). The separate
`database is locked` first-start variant is LT-1027. Its cause is unconfirmed (simultaneous migration
readers are a candidate). It is not a demonstrated MiMo defect or the cause of Chromium's sandbox
failure. The follow-up plan, now closed, is
[2026-10-27-rlm-first-start-migration_plan_completed.md](2026-10-27-rlm-first-start-migration_plan_completed.md).
The historical completed remediation plan was left unchanged: current instructions prohibit adding
new scope to completed files. No fix is claimed here for LT-710.

### Cleanup and review limits

The app launchers, actual Electron PIDs identified in the crash logs and owned HTTP server were
checked absent; ports `4802` and `9802` were closed before reporting. The report, command receipts
and initial manifest were saved before removing worker-created runtime data. The cleanup receipt
records removal of the disposable profile and its databases, compiled output, new local caches,
scratch scripts and scratch test output. Pre-existing dependencies and AIO-owned worktrees/branches
were retained. No automation, provider instance or production login change was deliberately made.
No commit, stash, branch change or completed rename occurred. The current backlog's explicit
historical-only instruction was respected; current status stays here.

Reviewed the evidence against all four acceptance procedures. Both verifier findings remain
unresolved; independent completion approval is not claimed. The coordinator must keep this
livetest open rather than turn an incomplete observation campaign into a passing result.

> Plan Queue parked work: `queue/2026-10-14-mimo-usage-login-to-0b1ba6` — 1 commit(s), reason: round-limit.

## Evidence run — 2026-11-11

**Result: INCOMPLETE, 0 of 4 checks closed. All four stay OPEN; do not close or rename this document.**
This run came back after the earlier one (it waited for provider usage). Two weeks had passed since
27 Oct, so it re-read the production logs, which now cover **2026-11-09 04:40 to 2026-11-11 07:17 UTC**
(about 51 hours; the 27 Oct logs have rotated away). No sign-in, expiry or logout was forced.

Evidence files (in `2026-10-14-mimo-usage-login-token-persistence_evidence/2026-11-11/`):
[sanitized log evidence](2026-10-14-mimo-usage-login-token-persistence_evidence/2026-11-11/sanitized-log-evidence.json),
[saved-session metadata](2026-10-14-mimo-usage-login-token-persistence_evidence/2026-11-11/saved-session-metadata.json)
and [startup attempt log](2026-10-14-mimo-usage-login-token-persistence_evidence/2026-11-11/startup-attempt.log).

### What was observed

- **Renewals with no failures.** Six `MiMo console session renewed through Xiaomi SSO` records, at UTC
  2026-11-09 08:27:31, 11-10 01:49:13, 11-10 02:34:43, 11-10 09:17:03, 11-11 02:02:58 and 11-11 07:15:46.
  Exact counts in the same window: zero for `left the Xiaomi hosts`, `stopped before a non-https hop`,
  `renewed session could not be saved`, `MiMo usage login expired`, `refresh is temporarily
  unavailable`, `untrusted MiMo session renewal URL`, `exceeded its redirect budget`, and zero lines
  at all from the `MimoUsageLogin` subsystem. No JSON parse failures.
- **What the success line proves.** In `mimo-token-plan-probe.ts:183-214` the line is only reachable
  after the quota request was rejected (401/403), the SSO walk returned a session, the retried
  request succeeded and returned usage windows. So each record is a rejected-then-recovered read with
  live numbers, not a plain successful poll (read from source; covered by the 132 passing tests
  below, not by a live trace). The line does **not** prove the save worked: lines 208-214 catch a
  failed `saveRenewed`, log `MiMo renewed session could not be saved`, and then log the success line
  anyway. Save success rests on two other facts: that warning has zero occurrences in the window, and
  two saved-login files were rewritten at the exact millisecond of two renewal records (next bullet).
- **Persistence attributed to saved logins.** The two encrypted saved-login files were last written at
  exactly the millisecond of two renewal records: `comtechspare-f7a6.bin` at 2026-11-11 02:02:58.827
  (record 02:02:58.827) and `legacy.bin` at 2026-11-10 09:17:03.604 (record 09:17:03.604). That ties
  those two renewals to two different identified accounts and shows the rotated cookies were written
  back. Files were read as metadata and ciphertext hash only; not decrypted, copied or changed.
- **Unattributed record.** The 11-11 07:15:46 renewal did not change either file (mtimes unchanged at
  07:18). It may have come from a reader with no saved store, or the save was skipped because the
  saved login changed (`mimo-saved-session-store.ts:147`). It is not counted as evidence for either
  saved login. The other three records (11-09 08:27, 11-10 01:49, 11-10 02:34) were overwritten in the files and cannot be attributed.
- Browser Gateway page-text observation was **not repeated**: it needs an approved evaluate grant,
  an unattended run cannot obtain one, and the 27 Oct observations showed it could not tell which
  Harness account owned the page anyway.

### Check-by-check status

| Check | Status | What this run adds, and what is still missing |
| --- | --- | --- |
| 1: natural console expiry renews without sign-in | **OPEN** (log side supported) | Log lines present, zero stop/save warnings, and the line implies rejected-then-recovered numbers. Still missing: the Harness quota row before and after, and proof that nobody clicked **Sign in to usage again**. The row is only visible in a running app on the real profile. |
| 2: rotated cookies reused on a second renewal | **OPEN** | Two attributed writes (one per account) prove persistence on one renewal each. Need two consecutive attributed renewals of the same account with no sign-in between; only the latest write per account survives in the file. |
| 3: no manual re-login over several expiry cycles | **OPEN** | Zero `MiMo usage login expired` log lines across about 51 hours, but that guidance is shown in the UI and not logged, so absence in the log is not absence in Accounts or the quota chip. Needs dated UI observations over several days. |
| 4: genuine reauth still works when SSO is gone | **OPEN** | No dead-SSO event occurred in this window. Do not provoke one. |

None of this needs a choice or action from James. These are natural-time observations on the real
profile. If a genuine reauthentication is ever required, use the documented credential CLI and
secure-fill route first and assign only an unavoidable identity step to James.

### Rebuilt-app retry, verification and cleanup

- `npm run build:main` exit 0; `npm run build:renderer` exit 0 (fresh `dist/` built in the worktree).
- `npm run test:quiet -- src/main/core/system/provider-quota/mimo` exit 0: 7 files, 132 tests passed (re-run 2026-11-11 after verifier round 1; the earlier 8-files/133-tests figure was wrong, the worktree has 7 MiMo spec files).
- **Dev app could not start again.** Launched this worktree with `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-dba12608`,
  `--remote-debugging-port=9517`, `PORT=4817` (worker-owned static renderer server) and the heap flag.
  Electron logged `sandbox initialization failed: Operation not permitted` 12 times, then
  `GPU process isn't usable. Goodbye.` and SIGTRAP. Same environment restriction as 27 Oct, not a MiMo
  defect. No sandbox-disabling flag or override was used. No renderer attached, so no focus emulation
  and no DOM or IPC assertion was made. An empty isolated profile would not hold James's saved logins
  anyway.
- No product defect was reproduced, so no remediation-register item was filed. No source, test or
  config file changed. Full suite and lint were not rerun for that reason.
- Cleanup: no Electron process for the isolated profile remained; ports 4817 and 9517 were closed;
  worker-created `dist/`, the temporary build logs, scripts and profile were removed. No commit,
  stash, branch, worktree or rename.
