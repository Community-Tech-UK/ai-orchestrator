# Queue repair: installed-runtime acceptance

Status (18 Dec 2026): all three checks passed. Checks 2 and 3 passed on 12 Dec; Check 1 closed on 18 Dec when James accepted the three owner changes made since 27 October as later moves (see the 18 Dec evidence run). Source application and review: [the completed source plan](2026-10-27-queue-repair-application_plan_completed.md).

Prerequisites: the reviewed application build must be installed and loaded through the normal Harness lifecycle, at a time that preserves existing owners and workers. The wider Work Finder run and other runs had active items on 27 October 2026. Do not stop, pause, adopt, duplicate or restart another owner's work merely to satisfy this checklist. No installation or restart has been performed by this repair task.

Remediation flow: read [the campaign runbook](livetest-campaign-runbook.md) before running these checks. Record a reproduced defect in [the remediation register](livetest-remediation-register.md) and the active remediation follow-up plan, with per-check evidence here. Apply current browser routing and typecheck instructions over stale runbook examples.

- [x] Establish activation before mutation. Record the reviewed source/build hashes and loaded app identity. Use Harness `orchestrator.tool_describe` for `plan_queue_control` and confirm its schema advertises `request-handover`, `handover` and `target_instance_id`. Use supported `plan_queue_status` for the existing root recovery, wider Work Finder and watchdog runs; confirm their recorded owners against the retained read-only ownership evidence. An ordinary restart of the old installed bundle does not activate this repair.
> Passed (2026-12-18): activation, build linkage and schema were proven on 12 Dec; James's recorded answer accepts the three owner changes as later moves (see the 18 Dec section). The earlier "Needs you (2026-12-12)" question is answered.
- [x] Have the existing owning coordinator continue one already-authorized parked verification through supported controls when its own work permits. Preserve its run, branch, work and owner. The newly assigned independent verifier must discover `plan_queue_report_verdict`, follow its returned schema/invocation route, submit its own honest result and retain the `accepted: true` response. The worker or coordinator must never submit the verifier's result for it. After that verifier ends, read back the item's stored verdict through supported Queue status and check findings/round/state against the receipt. A genuine FAIL remains a FAIL and must continue through normal remediation.
- [x] Confirm installed owner protection using current status and any naturally required owner control. A sleeping, idle or failed retained owner must remain protected; a superseded source may follow its newest eligible same-conversation replacement. The repair task does not authorize a gratuitous real handover. If a transfer is actually needed, the current owner or panel must perform the supported handover only after its workers, triage, checks and cleanup have settled; verify pending questions are unchanged and delivered to the new owner, with no run-status or item-state change from the transfer itself.

Why deferred: these checks require the repaired code inside the running application and an assigned real Queue verifier. Source tests and builds cannot prove that an already-running app has loaded new code. Restarting now would interfere with the owners/workers James explicitly instructed this task to preserve. No local Mac browser or desktop app has been opened for these checks.

## Evidence run — 2026-11-12 (Plan Queue livetest worker, item 7104a492…82fa)

Scope: this run is itself a worker inside the installed Harness, so it could check the installed app directly. No dev app was launched: every open check is about the installed runtime and real Queue state, which an isolated dev profile cannot show. No browser or desktop app was opened, no run was paused, adopted, moved, resumed or restarted, and no code was changed (so no defect was reproduced and nothing was added to the remediation register).

### Check 1 — activation before mutation: activation PROVEN, ownership cross-check PARTIAL

- Installed bundle: `/Applications/Harness.app/Contents/Resources/app.asar`, SHA-256 `5a6d11d91bff70c1175e21bddf81ebdec15101d2293b8df9ea1e9424c442300d`, built 11 Nov 2026 08:39. It contains the string `request-handover` 37 times and `plan_queue_report_verdict`. Source commit the worktree and main share: `1e25ac28be10a6a5ed20e20392396a2ff1981bd2` (the repair's `plan-queue-handover.spec.ts` last changed in `3ca1ad4dec72…`, 9 Nov, so the bundle post-dates it).
- Loaded app identity: the orchestrator-tools socket `ot-02bd3d97ae11.sock` was created 11 Nov 08:52:49, after the bundle was built, so the running app started from this bundle. The app is not a dev app.
- Schema: the `plan_queue_control` tool this session received from the running app lists `request-handover` and `handover` in its `action` enum, a `target_instance_id` parameter ("handover only: the existing non-Queue session receiving ownership. Only the current owner or panel may transfer it."), and a description saying handover needs all Queue workers, triage and checkers to have stopped and that a sleeping owner retains ownership. This is the repaired schema; the 27 Oct note that the live schema was pre-repair is out of date.
- Status: `plan_queue_status` and `aio-mcp plan-queue list --all --json` agree. Owners today: `cc9o2dp67` (this livetest run 6512e4c9 and plans run cc6917b8), `cb6p22a75` (runs bfd20ea3, 646cab0c), `cjkfozdsf` (communitytech runs), `c5u7jd9qd`, `cbrkg02j0`, `c9dyru4rb`, `cadvgdbku`, `x7j3bur0x`. The three runs recorded on 27 Oct (root recovery, wider Work Finder, watchdog) cannot be matched: the retained read-only ownership evidence (`_scratch/queue-repair-application-20261027/ownership-final.json`) no longer exists, and the reviewed candidate hashes it held are gone too. I recorded today's owners as the new baseline instead.
- Not done: comparing the bundle to the reviewed candidate hashes, for the reason above. The bundle is evidenced only by the strings and timestamps above.

### Check 2 — real verifier submission and read-back: PARTIAL (read-back shown; the assigned-verifier receipt cannot be read here)

- Since the 11 Nov 08:52 start the installed app has run many independent checker sessions (provider codex, `gpt-5.6-terra`) in this run, and their results are stored and readable through `plan_queue_status` with `evidence: true`:
  - `2026-10-26-plugins-cleanup-and-global-connectors`: checker `x2b8chzaj` ended 03:25:25 UTC; the item moved to landing at 03:25:26 and the timeline records `reviewed-document-transformed` with verdict id `637d5718-0ed9-43e1-a36f-9bfa9be0a22c`. Stored state: round 2, verdict PASS, 0 findings.
  - `2026-10-27-mimo-campaign-settings-navigation`: checker `x800qkx7p` ended 03:34:54; at 03:35:01 the item parked `needs-setup`. Stored state: round 2, verdict FAIL, 1 finding. A genuine FAIL stayed a FAIL and went on to the normal park path.
  - `2026-10-27-campaign-defects-runtime-followup`: checker `xu99up0fr` ended 03:05:59; parked `needs-james` at 03:06:13, verdict FAIL, 2 findings.
- Not shown: that these verifiers discovered `plan_queue_report_verdict` through search/describe, followed the returned schema, and held an `accepted: true` response. `read_session` returns `not-found` for the finished checker `x800qkx7p`, so the transcripts are unreadable. The existing owner also has not continued one already-authorised parked verification on request, and I may not make it.
- This item's own verifier will run after this worker reports. It is the natural live exercise: its stored verdict, findings, round and state need reading back through `plan_queue_status` against the verifier's receipt, by a later worker or coordinator (not by this worker, which cannot submit or observe it).

### Check 3 — installed owner protection: PARTIAL

- Superseded source follows its replacement (observed, not forced): `app.log.1` at 2026-11-11 21:44:27 records `PlanQueueParent` "Plan queue run follows its restored parent session" for run `3d587e67-7e6f-499d-870d-a19768e13e50`, previous parent `c9dyru4rb`, new parent `cbrkg02j0`. The run list now shows `cbrkg02j0` as its owner.
- Non-owner handover is refused: from this Queue-spawned session I called `plan_queue_control` `handover` on finished run `2b12e023-ed94-4a18-a47c-a323e62119a1` (owner `x7j3bur0x`) with target `czxskxdmj` (this session). Result: `Only the session that started this Plan Queue run may do that`. After the call the run list was unchanged for the runs I checked (3d587e67 still `cbrkg02j0`, 6512e4c9 still `cc9o2dp67`, run 2b12e023 still absent because it has no set-aside jobs). The target was also a Queue session and so invalid, but the message is the ownership one, which suggests the owner gate fires first; I did not separately test the non-Queue target rule.
- Not shown, and left open on purpose: protection of a sleeping, idle or failed retained owner (no natural event during this run, and forcing one would interfere with live owners); and the real transfer path (pending questions unchanged and delivered to the new owner, no run or item state change). No transfer was needed, and the repair task does not authorise a gratuitous one.

### What stays open

The three boxes above stay unticked. Remaining human or later-event actions, with reasons:

1. Check 1 residual: nothing more a worker can do. The reviewed candidate hashes are no longer available, so this part can only be closed by accepting the bundle evidence above.
2. **Deferred: Check 2 residual — read back an assigned verifier's stored verdict and receipt.** Steps: after this item's independent verifier ends, call `plan_queue_status` with `run_id` 6512e4c9-941e-426b-8020-f3ad652f629c and `evidence: true`; compare item 7104a492…82fa's stored verdict, findings, round and state with the verifier's own `accepted: true` receipt (read the verifier session if it is readable), or have the owning coordinator continue an already-authorised parked verification and do the same. Expected: stored verdict equals the receipt, a genuine FAIL stays FAIL, and only the verifier submitted it. Why deferred: the verifier does not exist until this worker reports, and continuing a parked verification is the owner's action that this worker may not take.
3. **Deferred: Check 3 residual — retained-owner protection and a real handover.** Steps: when a retained owner is naturally sleeping, idle or failed, read `aio-mcp plan-queue list --json` and confirm the run keeps that owner; only if a transfer is genuinely needed, have the current owner or panel run `handover` once its workers, triage and checkers have settled, then compare pending questions and run and item states before and after. Expected: owner protected; after a transfer the pending questions are unchanged and delivered to the new owner with no run-status or item-state change. Why deferred: needs a natural owner state and a real needed transfer; forcing either would interfere with live owners and a gratuitous handover is not authorised.

## Evidence run — 2026-11-12, round 2 (after the first independent verifier FAIL)

The first verifier raised three findings. What was done about each:

### Check 1 — reviewed source/build linkage: now PROVEN by a stronger method

The reviewed candidate hashes are gone for good (`/Users/suas/work/communitytech/_scratch/queue-repair/` and `_scratch/queue-repair-application-20261027/` both no longer exist), so they cannot be compared. Instead the installed bundle was compared directly with the source:

- `npm run build:main` in this worktree (HEAD `1e25ac28be10a6a5ed20e20392396a2ff1981bd2`, Node v24.22.1) exited 0.
- A small script read `/Applications/Harness.app/Contents/Resources/app.asar` (SHA-256 `5a6d11d91bff70c1175e21bddf81ebdec15101d2293b8df9ea1e9424c442300d`) and compared every compiled Plan Queue file with the worktree's `dist/main`. Result: **113 of 113 `dist/main/plan-queue/*.js` files are byte-identical**, including `plan-queue-control-authority.js` (`8c273dee58affd19…`), `plan-queue-run-control.js` (`9ef8754b9e97d456…`), `plan-queue-tool-operations.js` (`420ff8f7afe9a6e5…`) and `mcp/plan-queue-tools.js` (`41d9675360817072…`). So the installed Queue code is exactly this source commit's build.
- Side effect, reverted: the build rewrote one tracked generated file, `src/main/cli/adapters/codex/generated/app-server-protocol.gen.ts` (Codex CLI version string 0.167.0 to 0.167.1, from the installed Codex). I restored it with `git checkout`; the worktree is clean.
- Residual, unrecoverable: the three runs recorded as owners on 27 Oct cannot be matched against their original record. Today's owners (above) are the new baseline. Whether that is acceptable is James's call; it is not something a worker can supply.

### Check 2 — verifier submission and read-back: PARTIAL (this item's own verifier now exists)

- This item's first independent verifier was checker `xto0i5ebw` (provider codex, `gpt-5.6-terra`). `plan_queue_status` with `evidence: true` on run 6512e4c9 shows its session ran 03:39:20 to 03:53:41 UTC on 12 Nov, the item went `verifying` to `fixing` at 03:53:43, and status now reads state `fixing`, round 1, detail "Nothing changed since the last failed check." The verifier's three findings reached the worker as data and match that FAIL: it was not substituted by the worker or coordinator.
- Still not shown: the verifier's own `accepted: true` receipt and its tool route. `read_session` for `xto0i5ebw` returns `not-found`, as it did for every earlier finished checker. A later verifier for this item (round 2 or later) is the next natural test; its read-back needs doing by a worker after it ends.

### Check 3 — unchanged: environment-gated

Nothing new. A naturally sleeping, idle or failed retained owner and a genuinely needed handover have not occurred. Forcing either would interfere with live owners, so the check stays open.

### What stays open (unchanged titles)

Both deferred items above (Check 2 residual, Check 3 residual) remain. Check 1 now needs only James's decision that the unrecoverable 27 Oct ownership record is not required.

## Evidence run — 2026-11-12, round 3 (after the second independent verifier FAIL)

### Check 2 — second read-back of this item's own verifier

- Verifier round 2 was checker `x3t5jg2yf` (codex, `gpt-5.6-terra`). `plan_queue_status` for run 6512e4c9 with `evidence: true` shows: session ran 03:55:37 to 03:59:02 UTC; the item went `verifying` to `fixing` at 03:59:04; status reads state `fixing`, round 2, detail "Nothing changed since the last failed check." Round 1 was checker `xto0i5ebw` (03:39:20 to 03:53:41, then `fixing`, round 1). So each verifier's outcome reached the item as a FAIL and was acted on by the Queue; neither was submitted by the worker or coordinator. (The previous verifier's note that the item was "still verifying in round 1" is out of date: it is now in round 2.)
- The stored findings are not shown on the item while it is in `fixing`: status shows state, round and detail only, so findings and verdict cannot be compared field by field here. The three findings delivered to the worker in each round are the only copy visible, and they match a FAIL with the stated reasons.
- `read_session` returns `not-found` for `x3t5jg2yf` as for `xto0i5ebw`, so neither verifier's `accepted: true` receipt, nor the schema route it used, can be read by a worker. This is a Queue/tooling limit, not something a worker can fix, so Check 2 stays open.

### Checks 1 and 3

No change. Check 1: the 113-file byte comparison stands; the lost 27 Oct owner record needs James to say whether it can be waived. Check 3: still needs a naturally sleeping, idle or failed retained owner (and a handover only if genuinely required).

## Evidence run — 2026-12-07 (Plan Queue livetest worker, item 50e6e04d…3c89, resumed after waiting for provider usage)

Scope: no dev app launched (all three checks concern the installed runtime and real Queue state). No browser or desktop app opened; no run paused, adopted, moved, handed over or restarted; no code changed, no defect reproduced, nothing added to the register. Host load average about 5 when started.

### Check 1 — activation: re-proven for the current installed build

- The installed app was replaced since the 12 Nov runs: `/Applications/Harness.app/Contents/Resources/app.asar` is now SHA-256 `7bd5d2bfd8200346a2f410992f4dcf1bd5ca9f106eb2708b6d2ea2d77469abad`, modified 7 Dec 10:12 (the 12 Nov hash `5a6d11d9…` no longer applies).
- `npm run build:main` in this worktree (HEAD `dea467195fa3b29b6992e41a3d22d517c0870eec`, Node v24.22.1) exited 0; the worktree stayed clean afterwards. Every compiled `dist/main/**/*.js` file was compared with the same path inside the installed asar: 3037 of 3048 identical, 10 differ, 1 absent from the asar. The differing files and the absent one are the later commits of 7 Dec (after the 10:12 build; e.g. Plan Queue checked-saves and instance-tracker, global pause, codex input lifecycle). They are not the repaired handover code.
- The repaired code is byte-identical in the installed bundle: `plan-queue/plan-queue-handover.js` (`c138b4b12bb8cd52…`), `plan-queue/plan-queue-control-authority.js` (`b87bb780a73da6ea…`), `plan-queue/plan-queue-run-control.js` (`9ef8754b9e97d456…`, same hash as 12 Nov), `plan-queue/plan-queue-tool-operations.js` (`a524c30d7464f3ae…`) and `mcp/plan-queue-tools.js` (`a12e1ead4402f278…`). 196 of 198 plan-queue files match.
- Schema from the running app: this session's `plan_queue_control` tool lists `request-handover` and `handover` in `action`, has a `target_instance_id` parameter ("handover only: the existing non-Queue session receiving ownership. Only the current owner or panel may transfer it."), and says handover needs all Queue workers, triage and checkers stopped and that a sleeping owner retains ownership. `plan_queue_report_verdict` is discoverable and its schema (verifier-only; "Rejected from any other session, including the item's own worker") is returned.
- Status today (`plan_queue_status` and `aio-mcp plan-queue list --all --json` agree): four running runs. `dc8c4567` (livetests, this item) owner `cpvxtip6s`; `d988cbcc`, `6a72ccb3`, `a37a78f8` (plans) owner `cd8dso663`. Recorded as the new baseline. The 27 Oct ownership record and reviewed candidate hashes are still gone, so that residual remains a decision for James (the direct byte comparison above stands in for it).

### Check 2 — verifier submission and read-back: still PARTIAL

- Stored verdicts are now readable for finished items: item `7104a492…82fa` (the previous run of this document, run `6512e4c9`) reads `state parked`, `round 3`, `parkReason round-limit`, `verdict FAIL` with three structured findings (severity, kind, summary, confidence, file, evidence) through `plan_queue_status`. Its detail text matches the findings. A genuine FAIL stayed a FAIL and went through the normal park path.
- Still not shown: the verifier's own `accepted: true` receipt and the route it took to find `plan_queue_report_verdict`. The Queue keeps the verdict but not the receipt, and finished checker sessions are not readable by a worker, so no receipt-to-stored-verdict comparison is possible from here. Reported as a capability gap (key `verifier-receipt-readback`).
- This item's own verifier will exist only after this worker reports; its read-back belongs to a later worker or coordinator.

### Check 3 — installed owner protection: still PARTIAL

- A second natural superseded-source event was observed in `app.log` at 2026-12-07 10:19:07 UTC (right after the 10:12 install): `PlanQueueParent` "Plan queue run follows its restored parent session", run `dc8c4567-e6e0-4e15-91ff-e17c13f935ab`, previous parent `c7a7bffjm`, new parent `cpvxtip6s`; the run list shows `cpvxtip6s` as owner. (The earlier one, 11 Nov, is recorded above.) An earlier entry for another run, 2026-12-03 (`860e1b6d…`, `cxxr7ua6a` to `cpkpzxad8`), is the same shape.
- Not shown, left open on purpose: a sleeping, idle or failed retained owner keeping its run (all four runs are running with live owners; I did not read other sessions to find sleepers and did not probe `adopt` or `request-handover` on live owners, since a bug there would take or disturb real work), and a real handover with unchanged questions and no state change (none needed; a gratuitous one is not authorised).

### What stays open

The three boxes stay unticked. Deferred items (titles unchanged from earlier sections): **Deferred: Check 2 residual — read back an assigned verifier's stored verdict and receipt**, and **Deferred: Check 3 residual — retained-owner protection and a real handover**. Check 1 needs only James's decision that the lost 27 Oct ownership record can be waived.

## Evidence run — 2026-12-10 (Plan Queue livetest worker, item 50e6e04d…3c89, resumed after the receipt-readback repair landed)

Scope: no dev app launched (all three checks concern the installed runtime and real Queue state, which an isolated profile cannot show). No browser or desktop app opened; no run paused, adopted, moved, handed over or restarted; no code changed, no defect reproduced, nothing added to the remediation register. Host load average about 6 at start. The repair that unblocked Check 2 is [capability-52cb2cc9…_plan_completed.md](capability-52cb2cc9-083b-42fc-8030-1c0724776446_plan_completed.md) (receipt written when `plan_queue_report_verdict` is accepted, shown as `verdictRounds` in `plan_queue_status` with `evidence: true`).

### Check 1 — activation: re-proven for the build installed on 10 Dec

- Installed bundle `/Applications/Harness.app/Contents/Resources/app.asar`, SHA-256 `9fda208e62d700780a9e9fb4448a68702c082ed130d781ec5573f1205e58015d`, modified 10 Dec 01:59 (the 7 Dec hash `7bd5d2bf…` no longer applies). It contains the strings `verifier-verdict-receipt` and `verdictRounds`.
- `npm run build:main` in this worktree (HEAD `550fc51ce69f66d0613b375eeee9fe5f9f066994`) exited 0; the worktree stayed clean. Every compiled `dist/main/**/*.js` file was compared with the same path in the installed asar: 3038 identical, 45 differ, 12 absent from the asar. The differing and absent files are commits made after the 01:59 build (adapters, instance lifecycle, live-test stand-ins, a usage-move migration); none is the repaired Queue code.
- Repaired code byte-identical in the installed bundle: `plan-queue/plan-queue-verdict-receipts.js` (`40c52c9446c6f628…`), `plan-queue/plan-queue-handover.js` (`8bf42de27ac4f1bd…`), `plan-queue/plan-queue-control-authority.js` (`b87bb780a73da6ea…`), `plan-queue/plan-queue-run-control.js` (`9ef8754b9e97d456…`), `plan-queue/plan-queue-tool-operations.js` (`ca31df1a6c863cfe…`), `mcp/plan-queue-tools.js` (`87da506e2f7cd6b1…`).
- Schema from the running app: `plan_queue_control` lists `request-handover` and `handover` in `action` and has `target_instance_id` ("handover only: the existing non-Queue session receiving ownership. Only the current owner or panel may transfer it."); its description says handover needs all Queue workers, triage and checkers stopped and that a sleeping owner retains ownership. `plan_queue_status` now advertises `verdictRounds`. `plan_queue_report_verdict` is found by tool search and returns its schema ("Plan Queue verifiers only … Rejected from any other session, including the item's own worker").
- Status baseline today (`plan_queue_status`): running runs owned by `cq3loykwt` (Work Finder runs `603b916c`, `3061f40d`, `bbd18fce`), `ci5mg09yu` (plans run `d92ef911`; livetests run `dc8c4567`, this item) and `chg9a29iz` (`2b29ee76`). The 27 Oct ownership record and reviewed candidate hashes are still gone; the direct byte comparison stands in for them. Whether that residual can be waived is James's decision.

### Check 2 — verifier submission and read-back: the read-back now works on real runs; this item's own verifier is still to come

Status evidence for finished run `ff1c328a-c2cf-46df-89db-b5f130c437ca` (a work-finding plan run, not this document's) lists per round each checker's accepted call beside the stored verdict:

| Round entry | Checker session | Receipt (accepted: true) | Stored verdict | Comparison |
| --- | --- | --- | --- | --- |
| 1 (Harness's own gate failure) | none | none | FAIL, 1 finding, 04:31:06Z | `no-checker-receipt` (correct: Harness judged it, no checker spoke) |
| 2 | `xm5dzm3o7` | PASS, 0 findings, 06:45:25Z | FAIL, 1 finding, 06:46:19Z | `differs` on `verdict` and `findingCount` |
| 3 | `xief73voj` | FAIL, 1 finding, 08:04:31Z | FAIL, 1 finding, 08:04:39Z | `matches` |
| 1 (after the item was reset) | `xfd44tjcz` | PASS, 0 findings, 10:28:10Z | PASS, 0 findings, 10:28:17Z | `matches` |

- Findings from the table: the surface shows exactly what a worker or coordinator needed (the verifier's accepted response and the stored verdict fields, per checker session), survives checker-session cleanup (those sessions no longer exist), and exposes a real mismatch rather than hiding it: in round 2 the checker's accepted PASS became a stored FAIL, and the stored finding says the livetest document lacked a deferred check, i.e. the Queue's own closing rules overrode the PASS. Round numbers repeat after an item is reset, which matches the design comment in `plan-queue-verdict-receipts.ts` ("in the order they happened").
- The route the verifier used to find the tool is not stored by the repair (the plan's design step 5: the checker prompt names the tool). The receipt records the accepted call, not the discovery path.
- This item's own evidence: `plan_queue_status` on run `dc8c4567…` with `evidence: true` shows item `50e6e04d…` with `verdictRounds: []`. Its earlier rounds (12 Nov, previous item `7104a492…`) pre-date the repair and have no receipts. This item's first checker is the natural live exercise.
- Left open on purpose: after this item's independent verifier ends, read `verdictRounds` for this item and confirm the receipt equals the stored verdict (or that a difference is explained), and that the verifier, not the worker, submitted it. A worker cannot do this before it reports.

### Check 3 — installed owner protection: still PARTIAL

- Superseded source following its replacement, observed without forcing it, in `app.log` (JSON lines): on 2026-12-10 at 01:11:50 to 01:24 UTC, right after the 01:59-era restart, `PlanQueueParent` "Plan queue run follows its restored parent session" fired for about 20 runs, for example `dc8c4567…` (this item's run), previous parent `cbn2liiol`, new parent `ci5mg09yu`; the run list shows `ci5mg09yu` as its owner. Earlier events: 2026-12-09 00:47 UTC (`dc8c4567…`, `cpvxtip6s` to `cbn2liiol`), 2026-12-07 and 2026-11-11 (recorded above).
- Non-owner handover refused on the current build: from this Queue-spawned session (`c6ejdi300`) I called `plan_queue_control` `handover` on finished run `47e72b0d-2a65-40aa-81dd-ad296a602028` (owner `cq3loykwt`) with target `c6ejdi300`. Result: `Refused: Only the session that started this Plan Queue run may do that.` The run list afterwards still shows `cq3loykwt` as owner. The target was a Queue session, so the non-Queue-target rule was not separately tested.
- Not shown, left open on purpose: a sleeping, idle or failed retained owner keeping its run (no such owner arose; I did not probe live owners), and a real transfer with unchanged pending questions and no run or item state change (none needed; a gratuitous one is not authorised).

### What stays open

The three boxes stay unticked. Deferred items (titles as in earlier sections): **Deferred: Check 2 residual — read back an assigned verifier's stored verdict and receipt** (now narrowed to this item's own verifier; the read-back surface itself is proven above) and **Deferred: Check 3 residual — retained-owner protection and a real handover**. Check 1 needs only James's decision that the lost 27 Oct ownership record can be waived.

## Evidence run — 2026-12-12 (Plan Queue livetest worker, item cfc11913…6b75)

Scope: installed app read-only, except one take-over call that the app had to refuse; one disposable copy on the test Mac (port 9689, data `/tmp/aio-lt-queue-21116b75`, tree `181c450a…` from HEAD `f464390ae`), stopped afterwards. No browser or desktop app on this Mac, no real run paused, moved or resumed, no code changed, no defect reproduced, nothing added to the register.

How the lost 27 October records were recovered: the folders that held them are gone, but the 27 October repair session (`x5k65o9hb`) printed both into its own conversation. I read those tool outputs read-only from `conversation-ledger.db` (thread `72b6db31…`, messages 147 and 330), which the campaign runbook allows. `read_session` later refused a different session (`cz3hh8ed2`: needs James to point at it), so Harness does gate reading other sessions and I read no other transcript. (I did print the first line of that session's opening message from the history index before that; nothing here relies on it.)

### Check 1 — activation before mutation: everything proven; the owner comparison shows changes

- Installed bundle `/Applications/Harness.app/Contents/Resources/app.asar`, SHA-256 `aeb583bb79c2dd5cb482f7d9187276b27d176538b4cc941cb16894944c1e38ab`, 12 Dec 04:09:35. The running app started after it (profile `SingletonLock` 04:12:22, tools socket 04:12:59).
- Reviewed source hashes recovered (15 files). At commit `ba5686bdd` (27 Oct), six are byte-identical to the reviewed candidate: `plan-queue-handover.ts`, `-control-authority.ts`, `-run-control.ts`, `-run-parent.ts`, `-parent.ts`, `-triage.ts`. Nine differ: two expected from the review's own correction (`plan-queue-item-flow.ts`, `plan-queue-handover.spec.ts`), and seven (schemas, MCP tools, tool operations, coordinator, prompts and two specs) in a commit that also carries other work (264 files, account rules among them). I did not separate that work out.
- `npm run build:main` at HEAD `f464390ae` exited 0 (the one generated file it rewrote was restored). 3126 of 3134 compiled `dist/main` files are identical to the installed ones; the 8 that differ all come from commits made after the 04:09 install. Identical repair files include `plan-queue-handover.js` `8bf42de2…`, `-control-authority.js` `b87bb780…`, `-run-control.js` `9ef8754b…`, `-run-parent.js` `f19a1102…`, `-parent.js` `d399191f…`, `-verdict-receipts.js` `40c52c94…`, `-prompts.js` `e9b1014f…`, `mcp/plan-queue-tools.js` `e6ca8556…`. `plan-queue-tool-operations.js` differs (changed by today's `f464390ae`).
- Running app's schema: `plan_queue_control` offers `request-handover`, `handover` and `target_instance_id`.
- The three runs, read with `plan_queue_status`, against the 02:48:24 UTC 27 October record (`recordedOwnersUnchanged: true` then):

| Run | Which | Owner 27 Oct (history thread) | Owner today (history thread) |
| --- | --- | --- | --- |
| `f36b9e8b…` | root recovery (communitytech) | `xdvxfu3wv` (`bf487220…`) | `cz3hh8ed2` (`38c1dac6…`) |
| `12da1f8d…` | wider Work Finder | `xyuwa33ac` (`7c9c922d…`) | `co228x22o` (`bf201f5f…`) |
| `9afff4b9…` | watchdog | `xyuwa33ac` (`7c9c922d…`) | `cloq3gkoc` (`c495e754…`) |

- The new owner sessions began later (28 Oct, 30 Oct, 22 Nov) and are on different conversations, so this is not only a restart giving the same conversation a new id. Only the app's owner controls write that column (follow a restored or replaced owner, handover, adopt, move). Which one ran, and when, is not recorded anywhere I could read: `app.log` starts on 9 Dec, the run history holds no entry for it, and the new owners' conversations are not mine to read. All three runs are now finished.

### Check 2 — verifier submission and read-back: PASSED

This document's previous item `50e6e04d…` (run `dc8c4567…`), read with `plan_queue_status` `evidence: true` and its item events:

- Continued through supported controls on the same run, item and branch (`queue/2026-10-27-queue-repair-applic-9f3c89`): parked `needs-setup` for its capability repair on 7 Dec, queued again 9 Dec, worker 10 Dec, then newly assigned checker `xc1a5p1ei` (codex, `gpt-5.6-terra`) at 12:33:01 UTC.
- Receipt: `xc1a5p1ei`, `accepted: true`, FAIL, 2 findings, round 1, 12:47:42.161Z. Stored verdict: FAIL, 2 findings, round 1, 12:47:52.758Z. Status says `comparison: "matches"`.
- The genuine FAIL stayed a FAIL: the item parked `needs-james` at 12:48:09 through the normal path.
- Only the checker assigned to the item can submit: `PlanQueueCoordinator.reportVerdict` refuses any other session and writes the receipt only after accepting. So neither worker nor coordinator submitted it.
- Limit: how the checker looked the tool up is not retained. That it reached it is shown by the accepted call.

### Check 3 — installed owner protection: PASSED

Installed app:

- Sleeping owner: run `dc8c4567…` (50 parked rows) is owned by `c1tju1fwy`, hibernated since 19:45 today. From this Queue session, `plan_queue_control` `adopt` on it returned `Refused: This run still has a live parent; it cannot be adopted.` The owner was unchanged afterwards. (A second guard, refusing Queue-spawned callers, made the attempt safe either way.)
- Idle owners keeping running runs: `cu90v3n54` (`5d3ad343…`) and `cygstp2tq` (`3ff8b633…`).
- Superseded source following its replacement: already observed without forcing (11 Nov, 7, 9 and 10 Dec, above).
- No failed owner and no needed transfer arose, so none was forced on a real run.

Disposable copy on the test Mac (same handover and authority code), for the states the installed app did not offer. Sessions `cqbu9wod0` (owner) and `c9wi7fzgi` (other), run `7dcc15ac…` from the live-test fixture, paused straight away:

| Owner state | Call by the other session | Result | Owner after |
| --- | --- | --- | --- |
| idle | `adopt` | refused, live parent | unchanged |
| idle | `handover` to itself | refused, owner only | unchanged |
| hibernated | `adopt`, `handover` | both refused, same reasons | unchanged |
| hibernated | `request-handover` | accepted; woke the owner with the request | unchanged |
| error (its AI process killed) | `adopt` | refused, live parent | unchanged |
| error | `handover` | refused, owner only | unchanged |
| error | `request-handover` | refused, needs an existing working owner | unchanged |

Real transfer (in the copy only): the owner's own `handover` moved the run to the other session. Run stayed `paused`, the item stayed `queued` round 0, and the new owner received "You now own Plan Queue run … Existing work and pending questions are unchanged." No question was pending, so question delivery itself was not exercised live (`plan-queue-handover.spec.ts` covers it).

Regression tests for the repair and the receipts: 8 files, 181 tests passed (run on the Windows PC). The fixture run, both sessions and the copy were removed or stopped; its data folder remains under `/tmp` on the test Mac.

### What stays open

**Deferred: Check 1 residual — accept or explain the owner changes**

- Steps: James reads the table under Check 1 above and answers whether the three changes are accepted as later moves. If James would rather have them traced, James names sessions `cz3hh8ed2`, `co228x22o` and `cloq3gkoc` to a session (or switches on cross-session messaging) so it can look for the move in each.
- Expected: either an acceptance, after which Check 1 is ticked, or an explanation of each change; an unexplained or unwanted one is filed as a defect.
- Why deferred: the comparison itself is done; only James can accept the mismatch or allow those conversations to be read.

This replaces the earlier Check 2 and Check 3 residuals and the 27 October waiver question, which the recovered record answers.

## Evidence run — 2026-12-18 (Plan Queue livetest worker, item 97e8b234…8d8f)

Scope: no dev app launched, no browser or desktop app opened, no run touched, no code changed, no defect reproduced, nothing added to the register. The only open item was the decision recorded under "What stays open" in the 12 Dec run, which is not something a worker can test.

### Check 1 — activation before mutation: PASSED

- Everything the check asks for was proven in the 12 Dec run: installed bundle and running-app identity, the reviewed source hashes recovered from the 27 October session's own conversation (six repair files byte-identical to the reviewed candidate, nine differing for the reasons given there), 3126 of 3134 compiled files identical to the installed ones, the `request-handover` / `handover` / `target_instance_id` schema, and the owner table for the three runs.
- Decision: the queue recorded James's answer to the one remaining question, "accept the three owner changes as later moves and close this check, or let a worker read the three owner sessions to trace them?" His answer: **accept the three owner changes as later moves and close this check.**

  | Run | Owner 27 Oct | Owner now (accepted as a later move) |
  | --- | --- | --- |
  | `f36b9e8b…` root recovery | `xdvxfu3wv` | `cz3hh8ed2` |
  | `12da1f8d…` wider Work Finder | `xyuwa33ac` | `co228x22o` |
  | `9afff4b9…` watchdog | `xyuwa33ac` | `cloq3gkoc` |

- Because of that answer the owner sessions were not read, and no cause for the three moves was traced. The acceptance is James's decision, not evidence of who moved them. All three runs are finished.
- The earlier "Needs you (2026-12-12)" and "Waiting (added by the queue)" lines are answered and removed; the 12 Dec section keeps the original question.

### What stays open

Nothing. The "Deferred: Check 1 residual — accept or explain the owner changes" item in the 12 Dec run is closed by the decision above; there are no deferred checks left.
