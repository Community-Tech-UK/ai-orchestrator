# MiMo multi-account live checks

> **Superseded 30 Nov 2026:** James decided to stop using MiMo, so this document is closed without running its remaining work or checks. Nothing in it was verified by this closure; the code already on `main` is unchanged.

Status: OPEN after the 2026-11-16 round-11 repair (last section): **5 of 8 checks pass with retained receipts (1, 2, 4, 5, 8); 3, 6 and 7 remain open.**
Check 2 now passes against its reworded text: the account chip is in the composer toolbar only, because the calm-screen design puts the
model, account and context "only next to the message box" and a header spec asserts the one-row header has no chip (LT-1166, fixed by
rewording; no product change). Check 8 passes by James's 15 November decision (fixture, detector and a live ledger row with the exact ACP
error and its "not supplied by ACP" note). The account-switch "restarts" wording (LT-1167) is fixed and read live on 2026-11-14.
Remaining: checks 3 and 7 need the first account's console, and 6 and 7 need Windows-local sign-ins (a human or secure route); LT-1064 is
banner wording. The worker is not authorised to close or rename this document. Earlier dated sections are historical evidence, not current status.

**Decision (James, 15 November 2026), check 8:** James accepts that OpenCode does not send the HTTP status or body over ACP, so the ledger cannot hold them. Check 8 passes on the fixture, the detector and the live ledger row carrying the exact ACP error with its "not supplied by ACP" note; no further evidence is needed.

IDs: this document's dated sections from 2026-10-27 use the numbers LT-710 to LT-714 for the MiMo defects. On 2026-11-08 the branch merge with main found main already uses LT-710 to LT-712 for other defects, so these were renumbered to LT-1008 to LT-1012 (LT-1008 is the old LT-710, LT-1009 the old LT-711, LT-1010 the old LT-712, LT-1011 the old LT-713, LT-1012 the old LT-714). Historical sections below keep the original numbers.

On 2026-11-14 the verifier found that the check 2 and wording defects had been filed as LT-1088 and LT-1089, numbers already used by two unrelated register entries. They were first renumbered LT-1122 and LT-1123, but another queue item (the 2026-10-27 account-state livetest) had also taken those two numbers for different defects, so on 2026-11-16 they were reserved again with `node scripts/next-lt-id.mjs --reserve` and are now **LT-1166** (header chip) and **LT-1167** ("restarts" wording). The register rows, anchors and headings, the source comment and spec title, and every mention in this document use the new numbers. The older numbers LT-1122 and LT-1123 now belong only to the 2026-10-27 account-state document's own defects.

Prerequisites:

- Coordinator: a Harness built from a tree containing the MiMo multi-account change,
  installed and launched by James. Never restart the running Harness while live sessions
  exist.
- **Worker redeploy (plan Phase 5):** `npm run build:worker-dist` in this repo, then the
  normal worker deployment to `windows-pc` (memory `worker-build-skew-breaks-browser-gateway`).
  The worker needs the new build for three things: the `opencode` branch of
  `materializeWorkerAccountRoute`, the `region` field on `instance.spawn`'s `accountRoute`,
  and the `opencode auth list`-derived `accountProfileIds.opencode` advertisement. The
  worker's deploy by `git pull` + rebuild skips the rebuild while a worker is running, so
  it needs the change committed and pushed (James must authorise) and a worker restart on
  the PC. Note: `opencode` 1.18.35 was installed on `windows-pc` on 2026-10-10
  (`npm install -g opencode-ai`); the per-account sign-ins there are check 6.
- MiMo accounts: the existing Token Plan account (the legacy profile) plus one more
  Xiaomi account with its own Token Plan key, and a second Chrome profile signed into the
  second account's MiMo console (check 7).
- Sign-in terminal: `opencode --version` must run successfully in the terminal where
  the copied command is used. The repair's isolated key-prompt/cancellation proof used
  the installed OpenCode 1.18.35 through a controlled PATH; another installed Homebrew
  executable terminated with signal 9 in the investigation. The user's everyday
  terminal PATH and native Windows execution still need live confirmation; no CLI was
  installed, replaced or reconfigured by this remediation.

Plan: [MiMo multi-account](2026-10-10-mimo-multi-account_plan_completed.md).
Repair: [MiMo multi-account remediation](2026-10-10-mimo-multi-account-remediation_plan_completed.md).

Remediation flow: [live-test campaign runbook](livetest-campaign-runbook.md). Record any
reproduced defect in [remediation register](livetest-remediation-register.md), with
corresponding implementation status in `2026-10-05-livetest-campaign-defects_plan.md` or a
new remediation plan as the runbook directs. Keep per-check evidence here; rename this
document `_livetest_completed.md` only after these checks pass.

## Checks

1. **Settings renders the MiMo pool (seeded store data).** In a dev app
   (`npm run dev`) with `providerAccountProfiles` seeded to one legacy MiMo profile and
   one `aio-mimo-*` profile (names/labels only, placeholder anything else), open
   Settings → Claude, Codex & MiMo Accounts. Expected: the MiMo section lists both
   accounts in priority order with their sign-in state; the add row offers label, Token
   Plan region (Europe/Singapore/China) and an optional Chrome profile; each account has
   Enabled, Automatic use, move up/down, Rename and (non-legacy) Remove; with two
   accounts the "When an account hits its limit" panel and the ownership acknowledgement
   appear. No file path or key-shaped string anywhere in the DOM.
   Needs NO real subscription or key — only the Harness GUI. Deferred to James because an
   agent may not open or drive the Mac's GUI without explicit permission (standing
   browser/UI rule), and the visual result needs a human looking at it.
2. **Account chip and switch banner on a MiMo session.** Start a MiMo session with the
   second account added. Expected: the account chip shows the account label in the
   composer toolbar (reworded 2026-11-16 from "session header and composer": the one-row header
   deliberately has no account chip, per the calm-screen plan and `instance-header.component.spec.ts`; LT-1166); the chip's switch list offers both accounts; an explicit
   switch moves the conversation (transcript note `[System: Account switched: …]`) and the
   next turn runs on the new account. On a quota-parked session the banner's
   "Switch account…" select lists the same accounts.
3. **A real turn on the second subscription.** Sign the second account in using the
   complete command copied from Settings (Node.js and OpenCode must be installed;
   the command temporarily registers the custom login provider), verify it in
   Settings, pick it for a new session and send a tool-using multi-turn conversation.
   Expected: turns complete on the second account's quota (its MiMo console numbers move,
   the first account's do not), and multi-turn tool use keeps working (MiMo requires
   `reasoning_content` to be passed back — probe 0.2a).
4. **Live in-place switch when the first account runs out.** On a session running on
   account A (the near-exhausted one), let A hit its limit mid-conversation. Expected:
   the "moving to another account" banner appears, the ledger records the limit against A
   (`provider_limit_events` row with A's `account_profile_id`), the conversation switches
   to B **without the process restarting** (same PID in Settings/instance details), the
   `Account switched` transcript note appears, and the interrupted message is re-sent and
   completes on B. Use a nondefault reasoning setting before switching and confirm it is
   retained by the native session, as well as the app's displayed setting. If the target
   refuses that setting, the restart fallback must show its default-setting warning;
   an in-place switch must not silently advertise the old setting. If your existing
   legacy account is in Singapore or China while the logical model is Europe, switch
   back to that account and send a turn. Compare both consoles before and after:
   only the selected legacy account must consume allowance. The session may retain
   its logical Europe model label; that label alone does not prove native account
   selection. If this is the first real exhaustion, also capture the real failure
   shape for the fixture (see check 8).
5. **Respawn fallback still works.** Hibernate the session (or restart Harness) after a
   switch, then wake/resume and send a turn. Expected: the session reloads from the shared
   OpenCode session store on the current account with full history (probe 0.2c), or, when
   no session is running at switch time, the normal respawn-and-reload handoff runs with
   the same transcript note.
6. **MiMo on `windows-pc` on the second account (new worker build).** On `windows-pc`,
   run the complete copied command for the second account in Command Prompt
   (Settings shows the exact command per machine; Node.js and OpenCode must be
   installed). Then start a MiMo session placed on `windows-pc`.
   Expected: Settings shows the account as signed in on `windows-pc`; the session spawns
   there under the account (the worker's binding check passes and the spawn's
   `OPENCODE_CONFIG_CONTENT` defines the account's provider from **the worker's own**
   `opencode models xiaomi-token-plan-<region> --verbose`); a turn completes. Repeat once
   with a machine deliberately missing the key: the spawn is refused with the
   "sign in for that account on this node" remedy, and routing prefers a machine that has
   it. For automatic switching, sign both pool accounts into the worker while leaving
   the alternative account absent from the controller's OpenCode key store. Let the
   worker session hit its limit: it must switch to the worker-authenticated alternative
   and continue the interrupted message. The controller must not reject it using local
   credentials. Repeat with the alternative absent from the worker: admission must fail
   without a successful switch notice or automatic resend on the rejected account.
7. **Per-account allowance with a second Chrome profile.** Name the second Chrome profile
   (signed into the second account's MiMo console) on the second account in Settings.
   Expected: the quota chip shows separate allowance sections per account (Plan/Monthly/
   Compensation percentages and period end), each matching that account's MiMo console
   numbers; closing Chrome or signing the console out stops only that account's numbers
   ("no allowance data", never zeros or another account's numbers); new sessions are
   steered away from an account at ≥90% while the other is used instead. Remove the
   second account's Chrome association: its allowance figures disappear without
   reading Default. Change the association while a refresh is running: old figures
   must not return. If the plan is exhausted but compensation remains, selection
   uses the compensation allowance instead of treating the account as exhausted.
8. **Capture the real exhaustion shape (fixture).** When the first real limit appears,
   record from (a) the OpenCode log `stream error` line (`AI_APICallError: …`), (b) the
   failing `session/prompt` error text (`Internal error: …`), and (c) the conversation
   ledger's `provider_event_captures`: the exact status, body and message. Add it as a
   placeholder fixture next to the Phase 0.1 shapes in
   `src/main/cli/adapters/acp-provider-limit.spec.ts` and confirm `detectErrorProviderLimit`
   still tags it (and that nothing about it is a real credential).

Why deferred: every code path above is covered by unit tests run in this session (fake
MiMo-compatible servers, scripted ACP sessions, seeded renderer stores), with one
category of exception: checks 1 and 2 need a human to operate and look at the Harness
GUI on the Mac (an agent may not open or drive the Mac's GUI without explicit
permission — the standing browser/UI rule; `npm run dev` runs current code, so no
rebuild is needed for those two). Checks 3-8 need real MiMo subscriptions and keys
(which never enter the repo) and, for check 6, a real second machine sign-in. The
running Harness keeps old code until James installs a new build for anything not
covered by `npm run dev`.


## Evidence run — 2026-10-27

The queue worker rebuilt `build:main` successfully from its assigned
worktree. Isolated profile `/tmp/aio-lt-queue-d161bedf`, renderer port 14862,
remote debugging port 9862. Startup required the existing main-process heap flag
up front (avoids bootstrap relaunch), plus `--no-sandbox --disable-gpu` because
this agent environment rejects Chromium child-process sandbox initialization.
This is a test-launch restriction, not a reproduced MiMo product defect.
Focus emulation is enabled before every DOM evaluation; `document.hidden` is false.

Prerequisite investigation (current evidence, replacing assumptions in the original header):

- The real Mac profile already has enabled MiMo profiles `legacy` (SuasMimo) and
  `comtechspare-f7a6` (ComTechSpare), region `ams`, with recorded ownership acknowledgement.
  OpenCode's own key store has two distinct nonempty credentials for
  `xiaomi-token-plan-ams` and `aio-mimo-comtechspare-f7a6`. No key values were printed,
  copied into this document or added to the repository.
- Project-local credential references were checked, followed by the shared `mimo.env`
  field names and a freshly synced Bitwarden search through the documented scratch-vault
  route. Vault entries exist; the temporary vault copy was locked and deleted.
- Browser Gateway health and target preflight confirm `windows-pc` is connected with
  a fresh extension channel. An existing MiMo console tab is signed in. Clicking its
  Token Plan link was stopped by Browser Gateway with `requires_user`,
  `credential_or_manual_challenge` (approval request `7c995e7b-8649-4fec-9a0e-5c2f02326ded`).
  No retry bypass, local Chrome fallback, login change or sign-out was attempted.
- A read-only Windows diagnostic (`xhm3fc7e3`, final output 2026-10-27 08:44:41 UTC)
  reports Node v24.22.1, OpenCode 1.19.0 and `opencode auth list`: zero credentials;
  both required MiMo provider names are absent. Its on-disk worker build has the
  MiMo region schema, binding/materialization call path and advertisement implementation;
  that is source/build evidence, not proof a successful MiMo spawn runs there.
  The diagnostic instance was terminated. No worker redeploy/restart was performed.

Evidence receipts: [2026-10-27 queue run](2026-10-10-mimo-multi-account_evidence/2026-10-27-queue-61bedf/).
Only small reports, observed values, command logs and hashes are retained there, not an app,
checkout, dependency install, database or credential store.

### Current results

| Check | Actual status | Remaining requirement |
| --- | --- | --- |
| 1 | **PASS** | None for the seeded Settings acceptance. |
| 2 | **FAIL / partial** | LT-710; a successful post-switch tool turn needs usable allowance. |
| 3 | **PARTIAL, quota prerequisite unmet** | Successful multi-turn tool use and two-console consumption comparison. |
| 4 | **PARTIAL** | Successful continuation after the verified in-place quota handoff; unsupported-effort and cross-region cases remain untested. |
| 5 | **FAIL** | LT-711; same-account wake and successful full-history continuation. |
| 6 | **PARTIAL, sign-in prerequisite unmet** | Both Windows account sign-ins, positive worker turn, placement preference and both automatic-switch controls. |
| 7 | **NOT RUN beyond prerequisite/UI inspection** | Two independent usage sessions/Chrome associations and observable allowance, plus console navigation approval. |
| 8 | **PARTIAL; real shape and fixture captured** | The ledger retains the error text but not upstream HTTP status/body; those were recovered from OpenCode's native store instead. |

#### 1. Seeded Settings pool — PASS

Loaded Settings → Claude, Codex & MiMo Accounts in the current worktree renderer, using
isolated names-only profile metadata. Test A is the legacy account at priority 0; Test B
is the added account at priority 1. Both binding reads reported `authenticated` from the
installed OpenCode store; no credential was placed in the profile fixture.

The actual DOM contains two ordered account cards, sign-in text, Enabled checkboxes,
Automatic use selectors, move-up/down controls with correct end-of-list disabled states,
Rename on both and Remove only on Test B. The add row has label, Europe/Singapore/China
choices and the optional Chrome profile field. With ownership unset, the two-account
limit panel and acknowledgement render. The MiMo section and then the entire Settings
page were checked for home paths, Windows paths and key-shaped text: none were present.
Focus emulation was enabled before assertions; `document.hidden === false`.

Receipts: `check1.js.result.json`, `scroll-mimo.js.result.json`. This is live renderer
acceptance, not a claim that a unit test proves the GUI. No human visual step remains for 1.

#### 2. Session chips, explicit switch and banner — FAIL / partial (LT-710)

Created actual OpenCode session `ix8d8wxke` on Test B. Both header and composer labels
rendered Test B and offered Test A and Test B. However, both native selects had value
`legacy` (Test A), while their component inputs/current/selected signals held Test B.
The mismatch persisted on a second read after account loading. The backend account was
correctly B; the native dropdown selection was wrong. This is LT-710, registered with
its source path and acceptance in the worktree remediation register.

Explicit Test A → Test B switching was also driven through the real switch IPC and emitted
`[System: Account switched: MiMo Test A → MiMo Test B (switched by you). The same conversation
continues on the new account.]`. In the no-turn control `id2cvg6uq`, the explicit switch kept
PID 58156 and Low reasoning. A successful next turn cannot be claimed: both real accounts
returned quota exhaustion during the real-turn experiment.

The actual error-state session had no quota-park banner. To test the banner rendering
independently, the disposable renderer store was seeded with a `quota-park` wait reason,
without altering backend quota state or sending work. The real banner rendered its
countdown and Switch account select, listing Test B as the enabled alternative to the
current Test A (current account intentionally excluded by existing code). The seed was
restored before terminating the control. This verifies seeded banner rendering only,
not automatic entry into a live parked state.

Receipts: `create.js.result.json`, `select-session.js.result.json`,
`switch-explicit.js.result.json`, `wake-account-control.js.result.json`,
`seed-banner.js.result.json`.

#### 3. Real second-account turn — PARTIAL; usable allowance prerequisite unmet

The existing second credential was used directly; a redundant new sign-in/key entry was
unnecessary. The live Settings binding checked as signed in. Sent one read-only tool-use
request: read `turn-fixture.txt` and report its harmless marker. OpenCode's native log
shows `providerID=aio-mimo-comtechspare-f7a6`, model `mimo-v2.6-pro`, on native session
`ses_e8371ba32ffeBHCV0SDuBdRcTS`. The provider refused with HTTP 429 and message
`quota exhausted`; after its normal retries, ACP reported the same error. No file-reading
tool result or successful assistant answer was produced.

This establishes actual selection and a real request on the second key, not successful
second-subscription usage, independent account identity or `reasoning_content` round-trip
correctness. Multi-turn/tool success remains open until allowance is available. Separate
console before/after readings were blocked by the Browser Gateway manual/credential
challenge; no subscription purchase or quota top-up was attempted.

Receipts: `native-provider-log-slice.log`, `native-model-variants.json`,
`native-quota-errors.json` (only selected error fields, no keys or request headers).

#### 4. Live quota handoff — PARTIAL; handoff and effort verified, completion unavailable

Test B's actual refusal at 08:52:54 UTC produced the provider-limit notice and the
moving-account/resend notice. The SQLite `provider_limit_events` row attributes that
refusal to `comtechspare-f7a6`, with provider `opencode` and account-wide model scope
(empty stored model). The subsequent Test A refusal is recorded under the legacy
identity (empty stored account id), separately from B.

At 08:52:58, the transcript recorded Test B → Test A (usage limit), and OpenCode's same
native session/process run changed from `aio-mimo-comtechspare-f7a6` to
`xiaomi-token-plan-ams`. The process observed before/after handoff was PID 30917;
no respawn was observed for this automatic handoff. Native persisted user and assistant
message metadata records `variant: low` on BOTH providers, agreeing with the displayed
Low setting. This is native effort evidence, not just the app label.

The next native request on A also returned 429 `quota exhausted`, after which no successful
answer could be recorded. Thus completion of interrupted work is unverified. Both accounts
are configured Europe; the Singapore/China legacy case and target-refuses-effort warning
case were not exercised. The app session was terminated to stop further attempts.

Receipts: `limit-rows.json`, `native-model-variants.json`,
`native-provider-log-slice.log`, `lifecycle-log-slice.json`. The latter contains only this
run's two disposable instance ids and selected non-secret lifecycle fields.

#### 5. Hibernate / wake — FAIL (LT-711)

First, hibernating the errored exhausted session was correctly refused with
`expected 'idle'`. After an explicit respawn switch to B, hibernate and wake succeeded,
but the restored account was A and replay again hit quota. The original message and
switch notes remained in the rendered transcript; this does not prove native full-history
resume or successful tool-history continuation.

A separate control removed provider-turn/quota ambiguity: `id2cvg6uq` started idle on A,
PID 58156; explicit in-place switch to B kept PID 58156. Immediately before hibernate its
account was B; while hibernated it was still B with no PID. Wake returned success and
ready state with PID 58319, but account A. No user prompt or model turn was sent for this
control. This confirms a stale account restore, not a consequence of an exhausted turn.

LT-711 is registered. Source tracing confirms wake restores the saved continuity stamp;
starting tracking on an already tracked session does not refresh it, and successful
account-only handoffs do not use the provider-swap continuity update. Repair and a fresh
same-account live re-run are required before this check can pass.

Receipts: `wake.js.result.json`, `wake-account-control.js.result.json`,
`lifecycle-log-slice.json`.

#### 6. Windows account execution — PARTIAL; negative admission passes

The read-only Windows diagnostic reports installed Node v24.22.1 and OpenCode 1.19.0,
`opencode auth list` exit 0 with zero credentials, and neither required provider id.
Its on-disk worker implementation contains region validation, the binding check before
adapter creation and authenticated-account advertisement. The running worker is connected;
this is not an outage. A new deployment was not asserted necessary merely from the old doc.

An actual coordinator `run_on_node` request targeted `windows-pc`, provider `opencode`,
logical MiMo Europe model. It was refused before a provider session started:
`[cli_not_signed_in] Provider "opencode" is not proven signed in on worker node "windows-pc".
Sign in on that worker or choose another advertised provider.` This is a real negative
admission result with a concrete remedy, not a simulated unit result.

The positive worker turn, per-account missing-key case with an otherwise signed-in CLI,
placement preference, worker-only alternate credentials and rejected-alternate automatic
resend controls remain open. The current worker needs its own account sign-ins. No keys
were disclosed/transferred to the worker and no production worker deployment/restart was
performed. The diagnostic helper was terminated; the refused MiMo request created no
running helper to clean up.

Receipt: `external-prerequisites.json`. A missing worker sign-in is a technical prerequisite;
it is not by itself a request for James to deploy or buy anything.

#### 7. Per-account allowance — NOT RUN beyond prerequisites

The isolated app has no saved usage sessions or Chrome associations for these accounts;
Settings explicitly says no saved usage login and offers Connect usage independently of
coding sign-in. Coding credentials do not supply console allowance. The live Windows
console is signed into one account, but reading its Token Plan page was stopped by the
Browser Gateway `requires_user` challenge cited above. A second independently authenticated
console/profile and two current allowance readings were not established.

No existing Chrome session was signed out, closed, repointed or modified. Separate sections,
console-number matching, >=90% steering, removal without Default fallback, association-change
refresh races and compensation selection therefore remain unverified by this run. Existing
unit coverage is not substituted for this live acceptance.

Only the actual Browser Gateway approval/manual challenge is an established human boundary.
After it is resolved, account/console inventory and secure credential-fill investigation
remain agent work; no new subscription is assumed necessary without current evidence.

#### 8. Real exhaustion fixture — PARTIAL; observed shape retained and detector verified

Captured the real error, rather than inventing another body:

- OpenCode log, 08:51:47.862 UTC, run `78497220`, second-account provider:
  `AI_APICallError: quota exhausted`; later legacy-account requests give the same error.
- Actual adapter/ACP prompt result:
  `ACP session/prompt failed: Internal error: quota exhausted (-32603)`.
- OpenCode's read-only native message store supplies HTTP **429**, message **quota exhausted**,
  and exact body below, independently for the B and A refusals:

```json
{
    "error": {
        "code": "429",
        "message": "quota exhausted",
        "type": "limitation"
    }
}
```

`recordProviderEvents` was initially off, so the initial two refusals were not in the
capture ledger. It was enabled in the isolated profile before respawn/wake, and the
subsequent actual refusal is durably captured (for example event
`c72394ee-a864-41af-919b-774c7b070513`, sequence 27) with `turnEnding.reason: quota`,
`quota.exhausted: true` and the exact prompt-error text. However its raw adapter error
contains only name/message/stack; it does not preserve upstream HTTP status/body.
Those fields come from the native OpenCode store, not the capture ledger. Do not claim
that the ledger captures fields it does not have. Whether this additional retention is
wanted needs separate remediation scope; no artificial rows were inserted.

Added the credential-free real wording and body provenance beside the Phase 0.1 fixtures
in `src/main/cli/adapters/acp-provider-limit.spec.ts`. Both the baseline and the focused
post-change run pass. The new fixture participates in `isAcpProviderLimitMessage` and
`tagAcpProviderLimit` → `detectErrorProviderLimit` checks for parked quota, with no fabricated
reset time. No credential is present in the fixture or retained evidence.

Receipts: `native-quota-errors.json`, `native-provider-log-slice.log`,
`quota-captures.json`, `baseline-provider-limit.log`, `fixture-provider-limit.log`.

### Verification and cleanup

Current verification receipts are retained in `verification-results.json` and the command
logs in the evidence directory:

- PASS: `npx tsc --noEmit`, `npm run typecheck:spec`, `npm run lint`,
  `npm run check:ts-max-loc`, `npm run check:ui-hints`, `npm run build:main`,
  `npm run build:renderer`. The renderer build warns about the existing initial-bundle
  warning budget but exits 0.
- PASS: baseline and changed `acp-provider-limit.spec.ts` focused runs; all ten assertions
  in that file also pass in the final full suite and the later focused baseline recheck.
- FAIL (exit 1): the unsharded, cache-disabled full `npm run test:quiet`, with four workers,
  reports one failed assertion in unchanged `scripts/__tests__/dependency-compatibility.spec.ts`
  and 35,366 passed assertions. It also reports an unhandled source-map JSON parse error
  (`Unexpected token` replacement character). Neither error is suppressed or reclassified green.
- The failing dependency check reproduces alone alongside the passing changed fixture.
  `package.json` and `package-lock.json` in this worktree are byte-identical to HEAD, but
  the pre-existing linked install belongs to the root checkout, whose manifest now has
  an additional direct `@modelcontextprotocol/sdk` dependency. `dependency-baseline.json`
  retains both sets of hashes and the manifest difference. No dependency file was changed,
  no test was weakened, and a second full run against the same incompatible linked install
  was not substituted for a clean-install result. A lockfile-matched full-suite pass remains
  unavailable; the extra runner source-map error was not independently diagnosed.

The live app was built from this worktree's source against that existing linked install.
Angular development prebundling had to be disabled because it left linked Angular libraries
unprocessed (JIT compiler error); the subsequent dev renderer booted normally. Chromium
148 does not implement `Emulation.setPageVisibilityOverride`; focus emulation itself succeeded
and every used DOM probe reports `document.hidden === false`. Early unsupported role-seeding
attempts were rejected and then replaced with the existing `selectHarnessRole('coordinator')`
flow. None of these harness setup failures was filed as a MiMo defect.

A fresh review of the task diff found only the observed-error fixture and documentation;
all eight evidence subsections and the two complete register entries were checked. The
quoted DOM values, wake transition, native 429 body and native Low variants were re-read
from the retained observation files and asserted again. No product implementation was
changed: the only executable-source change is the required observed-error test fixture.
LT-710 and LT-711 remain open in the active root-owned
[follow-up plan](2026-10-27-mimo-account-state-remediation_plan.md), which is untracked.
The closed July remediation plan was deliberately left unchanged.

Both disposable dev sessions were terminated; the isolated automation list is empty;
`recordProviderEvents` was restored to false. The remote diagnostic helper is terminated.
The owned supervisor, renderer and Electron processes are gone and both test ports stopped
answering (`cleanup-check.json`). The installed Harness and existing Windows worker were
not restarted. After the initial report, command receipts and seal were written, the disposable profile,
worktree `dist`, Angular compile cache and scratch runtime were deleted. OpenCode's own CLI
also deleted only this run's six native sessions, each checked against the exact worker
scratch directory first; the shared vendor database and all other sessions remain in place.
The follow-up read found zero native sessions under that directory. Pre-existing linked
dependencies/shared caches were preserved; no dependencies or browser binaries were installed.
Cleanup receipts confirm five owned app/supervisor processes gone and both ports closed.
The final seal includes the cleanup receipts and updated report. No commit, staging, stash,
branch change or live-test completion rename has been performed. The queue coordinator owns independent
verification and any closure.


## Evidence run — 2026-10-27 verifier follow-up (round 1)

As-built repair and repeat checks run from the assigned queue worktree. This source document
remains only in the root checkout as instructed. The following receipts are new files in the
worktree, so the coordinator can checkpoint/land them with the code; no copy of this document,
active plan, dependency tree or runtime is placed in the evidence folder.

Branch-owned receipts: [verifier follow-up evidence](2026-10-10-mimo-multi-account_evidence/2026-10-27-queue-61bedf-r2/).
Active untracked plan: `/Users/suas/work/orchestrat0r/ai-orchestrator/docs/plans/2026-10-27-mimo-account-state-remediation_plan.md`.
Register links now target the branch-owned DOM/wake/capture receipts, rather than an evidence
anchor or untracked plan absent from the branch. The coordinator remains responsible for
closing and collecting the root source document; this worker has not copied or renamed it.

### Per-check results and remaining requirements

| Check | This follow-up's actual result | Remaining requirement |
| --- | --- | --- |
| 1 | Prior seeded Settings PASS retained; profile list re-read live with both authenticated bindings. | No open seeded-Settings requirement. |
| 2 | LT-710 repaired and live header/composer DOM recheck passes. Explicit switch and same-process automatic handoff work. | Successful next tool turn still cannot complete: both accounts return real 429. |
| 3 | Repeated real tool request on B; native selected provider is `aio-mimo-comtechspare-f7a6`. | Quota remains exhausted. Successful multi-turn tool/reasoning-content round trip and two-console consumption comparison remain open. |
| 4 | Repeat actual B → A quota handoff uses the same PID and native session; Low effort persists on both native message records. | A also returns 429, so interrupted work completion remains open. Current legacy region is Europe; the conditional Singapore/China case has no matching credential/profile. No actual target refused Low, so no real refusal/fallback warning was observed. |
| 5 | LT-711 repaired; immediate A → B → hibernate → wake control now remains on B. Actual lifecycle regression also preserves prior history. | Successful real-provider full-history/tool continuation remains unverified while quota is exhausted. Unit history evidence is not substituted for paid live success. |
| 6 | Fresh Windows diagnostic still finds zero OpenCode credentials. Fresh actual MiMo remote admission is refused before spawn. | Positive account execution, preference, worker-only alternative and rejected-alternative resend controls need Windows-local sign-ins. No worker restart/deployment was inferred or performed. |
| 7 | Navigation approval was subsequently granted; existing Windows console plan usage is readable and shows 100.0%. | Only one independently authenticated MiMo console is available; it is not proven bound to A/B. Both isolated saved usage sessions remain disconnected. Two-account percentages, compensation, association removal/race and steering stay open. |
| 8 | Fresh native B/A refusals and actual capture-ledger rows retained; wording fixture still covered. | Exact upstream HTTP status/body in the ledger remains absent, now explicitly assigned to LT-712. |

### Account state repairs and executing-path evidence

LT-710: replaced the parent select's early `[value]` assignment with option-level `[selected]`
bindings, including draft's automatic option. After real asynchronous account loading,
`chips-ready.json` records BOTH session placements labelled MiMo Test B, native selected
value `comtechspare-f7a6`, B selected and A unselected. Focus emulation was enabled before
every DOM assertion and each receipt records `hidden: false`. Draft, session and continuation
delayed-list regressions all fail on the original implementation and pass with the repair;
existing confirmation/cancellation and ownership tests remain intact.

LT-711: successful in-place handoffs update the tracked account stamp and write through using
the already-held session mutex before announcing success. Account-only respawns now use the
existing continuity update/write-through as well. Only provider swaps clear a native cursor
or overwrite the provider-session handle; account-only writes preserve the current cursor.
`wake.json` records A PID 59447 → B PID 59447 → hibernated B/no PID → ready B PID 60069.
Low effort and logical Europe model survive. No model turn was sent in that control.
`continuity-wake.json` independently reads the disk-backed B stamp. An empty native history
may get a new session identity on wake, so that control is not claimed as full-history native
resume. A new disk-backed regression drives the real handoff, real hibernate and real wake
methods with a prior user/assistant transcript and checks the account at adapter construction.
A respawn regression and rejected-admission rollback control cover the second branch.

`regression-controls-before-repair.log` records expected failures with only this worker's
three production repairs temporarily removed; they were restored byte-for-byte in a finally
block before further work. `focused-regressions-final.log` records the repaired passing run.
No existing expectation was loosened, test removed or skipped, or configuration changed.

### Repeat real provider turn and quota handoff

`switch-send.json` and `turn-observation.json` record a real read-only request for the fixture
marker after an explicit A → B switch. B's refusal at 09:37:54 UTC was followed by the
same-process handoff to A at 09:37:59 UTC. A's refusal followed at 09:39:09 UTC.
`native-messages-final.json` records the same native session on B then
`xiaomi-token-plan-ams`, both with `variant: low`, both HTTP 429 and exact `quota exhausted`
limitation bodies. `quota-limit-rows.json` independently attributes the two limits to B and
legacy respectively. The transcript has both account-switch notes and the interrupted
request, without a successful tool result or assistant answer. The app was terminated only
after observing the final error state; no further quota retries were left running.

The first app launch hit an initial SQLite `database is locked` error; restarting the same
isolated profile resolved startup. A subsequent earlier app run received an
`electron-before-quit` event before its prompt settled (cause not established), so that
aborted prompt was not counted as successful or exhausted. The final repeated request above
is the evidence for both accounts' current refusals. App ports/profile were isolated as
required; the installed Harness was not restarted or driven.

### Current external and human prerequisites

Fresh credential lookup used the documented scratch-vault route: unlock, sync, name/field-only
MiMo inventory, lock and delete temporary vault. `credential-inventory.json` contains only
presence metadata, never secrets. The available vault item is a Token Plan API credential,
not a saved MiMo console username/password. The shared local reference's field names were
also checked. Existing installed local OpenCode keys were used without copying them into
repo files, fixture source, browser typing or remote-agent prompts.

`windows-prerequisites.json` records a fresh diagnostic: Node 24.22.1, OpenCode 1.19.0,
auth-list exit 0, zero credentials, both required provider IDs absent. The diagnostic helper
was explicitly terminated. A second real remote MiMo request returned
`[cli_not_signed_in]` before any instance was created. This is a technical sign-in prerequisite,
not evidence of an outage or a requirement to deploy. No secure channel for handing local
API secrets into the worker's CLI login is provided by the remote-agent prompt tool; no
secret was sent through that tool and no plaintext credential transfer was attempted.
Routine remote sign-in remains open work once a secure credential route is available.

Browser Gateway preflight confirmed windows-pc and its extension ready. The navigation
challenge `ca5e2e8d-bc43-4bdf-8977-10219cc06e0c` changed from pending to approved; the
original action was retried with that approval, then the console's actual Plan usage link
was inspected and followed. `console-allowance.json` records Max Monthly Plan, current
82,015,973,228 / 82,000,000,000 (100.0%), valid until 2026-11-10 23:59:59 UTC, Europe.
No masked API key, cookie, token or identity value was retained in that receipt.
This one console reading does not establish account A/B identity or a two-console comparison.
Only one current MiMo tab/profile was advertised. No existing profile was signed out or
reassigned, no subscription was purchased or changed, and no Mac Chrome was opened.
A second authenticated console identity and its association remain missing; if an identity
challenge cannot be satisfied by an authorised saved login, that specific sign-in step needs
James. The earlier navigation approval is satisfied and is no longer a blocker.

### Check 8 ownership

LT-712 now owns the capture-field limitation in the branch remediation register and active
root remediation plan. Fresh `quota-captures.json` shows Error name/message/stack and quota
classification, without upstream status/body. Native HTTP evidence is retained separately.
Source trace: `settleAcpErrorResponse` constructs an Error from message/code;
`toJsonSafeProviderEventPayload` projects Error name/message/stack/cause; turn-error capture
only keeps statusCode when already attached. The adapter cannot fabricate HTTP fields that
OpenCode omits. The registered acceptance requires actual ACP-envelope provenance and safely
redacted retention or an explicit supported-transport decision. This check remains partial.

### Verification and cleanup

The linked root dependency install had different manifests. It was preserved, then a genuine
`npm ci --ignore-scripts --no-audit --no-fund` and the documented native preparation ran in this
worktree only. No package manifest or lockfile changed. The previously failing dependency
compatibility check passes against this install. Install/native receipts are retained.

The extra source-map failure is now independently reproduced: the exact convert-source-map
parser used by Vitest rejects map-like template text in
`tsx/dist/register-B1c7OH6V.cjs` and `tsx/dist/require-CBjy4Foe.mjs`, each with the same
Unexpected token replacement-character JSON error. `source-map-scan.json` retains the file
names and parser result. This is diagnostic evidence, not a claim that an unhandled runner
error may be ignored. The final full-suite result and independent final verdict will be
recorded after they finish. No full-suite success is asserted yet.


Final gate outcome for this follow-up: **FAIL / campaign remains open**.

- PASS: main typecheck, specification typecheck, lint, TypeScript size gate, UI-hint gate,
  main build and production renderer build. The renderer emits its existing bundle-budget
  warning and exits 0. Earlier fixture-setup/spec-typecheck failures are retained in command
  receipts alongside the corrected passing runs; no failed result was erased.
- PASS: worker focused regressions; independent fresh reviewer separately runs the five
  relevant MiMo files and reports all passing, with no actionable code findings or test
  weakening. The real DOM and wake receipts agree with that source review.
- FAIL, exit 1: cache-disabled, unsharded full `npm run test:quiet` with four workers on the
  lockfile-exact local install. Two assertions in unchanged
  `default-loop-native-finality.spec.ts:109` fail because its child-final-written marker is
  false. The file then passes all eight tests alone with one worker and no edits
  (`timeout-isolation.log`). This establishes non-reproduction in isolation, not a proven
  cause or a full-suite pass. Full raw output and JSON failure summary are retained.
- The same full run also reports one unhandled source-map JSON parse error. LT-713 now
  owns this test-toolchain defect. Direct parser reproduction and identical bundle hashes
  narrow the problem to map-like text in locked tsx bundles; the original generating
  full-suite stack remains unidentified. The independent reviewer tried twelve candidate
  suites without reproducing that full-run reporting error. No vendor patch, parser
  suppression, test exclusion, changed expectation or unsupported dependency update was used.
- Final independent verdict is **FAIL** because the overall full-suite gate is red and live
  prerequisites remain open. Its review found no actionable MiMo code defect. The verdict
  and independent focused results are retained in `independent-review.json`; no claim of
  complete implementation, green full verification or plan closure is made.

Verifier findings disposition:

| Finding | Actual disposition |
| --- | --- |
| 1, stale account on wake | Repaired; real no-turn wake and disk-backed actual lifecycle regression pass. Successful paid history continuation is still open. |
| 2, wrong dropdown selection | Repaired; both real controls and all three delayed-loading modes pass. Successful paid next turn is still open. |
| 3, unfinished external cases | Revisited every case; repeated quota failures, worker admission/sign-in evidence and approved console usage are recorded. Cases lacking real prerequisites remain open, not falsely checked off. |
| 4, capture gap without owner | LT-712 now assigns provider adapter/event-capture ownership and exact acceptance criteria. Actual capture-field implementation remains open. |
| 5, dangling branch evidence links | Register and backlog now link to branch-owned receipts; the root-only source document and active untracked plan were not copied or staged. |
| 6, bad install / undiagnosed parser error | Real local install fixes the dependency check. Parser error has an exact direct reproduction and LT-713 ownership, but no safe supported fix is established; the full-suite gate remains red. |

Cleanup evidence: `cleanup-app.json` confirms the final disposable session terminated,
recordProviderEvents restored to false, and no isolated live instances remaining.
`process-cleanup.json` confirms owned supervisor/renderer/Electron PIDs gone and ports
14862/9862 closed. `native-cleanup.json` confirms deletion of only this task's three native
sessions after checking their exact scratch-directory ownership, with zero remaining.
The fresh Windows diagnostic helper was terminated. No installed Harness restart, worker
restart/deployment, subscription change, credential transfer, commit, staging, stash,
branch/worktree creation/change or document completion rename occurred.

The report and command receipts are written before disposable runtime removal. The final
runtime-cleanup receipt and seal record removal of the local dependency install/Electron
binary, dev profile, worktree builds, generated caches and owned scratch files. The original
linked dependency layout is restored, and shared installs/caches and unrelated sessions are
preserved. Cleanup status is not evidence that the remaining live requirements passed.

Cleanup completed 2026-10-27 10:01 UTC: the installed task-local dependencies/Electron,
worktree dist, isolated dev profile, failed-test temporary profile and owned helper source tree
were removed. The original linked dependency layout is restored. No task scratch directories
remain; only evidence logs/receipts are retained. A transient `.DS_Store` prevented the first
remove; a bounded retry removed that known metadata file and completed cleanup. Whole-machine
`ps` enumeration was denied, so process evidence is explicitly limited to owned PID checks and
closed ports. `runtime-cleanup.json` and the final seal retain those actual outcomes.


## Evidence run — 2026-10-27 verifier follow-up (round 2)

**Outcome: OPEN, 1 of 8 checks passes.** This is an evidence repair and targeted recheck,
not a claim that missing live prerequisites or the failed full-suite gate have been resolved.
Production code, tests, dependencies and test configuration are unchanged in this follow-up.
The assigned branch/worktree was used without staging, committing, stashing or changing branches.
The source document is edited only in the root checkout; the active plan remains untracked there.

Branch-owned current receipts:
[round-2 follow-up](2026-10-10-mimo-multi-account_evidence/2026-10-27-queue-61bedf-r3/).

### All eight checks and the remaining acceptance

| Check | Result and evidence reviewed in this follow-up | What is still open |
| --- | --- | --- |
| 1 | **PASS.** Rebuilt main process; launched the worktree dev renderer on 14862 with isolated profile `/tmp/aio-lt-queue-d161bedf` and debug port 9862. Actual Settings DOM again shows ordered A/B, authenticated bindings, Enabled, automatic-use choices, correct end-of-list move controls, Rename, non-legacy Remove, three regions, name/Chrome inputs, limit policy and ownership confirmation. Focus emulation precedes every DOM probe; `hidden: false`, no path/key-shaped text. [Current DOM](2026-10-10-mimo-multi-account_evidence/2026-10-27-queue-61bedf-r3/check1-current.json). | None for seeded Settings acceptance. This does not assert a successful paid turn. |
| 2 | **OPEN / partial.** Reread branch-owned header/composer and switching receipts from the prior follow-up. They establish selected B and the account-switch notice, not a successful next tool turn. | A successful real next turn and complete quota-banner acceptance. Latest retained real requests on both accounts returned 429; no new paid attempt is counted in this follow-up. |
| 3 | **OPEN / quota prerequisite.** Reread native B request/error records and current bindings. The real request used the second provider, but no tool result or assistant answer completed. | Usable second-account allowance, successful multi-turn tool/reasoning round trip, and proven separate console consumption. Binding authentication is not successful usage. |
| 4 | **OPEN / partial.** Reread same-PID/native-session B → A automatic handoff and both native Low variants. No model turn was sent by this follow-up. | Successful interrupted-message completion. Conditional unsupported-effort/cross-region cases have no matching observed target refusal or Singapore/China legacy credential. Do not manufacture these prerequisites or infer native selection from the model label. |
| 5 | **OPEN / partial.** Reread repaired no-turn wake receipt: B remains B; actual lifecycle regression also preserves prior transcript. | Successful real-provider full-history/tool continuation. No-turn continuity and unit history cannot close paid continuation. |
| 6 | **OPEN / sign-in prerequisite.** Current remote-node inventory reports Windows connected with OpenCode supported. The latest retained diagnostic still reports zero OpenCode credentials, and real negative admission was refused before spawn. That auth diagnostic was not rerun or represented as a new reading. | Windows-local account sign-ins through an authorised secure route, positive execution, preference, worker-only alternative and rejected-alternative controls. No new secure terminal credential-fill route was found; ordinary remote-agent prompt text is not a secret channel. This is agent technical work pending a safe route, not automatically a James-only task. |
| 7 | **OPEN / usage identity prerequisite.** Windows Browser Gateway preflight and real tab inspection succeeded. The existing console again shows Max Monthly Plan, 82,015,973,228 / 82,000,000,000, 100.0%, ending 2026-11-10 23:59:59 UTC. Inventory contains one MiMo tab/profile; its A/B identity remains unproven. [Selected non-secret observation](2026-10-10-mimo-multi-account_evidence/2026-10-27-queue-61bedf-r3/console-prerequisite.json). | Two independent authenticated account usage sessions and associations, console-number comparison, isolation/removal/race/compensation and steering checks. The earlier navigation approval is satisfied. Only a specific identity challenge with no authorised saved-login solution would require James; no fresh identity challenge was attempted here. |
| 8 | **OPEN / LT-712.** Reread capture-ledger rows and separate native HTTP body evidence. Existing observed-error fixture passes targeted coverage. | Exact upstream status/body retention or an explicit supported transport decision under LT-712. Registering an owner and a wording fixture does not satisfy the missing ledger fields. |

No subscription purchase, top-up, identity reassignment, production worker deployment/restart,
credential disclosure/transfer, console sign-out or Mac Chrome fallback was performed. The
readiness answer authorises available checks and prerequisite investigation, not those actions.

### Verifier finding dispositions

1. **Seven checks open: remains unresolved.** The header and table make that explicit.
   No successful turn, worker sign-in, second console identity or missing capture field has
   been inferred from source/tests. The coordinator must retain this document's open state.
2. **Ignored command receipts: repaired.** Every non-raw r2 `.log` summary now has a byte-identical
   `.txt` copy visible to Git. The [retention manifest](2026-10-10-mimo-multi-account_evidence/2026-10-27-queue-61bedf-r3/evidence-retention.json)
   records original/retained paths, byte counts and hashes; `git check-ignore` returned 1 with
   no matches for all retained copies. Preferred branch-resident receipts are
   [expected regression failures before repair](2026-10-10-mimo-multi-account_evidence/2026-10-27-queue-61bedf-r2/regression-controls-before-repair.txt),
   [passing repaired regressions](2026-10-10-mimo-multi-account_evidence/2026-10-27-queue-61bedf-r2/focused-regressions-final.txt),
   [original isolated finality pass](2026-10-10-mimo-multi-account_evidence/2026-10-27-queue-61bedf-r2/timeout-isolation.txt), and
   [failed full-suite summary](2026-10-10-mimo-multi-account_evidence/2026-10-27-queue-61bedf-r2/full-suite.txt).
   Historical receipts/seals are preserved rather than rewritten. Original raw output remains
   local; the command summaries and new focused raw receipts are retained with the branch.
3. **Root-only check-1 evidence: repaired.** The original
   [check1.js.result.json](2026-10-10-mimo-multi-account_evidence/2026-10-27-queue-61bedf/check1.js.result.json)
   and [scroll-mimo.js.result.json](2026-10-10-mimo-multi-account_evidence/2026-10-27-queue-61bedf/scroll-mimo.js.result.json)
   are now also in the item worktree, byte-identical to the root observations and listed in
   the retention manifest. The current live repeat is additional evidence. The worker did not copy or edit the pre-existing tracked worktree document.
4. **Unregistered finality failure: registration repaired; failure unresolved.** Added LT-714
   with index row, observed behaviour, unconfirmed cause, owner, required behaviour and
   acceptance, plus status in the active root remediation plan. A new isolated one-worker run
   failed `partial-unpaused` at the same final-written assertion; it is retained in
   [finality-isolation.txt](2026-10-10-mimo-multi-account_evidence/2026-10-27-queue-61bedf-r3/finality-isolation.txt).
   The earlier isolated pass does not establish overload, and this failure is distinct from
   LT-713's parser error. No test was edited, weakened or retried solely to obtain green.

### Verification, review and cleanup

Current main typecheck and main build exit 0. A first focused MiMo run also exits 0.
Earlier command receipts used `AIO_TEST_CACHE=0`, which this runner does not read; those
historical descriptions of cache-disabled execution are not established by that flag.
The final targeted run uses the documented `AIO_TEST_NO_CACHE=1` explicitly and records its
actual result separately below. This correction does not invalidate the historical observed
assertion failures, and no previous full-suite FAIL is reclassified as PASS.

The full suite, spec typecheck, lint, size/UI-hint gates and production renderer build were
not repeated for this documentation/receipt-only follow-up. Their prior exact results are
preserved. The worktree main build and current dev-renderer compilation did run. The overall
canonical full-suite result remains FAIL, owned by LT-713/LT-714; there is no full-suite pass.

The first new live probe failed because its scratch JavaScript had an incorrectly escaped
regular expression. No DOM assertion was counted from that attempt; its exit 1 and cleanup
are retained. Correcting only the probe and reusing the same stopped owned profile produced
the passing Settings DOM receipt. No product change was made for that harness error.

The first fresh completion-gate agent request failed before creating it:
`failed to load model context ... no rollout found for thread id`.
[Exact tool failure](2026-10-10-mimo-multi-account_evidence/2026-10-27-queue-61bedf-r3/independent-review-attempt.json).
Retrying with an empty fresh context successfully started a reviewer. Its result is recorded
below when available. No independent overall PASS is claimed while acceptance and full-suite
defects remain unresolved. The worker's own diff review is not substituted for it.

Both owned app attempts have stopped their Electron/renderer process groups and confirmed
owned PIDs gone and ports 14862/9862 closed. No provider instance or automation was created.
Runtime removal follows the report/command receipts and pre-cleanup seal; the final cleanup
receipt and seal will record exactly which owned profile/build/cache/helper paths were removed.
No dependency install, database cluster or browser binary was installed by this follow-up.


Final targeted outcome for this follow-up: **FAIL, exit 1** with
`AIO_TEST_NO_CACHE=1`, one worker, no assertions/configuration/source edits. All five MiMo
files pass (91 assertions); two native-finality assertions fail: `partial-no-native-cost`
has no final-written marker at line 109, and `partial-native-error` receives `Claude CLI timeout`
instead of `Claude CLI reported error_during_execution` at line 116. Both belong to the
open LT-714 investigation; a shared cause has not been proven. The
[command output](2026-10-10-mimo-multi-account_evidence/2026-10-27-queue-61bedf-r3/targeted-cold.txt),
[raw output](2026-10-10-mimo-multi-account_evidence/2026-10-27-queue-61bedf-r3/targeted-cold-raw.txt)
and [JSON result](2026-10-10-mimo-multi-account_evidence/2026-10-27-queue-61bedf-r3/targeted-cold-results.json)
are branch-resident, Git-visible receipts. This red result was not retried green.

Root Git status reports the owning livetest as modified (` M`) and the active remediation
plan as untracked (`??`). No source-document entry was created or modified in the item worktree. New
branch evidence remains unstaged for the queue coordinator to checkpoint; Git-visible does
not mean the worker staged or committed it.


Source-routing check: contrary to the task's assumption that no worktree copy exists, Git
already tracks a copy of this livetest in the assigned worktree. Its creation time predates
this follow-up, and its contents remain byte-identical to HEAD. It was neither copied,
modified nor removed by this worker. All new report edits are solely at the instructed
absolute root path. The [routing receipt](2026-10-10-mimo-multi-account_evidence/2026-10-27-queue-61bedf-r3/source-document-routing.json)
records that distinction so the coordinator does not mistake the stale tracked copy for
the authoritative updated report.


Independent review result: **VERDICT: FAIL overall; receipt warning resolved**. The fresh
reviewer independently checked all 21 retained pairs, source/test integrity and current
result files. It found no actionable MiMo code finding; renderer changed-line wording was
“All clear”. It did identify one command receipt that pointed the failed first smoke attempt
at the subsequently overwritten successful output. The first attempt now references its
retained `live-smoke-attempt1.txt`, `launch-attempt1.json` and `app-cleanup-attempt1.json`;
the successful attempt remains separate. The reviewer reread that correction and confirmed
no remaining actionable receipt finding from that check. Exact findings, limits and follow-up
are in [independent-review.json](2026-10-10-mimo-multi-account_evidence/2026-10-27-queue-61bedf-r3/independent-review.json).
It did not rerun tests, browser checks or runtime actions. This is not an overall PASS:
seven acceptance checks and LT-713/LT-714 remain open.

Cleanup completed 2026-10-27 at 10:19 UTC, after the initial report, command receipts and
pre-cleanup seal were written. Removed the owned `dist`, `/tmp/aio-lt-queue-d161bedf` and
`_scratch/mimo-r3` trees, including the isolated databases and helper source. No dependency
install, browser binary or database cluster had been created. Shared dependency/cache links
were preserved; the current focused command output is retained as text/JSON receipts.
[Runtime cleanup](2026-10-10-mimo-multi-account_evidence/2026-10-27-queue-61bedf-r3/runtime-cleanup.json)
and owned-PID/closed-port receipts state the actual scope. The final seal follows this review
and cleanup entry. No completion rename, commit, staging, stash, deployment, branch change
or worktree creation was performed. Evidence is ready for the coordinator's verification;
**the livetest itself remains OPEN, 1 of 8 passed**.


## Evidence run — 2026-11-08 (queue re-run)

Outcome: **OPEN, 1 of 8 checks passes.** No check moved to PASS in this run. No product code was
changed; the worktree register gained one new defect (LT-1007). Receipts are on the branch:
[2026-11-08 re-run observations](2026-10-10-mimo-multi-account_evidence/2026-11-08-queue-61bedf-r4/observations.md)
and [redacted log slice](2026-10-10-mimo-multi-account_evidence/2026-11-08-queue-61bedf-r4/app-probe-log-slice.txt).

### What happened in this run

- **Quota, read on the second account's console (windows-pc, read only):** Max Monthly Plan at
  82,015,973,228 / 82,000,000,000, **100.0% used**, valid until 2026-11-10 23:59:59 UTC. The
  visible console matches the second account's stored key only (booleans, no values). The first
  account's console is not open on any machine I could reach. So a paid turn on the second account
  would be refused with quota exhausted, as on 2026-10-27.
- **Isolated dev app:** launched from the worktree on `/tmp/aio-lt-queue-d161bedf`, debug port 9862,
  renderer 14862, focus emulation before every DOM read. Two boot blockers were worked around and
  disclosed in the receipt: renderer prebundling was switched off on the command line, and the
  packaged Harness's thin-client port (4880) was avoided by setting `thinClientWsEnabled` to false in
  the throwaway profile's settings file (an agent-read-only setting, changed at file level only).
- **Blocker for every paid check:** the app's OpenCode probe runs the CLI through the macOS signal
  fence (`sandbox-exec`). This queue worker is already sandboxed, so the nested `sandbox-exec` fails
  with `sandbox_apply: Operation not permitted` and every CLI probe exits 71. A MiMo session therefore
  fell back to Claude, and the account rows read `Could not check`. Filed as
  [LT-1007](livetest-remediation-register.md#lt-1007).
- **Worktree dependencies:** the worktree's `node_modules` had vitest 5.1.0, which does not match the
  branch lockfile (4.1.12), and `build:main` failed on two bench files. Reinstalled with
  `npm ci --ignore-scripts` and `npm run rebuild:native` inside the worktree. After that,
  `build:main` and `build:aio-mcp-dist` pass.

### Per-check results

| Check | This run's actual result | Remaining requirement |
| --- | --- | --- |
| 1 | Layout re-read on the clean build: both accounts in order, controls and add row present, no key- or path-like text. Sign-in shows `Could not check`. | None for the seeded Settings layout (earlier PASS receipts stand). The sign-in state is not re-confirmed in this run, so I do not count it as a fresh pass. |
| 2 | OPEN. No MiMo session could start (LT-1007). Explicit switch was not reached on a MiMo session. | A successful next tool turn on either account, and the real quota-parked banner with its account select. Blocked by quota (100% on B) and by LT-1007. |
| 3 | OPEN. No paid request this run. | Usable allowance on a second account, successful multi-turn tool round trip, two-console comparison. Quota is 100% today. |
| 4 | OPEN. No handoff run this run. | Interrupted-message completion after the in-place switch. Same blockers as 2. The Singapore/China legacy case and target-refuses-effort case still lack a matching credential or observed refusal. |
| 5 | OPEN. Not run this run. | Full-history continuation on the real provider. Same blockers as 2. |
| 6 | OPEN. The Windows diagnostic was not repeated this run; the admission result is carried from 2026-10-27. | Windows-local sign-ins through an authorised secure route, positive execution, preference, worker-only alternative, rejected-alternative resend. Not a James action yet: the secure route is an agent task still to be chosen. |
| 7 | OPEN. Console read today shows the second account only. | Independent authenticated console for the first account, then two-account percentages, compensation, association removal and race, and steering. The first account's console needs a sign-in in a Windows browser profile. The 2026-10-27 vault lookup found no saved console login; that lookup was not repeated today. |
| 8 | OPEN. No MiMo refusal captured this run. | LT-1010 (exact upstream status and body retention). Unchanged. |

### Needs James (decisions only he can make)

1. **Where the MiMo checks run.** Either (a) run the dev app, or the checks, from a session that is
   not inside an agent sandbox, or (b) approve turning the signal fence off for this campaign's
   throwaway profile (`providerSignalFenceEnabled`, read-only for agents by design). Option (b)
   weakens a safety control, so it is his call, not the worker's.
2. **LT-1007 fallback policy.** When the fence cannot be applied, should ordinary provider CLI
   spawns be refused, or run unfenced with a visible notice? This changes a safety boundary.
3. **Quota.** The second account's plan is at 100% until 2026-11-10. Checks 2-5 need a reset or a
   renewal. Buying or renewing is his decision; this run bought nothing.
4. **Console sign-in for the first account (check 7).** Only if no saved login exists after an agent
   lookup. The Windows browser sign-in itself may need his password or MFA.

### Verification and cleanup

- `npm ci --ignore-scripts --no-audit --no-fund` and `npm run rebuild:native` ran inside the worktree.
  `npm run build:main` and `npm run build:aio-mcp-dist` pass. No source file changed, so the full
  gate was not rerun. Typecheck, lint and the full suite were not run in this run.
- `src/main/cli/adapters/codex/generated/app-server-protocol.gen.ts` was regenerated by the
  `prebuild:main` step and is restored to the committed version; it is not part of this item.
- The register change is additive only (47 insertions, nothing removed).
- Stopped: the one disposable session (terminated, no longer listed), Electron, the renderer, and
  the ports 9862 and 14862. No worktree-owned process remains. Runtime folders and caches are removed
  after the receipts are written.
- Not done: no subscription purchase, top-up, identity change, worker deployment or restart, credential
  disclosure or transfer, console sign-out, or Mac Chrome use. The document is not renamed and not
  closed.


## Evidence run — 2026-11-12 (queue re-run, fence off in a throwaway profile)

> Superseded 2026-11-13: the receipts folder named below was not retained, and a verifier found check 2 marked PASS
> although its header-chip clause is unmet. Use the 2026-11-13 live re-run at the end for current results.

Outcome: **OPEN, 4 of 8 checks pass (1, 2, 4, 5).** No product code was changed. The register gained LT-1064 and
a note on LT-1007. Receipts: [2026-11-12 evidence](2026-10-10-mimo-multi-account_evidence/2026-11-12-queue-cf6857-r5/observations.md).
That folder is matched by `.gitignore` (`docs/plans/*evidence/`), so it needs forcing in if the coordinator wants it on the branch.

### Setup

- Dev app from the worktree, profile `/tmp/aio-lt-queue-cf6857a6`, debug port 9822, renderer 14862 (prebundle off), focus
  emulation before every DOM read (`hidden: false` in each receipt). `build:main` and `build:aio-mcp-dist` exit 0.
- Per James's answer, `providerSignalFenceEnabled` was set to false **by file in the throwaway profile only**; also
  `thinClientWsEnabled` false (the installed Harness holds port 4880) and `recordProviderEvents` true. The app's OpenCode probe
  then found a usable install and a MiMo session started. The two accounts were seeded by name only (`MiMo Test A` legacy,
  `MiMo Test B` = `comtechspare-f7a6`, both Europe). Ownership was confirmed in the throwaway profile (both are James's own accounts).
- Quota: B's console (windows-pc, read only) shows 8.0% used, valid to 2026-12-10, and the visible key matches B's stored key
  (booleans only). A's console is not open anywhere. A's own real limit is shown by the 429s below.

### Per-check results

| Check | Result | Remaining requirement |
| --- | --- | --- |
| 1 | **PASS** (fresh). Both rows read `Coding sign-in: Signed in`; ordered A, B; Enabled, Automatic use, move up/down (A up and B down aria-disabled), Rename on both, Remove on B only; add row with label, Europe/Singapore/China and Chrome profile field; limit panel and ownership confirmation present; no path or key-shaped text. | None. |
| 2 | **PASS.** Real session on B: chip shows `MiMo Test B`, list offers A and B. Explicit switch through the chip and its confirmation wrote `[System: Account switched: MiMo Test B → MiMo Test A (switched by you)...]`, same PID. A real quota-parked session showed the banner with `Switch account…` listing `MiMo Test B`; choosing it moved the session in place (PID 84123 unchanged), the held message was delivered and completed on B. | None for acceptance. Doc/code mismatch: only the composer toolbar embeds the chip for a live session; no chip in the header. LT-1064 (banner wording). |
| 3 | **PARTIAL.** Two tool-using turns on B (read tool, then bash + read) completed; OpenCode's log shows every request of this session on `aio-mimo-comtechspare-f7a6`. B's console rose 6,341,172,128 → 6,574,120,000 (1,617 → 1,677 requests). | Other sessions use the same key, so the rise is not only this run, and A's console is not readable, so "the first account's do not move" is unproven. Needs A's console (a Xiaomi login, not in the vault). |
| 4 | **PASS (main flow).** Session switched to A, sent a message. A returned real 429 `quota exhausted` (native store); Harness showed the limit and "moving this conversation to another account"; the transcript recorded `Account switched: MiMo Test A → MiMo Test B (usage limit)`; PID stayed 72541; the interrupted message was re-sent and completed on B. `provider_limit_events` has the A limit (legacy, empty account id, `instance_id` of this session). Native messages carry `variant: low` on both providers and the app showed `low`. | Two conditional cases did not occur and are not claimed: the target refusing an effort (restart-fallback warning) and a Singapore/China legacy account (A is Europe, so no console comparison applies). |
| 5 | **PASS.** After the switch, hibernate then wake: account stayed B, same native session id, new PID 84123, effort low; a no-tools question about the earlier read and listing was answered correctly from history. | None. |
| 6 | **OPEN.** `windows-pc` is connected and lists `opencode` among its CLIs, but no per-account sign-in exists on it and none was created. Moving a key there would be a credential transfer, which was not authorised; typing it into the worker's terminal is a human step. | Sign both accounts in on windows-pc (James runs the Settings command, or approves a secure route), then the positive turn, missing-key refusal, placement preference and both automatic-switch controls. |
| 7 | **OPEN.** No usage session or Chrome association exists for either account in the throwaway profile (Connect usage needs a Xiaomi login). Partial only: with A limit-parked, the new-session route preview chose B and listed A as `parked` ([check7-steering-preview.json](2026-10-10-mimo-multi-account_evidence/2026-11-12-queue-cf6857-r5/check7-steering-preview.json)). That is steering on a limit, not the ≥90% usage path. | Two independent console sessions/profiles, per-account percentages and compensation, removal and refresh-race cases, ≥90% steering. A Mac Chrome profile was not used (browser rule). |
| 8 | **PARTIAL.** Fresh real shape: OpenCode log `AI_APICallError: quota exhausted` (six `stream error` lines then `process ... error="quota exhausted"`), ACP text `ACP session/prompt failed: Internal error: quota exhausted (-32603)`, native 429 body `{"error":{"code":"429","message":"quota exhausted","type":"limitation"}}`. The ledger rows (sequence 43 etc.) keep the text and `turnEnding.reason: quota` but no HTTP status or body. The existing fixture spec still passes (10 tests, exit 0). | LT-1010 (upstream status/body retention) unchanged. |

### Defects

- **LT-1064** (new, P3): the quota-park banner says "Parked on a opencode limit" and its account select is named "Switch this session to another Claude or Codex account" for a MiMo session.
- **LT-1007**: updated with James's answer. The fence was off in a throwaway profile; the product policy for a fence that cannot be applied is still undecided.
- LT-1008 and LT-1009 repairs held in the real flow: the in-place switch kept the process, and the wake kept the account (no stale-account restore).

### Verification and cleanup

- `npm run build:main` exit 0, `npm run build:aio-mcp-dist` exit 0, `npm run test:quiet -- src/main/cli/adapters/acp-provider-limit.spec.ts` exit 0 (10 tests). No source file changed, so typecheck, lint and the full suite were not rerun.
- The disposable session was terminated; its native OpenCode session was deleted with the CLI (zero left under the scratch folder). The app, renderer and both ports (9822, 14862) are stopped. The shared OpenCode log also holds other sessions' lines; none were kept.
- Not done: no subscription change, credential transfer, worker deployment or restart, console sign-in or sign-out, Mac Chrome use, commit or rename.


## Evidence run — 2026-11-13 (queue resume, no app launched)

Outcome: **OPEN, still 4 of 8 pass (1, 2, 4, 5); 3, 6, 7, 8 remain open.** Nothing changed since the 2026-11-12 run
(the park note says so), so the dev app was not relaunched: repeating checks 1, 2, 4 and 5 would only duplicate
that evidence, and the open checks each need something that is not available. No code, register or worktree file changed.

What I re-checked today (read only):

- **Browser Gateway, both browser computers** (`ct-test-mac`, `windows-pc`, refreshed tab inventory): no MiMo or Xiaomi console tab
  is open on either. 2026-11-12 had B's console readable on `windows-pc`; it is gone now, and A's console was never open.
  So check 3's "A's numbers do not move" and check 7's two-console comparison still have no readable console for A,
  and B's reading would need a fresh sign-in. Neither is something an agent may type a password for.
- **Register:** LT-1010 (check 8), LT-1007 and LT-1064 are all still OPEN; no fix exists on this branch, so check 8's
  requirement that the ledger keep the upstream status and body cannot pass. `node scripts/next-lt-id.mjs` gives LT-1065; no new defect was reproduced, so no row was added.
- **Check 6:** unchanged. Signing both accounts in on `windows-pc` means putting the keys into the worker's own OpenCode store, which is a
  credential transfer. James's recorded answer allows only the signal fence off in a throwaway profile; it does not allow that.

### Deferred checks (same titles as the Checks list above)

| Check title | Why it is still open | Exact remaining action |
| --- | --- | --- |
| A real turn on the second subscription. | A's console is unreadable, so "the first account's numbers do not move" is unproven. | Sign into A's Xiaomi console on a browser computer (login/MFA is a human step), read both consoles, send one tool turn on B, read again. |
| MiMo on `windows-pc` on the second account (new worker build). | No per-account sign-in on the worker; moving keys there is an unauthorised credential transfer. | James runs the Settings sign-in command on `windows-pc` for both accounts (or approves a secure route); then positive turn, missing-key refusal, placement preference and both automatic-switch controls. |
| Per-account allowance with a second Chrome profile. | Needs two independently signed-in MiMo consoles/Chrome profiles; none is open and the Mac Chrome is off limits. | Sign each account into its own Windows Chrome profile, then run the allowance, removal, refresh-race, compensation and 90% steering cases. |
| Capture the real exhaustion shape (fixture). | LT-1010 is open: the ledger does not keep the upstream HTTP status and body. The fixture and detector part already pass. | Fix LT-1010 (separate remediation work), then re-capture a real refusal and confirm the ledger row carries status, body and message. |

Not done: no subscription change, credential transfer, worker deployment or restart, console sign-in or sign-out, Mac browser use,
commit or rename. No dev app, database, browser or cache was created, so there is nothing to clean up.


## Evidence run — 2026-11-13 (queue re-run after verifier round 1: live re-capture, receipts kept)

Outcome: **OPEN. Checks 1, 4 and 5 PASS with retained receipts; check 2 is PARTIAL; 3, 6, 7 and 8 remain open.**
Receipts: [2026-11-13 evidence](2026-10-10-mimo-multi-account_evidence/2026-11-13-queue-cf6857-r6/observations.md) (an index of every
file in that folder). The folder is matched by `.gitignore` (`docs/plans/*evidence/`); it sits in the root checkout beside this
document. No product code changed this round; the register gained LT-1166.

Why this run exists: a verifier found (1) check 2 marked PASS although its session-header chip clause was not met and no
defect was filed, and (2) the 2026-11-12 receipts folder and its test output were missing, so those results could not be
checked. The 2026-11-12 results are therefore **not relied on**; checks 1, 2, 4 and 5 were repeated live.

### Setup

Worktree `build:main` and `build:aio-mcp-dist` exit 0. Dev app on profile `/tmp/aio-lt-queue-cf6857a6`, debug port 9822, renderer
14862 (`ng serve --prebundle=false`), Electron started with `--no-sandbox --disable-gpu` (the queue worker's own sandbox
blocks Chromium's). Per James's answer `providerSignalFenceEnabled` was set false by file in the throwaway profile only, plus
`thinClientWsEnabled` false (the installed Harness holds port 4880), `recordProviderEvents` true and `pauseOnVpnEnabled` false.
Accounts seeded by name only: `MiMo Test A` (legacy, Europe) and `MiMo Test B` (`comtechspare-f7a6`, Europe). Focus emulation
was on before every DOM read. The ownership confirmation was ticked in the throwaway profile (both accounts are James's own,
as recorded 2026-11-12).

### Per-check results

| Check | Result | Evidence and remaining requirement |
| --- | --- | --- |
| 1 | **PASS** | [check1-settings-mimo.json](2026-10-10-mimo-multi-account_evidence/2026-11-13-queue-cf6857-r6/check1-settings-mimo.json): MiMo section lists `MiMo Test A` (priority 1, Default, `Coding sign-in: Signed in`) then `MiMo Test B` (`Coding sign-in: Signed in`); Enabled, Automatic use (Allowed / Only when I pick it / Never), up and down, Rename on both, Remove on B only; add row with name, Europe/Singapore/China and Chrome profile; "When an account hits its limit" panel and the ownership confirmation button present; `tokenShaped: false` (no path or key-shaped text). |
| 2 | **PARTIAL** | Works live: [check2-chip-placement.json](2026-10-10-mimo-multi-account_evidence/2026-11-13-queue-cf6857-r6/check2-chip-placement.json) chip shows `MiMo Test B`, switch select lists A and B; [explicit switch](2026-10-10-mimo-multi-account_evidence/2026-11-13-queue-cf6857-r6/check2-explicit-switch.json) wrote `[System: Account switched: MiMo Test B → MiMo Test A (switched by you)...]` with PID 72814 unchanged; [parked banner](2026-10-10-mimo-multi-account_evidence/2026-11-13-queue-cf6857-r6/check2-parked-banner.json) `Switch account…` lists `MiMo Test B`, and [choosing it](2026-10-10-mimo-multi-account_evidence/2026-11-13-queue-cf6857-r6/check2-banner-switch.json) moved the session in place (PID 69780 unchanged) and the held message completed on B. **Not met:** the check requires the chip in the session header and composer. The document holds one chip, inside `app-composer-toolbar`; `app-instance-header` has 0 (`chipsInHeader: 0`), by design (`instance-header.component.spec.ts` asserts it; run exit 0, 15 tests). Filed as **LT-1166**. Also seen again: banner wording LT-1064. The confirmation dialog says "Switching account restarts this session" but the process was not restarted: filed as **LT-1167** in the 2026-11-13 round-3 section below. |
| 3 | **PARTIAL** | [check3-turn-on-B-status.json](2026-10-10-mimo-multi-account_evidence/2026-11-13-queue-cf6857-r6/check3-turn-on-B-status.json): a tool-using turn (read and bash tools) on B completed and the next turns kept working across switches (reasoning content carried). Not proven: "console numbers move on B, not on A". No MiMo console is open on either browser computer and A's login is not available to an agent. |
| 4 | **PASS (main flow)** | A returned the real limit. First try ([attempt 1](2026-10-10-mimo-multi-account_evidence/2026-11-13-queue-cf6857-r6/check4-attempt1-refused-before-ownership-confirmed.json)) ended in an error with no switch because the ownership confirmation had not been ticked; after ticking it, session `reasoningEffort: low` on A hit the limit and the conversation moved to B (`Account switched: MiMo Test A → MiMo Test B (usage limit; resets 11:44 PM)`), the message completed on B, effort stayed `low` ([run 1](2026-10-10-mimo-multi-account_evidence/2026-11-13-queue-cf6857-r6/check4-run1-switch-result.json)). [Run 2](2026-10-10-mimo-multi-account_evidence/2026-11-13-queue-cf6857-r6/check4-run2-pid-continuity.json) polled the process: PID 57085 before and after, one PID seen. [Ledger](2026-10-10-mimo-multi-account_evidence/2026-11-13-queue-cf6857-r6/check4-ledger-rows.json): one `provider_limit_events` row, empty account id (= the legacy account), `instance_id` of attempt 1; later switches reused that known limit so wrote no new row. Not claimed: native OpenCode `variant` was not re-read this run (the app's setting was), the target-refuses-effort restart warning did not occur, and A is Europe so the Singapore/China console comparison does not apply. |
| 5 | **PASS** | [check5-hibernate-wake.json](2026-10-10-mimo-multi-account_evidence/2026-11-13-queue-cf6857-r6/check5-hibernate-wake.json): after the switch, hibernate (status `hibernated`, PID cleared) then wake: account stayed B, new PID 61546, effort low, and a no-tools question about an earlier codeword was answered from history. |
| 6 | **OPEN** | Unchanged. No per-account sign-in on `windows-pc`; moving keys there is an unauthorised credential transfer. |
| 7 | **OPEN** | Unchanged. No second signed-in console or Chrome profile; both usage rows read "No saved usage login". |
| 8 | **PARTIAL** | Fresh real shape: [OpenCode log lines](2026-10-10-mimo-multi-account_evidence/2026-11-13-queue-cf6857-r6/check8-opencode-log-lines.txt) (`AI_APICallError: quota exhausted`, six `stream error` lines then `process ... error="quota exhausted"`), and the [ledger capture](2026-10-10-mimo-multi-account_evidence/2026-11-13-queue-cf6857-r6/check8-ledger-capture.json): `ACP session/prompt failed: Internal error: quota exhausted (-32603)` with `turnEnding.reason: quota`, no HTTP status or body (LT-1010 still open). The fixture spec passes: [focused-tests.txt](2026-10-10-mimo-multi-account_evidence/2026-11-13-queue-cf6857-r6/focused-tests.txt). |

### Defects

- **LT-1166** (new, P3): check 2 expects an account chip in the session header; the one-row header deliberately has none.
  Recommendation: reword check 2 to the composer toolbar (the calm-screen design is current) unless James wants the chip back.
- LT-1064 and LT-1010 reproduced again, unchanged. LT-1007 unchanged (fence off in a throwaway profile only).

### Verification and cleanup

- `npm run test:quiet -- src/main/cli/adapters/acp-provider-limit.spec.ts src/renderer/app/features/instance-detail/instance-header.component.spec.ts`: exit 0, 2 files, 25 tests (log kept as `focused-tests.txt`). `build:main` and `build:aio-mcp-dist` exit 0. No source file changed, so typecheck, lint and the full suite were not rerun.
- Stopped: the app (port 9822) and the renderer (port 14862); no process of this run remains. The throwaway profile, scratch folder and helper files under `/tmp` are removed. `node_modules` and the build output stay in the worktree.
- **Cleanup mistake, disclosed:** to delete this run's native OpenCode sessions I looped over `opencode session list` without checking its full output (I had only looked at the first lines). It listed every session in OpenCode's "global" group (work folders that are not git repositories), and **63 sessions were deleted, of which only about six were created by this run.** OpenCode has no undelete; the database file is 89 GB. The others are most likely throwaway test sessions from earlier live checks, but I did not read their folders or contents before they went, so that is an inference. James should check whether any MiMo session of his was in a non-git folder; Harness sessions on git projects are stored under their own project and were not listed.
- Not done: no subscription change, credential transfer, worker deployment or restart, console sign-in or sign-out, Mac Chrome use, commit or rename.

### Deferred checks (same titles as the Checks list above)

| Check title | Why it is still open | Exact remaining action |
| --- | --- | --- |
| Account chip and switch banner on a MiMo session. | The header-chip clause cannot pass as written (LT-1166). | Decide: reword check 2 to the composer toolbar, or restore a header chip; then recheck. |
| A real turn on the second subscription. | A's console is unreadable, so "the first account's numbers do not move" is unproven. | Sign into A's Xiaomi console on a browser computer (login/MFA is a human step), read both consoles, send one tool turn on B, read again. |
| MiMo on `windows-pc` on the second account (new worker build). | No per-account sign-in on the worker; moving keys there is an unauthorised credential transfer. | James runs the Settings sign-in command on `windows-pc` for both accounts (or approves a secure route); then positive turn, missing-key refusal, placement preference and both automatic-switch controls. |
| Per-account allowance with a second Chrome profile. | Needs two independently signed-in MiMo consoles/Chrome profiles; none is open and the Mac Chrome is off limits. | Sign each account into its own Windows Chrome profile, then run the allowance, removal, refresh-race, compensation and 90% steering cases. |
| Capture the real exhaustion shape (fixture). | LT-1010 is open: the ledger does not keep the upstream HTTP status and body. The fixture and detector part pass. | Fix LT-1010 (separate remediation work), then re-capture a real refusal and confirm the ledger row carries status, body and message. |


## Evidence run — 2026-11-13 (queue round-3 repair: check 8 ledger capture, LT-1167 filed)

Outcome: **OPEN.** Checks 1, 4, 5 still pass (r6 receipts); check 2 PARTIAL (LT-1166); **check 8 PARTIAL**; 3, 6, 7 open.
Receipts: [2026-11-13 r7 evidence](2026-10-10-mimo-multi-account_evidence/2026-11-13-queue-cf6857-r7/observations.md) (index of the folder).

Verifier findings addressed:

1. **Check 8, ledger lacked status and body (finding 1).** A fresh real refusal was reproduced (account A is still exhausted) and read
   two ways. [Direct ACP probe](2026-10-10-mimo-multi-account_evidence/2026-11-13-queue-cf6857-r7/check8-acp-envelope-direct.txt):
   `{"code":-32603,"message":"Internal error: quota exhausted","data":{"service":"session","errorName":"APIError"}}`. So the reply does
   carry a `data` object, but it has no HTTP status and no body. The earlier check had read only the ledger's normalized-event column
   (`event_json`); the full envelope sits in `raw_json.payload.cause`. Product change in the worktree: `settleAcpErrorResponse`
   (`src/main/cli/adapters/acp-jsonrpc-errors.ts`) now adds `upstreamHttp.status` and `upstreamHttp.body` set to `not-supplied-by-acp`
   for whichever is absent from the reply, so a ledger row says what the transport did not forward instead of looking silent.
   Nothing is invented and the error message text is unchanged (the limit detector still tags it).
   [Live ledger row after the change](2026-10-10-mimo-multi-account_evidence/2026-11-13-queue-cf6857-r7/check8-ledger-raw-error.json)
   (`recordProviderEvents` on; dev app rebuilt with `build:main` exit 0): envelope kept, markers present.
   New fixture spec `acp-jsonrpc-errors.spec.ts` (3 tests): supplied status and decoded body survive projection and redaction (a
   placeholder secret-keyed field is redacted); the real reply shape and a reply with no `data` get both markers; a status-only reply
   gets only the body marker. `acp-provider-limit.spec.ts` still passes (its comment now states the real `data` shape).
   **Why check 8 is still PARTIAL, not PASS:** its step (c) asks for "the exact status, body and message" from the ledger. Over ACP the
   status and body do not exist to capture (they are only in OpenCode's own store and, for the 2026-10-27 run, the native session
   store), and the register forbids reading vendor stores on every error. I did not reword the check to make it pass. Remaining
   decision for James (it changes what is built): accept "message and exact ACP envelope plus an explicit not-supplied note" as the
   meaning of step (c), or approve a separate supported way to get the upstream status and body. Tracked on LT-1010 (still OPEN).
2. **Misleading confirmation wording (finding 2).** Filed as **LT-1167** (P3, next free id by `node scripts/next-lt-id.mjs`): the
   account-switch confirmation says "Switching account restarts this session" while the process id stayed the same in both live
   switches; cause is the shared template in `src/shared/utils/runtime-change-cost.ts`. Not fixed this round (wording change
   with its own acceptance on the register item).

Verification: `npm run test:quiet -- src/main/cli/adapters/acp-jsonrpc-errors.spec.ts src/main/cli/adapters/acp-provider-limit.spec.ts`
exit 0, 13 tests; `npm run test:quiet -- src/main/cli/adapters` exit 0, 342 files, 4082 tests; `npm run checks` for `typecheck`,
`typecheck:spec`, `lint` and `check:ts-max-loc` exit 0 (the last two re-run after the final comment edit). `build:main` exit 0.
Full suite, `build:renderer` and `build:aio-mcp-dist` were not rerun (the change is one main-process file, one spec and a comment).

Cleanup: app (port 9822), renderer (port 14862) and the probe stopped; `lsof` shows both ports free; the throwaway profile, probe
folder and helper files under `/tmp` are removed. Two native OpenCode sessions made by this run were deleted by their own ids; the
session list was not scanned. No credential moved, no console signed in or out, no commit or rename.

### Deferred checks (same titles as the Checks list above)

| Check title | Why it is still open | Exact remaining action |
| --- | --- | --- |
| Account chip and switch banner on a MiMo session. | The header-chip clause cannot pass as written (LT-1166). | Decide: reword check 2 to the composer toolbar, or restore a header chip; then recheck. |
| A real turn on the second subscription. | A's console is unreadable, so "the first account's numbers do not move" is unproven. | Sign into A's Xiaomi console on a browser computer (login/MFA is a human step), read both consoles, send one tool turn on B, read again. |
| MiMo on `windows-pc` on the second account (new worker build). | No per-account sign-in on the worker; moving keys there is an unauthorised credential transfer. | James runs the Settings sign-in command on `windows-pc` for both accounts (or approves a secure route); then positive turn, missing-key refusal, placement preference and both automatic-switch controls. |
| Per-account allowance with a second Chrome profile. | Needs two independently signed-in MiMo consoles/Chrome profiles; none is open and the Mac Chrome is off limits. | Sign each account into its own Windows Chrome profile, then run the allowance, removal, refresh-race, compensation and 90% steering cases. |
| Capture the real exhaustion shape (fixture). | Fixture, detector and ledger-envelope parts pass; OpenCode does not send the HTTP status or body over ACP, so step (c) as worded cannot be met (LT-1010). | James decides: accept the explicit "not supplied by ACP" note as step (c), or approve a supported upstream transport; then recheck against a fresh refusal. |

## Evidence run — 2026-11-14 (queue resume: check 4 native reasoning setting read live)

Outcome: **OPEN, checks 1, 4 and 5 pass (check 4 now includes the native reading); check 2 PARTIAL (LT-1166); check 8 PARTIAL (LT-1010); 3, 6, 7 open.**
Receipts: [2026-11-14 r8 evidence](2026-10-10-mimo-multi-account_evidence/2026-11-14-queue-cf6857-r8/observations.md). No product code changed.

Verifier finding addressed: the 2026-11-13 check 4 row said PASS but admitted "native OpenCode variant was not re-read this run". That row's
PASS did not cover the required native confirmation, so **its PASS is replaced by this section's result**. Check 4 was repeated live with the
same setup as 2026-11-13 (fence off in the throwaway profile only, `recordProviderEvents` on, accounts A legacy and B, both Europe).

| Check | Result | Evidence |
| --- | --- | --- |
| 4 | **PASS** | Session on A with `reasoningEffort: low` (nondefault: OpenCode's app default is none, `src/shared/types/provider.types.ts:165-173`). A returned its real limit and the app showed the "moving to another account" notice; the conversation moved to B (`Account switched: MiMo Test A → MiMo Test B (usage limit)`), the interrupted message was re-sent and completed on B. **Process id 52789 before and after** (app receipt [check4-app-instance-after-switch.json](2026-10-10-mimo-multi-account_evidence/2026-11-14-queue-cf6857-r8/check4-app-instance-after-switch.json); the before value was read from the terminal just before sending, not saved to a file). App setting after: `effort low`. **Native session read with `opencode export` on the exact session id** ([check4-native-session-variant.json](2026-10-10-mimo-multi-account_evidence/2026-11-14-queue-cf6857-r8/check4-native-session-variant.json)): on A (`xiaomi-token-plan-ams`) the user and assistant messages carry `variant: low` and the assistant ended `APIError`; after the switch, on B (`aio-mimo-comtechspare-f7a6`) the user and assistant messages carry `variant: low`. So the setting survived in the native session, and the target did not refuse it, so the restart-fallback warning was not exercised. Ledger: one `provider_limit_events` row for the instance with an empty `account_profile_id` (the legacy account A) ([check4-ledger-row.json](2026-10-10-mimo-multi-account_evidence/2026-11-14-queue-cf6857-r8/check4-ledger-row.json)). |

Not covered by this run, and not claimed: (1) the "target refuses the setting, restart fallback shows its default-setting warning" branch
did not occur (B accepted `low`); it is covered by `runtime-reconciler-account-handoff.spec.ts` unit tests only, not live. (2) The
Singapore/China comparison does not apply: A is a Europe account (a Singapore or China legacy account was not available). (3) Console
numbers before and after were not compared (no readable console; see check 3). The step "only the selected legacy account consumes
allowance" is therefore proven by the app's own limit event on A and the completion on B, not by console figures.

Verification: `build:main` and `build:aio-mcp-dist` exit 0 in the worktree. No source file changed, so typecheck, lint and the test suites were not rerun.

Cleanup: app (port 9822) and renderer (port 14862) stopped, both ports confirmed free; throwaway profile, working folder and helper files
under `/tmp` removed. The one native OpenCode session this run created was deleted by its exact id; the session list was not looped over
for deletion (the 2026-11-13 mistake). No credential moved, no console signed in or out, no commit or rename.

### Deferred checks (same titles as the Checks list above)

| Check title | Why it is still open | Exact remaining action |
| --- | --- | --- |
| Account chip and switch banner on a MiMo session. | The header-chip clause cannot pass as written (LT-1166). | Decide: reword check 2 to the composer toolbar, or restore a header chip; then recheck. |
| A real turn on the second subscription. | A's console is unreadable, so "the first account's numbers do not move" is unproven. | Sign into A's Xiaomi console on a browser computer (login/MFA is a human step), read both consoles, send one tool turn on B, read again. |
| MiMo on `windows-pc` on the second account (new worker build). | No per-account sign-in on the worker; moving keys there is an unauthorised credential transfer. | James runs the Settings sign-in command on `windows-pc` for both accounts (or approves a secure route); then positive turn, missing-key refusal, placement preference and both automatic-switch controls. |
| Per-account allowance with a second Chrome profile. | Needs two independently signed-in MiMo consoles/Chrome profiles; none is open and the Mac Chrome is off limits. | Sign each account into its own Windows Chrome profile, then run the allowance, removal, refresh-race, compensation and 90% steering cases. |
| Capture the real exhaustion shape (fixture). | Fixture, detector and ledger-envelope parts pass; OpenCode does not send the HTTP status or body over ACP, so step (c) as worded cannot be met (LT-1010). | James decides: accept the explicit "not supplied by ACP" note as step (c), or approve a supported upstream transport; then recheck against a fresh refusal. |

## Evidence run — 2026-11-14 (queue round-9 repair: LT-1167 fixed and read live)

Outcome: **OPEN, same check results as the section above (1, 4, 5 pass; 2 PARTIAL on LT-1166; 8 PARTIAL on LT-1010; 3, 6, 7 open). LT-1167 is now fixed.**
Receipts: [lt1123-live-switch.json](2026-10-10-mimo-multi-account_evidence/2026-11-14-queue-cf6857-r9/lt1123-live-switch.json).

Verifier finding addressed: the account-switch confirmation said the session restarts while the process did not, and the register's wording
test and corrected live switch were not done. Code changed in the worktree:

- `src/shared/utils/runtime-change-cost.ts`: the account sentence is now "Switching account moves this session to the new account, and the
  next message will re-read about N tokens at full price." (model changes keep "restarts this session").
- `src/renderer/app/shared/components/provider-account-chip.component.ts`: the chip's lead-in "The current session ends and the conversation
  continues on that account." is now "The conversation continues on that account." (it made the same false claim for an in-place switch).
- Tests: `runtime-change-cost.spec.ts` gains a case asserting no "restart" for both native-resume continuities;
  `provider-account-chip.cost-note.spec.ts` asserts the full text. Run exit 0: 4 files, 80 tests (cost spec, chip cost-note spec, chip spec,
  runtime-change-preview spec).

Live read (worktree build, throwaway profile, port 9822, focus emulation on, fence off in that profile only, `MiMo Test A` legacy and
`MiMo Test B` Europe accounts, one real READY turn on B first): the composer chip switch B to A showed
"Move this conversation to "MiMo Test A"? The conversation continues on that account. Switching account moves this session to the new account,
and the next message will re-read about 37K tokens at full price." After "Move conversation" the process id stayed **80146**, the chip showed
`MiMo Test A`, and the note `Account switched: MiMo Test B → MiMo Test A (switched by you)` was written. So the corrected text appears on a
real in-place switch and the process is unchanged, both parts of the register acceptance. The cost figure (37K) is the context the session
held; the claim that the next message re-reads it at full price was not separately measured against the provider's billing.

Gates: `npm run checks` exit 0 (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer). The full test
suite was not rerun; only the four files above, which cover every file I touched.

Cleanup: app and renderer stopped (ports 9822 and 14862 confirmed free); throwaway profile and helper files under `/tmp` removed; the one
native OpenCode session this run made was deleted by its exact id (no list-and-delete loop). No credential moved, no commit or rename.

The remaining open checks are unchanged and are listed in the deferred table of the section above.

## Evidence run — 2026-11-16 (queue round-10 repair: check 4 process continuity saved, test count corrected)

Outcome: **OPEN, same check results (1, 4, 5 pass; 2 PARTIAL on LT-1166; 8 accepted by James on 15 November; 3, 6, 7 open).** No product code changed.
Receipts: [2026-11-16 r10 evidence](2026-10-10-mimo-multi-account_evidence/2026-11-16-queue-cf6857-r10/observations.md) (index of the folder).

Verifier findings addressed:

1. **Test count (finding 1).** The round-9 section above says "4 files, 80 tests" with no receipt. That number was wrong. The same four files
   (`runtime-change-cost.spec.ts`, `provider-account-chip.cost-note.spec.ts`, `provider-account-chip.component.spec.ts`,
   `runtime-change-preview.controller.spec.ts`) were run again on the current tree: `npm run test:quiet -- <those four files>` exit 0,
   **4 files, 90 tests passed**; output kept as [focused-tests-r9-code.txt](2026-10-10-mimo-multi-account_evidence/2026-11-16-queue-cf6857-r10/focused-tests-r9-code.txt).
   The round-9 section is left as written (history); read its "80" as 90.
2. **Check 4 continuity (finding 2).** Repeated live in one run (this Mac, because the second MiMo sign-in is only in this Mac's OpenCode key
   store; no key moved; fence off in the throwaway profile only, as James allowed). Session on A (`legacy`) with `reasoningEffort: low`.
   - Before sending: [check4-before-send.txt](2026-10-10-mimo-multi-account_evidence/2026-11-16-queue-cf6857-r10/check4-before-send.txt), saved to a file at 01:37:18Z: idle, **pid 28414**, account `legacy`, effort `low`.
   - After sending: [check4-after-send-timeline.json](2026-10-10-mimo-multi-account_evidence/2026-11-16-queue-cf6857-r10/check4-after-send-timeline.json): A returned its real limit; the app moved the conversation to B in place; **pid 28414 on every row**, account `comtechspare-f7a6`, effort `low`, busy then idle.
   - App side: [transcript](2026-10-10-mimo-multi-account_evidence/2026-11-16-queue-cf6857-r10/check4-app-instance-after-switch.json) shows the limit notice, "moving this conversation to another account", `Account switched: MiMo Test A → MiMo Test B (usage limit)` and the re-sent message answered `READY` on B; [log lines](2026-10-10-mimo-multi-account_evidence/2026-11-16-queue-cf6857-r10/check4-app-log-switch-lines.txt) say `Account switched in place on the live OpenCode session` and `outcome: switched`.
   - Ledger: [one `provider_limit_events` row](2026-10-10-mimo-multi-account_evidence/2026-11-16-queue-cf6857-r10/check4-ledger-row.txt) for this instance, `account_profile_id` empty (legacy account A).
   - Native: [`opencode export` of the exact session id](2026-10-10-mimo-multi-account_evidence/2026-11-16-queue-cf6857-r10/check4-native-session-variant.json): user and assistant on A's provider carry `variant: low` (assistant ended `APIError`); after the switch user and assistant on B's provider carry `variant: low`.
   So the one run holds the before pid (file), the after pid (timeline), the app setting and the native setting. The 2026-11-14 r8 PASS row is
   now backed by a same-run saved pid.
   Not covered, as before: B accepted `low`, so the "target refuses the setting, default-setting warning" branch did not occur (unit tests only);
   A is a Europe account, so the Singapore/China comparison does not apply; no readable console, so allowance was shown by the app's limit event on A and the
   completion on B, not console numbers. `ps` is blocked in this worker sandbox, so the pid's command line was not read.

Mishap, disclosed: my first send script failed looking the session up by display name (Harness renames it after the first message) after
the single message had been sent; the next script only polled. One message was sent in total.

Verification: `build:main` and `build:aio-mcp-dist` exit 0 in the worktree; the focused run above. No source file changed, so typecheck,
lint, `build:renderer` and the full suite were not rerun (the previous round's `npm run checks` exit 0 covers this tree).

Cleanup: app (port 9822) and renderer (port 14862) stopped, both ports confirmed free; throwaway profile, working folder and helper files
under `/tmp` removed. The one native OpenCode session this run made was deleted by its exact id (no list-and-delete loop). No credential moved,
no console signed in or out, no commit or rename.

### Deferred checks (same titles as the Checks list above)

| Check title | Why it is still open | Exact remaining action |
| --- | --- | --- |
| A real turn on the second subscription. | A's console is unreadable, so "the first account's numbers do not move" is unproven. | Sign into A's Xiaomi console on a browser computer (login/MFA is a human step), read both consoles, send one tool turn on B, read again. |
| MiMo on `windows-pc` on the second account (new worker build). | No per-account sign-in on the worker; moving keys there is an unauthorised credential transfer. | James runs the Settings sign-in command on `windows-pc` for both accounts (or approves a secure route); then positive turn, missing-key refusal, placement preference and both automatic-switch controls. |
| Per-account allowance with a second Chrome profile. | Needs two independently signed-in MiMo consoles/Chrome profiles; none is open and the Mac Chrome is off limits. | Sign each account into its own Windows Chrome profile, then run the allowance, removal, refresh-race, compensation and 90% steering cases. |


## Evidence run — 2026-11-16 (queue round-11 repair: verifier round 1 findings)

Outcome: **OPEN. 5 of 8 pass (1, 2, 4, 5, 8); 3, 6, 7 open.** No live app was started this round; the findings were about the check text, the register, a test and the status block.

1. **Check 2 header chip (finding 1).** The chip cannot be in the header: the calm-screen plan says model, account and context "live only next to the message box"
   (`2026-10-10-oct-phase3-calm-screen_plan.md`), and `instance-header.component.spec.ts:99-107` asserts the one-row header has no `app-provider-account-chip` and no chips.
   The check text was stale, so it is reworded to "composer toolbar" (see check 2 above; the register's Required behaviour for LT-1166 names this as one of two valid ways to resolve it).
   Against the reworded text check 2 **PASSES** on the retained 2026-11-13 receipts (chip `MiMo Test B` in the composer, switch list A and B, explicit switch with the
   transcript note and an unchanged process id, banner `Switch account…` listing the accounts and moving the session in place). The 2026-11-14 hibernate-and-wake
   recheck also showed the composer select on `MiMo Test B` (receipt in the 2026-10-27 account-state evidence folder). No product code changed for this finding.
2. **Duplicate register ids (finding 2).** LT-1122 and LT-1123 had been taken twice: by this document's header-chip and "restarts" defects and by the 2026-10-27 account-state
   document's composer-only-chip and hibernated-switch defects. I left the account-state pair alone (that document uses them) and reserved two new ids with
   `node scripts/next-lt-id.mjs --reserve`: **LT-1166** (header chip) and **LT-1167** ("restarts" wording). Changed: the register index rows, anchors and headings, the comment in
   `src/shared/utils/runtime-change-cost.ts`, the spec title in `runtime-change-cost.spec.ts`, and every mention here. Check:
   `grep -n "LT-1122\|LT-1123" docs/plans/livetest-remediation-register.md` now returns only the account-state pair (one index row and one heading plus detail heading each) and one sentence in the LT-1166 detail that explains the renumbering, and
   LT-1166 and LT-1167 each appear once as an index row and once as a heading.
3. **Full-suite failure (finding 3).** Cause: `looseObjectCount` in `src/main/vcs/turn-file-baseline.spec.ts` (and the identical helper in `turn-snapshot-git.spec.ts`) called `readdir` on every
   entry of the temp repo's `.git/objects` except `info` and `pack`. Git's background maintenance briefly leaves a `maintenance.lock` file there, so under a loaded full run the
   `readdir` of that file threw ENOTDIR. It is a timing race in the test helper, not caused by the MiMo work, which is why an idle isolated checkout passed. Fix: both helpers now count only the
   two-hex-digit fan-out folders (`/^[0-9a-f]{2}$/`). Same assertions; only the helper's directory filter changed.
4. **Status contradiction (finding 4).** The Status block now says check 8 passes (James's 15 November decision) and check 2 passes (finding 1), matching the decision paragraph and the
   section of 2026-11-16 above.

Verification (all on the current worktree): `npm run test:quiet -- src/main/vcs/turn-file-baseline.spec.ts src/main/vcs/turn-snapshot-git.spec.ts src/shared/utils/runtime-change-cost.spec.ts`
exit 0 (3 files, 83 tests); `npm run checks` exit 0 (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer all passed);
full `npm run test:quiet` exit 0 (3,860 files, 49,760 tests passed in 717.6 s, run on the Windows PC).

Not done: no live app run this round; checks 3, 6 and 7 are unchanged (they need the first account's console and Windows-local sign-ins).

### Deferred checks (same titles as the Checks list above)

| Check title | Why it is still open | Exact remaining action |
| --- | --- | --- |
| A real turn on the second subscription. | A's console is unreadable, so "the first account's numbers do not move" is unproven. | Sign into A's Xiaomi console on a browser computer (login/MFA is a human step), read both consoles, send one tool turn on B, read again. |
| MiMo on `windows-pc` on the second account (new worker build). | No per-account sign-in on the worker; moving keys there is an unauthorised credential transfer. | James runs the Settings sign-in command on `windows-pc` for both accounts (or approves a secure route); then positive turn, missing-key refusal, placement preference and both automatic-switch controls. |
| Per-account allowance with a second Chrome profile. | Needs two independently signed-in MiMo consoles/Chrome profiles; none is open and the Mac Chrome is off limits. | Sign each account into its own Windows Chrome profile, then run the allowance, removal, refresh-race, compensation and 90% steering cases. |
