# MiMo stop repairs: installed-app checks

> **Superseded 30 Nov 2026:** James decided to stop using MiMo, so this document is closed without running its remaining work or checks. Nothing in it was verified by this closure; the code already on `main` is unchanged.

> **Found a defect while running these checks?** Record a reproduced defect in
> `docs/plans/livetest-remediation-register.md` as a new `LT-NNN` item (index row
> and observed behaviour, root cause, required behaviour, acceptance). Run
> `node scripts/next-lt-id.mjs` and recheck before allocating the identifier.
> Per-check evidence belongs here. Before running a campaign, read
> `docs/plans/livetest-campaign-runbook.md`.

**Plan:** [MiMo stop repairs](2026-11-13-mimo-stops_plan_completed.md)

## Status and prerequisites

Installation confirmed after James reported completing it. The installed build is newer than the isolated repair installer and contains the repair modules and their call sites. Basic packaged dependency/native-runtime checks pass. The three behavioural checks below remain pending; do not restart Harness again for this investigation. Source/runtime verification uses deterministic providers and real coordinator/worker classes, without affecting existing user tasks.

## 1. Remote helper acknowledgment

Launch one disposable helper on a connected worker using `run_on_node`, with a harmless task whose first response takes longer than one minute (for example, a single command waiting 70 seconds before printing a fixed marker). Keep it out of any real project task.

Expected: the calling tool returns a helper reference while its first turn is still working. It does not report request timeout solely because that turn takes more than a minute. `read_node_output` reports the helper working until it finishes, then exposes its result. Terminate only that disposable helper afterward. A genuine failed startup must still report failure.

## 2. Automatic repetition stop

In a disposable OpenCode session, request six separate identical harmless `true` calls. Do not turn off repeated-call protection.

Expected: a genuine repeated no-progress sequence is stopped, and a lasting transcript message explains that Harness is stopping repeated actions and offers Continue/fresh-session/model choices. The completed cancellation marker says “The agent stopped.” It never claims that James pressed Stop. A real automatic-stop failure says it could not stop the turn and directs the user to Stop.

## 3. Intentional sleep

Hibernate a disposable idle session using the existing session controls. Let the normal monitor run for at least two checks; inspect the log for that session. Wake it explicitly and complete a harmless reply.

Expected: no unexpected-process-exit recovery or illegal hibernated-to-initializing transition is attempted while the session sleeps. Explicit wake works. The runtime regression also covers an old detection result completing after hibernation or wake; this live check does not replace that regression.

## Scope limit

The latest observed MiMo stop was a real model repetition defect. These Harness changes correct remote-tool false failures, explain intentional protection stops and prevent invalid idle recovery. They do not prove the hosted model will never repeat tool calls. No automatic model/account change or unbounded retry has been introduced.

The candidate also includes the previously implemented command-identity and late-output corrections. Run the distinct-command and post-Stop idle checks in [the November 12 live-check document](2026-11-12-opencode-basic-command-reliability_livetest.md) after installation. Those installed-app checks remain pending until actually performed.

## Evidence run — 2026-11-13

James confirmed installation/restart. Read-only archive inspection finds installed build time `2026-11-13T10:21:03.662Z`, later than the isolated candidate. The readiness helper is called by the remote-tool path; transcript notices are called by event forwarding; the neutral interrupt text, hibernation guards and argument-hash wiring are present in the installed archive. This establishes packaged wiring, not successful execution of all three behaviours.

The existing package verifier passed against `/Applications/Harness.app/Contents/Resources/app.asar` under development Electron in Node mode, with no app window: 443 reachable packages, 676 dependency edges, zero resolutions outside the archive, in-memory SQLite query and native PTY/ONNX loads pass. Receipt: `_scratch/mimo-stops/installed-check.json`. The installed build is newer than the independently reviewed installer, so its whole contents are not covered by that earlier review. No new provider session, UI interaction, installation or restart was performed by this check.

The current log records service startup at 10:26:38 UTC. One subsequent critical detector entry at 10:41:55 concerns the aggregate `runaway` threshold in a Claude session, as established by its same-instance spawn log; no automatic interrupt entry accompanies it in the inspected log. It is not evidence of another MiMo repetition stop. The installed checks do not yet establish MiMo behaviour through a full post-restart session.
