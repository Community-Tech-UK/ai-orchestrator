# Worker auto-update — Live Test

> **Found a defect while running these checks?** Record it in
> `docs/plans/livetest-remediation-register.md` as a new `LT-NNN` item (index row plus observed
> behaviour, root cause, required behaviour, and acceptance), and add a matching implementation
> status section to `docs/plans/2026-07-19-livetest-failure-remediation_plan_completed.md`. Per-check evidence
> stays in this file.
>
> Before continuing, read `docs/plans/livetest-campaign-runbook.md`.

Plan: [2026-10-14-worker-auto-update_plan_completed.md](2026-10-14-worker-auto-update_plan_completed.md)

**Prerequisites:**

- The change is committed and pushed to the branch windows-pc tracks (James's approval).
- windows-pc (node `bb62e3ee-ccd7-4ea4-93f1-4ac0a0cd04be`), worker user `9950X3D\shutu`, checkout
  `C:\Users\shutu\Documents\Work\orchestrat0r\ai-orchestrator`.
- Coordinator log: `~/Library/Application Support/Harness/logs/app.log` (JSON lines). Worker logs:
  `C:\Users\shutu\.orchestrator\logs\worker-agent.log` and `worker-supervisor.log`.
- Evidence collection works by uploading a `.ps1` with `upload_to_node` and running it through
  `run_on_node` (provider `antigravity`); `exec_on_node` only allows literal-output PowerShell.

## Check 1 — One-time rollout onto the new code

> Passed (2026-12-12)

Why deferred: the code must reach the PC by a push, and the running worker, supervisor and
Chrome extension all predate it. Old native hosts drop the new reload signal, so this first
transition needs one manual restart of each.

1. At the PC (or via a detached process), run the Desktop `restart-worker.bat`. It stops the
   supervisor too, so the relaunch builds from the pulled checkout and the new supervisor sets
   `AIO_WORKER_SUPERVISED=1`.
2. Restart Chrome (`scripts\windows\restart-chrome.bat`), so the extension runs 0.2.40 or later and
   its native hosts run the new bundle.
3. `list_remote_nodes`: `workerAgent.buildCommit` equals the checkout HEAD, and
   `workerAgent.autoUpdate.state` is `idle` (not `disabled`). `extensionRelay.extensionVersion`
   is the manifest version at HEAD.

Expected: worker log has `[WorkerSelfUpdate] Automatic updates are on`.

## Check 2 — Retire the old launcher's blind pull (optional but recommended)

> Passed (2026-12-12)

Maintenance boundary: this procedure stops the shared keep-alive task and its running worker.
The current readiness choice authorises observation and isolated checks, not that interruption.
Whether replacing this task requires elevation has not been tested; PowerShell installation is
agent work, and only an actual identity/elevation step outside available authority needs James.

1. `Disable-ScheduledTask -TaskName 'AI Orchestrator Worker'`, stop its running instance.
2. In the authorised maintenance window, `whoami` first, then run the installer below. Use
   elevation only if required by the actual task permissions; do not infer a human-only step:
   `powershell -ExecutionPolicy Bypass -File .\scripts\windows\install-worker-launcher.ps1 -RepoPath 'C:\Users\shutu\Documents\Work\orchestrat0r\ai-orchestrator' -InstallRoot 'C:\Users\shutu\.orchestrator' -WorkerUser '9950X3D\shutu' -RegisterTask`
3. Deployed `%USERPROFILE%\.orchestrator\start-worker-autoupdate.bat` contains no `git pull`;
   task `NextRunTime` populated.

Expected: `git reflog` on the PC shows no `pull --ff-only` entries after this point; updates
arrive as `merge --ff-only` from the worker instead.

## Check 3 — An ordinary pushed commit is applied end to end

> Passed (2026-12-12)

Why deferred: needs a real pushed commit and the live PC.

1. With the PC idle (no `run_on_node` instances, no browser commands), push any commit.
2. Within about 10 minutes expect, in order: worker log `[WorkerSelfUpdate] Updating worker`,
   `New bundle in place`, `Restarting onto the new bundle`; supervisor log
   `Worker child exited to load an update`; coordinator `Node re-registered within disconnect
   grace`; `list_remote_nodes` `buildCommit` = the new commit.
3. If the commit changed `resources/browser-extension/`: `extensionRelay.extensionReloadedAt`
   moves forward and `extensionVersion` matches the new manifest. If it changed only the
   native host: the native host processes under Chrome have a start time after the update.
4. A browser command against a shared tab on windows-pc succeeds without anyone restarting
   Chrome or the worker.

## Check 4 — Busy worker defers the update

> Passed (2026-12-12)

1. Start a long `run_on_node` task, then push a commit.
2. Expect `autoUpdate.state` `waiting_for_idle` while it runs, and the update only after it ends
   (plus three quiet minutes).

## Check 5 — A broken commit never takes the node offline

> Passed (2026-12-12)

Only on a scratch branch the PC tracks, or skip: needs a deliberately broken push.

1. Push a commit whose worker build fails.
2. Expect `autoUpdate.state` `blocked` with the build error as `reason`, HEAD rolled back to the
   running build, the node still connected, and `.auto-update-failed` naming the commit.
3. Push a fix: the update proceeds and `.auto-update-failed` disappears.

## Status

On main: yes (this landing commit)
All five checks passed as of 2026-12-12 (evidence: the last section of this file). Nothing is waiting on James.

- Checks 1 to 3: live on windows-pc.
- Checks 4 and 5: live on a throwaway supervised worker (PC's Linux space) joined to a test copy of Harness, with a
  throwaway local repository as its upstream. Not the installed Windows worker, and nothing was pushed. Windows-side
  rollback was proven separately by the 2026-10-14 harness on windows-pc (see the plan).
- Related and still open in the register, not part of any check: LT-1091 (a worker once waited 63 hours, cause unknown).

Earlier status summaries are covered by the dated evidence sections below.

## Evidence run — 2026-10-27 Plan Queue worker

**Outcome: all five checks assessed; none fully closed.** This was an observation and isolated
checks run, following the recorded readiness choice. No commit, push, branch change, scheduled-task
change, worker/Chrome restart or deliberately broken live update was performed. Existing worker
activity was preserved. Historical log evidence is explicitly distinguished from observations made
during this run. The document remains under its original name for the coordinator's verifier.

Durable receipts, captured probe inputs and source seal:
[`evidence/2026-10-27-worker-auto-update/`](../../evidence/2026-10-27-worker-auto-update/).
These files are in the queue worktree for coordinator harvest. This owning document was edited
only at its absolute root-checkout path, never copied into the worktree.

### Environment and method

- Built main and production renderer from queue checkout `7c8922a37`; both commands exited 0.
  The renderer emitted its existing initial-bundle budget warning, not a build error.
- Launched the real compiled dev app with `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-d4bee785`
  and `--remote-debugging-port=9767`. A private HTTP server served this worktree's built renderer;
  the test wrapper hid its window. No existing renderer server was reused. The app profile was
  empty and was not paired to the real worker, which remained attached to the installed app.
- First launch failed with Chromium sandbox/GPU initialisation errors. The documented automated
  test flags `--no-sandbox --disable-gpu` allowed a subsequent launch. That fresh-profile attempt
  then hit known LT-710, the main/context-worker migration collision; see below. Reusing that same
  worker-created, now-migrated profile reached the live renderer at **14:21:56.707 UTC**.
- Before any DOM assertion, `Emulation.setFocusEmulationEnabled({enabled:true})` succeeded.
  This Chromium did not expose `Emulation.setPageVisibilityOverride`; its refusal is retained.
  Actual read-back was `document.hidden:false`, `visibilityState:'visible'`, two completed
  animation frames, an `app-root`, the real preload and a successful `listInstances` response
  with an empty list. No forced Angular change detection was used (`dev-result.json`).
- The real Windows worker was read through `list_remote_nodes`, allowlisted file transfer, and
  a read-only remote diagnostic. Windows Browser Gateway health/preflight succeeded; an existing
  shared Jump24 privacy-policy tab was selected and snapshotted successfully. No tab was opened,
  navigated, submitted or reloaded. No local Chrome browser was driven.
- One additional Antigravity diagnostic timed out delivering its initial message. Its error was
  inspected and the instance terminated. A Codex diagnostic then captured raw matching Windows
  log lines and metadata; the result was downloaded successfully. Assertions below use those
  captured lines, not the first diagnostic agent's narrative. Unrelated manifest-discovery
  entries were omitted from the retained receipt. All three diagnostic instances were terminated.

### Check 1 — One-time rollout: partial, idle observation remains open

Current Windows observations at **14:16:12** and **14:25:23 UTC** show a connected worker running
`68a187c3f4a858ee399ab4e56922430a0d1eca46`. Direct Windows reads at **14:24:29 UTC** show checkout
HEAD and `dist/worker-agent/.source-commit` equal that same commit; upstream tracking points at
`d21fdce4bba6200699f55fd339788c2e6d8583f1`. The live relay reports extension **0.2.43**, equal to
that Windows checkout's extension manifest. Local Mac HEAD/manifest were not used as the expected
Windows version.

`worker-agent.log.1:16606` contains the **2026-10-24 09:37:55.643 UTC** startup line
`[WorkerSelfUpdate] Automatic updates are on` with build `68a187c3`. The current live heartbeat
reports `waiting_for_idle`, targeting `d21fdce4`, with active instances present, not `disabled`.
Thus the new updater and matching extension are already deployed; repeating the one-time restart
would add disruption without testing the remaining condition. Four later `updates are off`
entries in the shared worker log are not attributed to this running process; the live heartbeat
is the evidence for its enabled state.

**Still open:** this run did not observe the requested literal `idle` state or perform the
one-time Chrome/worker restart. An agent can re-read the state after actual work has ended;
this is a workload prerequisite, not an action requiring James. No restart approval is inferred.
Sources: `windows-receipt.json`, `live-observation.json`, `final-live-observation.json`.

### Check 2 — Old launcher retirement: partial, deployment remains open

Direct captured launcher lines show executable **line 37: `git pull --ff-only`**, followed by its
error handling at line 38. The optional retirement has **not** been completed. The scheduled task
is `Running`, with next run **2026-10-27 14:25:18 UTC**. The last ten reflog entries show worker
`merge <commit>: Fast-forward` transitions after 14 October, but this does not prove that the old
launcher can no longer pull; the executable line remains present.

**Still open:** authorise a maintenance window to stop the real scheduled task/worker and deploy
the launcher with the exact user/root arguments above, then read back the deployed file and task.
That changes the real keep-alive system and interrupts current work, outside this observation run.
Whether this particular task replacement needs elevation was not tested, so it is not asserted as
a diagnosed permission failure. Once maintenance is authorised, routine installation and read-back
are agent work; only an actual elevation/identity prompt would require a human step.
Source: `windows-receipt.json` (`launcherGitPullLines`, `scheduledTask`, `git`).

### Check 3 — Ordinary commit applied end to end: historical core path proven, partial overall

Raw Windows log excerpts collected this run demonstrate a real prior transition:

| UTC time, 2026-10-22 | Source | Observation |
| --- | --- | --- |
| 23:48:02.079 | `worker-agent.log.1:13739` | Updating `86970a6b` → `68a187c3` |
| 23:48:10.694 | `worker-agent.log.1:13740` | New bundle in place, `68a187c3` |
| 23:48:10.695 | `worker-agent.log.1:13741` | Restarting onto the new bundle |
| 23:48:10.743 | `worker-supervisor.log:167` | Child exited to load an update; supervisor restarting |
| 23:48:24.207 | `worker-agent.log.1:13755` | Automatic updates on, build `68a187c3` |

The raw reflog corroborates that fast-forward, and the current live build still names that target.
Other captured transitions on 15–21 October show the same update/restart path. A live shared-tab
Browser Gateway snapshot succeeded during this run without restarting Chrome or the worker.

The isolated production updater additionally performed real esbuild builds, Node `--self-check`,
bundle replacement and stamp/previous-stamp writes. Its git responses, clock and restart callback
were injected; it made **no real git mutation and no actual worker restart**. This is support for
the mechanism, not evidence of a pushed commit.

**Still open:** no new update completed during the observation window; `d21fdce4` was still
waiting for idle. The historical update lacks a captured coordinator disconnect-grace line and
correlated extension reload/native-host process start times. Current version/contact timestamps
alone do not prove those transitions. Observe the next natural update after work ends, capture
those timestamps/logs and then repeat the browser command. This can be agent work without a new
push; an artificial push or forced restart needs separate authority.
Sources: `windows-receipt.json`, `isolated-runtime-result.json`, `live-observation.json`.

### Check 4 — Busy worker defers: live deferral proven, completion after idle remains open

The two live samples show `waiting_for_idle` for the same newer target while active instance
counts are nonzero and the running build remains unchanged. The observer's diagnostic tasks also
count as activity, so this is not claimed as a controlled no-observer idle experiment.

The isolated updater used the real `WorkerActivity`, production `WorkerSelfUpdater`, real
filesystem and build/self-check commands. With an injected clock, it stayed waiting while busy
and at **179,999 ms** quiet, with no build/stamp change/restart. At **180,000 ms** quiet it built,
self-checked, swapped and requested restart exactly once. The unchanged focused tests cover busy
work arriving before restart and short activity between samples.

**Still open:** observe the real PC complete its pending update after its actual sessions and
browser work finish plus three quiet minutes. No long-running production task or pushed commit
was created solely for this test, and other users' sessions were not stopped. Waiting for the
real workload is a technical prerequisite; it does not need a new human fact or approval.
Sources: the two live observation receipts, `isolated-runtime-result.json`, focused test results.

### Check 5 — Broken commit safety: isolated pass, destructive live scenario skipped/open

The isolated probe ran a genuinely failing Node build fixture (exit 1), then observed `blocked`,
the injected checkout HEAD rolled back, the live bundle/stamp preserved, no restart, and a real
`.auto-update-failed` file naming the failed target. A repeat check did not rebuild it. A different
fixed target performed the real production build/self-check/swap and removed the failure marker.
`restorePreviousWorkerBundle` then restored the previous real bundle/stamp and recorded the
startup-failed target. The focused supervisor tests also passed.

Important limit: the failed-build command uses a deliberately invalid disposable JS file;
git, time and restart are injected. This is not a broken pushed repository commit, a Windows
filesystem swap or proof of continued live-node connectivity through a failed update. A complete,
non-truncated hidden-file directory listing at **14:25 UTC** contains no current
`.auto-update-failed`; that establishes present absence only, not historical failure recovery.

**Still open / skipped as the check permits:** the production broken-commit push and later fixed
push. The task explicitly forbids committing, switching/creating branches and pushing, and the
real PC has ongoing work. Only new authority for an isolated worker/branch campaign could permit
that destructive external experiment. No such permission was inferred from readiness.
Sources: `isolated-runtime-result.json`, `worker-directory-list.json`, focused test results.

### Reproduced defect, verification and remaining work

- **Known LT-710 reproduced**, not an updater regression: fresh-profile migrations collided at
  `Work controls`. The register in this worktree records this campaign's evidence under the
  existing identifier. Matching implementation status already exists in the root checkout's
  active remediation follow-up; the housekeeping queue worker owns its fix. No completed July
  plan was edited and no competing database fix was attempted. The next launch used only this
  run's own profile and reached the renderer; it does not prove first startup is repaired.
- Main build, production renderer build, `npx tsc --noEmit`, `npm run typecheck:spec`, four updater/
  activity/supervisor suites and two extension/native-host suites all exited 0. The six focused
  files passed **257 tests**, with no changed test expectations. Exact logs/results are retained.
- No production source or existing tests changed. The full suite and lint were not rerun for
  this evidence/register-only change; this run makes no whole-repository green claim. The queue
  coordinator's independent verifier remains responsible for accepting the evidence.
- The historical backlog explicitly says not to add current status; this owning document holds
  the new status instead, resolving the runbook's older rollup instruction.
- The dev app and private HTTP server stopped in this first run (`dev-exit.json` and
  `dev-cleanup.txt` in its evidence directory). Its source hashes are in `source-check-seal.json`.
  **Correction recorded on verification retry:** runtime cleanup was only completed and checked
  in the resumed run, whose [cleanup receipt](../../evidence/2026-10-27-worker-auto-update-resume/cleanup-receipt.json)
  and [seal](../../evidence/2026-10-27-worker-auto-update-resume/seal.json) live in the separate
  `-resume` directory; neither file exists in the first run's directory. Shared
  dependency/cache targets were preserved. No automation, provider session in the dev app, browser
  tab or production setting was created/changed.

**Coverage checklist:** 1 partial; 2 partial/maintenance authority; 3 historical core-path evidence
plus current partial; 4 partial/live busy and isolated quiet-period evidence; 5 isolated pass,
destructive live test skipped/open. **Open: 5 · Fully closed: 0.** No unchecked condition was
silently converted into a pass; no immediate action is requested from James in this observation run.

## Evidence run — 2026-10-27 resumed observation

**All five checks reassessed; all five remain open.** Continued from committed checkpoint
`2b060ca49` on the existing queue branch, rather than repeating the rollout. The recorded choice
remains observation plus isolated checks. No commit, push, branch/worktree creation, launcher/task
change, production setting change or worker/Chrome restart was performed.

New durable evidence is in
[`evidence/2026-10-27-worker-auto-update-resume/`](../../evidence/2026-10-27-worker-auto-update-resume/)
in the queue worktree for coordinator harvest. `report.json` maps each check; command receipts,
captured inputs, raw Windows excerpts, `seal.json` and `cleanup-receipt.json` accompany it.
This document was edited only at its supplied absolute root-checkout path. The coordinator owns
independent verification and any completion rename; none is requested by this evidence run.

### Live observations and remaining conditions

| Check | New dated evidence | Actual status and exact remaining action |
| --- | --- | --- |
| 1. One-time rollout | At **15:33:52 UTC**, the worker was connected, running `68a187c3`, with six active instances and `waiting_for_idle` for `d21fdce4`. Direct Windows capture at **15:35:29 UTC** again matched checkout HEAD, bundle stamp and running build; manifest and live extension both reported `0.2.43`. The captured startup line still shows automatic updates enabled on 24 October. | **Partial.** Deployment is already present; repeating the initial restarts adds disruption. The literal live `idle` observation remains untested until actual work finishes. This is an agent-observable workload prerequisite, not a new human fact. |
| 2. Retire blind pull | The Windows receipt again captures executable launcher **line 37 `git pull --ff-only`**. The scheduled task is `Running`, next run **15:40:18 UTC**. | **Open, optional maintenance.** Stopping the real keep-alive task/worker and replacing the launcher is outside the recorded observation choice. A maintenance decision is needed before that interruption. No elevation failure was observed or inferred. |
| 3. Ordinary update end to end | Raw Windows lines again corroborate the **22 October** build/swap/restart and supervisor restart sequence. A fresh Browser Gateway preflight, selection and snapshot of the existing Windows Jump24 privacy-policy tab succeeded. At **15:37:33 UTC**, the connected worker still ran `68a187c3`, but its pending target had advanced naturally to `ef10afff`, with seven active instances. | **Partial.** No new update completed during this run. Observe the next natural build/swap/restart, capture the coordinator grace/re-registration event and any applicable extension/native-host transition, then repeat the browser command. The current coordinator log search returned no matching grace event; that limited search is not proof that none occurred historically. No artificial push or forced restart is authorised. |
| 4. Busy deferral | Both live samples show connected, busy, unchanged running build and `waiting_for_idle`; the target advanced while the build stayed unchanged. The isolated production updater again waited at **179,999 ms**, then built/self-checked/swapped and requested restart at **180,000 ms**. | **Partial live; isolated pass.** Completion after the real PC becomes quiet remains unobserved. Our diagnostic/browser activity also counts as work, so this was not a controlled idle experiment. No unrelated sessions were stopped. |
| 5. Broken commit | Isolated execution again produced a real failing Node build, `blocked`, checkout rollback through the injected git layer, preserved live bundle/stamp, failure marker, suppressed retry, successful fixed target and previous-bundle restore. Direct Windows capture reports no current `.auto-update-failed`. | **Isolated pass; live destructive scenario skipped/open as permitted.** Git responses, clock and restart callback were injected; builds, self-checks and filesystem operations were real. This does not prove Windows connectivity through a broken pushed commit. A scratch-branch destructive external campaign needs new authority and is excluded by the current no-commit/no-push instructions. |

Sources: `live-observation.json`, `final-live-observation.json`, `windows-receipt.json`,
`browser-preflight.json`, `browser-selection.json`, `browser-snapshot.json`,
`coordinator-grace.json`, and `isolated-runtime-result.json` in the new evidence directory.
The read-only Windows diagnostic finished and its sole remote instance was terminated; its raw
download was inspected rather than accepting the diagnostic agent's narrative.

### Dev app, verification and cleanup

- Rebuilt main and production renderer from this worktree and launched its compiled dev app with
  `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-d4bee785` and debug port **9767**, serving this build's
  renderer privately. Reused only this same task's previously migrated profile. No new
  first-start claim is made for LT-710, and no new product defect was reproduced.
- Before DOM assertions, focus emulation succeeded. Visibility override remains unsupported;
  actual read-back was `hidden:false`, `visible`, two completed animation frames, real app root,
  preload API and successful empty `listInstances`. Dev app result: **15:36:47 UTC**, exit 0.
- Main build, renderer build, focused updater/activity/supervisor suites, `tsc --noEmit` and the
  heap-ceiling `npm run typecheck:spec` all exited **0**. The original tests were unchanged.
  Full suite, lint, size/hint gates and the extension suites were not rerun: there are no
  production-source or existing-test changes in this continuation. No whole-repository green
  claim is made. The renderer's existing bundle-budget warning is retained in its build log.
- The first background invocation failed before starting because that tool began in a different
  directory. The corrected absolute-path invocation ran every command above; `setup-receipt.json`
  distinguishes that harness error from application results.
- On resume, this task's profile, compiled output, fixture and dependency-link tree still existed,
  despite the preceding section's cleanup statement. This continuation records actual cleanup
  in `cleanup-receipt.json` and seals retained evidence. Shared dependency/cache targets are
  preserved; only task-owned local links/output/profile/fixtures are removed. No browser binary
  was installed. The small remote diagnostic JSON receipt is retained; no remote runtime was
  created. The app was shut down and its owned process group/debug listener checked before removal.
- The backlog's current header says **not** to add current status there, contrary to the older
  runbook rollup instruction; status therefore stays in this owning document. The prior LT-710
  register evidence remains unchanged, with its existing remediation owner.

**Coverage checklist:** check 1 assessed/partial; check 2 assessed/open maintenance; check 3
assessed/partial historical plus current observation; check 4 assessed/live partial and isolated
pass; check 5 assessed/isolated pass and live destructive test skipped. **Assessed: 5 of 5.
Fully closed: 0 of 5.** Remaining live conditions are explicit above; this observation run does
not request an immediate action from James or convert untested conditions into passes.

## Evidence run — 2026-10-27 verification retry

**Two review findings corrected; the missing live coverage finding remains unresolved.**
All five checks have fresh evidence or an explicit authorised skip, but **none of the five is
fully passed**. This document must stay open. The recorded observation choice and the current
no-commit, no-push, no-branch-change rules remain in force; a verifier's request for passing
coverage does not authorise interrupting other sessions or publishing a broken commit.

Evidence: [round-two receipts](../../evidence/2026-10-27-worker-auto-update-round2/), retained in
the assigned queue worktree. The root-checkout document was edited in place, never copied.
Continuation began at `3c903a24a`, with a clean worktree. The diff against `main` contained the
existing evidence and LT-710 register reproduction, with no updater implementation changes.
An older tracked snapshot of this document already exists in the queue checkout (from an earlier
checkpoint). Its contents remain identical to that checkout's HEAD. It was neither copied nor
edited in this retry; the supplied absolute root path remains the only evidence-document owner.

### Review finding dispositions

1. **Missing live passes: unresolved, closure blocked.** Fresh heartbeat observations and the
   Windows diagnostic still show the original running build and seven retained worker sessions.
   The updater remains `waiting_for_idle`. Isolated test success is not a live pass. The exact
   remaining conditions for all five checks are below. No acceptance criterion was removed.
2. **Incorrect receipt references: corrected.** The first evidence section now names its actual
   `dev-exit.json`, `dev-cleanup.txt` and `source-check-seal.json`. It links explicitly to the
   separate resumed run's existing cleanup receipt and seal, and records the original cleanup
   claim's correction. No receipt was fabricated or copied backwards into the first directory.
3. **Stale status date: corrected.** The status header now dates this retry. Its counts remain
   `Open: 5 · Closed: 0 · Failed: 0`, because missing coverage is not a reproduced product failure
   and no live check acquired a complete pass.

### Per-check evidence and residual

| Check | Fresh evidence | Status and exact remaining condition |
| --- | --- | --- |
| 1. Rollout | Windows read commands at **15:46:25 UTC** show checkout HEAD and bundle stamp both `68a187c3f4a858ee399ab4e56922430a0d1eca46`; upstream is `ef10afff5943421098f5df6dc33edcffb53f84eb`. Windows manifest and live relay both report `0.2.43`. Live samples at **15:45:38**, **15:50:18** and **15:52:49 UTC** remain connected on that running build with seven sessions and `waiting_for_idle`. | **Partial/open.** No literal live `idle` state was observed. Wait for the existing sessions to be released naturally and the pending update to settle, then capture `idle` and matching build/manifest. Do not repeat the rollout restarts merely to change this state. This is an agent-observable runtime prerequisite, not a missing human fact. |
| 2. Blind pull | Complete raw Windows command result, message **7**, again shows launcher **line 37 `git pull --ff-only`**. The task was `Running`, last run **15:45:19**, next run **15:50:18 UTC**. | **Open; optional maintenance not performed.** The deployed launcher still fails this criterion. Disabling/stopping the shared task and running the replacement installer requires authority for that maintenance interruption beyond observation. No elevation denial was observed; the old document's claim that only a human can run PowerShell was not assumed. |
| 3. Ordinary update | A Windows Browser Gateway preflight at **15:47:50 UTC**, selection and snapshot succeeded on the existing Jump24 privacy-policy tab, without worker/Chrome restart. All heartbeat samples retain the old build. Searching all five currently retained coordinator logs found a real Windows reconnect-grace event at **04:46:29.937 UTC** in `app.log.4:52649`. The complete supervisor excerpt still ends with the **22 October 23:48:10.743 UTC** update restart. | **Partial/open.** The grace event predates this run and is not correlated with a new update; the browser read preceded any new update. Still require one natural update's build/swap/restart, matching coordinator grace/re-registration, new running build, any applicable extension reload/native-host transition, and a subsequent successful browser command. No artificial push was made. |
| 4. Busy deferral | The same pending target and unchanged running build persist across the three connected samples. After the sole diagnostic instance was terminated, seven other sessions remained. The isolated production updater again waited at **179,999 ms**, then built/self-checked/swapped and requested restart at **180,000 ms**. | **Live deferral observed; completion open.** This is not a controlled live busy-to-idle experiment. Need the real sessions to be released and a natural update after the quiet period. None of the seven sessions was stopped. The count proves retained sessions, not that each was executing at the sample instant. |
| 5. Broken commit | Direct Windows read reports no current `.auto-update-failed`. The rerun isolated probe again exercised a real failing Node build, real marker/bundle/stamp operations, preserved running bundle, injected checkout rollback, suppressed same-target retry, fixed-target build/self-check/swap and previous-bundle restore. | **Isolated pass; live scenario skipped/open as check 5 permits.** Git responses, clock and restart callback remain injected. No broken commit was pushed and no live node was observed through that failure. The remaining scratch-branch/pushed-fix campaign requires new authority to create/switch branches and publish deliberately broken code, expressly excluded by this task. |

Sources: `live-observation.json`, `post-diagnostic-observation.json`,
`final-live-observation.json`, `windows-receipt.json`, `remote-command-output.json`,
`browser-preflight.json`, `browser-selection.json`, `browser-snapshot.json`,
`coordinator-grace.json`, `isolated-runtime-result.json` and `command-receipts.jsonl`.

The remote output's original message 5 was truncated after metadata. `windows-receipt.json`
extracts only its complete initial fields and message 7's complete launcher/supervisor result;
it makes no fresh full-updater-log claim. The agent did not write its optional remote JSON file:
download returned `file_not_found`. That absent file is not evidence. Retained raw execution
messages, including the truncation, are the source; no remote runtime was created. The sole
diagnostic instance was terminated, with its receipt recorded. Browser work stayed on Windows.

### Dev app and verification

- Rebuilt main and the production renderer in this worktree, then launched the actual dev app
  using `/tmp/aio-lt-queue-d4bee785` and remote-debugging port **9767**. A private server served
  this build's renderer, and the automated wrapper hid the window. No installed app was driven.
- At **15:49:58.813 UTC**, after focus emulation and before DOM assertions, read-back showed
  `hidden:false`, `visible`, two animation frames, `app-root`, a preload API function and a
  successful empty `listInstances` response. Visibility override was unsupported; that refusal
  is retained rather than described as a successful command. The app exited 0 at **15:49:59**.
- Main build, renderer build, dev smoke, isolated updater probe, four focused test files,
  `tsc --noEmit` and heap-ceiling `npm run typecheck:spec` all exited **0**. Full logs and quiet
  runner raw results are retained. The existing renderer bundle-budget warning remains.
- No production source or existing tests changed; all eight source hashes match the resumed
  run. No full-suite/lint/size/UI-hint/extension-suite rerun or whole-repository green claim is
  made for these evidence corrections. Shared-host load was over 40; no full suite or stress
  workload was added. No new product defect was reproduced; LT-710's prior evidence is preserved.
- Runtime removal and final process/port checks are recorded in `cleanup-receipt.json`;
  `seal.json` hashes the retained receipts and this root-owned document. Only task-created
  dependency links, build/cache output, profile and scratch fixtures are removed. Existing shared
  dependencies remain. No automation, production setting, branch, worktree, commit or stash was
  created or changed. No document was renamed.
- A broad process listing during final validation was denied with `PermissionError: [Errno 1]
  Operation not permitted: 'ps'`. Direct owned-app PID/process-group checks and the debug-port
  check succeeded and show shutdown. No broad all-process-clean claim is made.

**Checklist:** 1 assessed/partial; 2 assessed/open optional maintenance; 3 assessed/partial;
4 assessed/live deferral plus isolated pass; 5 assessed/isolated pass, live scenario skipped.
**Assessed: 5 of 5. Fully passed: 0 of 5. Review findings corrected: 2 of 3.** Finding 1 remains
open for the live conditions above. This is an incomplete live-test report, not a completion
claim or a request for the coordinator to rename the document.

## Evidence run — 2026-10-27 final queue retry

**Outcome: all five checks reassessed; fully passed: 0 of 5. Closure remains blocked.**
This retry addresses the seven round-two findings within the recorded observation/isolated-check
scope. It cannot manufacture a live pass by stopping other sessions, replacing their launcher or
publishing broken code. The original five checks and their acceptance criteria remain in force.

Evidence is in [round-three receipts](../../evidence/2026-10-27-worker-auto-update-round3/) in the
assigned queue worktree. Work continued from `79a3f08a5`, against `main` at `60e17b9b6`. The diff
against that base contains evidence and the existing LT-710 reproduction, with no production
source, existing-test, dependency or configuration changes. This root-checkout document is the
only edited copy; its tracked worktree snapshot remains byte-for-byte equal to worktree HEAD.

### Method and corrections

- The first remote diagnostic correctly read identity, checkout, stamp, manifest and task data,
  but incorrectly looked for the deployed launcher/logs inside the checkout. Its empty matches
  are diagnostic errors, not absence evidence. A second read used the exact absolute Windows
  paths and returned complete raw command results. Both owned diagnostic instances were
  explicitly terminated; no other instance was terminated or swept.
- The corrected capture at **16:05:19 UTC** still shows executable launcher **line 37
  `git pull --ff-only`**. The first capture at **16:03:26 UTC** shows account `9950X3D\shutu`,
  **not elevated**, and a running task under `shutu` with `RunLevel: Limited` and populated
  next run **16:05:18 UTC**. These observations do not test replacement permissions. The
  check-2 procedure above now removes the unsupported assertion that PowerShell/elevation is
  inherently a human-only step. No installer attempt or permission denial is claimed.
- At **16:06:30 UTC**, Windows Browser Gateway preflight/selection and a read of the already
  shared Jump24 privacy-policy tab succeeded. No new tab, navigation, reload or restart was
  performed. This is a before-update connectivity check, not the required after-update proof.
  Retained preflight evidence omits unrelated target inventories.
- Passive observation began at **16:06:46 UTC**, after those diagnostics and browser reads.
  It uses only coordinator-side `list_remote_nodes` reads: `orchestrator-tools-step.ts:199`
  calls `RemoteNodeRosterService.list()` (`remote-node-roster-service.ts:37`), which reads
  registry memory (`worker-node-registry.ts:60`). These observations send no worker request
  and therefore do not reset its quiet period. Other users' activity is not controlled.
- The current busy probe counts retained instances, not just currently executing turns:
  `worker-agent.ts:115` → `local-instance-manager.ts:207` → `worker-activity.ts:75` →
  `worker-self-update-wiring.ts:54` → `worker-self-update.ts:224`. A positive heartbeat count
  does not establish that every retained session is executing. It does explain why simply
  waiting between diagnostic requests is insufficient while those sessions remain retained.

### As-built verification

- Rebuilt main and production renderer, then launched this worktree's compiled dev app with
  `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-d4bee785` and debug port **9767**. At
  **16:04:39.491 UTC**, focus emulation preceded DOM assertions: `hidden:false`, `visible`,
  two animation frames, `app-root`, the real preload and successful empty `listInstances`.
  Visibility override was unsupported and its actual refusal is retained. The app exited 0
  at **16:04:39.880 UTC**; later direct PID/process-group and debug-port checks confirm shutdown.
- Main build, renderer build, dev-app check, isolated updater probe, four focused suites,
  normal typecheck and heap-ceiling spec typecheck all exited **0**. Raw results and command
  receipts are retained. No test expectation changed. All eight source hashes compared with
  the prior retry remain unchanged. No new product defect was reproduced or register item added.
- The isolated probe again passed busy/quiet timing, actual build/self-check/bundle operations,
  failed build/rollback marker, suppressed retry, fixed target and startup restore. **Git,
  clock and restart callback are injected.** It is not a live Windows update, pushed broken
  commit or observation of node connectivity through failure.
- Full suite, lint, size/UI-hint gates and extension/native-host suites were not rerun for this
  evidence-only retry. Shared-host load was above the runbook threshold; no whole-repository
  green claim is made. Coordinator verification and any completion rename remain outstanding.

### Final observations and per-check status

The passive window ran **16:06:46.358–16:17:51.719 UTC**
(**665.361 seconds**, 15 samples). Every sample was connected, running
`68a187c3`, and `waiting_for_idle` for `ef10afff`. Retained sessions changed naturally from
**8 to 6**, never reaching zero. The updater's own
`lastCheckedAt` advanced during the window. No worker or browser command from this run occurred
inside it; it is therefore a genuine passive retry, but **not evidence that the PC became quiet**.
Current coordinator-log recheck found no run-window matching reconnect-grace event; the retained
04:46 event remains historical and uncorrelated. See `live-observations.json`,
`observation-method.json`, `final-live-observation.json` and `coordinator-grace.json`.

| Check | Actual result | Remaining action and boundary |
| --- | --- | --- |
| 1. Rollout | **Partial/open.** At 16:03:26 UTC, Windows HEAD, bundle stamp and live build agree; manifest and extension are 0.2.43. All passive samples still wait, with no literal `idle`. | Re-read after the retained sessions release naturally and the pending update settles. This is agent-observable, not a missing human fact. No repeated rollout restart was performed. |
| 2. Launcher | **Open.** Executable blind pull remains; no installer was run. | Separate authority is needed for the shared-worker/task maintenance interruption. Current non-elevated identity and task settings do not establish replacement permission denial. The unsupported human-only assertion is corrected, not replaced by an invented denial. |
| 3. End-to-end update | **Partial/open.** The shared-tab read succeeded before observation; no new build completed. | Still need the same update's build/swap/restart, matching coordinator grace, applicable extension/native-host transition and a subsequent browser command. No historical event or pre-update read counts as this pass. |
| 4. Busy then quiet | **Partial/open.** Deferral persisted while retained sessions remained; isolated timing passed. | Need actual session release, the real quiet period and the update completing. Passive observation avoids our own earlier activity, but does not control other users. The injected-clock probe does not satisfy this live condition. |
| 5. Broken commit | **Isolated pass; live skipped/open as expressly permitted.** No broken push or live failure/recovery occurred. | A separately authorised scratch-branch destructive campaign would be needed. This task explicitly forbids the required commit/push/branch actions. The recorded readiness answer does not grant them. |

### Review finding dispositions and cleanup

- **Findings 1, 2, 4 and 5 remain unresolved:** no missing live evidence was converted into a pass.
- **Finding 3 is partly addressed:** corrected the unsupported human/elevation assertion and
  captured current identity/task facts. Its deployed-launcher requirement is still unmet.
- **Finding 6:** retained the check's explicit skip option under the current no-commit/no-push/
  no-branch rules; isolated success remains labelled isolated. The live scenario is not passed.
- **Finding 7:** performed the bounded passive retry above. Sessions decreased naturally but
  never released completely. The workload prerequisite persists; it was not assigned to James.
- The app is stopped. `report.json`, `seal.json`, command/raw execution receipts and the owning
  document are written before removing this run's runtime. `cleanup-receipt.json` records the
  actual owned-path removals and final PID/group/port checks. Only the worktree dependency link
  is removed; shared dependency/cache targets and pre-existing directories are preserved.
  The first directory-removal attempt exited 1 with `ENOTEMPTY`; direct inspection found only
  `dist/.DS_Store` remaining. The targeted cleanup retry and final absence checks are recorded,
  without attributing the file writer or treating the initial failure as success.
- No new defect was reproduced, so no new register entry or completed remediation-plan edit was
  made. The historical backlog explicitly prohibits new status entries; this owning document
  remains the current record. No document was renamed, staged or committed.

**Checklist:** 1 partial; 2 open maintenance; 3 partial; 4 partial; 5 isolated pass/live skipped.
**Assessed: 5 of 5. Fully passed: 0 of 5.** The missing live coverage is still unresolved;
this is an incomplete report for the coordinator's verifier, not a request to close the document.

## Evidence run — 2026-11-07 resumed observation

The worker has now run the update path naturally, and the PC was idle at one reading. This run
read the live state, confirmed it directly on the PC, and recorded what the logs show. It did not
push, restart, change the launcher or task, or create a broken commit. Receipts are in
[`evidence/2026-11-07-worker-auto-update/`](../../evidence/2026-11-07-worker-auto-update/)
in the queue worktree, with the summary in `receipts.md`. This file was edited only at its
root-checkout path.

No dev app was launched. None of the checks needs the renderer, so there was no focus-emulation
step and no dev-app cleanup. The one Windows diagnostic that first ran on the Codex provider
stopped at its usage limit before running any command. It was terminated, and a Claude-provider
diagnostic was run instead. Each diagnostic instance was terminated afterwards.

### What changed since 2026-10-27

- windows-pc now runs build `4ff3d6dc`, which equals checkout HEAD, the upstream branch and the
  bundle stamp, confirmed by direct Windows read. The extension manifest is 0.2.50, and the live
  relay also reports 0.2.50.
- At 12:19:30 UTC the updater moved the worker from `bdf416f2` to `4ff3d6dc`. The bundle was
  swapped at 12:20:05, and the worker reported "Automatic updates are on" at 12:20:35.
- Before that, a natural update ran from `4840dc9e` to `bdf416f2` at 09:15, with a supervisor
  restart at 09:15:49.

### Per-check status

| Check | Result this run | Status and remaining action |
| --- | --- | --- |
| 1. Rollout | Live node read at about 17:33 UTC showed `autoUpdate.state` **idle** (the literal state never seen before), buildCommit `4ff3d6dc`, activeInstances 0. Direct read: HEAD = upstream = stamp = `4ff3d6dc`. Manifest 0.2.50 = relay 0.2.50. Log line "Automatic updates are on" present at 12:20:35 for `4ff3d6dc`. | **Passed on acceptance criteria (step 3 and Expected).** The manual restarts in steps 1 and 2 were not repeated by this run; the acceptance criteria do not depend on them, and the rollout is already in place. The verifier should confirm this reading. |
| 2. Blind pull retired | Launcher line 37 is still `git pull --ff-only`. The task is `Running`, next run 17:35:18 UTC. The reflog still records `pull --ff-only` entries (`bdf416f2`, `f15d20a2`, `73ff52be`, `f750e1c6`), so the old launcher is still pulling code alongside the updater. The repo template (`scripts/windows/start-worker-autoupdate.template.bat`) has no `git pull`. | **Open. Needs James.** Replacing the launcher means disabling and stopping the live keep-alive task and its worker. The recorded readiness choice covers observation and isolated checks only, so this needs James to approve a maintenance window. After approval the agent can run the installer and read the deployed file back. The task's elevation status was not tested. Its current identity is `shutu`, not elevated, with RunLevel Limited. |
| 3. Ordinary commit applied end to end | **The core path was observed live, on a natural update, with no artificial push.** Sequence: updater `bdf416f2`→`4ff3d6dc` at 12:19:30; bundle swap at 12:20:05; supervisor "Worker child exited to load an update" at 12:20:05; coordinator WebSocket closed at 12:20:04.9 with reason "Worker shutting down", activeInstances 0, inFlightWork 0; node disconnected and deregistered at 12:20:34; re-registered at 12:20:35 as "Worker process restarted"; 11 browser attachments restored. A fresh Browser Gateway list and snapshot on windows-pc after the restart succeeded (LT fixture tab). Coordinator log also shows 830 successful browser command results after the restart. | **Partial. Two open items.** (a) The expected line "Node re-registered within disconnect grace" did **not** appear. The grace window is 30 s (`connection-disconnect-lifecycle.ts:26`). The worker took about 31 s from socket close to re-registration, so the grace timer had expired by about 1 s and the node came back as a new process. Nothing was lost, because the updater restarts only when no work is active. The verifier or James needs to decide whether the check's expected line is wrong or the 30 s window should be longer. I have not filed this as a defect, because no harm was observed. (b) The extension clause does not apply: `bdf416f2..4ff3d6dc` changed nothing under `resources/browser-extension`. Whether a native-host file changed was not isolated. |
| 4. Busy deferral | Coordinator records show the last work sent to windows-pc finished 245 s before the update began, which fits the three-minute quiet rule. Shutdown happened with zero active instances and zero in-flight work. The worker's own `waiting_for_idle` transitions before 12:19:30 were not logged, so the wait is not directly observed for this update. | **Partial.** The completed-after-idle sequence is consistent with the check but not proven for this update. Closing it needs a live `waiting_for_idle` sample during a real pending update. None is pending now, because HEAD already equals the running build. Earlier live samples on 10-27 showed `waiting_for_idle` with a busy worker. |
| 5. Broken commit | No change this run. No `.auto-update-failed` marker is present (checked on the PC). The isolated probe is unchanged from 10-27 (see the earlier sections). | **Isolated pass. Live destructive scenario not run. Needs James.** The live test needs a deliberately broken commit pushed to the branch the PC tracks, and this task forbids pushing, branch changes and commits. James needs to decide whether that scratch-branch test may run. |

### Remaining actions

- **James:** approve (or decline) a maintenance window for Check 2, which stops the keep-alive task
  and the worker, then re-deploys the launcher. Also decide whether Check 5's destructive scratch-branch
  test may run. For Check 3, decide whether the expected coordinator line or the 30 s grace window
  should change.
- **Agent, once a natural update next lands:** capture the waiting_for_idle transition (Check 4),
  and the coordinator grace line if it fires (Check 3). Those steps need no new authority.

### Evidence and verification

- Live node read and direct Windows read recorded in `live-node-reading-1.json` and `receipts.md`.
- No production source, tests or launcher files were changed in this run. The worktree diff holds
  only evidence files.
- No gates were run. This run changed no code, so there was nothing new to typecheck or test.
- No defect was reproduced, so no register entry was added.

**Checklist:** 1 passed on acceptance criteria; 2 open, needs James (maintenance window); 3 partial
(core path observed live; grace-window expectation mismatch open); 4 partial; 5 isolated pass, live
open, needs James. **Assessed: 5 of 5. Passed: 1 of 5.**
## Evidence run — 2026-11-11 resumed observation

windows-pc has updated itself four more times since 7 November, and the grace line the 7 November run could not find now
appears. This run read the live state of both worker nodes, read the Windows and ct-test-mac logs directly, and filed one new
defect (LT-1091, ct-test-mac never applies its pending update). It did not push, restart, change the launcher or task, or create
a broken commit. Receipts and raw excerpts: [`evidence/2026-11-11-worker-auto-update/receipts.md`](../../evidence/2026-11-11-worker-auto-update/receipts.md)
in the queue worktree. This file was edited only at its root-checkout path. Times are UTC.

No dev app was launched, for the reason recorded on 7 November: none of these checks touches the renderer, so there was no
focus-emulation step and no dev-app cleanup. Windows reads used two read-only Codex diagnostics (the Claude provider is refused on
that node, because the `claudecomtech-7e12` account is not signed in there); both instances were terminated. ct-test-mac was read over
SSH. One Browser Gateway `list_targets` (with refresh) ran on windows-pc only.

### What changed since 2026-11-07

- windows-pc runs `2924bfba`, equal to checkout HEAD, upstream and the bundle stamp (direct read 07:23:23). Extension manifest 0.2.51, relay 0.2.51.
- Natural updates, all `merge --ff-only` in the reflog (no `pull --ff-only` since `bdf416f2` on 7 November 09:15): `e6fc6f10` 8 Nov 00:29,
  `74a28901` 08:47, `e017aa7a` 14:41, `d5a1195d` 20:58, `a9de0f2c` 9 Nov 00:18, `50b2a428` 10 Nov 00:12, `1e25ac28` 10 Nov 18:52, `2924bfba` 10 Nov 20:11.
- A second node now exists: `ct-test-mac` (a Mac) runs the same updater.

### Per-check status

| Check | Result this run | Status and remaining action |
| --- | --- | --- |
| 1. Rollout | Live read 07:20 and 07:29: `autoUpdate.state` **idle**, `buildCommit` `2924bfba`, 0 instances. Direct read: HEAD = upstream = stamp = `2924bfba`; manifest 0.2.51 = relay 0.2.51. Log `worker-agent.log:6597` `Automatic updates are on` at 20:12:17.730 for `2924bfba`. | **Passed on acceptance criteria**, as on 7 November. The manual restarts in steps 1 and 2 were not repeated; the rollout is in place and the criteria do not depend on them. The verifier should confirm this reading. |
| 2. Blind pull retired | Launcher line 37 is still `git pull --ff-only`. Task `Running`, next run 07:25:18. Template `scripts/windows/start-worker-autoupdate.template.bat` has no executable pull. The reflog shows nine consecutive updater merges and no launcher pull since 7 November 09:15. The installer refuses to run while the keep-alive task is running or enabled (`install-worker-launcher.ps1:330-345`), even for a scratch install root, so it cannot be exercised in isolation either. | **Open. Needs James (maintenance window).** Stopping the keep-alive task stops the worker and any session on it (windows-pc had 2 live sessions at 07:27, 0 at 07:29), which the recorded readiness choice does not cover. Once approved, run the installer command in step 2 and read the deployed file and task back; elevation was not tested. The old launcher cannot pull while the task keeps running (the task ignores repeat starts), so it only matters at a worker restart. |
| 3. Ordinary commit applied end to end | **Full expected chain, twice, on natural updates.** 10 Nov 00:12 (`a9de0f2c`→`50b2a428`): worker `Updating worker` 00:12:33.084, `New bundle in place` 00:12:42.234, `Restarting onto the new bundle` 00:12:42.235; supervisor `Worker child exited to load an update` 00:12:42.267; coordinator `Node re-registered within disconnect grace` **00:12:57.907**; `Automatic updates are on` for `50b2a428` 00:12:57.928. 10 Nov 18:52 (`50b2a428`→`1e25ac28`): updating 18:52:21.581, bundle 18:52:30.991, supervisor 18:52:31.032, coordinator grace line **18:52:50.650**, updates on 18:52:50.683. A third update (`2924bfba`, 20:11:54) landed while the coordinator itself was restarting (it closed the socket at 20:11:34 and the worker re-registered at 20:24:04), so that one correctly shows no grace line. A Browser Gateway `list_targets` with tab refresh on windows-pc succeeded at about 07:35 against the running `2924bfba` build (audit 1d7825fa). | **Partial; one clause thin.** Steps 2 and 4 are met on natural updates. Step 3's extension clause: the 8 Nov update (`4ff3d6dc`→`e6fc6f10`) carried manifest 0.2.50→0.2.51, and the worker log shows relay stopped 00:29:29.899, started 00:29:30.637, extension first contact 00:29:35.249; the live extension now reports 0.2.51 = manifest. The reload time itself is not retained (`extensionReloadedAt` keeps only the latest, 11 Nov 01:11:04, and coordinator logs only reach back to 9 Nov), and the PC native-host processes started 01:42-01:43 on 11 Nov, so they do not date from an update. To close it, capture `extensionReloadedAt` and the version at the next update whose range changes `resources/browser-extension/`. The `list_targets` call only shows the extension answers; it is not a command run after a specific update with proof no one restarted Chrome. No new authority is needed. |
| 4. Busy worker defers | **Live deferral seen on a second node.** `ct-test-mac` reported `waiting_for_idle` for target `2924bfba` at 07:18, 07:23 and 07:29 (see LT-1091 below). On windows-pc, updates followed quiet gaps: the 18:52:21 update came 12.5 min after the last work (`instance.terminate` 18:39:50) and the 20:11:54 update 41 min after the last browser command (19:30:51), both over the three-minute rule. The windows-pc `waiting_for_idle` transitions before an update are still not logged. | **Partial.** Deferral and completion after quiet are each seen, but not as one controlled busy→waiting→update run on one node, and the ct-test-mac sample shows a node that does not complete (LT-1091). Close it by reading a node while it is busy with a pending update, then again after it updates, once LT-1091 is explained. |
| 5. Broken commit | No change. No `.auto-update-failed` on the PC (direct read 07:23). Isolated probe unchanged from 27 October; the five updater and supervisor spec files re-ran green (104 tests). | **Isolated pass. Live destructive scenario not run. Needs James.** It needs a deliberately broken commit pushed to the branch the PC tracks; this task forbids pushing, branch changes and commits. |

### Defect filed: LT-1091 (ct-test-mac never applies its pending update)

`ct-test-mac` is on `a9de0f2c` and has reported `waiting_for_idle` with 0 instances since the newer commits arrived, three updates
behind, 29+ hours. Directly on the Mac: the worker child has no child processes, and the managed Chrome's debug port has no
established connection, so a terminal or browser tunnel is not what holds it. The coordinator log shows no browser command to it between 10 Nov 01:32 and 11 Nov 06:38. The cause is not
established; the register entry lists the remaining candidates and asks for the updater to log what it is waiting for. This is the
live behaviour Check 4 is meant to guard against in reverse (an idle node must update), so it also keeps Check 4 open.
No code was changed. Register: [LT-1091](livetest-remediation-register.md#lt-1091).

### Remaining actions

- **James:** approve (or decline) a maintenance window for Check 2; decide whether Check 5's scratch-branch push may run. The 7 November question
  about the 30-second grace window is answered by the evidence above: the expected line does appear when the worker returns within 30 s (about 15-20 s
  on 10 Nov), and is absent only when the coordinator itself restarts, so neither the expected line nor the window needs changing.
- **Agent, when a natural update next lands:** capture the extension reload time for a manifest-changing range (Check 3) and a busy→waiting→update sequence (Check 4).
- **Agent, for LT-1091:** identify what holds ct-test-mac busy. Reading it live over a debugger on that node is not done without James's say-so.

### Evidence and verification

- `npm run test:quiet` on `worker-activity`, `worker-self-update`, `worker-self-update-dependencies`, `worker-self-update-wiring` and
  `worker-supervisor` specs: exit 0, 5 files, 104 tests. No other gates were run: the only repository change is the register entry and the
  evidence receipts; no production source or test changed, and no whole-repository green claim is made.
- No automation, setting, scheduled task, launcher or branch was created or changed. Both Windows diagnostic instances were terminated.
  Nothing was left running locally; no runtime, cache or copied tree was created. The test run's temporary log was deleted after reading; its summary is above.

**Checklist:** 1 passed on acceptance criteria; 2 open, needs James (maintenance window); 3 partial (chain proven twice, extension-reload timing open);
4 partial (deferral seen, completion-after-quiet not controlled, LT-1091); 5 isolated pass, live open, needs James. **Assessed: 5 of 5. Passed: 1 of 5.**

## Evidence run — 2026-11-14 resumed observation

Both worker nodes now run the same newest build, and both updated themselves several times on 13 November with the full expected log chain. ct-test-mac's stall
(LT-1091) ended by itself on 12 November. This run read both nodes' live state, the Windows and ct-test-mac logs and the coordinator log, and ran one Browser Gateway
read on windows-pc. It did not push, restart, change the launcher or task, or create a broken commit. Receipts and raw excerpts:
[`evidence/2026-11-14-worker-auto-update/receipts.md`](../../evidence/2026-11-14-worker-auto-update/receipts.md) in the queue worktree. This file was edited only at its
root-checkout path. Times are UTC. No dev app was launched, for the reason recorded on 7 November: none of these checks touches the renderer. Windows reads used two
read-only Codex diagnostics (both instances terminated); ct-test-mac was read over SSH.

### What changed since 2026-11-11

- windows-pc and ct-test-mac both run `37829d0f`, equal to checkout HEAD and (on windows-pc) the upstream branch and bundle stamp; both report `autoUpdate.state` **idle**
  at 03:40 on 14 November. Extension manifest and relay are both 0.2.51. windows-pc has no `.auto-update-failed` file in any of the three places checked.
- windows-pc natural updates since 11 November, all `merge --ff-only` in the reflog: `ce601cff` 12 Nov 10:45, `e8443c57` 11:21, `f6b4f0f3` 13:24, `66c566c2` 13 Nov 00:55,
  `fb8eb1e6` 10:30, `e0cb0ebb` 11:16, `37829d0f` 17:28. No `pull --ff-only` since 7 November.
- ct-test-mac natural updates: `f6b4f0f3` 12 Nov 15:23, `66c566c2` 13 Nov 00:46, `fb8eb1e6` 10:26, `e0cb0ebb` 11:07, `37829d0f` 17:28.

### Per-check status

| Check | Result this run | Status and remaining action |
| --- | --- | --- |
| 1. Rollout | Live registry read 03:40: both nodes `idle`, `buildCommit` `37829d0f`. Direct windows-pc read: HEAD = upstream = stamp = `37829d0f`; manifest 0.2.51 = relay 0.2.51. | **Passed on acceptance criteria**, as on 7 and 11 November. The manual restarts in steps 1 and 2 were not repeated; the rollout is in place. The verifier should confirm this reading. |
| 2. Blind pull retired | A direct read of the deployed `%USERPROFILE%\.orchestrator\start-worker-autoupdate.bat` shows 41 lines, last written 6 September 11:04:17, with line 37 `git pull --ff-only` unchanged. The task is `Running`, runs as `shutu` at RunLevel Limited, next run 03:45:18. The reflog still shows no launcher pull since 7 November. | **Open. Needs James (maintenance window).** Nothing changed since 11 November. Replacing the launcher stops the keep-alive task and the worker; the recorded readiness choice covers observation only. After approval the agent runs the installer and reads the file and task back. (One earlier diagnostic printed launcher-like text with no `git pull` for this path; the second diagnostic's direct line search and file date contradict it, so it was not used.) |
| 3. Ordinary commit applied end to end | **Chain seen on seven natural updates**: the worker update lines and the coordinator grace line each time, plus the supervisor line on windows-pc (the Mac's supervisor line was read only for 12 Nov 15:23). Example, windows-pc 13 Nov 17:28: worker `Updating worker` 17:28:15, supervisor `Worker child exited to load an update` 17:28:23.836, coordinator `Node re-registered within disconnect grace` **17:28:39.945**, `list_remote_nodes` build `37829d0f`. Grace lines: windows-pc 10:30:48.516, 11:17:21.335, 17:28:39.945; ct-test-mac 00:46:57.632, 10:26:35.137, 11:07:10.846, 17:28:49.315. The windows-pc 13 Nov 00:55 update has no retained grace line and was not investigated. A Browser Gateway `list_targets` with tab refresh on windows-pc succeeded at about 03:48 against the running `37829d0f` build (no tab opened, navigated or changed). | **Partial; one clause open.** Steps 2 and 4 are met on natural updates. Step 3's extension clause: no update since 8 November changed `resources/browser-extension/` (`2924bfba..37829d0f` changed nothing there), so `extensionReloadedAt` cannot be tied to an update. windows-pc's `extensionReloadedAt` is 13 Nov 18:10:37, 42 minutes after the last update and with no extension change in range; the cause was not investigated. The `list_targets` call proves the extension answers, not that a command ran after a particular update with nobody restarting Chrome. To close it, capture `extensionReloadedAt` and the version at the next update that changes the extension folder. No new authority is needed. |
| 4. Busy worker defers | windows-pc reported 5 active instances at 03:40 with state `idle` and no update pending, so the defer path was not exercised. Whether the 13 November updates followed three quiet minutes was not checked this run (coordinator work history for those windows was not read). The worker's own `waiting_for_idle` transitions are still not logged. | **Partial.** Deferral was seen live on 27 October (windows-pc) and 11 November (ct-test-mac); updates completing on their own are seen repeatedly, but quiet-before-update was only checked for the 10 and 11 November windows-pc updates. A controlled busy-to-waiting-to-updated run on one node was not captured, because no update was pending while a node was busy during this run. Capture one when a natural update lands on a busy node. |
| 5. Broken commit | No `.auto-update-failed` on windows-pc (direct read). Isolated probe unchanged from 27 October; the five updater and supervisor spec files re-ran green. | **Isolated pass. Live destructive scenario not run. Needs James.** It needs a deliberately broken commit pushed to the branch the PC tracks; this task forbids pushing, branch changes and commits. |

### LT-1091 (ct-test-mac stall): cleared on its own, cause still unknown

ct-test-mac last updated on 9 November 00:21 (`a9de0f2c`) and did not update again until 12 November 15:23 (`f6b4f0f3`), after a pending target existed from about 10 November 00:12.
That is about 63 hours of `waiting_for_idle` with zero instances. Since 12 November 15:23 it has updated promptly four times (above). No code changed in between, so the stall is
not a permanent fault, and it has not been fixed. What the worker log shows for the stuck period: the coordinator socket closed 37 times on 11 and 12 November (code 1006,
often about a minute after reconnecting), and there is no worker log at all from 12 Nov 10:59:49 to 15:00:10 although the process uptime counter ran straight through. The coordinator
logs older than 13 Nov 00:09 have rotated away, so the 12 November recovery cannot be matched to a coordinator event. The register entry is updated with this and stays open, because
the updater still logs nothing about what it is waiting for, so a repeat could not be diagnosed either. No code was changed; adding that log line is a separate change.

### Remaining actions

- **James:** approve (or decline) a maintenance window for Check 2; decide whether Check 5's scratch-branch push may run.
- **Agent, when a natural update next lands:** capture the extension reload time for an update that changes `resources/browser-extension/` (Check 3) and a busy to waiting to updated sequence on one node (Check 4).
- **Agent, for LT-1091:** make the updater log what it is waiting for (instances, local sessions, terminals, tunnels, in-flight requests, age of last activity) so a repeat stall can be named.

### Evidence and verification

- `npm run test:quiet` on `worker-activity`, `worker-self-update`, `worker-self-update-dependencies`, `worker-self-update-wiring` and `worker-supervisor` specs: exit 0, 5 files, 104 tests
  (ran on the Windows PC in 1m 3s). No other gates were run: the only repository changes are the register entry and the evidence receipts; no production source or test changed, and no
  whole-repository green claim is made.
- No automation, setting, scheduled task, launcher or branch was created or changed. Both Windows diagnostic instances were terminated. Nothing was left running locally and no
  runtime, cache or copied tree was created.

**Checklist:** 1 passed on acceptance criteria; 2 open, needs James (maintenance window); 3 partial (chain seen seven times, extension-reload timing open); 4 partial (no controlled
busy-to-update run); 5 isolated pass, live open, needs James. **Assessed: 5 of 5. Passed: 1 of 5.**

## Evidence run — 2026-12-09 maintenance window and disposable broken-commit run

James approved both open checks in the readiness answer: a maintenance window on the PC for Check 2, and a deliberately broken push for Check 5 (rolled back afterwards). This run acted on both. Receipts: [`evidence/2026-12-09-worker-auto-update/`](../../evidence/2026-12-09-worker-auto-update/) (summary in `receipts.md`) in the queue worktree. This file was edited only at its root-checkout path. Times are UTC. No dev app was launched: neither check touches the renderer. Nothing was committed or pushed to the real remote, no branch was created, and the live nodes' checkouts were not changed.

### Live state at the start

`list_remote_nodes` at about 20:14: windows-pc and ct-test-mac both `buildCommit` `58527cf3`, `autoUpdate.state` **idle**, extension relay 0.2.64 on both, windows-pc `activeInstances` 0. No natural update landed during this run, so Checks 1, 3 and 4 gain no new evidence (the PC checkout HEAD and manifest were not re-read directly this time; the earlier "passed on acceptance criteria" reading for Check 1 stands on the 7, 11 and 14 November reads).

### Check 2: attempted, refused by Windows (open, needs an administrator)

The PC was idle, so the window was opened at 20:16. The worker runs inside the task being stopped, so the maintenance script ran from its own one-shot scheduled task, outside the worker's process tree. Its first step, `Disable-ScheduledTask 'AI Orchestrator Worker'`, failed at 20:16:33.758 with `Access is denied.` Everything after it was skipped, so the installer never ran. Final readback at 20:16:44: task Running and Enabled, launcher unchanged (41 lines, written 6 September, line 37 `git pull --ff-only`), worker never stopped (heartbeat `startedAt` unchanged). The temporary task was deleted (confirmed).

Cause, from a read-only diagnostic: the worker account `9950x3d\shutu` is a standard user (Medium integrity, not in Administrators); the Administrators group holds only `Administrator` and `CTAdmin`; the task's principal is `shutu` at `LeastPrivilege`. A task registered by an administrator cannot be disabled by `shutu`. This is the elevation case the installer itself warns about. **Remaining action:** run the one-line installer command from step 2 from an administrator account (`CTAdmin`) after `Disable-ScheduledTask` and `Stop-ScheduledTask` on the keep-alive task, then read the deployed file and task back. I did not look for or use `CTAdmin`'s password: entering another account's credentials is an identity step this run was not given. The maintenance script (`pc-check2-maintenance.ps1` in the evidence folder) is ready to re-run from an elevated task. **Check 2 stays open.**

### Check 5: live failure path proven on a disposable real worker (steps 1 and 2); step 3 and the real-PC scenario open

The real scenario needs a broken commit on a branch the PC tracks. The queue worktree's push URL is blocked by design and queue workers may not commit or create branches, and a push to the shared branch would also reach ct-test-mac. So I ran the same scenario on a disposable copy of the real thing, wholly inside this worktree's ignored `_scratch/` (deleted afterwards): a bare repository as the "remote", a clone of this repo as the worker's checkout, the production worker bundle run as `node dist/worker-agent/index.js --supervise` with its own home. Git, esbuild, the self-update timers, the supervisor and the process restart are all real here (the 27 October probe injected git, time and restart). Baseline `863aa0fb`; a commit adding `export const ltCheck5Broken = ;` to `worker-config.ts` was pushed to the scratch remote (`ba29b706`).

- **Run 1** failed with the reason `node:net:2368`. That was my scratch `TMPDIR` making a Unix-socket path too long for `tsx`; the build never reached the syntax error. A harness fault, kept because it shows the rollback and marker work even for an unexpected build failure. It is not a product defect.
- **Run 2** (short `TMPDIR`): 20:37:30.671 `[WorkerSelfUpdate] Updating worker { from: '863aa0fb', to: 'ba29b706' }`; 20:37:31.097 `Update failed; the running worker is unchanged ... reason: 'build failed (exit 1): ✘ [ERROR] Unexpected ";"'`. After it: checkout HEAD back at `863aa0fb` (rolled back); `.auto-update-failed` names `ba29b706` with that reason and a two-hour `retryAfter`; the live bundle unchanged since its 20:20:34 build; the supervisor and worker processes alive with the same pids and zero supervisor restarts. This meets the first two bullets of Check 5 step 2 except "the node still connected", because the disposable worker had no coordinator to stay connected to.
- **Step 3 not run.** The command pushing the fix commit (a revert) to the scratch remote was refused by the permission layer. An earlier push to the same scratch remote had been allowed. I did not re-word it to get around the refusal, so "the update proceeds and `.auto-update-failed` disappears" is untested live (the 27 October injected probe covers it, and `worker-self-update.spec.ts` does).

**Remaining for Check 5:** (a) push the fix on the scratch remote (about 8 minutes of timers) and (b) the literal scenario on a branch the PC tracks, which needs someone with push rights and a scratch branch the PC is pointed at, plus an observer reading `autoUpdate.state` and the node's connection through the failure. **Check 5 stays open.**

### Verification and cleanup

- Both Windows diagnostic instances terminated. The scratch worker's two processes were stopped by pid after checking their command lines name the scratch config; `_scratch/lt-check5`, `_scratch/lt-check2` and `/tmp/aio-lt5-tmp` removed (the first removal hit `ENOTEMPTY` from a Finder-created `.DS_Store`; the retry removed it). The shared `node_modules` was only linked, never copied, and is intact. The PC still has small leftovers in its transfer scratch folder (`check2-maintenance.ps1`, its log and result file, and a pre-change copy of the launcher); these are harmless and were not removed because that needs another run on the PC.
- No gate was run. No production source, test or launcher file changed; the only repository change is the evidence folder. No whole-repository green claim is made.
- No new product defect was reproduced, so no register entry was added.

**Checklist:** 1 passed on acceptance criteria (unchanged); 2 attempted, refused by Windows, open (needs an administrator); 3 partial (unchanged); 4 partial (unchanged); 5 live steps 1 and 2 passed on a disposable real worker, step 3 and the real-PC run open. **Assessed: 5 of 5. Passed: 1 of 5.**


> Plan Queue parked work: `queue/2026-10-14-worker-auto-update-56a249` — 2 commit(s), reason: needs-james.

## Evidence run — 2026-12-12 Check 2 from an administrator account

James ran the 9 December maintenance script (unchanged apart from an early stop when not elevated and a final plain-English result line) from Documents\Work\_scratch with "Run as administrator" as `9950x3d\ctadmin`, at 04:20 UTC. Receipt: `C:\Users\shutu\.orchestrator\_scratch\aio-transfers\check2-result.json` and `check2-maintenance.log` on windows-pc (copies read back to the Mac's ignored `_scratch/pc-worker-fix/`).

- Elevated: yes. `Disable-ScheduledTask 'AI Orchestrator Worker'` succeeded this time; installer exit 0.
- Deployed `start-worker-autoupdate.bat`: 41 lines with `git pull --ff-only` at line 37 before; **25 lines, no `git pull`** after (written 04:20:40 UTC).
- The installer registered its own task, **`AI Orchestrator Worker cf69a5d1`** (logon plus keep-alive every 5 minutes, unlimited run time, next run 04:21:41), rather than replacing `AI Orchestrator Worker`. The script's cleanup then re-enabled and started the old task, so both tasks now exist. Both run the new launcher, and the worker's single-instance lock makes a second launch exit, so this is untidy rather than harmful. A one-click removal of the old task (`Remove old AI worker task.bat`, refuses unless the new task exists and is enabled) is in Documents\Work\_scratch for James.
- `Stop-ScheduledTask` did not stop the running worker (the old task's action detaches), so the worker kept running throughout: `workerAgent.startedAt` unchanged, still connected on `ab65e526`, `autoUpdate.state` idle.

**Check 2: passed on its acceptance criteria** (deployed launcher has no `git pull`; keep-alive task armed with a next run time), with the duplicate old task left for removal. The `git reflog` part of the expected result needs the next natural update. Checks 3, 4 and 5 unchanged.

## Evidence run — 2026-12-12 Plan Queue worker: checks 3, 4 and 5

Receipts: [`evidence/2026-12-12-worker-auto-update/`](../../evidence/2026-12-12-worker-auto-update/). The 9 December
receipts, which had stayed on a parked queue branch, are restored beside it. Times are UTC. No production source or test
changed, nothing was committed or pushed to any real remote, and no setting or task on the real computers was changed.

### Check 1 — passed (mark added)

Read on windows-pc at 20:33: HEAD = upstream = bundle stamp = `0f2098a5`, equal to the live `buildCommit`;
`autoUpdate.state` `idle`; extension 0.2.65 equal to the manifest. The criteria were already recorded as met on 7, 11 and
14 November.

### Check 2 — passed (mark added; the open `git reflog` clause is now covered)

The deployed launcher is 25 lines with no `git pull`. The only keep-alive task left is `AI Orchestrator Worker cf69a5d1`
(enabled, next run 20:36:41), so the duplicate old task noted earlier is gone. Since the 04:20 replacement the reflog
holds one update, `merge ... Fast-forward` at 17:21:04, and no `pull --ff-only`.

### Check 3 — passed (real windows-pc, natural updates)

- Chain, update to `0f2098a5`: worker `Updating worker` 17:21:04.064, `New bundle in place` and `Restarting onto the new
  bundle` 17:21:13.401; supervisor `Worker child exited to load an update` 17:21:17.457; coordinator `Node re-registered
  within disconnect grace` 17:21:36.343. The commit is dated 17:16:53, so this was within 10 minutes.
- Extension clause, open since 7 November: the update `e2cf5387` to `46732a44` (01:52:31) changed
  `resources/browser-extension` (0.2.64 to 0.2.65). The extension contacted the new relay at 01:53:04 and
  `extensionReloadedAt` moved to 01:53:24.352; `extensionVersion` 0.2.65 matches. The oldest Chrome process dates from
  11 December 21:34:55, so Chrome was not restarted.
- Native host: the Harness native-host processes under Chrome started 17:21:58, after the 17:21 update.
- Browser command at about 20:35: opened `https://example.com/` in the PC's shared Chrome, snapshot succeeded, tab closed.
  Nobody had restarted Chrome or the worker (only the updater's own restarts).

### Checks 4 and 5 — passed (throwaway worker, real coordinator)

Set-up: a test copy of Harness (port 9767) on the PC's Linux space, and beside it a new supervised worker built from a
clone of this checkout, with its own home and a throwaway local repository as upstream. Real git, esbuild, updater
timers, supervisor, restart and coordinator. The busy task was a session forced onto that node running a **scripted
stand-in** for Claude (no model, no account). The test Mac was full, hence the PC; the installed Windows worker was not
involved. `disposable-worker-samples.jsonl` is the coordinator's view sampled every 3 seconds;
`disposable-worker-logs.txt` has the worker, supervisor and coordinator lines.

| Time | Observation |
| --- | --- |
| 21:14:43 | Session running on the worker (`activeInstances` 1), build `f4d746f3`, `idle`. Ordinary commit `7a38a6fe` added upstream at 21:14:52. |
| 21:16:44 | `waiting_for_idle` for `7a38a6fe`; checkout and build unchanged. Still so after the next check (21:22:27), 7.5 minutes after the commit. |
| 21:22:28 | Session ended. |
| 21:27:32 | Updating, new bundle, restart: 5 minutes after the session ended (three quiet minutes, then the next 5-minute check). Coordinator grace line at 21:27:33; build `7a38a6fe`, `idle`. **Check 4 passed.** |
| 21:28:22 | Commit `52d18b74`, a syntax error in `worker-config.ts`, added upstream. |
| 21:35:03 to 21:35:16 | Update attempted, `Update failed; the running worker is unchanged`; state `blocked`, reason `build failed (exit 1): ✘ [ERROR] Unexpected ";"`. Checkout back at `7a38a6fe`; `.auto-update-failed` names `52d18b74`; node stayed `connected` on the same connection, with no restart. |
| 21:36:04 | Fix (a revert, `fb8e14a4`) added upstream. |
| 21:40:33 | Update proceeded and restarted; coordinator grace line at 21:40:35; build `fb8e14a4`, `idle`, `.auto-update-failed` gone. **Check 5 passed.** |

A first attempt at the broken commit was added at 21:27:13, seconds before the pending check for the ordinary commit, and
was removed from the throwaway repository at 21:27:30; the 21:27:32 update took `7a38a6fe` and never saw it.

Limit of check 5: the check names "a scratch branch the PC tracks" (or skip). This run did not use the PC's installed
worker or push anything; it ran the same scenario on the throwaway worker above.

### Set-up notes and cleanup

- The first pairing token expired because turning `remoteNodesEnabled` on in a running copy did not start its worker
  server (`server disabled` in its log); it was started with `remoteNodeStartServer`, then the worker was rebuilt with a
  new token.
- Removed: the throwaway worker (node revoked, processes ended, its folder deleted), the test copy and its data folder on
  the PC. Small read-only collection scripts and their output remain in the PC's transfer scratch folder.
- No new defect was reproduced, so no register entry was added. No gates were run: the only repository changes are
  evidence files.

**Checklist:** 1 passed; 2 passed; 3 passed; 4 passed; 5 passed (on a throwaway worker, not the PC's). **Passed: 5 of 5.**
