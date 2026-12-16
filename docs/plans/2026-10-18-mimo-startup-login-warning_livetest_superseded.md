# MiMo startup warning: installed-app check

> **Superseded 30 Nov 2026:** James decided to stop using MiMo, so this document is closed without running its remaining work or checks. Nothing in it was verified by this closure; the code already on `main` is unchanged.

> Current capability status: see [14 November reassessment](#capability-reassessment--2026-11-14). Earlier evidence below is historical; no acceptance checkbox has been closed by this reassessment.

Status: pending (partial evidence recorded 2026-10-27; check 1 remains open). Prerequisites: Harness installed through its normal build/update pipeline with the MiMo startup-warning repair, then safely restarted when active sessions permit. Keep both saved MiMo usage connections and account settings intact. No feature flags are required.

Plan: [MiMo startup login warning repair](2026-10-18-mimo-startup-login-warning_plan_completed.md).

> **If a defect is reproduced:** read [the live-test campaign runbook](livetest-campaign-runbook.md), add an LT-NNN item to [the remediation register](livetest-remediation-register.md) with the matching implementation-status entry in the active remediation plan, and retain per-check evidence here. Never add new scope to a closed `_completed` plan, and never include credential material.

## 1. Observe the first usage check after a normal restart

- [ ] With the updated installed app running and global pause off, James opens the usage details and observes ComTechSpare through its initial read. Do not disconnect, delete or deliberately expire a real login.
- Expected: the saved usage connection remains present; ComTechSpare receives its current Max-plan quota without a false missing/expired-login instruction. A genuine missing or rejected login must still offer sign-in.
- Record: installed build identification, startup time, first account reading time and warning text if one appears. Record account labels and boolean success/failure only; no cookies, request URLs, tokens, passwords, raw API bodies or screenshots containing credentials.
- Why deferred: this session and other active agents depend on the installed main process. A rebuild alone does not replace its loaded code, and restarting it would interrupt those sessions. The fixed production probe, real saved login in an encrypted temporary copy, local storage recovery/cancellation regressions and production Angular component/store state rendering are verified in-loop.

## Investigation limits

The historical startup warning was not captured in available logs. The repair addresses two reproduced false-warning paths, rather than claiming proof that either caused that exact event. The optional interactive preview on `windows-pc` was blocked by access to its temporary host service and unsupported remote server setup; a headless DOM run of the actual Angular component/store verified all four states without opening a Mac browser. Interactive browser work must still preflight and target `windows-pc`; the local Harness UI remains off-limits to Computer Use.

## Evidence run — 2026-10-27 (safe checks only; check 1 open)

Scope: read existing evidence only. No restart of the installed app, no sign-out or change to saved usage logins, no dev app launched. The installed app's own first usage reading cannot be reproduced by a dev app: an isolated profile has no real saved login. The live probe against an encrypted temporary copy of the ComTechSpare login is already recorded in the completed plan.

### Installed build and startup

| Item | Result | Source |
| --- | --- | --- |
| Installed bundle | Version 0.1.0, bundle modified 2026-10-27 19:56:28 GMT | `/Applications/Harness.app` metadata |
| Repair present in shipped code | Yes: the shipped `app.asar` contains the denied-read retry path (`retryDeniedRead`, 6 matches) and the storage-access message (2 matches). String presence only, not a full code comparison. | `app.asar` text search |
| Repair in source lineage | Commit `542f1f690`, 2026-10-20 18:07 +0100, is the commit that introduced `retryDeniedRead` in the MiMo probe | `git log -S` in the worktree |
| Previous process | Quit at 19:56:10 GMT, exit code 0 | `logs/shutdown.ndjson` |
| Current process start | 19:57:53 GMT. Log still being written at 20:09 GMT, so the process is alive | `logs/app.log` first entry and mtime |

### First usage reading (not established)

- The MiMo probe writes no log line for a successful usage read. It logs only a successful session renewal and a warning when a renewed session cannot be saved. No MiMo-subsystem line appears in the current run, so that absence says nothing about whether the first reading succeeded.
- The sign-in warning text is shown only in the UI and is not logged. It cannot be recovered from logs.
- `ProviderAccountEvents` `account_binding_checked` reports ComTechSpare as `authenticated` at 19:58:45 GMT and about every two minutes after. This is the file-presence account check, not the usage reading, so it does not establish the first reading.
- The saved usage record for ComTechSpare is present. Its last write was 11:08 on 27 Oct, before this process started, so the saved login was not rewritten or renewed since the restart. Contents were not read.
- No renewal events from the probe appear in this run.

### Result by item

| Item | Status |
| --- | --- |
| Installed build identified; repair present in shipped code | Passed (static evidence above) |
| Startup time recorded | Passed: 19:57:53 GMT |
| Saved usage connection still present | Passed by metadata only; not rewritten since restart |
| First ComTechSpare reading time and outcome | Open: not recoverable from logs |
| Warning text, if any, at first read | Open: UI-only, not logged |
| Global pause off | Open: not checked |

### Remaining step and why it needs James

Only James can close this check, by looking at the installed app's usage details. The installed app has no debug port, Harness is hard-denied for Computer Use, and the usage panel is visible only on screen. A look now shows the current reading, not the first reading after startup. Two choices for James:

1. Accept a current-state reading as closing the check, since the in-loop live probe already showed the saved login returns Max-plan usage.
2. Keep the installed-app acceptance open until the next normal restart, then look at usage details right after startup and report whether ComTechSpare shows its Max-plan quota with no sign-in warning, and whether any warning text appears.

### Observed, not reproduced, not filed

Startup logs show errors unrelated to the MiMo usage read: `Failed to load index` (OutputStorage, 19:57:54), context-evidence initialisation failure (19:58:04), an uncaught `write EPIPE` and unhandled rejections (19:58:05), and repeated main-process event-loop stalls from 19:58 to 20:02 GMT. None was reproduced in this run, so no `LT-NNN` item was added to the remediation register. Triage them separately if James wants them tracked.

No runtime was created, no dev app was launched, and no temporary files were written in the worktree. A background file search started during inspection was stopped before it finished.


## Capability reassessment — 2026-11-14

The startup-warning acceptance remains open. The probe established a working remote app and renderer, but did not configure or read a MiMo usage connection and supplied no packaged first-read observation. A later successful quota snapshot cannot substitute for this document's first installed-process reading. Next: prepare an isolated packaged copy with the supported saved ComTechSpare usage connection, capture build/process provenance before launch, and observe the first usage read and warning state. No current quota, saved usage identity or historical warning was rechecked.

Evidence: [bounded remote probe and cleanup](2026-11-14-livetest-capability-repair_evidence/remote-probe.md). Implementation and next checks: [existing-blocker repair plan](2026-11-14-livetest-existing-blockers_plan.md). The probe was an unpackaged development app; packaged, exact-account and UI acceptance requirements above are unchanged.


## Disposition — 1 December 2026 (existing-blockers Step 5)

Closed by James's 30 November decision to stop using MiMo; check 1 was not run and nothing here was verified. No saved MiMo usage connection exists in any test copy (the test Mac's OpenCode usage route answers "not applicable"), and saving one needs a Xiaomi account sign-in that only James can do. What Step 5 did prove, with Claude instead of MiMo, is the way to catch a first usage reading in a disposable copy: read the usage state before anything refreshes it (its time is a few seconds after the process's first log line), then register a listener before the page loads and compare with what the chip shows. Details and the three outcome kinds (success, storage or credential error, genuine sign-out) are in the [existing-blockers history](2026-11-14-livetest-existing-blockers_history.md). If MiMo is ever used again, that method applies to this check unchanged.
