# OpenCode command reliability

## Status

Code implemented and verified. OpenCode starts shell calls with only their working folder, which Harness wrongly treated as complete command identity. Completed argument hashes now identify each call, including genuinely repeated commands. Late tool output stays visible without rearming idle monitoring after interruption. Focused tests, real installed-CLI reproduction, canonical checks and an independent full-suite run pass. Fresh task-completion-gate verdict: PASS with no actionable findings. Installed-app confirmation requires rebuilding/restarting Harness and is deferred in [the live-check document](2026-11-12-opencode-basic-command-reliability_livetest.md). Unrelated checkout edits were preserved; no commits or branches were created. Evidence receipts are listed below.

## Scope and acceptance

- [x] Reproduce why distinct OpenCode commands trigger repeat-no-progress, using the installed CLI and adapter event path.
- [x] Keep command identity accurate when ACP sends partial arguments; genuine repeated calls must still be detected.
- [x] Keep late results visible without restarting idle turn monitoring after interruption.
- [x] Verify via focused runtime reproductions and regression tests, `npm run checks`, and `npm run test:quiet`.
- [x] Obtain a fresh task-completion-gate PASS and record any live checks that require a restarted packaged app.

## Implementation approach

The existing ACP tool observation and instance lifecycle paths are retained. The result event carries an optional completed argument hash, mirrored in its contract/schema; call pairing retains IDs while input is incomplete. Working-folder-only input remains uncaptured, and captions inside ACP's input wrapper do not distinguish otherwise identical calls. Non-ACP result placeholders do not replace original command identity. Tool-phase monitoring changes only during active turns. No timeout settings changed. Regression coverage includes different commands with equal results, actual repetitions with changing captions, overlapping calls, missing command input, cancellation followed by late output, and ordinary active tool monitoring.

## Evidence

Read-only native database inspection and `session/load` replay established successful shell execution. App logs show repeat-no-progress warning, critical auto-interrupt, idle settlement, late aborted result, and then generic warning/restart. No provider outage was established.

Small receipts in `_scratch/opencode-reliability/`:

- `native-before.log`: six different real CLI commands with equal output produced a false critical detection and stop before the fix.
- `native-final.log` and independent `fresh-native.log`: all six commands completed through the real adapter and detector with no detections/stops after the fix.
- `checks-final.log` and independent `fresh-checks.log`: all seven canonical checks passed on the Windows PC.
- `fresh-full-tests.log`: independent full suite passed, no failures. Its JSON result also confirms the wakeup assertion described below passed.
- `fresh-gate.md`: independent PASS, acceptance mapping, production wiring, contract compatibility, test integrity and secret scan.

The first full suite had one wakeup-context assertion failure in `loop-coordinator-terminal-intents.spec.ts`. The focused rerun and independent full run both passed it without changing the test or its production subsystem. No specific cause for that initial failure was established. The new test fixture's initial type errors were corrected before both final canonical check runs.
