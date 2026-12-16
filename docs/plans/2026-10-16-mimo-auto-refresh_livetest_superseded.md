# MiMo automatic refresh: installed-app check

> **Superseded 30 Nov 2026:** James decided to stop using MiMo, so this document is closed without running its remaining work or checks. Nothing in it was verified by this closure; the code already on `main` is unchanged.

Status: OPEN after the 2026-11-11 resume. Both saved accounts refreshed automatically in the earlier rebuilt isolated dev app. New on 2026-11-11: the installed app's own process renewed a saved session and saved it encrypted with no save failure (file time matches the log line to the second; see the latest evidence section). Still unobserved: the installed display's reading ages, which only James can watch (deferred check at the end). Keep the existing MiMo usage connections; do not deliberately expire or delete them.

Plan: [MiMo automatic refresh repair](2026-10-16-mimo-auto-refresh_plan_completed.md).

> **If a defect is reproduced:** read [the live-test campaign runbook](livetest-campaign-runbook.md), record it in [the remediation register](livetest-remediation-register.md), and link an active remediation plan. Never add content to a closed `_completed` plan. Keep per-check evidence here and never include cookies, signed URLs, tokens or credential screenshots.

## 1. Confirm the installed app refreshes both account rows

- [ ] With Harness running the rebuilt installed code and global pause off, open the usage display and note each OpenCode account's reading age. Leave it running for the existing account cadence (up to 16 minutes), without pressing Refresh or reconnecting usage.
- Expected: both accounts receive current usage readings automatically. A renewable console-session expiry returns to current numbers without repeated sign-in. App logs must not show `MiMo renewed session could not be saved` for these renewals. A genuinely invalid Xiaomi SSO login may still require sign-in.
- Evidence: timestamps of automatic updates and any fixed diagnostic messages; no credential material.
- Original reason for deferral (superseded in part by the dated archive comparison below): the installed app contained the old cookie collection code. Loading a rebuilt installed main process required an app restart, which would interrupt James's active sessions. The production renewal, encrypted persistence and subsequent HTTPS refresh had already been exercised successfully against an encrypted disposable copy of the real connection, with the original source digest unchanged.

The standalone monitor's live repair and fresh-process reuse are recorded in its own plan under `/Users/suas/work/token-usage-monitor/docs/plans/`.

## Evidence run — 2026-10-27

**Check 1: PARTIAL. Automatic refresh passed in the rebuilt isolated dev app; the literal installed-app observation remains OPEN.** The installed app was not restarted. Both original saved MiMo connections remain byte-identical to their before-images. No account was expired, disconnected, replaced or signed in again.

### Current installed prerequisite

The installed archive is dated **2026-10-27 14:36:24 UTC**. Its compiled MiMo renewer, quota probe, credential reader, encrypted store, quota service and account-probe wrapper are byte-identical to the fresh worktree main build. The earlier claim that the installed archive lacks this repair is superseded. This read-only comparison establishes the archive contents, not which code the already-running process loaded or what its usage display shows.

### Automatic cadence observed

The real dev app ran with `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-755cbe1a`, debug port `9832`, renderer port `14532`, and a separate disposable thin-client port `14533`. Only encrypted copies of the existing MiMo connection files and the relevant account/model metadata were seeded; the source files were not written. Focus emulation preceded DOM assertions. All 18 samples reported `hidden: false`, `visibility: visible` and global pause `phase: none`.

The usage display stayed open from **2026-10-27T16:38:33.174Z** through **2026-10-27T16:55:33.175Z**, seventeen minutes. Only its details toggle was clicked. No Refresh action, reconnect, interval override or clock acceleration was used. The normal renderer startup read is listed separately from later idle reads:

| Account | Startup reading timestamp | Later automatic reading timestamps |
| --- | --- | --- |
| SuasMimo | 2026-10-27T16:38:24.468000+00:00 | 2026-10-27T16:44:00.543000+00:00, 2026-10-27T16:49:00.546000+00:00, 2026-10-27T16:54:00.551000+00:00 |
| ComTechSpare | 2026-10-27T16:38:24.469000+00:00 | 2026-10-27T16:54:00.552000+00:00 |

These timestamps are the probes' `takenAt` values, not response-delivery times. Every captured result was `ok: true`, `source: admin-api`, with no sign-in warning. Both account rows remained present. SuasMimo's age reset independently while ComTechSpare aged through its longer interval; ComTechSpare's eventual reset was sampled at **2026-10-27T16:54:33.177Z**. The exact rendered text and timestamps are in `observations.json`.

### Boundaries and remaining action

- **PASS in dev:** both saved accounts produced new successful HTTPS usage readings automatically, and both rendered ages reset without Refresh or reconnect.
- **PASS:** original saved-login digests were unchanged; no MiMo renewal-save warning appeared in this dev process.
- **NOT EXERCISED live:** neither copied console session expired during this window. There were 0 successful-renewal diagnostics and 0 save-failure diagnostics. Zero failures without a renewal does not prove the live expiry/persistence branch. The passing persistence regression uses injected HTTP and test encryption; it is supplemental, not a live-expiry substitute. Deliberate expiry/deletion was prohibited by this document.
- **OPEN, installed display:** observe both existing rows in the already-running installed app with global pause off for up to sixteen minutes, and record each automatic age reset without Refresh or reconnect. Harness itself is hard-denied to desktop observation by the current task instructions; no installed-app observation or grant was attempted. The exact remaining human fact is whether those two installed rows reset automatically. No credential lookup or new sign-in is needed for this residual; archive equality and a dev replay cannot supply that fact.

### Verification, environment and cleanup

`npm run build:main` passed, and the focused renewal, encrypted-persistence and startup-recovery suites passed (43 tests). The default prebundled dev server hit the documented Angular linker/JIT problem; its ordinary `--prebundle=false` option loaded the UI without source changes or compiler injection. The ordinary Electron launch reported Chromium sandbox initialization `Operation not permitted`; the disposable test used `--js-flags=--max-old-space-size=8192 --no-sandbox --disable-gpu`. Earlier launch/readiness failures and all exits are retained as command receipts, not counted as MiMo defects. Browser Gateway health reported `windows-pc` ready; no user browser tab was opened or controlled.

No product code or tests changed, so a full suite and additional typecheck/lint runs were not repeated. No new MiMo defect was reproduced; no remediation-register entry was added. The backlog identifies itself as historical and explicitly forbids current-status additions, so this owning document carries the current result. Its instruction supersedes the older runbook direction to update that backlog.

Evidence packet: `docs/plans/evidence/2026-10-27-mimo-auto-refresh/` in the worker checkout, including report, exact observations, command receipts, source fingerprints, installed-archive comparison, cleanup receipt and SHA-256 seal. The coordinator carries these tracked evidence files; this owning document stays at its original absolute root-checkout path and has not been copied or renamed. Independent queue verification is pending; the worker does not certify closure of check 1.

The owned app and renderer were stopped before deleting their disposable profile, compiled output, Angular cache and scratch runtime. Pre-existing dependencies were preserved; no dependency installs, browser downloads, copied checkouts, instances or automations were created. Exact removal and process/listener checks are in `cleanup-receipt.json`.

## Evidence run — 2026-10-27, verification-round-1 follow-up

**Check 1 remains OPEN. The three verifier findings remain unresolved, not implementation defects.** The earlier seventeen-minute dev observation is retained as dev-only evidence. Neither repeating it nor matching installed archive bytes can establish the literal installed display. No product code, tests, polling intervals or acceptance criteria were changed to obtain a pass.

### Findings and current boundaries

1. **Installed display: NOT OBSERVED.** Current instructions hard-deny desktop observation/control of Harness itself. No installed-app grant, screen capture, renderer access, restart or control was attempted. A read-only process-start-time lookup using `ps` separately failed with `PermissionError: [Errno 1] Operation not permitted`; that is an inspection restriction, not evidence of an unavailable app. The exact remaining human fact is whether both existing installed account rows reset their reading ages automatically with global pause off, without Refresh or reconnect, over the existing cadence (up to sixteen minutes). James can supply that direct observation; no saved-login change is required. This worker cannot obtain it through the permitted dev-app check.
2. **Natural expiry, renewal and encrypted persistence: NOT EXERCISED.** An unmodified encrypted copy of each existing connection again returned healthy live usage. Neither copy changed, and no renewal or renewal-save-warning diagnostic appeared in the new runtime interval. The current shared logs also contain five historical renewal messages, latest at 2026-10-27T12:02:34.725Z, but those messages identify neither profile nor account and precede the previously compared installed archive. They are not new proof of the installed process or this follow-up's renewal/persistence branch. This residual needs a naturally rejected console session followed by successful SSO renewal, encrypted save and later successful reuse. It is an external session-lifetime prerequisite, not a missing credential or a request for James to expire a login. Forced expiry, deletion, disconnect and sign-in were not performed. The passing injected-HTTP regression remains supplemental evidence only.
3. **Evidence scope: DEV ONLY.** Fresh observations are explicitly labelled startup plus one-minute follow-up, not an installed-app check or another full-cadence check. Finding 3's required installed evidence is still absent. No automatic-readiness decision was treated as permission to bypass the desktop restriction or alter credentials.

### Fresh executing-path evidence

The worktree main build exited 0. The unchanged renewal, encrypted-persistence and startup-recovery focused suites exited 0 (43 tests). The rebuilt dev app used the prescribed profile `/tmp/aio-lt-queue-755cbe1a`, debug port `9832`, renderer port `14532` and disposable thin-client port `14533`. Browser Gateway health reported `windows-pc` enabled with a fresh, deliverable extension channel; no browser tab was opened or controlled.

Focus emulation succeeded before DOM reads. Chromium did not implement `Emulation.setPageVisibilityOverride`; that rejected command is retained, and all three actual samples independently reported `hidden: false` and `visibility: visible`. The dev UI became ready through ordinary startup; a temporary `/setup` route did not require changing settings or clicking its back button. Only the quota-details toggle was clicked. No manual Refresh, reconnect, forced expiry or clock/cadence override occurred.

Samples at **2026-10-27T17:05:15.414Z**, **17:05:45.419Z** and **17:06:15.421Z** each returned successful `admin-api` readings for both accounts with `needsReauth: false`. Reading timestamps were **17:05:14.491Z** for SuasMimo and **17:05:14.497Z** for ComTechSpare. These were normal startup reads and stayed constant during this short follow-up. They do not prove another automatic cycle. Account labels settled from their startup placeholders to both saved names by the second sample. The observer's pause projection was absent, so this follow-up makes no global-pause assertion and cannot independently satisfy check 1's pause prerequisite.

Before/after SHA-256 digests match for both original login files and both disposable copies. The shared-log scan between **17:04:42.304627Z** and **17:06:17.876941Z** found zero renewal messages and zero renewal-save warnings. Zero warnings without a renewal is not a renewal/persistence pass. No new MiMo defect was reproduced, so no remediation-register item or closed-plan edit was appropriate.

### As-built status, receipts and cleanup

Evidence is retained in the worker checkout at `docs/plans/evidence/2026-10-27-mimo-auto-refresh/round2/`: report, exact samples, command/output receipts, fingerprints, diagnostic excerpts, policy boundary, cleanup receipt and SHA-256 seal. The first packet and its seal remain unchanged. This owning document was edited only at its absolute root-checkout path; it was not copied, renamed or committed.

The observer exited 0. The owned Electron process exited 0 after requested shutdown; the renderer exited 143 after requested termination. Both parent PIDs were confirmed absent. The disposable profile, worktree compiled output and temporary runtime/scripts were removed; listener checks are recorded in the cleanup receipt. Pre-existing dependencies and caches were retained. No dependencies, database clusters, browsers, source copies, provider sessions or automations were installed or created by this follow-up. Full-suite, renderer-production-build and additional lint/typecheck gates were not repeated because product code and tests are unchanged; the main build and focused suites are fresh. Independent coordinator verification is still required, and this worker does not claim a pass or completion.

## Evidence run — 2026-10-27, verification-round-2 follow-up

**Check 1 remains OPEN. Zero of the three verifier findings is resolved.** This is an evidence-only follow-up, not a completion claim. No product code, tests, saved original login, polling interval or acceptance criterion was changed. The earlier seventeen-minute dev cadence observation remains dev-only evidence.

### Finding-by-finding status

1. **Installed display: NOT OBSERVED.** Current task instructions explicitly hard-deny Computer Use observation/control of Harness itself. This run did not request a forbidden app grant, access its renderer, take a screenshot, restart it or use another tool to bypass the restriction. An asynchronous question requested the precise missing human fact: with pause off and no Refresh/reconnect, do both installed account reading ages reset over the normal cadence, and at approximately what times? No answer had arrived when this report was written. Only that direct installed-display observation requires James; no credential lookup or saved-login change is needed. Another dev observation cannot close it.
2. **Natural expiry, renewal, encrypted save and reuse: NOT EXERCISED.** Unmodified encrypted copies of both existing saved connections returned healthy live usage. Both original files and both copies stayed byte-identical to their before-images. The appended shared-log regions for both runtime attempts contained zero renewal and zero renewal-save-failure diagnostics. This proves neither natural expiry nor the renewal/persistence branch. The focused injected-HTTP persistence regression passed again, but remains supplemental. The remaining prerequisite is a naturally rejected session followed by successful live SSO renewal, encrypted persistence and subsequent reuse. This is an external session-lifetime prerequisite, not a human credential task. No deliberate expiry, deletion, reconnect or sign-in was performed.
3. **Installed evidence cannot be replaced by logs: UNRESOLVED.** No shared-log message, archive comparison or dev sample is presented as evidence of the installed display. This finding has the same missing direct observation as finding 1. No unsupported installed reading-age claim was added.

### Fresh dev evidence and observer corrections

The worktree main build and the three unchanged renewal, persistence and startup-recovery suites exited 0. Full focused-test output is retained. The isolated app used `/tmp/aio-lt-queue-755cbe1a`, debug port `9832`, renderer port `14532` and thin-client port `14533`. Browser Gateway health reported `windows-pc` enabled, running and deliverable; no browser tab was opened or controlled.

The first observer incorrectly searched the compact combined usage button for the full text `OpenCode`; it exited 1 without recording a MiMo DOM sample. A second observer with the same label assumption also exited 1. After reading the real component template, a corrected observer opened the combined usage details using its actual test selector and exited 0. It ran against the second app process before that process stopped. These were observation-script failures, not reproduced MiMo product defects. Both supervisor commands exited 1 because their original observers failed; those failures are retained and are not reported as passing commands.

Focus emulation preceded DOM reads. The unsupported visibility-override command is retained as an error; all actual samples independently reported `hidden: false` and `visibility: visible`. Three samples at **2026-10-27T17:19:38.716Z**, **17:20:08.721Z** and **17:20:38.725Z** reported global pause `phase: none`, successful `admin-api` readings for both accounts, and `needsReauth: false`. Both saved account names appeared in the OpenCode section. Their reading timestamps stayed at **17:19:24.107Z** for SuasMimo and **17:19:24.113Z** for ComTechSpare throughout this one-minute observation. These are startup reads, not another automatic cadence or renewal pass. Only the usage-details toggle was clicked. The retained DOM receipt contains the exact OpenCode portion of the combined panel; other providers are omitted.

### As-built notes, verification and cleanup

The new packet is `docs/plans/evidence/2026-10-27-mimo-auto-refresh/round3/` in the worker checkout. It contains the report, command/output receipts (including failed observers), samples, source/copy fingerprints, diagnostics, prior-packet integrity check, cleanup receipt and SHA-256 seal. Both earlier packets' sealed file hashes still match. The owning document remains at its original absolute root-checkout path, open and unrenamed.

No new MiMo defect was reproduced, so no remediation-register entry or closed-plan edit was made. Additional typecheck, lint, production renderer build and full-suite gates were not repeated because no product code or tests changed; the main build and focused suites are fresh. The failed observers are disclosed rather than treated as product failures or successful observations.

Both launched Electron processes exited 0 after shutdown; both renderers exited 143 after requested termination. All owned parent PIDs were confirmed absent and all three test ports had no listener. Cleanup removes the owned disposable profile, compiled output, Angular cache, scratch scripts and test-run output after preserving evidence. Pre-existing dependencies are retained; no dependency install, browser download, database cluster, source-tree copy, instance or automation was created. See the final cleanup receipt and seal for the actual removal results. Independent queue verification is still required; this document does not certify completion.

## Evidence run — 2026-11-11, resume after provider-usage wait

**Check 1 remains OPEN, narrower than before.** New read-only evidence shows the installed app's process renewing one saved MiMo session (ComTechSpare) by itself and saving it encrypted, with no save failures; no fresh installed-process renewal is evidenced for SuasMimo. What is still unobserved is the installed usage display's reading ages. No product code, test, saved login, polling interval or acceptance criterion changed. No dev app was launched: three earlier dev runs already cover that path and product code is unchanged, so another one could add nothing. No desktop or browser tool touched Harness. Only the profile folder's file times, the shared log, and the installed archive were read, and no cookie or credential value was printed.

### Finding 2 (natural expiry, renewal, encrypted save): now evidenced for the installed process

1. **Which process.** The real profile's single-instance lock `~/Library/Application Support/harness/SingletonLock` names pid 40565, whose executable is `/Applications/Harness.app/Contents/MacOS/Harness` (`lsof`). `ps` is still denied, so its start time comes from the log: the previous installed process (pid 39349) quit at **2026-11-10T20:11:37Z** (`shutdown.ndjson`), and the first `Initializing Harness` line afterwards is **2026-11-10T20:23:29Z**. The installed archive `app.asar` was written **2026-11-10T20:04:02Z**, before that start, and contains both the string `MiMo renewed session could not be saved` and the `mimo-usage-sessions` store path, so the process was running the repaired renewal and encrypted-save code.
2. **Natural renewal and save.** The real profile's `mimo-usage-sessions/comtechspare-f7a6.bin` has file time **2026-11-11T02:02:58Z**, and the shared log has `MiMo console session renewed through Xiaomi SSO` at **2026-11-11T02:02:58.827Z**. The file is replaced by temporary-file-then-rename, so its time is the save time, and the save runs just before that log line (`mimo-token-plan-probe.ts:207-214`). `legacy.bin` has file time **2026-11-10T09:17:03Z** against a renewal line at **09:17:03.604Z**, but that one predates the 20:23 process start, so it shows only an earlier installed process and is not counted. Nobody expired, deleted or re-signed either login.
3. **No save failure.** Across all five rotated logs the count of `MiMo renewed session could not be saved` warnings is **0**, against 6 renewal lines in total (2026-11-09T08:27:31Z, 11-10T01:49:13Z, 02:34:43Z, 09:17:03Z, 11-11T02:02:58Z, 07:15:46Z).
4. **Caveats, stated plainly.** The log lines carry no profile or account name, and a queue dev app writes into this same log, so the log alone attributes nothing. The attribution rests on the file times in the real profile, which only a process using the real profile can write (dev apps use `/tmp` profiles). That is strong, not a direct trace. The 07:15:46Z renewal has no matching file change in the real profile, so it most likely came from a queue dev app on a `/tmp` profile; it is not counted. Only one fresh renewal (ComTechSpare) after the 20:23 start is evidenced; none is evidenced for SuasMimo. Reuse of the saved session afterwards is not directly observed: there is no persisted reading history in any profile database (`state-5.sqlite`, `loop-mode.db`, `conversation-ledger.db`, `rlm.db`) to show a later successful read.

### Findings 1 and 3 (installed display): still NOT OBSERVED

The installed usage display is where reading ages are shown, and no file, log or database holds those ages. The only way to see them is the installed app's own window, which current instructions hard-deny to this worker. Nothing else can stand in for that observation, so it stays with James (see the deferred check below).

### Verification and cleanup

`npm run test:quiet` on the saved-session store, token-plan probe and console-session renewer specs: 68 tests passed, exit 0. Machine load was about 13 to 18 when run. Typecheck, lint, builds and the full suite were not repeated because nothing in the product changed. No runtime, profile, browser, database or copied source was created, so there is nothing to remove; the test run wrote only its usual ignored log under `_scratch/`.

### Deferred check: Confirm the installed app refreshes both account rows (display)

- **Steps:** With the installed Harness running and global pause off, open the usage display. Note the reading age of both OpenCode accounts (SuasMimo and ComTechSpare). Wait up to 16 minutes without pressing Refresh or reconnecting. Note when each age resets.
- **Expected result:** Both rows reset to a fresh reading automatically, at about the usual cadence (SuasMimo roughly every 5 minutes, ComTechSpare up to 16), with no repeated sign-in.
- **Why deferred:** Reading ages are shown only in the installed app's window. Observing or controlling Harness itself is hard-denied to agents, and its profile stores no reading history. James can supply the observation; no login change is needed.

> Plan Queue parked work: `queue/2026-10-16-mimo-auto-refresh-5cbe1a` — 3 commit(s), reason: round-limit.
