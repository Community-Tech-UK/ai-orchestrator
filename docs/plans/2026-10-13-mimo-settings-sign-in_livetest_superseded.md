# MiMo settings: real-account usage sign-in

> **Superseded 30 Nov 2026:** James decided to stop using MiMo, so this document is closed without running its remaining work or checks. Nothing in it was verified by this closure; the code already on `main` is unchanged.

Status: existing ComTechSpare usage connection verified on 2026-10-27. A fresh Xiaomi login and new-session capture were never run live; on 2026-11-12 James's recorded decision accepted the existing-session proof and closed that residual (see "Decision record — 2026-11-12" at the end). Awaiting the queue verifier.

Prerequisites: launch the rebuilt Harness containing the settings repair. The main and renderer builds are produced by `npm run build:main` and `npm run build:renderer`; no special flag is required. Use James's existing account configuration. Do not recreate accounts or change their enabled state.

Owning plan: [MiMo settings repair](2026-10-13-mimo-settings-sign-in_plan_completed.md).

Remediation flow: read [live-test campaign runbook](livetest-campaign-runbook.md) before a campaign. Record a reproduced defect as a new item in [remediation register](livetest-remediation-register.md), with matching implementation status in the active remediation plan (reopen a closed plan or create a follow-up first). Keep per-check evidence here. Never record credentials, cookies, keys, or login screenshots containing secrets. Rename this file `_livetest_completed.md` only after every check passes.

## 1. Connect the missing usage login

1. Open Settings → Claude, Codex & MiMo Accounts → MiMo → ComTechSpare.
2. Confirm the coding status and Usage sign-in are shown separately. Click **Connect usage**. The account card must show an opened Xiaomi sign-in window notice or a visible error; copying a coding command must not be reported as usage sign-in.
3. Sign in as the Xiaomi account that owns ComTechSpare's Token Plan; complete any human challenge. Never use SuasMimo's console login for the spare account.
4. Once the sign-in window closes, click **Refresh** in Accounts. Expect **Usage session saved** and **Sign in to usage again** for that account.
5. Refresh OpenCode usage. Expect ComTechSpare's own allowance and reset dates, with no missing usage login warning. Compare with that account's Xiaomi console.

Why deferred: this requires James's real Xiaomi login/account selection and any human challenge. The automated UI fixture, reader tests and IPC path verification do not authenticate a real account. The Harness app itself is a hard-denied desktop target; agents have no authority to enter credentials into it. Interactive browser work, if needed for comparison, must use the Browser Gateway on `windows-pc`, never the local Mac.

## Evidence

No real-account login was attempted or claimed. Automated UI verification uses synthetic accounts only and covers command containment, the separate action routes, and feedback visibility.

## Evidence run — 2026-10-27

### Result and scope

The existing ComTechSpare usage connection works. It belongs to the Xiaomi account already signed in on `windows-pc`, and its live usage figures and renewal date match that account's console. No new sign-in is necessary to restore usage. This does **not** prove that a newly entered Xiaomi login is captured and persisted: no credentials were entered and no new authenticated session was created during this run.

The readiness answer was applied by checking the existing connection first. The original deferral above is historical, not evidence that the current session is missing.

### Per-check results

| Step | Actual status | Dated evidence (UTC) |
| --- | --- | --- |
| 1. Open the ComTechSpare account | **PASS** | At 12:29:06, the live dev app's Settings → Claude, Codex & MiMo Accounts showed both existing MiMo account cards. ComTechSpare remained enabled. Its card showed `Coding sign-in: Signed in`, a separate `Usage sign-in` section, `Usage session saved`, and `Sign in to usage again`. |
| 2. Connect usage and show the correct feedback | **PASS, isolated missing-session state** | Only the copied ComTechSpare encrypted session in the disposable profile was temporarily held outside the session filename. At 12:30:02, Accounts refresh showed `No saved usage login` and `Connect usage`, while coding still showed signed in and the account remained enabled. Clicking the actual `Connect usage` button opened a real `Xiaomi Account - Sign in` window at `account.xiaomi.com`. At 12:30:08 the card's visible status said `Opened a Xiaomi sign-in window for "ComTechSpare"` and explained the next steps. No coding command or clipboard action was invoked. |
| 3. Sign in as the owner of ComTechSpare | **Existing owner verified; fresh login/challenge NOT RUN** | Both copied encrypted saved sessions were readable using the real Electron storage implementation. The SHA-256 fingerprint of ComTechSpare's saved Xiaomi user ID matched the Windows console Profile page; SuasMimo's fingerprint differed. Only fingerprints, never cookie values, were retained. This establishes which existing account was tested. The new sign-in window was closed without entering credentials or completing a challenge. |
| 4. Refresh Accounts after the window closes | **Saved-state refresh PASS; new-session capture NOT RUN** | The empty sign-in window was closed, and the original isolated encrypted copy was restored. At 12:30:28, Accounts refresh showed `Usage session saved` and `Sign in to usage again` for ComTechSpare. This verifies the existing saved-session display and refresh path, not a newly captured login. |
| 5. Refresh OpenCode usage and compare the account's console | **PASS** | The actual OpenCode Refresh button was clicked. At 12:31:03, the DOM showed separate SuasMimo and ComTechSpare sections, both updated just now, with no OpenCode reauthentication row. The account-scoped IPC snapshot was `ok: true`, source `admin-api`. ComTechSpare's Plan and Monthly windows each reported used **82,015,973,228**, limit **82,000,000,000**, remaining **−15,973,228**, reset **2026-11-10 23:59:59 UTC**. Those figures and the date exactly matched the Windows Xiaomi console. SuasMimo independently reported used **82,001,972,872** and reset **2026-11-22 23:59:59 UTC**. The current 100% display reflects exhausted allowance, not a missing login. |

### Remaining human step, if the fresh-login acceptance is retained

Keep the fresh-login/capture portions of steps 3 and 4 open. In the rebuilt app, James would use **Sign in to usage again** on **ComTechSpare**, authenticate as the same Xiaomi account as the existing ComTechSpare console, complete any challenge actually presented, then Refresh Accounts and OpenCode usage. The expected result is the saved-session labels and that account's own allowance/reset date after a newly successful login.

This is a credential-entry boundary in Harness's embedded Xiaomi window, not a missing-password assumption. The prescribed isolated Bitwarden CLI route successfully unlocked and synced the vault; a `xiaomi.com` login with username/password exists (no secret values were output), and the temporary vault was locked and removed. Browser Gateway's secure-fill capability was inspected: it requires an approved Browser Gateway profile/target and does not target Harness's embedded Electron login window. Using ordinary CDP input or Computer Use to enter credentials into Harness is prohibited. The Windows shared Chrome tab was already authenticated and could safely supply the comparison; authenticating Chrome would not demonstrate capture into the separate Electron session. No extra approval request or new browser login was manufactured for this working connection.

### Environment, evidence and limitations

- Built main and production renderer from the assigned worktree; both commands exited **0**. Live renderer serving also used that worktree, on port 4585. The dev profile was exactly `/tmp/aio-lt-queue-7594ec5e`, with debug port **9535**. Only the existing MiMo profile configuration, its pool policy, configured model settings, and encrypted MiMo session files were copied into that disposable profile. No account was recreated or disabled.
- Focus emulation was enabled before every DOM evaluation. CDP did not implement `Emulation.setPageVisibilityOverride`; observed `document.hidden === false`, `visibilityState === 'visible'`, and a firing animation-frame callback confirmed the effective state. No forced Angular change detection was used.
- Launch preparation encountered Chromium child sandbox failures (`Operation not permitted`, fatal GPU exit); the repository's documented test-only `--no-sandbox` option allowed the isolated app to run. The required main-process heap flag was passed explicitly to avoid bootstrap relaunch. With the queue's existing linked dependencies, default Vite prebundling also produced an Angular JIT/linker error. `ng serve --prebundle=false` then booted and rendered the real application without changing source. These were test-launch obstacles; no MiMo product defect was reproduced or filed.
- Windows browser health and origin preflight passed. Console evidence came through the real shared Windows Chrome tab, not a managed profile or local Mac Chrome. The existing tab was returned to its original Token Plan page after comparison.
- Evidence directory: `/Users/suas/work/orchestrat0r/ai-orchestrator/_scratch/lt-mimo-settings-2026-10-27/`. `cdp-receipts.jsonl` records timestamped live results; `commands.json` preserves expressions, launch commands, build receipts and limitations; `saved-identity.json` and `console-comparison.json` record the identity comparison without cookie values; `vault-metadata.json` records only login metadata. Browser comparison audit references: `26a21b88-41c5-41b6-b9dc-18e8240ad2ec` (Token Plan), `858676f6-a6c4-45f8-a797-84765a3480da` (Profile). `seal.json` binds retained evidence and this document by SHA-256; it is an integrity receipt, not an independent verifier verdict.
- Production preservation was checked after the live checks: the real settings file, MiMo account configuration and both encrypted saved-session files all matched their pre-run hashes. No code changed, so no new regression tests, lint, full suite or separate typecheck were run. The required builds plus real IPC and DOM checks are the verification for this evidence-only campaign. The queue's independent verification remains outstanding.
- The runbook's instruction to update the old backlog conflicts with that file's explicit `Do not add current status here` reconciliation notice. Current status is therefore recorded only in this owning document; no historical backlog or completed plan was changed.

### Cleanup

**Verified at 12:34:43 UTC:** the owned Electron and renderer PIDs no longer existed; ports 9535 and 4585 were closed. The disposable profile, this run's `dist`, `.angular` compile cache and scratch helper directory were removed. The temporary vault had already been locked and removed. No browser binary or dependency install was created; the queue's pre-existing linked dependencies were preserved. No session instances or automations were created. Retained evidence is small logs, receipts and the integrity seal in the directory above. See `cleanup.json`.

The assigned worktree has no tracked modifications or staged paths. Only this explicitly assigned root-checkout live-test document was edited; it remains under its original name. No commit, stash, branch/worktree creation, switch, promotion or deletion was performed. The coordinator owns independent verification and any eventual document closure.

## Decision record — 2026-11-12

### Result

No new live run was made on this date and no new evidence was gathered. The queue item resumed after a usage-limit wait, and the open question was the one left at the end of the 2026-10-27 run: whether to have a person type a brand-new Xiaomi login into Harness's own sign-in window.

James's recorded readiness answer was: "The existing-session proof is enough; close it." That is a product-owner acceptance of the 2026-10-27 evidence, not a pass of the fresh-login checks.

### Per-check status after the decision

| Step | Status | Basis |
| --- | --- | --- |
| 1. Open the ComTechSpare account | **PASS** | 2026-10-27 live run (above). |
| 2. Connect usage shows the correct feedback | **PASS** | 2026-10-27 live run, isolated missing-session state; the real button opened the Xiaomi sign-in window and showed the opened-window notice. |
| 3. Sign in as the owner of ComTechSpare | **Existing owner verified; fresh login NOT RUN, accepted by James (2026-11-12)** | The saved session's identity fingerprint matched the account's console on 2026-10-27. Typing a new login and passing a challenge was never done. |
| 4. Refresh Accounts after the window closes | **Saved-state refresh PASS; new-session capture NOT RUN, accepted by James (2026-11-12)** | As step 3. |
| 5. Refresh OpenCode usage and compare with the console | **PASS** | 2026-10-27 live run; figures and reset date matched the Xiaomi console. |

### What is and is not proven

- Proven: the existing ComTechSpare usage connection works and matches that account's console; the Connect usage button opens the real Xiaomi sign-in window with the correct feedback.
- Not proven, and accepted as such: that a newly typed Xiaomi login is captured into the saved session after the sign-in window closes. Nothing in this record claims it. If a later change touches the sign-in capture code, this residual should be re-tested then.
- No defect was reproduced, so nothing was added to the remediation register. No code changed; the worktree has no modifications.

### Environment and cleanup

No dev app, browser, credential lookup or login was used on 2026-11-12. Nothing was launched on port 9757 and `/tmp/aio-lt-queue-0df261c9` was never created, so there is nothing to clean up.
