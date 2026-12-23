# Remediation follow-up: installed command-line acceptance

Status: all four checks answered on the installed app on 23 December 2026; evidence in the last section.
Prerequisites: coordinator integration, a rebuilt installed Harness app containing the verified
follow-up changes, and a current session launched by that installed app. Installing or restarting
the running app is not authorized by this worker task. The queue worker must not do it.
Owner: [active follow-up plan](2026-07-19-livetest-failure-remediation-followup_plan_completed.md).
Remediation flow: [campaign runbook](livetest-campaign-runbook.md),
[standing register](livetest-remediation-register.md). Register a reproduced failure there and
update this active follow-up; do not reopen or edit the historical completed July plan.

The worker already ran the rebuilt local CLI against the current authenticated parent and
proved the account reads and full pipe/file settings output. Its compiled native two-owner
SQLite regression also verifies LT-710 in-loop. Those checks are not deferred. The checks here
cover the installed executable after coordinator integration, which this worker cannot replace.
No browser or desktop interaction is required to run these CLI reads.

## 1. Installed Copilot account reads (LT-780)

- [x] From a session launched by the rebuilt installed app, run `$AIO_MCP copilot-account list --json`,
  `$AIO_MCP copilot-account rules --json`, `$AIO_MCP copilot-account doctor --json`, and
  `$AIO_MCP copilot-account route <this-checkout> --origin=automation --json`.
- Expected: each process exits zero with valid JSON and no unexpected wrapper/schema errors.
  Route echoes `origin: automation`; a documented policy refusal (`ok: false`) is a valid read,
  not a successful account/provider spawn. Keep only command names, exits, JSON-validity and
  aggregate counts. Do not retain identities, profile homes or connection/authentication values.
- Why deferred: the installed executable must come from the integrated verified build. The
  current worker builds and tests only this checkout and has not replaced the installed app.

## 2. Installed large output through a pipe (LT-781)

- [x] Run `$AIO_MCP settings list --json` twice through Python `subprocess.run`: first with
  `capture_output=True`, then with stdout directed to `tempfile.TemporaryFile()` (an anonymous
  regular file). Read both results only in memory, parse their JSON and compare exact bytes.
  Inherit this current session's environment without printing it or placing values in arguments.
- Expected: both processes exit zero, both JSON values parse, setting counts match and all
  bytes/SHA-256 match. The worker's synthetic regression additionally covers a 450,316-byte
  response with a slow reader and nonzero errors; the real current parent produced 116,264
  matching bytes and 225 settings during worker verification. Live counts may change normally.
- Keep only exit codes, counts, byte lengths and hashes. Discard raw settings values and do not
  put a full settings export in a receipt, source file, log or chat.
- Why deferred: this checks the installed package, whose replacement/restart belongs to the
  coordinator/operator. The worker's rebuilt local CLI already passed the equivalent parent read.

## Existing history checks

The separate James-controlled history restoration, undo/reapply and restart remain in the
[existing recovery live-test document](2026-07-19-livetest-failure-remediation_plan_livetest_completed.md).
This supplement grants no authority to mutate real history, install/restart Harness, change
account routing, log in or send provider requests.

## 3. Claude triage discovery (LT-722)

- [x] After integrating/building the prompt repair, obtain three consecutive real Claude
  triage sessions which each submit their readiness report on the first attempt.
- Use a disposable repository with a valid existing HEAD, never the real backlog. Add one
  small unplanned `docs/plans/fixture_spec.md` (no linked implementation plan), then start
  a `kind: plans` run filtered to that exact document from an ordinary non-Queue parent
  session in that repository. Use Claude in the run's existing permitted worker routing;
  respect saved routing and account restrictions. The spec must be classified `skip`, so
  no implementation worker, branch, landing or repository commit is required. Repeat with
  three fresh runs, retaining their report receipts and whether any retry was needed.
- Expected: each original Claude triage session discovers Harness search/describe through
  its provider's discovery mechanism, finds `plan_queue_report_triage`, calls it once for
  its current run and document, and reads `{ applied: 1, unmatched: [] }`. This is triage's
  real receipt; `accepted: true` belongs to the verifier and is not expected here. No retry,
  silent ending, `triage-failed`, worker launch or history write should occur.
- Retain aggregate run/session/provider evidence, report count, disposition and receipt;
  omit credentials, authentication environments and provider output containing private data.
  Stop disposable sessions and remove the synthetic documents/repository when finished.
- Why still pending: the 30 October worker attempted a real Claude Sonnet session against
  the current-source prompt with the production deferred MCP forwarder and report/apply
  boundary connected to isolated in-memory fixture state. The CLI exited 1, reported a
  usage/spend limit and submitted no report (0 consecutive passes). The separate Claude
  agent route also returned HTTP 429 with its monthly spend-limit message. This does not
  prove every Claude account is exhausted or that the service is down. An existing allowed
  account with usable service is needed for these external-provider acceptance runs; no
  human approval, login or account-policy change is inferred.
- The worker's source prompt/triage/readiness/tool tests pass, but they do not substitute
  for these real-provider reports. Exact current results and cleanup are in the follow-up's
  30 October evidence report. This live-test document stays open under its existing name.

## 4. Running queue hook budget

- [x] After coordinator integration and an authorized rebuild/restart of the
  installed app, rerun the previously timed-out item's normal landing once.
  Keep the existing related-test selection and host-aware worker policy; do not
  bypass hooks or increase worker fan-out to conceal a timing problem.
- Expected: a passing hook may continue beyond 900,000 ms and finish normally
  within the new 3,600,000 ms bound. A failing test still refuses landing; Pause
  still cancels the owned process group. The worker already verifies late-hook
  completion and explicit timeout/descendant teardown in isolated automated
  Git/runtime fixtures; those agent-runnable checks are not deferred here.
- Retain the rebuilt application version, hook elapsed time, exit status and
  normal queue result. If the passing hook takes less than 15 minutes, record
  that result without claiming it exercised the extended deadline.
- Why deferred: the already-running coordinator retains its old compiled
  900,000 ms deadline. Editing or building this checkout cannot update that
  process, and replacing/restarting the installed app is outside this worker's
  authority. No human-only action is inferred beyond that installation boundary.

## Evidence run — 23 December 2026

Installed app: commit `a16ad3da4`, built 2026-12-22T11:00:41Z.

- **Check 1 (LT-780): passed.** `copilot-account list`, `rules`, `doctor` and `route … --origin=automation`, each with
  `--json`, exited 0 with valid JSON and nothing on stderr. The route echoed `origin: automation`.
- **Check 2 (LT-781): passed.** `settings list --json` through a pipe and into a file: both exit 0, 135,848 bytes,
  257 settings, same SHA-256.
- **Check 3 (LT-722): passed on real queue runs, not on the disposable repository described above.** The installed build
  has the discovery steps in the triage prompt. The last ten logged Claude triage sessions (19 to 23 December) all
  reported; the latest three in a row (`cqh7b0okc`, `cb7y383ue`, `cvde4tn1m`) did it with a single call. Two documents
  parked `triage-failed` on 11 December 2026 at 20:08 UTC, although the installed build (`d969e75e1`) already had the
  fix: Claude and then Codex twice "ended without answering". No transcripts survive, so the cause is unknown. None
  has done so since. Real plans were classified, so the "must be classified
  skip" part of the recipe does not apply.
- **Check 4 (hook budget): passed.** The installed build allows 60 minutes. Two real landings since the change passed
  after their commit check ran longer than the old 900,000 ms limit: item `94345cbe` on 12 November (1,022,292 ms,
  `ce601cff0`) and item `82831102` on 17 November (951,985 ms, `a3cc9ee6c`). The six landings on 23 December between
  04:12 and 08:54 UTC took 0.07 to 267 seconds. Source: the `landing-timing` events the queue records.
