# Codex compaction lifecycle: current-checkout live validation

> If a defect is reproduced, add its evidence and acceptance to
> `docs/plans/livetest-remediation-register.md` in the assigned worktree and record
> implementation status in the active [follow-up plan](2026-10-27-codex-compaction-lifecycle-followup_plan.md).
> Do not extend the historical completed remediation plan. Read
> `docs/plans/livetest-campaign-runbook.md` before running the campaign.

Renumbering: this document's steer defect was first filed as LT-1084, then renumbered to LT-1090 on 2026-11-14 (main had
taken LT-1084 for a different defect). LT-1090 was already the register's Settings route-snapshot exception, so on 2026-12-07
(verifier round 2) the steer defect moved to a freshly reserved **LT-1249** (register index row and detail, the three code
comments, this file). LT-1090 now means only the Settings defect. Evidence folders and older receipts may still say LT-1084 or
LT-1090 for the steer defect.

Current status, 2026-12-07 (round 7, after verifier round 3): the register's LT-1249 index row now links to its own detail
(`#lt-1249`) instead of the Settings defect's `#lt-1090`. The branch tip `ed6b75f43` differs from round 6's `dea467195` only in two
LT-number comments and the unrelated `aio-mcp session set-provider` command, so round 6's live evidence still covers every check;
`npm run checks` and `npm run test:quiet` (4,174 files, 55,343 tests) exit 0 on `ed6b75f43`. See the round 7 section at the end.

Status, 2026-12-07 (round 6, after verifier round 1): **checks 1 to 7 and the three ownership/startup controls have
live evidence on the current checkout** (HEAD `dea467195`, dev-app tree `55048dbb2913…`, real Codex on the test Mac). Round 5's
evidence was for `d9b5f97d4`, and the Codex error path, the Pause runtime, the interrupt handler and the failure-state service
changed after it, so round 6 reran every check on a tree that contains those changes. No defect was reproduced. Residuals still
not observed are listed at the end of the round 6 section. `npm run checks` exit 0; `npm run test:quiet` result is in the round 6
section. Older status below is history.

Status, 2026-12-07 (round 5, superseded by round 6): checks 1 to 7 and the three controls had live evidence on `d9b5f97d4`
(dev-app tree `2cb0e0bc2d8c…`); `npm run checks` and `npm run test:quiet` (4,171 files, 55,310 tests) exit 0 there.

Current status, 2026-11-16 (round 4): **every required check and the three controls now have live evidence on the current
source** (`f0b3c7380`, identical to the branch tip apart from the register), including the full 35-minute watch with the real
30-minute sweep and a non-empty post-steer reply for LT-1249. Residual clauses that were not observed are listed in the round 4
section and are not claimed. `npm run checks` and `npm run test:quiet` (3,715 files, 47,144 tests) exit 0. Earlier status
below is history.

Current status, 2026-11-13 (round 3, after verifier round 2): **not ready to close.** Live evidence exists for checks 1 and
7 on build `951663e02` plus the LT-1249 fix, and for checks 1 to 7 and the controls on `f6b4f0f36`. Neither build is the
reviewed checkout `e6cd6e8bf`. Open, all because they need the isolated app rebuilt from the current checkout (see the
round 3 section): checks 2, 3, 4, 6 and the two controls on the current build (the idle-monitor and the instance header
and composer code changed after the builds they were observed on), and a live non-empty post-steer reply for LT-1249.
Gates are now backed by receipts: `npm run checks` exit 0 and `npm run test:quiet` 3,710 files / 47,079 tests exit 0 on
`e6cd6e8bf` (round 3 evidence folder). Earlier status follows unchanged.

Status: pending, 2026-10-31. These are current-build checks, not new passes inferred
from the older checkpoint's live evidence. The coordinator owns final verification
and document renames.

Plan: [Codex compaction lifecycle follow-up](2026-10-27-codex-compaction-lifecycle-followup_plan.md).
Original clause-by-clause acceptance and historical observations:
[compaction turn visibility](2026-09-24-codex-compaction-turn-visibility_livetest.md).

## Prerequisites and reason for deferral

Use an isolated Electron application rebuilt from the assigned queue checkout,
with an isolated profile and real Codex app-server transport. Enable the Codex
context policy, provider diagnostics/capture and idle hibernation at its normal
30-minute threshold. Record the exact build source, instance/thread/turn, profile,
times and settings. Preserve all provider/app/lifecycle evidence before cleanup.

The historical app was stopped and its profile/build outputs were removed. Its
repaired checkpoint is not an ancestor of the assigned branch. This worker's
automated runtime tests cannot establish current DOM or external-provider behavior.
Browser Gateway health reports `windows-pc` ready with a fresh, deliverable channel;
the preflight selected no matching isolated-app target. This is not a worker outage.
The assigned source checkout and native Electron application are on the Mac;
standing routing instructions prohibit starting/driving that Mac UI in an
unattended queue run. Do not treat the absence of a matching Windows tab as an
extension failure or silently fall back to the Mac. Run these checks once an
isolated current-build app is provisioned on an authorized UI route, or explicit
task-specific Mac permission is supplied. No account password or decision about
product behavior is missing.

## Required current-build checks

1. **Native compaction queue and replay:** raise real Codex occupancy above 75%;
   on a genuine `contextCompaction` item start send one message through the real
   composer. Record the compaction banner/hint and exactly one queue entry. Keep
   real prompt enrichment enabled. Verify one provider delivery on the original
   admission, a delivered original row, no extra enriched admission and exactly
   one final idle edge. Reload only that renderer without another send: no restored
   queue or second provider delivery. Repeat with a later independent queued send.
2. **Configured recovery:** above 80% real occupancy, trigger the actual configured
   recovery action. Record the Harness interruption notice, native compaction and
   an actual assistant continuation on the same thread, continuous busy followed
   by one idle, and no lifecycle error or `Codex error:` bubble. Distinguish a
   deliberately invoked configured action from automatic policy selection.
3. **Truthful meter:** observe header and composer DOM before/during/after both
   inline and genuinely new manual compaction. Preserve the last nonzero reading
   as estimated until the next native usage event, then verify measured replacement.
   Verify provider-compacted wording and enabled Recover context. Record missing
   readings honestly; no fabricated zero and no reused-boundary substitute.
4. **Full wall-clock watch:** keep a genuine provider compaction active for at least
   35 minutes, without altering Harness clocks, notification contents, thresholds
   or watchdog constants. If using a controlled provider-process hold, label it,
   identify the owned process group and arm an independent resume failsafe. Sample
   busy status, active capture, thread/turn and provider liveness throughout. A
   normal idle control must hibernate on the actual 30-minute scheduled sweep while
   the target stays active. After genuine completion, observe the next normal sweep
   considering the target with its reset idle clock and no compaction inhibitor.
   Do not claim natural 35-minute backend computation or later target hibernation
   without observing it.
5. **Diagnostics:** retain policy records with trigger/action/reason/occupancy,
   actual action requested/acknowledged/observed/none/skipped proof, and paired
   provider-compaction app/lifecycle records with instance/thread/turn, trigger,
   duration and terminal outcome. No provider-capture join may be needed for the
   direct lifecycle proof.
6. **Conditional backoff:** run the real send-during-compaction scenario. If the
   Compact rejection branch is not naturally reached, label controlled IPC fault
   injection, scope it to the disposable instance and restore it afterwards.
   Verify 15-second attempt spacing, bounded retries and one actual later delivery,
   with no retry storm or failure notice. Keep missing exhaustion coverage explicit.
7. **Automated steer attribution:** invoke the actual configured policy steer on
   an ongoing task, capture developer-role provenance and Harness-authored notice,
   then inspect the subsequent real response/handoff. The original task continues
   and no user-authored stop or scope change is invented.

## Ownership and startup controls

- Lose only the renderer after promotion and before send. Keep the same main
  process alive, wait the genuine five-minute reservation window and allow normal
  restored drainage. The original unsent row must deliver once without a manual
  sweep or aged timestamps; reloading after delivery must not replay it.
- Queue a real local mode reply while Pause is active, then resume. The local
  handler consumes it once and settles the original row; after renderer reload,
  watch beyond five minutes and verify no raw-reply provider dispatch. Clearly
  label any seeded mode request; preserve native command and Pause/cancel behavior.
- Start an isolated fresh profile with normal main/context-worker startup. Verify
  successful migration/WAL initialization without source/database edits. Preserve
  startup logs and stop only owned processes.

## Retention and cleanup

Write a clause-by-clause report, append-only command receipts, provider/lifecycle
slices and a SHA-256 seal outside scratch before deleting owned profiles, compiled
outputs, caches or temporary helpers. Restore settings, remove observers and
verify recorded owned processes/ports have stopped. Preserve the worktree's
dependency install for the independent verifier. Record failures and superseded
attempts explicitly; do not convert deferred checks into passes.

## Evidence run — 2026-11-13 (resumed queue worker, round 1: live checks on build `f6b4f0f36`)

> Round 1 tested `f6b4f0f36`, not the later HEAD `951663e02`. Its check 7 outcome below (open, LT-1249) is superseded by
> round 2 at the end of this document. Its `seal.json` is superseded by the round 2 seal. Text below is left as written.

**Outcome: checks 1, 2, 3, 4, 5 and 6 and the three ownership/startup controls pass with new evidence on
this branch's build. Check 7 is only partly met: provenance, the Harness notice and continuation pass, but
Codex's reply to the steer is lost from the transcript and the session reads idle early. That is filed as
LT-1249 and check 7 stays open.** No commit, branch, worktree, stash or completed-name rename was made.
All times are Unix milliseconds unless written as clock times (local, 19:00–20:00 on 2026-11-13).
Mac use was authorised for this task only (James's recorded answer); no other computer was touched.

Durable evidence (kept): [2026-11-13-livetest](2026-10-27-codex-compaction-lifecycle-followup_evidence/2026-11-13-livetest/).
`command-receipts.ndjson` is append-only (each probe's source, start/end, exit code, result). `REPORT.md`
there is the same account; `seal-pre-cleanup.json` and `seal.json` hold SHA-256 hashes; `sources/` holds
every probe script.

### Source, build and environment

- Worktree `queue/2026-10-27-codex-compaction-li-682cdf` at `f6b4f0f36` (branch tip; it already holds the
  repair delta). `npm run build:main` exit 0 at 19:03. Renderer served by `ng serve --configuration
  development --port 4607` from this worktree (port 4567 belongs to another checkout's server, so
  `PORT=4607` was passed to Electron). Plain `npx electron .` exited at once with an empty log; launching
  the Electron binary with `--no-sandbox --disable-gpu --js-flags=--max-old-space-size=8192` worked.
- Isolated app: `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-ce682cdf`, renderer CDP 9607, main inspector 9229
  (opened with SIGUSR1). `identity-result.json`: main pid 37444, cwd = this worktree, profile as above,
  `isPackaged:false`, HEAD `f6b4f0f36`. Real Codex CLI 0.169.0, model `gpt-5.6-sol`; context windows were
  258,400 for some sessions and 475,000 for others (assigned by Codex per session).
- Every renderer probe enabled focus emulation first (`Emulation.setFocusEmulationEnabled` +
  `Page.setWebLifecycleState`); every DOM sample records `hidden:false`; no forced change detection.
- Settings changed in the disposable profile only (originals in `instrument-result.json`, profile deleted
  at the end): `pauseOnVpnEnabled` true → false (a fresh profile showed "Paused for VPN: outgoing provider
  traffic is blocked" because Tailscale is up on this Mac; real Codex needed that off), Codex context
  evidence mode off → `enforce`, `auxiliaryLlmEnabled` true → false, default working directory = this
  worktree. Idle hibernation stayed at its normal 30 minutes; no Harness clock, threshold, retry limit,
  provider event or timeout constant was altered. Prompt enrichment (RLM retrieval) stayed at its default.
- Onboarding: chose "Use this Mac as the main Harness" in the real UI.
- Occupancy was built with real volume sends (`electronAPI.sendInput`, up to 489,039 characters, below the
  500,000 IPC cap). Codex starts its own inline compaction after a turn whose real usage reaches about 75%
  (193,814 of 258,400 = 75.005% here). The first volume sends of the run compacted before any hold was armed;
  those are preparation, not evidence, and the sessions involved were re-used only after re-arming.
- Provider holds: the owned direct app-server process group (`childPid`, verified `transport:'direct'` and
  `app-server` in `spawnargs`) was `SIGSTOP`ped on the genuine `item/started(contextCompaction)` event and
  `SIGCONT`ped by an in-app timer or by me. This is controlled silence, not a claim about natural duration.
  The 35-minute watch had a separate 36-minute failsafe (not used).

### Check 1 — PASS (one residual clause stated below)

Instance `x7nv0g1er`, thread `01a1d651-6741-71d2-b164-583a8162b82e`.

- **Send A.** Real usage 193,814 / 258,400 (75.005%) at turn `01a1d657-88bf-76e0-a38d-1e0629efcf54`;
  inline `contextCompaction` item started `1794597427157`, group held until `1794597476024` (48.9 s). Text
  `Reply QUEUE_ACK_A only…` went through the real composer (`Input.insertText` + `Enter` key events,
  `1794597461323`–`336`). DOM at `1794597464536`: composer hint "Compacting the conversation… your message
  will send afterwards", banner "Codex is compacting context / Messages will remain queued…", **one** queued
  message; main readback: admission `1bc2f3ae` state `queued`, 56 characters. After release: compaction
  completed `…479393`, `turn/completed` `…479439`, main `busy` with `queuedInputReadyId=1bc2f3ae`
  `…479438`, one provider `userMessage` `…479920`, reply `QUEUE_ACK_A` `…481921`, **one idle edge**
  `…482184` (the only idle after the compaction started `…427157`), admission `delivered` `…482184`.
  No retry error, failure notice or `Codex error:` row.
  DOM timeline (`check1-A-dom-timeline.json`): 499 samples, 0 hidden, max queue badge 1, 209 compacting-hint
  samples, 0 failure-notice, 0 `Codex error:` samples, "Recover context" enabled throughout.
- **Reload.** Renderer only, at `1794597552974`, no new send: after 48 s the queue was empty, the provider had
  one delivery of that text, the admission set was unchanged and no state event followed.
- **Send C (later independent send).** Same instance after a second 75%+ fill; hold `1794597738208`–
  `…755782` (17.6 s); sent through the composer (`Row 1439: … Reply QUEUE_ACK_B only…`, text chosen to look
  retrievable; the reply token was meant to differ but reused `QUEUE_ACK_B`, so counts below are limited to
  the window). DOM: 77% meter, banner, one queued message; admission `68cd030b` `queued` (156 chars).
  After release: compaction completed `…759215`, busy handoff `…759224`, **one** provider `userMessage`
  `…759578`, reply `…761337`, one idle edge `…761787`, admission `delivered`. DOM timeline
  `check1-C-dom-timeline.json`: 310 samples, 0 hidden, queue badge 1, 85 compacting samples, 0 failure
  notices. Reload at `…812469`: after 53 s no queue and no second delivery (`ack-count-result.json`).
- The instance's admissions are exactly three: A (delivered), an earlier **idle** send of the reused token
  (`aa04bf61`, sent at `…702812` when nothing was compacting, not counted as evidence) and C (delivered). No
  extra "enriched" admission appeared for A or C.
- **Residual (not claimed):** the provider payloads of the two queued deliveries began with the raw text and
  no `[Retrieved Context]` block, and the log shows no RLM injection at their delivery time (retrieval logged
  "already shown, same topic or session cap"). Enrichment was enabled and did attach blocks to the volume
  sends, so the "no extra enriched admission" clause holds, but I did not observe an enriched queued
  dispatch. Before the compaction began, the preparation turn also showed a brief idle (`…427048`) then busy
  (`…427154`) because the final-answer timer fires 250 ms after the answer and the compaction item starts
  later; this is outside the queued-send window and the busy handoff covered it.

### Check 2 — PASS (configured action deliberately invoked)

Instance `x992goi73`, thread `01a1d663-e757-7301-86ca-e54645b08006`. Real native usage at `1794598360286`
was **217,153 / 258,400 (84.04%)**, turn `01a1d665-cb52-7940-9127-b9d3f6ecf5bd`. A listener on that real
`thread/tokenUsage/updated` notification invoked the actual configured executor
(`getProviderActionExecutorForInstance(id).execute('controlled-recovery')`): `executed / acknowledged`.
Requests recorded: `turn/interrupt` `…360287`, `thread/compact/start` `…360399`, `thread/inject_items`
`…366616`. Native compaction turn `…d550…` started `…360439`, completed `…366615` (6.2 s); continuation turn
`01a1d665-eda5-7bb0-a710-26259bf6c6c4` started `…366648`, real assistant reply `VOLUME_READY` `…368644`, then
the Harness notice "Codex's conversation was getting long, so Harness had it shortened and asked Codex to
carry on." Status: one `busy` `…357838`, one `idle` `…368649`, no idle between. Proof stages (requested,
acknowledged, observed for controlled-recovery, native-compaction, same-thread-continuation) are in
`rec-main.ndjson`. No error output; DOM 328 samples, 0 `Codex error:`. **This was a deliberate invocation;**
the automatic policy never chose an action (see check 5).

### Check 3 — PASS

- **Inline.** `rec`: 62% → 84% → banner → 38% → 36%; boundary "Codex compacted its own context (was 84%)".
  Run A 75% → 36%; run C 77% → 38%; a popover run on `x7nv0g1er` showed 79% (203,762 / 258,400) → banner →
  **measured** 96,972 / 258,400 (38%) at "Codex compacted its own context (79% → 38%)" → 98,378 after the
  next turn (`check3-inline-D-dom-timeline.json`). Inline compaction delivers its own post-compaction usage
  inside the compaction turn, so no estimate was needed and none was shown; that is stated, not hidden.
- **Genuinely new manual compaction (two fresh sessions, each never compacted).** `x231btlt0`: measured
  31,726 → `compactInstance` (native, blocking; the call returned after 13.4 s, the compaction itself took 9.4 s; `item/started`/`completed(contextCompaction)` in
  `man-main.ndjson`) → popover **`~31,726/258,400 (~12%)`** (`source awaiting-post-compaction-usage`,
  `isEstimated:true`) with the compacting banner during the call → next native usage **33,558 (13%)**, no
  `~`. `xjvsh0813` (475,000 window): 35,435 (7%) → banner `…138812` → `~35,435/475,000 (~7%)` `…149312` →
  measured 35,912 (8%) `…177062` (`check3-man-B-dom-timeline.json`). "Compacted in place (7% → 7%)" and
  "Recover context" (enabled in every sample) were present. No zero or placeholder reading appeared.
- Where it shows: in this build the composer ring shows only the measured percentage; the `~` estimate
  marker appears in the "Context details" popover (the header has no context bar). The main process
  published a transient `thread-compacted` estimate (36,890 / 40,384) on the idle event about 100–190 ms
  before the preserved last reading replaced it; the 250 ms DOM samples never showed it.

### Check 4 — PASS (with one wording difference on "active capture")

Target `x5pf68uzo`, thread `01a1d651-6900-74c2-8585-f55c5f7becad`, turn
`01a1d656-0f2d-7371-8076-ca4308fd8593`, real usage 198,611 / 258,400 (76.9%). The owned group was held on
the genuine item start at **19:15:30.981 (`1794597330981`)**; automatic resume `1794599431997` after
**2,101,016 ms (35 min 1.016 s)**, reason `35-minute-observation-finished`, no failure flag, failsafe cleared.
Idle control `x6sxtg5fy` (idle since `1794597031506`).

1. **Full duration.** 108 samples at about 20 s (max gap 20.2 s) from elapsed 0 to 2,084,257 ms: every one
   `busy`, same thread, same compaction turn ID, provider alive; no intervening idle, error, hibernation or
   restart (`long-inline-watch.ndjson`). The 900 s notification watchdog did not trip.
   **Wording difference:** `activeTurnId:null`, `hasActiveTurn:false` in all 108 samples. The turn's capture
   had already closed (final-answer inferred completion `…330538`) before the compaction item started
   (`…330981`); busy was held by the retained-busy handoff and the compaction controller's compaction ID, not
   by an open capture. The 2026-10-27 run saw an open capture because its compaction began first. The
   sampled facts are reported as they were; whether "active capture" must mean an open capture is left to
   the verifier.
2. **Normal-threshold control.** The actual scheduled sweep logged `Auto-hibernating idle root session` for
   `x6sxtg5fy` at `1794598856162` (`idleMs:1824654`, `idleMinutes:30`), hibernated `…856849`, while the
   target stayed busy under the same compaction. No aged timestamps, forced callback or reduced setting.
3. **Genuine completion.** Compaction `item/completed` `…599437777`, `turn/completed` `…437793`; lifecycle
   `provider-compaction completed` duration **2,106,810 ms** (`outcome:settled`, trigger `self-managed`);
   status `idle` `…437793`, lastActivity reset, compaction ID cleared, provider alive, no error row.
4. **Normal consideration resumed.** Every sweep during the hold omitted the busy target
   (`candidate-proofs.ndjson`: `targetInput:null`, compaction ID present, no inhibitor, no turn-ending).
   The first sweep after completion (19:51:13, `1794599473036`) received the target as `idle`, `idleMs`
   35,243, threshold 1,800,000, no compaction ID, no inhibitor, no turn-ending marker, and correctly did not
   select it. **Not observed:** the target's own later 30-minute hibernation (it would fall about 20:21).
   Controlled silence, not natural 35-minute backend computation.

### Check 5 — PASS

`app-log-scoped.jsonl` (scoped to this run's instance IDs) holds 159 `ContextSafetyPolicy` decisions with
instance, trigger (`manual`), action (`none`), reason (`NO_ACTION`) and occupancy. `ProviderContextAction`
rows: `controlled-recovery executed/acknowledged` (`x992goi73`), `steer-turn executed/acknowledged` twice
(`x2brmqwql`). A third deliberate call on an idle session returned `skipped / proof none / TURN_NOT_ACTIVE`
(`exec-skip-result.json`). Proof stages requested/acknowledged/observed are in `rec-main.ndjson`.
`lifecycle-scoped.ndjson` (the profile's own `logs/lifecycle.ndjson`) has paired `provider-compaction`
started/completed rows with instance, thread, **top-level `turnId`**, trigger, duration and outcome (for
example the 35-minute pair: started `…330979`, completed `…599437789`, 2,106,810 ms, `settled`; manual
pairs have trigger `policy`). No provider-capture join was used. The automatic policy never selected an
action in this run; Codex inline compaction bypasses it, so only the deliberately invoked actions above
carry action proof.

### Check 6 — PASS (injected branch labelled; exhaustion not covered)

The real send-during-compaction scenario is check 1: the main process holds the message, so the renderer
never hit the Compact rejection. To exercise that branch, a **labelled test-only wrapper** on the renderer's
`IpcFacadeService.sendInput` (scoped to instance `x231btlt0` and one nonce, all other calls untouched)
returned `failed to submit turn input: ActiveTurnNotSteerable { turn_kind: Compact }` for five attempts,
then passed through. Attempts at `1794598761756`, `…776860`, `…791962`, `…807066`, `…822169`, `…837270`; gaps
**15,104 / 15,102 / 15,104 / 15,103 / 15,101 ms**; attempt 6 was really delivered (one provider `userMessage`
`…837416`, one reply `BACKOFF_ACK_Y` `…838564`). The message stayed queued in the UI throughout; 0 failure
notices, 0 `Codex error:` samples over 431 DOM samples. The wrapper was removed and the facade function
confirmed identical to the original (`backoff-restore-result.json`). The 12-attempt limit was not exhausted.

### Check 7 — PARTIAL, OPEN: LT-1249

Instance `x2brmqwql`, thread `01a1d661-a4e4-7fc1-810c-80df4e067057`. (A first attempt asked for a shell
command; Codex answered that the sandbox blocked the shell, so no command ran and no steer fired:
`steer-main.attempt1-sandbox-blocked-shell.ndjson`. It is not evidence.) With a tool-free list task, the
actual configured executor (`execute('steer-turn')`) ran on the first `agentMessage` start of an active turn,
twice. Passing: the request was `thread/inject_items` with a **developer-role** item that says "Harness
context policy (automated; this is not a message from the user)… The user has not asked you to stop, pause,
or change task"; the executor returned `executed / acknowledged`; the transcript gained the Harness-authored
system notice (`internalInput.actor:harness`, `source:context-policy`, text "…This was an automated
instruction, not a message from you."); no policy text appeared as a user message; the original list task
continued and completed (120 and 100 items). **Failing:** in both runs the final answer completed, status
went idle about 250 ms later, yet Codex kept the same turn open and wrote a second `agentMessage` ("The full
list of 120 different tree species is complete." / "The complete list of 100 different bird species is
finished.") and only then sent `turn/completed` (2.7 s and 7.5 s after the idle edge). The reply to the
steer never reached the transcript. Filed as LT-1249 (register, this branch; root cause:
`steerActiveTurn` does not set `steeredInputAccepted`, so the 250 ms inferred completion still fires).
Sources: `steer-main.run1.ndjson`, `steer-main.run2.ndjson` (`steer-main.ndjson` is a mixed stream that also
holds a superseded observer's writes), `steer-state-run1/2-result.json`, `steer-buffer-run2-result.json`.

### Ownership and startup controls — all three PASS

- **Renderer lost after promotion, before send.** Instance `x992goi73`. Busy-making list sent, then
  `OWNED_ACK_Q` queued through the composer (admission `e1dbb39f`, queued `…945022`). A labelled test-only
  wrapper made the renderer's send for that nonce never complete; the renderer promoted the row (`promoting`,
  updated `…961857`) and called the hung send (`hang-state-result.json`), so the provider received nothing.
  Only the renderer was then reloaded (`1794598990248`; main pid unchanged, which also removed the wrapper).
  The restored renderer showed the queued entry; the row stayed `promoting` and nothing was delivered for
  **300.9 s**; at `1794599262758` (promotion + 5 min 0.9 s, `STALE_PROMOTION_RECLAIM_MS` is 300,000) it was
  reclaimed and delivered **once**: one provider `userMessage` `…262842`, admission `delivered`
  `…264575`, same admission ID, no manual sweep, no aged timestamps. A second renderer reload (`…389370`)
  left no queue and no second delivery (`owned-main.ndjson`).
- **Local mode reply while Pause is active.** Seeded (labelled "SEEDED BY LIVE TEST (not a model-generated
  request)", id `lt-seeded-mode-1794599543998`) a pending `switch_mode` request on `x231btlt0`; Pause on
  (`…545984`); typed `not now` in the composer: queued under Pause (admission `dad2027b`); Resume
  (`…559356`): the local handler consumed it once ("You said no: SEEDED BY LIVE TEST", request declined,
  admission `delivered` `…559596`), and Harness then sent the declined-request response into Codex as its
  normal turn (Codex replied with an unrelated stale token). The raw text `not now` was never dispatched to
  the provider. Renderer reloaded `…599600`; watched to `…599936` (**335 s**): no provider `userMessage`,
  no pending request, admission unchanged (`mode-main.ndjson`). Native command: a typed `/compact` ran the
  local compaction path with no provider message. Pause/cancel: with Pause on, a queued message cancelled
  with ×, then Resume, ended `cancelled` and was never delivered.
- **Fresh profile startup.** The disposable profile started cold: `Context worker started`
  `19:07:09.979`, `Work controls initialized` `19:07:10.025`, no migration or `database is locked`
  error. `rlm.db` and `conversation-ledger.db` read back (read-only `sqlite3`) as `journal_mode=wal`
  with their migration tables present; no source or database edit. Environmental noise seen at startup:
  `Thin-client WebSocket` could not bind port 4880 (in use by another Harness), `spawn EPERM` from the
  leftover-process sweeper (`ps` is blocked in this sandbox), and `RendererEventValidation` rejecting a
  `cli-update-pill:delta` payload with an unrecognised `waitingSessionCount` key. Not caused by this change.

### Not tested, and why

Natural (uncontrolled) 35-minute backend computation; the target's later 30-minute hibernation after
completion; exhaustion of all 12 compaction-rejection retries; an enriched queued dispatch (see check 1);
the automatic policy choosing an action for Codex (inline compaction bypasses it). The full test suite and
the project gates were not run: no source was changed. A worker's `npm run build:main` regenerated the
tracked file `src/main/cli/adapters/codex/generated/app-server-protocol.gen.ts` for the installed Codex
0.169.0; that artefact was reverted to HEAD.

Five probes in `command-receipts.ndjson` have a non-zero exit. All were my own probe mistakes and were
retried: a script without an async wrapper (`goto-workspace.js`), a session-row selector that missed
(`select-man.js`), a stale page global after a renderer reload (`dom-now.js`), `arm-ui.js` run while that
session had been auto-hibernated by the 30-minute sweep (the next volume send woke it and the compaction
that followed was captured by the popover run only), and a main-process helper called in the renderer
(`resume-ui.js`). None is product evidence; the receipts are kept as written.

### Deferred check — Check 7 repeat after the LT-1249 fix

Done in round 2 (last section): the fix is in this tree and check 7 was repeated on a rebuilt app.

### Cleanup

See `cleanup-receipt.json` and `seal.json` in the evidence folder: sessions terminated (all seven,
automations empty), the dev app and its renderer server stopped, `/tmp/aio-lt-queue-ce682cdf`, `dist/`,
the Angular cache and `_scratch/lt-ce682cdf` removed after the report, receipts and seal were written.
`node_modules` was left in place.

## Evidence run — 2026-11-13, round 2 (verifier round 1 fixes, build `951663e02` plus the LT-1249 fix)

Evidence: [2026-11-13-livetest-round2](2026-10-27-codex-compaction-lifecycle-followup_evidence/2026-11-13-livetest-round2/)
(`REPORT.md`, append-only `command-receipts.ndjson`, `sources/`, `seal.json`). No commit, branch, worktree, stash or
completed-name rename. Mac use authorised for this task only.

- **Build.** Worktree HEAD `951663e020ecd4c9d761aa09ae73fe05917a7dcf` plus the uncommitted LT-1249 change
  (`identity-result.json`). `npm run build:main` exit 0, isolated profile `/tmp/aio-lt-queue-ce682cdf`, CDP 9607, fresh
  profile onboarding through the real UI, focus emulation on, real Codex CLI 0.169.0.
- **Fix (verifier finding 1).** `CodexAppServerThreadRuntime.steerActiveTurn` now marks the turn as having accepted
  steered input and cancels a pending inferred completion (`markSteeredInputAccepted` in `app-server-types.ts`, shared
  with `steerProviderTurn`). Register: LT-1249 row now reads fixed-in-tree with detail and anchor `#lt-1249` (finding 3:
  the row had pointed at `#lt-1030`).
- **Check 7 — PASS on this build, one live residual.** Five tool-free list tasks on `xu28o447f`, each with the configured
  `steer-turn` executor run on the first `agentMessage` start: developer-role `thread/inject_items`, executor
  `executed / acknowledged`, Harness-authored system row, no policy text as a user message, original task completed.
  Status stayed busy until the provider's own `turn/completed` in 5 of 5 runs (idle 3 to 16 ms after it; 1.1 to 6.3 s after
  the final answer, where round 1's build went idle 250 ms after the final answer). **Residual:** in all five runs Codex's
  message after the steer was empty, so a non-empty live reply to the steer was not observed. That path is proven by the
  adapter regression (`codex-cli-adapter.app-server.spec.ts`, fails on the old source with the reply missing) and not by
  Codex itself.
- **Check 1 repeated on this build — PASS.** Instance `x9ruivbya`; real usage 95.7%, inline compaction held 22.5 s with
  the owned provider process group stopped; one message sent through the real composer showed the compacting hint, the
  banner and exactly one queue entry; after release one provider `userMessage`, `QUEUE_ACK_A` reply, one idle edge,
  admission `delivered`; renderer-only reload left no queue and no second delivery. DOM timeline: 838 samples, 0 hidden,
  0 failure notices, 0 `Codex error:`, Recover context enabled, meter 96% to 38% with the provider-compacted boundary.
  Paired `provider-compaction` lifecycle rows (30,467 ms, `self-managed`) and policy records were retained; fresh-profile
  startup showed no migration error and both databases in WAL mode.
- **Finding 4 (evidence at an older build).** The round 1 section is relabelled as `f6b4f0f36`. Checks 2, 3, 4, 6 and the
  two controls were not re-run on `951663e02`. [Round 3 correction: this sentence was wrong. `src/main/instance/lifecycle/idle-monitor.ts`, which check 4 exercises,
  changed hibernation and recovery guards after `f6b4f0f36`, and the instance header and composer renderer files changed
  again after `951663e02`; the argument from the diff does not hold, so those checks have no live evidence on the current
  checkout.] Not run: the natural 35-minute backend compaction and the
  target's own later hibernation, the 12-attempt backoff exhaustion, an enriched queued dispatch, and automatic policy
  selection of an action (all as stated in round 1).
- **Finding 2 (seal).** Round 1's `seal.json` did not match because `REPORT.md` and `cleanup-receipt.json` were edited
  after it was written. This round's `seal.json` is the last file written, covers both evidence folders and excludes itself.
- **Gates.** `npm run checks` reported exit 0 (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main,
  build:renderer) with **no receipt kept**; superseded by round 3. The first run failed `check:ts-max-loc` (the runtime file was 708 lines against 700) and `typecheck:spec`
  (a timer type in the new test); both fixed and rerun. Focused tests: `app-server-thread-runtime.spec.ts` 23 passed,
  `codex-cli-adapter.app-server.spec.ts` 98 passed. Full suite `npm run test:quiet`: 3,709 files and 47,071 tests passed (reported in the round 2 REPORT.md only; **no command
  receipt was kept**, so this figure is superseded by the round 3 receipts below).
- **Cleanup.** Both sessions terminated; the dev app (pid 84158) and the renderer server (pid 83163) stopped and their
  ports (9607, 4607, 9229) confirmed free; `/tmp/aio-lt-queue-ce682cdf`, `dist/` and `.angular` removed. `node_modules`
  kept.

## Evidence run — 2026-11-13, round 3 (verifier round 2 fixes, checkout `e6cd6e8bf`)

Evidence: [2026-11-13-livetest-round3](2026-10-27-codex-compaction-lifecycle-followup_evidence/2026-11-13-livetest-round3/)
(`command-receipts.ndjson`, `npm-run-checks.log`, `npm-run-test-quiet.log`). No app was started this round, no commit,
branch, worktree, stash or completed-name rename.

- **Finding 2 (gates without receipts) — fixed.** Both gates were rerun in the worktree on HEAD `e6cd6e8bf` through a
  wrapper that appends a receipt (command, cwd, HEAD, start, end, exit code, raw log) to `command-receipts.ndjson`:
  `npm run checks` exit 0, all seven steps passed (typecheck 18 s, typecheck:spec 17 s, lint 32 s, check:ts-max-loc,
  check:ui-hints, build:main 1 m 2 s, build:renderer 31 s; ran on the Windows PC, 2 m 58 s);
  `npm run test:quiet` exit 0, 3,710 files and 47,079 tests passed (Windows PC, 7 m 21 s). `dist/` and `.angular` were
  absent afterwards; `node_modules` kept.
- **Finding 1 (LT-1249 claimed fixed) — corrected.** The register row and detail now say: fix in tree and covered by the
  adapter regression; busy held to the real `turn/completed` in 5 of 5 live runs; **post-steer reply in the transcript
  not observed live** (all five post-steer messages were empty). The register acceptance line is marked not met.
- **Finding 3 (check 4 stale after idle-monitor change) — not rerun.** Needs the isolated app rebuilt from `e6cd6e8bf`
  and a genuine 35-minute compaction plus a 30-minute scheduled sweep. The verifier recorded this as needing James's
  task-specific permission to drive the Electron app on the Mac (or a provisioned current-build app on a browser
  computer); I did not work around that. My own round 2 claim that the diff left these checks unaffected is withdrawn above.
- **Finding 4 (renderer evidence older than the header and composer changes) — not rerun.** Same reason; checks 3 and 6 and
  the renderer-lost and local-mode-reply controls, plus check 2, need a live repeat on the current checkout.

### Deferred check — Full wall-clock watch and idle-hibernation sweep on the current build

Steps: rebuild and launch the isolated app from the current checkout (`AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-ce682cdf`,
CDP 9607, focus emulation on), then repeat check 4 exactly as written above (owned provider process group hold with a
resume failsafe, 35 minutes sampled, idle control hibernating on the real 30-minute sweep, next sweep considering the
target after completion). Expected result: busy and active capture throughout, no early hibernation of the target, the
control hibernates on the scheduled sweep, the target is considered with a reset idle clock and no compaction inhibitor
after completion. Why deferred: the verifier requires task-specific permission to drive the app on the Mac (or a
provisioned current-build app on a browser computer) for this round, and `idle-monitor.ts` changed since the evidence.

### Deferred check — Renderer-facing and configured-recovery checks on the current build

Steps: with the same app, repeat checks 2, 3 and 6 and the two ownership controls (renderer lost before send, local mode
reply under Pause) on the current checkout. Expected result: as in the required checks and round 1 outcomes (truthful
meter with estimated then measured readings, provider-compacted wording, Recover context enabled, 15-second backoff
spacing with one later delivery, original row delivered once, no raw-reply provider dispatch). Why deferred: same
permission boundary; the instance header and input panel changed after the builds that were observed.

### Deferred check — Live non-empty post-steer reply (LT-1249)

Steps: on the current build, run the configured `steer-turn` executor on a tool-free task where Codex writes a further
message after the steer and look for that text in the transcript. Expected result: the post-steer message is non-empty,
appears in the transcript, and status stays busy until the provider's `turn/completed`. Why deferred: five live runs
produced empty post-steer messages; this needs the app and a prompt that makes Codex answer the steer, or James
accepting the adapter regression as sufficient.

## Evidence run — 2026-11-16, round 4 (checkout `f0b3c7380`, isolated app, real Codex 0.169.0)

Evidence: [2026-11-16-livetest-round4](2026-10-27-codex-compaction-lifecycle-followup_evidence/2026-11-16-livetest-round4/)
(`REPORT.md`, append-only `command-receipts.ndjson`, `gate-receipts.ndjson`, `sources/`, `seal.json`). No commit, branch,
worktree, stash or completed-name rename. Mac use was authorised for this task only (James's recorded answer). This round
supersedes the three "Deferred check" sections at the end of round 3: all of them were run.

**Outcome: checks 1 to 7 and the three ownership/startup controls have live evidence on the current source. Residual
clauses that were not observed are listed at the end of this section and are not claimed.** The write-up was finished by a
second worker session after the first one (which ran the app, 14:04 to 15:13 UTC) stopped before reporting; it re-derived
every figure below from the retained probe output, and it ran no app of its own.

### Source, build and environment

- Worktree HEAD `f0b3c7380adff2c72977b1fe818dae1e144dd946` when the app ran (`identity-result.json`: main pid 45857, cwd = this
  worktree, `isPackaged:false`, profile `/tmp/aio-lt-queue-ce682cdf`). The branch tip is now `be61dd225`; the only file
  that differs between the two is `docs/plans/livetest-remediation-register.md`, so the running source is the current
  source.
- `dev-app.js start` exited 75 (`dev-app-start-exit75.log`: test Mac load 26 on 10 processors), so the app ran on this Mac,
  as the runbook and James's recorded answer allow. Renderer served by `ng serve` on 4607 (port 4567 belongs to another
  checkout), CDP 9607. Focus emulation on for every probe (`hidden:false` in every DOM timeline). Real Codex 0.169.0;
  context windows 258,400 or 475,000 as Codex assigned them per session.
- Settings changed in the disposable profile only and recorded with originals (`instrument-result.json`,
  `final-runtime-result.json`): `pauseOnVpnEnabled` true to false (Tailscale is up here and blocked provider traffic),
  Codex context evidence mode off to `enforce`, `auxiliaryLlmEnabled` true to false, default working directory = this
  worktree. Idle hibernation stayed at 30 minutes with the 60-second sweep (`hibernation` in `instrument-result.json`);
  no Harness clock, threshold, retry limit, notification constant or watchdog was altered. Prompt enrichment stayed on.
- Occupancy was built with real volume sends. A provider hold means the owned direct `codex app-server` process group
  (`childPid` 63137, verified direct transport) was `SIGSTOP`ped on a genuine `item/started(contextCompaction)` and
  `SIGCONT`ped by an in-app timer. It is controlled silence and is labelled as such.

### Check 1 — PASS (residual stated)

Instance `xgym26ow7`, thread `01a1e4b5-94d9-7361-86e6-980483a2c6b5`.

- **Send A.** Real inline compaction (trigger `self-managed`) started `1794838567898`, provider group held 16.5 s
  (`…567899` to `…584423`), completed `…595001` (27,104 ms). The text `Reply QUEUE_ACK_A only…` went through the real composer
  (`Input.insertText` plus Enter key events) during the compaction. DOM (`check1-A-dom-timeline.json`): 271 samples, 0
  hidden, compacting hint and banner in 109, maximum queue badge 1, 0 failure notices, 0 `Codex error:`, Recover context
  enabled in every sample, meter 42%, 82%, 38%, 37% with "Codex compacted its own context (82% → 38%)". Main readback
  (`ui-main.ndjson`): admission `0fbea38d` queued `…575283`; one provider `userMessage` in the turn that followed the
  compaction turn (`…595202`); reply `QUEUE_ACK_A` `…598632`; **one idle edge** (`…598634`, the only idle after the
  compaction began `…567898`); admission `delivered` `…598634`. No extra admission.
- **Reload.** Renderer only (`1794838630640`), no new send: queue empty, no second provider delivery, no state event
  afterwards (`ack-count-result.json`: `idleEdgesAfterReload: []`).
- **Send C (later independent send).** Second fill, compaction `…702150` held 14.8 s, completed `…726359` (24,210 ms);
  admission `ac31489f` queued `…702773`; DOM 245 samples, 98 compacting, max queue badge 1, 0 failures; one provider
  `userMessage` `…726530`, reply `QUEUE_ACK_C`, one idle edge `…729610`, admission `delivered`. Renderer reload
  `…757239`; `ack-count-result.json` (`…807404`) shows one provider message for C and both admissions delivered.
- **Residual (not claimed):** both queued deliveries reached Codex as the raw 56-character text with no `[Retrieved Context]`
  block, while the volume sends in the same instances did carry one. Enrichment was enabled and no extra enriched
  admission appeared, but an enriched queued dispatch was not observed.

### Check 2 — PASS (configured action deliberately invoked)

Instance `xlgmstz9f`, thread `01a1e4b5-9484-75a3-86e0-c306cbf747c2`. Real native usage 213,294 / 258,400 (82.5%) at
`1794839157946` on turn `…0790…`. The configured executor (`execute('controlled-recovery')`) returned `executed /
acknowledged`. Requests: `turn/interrupt` `…157946`, `thread/compact/start` `…158066`, `thread/inject_items` `…162638`.
Native compaction turn `…1d33…` started `…158113`, completed `…162637` (4.5 s); continuation turn `…2f1e…` produced the real
assistant reply `VOLUME_READY` `…166785`, then the Harness notice "Codex's conversation was getting long, so Harness had it
shortened and asked Codex to carry on." The Harness interruption notice and compaction rows are in `rec-state-result.json`.
Status: one `busy` `…152508`, one `idle` `…166789`, none between. Proof stages (requested, acknowledged, observed for
controlled-recovery, native-compaction, same-thread-continuation) are in `rec-main.ndjson`. DOM 324 samples, 0 `Codex
error:`, 0 failure notices, Recover context enabled throughout. This was a deliberate invocation; the automatic policy
never chose an action (see check 5).

### Check 3 — PASS

- **Inline.** Meter 82% to 38% (check 1 A) and 77% to 38% (check 1 C), 83% to 38% to 36% (check 2), each with the
  provider-compacted wording ("Codex compacted its own context (82% → 38%)") and Recover context enabled. Inline compaction
  delivers its own post-compaction usage inside the compaction turn, so no estimate was needed and none was shown.
- **Genuinely new manual compaction.** Sessions `xlgmstz9f` (258,400 window) and `xvtpcyd2x` (475,000 window), each started
  fresh and never compacted before. `xlgmstz9f`: measured 33,183 (13%), manual compaction `…828882` to `…833458`
  (4.6 s), popover during the next turn `~33,183/258,400 (~13%)` with `source: awaiting-post-compaction-usage`,
  `isEstimated: true` (`man-main.ndjson`, popover at `…874736`), then the next native usage 33,393 (12.9%), `isEstimated`
  absent. `xvtpcyd2x`: measured 109,737 / 475,000 (23%), native compaction `…914262` to `…925973` (11.7 s, `compactInstance`
  returned `blocking:true, method:"native"`, `newUsage.isEstimated:true`), popover `~109,737/475,000 (~23%)` at `…938712`,
  measured 98,876 (21%) at `…964880`; boundary "Compacted in place (23% → 23%)". Recover context enabled in every
  sample (`check3-man-B-*`, `check3-man-Q-dom-timeline.json`). No zero or placeholder reading appeared.
- As in round 1, the main process also published a transient `thread-compacted` estimate (36,708 / 258,400) on the idle
  event before the preserved last reading replaced it (`man-main.ndjson`, `…833462`); the 250 ms DOM samples never showed
  it. The composer ring shows the measured percentage; the `~` marker is in the "Context details" popover.

### Check 4 — PASS (one wording difference; later hibernation not observed)

Target `xm4ck1okk`, thread `01a1e4b0-7c82-7a42-a6bc-3c2b4ccc5a07`, compaction turn `01a1e4c5-f049-77a3-9daf-1caf70dfeba0`,
real usage 212,718 / 258,400 (82.3%). Owned group held on the genuine item start at `1794839549409` (lifecycle `started`,
trigger `self-managed`); automatic resume `…841650426` after **2,101,016 ms (35 min 1.016 s)**, reason
`35-minute-observation-finished` (the script sets the timer to 35 minutes plus one second, which is why this figure is the
same as round 1's). A separate external failsafe (`SIGCONT` at hold plus 36 minutes) was armed and not used.
**Superseded attempt:** an earlier hold on the same session (`…838235293`) ended at 19.8 minutes with `outcome: aborted`
when the global Pause was switched on for the mode control; it is kept as `long-inline-watch-attempt1-INVALIDATED-by-my-global-Pause.ndjson`
and is not evidence.

1. **Full duration.** 106 samples between hold and resume (every 20 s, longest gap 21.4 s): every one `busy`, same thread,
   same compaction turn ID, provider alive, `lastActivity` unchanged; no idle, error, hibernation or restart
   (`long-inline-watch.ndjson`). **Wording difference:** `activeTurnId` was `null` in these samples as in round 1 (the
   turn's capture had closed before the compaction item began, and busy was held by the compaction controller's compaction
   ID); whether "active capture" must mean an open capture is left to the verifier.
2. **Normal-threshold control.** The actual scheduled sweep logged `Auto-hibernating idle root session` for the idle control
   `xksr0psox` at `14:40:08.244Z` (`idleMs: 1860565`, `idleMinutes: 30`; `dev-app-stdout.log`), while the target stayed busy.
   The same sweep hibernated four more idle sessions later (14:52, 14:59, 15:02, 15:05, idle 1.81 to 1.85 million ms); the
   target was not among them (it was still `idle`, not hibernated, in `final-runtime-result.json` at 15:09).
3. **Genuine completion.** Provider `turn/completed` after the release, lifecycle `provider-compaction completed` duration
   2,109,277 ms (trigger `self-managed`), status `idle` `…841658700`, compaction ID cleared, provider alive, no error row.
4. **Normal consideration resumed.** Across 29 sweeps during the hold (`candidate-proofs.ndjson`) the target was
   `busy` with its compaction ID, never selected, no inhibitor, no turn-ending marker. The first two sweeps after completion
   (`…841716394`, `…841781814`) received the target as `idle` with a reset clock (`idleMs` 57,694 and 123,114), threshold
   1,800,000, no compaction ID, no inhibitor and no turn-ending marker, and correctly did not select it. **Not observed:**
   the target's own later 30-minute hibernation (it would fall about 16:00 UTC). Controlled silence, not natural 35-minute
   backend computation.

### Check 5 — PASS

`context-policy-log-slice.txt` holds 139 `ContextSafetyPolicy` decisions with instance, trigger (`manual`), action (`none`),
reason (`NO_ACTION`) and occupancy. `provider-context-action-log-slice.txt`: `controlled-recovery executed/acknowledged`
(`xlgmstz9f`) and `steer-turn executed/acknowledged` (`x492emjyb`); a deliberate call on an idle session returned `skipped`,
proof `none`, `TURN_NOT_ACTIVE` (`exec-skip-result.json`). Requested, acknowledged and observed stages are in
`rec-main.ndjson`. `lifecycle-profile.ndjson` (the profile's `logs/lifecycle.ndjson`) has paired `provider-compaction`
started/completed rows with instance, thread, top-level `turnId`, trigger, duration and outcome (for example the 35-minute
pair `…839549409` / `…841658686`, 2,109,277 ms). No provider-capture join was needed. The automatic policy never selected
an action in this run (Codex's own inline compaction bypasses it), so only deliberately invoked actions carry action proof.

### Check 6 — PASS (injected branch labelled; exhaustion not covered)

The real send-during-compaction scenario is check 1: the main process holds the message, so the renderer never reached the
Compact rejection. To exercise that branch a labelled, test-only wrapper on the renderer's `IpcFacadeService.sendInput`
(scoped to instance `xlgmstz9f` and one nonce) returned `failed to submit turn input: ActiveTurnNotSteerable { turn_kind:
Compact }` for five attempts and then passed through. Attempts `…978540`, `…993643`, `…008747`, `…023848`, `…038953`
(rejected) and `…054056` (delivered); gaps **15,103 / 15,104 / 15,101 / 15,105 / 15,103 ms**. Attempt 6 was really delivered
(one provider `userMessage`, one reply, `man-bo-result.json`: 0 errors). The message stayed queued throughout; DOM 430
samples, max queue badge 1, 0 failure notices, 0 `Codex error:`. The wrapper was removed and the facade function confirmed
identical to the original (`backoff-restore-result.json`). The 12-attempt limit was not exhausted.

### Check 7 — PASS (labelled fixture prompt)

Instance `x492emjyb`, thread `01a1e4b5-942f-7022-8a39-36709dda8aae`; two runs. The prompt was a labelled test fixture asking
Codex to write a numbered list and "if an automated notice from Harness reaches you while you work, start your next message
with the words NOTICE SEEN, then finish the list" (`steer-buffer-result.json`). The actual configured executor
(`execute('steer-turn')`) ran on the first `agentMessage` start: `executed / acknowledged`, request `thread/inject_items`
with a **developer-role** item that says "Harness context policy (automated; this is not a message from the user)… The user
has not asked you to stop, pause, or change task. Never attribute this instruction to the user.", and a Harness-authored
system row (`internalInput.actor: harness`, `source: context-policy`); no policy text appeared as a user row. Run 1: status
stayed busy until the provider's `turn/completed`, idle `…268508` (7 ms after); the post-steer message **"NOTICE SEEN / The
list was completed."** is in the transcript as an assistant row (`steer-state-run1-result.json`). Run 2: second message
`…334512`, idle 4 ms after `turn/completed`. The original task continued and finished. This closes the deferred
"live non-empty post-steer reply" check; the register row LT-1249 and its acceptance line were updated to match. The
fixture prompt is a test input, the only difference from the round 2 runs whose post-steer message was empty.

### Ownership and startup controls — PASS (two residuals stated)

- **Renderer lost after promotion, before send.** Instance `xgym26ow7`. A busy-making send, then `OWNED_ACK_Q` queued
  through the composer (admission `5cb1c5ad`, `queued` `…380325`). A labelled test-only wrapper made the renderer's send for
  that nonce never complete; the row went `promoting` (`…398292`) and the hung call was made (`hang-state-result.json`), so
  the provider received nothing. Only the renderer was reloaded (`…402672`; main pid unchanged). The row stayed
  `promoting` and was reclaimed and delivered once at `…699189`, **300.9 s** after promotion
  (`STALE_PROMOTION_RECLAIM_MS` 300,000): one provider `userMessage` `…699297`, admission `delivered` `…704017`, same
  admission ID, no manual sweep, no aged timestamps. A second renderer reload (`…735989`) left an empty queue and no second
  delivery (`post-reload-A-result.json`, `owned-main.ndjson`).
- **Local mode reply while Pause is active.** Seeded (labelled "SEEDED BY LIVE TEST (not a model-generated request)", id
  `lt-seeded-mode-1794839421971`) a pending `switch_mode` request on `xlgmstz9f`; Pause on (`…422027`), `not now` typed in
  the composer and queued (admission `155fdfb5`, `…422100`); Resume `…425253`; the local handler consumed it once ("You
  said no: SEEDED BY LIVE TEST", `…426873`), admission `delivered`. The raw text `not now` never reached the provider.
  Renderer reloaded `…735989`; watched to `…840079` (343 s): no pending request, and the provider's only `userMessage` in
  that window is an unrelated one (see the next point) (`mode-pending-result.json`). Pause/cancel: with Pause on, a queued
  message cancelled with ×, then Resume, ended `cancelled` and was never delivered (`cancel-proof-result.json`).
  **Residual:** my first native-command attempt typed `/compact` while the cancelled text was still in the composer, so it
  went to Codex as the plain text `CANCEL_TEST_NEVER_DELIVER/compact` (a probe mistake; it is the unrelated `userMessage`
  above). After clearing the composer, a typed `/compact` ran the local compaction path with no provider message
  (`native-compact-proof-result.json`, `admissions: []`, `providerUserMsgsSince: []`).
- **Fresh profile startup.** Cold start of the disposable profile: `Context worker started` `14:07:30.826Z`, Work controls
  and the conversation ledger initialised at `14:07:31`, no `database is locked`, SQLite or migration error in the startup
  log (`dev-app-stdout.log`). **Residual:** this round did not read the databases back for WAL mode (round 1 did, on the
  earlier build); the profile is gone. Environmental noise as in round 1 (Thin-client WebSocket port 4880 in use,
  `spawn EPERM` from the leftover-process sweeper, Ollama and a sandbox probe failing); none is caused by this change.

### Gates

- `npm run checks`: exit 0 on HEAD `f0b3c7380` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints,
  build:main, build:renderer; ran on the Windows PC in 2 m 19 s), receipt in `gate-receipts.ndjson`.
- `npm run test:quiet`: the first run was cut off with the earlier session and left no result (`npm-run-test-quiet.log`
  stops mid-run; it is not evidence). Rerun by this session on `be61dd225`: exit 0, 3,715 files and 47,144 tests passed (Windows PC, 10 m 21 s), receipt in `npm-run-test-quiet-rerun.log` and `gate-receipts.ndjson`.
- No source file was changed this round. A worker build can regenerate the tracked `app-server-protocol.gen.ts`; the
  worktree was clean (`git status --short` empty) before this document and the evidence folder were written.

### Not tested, and why

Natural (uncontrolled) 35-minute backend computation; the target's own later 30-minute hibernation after completion;
exhaustion of all 12 compaction-rejection retries; an enriched queued dispatch (check 1); the automatic policy choosing an
action for Codex (inline compaction bypasses it); a WAL-mode readback of the fresh profile's databases this round. All are
stated as residuals in the sections above and none is claimed.

### Cleanup

Six sessions terminated (`terminate-all-result.json`, `status-all` returned `[]`); the dev app, the renderer server and the
external failsafe were stopped by the first session; `/tmp/aio-lt-queue-ce682cdf`, `dist/` and the Angular cache are gone
(checked by this session: no such `/tmp` folder, no listener on 9607). `node_modules` was left in place. The app's own
automation list could not be read (`electronAPI.listAutomations` does not exist in this build); none was created by any
probe.


> Plan Queue parked work: `queue/2026-10-27-codex-compaction-li-682cdf` — 9 commit(s), reason: needs-james.

## Evidence run — 2026-12-07, round 5 (current `main` at `d9b5f97d4`, isolated app on the test Mac, real Codex)

Evidence: [2026-12-07-livetest-round5](2026-10-27-codex-compaction-lifecycle-followup_evidence/2026-12-07-livetest-round5/)
(`REPORT.md`, append-only `command-receipts.ndjson`, `gate-receipts.ndjson`, `sources/`, `seal.json`). Plan Queue item
`7933d62e-cdfb-468d-8a2c-46bacf760707`, branch `queue/2026-10-27-codex-compaction-li-760707` (no commits of its own). No source
file changed; no commit, branch, worktree, stash or completed-name rename. Why a new run: `main` changed the occupancy display
rule (22 Nov), the Codex thread runtime and idle monitor (20 and 26 Nov) and the generated protocol file after round 4's
`f0b3c7380`, so round 4 no longer described the tree. All figures below are re-derived from the retained probe output in
`REPORT.md`; times are Unix milliseconds in the report.

**Outcome: every required check and the three controls pass on this tree. No defect was reproduced, so nothing was filed in the
remediation register.** Residuals that were not observed are stated at the end and are not claimed.

- **Environment.** `dev-app.js start` first landed on the Windows PC, whose copy has no Codex, so it was stopped and restarted with
  `--needs codex`; it waited for the test Mac and ran there (Codex ready). Settings changed in the disposable profile only (working
  folder, auxiliary model off, VPN pause off, Codex evidence mode `enforce`), originals recorded and restored; idle hibernation
  stayed at 30 minutes; no Harness constant altered. Provider holds are `SIGSTOP`/`SIGCONT` of the owned direct app-server process
  group, labelled controlled silence.
- **Check 1: PASS.** Sends A and C went through the real composer during real inline compactions (held 55.1 s and 41.4 s). Each
  showed the composer hint, the banner text (now in the session status dock) and exactly one queued message; one provider
  delivery on the original admission, admission `delivered`, one idle edge, no extra admission; renderer-only reloads left no
  queue and no second delivery. DOM: 444 and 355 samples, 0 hidden, 0 failure notices, 0 `Codex error:`, Recover context enabled.
  **Residual:** the queued deliveries reached Codex as raw text with no `[Retrieved Context]` block; an enriched queued dispatch
  was not observed.
- **Check 2: PASS** (deliberately invoked). Real usage 81.57%; configured `controlled-recovery` `executed/acknowledged`;
  `turn/interrupt`, native compaction, `thread/inject_items`; real assistant continuation `VOLUME_READY` on the same thread and the
  Harness notice; one busy then one idle; 0 errors.
- **Check 3: PASS.** Inline 74%/75%/82% to 36% with provider-compacted wording. Fresh manual compactions: 26,963 (10%) to
  `~26,963/258,400 (~10%)` estimated (source `awaiting-post-compaction-usage`) to measured 27,204 (11%); 25,093 (5%) to
  `~25,093/475,000 (~5%)` to measured 31,547 (7%). Recover context enabled throughout; no zero or placeholder reading.
- **Check 4: PASS** (controlled silence). Hold on a genuine compaction start for **2,101,014 ms**; 106 samples, all busy, same
  thread and compaction turn, provider alive, **open turn capture (`activeTurnId` set) in every sample**; the idle control was
  hibernated by the scheduled sweep at 27.7 minutes into the hold (`idleMs` 1,816,424); lifecycle completed 2,105,978 ms; after
  completion the sweeps saw the target `idle` with a reset clock and no compaction inhibitor and did not select it; **left
  untouched, the target was itself hibernated by the scheduled sweep at `idleMs` 1,822,710.** An independent resume failsafe was
  armed and fired after the app's own resume, harmlessly.
- **Check 5: PASS** (two limits). 138 policy decisions, all `manual / none / NO_ACTION`; deliberately invoked actions carry
  requested/acknowledged/observed proof; a call on an idle session returned `skipped / none / TURN_NOT_ACTIVE`; paired
  `provider-compaction` lifecycle rows carry instance, thread, turn, trigger and duration. Limits: the automatic policy never chose
  an action (Codex's inline compaction bypasses it); inline completed rows have `status: completed` but no `outcome` field.
- **Check 6: PASS** (injected branch labelled). Wrapper rejected five attempts with `ActiveTurnNotSteerable { turn_kind: Compact }`;
  gaps 15,106 / 15,108 / 15,103 / 15,104 / 15,105 ms; sixth attempt delivered once; no failure notice; wrapper restored. The
  12-attempt limit was not exhausted.
- **Check 7: PASS** (labelled fixture prompt, two runs). Developer-role `thread/inject_items`, executor `executed/acknowledged`,
  Harness-authored system row, no policy text as a user message; busy until the provider's `turn/completed` (idle 6 ms and 5 ms
  later); the post-steer message "NOTICE SEEN…" is in the transcript in both runs; the task finished.
- **Controls: all three PASS.** Renderer lost after promotion: the row stayed `promoting` and was delivered once **300.8 s**
  after promotion with the same admission ID, no replay after a second reload. Local mode reply under Pause (seeded request,
  labelled): consumed once, raw text never dispatched, 352 s watch after reload with no provider message; Pause/cancel and a typed
  `/compact` behaved as specified. Fresh profile: no startup errors in the log, `rlm.db` and the conversation ledger both in WAL
  mode with migration tables present. **Residual:** my provider-message listener recorded nothing for the declined-request turn.
- **Gates.** `npm run checks` exit 0 and `npm run test:quiet` exit 0 (4,171 files, 55,310 tests) on `d9b5f97d4`, receipts in
  `gate-receipts.ndjson`.
- **Not tested:** natural (uncontrolled) 35-minute backend computation; exhaustion of all 12 retries; an enriched queued dispatch;
  automatic policy selection of an action; a provider-side message observed for the declined-request turn.
- **Cleanup.** All sessions terminated, settings and observer restored, dev app stopped and the test Mac's `/tmp` copies removed
  (`cleanup-receipt.json`); `node_modules` left in the worktree.

## Evidence run — 2026-12-07, round 6 (checkout `dea467195`, isolated app on the test Mac, real Codex 0.169.0)

Evidence: [2026-12-07-livetest-round6](2026-10-27-codex-compaction-lifecycle-followup_evidence/2026-12-07-livetest-round6/)
(`REPORT.md`, append-only `command-receipts.ndjson`, `gate-receipts.ndjson`, `sources/`, `remote-ev/`, `seal.json`). Plan Queue item
`7933d62e-cdfb-468d-8a2c-46bacf760707`, branch `queue/2026-10-27-codex-compaction-li-760707` (no commits of its own). No source file
changed; no commit, branch, worktree, stash or completed-name rename. Why a new run: verifier round 1 found that round 5's evidence
was for `d9b5f97d4` while `codex-app-server-turn-adapter.ts`, `codex/input-send-lifecycle.ts` and the new `codex/codex-error-output.ts`
(the "no `Codex error:` notice" assertions in checks 1, 2 and 6), `global-pause-runtime.ts` and `global-pause-service.ts` (the Pause
control), `interrupt-respawn-handler.ts` and `run-failure-state.service.ts` had changed. Every check below was run on a tree that
contains those changes: dev-app tree `55048dbb2913ea5c71cd44be5e689f58a9ffe4a4`, built from HEAD `dea467195`. (An earlier, unfinished pass
on `a2d5a5321` is kept beside the evidence folder as `…round6-earlier-pass-a2d5a5321` and is not relied on; the only source change
between it and HEAD is `plan-queue-checked-saves.ts`.) Times are Unix milliseconds in the report.

**Outcome: every required check and the three controls pass on this checkout. No defect was reproduced, so nothing was filed in the
remediation register.** The test Mac ran the copy (`needs codex`); Mac use was not needed. Settings were changed in the disposable
profile only; idle hibernation stayed at 30 minutes; no Harness constant was altered. Provider holds are `SIGSTOP`/`SIGCONT` of the
owned direct app-server process group, labelled controlled silence.

- **Check 1: PASS.** Sends A (hold 34.0 s) and C (hold 25.1 s) went through the real composer during real inline compactions. Each
  showed the composer hint, the dock banner and exactly one queued message; one provider delivery on the original admission, admission
  `delivered`, one idle edge, no extra admission; renderer-only reloads left no queue and no second delivery. DOM: 341 and 295 samples,
  0 hidden, 0 failure notices, 0 `Codex error:`, Recover context enabled. **Residual:** the queued deliveries reached Codex as raw text
  with no `[Retrieved Context]` block; an enriched queued dispatch was not observed.
- **Check 2: PASS** (deliberately invoked). Real usage 80.33% (207,563 / 258,400); configured `controlled-recovery` `executed/
  acknowledged`; `turn/interrupt`, native compaction, `thread/inject_items`; real assistant continuation `VOLUME_READY` on the same
  thread and the Harness notice; one busy then one idle; 344 DOM samples, 0 `Codex error:`, 0 failure notices.
- **Check 3: PASS.** Inline 74%/75%/80% to 36% with provider-compacted wording. Fresh manual compactions: 27,658 (11%) to
  `~27,658/258,400 (~11%)` estimated (source `awaiting-post-compaction-usage`) to measured 28,376 (11%); 31,472 (12%) to `~31,472
  (~12%)` to measured 27,880 (11%). Recover context enabled throughout; no zero or placeholder reading.
- **Check 4: PASS** (controlled silence). Hold on a genuine compaction start for **2,101,017 ms**; 106 samples, all busy, same thread
  and compaction turn, provider alive, **open turn capture in every sample**; the idle control was hibernated by the scheduled sweep
  28.4 minutes into the hold (`idleMs` 1,800,530); lifecycle completed 2,104,429 ms; after completion 30 sweeps saw the target `idle`
  with a reset clock and no compaction inhibitor and did not select it; **left untouched, the target was itself hibernated by the
  scheduled sweep at `idleMs` 1,821,926.** The independent failsafe was armed and fired after the app's own resume, harmlessly.
- **Check 5: PASS** (two limits). 172 policy decisions, all `manual / none / NO_ACTION`; deliberately invoked actions carry
  requested/acknowledged/observed proof; a call on an idle session returned `skipped / none / TURN_NOT_ACTIVE`; paired
  `provider-compaction` lifecycle rows carry instance, thread, turn, trigger and duration. Limits: the automatic policy never chose an
  action (Codex's inline compaction bypasses it); inline `self-managed` completed rows have no `outcome` field (policy-trigger rows do).
- **Check 6: PASS** (injected branch labelled). Wrapper rejected five attempts with `ActiveTurnNotSteerable { turn_kind: Compact }`;
  gaps 15,110 / 15,111 / 15,107 / 15,104 / 15,105 ms; sixth attempt delivered once; no failure notice (418 DOM samples); wrapper
  restored. The 12-attempt limit was not exhausted.
- **Check 7: PASS** (labelled fixture prompt, two runs). Developer-role `thread/inject_items`, executor `executed/acknowledged`,
  Harness-authored system row, no policy text as a user message; busy until the provider's `turn/completed` (idle 6 ms later in run 1);
  the post-steer message "NOTICE SEEN…" is in the transcript in both runs; the task finished.
- **Controls: all three PASS.** Renderer lost after promotion: the row stayed `promoting` and was delivered once **301.2 s** after
  promotion with the same admission ID, no replay after a second reload. Local mode reply under Pause (seeded request, labelled): Pause
  on, reply queued, Resume, consumed once by the local handler, admission `delivered`; **a `thread/read` of the whole thread found zero
  occurrences of `not now` and no user-message item in the turn after the decline, which closes round 5's residual**; 324 s watch after
  reload with no pending request; Pause/cancel and a typed `/compact` behaved as specified. Fresh profile (a brand-new data folder, same
  tree): context worker and ledger started, no startup errors, `rlm.db` and the conversation ledger both in WAL mode with migration
  tables populated. The Pause runtime's new force-stop branch (a turn that ignores the stop request for 31 s) was not exercised, because
  every session was idle when Pause went on; it is covered by `global-pause-runtime.spec.ts`.
- **Gates.** On HEAD `dea467195`: `npm run checks` exit 0 (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints,
  build:main, build:renderer; Windows PC, 2 m 31 s) and `npm run test:quiet` exit 0 (4,172 files, 55,326 tests; Windows PC, 11 m 56 s),
  receipts in `gate-receipts.ndjson`. The worktree was clean afterwards.
- **Not tested:** natural (uncontrolled) 35-minute backend computation; exhaustion of all 12 retries; an enriched queued dispatch;
  automatic policy selection of an action for Codex; the Pause force-stop branch against a real Codex turn.
- **Probe mistakes (not product evidence):** five of 192 command receipts have a non-zero exit (an early probe run before the
  instrumentation existed, a session that was `ready` rather than `idle` after waking, two main-process probes run as renderer probes,
  and an observer that was already installed); each was retried correctly.
- **Cleanup.** All sessions terminated, settings and observer restored, the three copies stopped, and the test Mac's `/tmp/aio-lt-queue-
  cf760707*` folders removed and checked over ssh (`cleanup-receipt.json`); `node_modules` left in the worktree.

## Evidence run — 2026-12-07, round 7 (verifier round 3 fix, branch tip `ed6b75f43`)

- **Finding fixed.** `docs/plans/livetest-remediation-register.md` index row LT-1249 ended with `[Detail](#lt-1090)`, which
  resolved to the Settings route-snapshot defect. It now ends with `[Detail](#lt-1249)`, matching the anchor `<a id="lt-1249">`
  on the context-steer detail. No other row or document links the steer defect to `#lt-1090` (searched the worktree; the only
  remaining `#lt-1090` link is the Settings livetest's, which is correct).
- **Why the live checks were not rerun.** `git diff dea467195 ed6b75f43 -- src scripts package.json` (12 files) is the
  `aio-mcp session set-provider` command (`session-cli*.ts`, `session-cli-operations*.ts`, the RPC wiring and a comment in
  `linear-session-provider-guard.ts`) plus the LT-1090 to LT-1249 comment renames in `app-server-thread-runtime.ts` and two
  specs. None of it touches the Codex compaction lifecycle, the queue/composer, the context policy, the idle monitor or Pause,
  so round 6's live results for checks 1 to 7 and the three controls stand for this tip. No dev app was started this round.
- **Gates on `ed6b75f43` plus the register fix.** `npm run checks` exit 0 (typecheck, typecheck:spec, lint, check:ts-max-loc,
  check:ui-hints, build:main, build:renderer; Windows PC, 2 m 15 s). `npm run test:quiet` exit 0 (4,174 files, 55,343 tests;
  Windows PC, 8 m 31 s).
- **Not tested** (unchanged from round 6): natural 35-minute backend computation; exhaustion of all 12 retries; an enriched queued
  dispatch; automatic policy selection of an action for Codex; the Pause force-stop branch against a real Codex turn.
