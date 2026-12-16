# Plan Queue — Live Test

## James's decision, 14 December 2026

Check 4's step that needs an AI account to genuinely run out of usage partway through a queue turn is **not completed, won't complete**. It cannot be arranged on demand. Do not start a repair to wait for one. It is closed as won't complete, not passed, and no longer stops this document from closing. Check 4's other parts and check 3 stay as recorded.


> **Found a defect while running these checks?** Record it in
> `docs/plans/livetest-remediation-register.md` as a new `LT-NNN` item (index row plus observed
> behaviour, root cause, required behaviour, and acceptance), and add a matching implementation
> status section to `docs/plans/2026-07-19-livetest-failure-remediation_plan_completed.md`. Per-check evidence
> stays in this file.
>
> Before continuing, read `docs/plans/livetest-campaign-runbook.md`.

Plan: [2026-09-18-plan-queue_plan_completed.md](2026-09-18-plan-queue_plan_completed.md)

**Prerequisites:**

- Rebuild and launch the isolated development app from the supplied checkout
  (`npm run build:main && npm run build:renderer && npm run build:aio-mcp-dist`) so the Plan Queue
  coordinator, its MCP tools, IPC channels and panel are loaded. For this worker use
  `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-03447127` and `--remote-debugging-port=9722`; do not
  restart the installed app. Enable focus emulation before any DOM assertion. These checks need that restart and real provider CLIs, which is
  why they could not run in-loop; the coordinator itself is covered by
  `src/main/plan-queue/plan-queue-coordinator.spec.ts` with scripted instances against temporary
  repositories.
- **Stop-and-confirm gate 2 from the plan:** run every check against a disposable scratch
  repository, never this repository's real backlog. Pointing the queue at the real plans is James's
  call after these pass.
- Scratch repository setup (reuse it across checks):

  ```sh
  mkdir -p /tmp/pq-scratch && cd /tmp/pq-scratch && git init -q -b main
  git config user.name "Plan Queue Scratch" && git config user.email pq@example.invalid
  printf '.worktrees/\nnode_modules/\n' > .gitignore
  printf 'export const version = 1;\n' > index.ts && git add -A && git commit -qm base
  mkdir -p docs/plans
  for n in alpha beta gamma; do
    printf '# %s plan\n\n- [ ] Create `%s.ts` exporting `export const %s = true;`.\n- [ ] Update the status line of this plan when done.\n' "$n" "$n" "$n" \
      > "docs/plans/2026-09-18-${n}_plan.md"
  done
  ```

  Keep the three plan files untracked. Open a Claude session whose working directory is
  `/tmp/pq-scratch`; that session is the parent in every check.
- Database: `<userData>/loop-mode/loop-mode.db`, tables `plan_queue_runs` and
  `plan_queue_items`. For this isolated worker, `<userData>` is
  `/tmp/aio-lt-queue-03447127`; the installed profile uses
  `~/Library/Application Support/harness/loop-mode/loop-mode.db`. The old top-level
  `loop-mode.db` has no queue tables. Coordinator log: `~/Library/Application Support/harness/logs/app.log`
  (`PlanQueueCoordinator`, `PlanQueueItemFlow`, `PlanQueueRecovery` entries).

## Status — 2026-12-16 (current)

On main: yes (this landing commit)
**All seven checks are settled: six pass and check 4 is closed as won't complete (James, 14 December), not passed.** Checks 1, 2,
5 and 6 passed live on 11 December; check 3 on 11 and 13 December; check 7 on the 9 December real landing. Check 4: the start
wait and two-hour move passed live on 10 December; the mid-turn stop (**LT-1287**) was repaired and closed by James's decision.
Verifier rounds on 15 and 16 December kept finding holes in that repair; all are fixed and unit-tested. The latest (16 December,
round 2): a usage-limit error is no longer a worker failure when Harness parks or moves the session straight after it; a day of
waiting at starts followed by a limit now parks the job; and James's Pause after a worker has started stops its earlier wait
counting toward a move. Open outside this scope: LT-1277, 1278, 1282, 1286, 1289.
Details: [16 December round 2](#evidence-run--2026-12-16-verifier-round-2-a-limit-error-a-days-wait-and-pause-after-a-start),
[16 December verifier pass](#evidence-run--2026-12-16-verifier-pass-a-reviewers-accounts-and-a-limit-straight-after-a-start),
[16 December recheck](#evidence-run--2026-12-16-recheck-after-the-merge-was-sent-back),
[16 December merge](#evidence-run--2026-12-16-base-merge-with-a-clash-in-the-generated-architecture-file),
[16 December resume](#evidence-run--2026-12-16-resume-after-a-usage-wait),
[15 December round 4](#evidence-run--2026-12-15-verifier-round-4-a-review-moved-to-a-provider-with-no-usage-and-a-test-that-waited-for-nothing),
[14 December resume](#evidence-run--2026-12-14-resume-after-jamess-decision-on-check-4).

## Status — 2026-12-10 (checks 1 to 6 rerun on tree `8436ca07…`, current `main`)

**Superseded by the status above.** At the time: **Checks 1, 2, 5 and 6 pass; checks 3 and 4 fail on new defects; check 7 is unchanged.** Verifier round 2 found the run below
predates `47e854dd5` (jobs move to another provider after two hours without usage; checker routing). This worktree is now HEAD
`0d37cd663`, tree `8436ca07…` (= `main` plus the register), and from 10:14 to 13:10 UTC every check ran on a dev app built from
it. Check 4: a genuine limit (Claude "Weekly (Fable)" 100 of 100) was waited out as one stretch and, at 2 h 02 min, the job **moved
to Codex** and merged, as designed; but a worker that hit the same limit **mid-turn** was left "working" indefinitely (**LT-1287**,
P1). Check 3: the checker-case restart passed; in one of two worker-case quits one job was set aside `worker-error` instead of
resuming (**LT-1286**). Also filed: **LT-1289** (history names the old model after a move); LT-1278 reproduced again. Details:
[Evidence run — 2026-12-10 (rerun on tree 8436ca07)](#evidence-run--2026-12-10-rerun-on-tree-8436ca07).

## Status — 2026-12-10 (checks 1, 2, 3, 5, 6 rerun on tree `9334b0b8…`, current `main`)

**Superseded by the status above.** At the time: **All 7 checks have evidence on the reviewed checkout.** The verifier found the run below was built from `c355faf78`, before
six `main` commits changed Plan Queue usage waits, run holds, timings and item flow. This worktree is now at HEAD `c8be9c59a`
(tree `9334b0b88b7c20994aed748ea8bd7bc63a5a8b5c`, the same as `main`), and from 03:30 to 04:47 UTC checks 1, 2, 3, 5 and 6 ran
again on a dev app built from exactly that tree (the two relaunches add only this run's register edit). All pass. The new usage
wait was seen live (check 4's current behaviour): a job whose workers had no Claude usage waited with "Next try at 03:56", kept
one waiting stretch across two tries, then started on Codex and merged. Check 3 also covered a job caught in `awaiting-slot`.
Check 7 is unchanged: nothing that makes or runs the landing commit has changed since the 9 December real landing.
**Two new defects filed, outside these checks' pass criteria:** LT-1277 (automatic checker picks a signed-out Copilot when
settings are loosened, and the job is set aside) and LT-1278 (a job waiting for usage is labelled "Paused").
Details: [Evidence run — 2026-12-10 (rerun on tree 9334b0b8)](#evidence-run--2026-12-10-rerun-on-tree-9334b0b8).

## Status — 2026-12-10 (checks 1, 2, 3, 5, 6 rerun on tree `931063f3…`)

**Superseded by the status above.** At the time: **All 7 checks have evidence; checks 1, 2, 3, 5 and 6 were run again on this worktree's current tree.** The verifier found that
the 2026-12-09 rerun was built from HEAD `a0a908670`, before `20a36fb93` changed the checker prompts, verification and check
grouping. From 01:15 to 02:02 UTC on 10 December every one of those checks ran again in a dev app whose launch receipt names
tree `931063f389bbce9c8cb6f8de390fb954295c949d`, which is `HEAD^{tree}` of this worktree (HEAD `c355faf78`, clean). All pass;
no defect. The new code was seen working: a documents-only job ran no configured checks and its checker was told "Harness ran
no code checks because only documents changed", while the two code jobs beside it got gate receipts and "This is a small
change". Check 4 saw another genuine Claude limit waited out (unchanged result); check 7 is unchanged and needs no new landing.
**Caveat:** `main` gained six more commits between 02:17 and 02:51 UTC, after this run was built, including Plan Queue
usage-wait, run-hold, timing and item-flow changes; those are not in this worktree and were not run live. Details:
[Evidence run — 2026-12-10](#evidence-run--2026-12-10-rerun-on-tree-931063f3).

## Status — 2026-12-09 (checks 1, 2, 3, 5, 6 rerun on the reviewed tree)

**Superseded by the 2026-12-10 status above.** At the time: **all 7 checks have current evidence.** The verifier's round 2 found that the earlier 2026-12-09 rerun ran on an older Git
tree (`b925bdb88…`), not the reviewed checkout. Checks 1, 2, 3, 5 and 6 were therefore run again from 21:08 to 22:06 UTC in a
dev app whose launch receipt names tree `6ee51e1cdeb2eac394ff97841b900edf671ba384`, which is `HEAD^{tree}` of this worktree
(HEAD `a0a908670`, clean). Result: all five pass, no new defect. Details: [Evidence run — 2026-12-09 (rerun on the reviewed
tree)](#evidence-run--2026-12-09-rerun-on-the-reviewed-tree). Checks 4 and 7 are as in the next section. Nothing needs James.

## Status — 2026-12-09 (second landing and real limit cycle)

**7 of 7 checks now have passing evidence; two literal sentences in checks 4 and 7 are out of date and are
listed as such.** Details: [Evidence run — 2026-12-09](#evidence-run--2026-12-09-second-real-landing-and-a-genuine-limit-cycle).
Check 7: James's second authorised real landing ran (commit `72f575e48`, one added line in
`src/shared/utils/cache-ttl.ts`, hooks ran: the commit step took 137 s against 4.5 s for the docs-only
landing). It ran from this item's own dev app, so the installed Harness is covered by its own landings
since 10 November (563 landed, none refused, 155 with a long hook step). Check 4: a genuine Claude usage
limit was observed several times, including on this item, but the queue now *waits and retries* instead of
parking (deliberate change `4840dc9ea`), so the written "parked, `provider-limit`" outcome no longer
exists for limits with a known reset. The park path after a day of continuous limit is covered by unit
tests only. No new authority is left; no further real landing is needed.

## Status — 2026-11-10 (check 7 landing)

**5 of 7 checks pass; check 7 landed its one authorised real commit and is partly proven; check 4 is
open.** Details: [Evidence run — 2026-11-10](#evidence-run--2026-11-10-check-7-real-repository-landing).
Check 7: a real one-plan run landed commit `20d5260cd` on `main` holding only the item's own files
(no other session's work). Not observed, so still open: the hook's own output (not kept on success),
`test:staged` doing real work (docs-only commit, nothing to test) and the installed app's `PATH`
(run used the dev app; only the `PATH` builder was checked separately). Check 4 still needs a
genuine provider limit. James's single real-repository landing is used; any repeat needs new
authority.

## Status — 2026-10-27 (verification-round retry)

**5 of 7 checks pass.** Check **3** now passes a real two-worker restart, a busy-verifier restart,
accepted verdict delivery and successful final landings. LT-700 and LT-701 are confirmed fixed
live. Prior passes for **1, 2, 5 and 6** are retained rather than repeated.

Open: **4**, because the bounded Cursor probe succeeded despite its exhausted-looking quota
snapshot, so no genuine limit/park/resume cycle exists to verify; **7**, because check 4 is still
open and no existing explicit authority was established for a real-repository test landing or
packaged-app hook run. Only check 7 has a human-authority prerequisite. No artificial exhaustion,
reset, account change or real-repository landing was used to force a pass.

One additional startup defect, **LT-708**, was reproduced and filed with an active untracked
follow-up plan. No production source fix is claimed for it. The owning document remains at its
active filename for coordinator verification; it is not eligible for closure.

## Status — 2026-10-04 (livetest campaign batch D)

Open: 2 (check 4 not run: needs a genuinely limit-hit provider account; check 7 not run: needs James's
authority to point the queue at the real repository) · Closed: 4 (checks 1, 2, 5, 6) · Failed: 1
(check 3 — two new defects, LT-700 and LT-701). Full write-up: [Evidence run — 2026-10-04 (batch
D)](#evidence-run--2026-10-04-batch-d).

## Status — 2026-09-18

Open: 7 · Closed: 0 · Failed: 0

## Outstanding checks

### 1. Three-item run end to end: rail nesting, panel, verdict round-trip, squash commits

1. In the parent session, ask: "Use plan_queue_start with kind plans, verifier_gates [] and
   post_merge_gate [] to work through the plans." (The scratch repository has none of this app's
   gate commands; the empty lists make the verifier use the repository's own documented checks
   and skip the post-merge TypeScript checks.)
2. Expected tool result: three items, each `discovered`, run `status: running`, `baseBranch: main`.
   The MCP summary does not return `verifierGates`; verify `config.verifierGates: []` in the
   `planQueueGet` or `planQueueList` IPC response instead.
3. Expected in the rail: a `Queue triage` child, then three `Queue · 2026-09-18-…_plan` workers
   (at most 3 at once), each nested under the parent with the Plan Queue marker; each worker's
   working directory is `/tmp/pq-scratch/.worktrees/queue/…`.
4. Expected per item: a `Queue verifier · … (round 1)` child on a provider other than the worker's
   (`codex` when the parent is Claude), which calls `plan_queue_report_verdict`; after PASS the
   verifier and worker sessions end.
5. Expected in the Plan Queue panel (Control Center → Plan Queue): the run and its three items move
   through `working` → `awaiting-slot` → `verifying` → `landing` → `landed`, updating live.
6. Expected in git: `git -C /tmp/pq-scratch log --oneline main` shows one `Plan: 2026-09-18-…_plan`
   commit per item, each containing both `<name>.ts` and `docs/plans/…_plan_completed.md`; the
   untracked `docs/plans/…_plan.md` copies are gone from the root; `git branch --list 'queue/*'`
   and `git worktree list` show nothing from the queue; `.worktrees/queue/` is empty or absent.
   (The scratch repository has no hooks of its own, so only the global plan-spec guard runs; the
   hook path is covered by `plan-queue-landing.spec.ts` and check 7.)
7. Expected in the parent session: one message listing no questions and, at the end, a summary
   `Landed 3, parked 0, skipped 0`.

> Passed (2026-12-11)

> **Updated 2026-12-09:** step 4's "a provider other than the worker's (`codex` when the parent is Claude)" is the automatic
> choice only; a run can be given its own workers and checkers (the rerun used Codex and Cursor). Step 7's summary now ends
> "…skipped 0, not reached 0". See the 2026-12-09 live-rerun section.

### 2. A question reaches James through the panel with radio controls

1. Add a disposable plan requiring a genuine unavailable human choice, for example choosing MIT
   or Proprietary licensing when no source records James's choice. A missing linked spec is a
   technical investigation for the triage agent and must not manufacture a human question.
2. Start a run matching only that plan, with `verifier_gates: []`, `post_merge_gate: []`.
3. Expected after triage: the item is `needs-answer`, its question has
   `decision.kind: human-authority` or `human-input`, and the parent receives its `item_id` and
   option identifiers (including `skip`). The panel shows the same question with radio buttons.
4. Submit an authorized answer through the panel. Expected: the item starts
   (`preparing` → `working`) and later lands; the parent session's copy of the question needs no
   second answer. The 2026-10-04 fixture used `mit` / `proprietary` / `skip`.

> Passed (2026-12-11)

> **Updated 2026-12-09:** (1) step 3's "the parent receives its `item_id` and option identifiers" holds only when the setting
> `planQueueQuestionsDestination` is `parent-chat`; the default is `queue-page`, where the question waits on the panel.
> (2) A start pattern that is an exact file path (no wildcard) queues the plan without triage, so no question is asked;
> use a wildcard. See the 2026-12-09 live-rerun section.

### 3. Restart mid-run

1. Start a run over two fresh plan files (with `verifier_gates: []`, `post_merge_gate: []` as in
   check 1). When one item is `working` (worker session busy), quit
   Harness normally and start it again.
2. Expected after restart: `PlanQueueRecovery` logs no failure; the working item gets a new worker
   session whose first message says it is resuming because "the app restarted", on the same
   `queue/…` branch, with the pre-restart files present in its worktree; an item that was
   `verifying` gets a fresh verifier; the run completes as in check 1.

> Passed (2026-12-11)
> Rerun (2026-12-13), current code: worker and checker restarts passed again, no job set aside. See the 13 December restart section.
> Rerun 2 (2026-12-13, after verifier round 2): the 30 files present before the quit were found, byte for byte, in the before-resume checkpoint taken ahead of the new worker. See the second 13 December restart section.

### 4. Provider-limit park

1. Start a single-item run while the parent's provider account is at its usage limit (or with a
   provider account known to be exhausted), so the worker's final message is a limit notice.
2. Expected: the item is `parked` with park reason `provider-limit`, the notice text in its detail,
   its branch kept (`git branch --list 'queue/*'`), no worktree directory, and a line
   `Plan Queue parked work: \`queue/…\`` appended to the plan document. Panel → Resume re-queues it
   and, once quota returns, it lands.

> Original failure (2026-12-12): the mid-turn limit step failed live as LT-1287 (see the 10 December evidence). LT-1287 is closed by James's 14 December decision, so this is history, not an open failure.
> Update (2026-12-13): LT-1287's code repair is in (`plan-queue-instance-tracker.ts`, unit-tested); the live recheck needs a genuine mid-turn limit and is still to do.
> Update (2026-12-13, later): the repair was seen working live against a scripted stand-in limit (twice, see the 13 December evidence section). That is not a genuine limit, so this check stays open.
> Update (2026-12-13, after verifier round 1): the repair was widened (idle-before-park race; two-hour move for repeated mid-turn limits), unit-tested. Still no genuine mid-turn limit to observe, so this check stays open.
> Update (2026-12-13, after verifier round 3): limits mid-turn and at a start now count as one stretch, ended by finished work; unit-tested. At 17:30 UTC no provider was out of usage, so there is still no genuine limit to observe and this check stays open.
> Update (2026-12-13, after verifier round 4): a limit mid-turn now heeds the provider's reset (no move when it is under two hours away), start waits are per role and provider, and older holds still count; unit-tested and seen live on the scripted stand-in. At 19:05 UTC no provider was out of usage, so this check stays open.
> Update (2026-12-14, after verifier round 5): a guessed one-hour hold no longer counts as a reset, old start waits no longer count for a new provider, and a worker held before tracking attached is reported; unit-tested. No genuine limit on the repaired code to observe (the test Mac was full; the installed app's own limits are not this code), so this check stays open.
> Closed (2026-12-14), not passed: James decided the step that needs a genuine usage limit partway through a queue turn is not completed, won't complete (see the decision at the top). The start-time wait and two-hour move passed live on 10 December; LT-1287's repair is unit-tested and was seen working live against a scripted stand-in limit; LT-1287 is closed by that decision in the register.
> Passed (2026-12-14): the retained parts of this check: the start-time wait (queued with "Waiting for usage", retried as one stretch) and the two-hour move to another provider, both seen live on 10 December (run `a922887c`, see the Check 4 evidence section). The genuine mid-turn limit step is withdrawn by the decision at the top and is not claimed as passed.

> **Updated 2026-12-09:** this expected outcome is out of date. Since `4840dc9ea` (6 November 2026) a limit
> with a known reset is *waited out*: the item goes back to `queued` with "Waiting for usage…", is never
> counted as a round and lands when usage returns. It parks with `provider-limit` only after a day of
> unbroken waiting. See the 2026-12-09 evidence section.

### 5. Reconciler alert on a seeded unowned queue worktree

1. With Harness stopped: `git -C /tmp/pq-scratch worktree add -b queue/seeded-000000 .worktrees/queue/seeded-000000 main`.
2. Start Harness, open the Plan Queue panel, and refresh the alerts.
3. Expected: an `unowned-worktree` alert for that path and an `unowned-branch` alert for
   `queue/seeded-000000`. Nothing is deleted: the directory and branch still exist afterwards.
   Worktrees that are not under `.worktrees/queue/` (for example this repository's `task-*` loop
   worktrees) produce no alert.

> Passed (2026-12-11)

### 6. Relaxation profile restore

1. Note the current values of `computerUseAutonomyLevel` and `providersExcludedFromAutomation`
   (`$AIO_MCP settings get <key>`).
2. Start a run with `relax_settings: true`. Expected: both settings show the relaxed values
   (`unrestricted`, `[]`) while the run is active; the run row's `relaxation_json` holds the originals.
3. Quit Harness mid-run and start it again. Expected: the originals are restored at boot and then
   re-applied because the run is still active.
4. Let the run finish (or cancel it). Expected: both settings are back to the values from step 1
   and `relaxation_json` is NULL.

> Passed (2026-12-11)

### 7. The landing commit runs this repository's hooks (in the real repository)

Run only after checks 1–6 pass and James agrees to point the queue at this repository.

1. Start a run over one small, low-risk plan in this repository.
2. Expected at landing: `app.log` shows the pre-commit hook's generators and `test:staged` running
   in `.worktrees/queue/…`; the landed commit on `main` contains the code and the
   `_plan_completed.md`, with any regenerated artifact (`register-aliases.ts`,
   `src/preload/generated/channels.ts`, `docs/generated/architecture-inventory.json`) included;
   nothing from another session's uncommitted work appears in it
   (`git show --name-only main` lists only this item's files).
3. From the packaged app specifically: the hook finds `node`/`npm` (no `command not found` in the
   item detail). If it cannot, the item parks `land-blocked` after two refusals with that output.

> Passed (2026-12-12)

> **Updated 2026-12-09:** `test:staged` is skipped on purpose when the staged code is exactly the tree the
> checker already tested (`AIO_PLAN_QUEUE_TESTS_COVERED`, `148973bce`), and hook output is kept only when
> the hook fails. "Shows `test:staged` running" therefore cannot be read from `app.log` on a successful
> landing. See the 2026-12-09 evidence section for what was observed instead.


---

## Evidence run — 2026-10-04 (batch D)

Batch D of the 2026-10-04 campaign. Dev app from the working tree (HEAD `3d05e250e`, `dist/main` built
23:20), profile `/tmp/aio-lt-1004-d`, CDP port 9491, shared renderer on `:4567`. Everything ran against
throwaway git repositories under `/tmp/aio-lt-1004-d-repos/` (`pq-scratch`, `pq-restart`, `pq-hook`); the
real `ai-orchestrator` repository was never given to the queue. Evidence is in
`_scratch/lt-2026-10-04/d/` (`pq-*.txt/json`, `pq-applog-slice-all.ndjson`, `NOTES.md`); the app log slices
were copied out because `app.log` is shared with the other batches' dev apps and rotates.

Two environment facts that affect anyone repeating this:

- Under the Seatbelt fence `npx electron .` exits silently: the GPU process cannot start its own sandbox
  (`sandbox initialization failed: Operation not permitted` / `GPU process isn't usable. Goodbye.`).
  Launching the Electron binary directly with `--js-flags=--max-old-space-size=8192 --no-sandbox --disable-gpu`
  worked (the heap flag skips the self-relaunch). This is a harness limitation, not a product defect.
- A fresh dev profile has `pauseFeatureEnabled`/`pauseOnVpnEnabled` **on** (the real profile has both off).
  At 23:45 a VPN interface event paused my dev app and interrupted the running Plan Queue triage session
  (`InterruptRespawn origin=pause`); nothing resumes an interrupted session, so the run sat at `discovered`.
  I turned the setting off in the throwaway profile (`pauseGetState` then `isPaused:false`), cancelled that
  run and redid it. Any other batch using a fresh profile may have been hit by the same pause.

Tuning: `worker_slots 2` / `verification_slots 1` for most runs (at most 3 provider sessions at once).

### Check 1 — three-item run end to end · PASS

Parent `c6ktufc4z` (Claude, yolo, cwd `pq-scratch`) was asked, in plain words, to call `plan_queue_start` with
kind plans, `verifier_gates []`, `post_merge_gate []` (plus the two slot limits). Run
`b3fad73d-a988-406e-826d-d82e28aa6932`.

1. Tool result (verbatim from the parent's transcript): `status:"running"`, `baseBranch:"main"`, three
   items each `state:"discovered"`, `excluded:[]`. **Doc text no longer matches the source:** the MCP result
   has no `verifierGates` field (`runSummary`, `plan-queue-tool-operations.ts:25-34`); the empty list is on the
   run's config (`planQueueList` → `config.verifierGates: []`, seen).
2. Rail: a `Queue triage` child and the workers appear as children of the parent (`parentId c6ktufc4z`),
   working directories `/private/tmp/aio-lt-1004-d-repos/pq-scratch/.worktrees/queue/2026-09-18-<name>-<hash>`.
   Rendered rail checked on a later run: `.instance-row.is-child` rows `└ Queue verifier · … (round 1)` with a
   `.plan-queue-marker` (`aria-label="Plan Queue verifier"`, `data-role="verifier"`).
3. Verifier: `PlanQueueVerifierSelect: workerProvider claude → provider codex (gpt-5.6-terra)`; each item passed
   in round 1 and its worker/verifier sessions were gone at the end (`listInstances` showed only the parent).
4. Panel/store states sampled every 15 s (`pq-timeline.log`): `discovered → working → awaiting-slot →
   verifying → landed`; `landing` was caught on the epsilon run in check 2. The panel (`/plan-queue`) showed the
   run, its summary counts and its items.
5. Git (`pq-check1-git.txt`): `main` = `b673eab Plan: …gamma_plan`, `12b2c2d Plan: …alpha_plan`,
   `faacf35 Plan: …beta_plan` over `base`; each commit has exactly `<name>.ts` and
   `docs/plans/…_plan_completed.md`; `git status` clean (untracked `_plan.md` copies gone); no `queue/*` branch;
   `git worktree list` shows only the root; `.worktrees/queue/` empty.
6. Parent: no question messages; final system message `Plan Queue run b3fad73d… (plans) ended: completed.
   Landed 3, parked 0, skipped 0.`

### Check 2 — a question reaches James through the panel with radio controls · PASS (with a doc update)

**The check as written no longer applies.** A plan whose `**Spec:**` link is missing is no longer a human
question: the triage agent investigates it and records an automatic technical decision (`plan-queue-readiness.ts`
`automaticDecisionPatch`; the prompt tells it to "investigate missing linked specs on existing plans
autonomously"). Observed: `delta` (missing `missing_spec_planned.md`) went `discovered` → `working` with
detail `Automatic technical decision (no new authority): implement-note-missing-spec …`, and landed
(`b9162b5 Plan: …delta_plan`). The question is raised only after triage, not "immediately".

To test the question path I used a plan that genuinely needs James (`epsilon`: "James must choose the
licence, MIT or Proprietary; nothing records his choice"). Run `63d96d89-e99c-474f-9e71-7ae4d8ceac46`:

- After triage the item became `needs-answer` with `decision.kind: human-authority` and options `mit`,
  `proprietary`, `skip` (`pq-items-now.json`, `NOTES.md`).
- The parent received the system message "Plan Queue needs James to decide on 1 document(s)…" with the
  `item_id` and the option ids, and relayed it without answering.
- Panel: `app-plan-queue-page` rendered three radios (`name=pq-question-0`, values `mit`/`proprietary`/`skip`)
  and a **Submit answer** button. I clicked the `mit` radio and Submit; the item went `working` → `verifying`
  → `landing` → `landed` (`d1e79ae Plan: …epsilon_plan`, containing `LICENSE.txt`, `epsilon.ts` and the
  completed plan).
- The earlier delta run was first spoiled by the environment pause above (triage interrupted); it was cancelled
  (`Run cancelled by James.`) and redone, which produced the result shown.

### Check 3 — restart mid-run · FAIL (new defects LT-700, LT-701)

Two normal quits (SIGTERM; the shutdown ran to `Cleanup complete {incompletePhaseCount: 0}`) of the dev app.

**Quit 1** (run `a3799290`, items `rone` `verifying`, `rtwo` `awaiting-slot`; this is also check 6): after
relaunch no `PlanQueueRecovery` failure was logged, the run stayed `running`, both items kept their branches and
worktrees. The `verifying` item got a fresh verifier (`xxo781iov`). **But** that verifier was spawned 6 s after the
coordinator initialised and 7 s *before* the orchestrator-tools socket was listening, with no orchestrator-tools
MCP; it ended its turn without a verdict and the item parked `verifier-unreliable` ("ended its turn without
reporting a verdict") → **LT-700**. The `awaiting-slot` item's worker and verifier, started later, worked and
`rtwo` landed in round 2 (`63f5c2b`).

**Quit 2** (run `0be3b82e`, `rthree`/`rfour` both `working`, `pq-restart2-pre.txt`): the shutdown itself ended
the run `completed` with both items `parked`, `worker-error`, `instance entered terminated`, so after relaunch
there was nothing to resume and no "app restarted" worker message → **LT-701**. A manual `resume-item` on
`rthree` re-queued it and it landed (`ef52301`). The workers had no uncommitted files yet at the moment of the
quit (only the worktree checkout), so "pre-restart files present in the worktree" was not exercised.

### Check 4 — provider-limit park · NOT RUN

Needs a genuinely exhausted provider account; none was available and I did not fake the notice. Related park
behaviour seen incidentally: a park with zero commits on the branch appends no `Plan Queue parked work:` line
(`appendParkedNote` only runs when `commitCount > 0`, `plan-queue-item-flow.ts:531-536`), and `resume-item` on a
parked item re-queues it and lands (rthree). Neither substitutes for this check.

### Check 5 — reconciler alert on a seeded unowned queue worktree · PASS

While the dev app was stopped: `git -C pq-restart worktree add -b queue/seeded-000000
.worktrees/queue/seeded-000000 main`. After relaunch `planQueueAlerts` returned `unowned-worktree` (that path,
branch `queue/seeded-000000`) and `unowned-branch` (`queue/seeded-000000`) — and nothing for the live run's own
`queue/…` worktrees (`pq-check5-alerts.json`). I then added `.worktrees/task-seeded-loop-abc123` (a loop-style
worktree): still no alert for it. The panel's alerts list rendered the same two alerts after **Refresh**. The
seeded directory and branch still existed afterwards; nothing was deleted.

### Check 6 — relaxation profile restore · PASS

Profile originals set beforehand: `computerUseAutonomyLevel: trusted`, `providersExcludedFromAutomation:
["copilot"]` (I set the second so the change is observable; the throwaway profile had `[]`). `relax_settings:
true` → both showed `unrestricted` / `[]` and `plan_queue_runs.relaxation_json` held
`{"entries":[{"key":"computerUseAutonomyLevel","original":"trusted","applied":"unrestricted"},
{"key":"providersExcludedFromAutomation","original":["copilot"],"applied":[]}]}`. Quit mid-run (settings file on disk
still relaxed). Relaunch: log `Plan queue restored a relaxed setting` ×2 then `Plan queue relaxed a setting for its
run` ×2 (`1791156565…`), settings relaxed again. When the run finished (`1791157221451`): settings back to
`trusted` / `["copilot"]` and `relaxation_json` NULL.

### Check 7 — landing commit runs this repository's hooks (real repository) · NOT RUN — needs James's authority

By definition it needs the real repository and the packaged app's `PATH`. **Supplementary only, not a pass:** in
a throwaway repo with a committed pre-commit hook (`core.hooksPath=.hooks`, the hook appends a line to a log),
a one-plan queue run landed `f7bbb32 Plan: …hooked_plan` (`hooked.ts` + `…_plan_completed.md`) and the log shows
the hook ran inside `.worktrees/queue/2026-09-18-hooked-5e5d30` at landing (`pq-hook-ran.log`).

### Defects filed

LT-700 (recovery spawns a verifier before the orchestrator-tools socket exists), LT-701 (a normal quit parks
every working item and ends the run). See `livetest-remediation-register.md`.

### Cleanup

All instances terminated, the dev app stopped, the profile and `/tmp/aio-lt-1004-d-repos/` removed (see the batch
report); no setting of James's real profile was touched. The shared `app.log` contained `Plan queue verifier
selected … provider copilot … licence-pinned` lines in my time window: those are not mine (my app never created a
Copilot instance and its profile has no Copilot account).

**Doc is not renamed:** checks 3 (failed), 4 and 7 (not run) remain.

## Evidence run — 2026-10-27 (isolated queue worker)

### Scope and evidence

Built and launched from the AIO-supplied worktree
`/Users/suas/work/orchestrat0r/ai-orchestrator/.worktrees/queue/2026-09-18-plan-queue-447127`,
branch `queue/2026-09-18-plan-queue-447127`, starting commit `80412201a`.
This document was read and edited only at its root-checkout absolute path. It was not copied
into the worker checkout or renamed. No project code was changed, no project commit was made,
and no project branch or worktree was created, switched, merged or deleted. The existing
coordinator regression tests use their own temporary Git fixtures.

Small retained evidence lives in that worker checkout at
`docs/plans/evidence/2026-10-27-plan-queue/`: `report.json`, `seal.json`, `receipts.jsonl`, build
and focused-test logs (`.txt` so Git does not ignore them), `app-evidence.txt`, `preflight.json`, `restart-preflight.json`,
`isolated-status.json`, `usage-evidence.json` and `load-samples.jsonl`.
The seal records file digests and the owning document's digest; it does not assert that open
checks passed. Command receipts preserve failed attempts as well as successful ones.

- `npm run build:main` passed (01:11:46–01:12:55 UTC).
- `npm run build:renderer` passed (01:13:05–01:13:37 UTC).
- `npm run build:aio-mcp-dist` initially refused the default Homebrew Node because it lacked
  the SEA fuse. Retried with the already-installed version from `.nvmrc`, Node v24.22.1,
  through this command's PATH only; passed (01:14:19–01:14:27 UTC). No dependency was installed
  and no global runtime setting was changed.
- Profile `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-03447127`, CDP port `9722`, built renderer
  served by the worker on port `47672`. The default Electron launch failed at sandbox startup,
  matching the runbook's existing environment warning. The documented
  `--no-sandbox --disable-gpu` launch worked; `--js-flags=--max-old-space-size=8192` kept the
  worker's tracked process as the actual app process.
- CDP enabled `Emulation.setFocusEmulationEnabled` before evaluation. This Electron does not
  implement `Emulation.setPageVisibilityOverride`; the error was retained. Both preflights
  independently returned `document.hidden: false`, `visibilityState: visible`, the live
  `electronAPI`, and successful `planQueueList` responses with zero runs/alerts. No forced
  Angular change detection was used. The fresh profile remained on `/setup`; panel navigation,
  rail nesting and worker/verifier UI were not tested.
- Browser Gateway health reported `windows-pc` enabled, running, fresh, and commands deliverable.
  No everyday browser tab, installed app, real queue run, account setting, project branch,
  index or commit was changed. The only root-checkout edit is this owning document.
  Process enumeration was explicitly denied (`Operation not permitted`);
  only worker-owned child handles and known PIDs were used for app cleanup.

**Isolation limitation found in final review:** the first launch's own stdout logged
`CodexPrivateRolloutReconcile` at 01:14:45.156 UTC: 76 candidates, 75 rewritten, one missing file
skipped. This is existing startup maintenance, wired at
`src/main/app/late-runtime-initialization-steps.ts:294`. Its default database lives in the
shared AIO-owned Codex store (`codex-home-manager.ts:49` derives it from HOME, not userData),
and the reconcile function backs up before updating rollout-path metadata
(`codex-private-rollout-reconcile.ts:100`). Thus the isolated Electron profile does **not**
isolate every shared provider-history side effect. The logged rewrite count is retained in
`app-evidence.txt`; no before/after session-content comparison was made. The shared store and
its safety backups were preserved rather than treated as disposable test runtime. No new
provider session was needed to trigger this maintenance, and no claim of zero shared-state
writes is made.

### Check 3 — restart mid-run · OPEN, technical prerequisite

The intended disposable-repository recovery run was **not started**. The runbook requires
waiting above load average 30 before dispatch. Initial host readings were 47.59/55.28/58.27;
later readings rose above 100. Durable samples at 01:19:02 and 01:19:54 UTC show approximately
105.85/95.34/77.47 and 105.20/97.57/79.37. No load threshold was raised and no competing process
was stopped. This is an agent/runtime scheduling prerequisite, **not an action only James can
perform**.

Safe partial evidence:

1. App process 75353 ran at 01:15:00 UTC, received SIGTERM from its owning controller, logged
   `Cleanup complete { phaseCount: 8, incompletePhaseCount: 0 }` at 01:18:11.778 UTC and exited
   normally at 01:18:32 UTC. Its PID was confirmed absent.
2. The same isolated profile was relaunched at 01:19:02 UTC. The post-restart renderer preflight
   succeeded at 01:19:53 UTC. There were no queue runs to recover. This verifies a normal empty
   profile restart only; it does **not** exercise either historical defect.
3. The real boot wiring logged the tools-server listening event before
   `Plan queue recovery continuing; orchestrator-tools RPC is listening`. The first successful
   launch waited 25,958 ms. This confirms the readiness waiter executes in this built app; no
   recovered verifier was present, so tool injection and a real verdict remain untested.
4. `npm run test:quiet -- src/main/plan-queue/plan-queue-instance-tracker.spec.ts` passed.
   A separate focused coordinator command selected the tests named
   `defers a recovered verifier until orchestrator tools are listening`,
   `respawns a worker for a working item whose session died`, and
   `leaves a removed worker working during app shutdown`; all selected tests passed.
   These use scripted instances and temporary repositories, **not live provider sessions**.

Still required: once the shared host can admit work normally, use the queue's managed lifecycle
in one disposable repository. Quit with working items that already have files in their
worktrees; confirm new workers, the restart prompt, unchanged branches and retained files, then
completion. Also quit with a verifying item and confirm a new verifier has the tools and reports
an accepted verdict. LT-700 and LT-701 stay live-pending until those observations exist.

### Check 4 — provider-limit park · OPEN, genuine limit cycle not exercised

At 01:14:05 UTC (repeated at 01:22:22 UTC), read-only queries of the production limit ledger found an active Grok record
and two OpenCode records. The current queue database
`~/Library/Application Support/harness/loop-mode/loop-mode.db` contained **no** items whose
`park_reason` was `provider-limit`. The old top-level `loop-mode.db` named in the original
prerequisites has no `plan_queue_items` table; that failed query is recorded, and the corrected
query was run rather than treating the failed query as evidence of absence.

At 01:16:59 UTC the isolated app's real `quotaGetAll` response showed ordinary usage available
for Claude and Codex; Copilot retained monthly usage. Cursor reported both included and
on-demand windows at 100% used. Grok reported 100% remaining despite its durable limit record;
OpenCode's snapshot was not applicable. These are quota observations, **not final assistant
limit notices**. In particular, the Grok observations conflict, so its ledger row alone cannot
prove current exhaustion. The exhausted-looking Cursor snapshot was retained as a candidate
for a later safe probe, without manufacturing usage or inferring that a queue worker parked.

No provider turn was sent, no limit was fabricated or account exhausted, and no billing,
reset-credit, credential or account-routing change was made. Host overload also prevented
dispatching a bounded genuine-limit probe. Thus none of the required park reason, notice,
retained branch, removed worktree, parked-note or Resume/landing assertions is passed.

Still required: during a safe dispatch window, obtain a genuine provider limit through an
already-authorized account and the live disposable queue run, capture its notice and all park
artifacts, then use Resume after real quota returns and observe landing. This remains a
technical/provider prerequisite, **not a generic request for James to supply credentials**.

### Check 7 — real-repository hooks and packaged-app PATH · OPEN, authority and prerequisites

No current instruction authorizes this worker to start a second queue run against the real
repository or land a test commit there. The worker task restricts git changes to its supplied
checkout and leaves harvest/integration to the coordinator. The recorded automatic readiness
decision explicitly does not grant further authority. In addition, checks 3 and 4 remain open,
so the check's requirement that checks 1–6 pass has not been met.

The running outer queue is **not** a substitute for observing this check: this worker has not
seen its eventual verifier, landing, hook output or resulting commit. The packaged app was
neither restarted nor used to create a test run. No claim is made about its PATH, regenerated
files or exclusion of another session's uncommitted changes.

Exact human boundary: after checks 1–6 pass, James must explicitly authorize one identified,
low-risk real-repository queue item for this purpose, unless the coordinator can supply existing
explicit authority. The coordinator then owns the run and its landing. Until then, retain this
check. This is the only remaining check in this run with a human-authority prerequisite.

### Verification and cleanup

The final command outcomes and runtime-removal evidence are recorded in `report.json` and
`receipts.jsonl`. No full suite or lint run was used: there is no source change, and the runbook
prohibits a full suite alongside active campaign workers. Builds, the two TypeScript checks
and the focused shutdown/recovery regressions are supporting checks only. No new product defect
was reproduced, so no remediation entry was added and no completed remediation plan was edited.

The runbook's instruction to update `livetest-backlog.md` conflicts with that file's current
header, which says it is historical and **do not add current status here**. Current evidence is
therefore recorded in this owning document. Historical backlog counts were not rewritten.

Both TypeScript gates passed: `npx tsc --noEmit` and `npm run typecheck:spec` (the latter uses
the required larger heap). The final app process, 61598, exited normally at 01:20:41 UTC after
the worker requested its normal shutdown. All three app PIDs created during the attempts were
confirmed absent; both worker-owned ports refused connections after their servers closed.
The throwaway profile, worktree `dist/` and disposable scratch output were removed after evidence
was archived and sealed. No dependency was installed; the pre-provided dependencies and shared
cache symlinks were preserved. No provider instance or automation was created, so none needed
termination or deletion. No setting was changed by the worker. The AIO-managed worktree remains.

**No check was newly closed.** Checks 3, 4 and 7 remain open; this document must not be treated as
completed on the strength of the supporting builds, unit tests or empty-profile restart.


## Evidence run — 2026-10-27 (verification-round retry)

### Setup and progress

Retried from coordinator checkpoint `ddb3f3388` in the same supplied worktree. No project source
was changed. The previous round's dated evidence above remains historical; this section supersedes
its current-state conclusions when an actual recheck below supplies newer evidence.

At 01:56–02:02 UTC, load was below the normal threshold (initially 10.15/18.98/29.88).
The main-process, production-renderer and bundled MCP builds all exited 0, using the existing
pinned Node v24.22.1 for the MCP build. The tracker regression and three focused coordinator
recovery regressions also exited 0. These are supporting checks, not live-recovery passes.

The first launch at 01:59:54 UTC reached `Work controls` but failed with `SqliteError: database is
locked` at 01:59:56.782 UTC, before creating a renderer target. It was normally stopped; process
18306 exited 0 and was confirmed absent. Retrying the same isolated profile at 02:01:02 UTC
succeeded without changing source or the installed app. The exact observed failure and its
remediation record are recorded below once triage is complete; this startup recovery is not a
queue-restart assertion.

The successful launch uses `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-03447127`, debug port 9722,
and the worktree-built renderer on port 47672. Focus emulation was enabled before every CDP
assertion; the real document reported visible/not hidden. `Emulation.setPageVisibilityOverride`
remains unsupported by this Electron, with that protocol refusal retained rather than ignored.
Only the isolated profile's pause toggles and queue provider choices were changed.

A small new disposable repository was created beneath this worktree's `_scratch/` (no checkout
or dependency tree was copied). Its two untracked plans require real workers to write a module
and a Node test, then wait on a controller-owned ignored marker. This creates an observable
busy interval without artificial CPU load. The coordinator alone owns its branches, worktrees,
checkpoints, landing and document closure. Run `f08c382e-b457-4fee-9de4-611949a56757` started at
02:02:50.765 UTC, with two worker slots, one verifier slot and normal max load 30. The real
Claude/Sonnet triage accepted both documents. They queued, but a later external host-load rise
(53.58/35.98/32.88 at 02:04:06 UTC) temporarily prevented worker dispatch. No threshold was
raised and no other session's process was stopped.

### Written procedure and evidence-retention corrections

Corrected the current database prerequisite to `<userData>/loop-mode/loop-mode.db`, the MCP
summary assertion to read gate configuration through queue IPC, and check 2 to use a genuine
human-authority/input question after triage rather than a missing-spec technical investigation.
The prior dated observations are preserved.

The first worker had committed 27 files of disposable evidence. Removed its 24 helper scripts,
raw snapshots, process-named test results and logs from the proposed change. Only `report.json`,
`seal.json` and `receipts.jsonl` remain in the evidence directory. The final report will retain
small inline observations and command outcomes; the final seal covers those retained artifacts
and this owning document. No durable evidence will depend on a deleted scratch log.

### Check 3 — working-item restart subcase

At 02:08:30.644 UTC, both items were `working` and both real Claude/Sonnet workers were `busy`.
Alpha worker `ciseeq0y3` had written `alpha.mjs` and its assertion test on
`queue/2026-10-27-alpha-9c4c84`; beta worker `c7rsbgwjf` had written `beta.mjs` and its assertion
test on `queue/2026-10-27-beta-45b3fa`. Four SHA-256 file digests were recorded before shutdown.
The owning controller sent SIGTERM; app process 42475 exited 0 at 02:08:35.059 UTC and its PID
was absent. The stopped profile's real SQLite database still held the run as `running`, both
items as `working`, both original branches, and NULL park reasons. All four files retained their
exact pre-quit bytes. Thus LT-701's shutdown-time `worker-error` park was not reproduced.

The same profile relaunched at 02:08:47.405 UTC (process 99997). At 02:09:28.535 UTC, the items
had new busy workers `cuf73gpm7` and `csy2hfdm5`, the same branches/worktree paths and all four
unchanged files. Each replacement's first user message explicitly said `Reason for the resume:
the app restarted.` These assertions used live IPC plus independent filesystem hashes, not a
seeded store, scripted instance or an empty-profile restart. The controller released the ignored
worker marker only after confirming the stopped database and retained files. Full check 3 still
awaits the verifying-item restart and final successful landing below.

### Check 3 — verifying-item restart subcase

The normal admission gate eventually opened (02:28:58 UTC load 15.71/27.85/37.68; the actual
scheduler checks the 1- and 5-minute averages). At 02:29:03.714 UTC, alpha was `verifying` with
busy real Codex/Terra verifier `x80b36zjh`, beta was `awaiting-slot`, and neither item had a park
reason or verdict. The controller normally stopped app process 99997; it exited 0 at
02:29:04.264 UTC and was confirmed absent. The same profile relaunched at 02:29:20.904 UTC.

Own-process log ordering on the replacement launch:

- 02:29:40.315 UTC: orchestrator-tools RPC server listening (socket value omitted).
- 02:29:40.409 UTC: Plan Queue recovery continued after waiting 17,331 ms.
- 02:29:40.412 UTC: replacement Codex verifier `xykv35cww` registered.
- 02:29:40.972 UTC: its real CLI spawned.

At 02:29:46.298 UTC, live IPC showed that replacement busy on the same alpha branch, beta still
awaiting its slot, and no park reason. The controller had released the ignored verifier marker.
At 02:31:08.446 UTC, alpha was `landed`, round 1, with an accepted `PASS`, no findings and its
configured verifier command recorded with exit code 0. The archived replacement verifier's own
summary also reported the two real tests passed and the import smoke succeeded. This is actual
verdict-tool delivery and landing, not an inference from the waiter existing in source.
LT-700's missing-tools failure was not reproduced. Beta's verifier `xoaj4svee` then started.
The final run and Git assertions are recorded below after it settles.

Probe limitation retained: an additional stopped-database multi-assert probe failed before it
printed or saved its snapshot. Its output is an AssertionError, not a product diagnosis, and it
is not used as evidence of the stopped verifying row's exact state. The pre-quit and post-relaunch
live snapshots, normal app exit and the replacement's accepted verdict are independent retained
evidence. The later SQLite read used an explicit item order and agreed with live IPC.

### Check 4 — bounded Cursor probe · OPEN, genuine exhaustion unavailable

The 02:01:21 UTC live quota response still reported Cursor included and on-demand usage both
100% used, reset 2026-11-03 15:09:40 UTC. Once ordinary admission was possible, the worker did
not carry that snapshot forward as proof: it started disposable single-item run
`2bbf0824-a027-4052-aa33-67f79cd41f38` at 02:31:07 UTC with Cursor `composer-2.5`, a real model
returned by the installed CLI's model list, and a Claude/Sonnet checker. The same fixture's
normal max-load threshold remained 30. No billing, reset credit, sign-in or real-profile
routing setting changed; only this isolated profile's run defaults were set.

Actual outcome contradicts the candidate exhaustion hypothesis. Cursor triage `u7kko3j96`
spawned at 02:31:11.356 UTC and classified the plan ready. Cursor worker `ugyg4p9hg` spawned
at 02:31:21.876 UTC, wrote `limit-probe.mjs` plus an importing strict-equality Node test and
exited 0 at 02:31:34.268 UTC. Live IPC then showed `awaiting-slot`, NULL park reason/detail and
no provider-limit verdict. The two module/test files were independently read in its worktree;
the main log identifies both real Cursor spawns and the worker's exit status. The request was
served successfully despite the quota snapshot. No repeat workload was sent to exhaust it.
Its ordinary verifier/cleanup outcome is recorded below; that does not satisfy a limit cycle.

A read-only production ledger check found only existing Grok/OpenCode entries sourced from
`quota-snapshot`, not a preserved genuine final assistant notice. Grok still conflicts with
its current available-usage response. No genuine worker limit/park/resume cycle is available
from those records. Check 4 remains open for a naturally occurring exhausted account and
subsequent real quota recovery. This is an external provider-state prerequisite, not a missing
choice, credential task or action reserved for James. No fabricated notice or reset was used.

### Final live outcomes and per-check status

At 02:34:32.346 UTC, the recovery run was `completed`, with both alpha and beta `landed` in
round 1. Both accepted verdicts were PASS with no findings and each required gate at exit 0.
Git independently showed one squash commit per recovery item: `bc3f1548` (alpha) and `8a73888b`
(beta), each containing only its module, its importing assertion test and its completed plan.
No recovery failure appeared in the worker-owned app output. These observations close check 3
and confirm LT-700/LT-701 live, rather than relying on their prior regression coverage.

The bounded Cursor run also completed normally: at 02:36:40.119 UTC it was `completed`, its
single item `landed` in round 1 with the Claude checker's accepted PASS and `node --test
*.test.mjs` at exit 0. Its commit `db4fdd9b` contains only the probe module, test and completed
fixture plan. This is positive evidence that the account could serve this request; it supplies
none of check 4's genuine limit assertions. No additional exhaustion probes were run.

At 02:37:17 UTC, the disposable repository was clean, had no `queue/*` branches and had just
its root worktree. No original active fixture plans remained. The application API showed no
remaining instances or automations. Only fixture/coordinator commits were made; the worker
made no commit in the real project and did not change its branch/worktree lifecycle.

| Check | Actual status after this retry | Evidence / exact remainder |
| --- | --- | --- |
| 1 | Historical PASS retained | 2026-10-04 check 1 evidence; not rerun. |
| 2 | Historical PASS retained; written steps corrected | 2026-10-04 genuine question path; missing specs remain technical work. Not rerun. |
| 3 | **PASS, live 2026-10-27** | Busy workers + existing files survived normal quit; new restart prompts on the same branches; busy verifier replaced only after tools readiness; accepted PASS verdicts; both items landed and their Git ownership was cleaned. |
| 4 | **OPEN, provider prerequisite** | The known exhausted-looking Cursor candidate was actually tried and succeeded. Still needs a genuine final assistant limit notice, `provider-limit` park, retained branch, worktree/parked-note assertions and Resume through real quota recovery to landing. No human action is currently identified. |
| 5 | Historical PASS retained | 2026-10-04 reconciler evidence; not rerun. |
| 6 | Historical PASS retained | 2026-10-04 relaxation/restart/restore evidence; not rerun. |
| 7 | **OPEN, real authority boundary and check 4 prerequisite** | No second run against the real repository or installed app was started. After checks 1–6 pass, an identified low-risk real-repository item needs explicit existing authority established by the coordinator, or James's authorization. The coordinator owns landing. Packaged-app PATH, real hooks/generators and exclusion of unrelated uncommitted work remain unverified. |

The current task grants isolated disposable recovery/probing and forbids worker-owned project
commits or branch changes. The automatic readiness text expressly does not grant further
authority. No source in the current instructions establishes the extra real-repository test
landing authority. This is the exact remaining human boundary for check 7; a routine technical
choice, credential lookup or temporary host load is not labelled "needs James".

### Verification, new defect and cleanup status

Current command results: main-process build, production-renderer build, bundled MCP build,
`npx tsc --noEmit`, `npm run typecheck:spec`, `npm run lint`, the tracker regression and the
three focused coordinator recovery regressions all exited 0. After both fixture runs landed,
a separate real Node runtime command ran all four combined fixture tests successfully.
The retained command receipts include stdout summaries and exit codes. No production source,
test assertion, dependency manifest, test configuration or compiler/lint suppression changed.

The application-wide full/slow suites were not run: this is an evidence/documentation change,
and the campaign runbook forbids the full suite alongside other active campaigns. Project
size/UI-hint checks were not repeated because no application source or user-interface copy
changed. Historical checks 1, 2, 5 and 6, the real-repository hooks/PATH and a genuine limit cycle
were not reverified and are not implied by the supporting builds/static checks. The queue's next
fresh verifier still judges this worker's document and retained artifacts; this worker does not
self-certify the campaign as complete.

Filed new defect LT-708 in the worktree remediation register (index plus full observation,
confirmed failure path, explicitly unproven lock-owner hypothesis, required behavior and
acceptance). Its matching implementation-status plan is untracked in the root checkout at
`docs/plans/2026-10-27-plan-queue-startup-remediation_plan.md`; implementation remains open.
The runbook still points to appending to a completed remediation plan, which conflicts with the
current instruction never to add new scope to completed documents and the register's existing
active-follow-up convention. A new active follow-up was used. The historical backlog's own
header forbids adding current status, so current status stays in this owning document.

Restored the isolated profile's original pause toggles and empty queue-routing defaults through
live IPC. The API confirmed zero remaining instances and automations before shutdown. The last
app process, 72705, exited normally at 02:37:38.595 UTC and was immediately confirmed absent.
A final independent PID check at 02:38:05 UTC confirmed all four owned app processes and all
thirteen observed provider child PIDs absent; the two owned server ports refused connections.
The installed app and shared provider stores were not stopped or removed. As already documented
in the earlier run, Electron profile isolation does not isolate every shared provider-history
maintenance path; shared provider state is not claimed to have been write-free.

The report, seal and receipts are written before runtime removal. Their final cleanup receipt
and refreshed seal record the actual removal outcome. No dependency or browser was installed.
The pre-provided dependency tree and its shared cache link are preserved; no copied checkout
or node_modules tree was created. The AIO-managed project worktree stays in place.

**Campaign result: 5 of 7 pass; checks 4 and 7 remain open.** Leave the document's active filename
unchanged and report `documentComplete: false` to the coordinator. A genuine external state or
authority boundary is not repaired by renaming the document or declaring an unrun check passed.

Runtime removal confirmed at 2026-10-27T02:44:33.448897+00:00: the worker-created `dist/`, `_scratch/` (including the
disposable fixture and test logs), and `/tmp/aio-lt-queue-03447127` are absent. The first removal
attempt failed with ENOTEMPTY at `dist/src`; `.DS_Store` remained. The receipt retains that
failure. Moving the owned output beneath scratch before removal succeeded; no writer was
identified and no unrelated process was stopped. The three recorded Codex private temporary
homes were already absent after adapter cleanup. Only the report, seal and command receipts
remain in the evidence directory. Pre-provided dependencies and the AIO-managed checkout were
preserved. No completed-name rename or project commit was made.

> Plan Queue parked work: `queue/2026-09-18-plan-queue-447127` — 2 commit(s), reason: land-blocked.


## Evidence run — 2026-10-27 (campaign-defects queue worker)

Restart check NOT RUN in this campaign worker. Its current brief explicitly prohibits commits, branch creation and worktree creation, all required by the disposable queue fixture. The isolated profile had zero queue runs. Real startup-tools ordering with an empty queue and normal app shutdown were observed only as prerequisites; neither is represented as recovered-verifier or working-worker acceptance. Separate explicit fixture Git authority remains necessary.

Full scoped evidence: [campaign final handoff](2026-10-05-livetest-campaign-defects_livetest.md), with command/observation receipts in `2026-10-05-livetest-campaign-defects_evidence/2026-10-27-bd99c0f5/` in the assigned queue checkout. Source f5fffc23c653de06d1dfe409f74b0f776dc2e1db; isolated profile and all owned providers were stopped. No completed-name rename or source repair is claimed.

## Startup-lock remediation evidence — 2026-11-03

This is scoped supporting evidence for the startup failure reported by the root checkout's
27 October retry, historically labelled LT-708. It does not rerun or close any of the queue
checks above. The original lock owner remains unknown.

Implementation status: [startup remediation plan](2026-10-27-plan-queue-startup-remediation_plan.md).
The inherited WAL retry already recovers from an actual writer lock, which returns
`SQLITE_BUSY` immediately despite the driver's five-second busy timeout. A controlled holder
that becomes a reader after 4.5 seconds exposed a separate defect: the retry then spent another
native timeout waiting, taking 9,747.8 ms. The new native regression failed before the correction.
The helper now owns the five-second wait, restores the previous native timeout on success or
failure, and still surfaces persistent contention and unrelated errors. No database, migration
history, settings or installed app was replaced.

Current compiled facade and actual context-worker entrypoint started concurrently on an empty
owned profile and again on the same profile. Both launches exited normally; the worker emitted
ready and answered stats/shutdown. All 75 migrations were present once with expected checksums,
integrity checking returned `ok`, and reuse left every migration row/timestamp unchanged. These
are short-lived native child-process checks using Electron as Node, with no window or browser.
They do not certify the desktop/utility-process launch. Exact remaining desktop steps are in
[the startup live checks](2026-10-27-plan-queue-startup-remediation_livetest.md).

Command receipts, full logs, native results and cleanup/seal records are retained in the assigned
queue worktree at `docs/plans/evidence/2026-11-03-plan-queue-startup/` until coordinator harvest.
The full suite and final acceptance are reserved for the queue verifier. The historical register
anchor is absent in this queue base; the newer root register also reserves LT-708 for another
campaign's numbering reconciliation. This evidence retains the original campaign label without
overwriting or inventing a conflicting numbered record. Coordinator integration must preserve
that distinction.

## Evidence run — 2026-11-10 (check 7, real-repository landing)

Authority: the recorded readiness decision for this item says James allowed one real landing in this
repository for check 7, then record the result. This run used that one landing and no other.

### Setup

- Worktree `.worktrees/queue/2026-09-18-plan-queue-2adfef` (branch `queue/2026-09-18-plan-queue-2adfef`, base `f4cc70357`).
  `npm run build:main`, `npm run build:renderer` and `npm run build:aio-mcp-dist` (Node v24.22.1 on that command's PATH only, as before) all exited 0.
- A queue worker cannot call `plan_queue_start` (it is parent-only; the call answered "tool unavailable"). So the run was started
  from my own isolated dev app: profile `/tmp/aio-lt-queue-b32adfef`, CDP port 9562, built renderer served by a small static
  server on 47562, launched with `--no-sandbox --disable-gpu` and the heap flag (runbook). Focus emulation was enabled first;
  `document.hidden` was `false`. In the throwaway profile only, I turned off the pause toggles and moved the thin-client port.
- The first launch showed no window after about 40 s and I stopped it. The log said the thin-client port 4880 was in use (the
  installed Harness holds it). The relaunch took about 65 s to show a window, so the first launch may simply have been slow;
  the port clash is not proven to be the cause and no defect is filed. An earlier campaign logged the same port message as harmless.
- A parent session was created through `createInstance` (Claude, `sonnet`, cwd = this repository's root) and the run started with
  `planQueueStart` (`glob` = the one probe plan, `verifierGates: []`, `postMergeGate: []`, one worker slot, one check slot,
  `maxRounds` 2, default load limit 30 unchanged). The probe plan is
  `docs/plans/2026-11-10-queue-hook-probe_plan.md`: create `docs/queue-hook-probe.md`, change nothing else.

### Result

Run `5131ed8f-489e-4e3a-a869-44d2ad1b29de`, item `aa37ffe7-5667-470f-92c6-e342d4df4101`, from the isolated profile's
`plan_queue_item_events` (read-only):

| UTC | State |
| --- | --- |
| 02:37:40 | `queued` |
| 02:57:41 | `preparing` (waited about 20 minutes: the 1- and 5-minute load averages stayed above 30 during that wait; the limit was not raised) |
| 02:58:33 | `working`, Claude/Sonnet worker `c4cmbrswq` |
| 02:59:03 | worker reported; `awaiting-slot` at 02:59:05 |
| 03:00:01 | `verifying`, Codex `gpt-5.6-terra` checker `xvv51qgk6` (a different provider from the worker) |
| 03:02:36 | `landing`, round 1, verdict PASS with no findings, `landing_refusals` 0 |
| 03:03:16 | `landing-timing`: outcome `landed`, `commitCheckMs` 4516, `publishMs` 4517, `totalMs` 40302 |
| 03:03:18 | `landed`, commit `20d5260cdf2a5626f49374053a374e02d2ce5736` |

Git, checked in the root checkout after landing:

- `main` shows `20d5260cd Plan: 2026-11-10-queue-hook-probe_plan` (parent `661f79daa`, which another session had landed just before).
- `git show --name-only` lists exactly four files: `docs/queue-hook-probe.md`, the plan's `_plan_completed.md`, its
  `_closure_completed.json` and a `_history_<hash>_completed.md` snapshot. Nothing from the root checkout's many uncommitted or staged changes
  (665 status entries at the time) is in the commit; the only staged "probe" path there is another session's `probe.png`.
- The content of `docs/queue-hook-probe.md` is the heading and the one sentence the plan asked for.
- `git branch --list 'queue/*hook-probe*'` and `'integration/queue/*'` are empty; no worktree for the item remains; `.worktrees/queue/` has no probe folder.
  `integration/main` is from 2026-09-24 and is not this run's.
- The active `docs/plans/2026-11-10-queue-hook-probe_plan.md` is gone from the root (replaced by the completed copy in the commit).
  Two untracked leftovers remain in `docs/plans/`: `2026-11-10-queue-hook-probe_history.md` and a hidden
  `.2026-11-10-queue-hook-probe_plan.md.aio-retained-…` file. They are the queue's own copies, left in place.

### Check 7 against its written expectations

| Expectation | Observed |
| --- | --- |
| Step 1: one small, low-risk plan in this repository | **Done.** A one-file probe plan, one run, one landing. |
| Step 2: landed commit holds the code and `_plan_completed.md` | **Met.** Both are in the commit. |
| Step 2: nothing from another session's uncommitted work | **Met** for the commit's four files; the root's other changes were not swept in. |
| Step 2: regenerated artifacts included when the hook regenerates them | **Not exercised.** The commit changed no source, so nothing needed regenerating and none was added. |
| Step 2: `app.log` shows the hook's generators and `test:staged` running | **Not observed.** The log keeps hook output only on failure. The only direct trace is the landing timer: `git commit` ran with hooks for 4.5 s and exited 0. A docs-only commit has no source files, so `test:staged` has nothing to run; this run cannot show it running. |
| Step 3: from the packaged app, the hook finds `node`/`npm` | **Not observed.** The run used the dev app. Supporting check only: the compiled `buildCliEnv()` (the function the hook's commit uses) run from a process started with `PATH=/usr/bin:/bin` finds `node` and `npm` (Node v24.22.1) and `git`. That shows the builder works, not that the installed app does. |

### Status of the remaining items

- **Check 7: partly proven, still open.** The landing path in the real repository works end to end. Still unproven: hook output with
  generators and `test:staged` doing real work, and the installed app's `PATH`. Closing them needs a second landing whose
  commit changes source files, run from the installed Harness. James's authority covered one landing, which this run used, so a repeat
  needs his new approval. A worker cannot start a run itself (parent-only tool).
- **Check 4: still open**, unchanged: it needs a genuine provider limit. Nothing was fabricated.
- **Checks 1, 2, 3, 5, 6:** earlier passes retained, not rerun.
- No new product defect was reproduced, so nothing was added to the remediation register.

### Cleanup

The parent session was terminated (no instances remained) and the dev app was closed through the browser socket; the static
server was stopped and its port refused connections. Alerts: the dev app listed 47 reconciler alerts, which is an alert list only;
the repository still had its 24 worktrees (23 queue worktrees plus the root) afterwards. The throwaway profile, scratch helper scripts and
`dist/` output created by this worker were removed after the report, seal and receipts were written.
`npm run typecheck` and `npm run typecheck:spec` both exited 0; no source file was changed and the full suite was not run.

## Evidence run — 2026-12-09 (second real landing and a genuine limit cycle)

Authority: the recorded readiness decision for this item allowed **one more** real landing in this repository
that changes source files. It was used once (below). Nothing else was landed.

Where the evidence comes from. The earlier worker session for this item ran the landing from its own dev app
(profile `/tmp/aio-lt-queue-c8275463`, port 9685, on this Mac: the item's own `job-placement` event says "This job
runs on this Mac because no other computer is set to take Plan Queue jobs") and ended before writing it up. This
session found that app still running, read its database and `app.log` (UTC times below), compared them with git,
then closed it. The installed Harness figures are read-only queries of
`~/Library/Application Support/harness/loop-mode/loop-mode.db` (the installed app's own log paths point into
`/Applications/Harness.app/Contents/Resources`, so it is the packaged build).

### Check 7 — second real landing, a source change

Probe plan `docs/plans/2026-12-09-queue-hook-probe-source_plan.md`: add one `/** … */` line above
`resolveCacheTtlMs` in `src/shared/utils/cache-ttl.ts`, change nothing else. Run `baa8ae59-…`, item
`a9b3bc03-02a4-4f0c-97eb-8ffb1fb965f2`, one worker slot, `verifier_gates []`, `post_merge_gate []`.

| UTC | What happened |
| --- | --- |
| 13:24:30 | Run started (Claude/Sonnet parent in the repository root). |
| 13:24–13:43 | The Claude worker could not start: "claude (sonnet) has no usage left until 11 Dec, 22:59" (`PlanQueueUsageWait`, repeated every five minutes). Workers were then re-routed from the panel to Claude/Opus (same message) and then to Codex. |
| 13:49:35 | Codex worker reported; the Copilot checker entered `error` straight away, twice, and the item parked `verifier-unreliable`. The cause was not diagnosed (a fresh dev profile has no Copilot sign-in on record); no defect is claimed. |
| 13:50–14:17 | Resumed with an Antigravity checker (`Gemini 3.8 Flash`), which gave no verdict for about 23 minutes; the checkers were then switched to Cursor `composer-2.5`. |
| 14:18:22 | Cursor checker PASS (round 1); `landing`. |
| 14:20:45 | `landing-timing`: `outcome: landed`, `commitCheckMs` **137373**, `publishMs` 2258, `totalMs` 143205, `landing_refusals` 0. |

Git, checked from this worktree afterwards:

- `main` holds `72f575e48 Plan: 2026-12-09-queue-hook-probe-source_plan` ("Landed by Plan Queue after 1 verification round(s)").
- `git show --stat` lists four files only: the plan's `_plan_completed.md`, its `_closure_completed.json`, a `_history_…_completed.md`
  snapshot, and `src/shared/utils/cache-ttl.ts` (**1 line added**, the requested comment). Nothing from the root checkout's other
  uncommitted work is in the commit.
- No `queue/*hook-probe*` or `integration/queue/*hook*` branch and no worktree for the item remains. The root checkout still
  has the queue's own untracked copy `2026-12-09-queue-hook-probe-source_history.md`, as after the November run.

Against check 7's written expectations:

| Expectation | Observed |
| --- | --- |
| Run one small plan in this repository | **Met** (twice now: 10 November, docs-only; 9 December, source). |
| Landed commit holds the code and `_plan_completed.md`; nothing from another session | **Met** (four files above). |
| Regenerated artifacts included | **Not needed for this commit** (a comment-only change regenerated nothing). Met by an installed-app landing: `e2f69de60` (`dec-07-scheduled-jobs_plan (Step 3)`) includes `docs/generated/architecture-inventory.json` and `scripts/ui-hints/wording-ledger.json`. |
| `app.log` shows the hook's generators and `test:staged` running | **Not observable on success, by design.** Hook output is kept only when the hook fails, and `test:staged` is skipped when the staged code equals the tree the checker already tested (`scripts/run-git-hook.js:114-124`, `plan-queue-squash.ts:191-196`). What was observed: the commit step took 137 s here against 4.5 s for the docs-only landing, so the hook's slower steps ran. I cannot say from this evidence whether `test:staged` ran or was skipped. |
| Packaged app: the hook finds `node`/`npm` | **Met on the installed build, by its outcomes.** The hook calls `npm` through `buildCliEnv()` (`plan-queue-squash.ts:191`; `run-git-hook.js` returns exit 1 if `npm` cannot start, which would refuse the landing). Since 10 November the installed Harness landed 563 items with **0** landing refusals; 155 had a commit step over 60 s (real hook work). Source-changing examples, all landed by the installed app: `7d1fb8549`, `6292fbe31`, `e2f69de60`, `43d1f0e51`. No `command not found` / `npm: not found` text appears in any item detail since then, nor in the five retained `app.log` files. The only match in the database is `dff5dd15` on 6 November (`worktree-error`, `npm ci`), which is the checks step, not a landing, and predates the PATH check. |

Limits of this evidence, stated plainly: this item's own second landing ran from a dev app, not the installed one; the
installed-app claim rests on the outcomes above, not on a landing I started there; and the hook's own text was not seen.

### Check 4 — provider usage limit

No limit was fabricated and no account was exhausted. These are genuine events in the installed app's real queue:

- **This item's own worker.** Claude/Sonnet worker `ctpt206em` worked from 13:20:43 and hit the provider limit at **14:36:40**:
  event `worker-usage-limit-hold`, `working → queued`, detail "Waiting for usage: this worker's provider has no usage left. The
  queue tries again every few minutes."; `usage-wait` at 14:41:42; a new worker `cponmaaun` started at 14:45:20 on the same
  branch and worktree and carried on. The item was never parked and no round was counted.
- **A full cycle to landing.** Item `fba0eea1` (real repository, 7 December): limit at 21:33:44, held with "claude (sonnet)
  has no usage left until 7 Dec, 22:20", rechecked every five minutes, new worker 23:40:52, then **landed** as `38668c81c`.
  Another item (`ffb242a2`) went through the same hold and got a new worker at 23:07:02; it is now parked and I did not look at why.
- **Scale.** 113 `worker-usage-limit-hold` events on 87 items since 7 November; of those items 58 are `landed`, 26 `parked`
  (other reasons), 3 still open. **No item has ever parked with `provider-limit`**.
- **Why the written outcome is out of date.** `plan-queue-item-flow.ts:519-526` and `plan-queue-usage-wait.ts` (commit
  `4840dc9ea`, 6 November) wait instead of parking, and park with `provider-limit` only once a limit has held an item for
  24 hours without a break. Provenance: the file says "it is never parked and never counted as a round."
- Supporting tests, run this session: `npm run test:quiet -- src/main/plan-queue/plan-queue-usage-wait.spec.ts
  src/main/plan-queue/plan-queue-coordinator-routing.spec.ts src/main/plan-queue/plan-queue-instance-tracker.spec.ts`
  → 3 files, 77 tests passed, exit 0. They cover a worker limit, repeated limits within a day, Pause/Resume trying at once, a
  checker limit, and the 24-hour give-up. Scripted instances, not a live provider.

Not observed live and not attemptable without waiting a real day inside a continuous limit: the eventual `provider-limit` park,
its `Plan Queue parked work:` note and the Resume button after it. Those rest on the unit tests above only.

### Status of every check after this run

| Check | Status |
| --- | --- |
| 1, 2, 5, 6 | Earlier passes retained, not rerun. |
| 3 | PASS (2026-10-27 live), retained. |
| 4 | **PASS on the current behaviour** (genuine limit, hold, retry, resume and landing observed); the written "parked `provider-limit`" outcome is stale (see above). The 24-hour park is unit-tested only. |
| 7 | **PASS on the evidence available**: source-changing real landing done; installed-app hook outcomes shown by its 563 landings; the hook's own text and `test:staged` running are not observable on success by design. |

### Cleanup and checks

Terminated the three sessions the earlier worker left in its dev app (a Claude parent, an Antigravity parent and an Antigravity
worker, all in `/tmp/pq-scratch` or the repository root), closed the app through its browser socket (`Cleanup complete`,
`incompletePhaseCount: 0`; port 9685 refuses connections), and removed `/tmp/pq-scratch`, the profile and my helper scripts.
`git branch --list '*hook-probe*'` and the worktree list show nothing left over. No source file was changed in this session, so
no gate beyond the focused tests above was needed; the full suite was not run. No new defect was reproduced, so nothing was
added to the remediation register.

## Evidence run — 2026-12-09 (live rerun of checks 1, 2, 3, 5, 6)

> **Superseded 2026-12-09 (later):** this run was built from tree `b925bdb88…`, not the reviewed checkout, so it is kept as
> history only. The same checks were run again on the reviewed tree in the next section; cite that one.

Why: the verifier failed round 1 because checks 1, 2, 3, 5 and 6 rested on October passes, while Plan Queue code changed
since (`293f017a5` 2 Dec, `aed1d86f6` 3 Dec, and the November routing, usage-wait and question-destination changes). Every
check below was observed again, from 17:46 to 18:45 UTC, on the current build. Times are UTC from the copy's own database
and `app.log` (the copy's data folder, deleted afterwards; the facts quoted here are copied into this section).

### Setup

- Dev app started with `dev-app.js start --port 9686 --data /tmp/aio-lt-queue-c8275463` from this worktree (tree
  `b925bdb88…`); it was placed on the **test Mac** (`computer: ct-test-mac`), not this Mac. `getStartupCapabilities()` said
  Claude, Codex and Cursor ready; Antigravity not installed; Copilot signed out. Focus emulation was enabled before every DOM
  read (`document.hidden` was `false`).
- A fresh dev profile opens on the setup screen; I set `aiorch.setup.completed`, chose "main Harness" and turned off
  `pauseFeatureEnabled` and `pauseOnVpnEnabled` in that throwaway profile only.
- Scratch repository `/tmp/pq-scratch` on the test Mac, built as the document's recipe says (base commit plus `alpha`,
  `beta`, `gamma` plans, untracked). Later runs added more plans of the same shape. The scratch repository and everything
  else under `/tmp` was removed at the end.
- **Claude Sonnet had no usage left** ("claude (sonnet) has no usage left until 11 Dec, 22:00", `PlanQueueTriage`, 17:48 UTC; the
  quota snapshot showed the weekly Fable window at 100%). The queue waited as designed. To get on, I used the panel's own
  routing control (`planQueueControl set-routing`): workers Codex, checkers Cursor `composer-2.5`. The Claude parent session
  itself still worked (it only starts runs and receives messages). Before the re-route the log showed the automatic choice:
  `Plan queue verifier selected … workerProvider claude → provider codex (gpt-5.6-terra)`. So "a provider other than the
  worker's" was observed with Codex workers and Cursor checkers, not Claude workers and Codex checkers.

### Check 1 — three-item run end to end · PASS (twice)

Run A `0c7085e1` (alpha, beta, gamma) was started the document's way: the Claude parent was asked in plain words to call
`plan_queue_start` with kind plans, `verifier_gates []`, `post_merge_gate []`, `worker_slots 2`, `verification_slots 1`. Run B
`30a53ea8` (delta, zeta, eta; `planQueueStart` IPC, three workers at once) was watched live on the rail and the panel.

1. Tool result in run A: three items, run `running`, `baseBranch: main`, `config.verifierGates: []` and
   `postMergeGate: []` (from `planQueueList`; the MCP summary still has no `verifierGates` field, as the October note says).
2. Rail (`/`, `app-instance-row`), sampled every ~12 s during run B: a `Queue triage` child, then three
   `Queue · 2026-09-18-…_plan` workers, then `Queue verifier · 2026-09-18-…_plan (round 1)`, each a child row (`└`) with a
   `.plan-queue-marker` (`aria-label` "Plan Queue triage" / "Plan Queue worker" / "Plan Queue verifier"). Worker working
   directories were `/private/tmp/pq-scratch/.worktrees/queue/…`.
3. Panel (`/plan-queue`, run list), same samples: `Running · working on …` with the counts moving `3 Discovered` →
   `3 Working` → `2 Working, 1 Verifying` → `1 Awaiting a slot, 1 Verifying, 1 Merged` → gone when the run ended (the panel
   lists only unfinished runs; a finished run shows "No plan queue runs yet", which is by design: `activeRuns` in
   `plan-queue-page.component.ts`). The item events of run B ran `discovered queued preparing working awaiting-slot verifying
   landing landed`.
4. Verifier: one Cursor child per item, each `round 1`, calling `plan_queue_report_verdict`; all passed first time and the
   worker and verifier sessions ended after the landing (`listInstances` then showed only the parent).
5. Git, in the scratch repository after each run: one `Plan: 2026-09-18-<name>_plan` commit per item on `main`
   (`4e66433`, `ac50721`, `8c148d0`; `bc9b749`, `311ff21`, `9d7c4af`), each holding `<name>.ts`, `…_plan_completed.md`
   and the closure JSON (run A's also a history snapshot); `git branch --list 'queue/*'` and `git worktree list` showed
   nothing from the queue; `.worktrees/queue/` was empty. The `_plan.md` copies were gone from `docs/plans`. **Left behind,
   as in the 10 November run:** the queue's own untracked `…_history.md` and a hidden `.…_plan.md.aio-retained-…` copy.
6. Parent message at the end of run B: `Plan Queue run 30a53ea8… (plans) ended: completed. Landed 3, parked 0, skipped 0, not
   reached 0.` (the summary now also says "not reached"). No question message was sent.
7. Two empty runs (`ccf95bd2`, `f6930f90`) were my own mistakes, not product behaviour: a brace pattern
   `{delta,zeta,eta}` matches nothing, so the run found no documents and ended `completed` at once.

> **Out of date, 2026-12-09:** step 4 says the checker is "`codex` when the parent is Claude"; that is the automatic choice
> (seen in the log) but the run can be given its own workers and checkers, and was here. Step 7's summary now ends
> "not reached 0".

### Check 2 — a question reaches James through the panel with radio controls · PASS

1. First attempt, run `752f140f`: `docs/plans/2026-09-18-epsilon_plan.md` named by its exact path. The item went straight
   `queued` → `working` with **no triage and no question**. That is deliberate: an exact path with no wildcard is queued
   directly (`isExactPlanQueueSelection`, `plan-queue-run-create.ts:180`; `queueDirectly` in `plan-queue-run-start.ts:62-73`).
   I cancelled it (item `parked/cancelled`), deleted its leftover branch and plan in the scratch repository, and used a fresh
   plan name.
2. Run `325214fb`: plan `theta` (James must choose MIT or Proprietary; nothing records it), glob
   `docs/plans/2026-09-18-thet*_plan.md`. At 18:15:21 the item became `needs-answer` with `decision.kind: human-input`
   ("A search of the repository, all plan documents, and the complete Git history found no recorded MIT or Proprietary
   choice") and options `mit`, `proprietary`, `skip`. The panel rendered three radios (`pq-question-0` = `mit` /
   `proprietary` / `skip`) and a **Submit answer** button.
3. I clicked the `mit` radio and **Submit answer** in the panel (18:15:32): `needs-answer → queued → preparing → working →
   awaiting-slot → verifying → landing → landed` (18:20:13), commit `b3f90ea Plan: 2026-09-18-theta_plan` holding
   `LICENSE.txt` (MIT text), `theta.ts`, the completed plan and its closure JSON. No second answer was needed.
4. **The parent did not receive the question in that run, by design.** `plan-queue-parent-messenger.ts:90` sends questions to
   the parent only when `planQueueQuestionsDestination` is `parent-chat`; the profile default is `queue-page` (read:
   `queue-page`). Run `6f935168` set it to `parent-chat` first: plan `kappa` (Contributor Covenant or Citizen Code of
   Conduct) became `needs-answer` and the parent's transcript then held the system message `Plan Queue needs James to decide
   on 1 document(s) before they can start… 1. Which code of conduct should this project use? item_id "a5d46027-…" —
   option_id "cont…"`. I answered `skip` through `planQueueAnswer`; the item went `skipped`, the run `completed`. The setting
   went back to `queue-page`.

> **Out of date, 2026-12-09:** step 1's "missing linked spec" wording was already stale (see the October section). Step 3's
> "the parent receives its `item_id` and option identifiers" is true only when the questions destination is `parent-chat`
> (changed 7–11 November, `1be60be5f` / `2924bfbab`); by default the question waits on the panel. An exact file path in the
> start pattern queues the plan without triage, so a question check needs a wildcard.

### Check 3 — restart mid-run · PASS (worker case and checker case)

Both quits were normal (`dev-app.js stop`, which is a normal app quit; the log showed `Shutdown trigger observed
(electron-before-quit)` and the shutdown phases ran), then `dev-app.js start` on the same data folder.

- **Worker case**, run `d2660a8c` (plans `rone`, `rtwo`; also checks 5 and 6): both items `working` with Codex workers, each
  worktree holding three new untracked files. Quit at 18:24, relaunched 18:25. After relaunch: no `PlanQueueRecovery` line in
  `app.log` (that subsystem logged nothing; recovery shows as `PlanQueueBootstrap` "recovery continuing; orchestrator-tools
  RPC is listening", 2.9 s) and no failure; the run stayed `running`; each item logged `restart-resume` with a worktree head and
  a new `session-start` worker (`xbn80mf9q`, `x9vfuikdr`) on the **same** `queue/2026-09-18-rone-5a2c3c` /
  `…rtwo-6e4149` branch and worktree; the new worker's first message began "You are resuming a Plan Queue item. Earlier work on
  it is already committed on branch `queue/…`, which is checked out in your worktree. Reason for the resume: the app
  restarted." The pre-restart files were kept as a checkpoint commit (`restart-resume` head differs from `main`), and the final
  commits `555b125 …rtwo_plan` and `d0eb10e …rone_plan` contain `rtwo-a/b/c.ts` and `rone-a/b/c.ts`. Both landed.
  LT-701 (a normal quit parks every working item) is not reproduced.
- **Checker case**, run `e994863a` (plans `sone`, `stwo`): quit while `stwo` was `verifying` (checker `utaf0gcu0`) and `sone`
  `awaiting-slot`. After relaunch `stwo` logged `restart-resume`, `verifying → awaiting-slot → verifying` and a **fresh**
  Cursor checker `ukv2w16x7` (18:37:07); no `PlanQueueRecovery` line. LT-700 (verifier spawned before the tools socket
  exists) is not reproduced. Both items landed (`26ca3ba`, `770532e`).
- Note: instances do not survive an app restart in a fresh profile, so the parent session (`cv398qweo`) was gone after the
  first quit and I made a new one for the next run. The run itself had survived without it.

### Check 5 — reconciler alert on a seeded unowned queue worktree · PASS

I seeded `git worktree add -b queue/seeded-000000 .worktrees/queue/seeded-000000 main` in the scratch repository at 18:23, just
**before** the first quit (not while the app was stopped; the reconciler reads git on its own, so this does not change what is
checked). After relaunch `planQueueAlerts` returned exactly `unowned-worktree`
(`/private/tmp/pq-scratch/.worktrees/queue/seeded-000000`, branch `queue/seeded-000000`) and `unowned-branch`
(`queue/seeded-000000`), and nothing for the live run's own `queue/…` worktrees. At the end the seeded worktree and branch
still existed (`git worktree list`, `git branch --list`): nothing was deleted. Not repeated this time: the `task-*`
loop-worktree negative case and the panel's Refresh button (October evidence for both is above; only the IPC answer was read).

### Check 6 — relaxation profile restore · PASS

Originals set first: `computerUseAutonomyLevel` `trusted`, `providersExcludedFromAutomation` `["copilot"]`. Run `d2660a8c`
with `relaxSettings: true`: both read `unrestricted` / `[]` while it ran, and `plan_queue_runs.relaxation_json` held
`{"entries":[{"key":"computerUseAutonomyLevel","original":"trusted","applied":"unrestricted"},{"key":"providersExcludedFromAutomation","original":["copilot"],"applied":[]}]}`.
The workers logged `Plan queue worker runs under relaxed settings`. After the quit and relaunch: `Plan queue restored a relaxed
setting` ×2, then `Plan queue relaxed a setting for its run` ×2 (18:25:24), workers resumed under the relaxed settings. When
the run finished (18:28:56) the log showed `restored a relaxed setting` ×2, the settings read `trusted` / `["copilot"]` and
`relaxation_json` was NULL (the query returned `completed|1`).

### What was not done, and what is still stale

- Check 4 and check 7 are unchanged from the section above; this run did not touch them. Two further provider-limit facts
  from this run: the Claude Sonnet block at 17:48 UTC was another genuine limit, handled by wait-and-retry (triage "waits for
  usage"), and was never parked.
- `npm run test:quiet -- src/main/plan-queue`: 207 files, 3645 tests passed (exit 0, ran on the Windows PC; no source
  file was changed in this worker session).
- Not covered by this run: a Claude worker (no usage), a Windows or installed-app run, a stepped-plan restart.

### Cleanup

Terminated every session in the copy (`listInstances` → 0), stopped the copy (`dev-app.js stop`; the debugging port refuses
connections and `status` no longer lists 9686), deleted `/tmp/pq-scratch` on the test Mac and my helper scripts and logs on
this Mac. The worktree has no changes (`git status` clean); no commit, branch or worktree was made. The `/tmp/aio-lt-queue-
c8275463` data folder stays on the test Mac until its `/tmp` is cleared. No defect was reproduced, so the remediation
register is unchanged.

## Evidence run — 2026-12-09 (rerun on the reviewed tree)

Why: the verifier's round 2 pointed out that the section above ran on tree `b925bdb88…`, while this checkout's HEAD has 646
later lines in 15 Plan Queue files (coordinator, history store, item flow, tool operations, run evidence, the new verdict
receipts, the live-test fixture route and their specs). Every check below was observed again, 21:08 to 22:06 UTC, on a build
of exactly this checkout. Times are UTC from the copy's own database and `app.log`; the facts are copied here because the
copy's data is deleted afterwards.

### Setup

- `dev-app.js start --port 9686 --data /tmp/aio-lt-queue-c8275463` from this worktree (`git status` clean, HEAD
  `a0a908670a4dfe17da4450a5f0703e6fb74a522b`). The launch receipt (`AIO_DEV_APP_RECEIPT`) says tree
  `6ee51e1cdeb2eac394ff97841b900edf671ba384`; `git rev-parse HEAD^{tree}` in the worktree gives the same hash. The receipt after
  each of the two relaunches (21:44 and 22:00) names the same tree. Placed on the **test Mac** (`computer: ct-test-mac`), not
  this Mac. `getStartupCapabilities()`: Claude, Codex, Cursor, OpenCode ready; Antigravity not installed; Copilot signed out.
  Focus emulation was enabled before every DOM read (`document.hidden` was `false`).
- **The data folder was not fresh.** The test Mac still held `/tmp/aio-lt-queue-c8275463` from the earlier worker, so its
  database listed that worker's nine finished runs. Every run, item, event and log line quoted below carries a run id made in
  this session (`123e41cf`, `ccb5b044`, `4676b0ea`, `df164986`, `2e90ed86`, `e8939b9b`); older runs were ignored. One effect:
  plans A, B and C had the same text as the earlier worker's, and the coordinator reused its recorded readiness decision
  (item detail `Already decided on 9 Dec: ready to work on.`), so run A had no `Queue triage` child. Check 2 used new plan text
  so that triage ran for real.
- Setup screen: `aiorch.setup.completed` set, "Go to workspace" clicked, `pauseFeatureEnabled` and `pauseOnVpnEnabled` set to
  `false` in this throwaway profile only. Originals read first: `computerUseAutonomyLevel` `trusted`,
  `providersExcludedFromAutomation` `["copilot"]`, `planQueueQuestionsDestination` `queue-page`.
- Scratch repository `/tmp/pq-scratch` on the test Mac, built from the recipe above (base commit `2549fa5`, plans untracked),
  with further plans of the same shape added for later runs.
- **Claude had no usage left** (`PlanQueueUsageWait`, 21:15 UTC: "claude (opus[1m]) has no usage left until 11 Dec, 22:00").
  The queue waited, as designed. To get on, I used the panel's own routing control (`planQueueControl set-routing`, workers
  Codex, checkers Cursor `composer-2.5`; the log and the parent's transcript recorded "James changed this run's workers from
  claude / opus[1m] to codex; checkers from automatic to cursor / composer-2.5"). So "a provider other than the worker's"
  was observed with Codex workers and Cursor checkers, not Claude workers and Codex checkers. Before the re-route the log
  showed the automatic choice: `Plan queue verifier selected … workerProvider claude → provider codex (gpt-5.6-terra)`.

### Check 1 — three-item run end to end · PASS (twice)

Run A `123e41cf` (alpha, beta, gamma): the Claude parent (`c8k1hxkf7`, yolo so it was not held on a tool prompt) was asked in
plain words to call `plan_queue_start` with kind plans, glob `docs/plans/2026-09-18-*_plan.md`, `verifier_gates []`,
`post_merge_gate []`, `worker_slots 2`, `verification_slots 1`. Run B `ccb5b044` (delta, zeta, eta): `planQueueStart` IPC with
`workerSlots 3`, so all three workers ran at once.

1. Result in run A: three items, run `running`, `config.baseBranch: main`, `config.verifierGates: []`, `config.postMergeGate: []`
   (from `planQueueGet`).
2. Rail (`/`, `app-instance-row`), sampled every ~14 s during run A: parent row, then child rows with a `.plan-queue-marker`
   (`aria-label` "Plan Queue worker" ×2, later "Plan Queue verifier": `└ Queue verifier · 2026-09-18-beta_plan (round 1)`), each
   row marked `└`; the verifier row for gamma appeared the same way and all child rows were gone once the run ended. The rail
   was not sampled during run B (the panel was open then). No `Queue triage` child appeared in run A, see Setup.
3. Panel (`/plan-queue`), run B: `Running · working on 2026-09-18-delta_plan.md`, then `3 documents · 1 Working, 1 Verifying,
   1 Merged`, then `1 Verifying, 2 Merged`; when the run ended the list read "No plan queue runs yet" (the panel lists only
   unfinished runs). Item states in run B: `working ×3 → awaiting-slot / verifying / landed → landed ×3`.
4. Verifier: one Cursor `composer-2.5` checker per item, each calling `plan_queue_report_verdict`; every item ended with
   verdict `PASS`, no findings. Run A's `gatesRun` listed the checker's own commands (file checks, `tsc --noEmit`) with exit 0.
5. Git in the scratch repository: one `Plan: 2026-09-18-<name>_plan` commit per item on `main` (run A `15ea3b4`, `a639b8c`,
   `ca229ca`; run B `2290c35`, `6c4ba7d`, `5c424fb`), each holding `<name>.ts`, `…_plan_completed.md`, the closure JSON and a
   history snapshot. `git branch --list 'queue/*'` and `git worktree list` showed nothing from the queue; `.worktrees/queue/`
   was empty. **Left behind, as in the November runs:** the queue's own untracked `…_history.md` and a hidden
   `.…_plan.md.aio-retained-…` copy.
6. Parent messages at the end: `Plan Queue run 123e41cf… (plans) ended: completed. Landed 3, parked 0, skipped 0, not reached 0.`
   and the same for `ccb5b044…`. No question message was sent.
7. My own mistakes, not product behaviour: a glob of `[abg]*` (like the brace pattern last time) matches nothing, so run
   `9ccdd5d3` found no documents and ended `completed` at once; and the parent's first session was not yolo and sat on a
   tool prompt, so I replaced it.

> **Out of date:** step 4 of the check says the checker is "`codex` when the parent is Claude". That is the automatic choice
> (log line above), but a run can be given its own workers and checkers, and was here. Step 7's summary now ends "not reached 0".

### Check 2 — a question reaches James through the panel with radio controls · PASS

1. Run `4676b0ea`, plan `iota` (James must choose a 30 or 90 day log retention; nothing records it; new wording so no earlier
   readiness decision applied), glob `docs/plans/2026-09-18-iot*_plan.md`. At 21:35:10 the item became `needs-answer` with
   question "How long should this project keep its logs?", `decision.kind: human-input` ("The retention period is a policy
   choice only James can supply…") and options `30-days`, `90-days`, `skip`. (A heredoc ate the file name from the plan's second
   bullet, so that bullet read "create  exporting ."; the decision bullet was intact, and the worker chose the file name itself.)
2. The panel showed "Needs your answer", "1 item needs your answer.", the question, three radios (`name="pq-question-0"`, values
   `30-days`, `90-days`, `skip`) and a **Submit answer** button (enabled).
3. I clicked the `30-days` radio and **Submit answer** in the panel (21:35:19): `needs-answer → working → verifying → landing →
   landed` (21:40:00), commit `4c275ac Plan: 2026-09-18-iota_plan` holding `iota.ts` (`export const logRetentionDays = 30;`), the
   completed plan and its closure JSON. The item's stored answer read "How long should this project keep its logs? → Keep logs
   for 30 days".
4. **The parent did not receive that question, by design:** `planQueueQuestionsDestination` was `queue-page`, and the parent's
   last system message was the run-ended summary. Run `df164986` set it to `parent-chat` first: plan `kappa` (which code of
   conduct) became `needs-answer` (21:41:12) and the parent's transcript then held the system message "Plan Queue needs James
   to decide on 1 document(s) before they can start… 1. Which code of conduct should this project adopt? item_id
   "a3a9e9eb-…" — option_id "contributor-covenant": …" with the instruction to record the answer with `plan_queue_answer
   (item_id, option_id)`. I answered `skip` through `planQueueAnswer`; the item went `skipped`, the run `completed`; the setting
   went back to `queue-page`.

> **Out of date:** step 1's "missing linked spec" wording was already stale. Step 3's "the parent receives its `item_id` and
> option identifiers" holds only when the questions destination is `parent-chat`; by default the question waits on the panel. An
> exact file path in the start pattern queues the plan without triage, so a question check needs a wildcard.

### Check 3 — restart mid-run · PASS (worker case and checker case)

Both quits were normal (`dev-app.js stop` then `start` on the same data folder; the log shows `Shutdown trigger observed
(electron-before-quit)` for the first one).

- **Worker case**, run `2e90ed86` (plans `rone`, `rtwo`; also checks 5 and 6): both items `working` with Codex workers, each
  worktree holding new untracked files (rone 3, rtwo 2). Quit 21:43:54, relaunched 21:44:03 (ready 21:45:26). After relaunch: no
  `PlanQueueRecovery` log line (that subsystem logged nothing; recovery shows as `PlanQueueBootstrap` "recovery continuing;
  orchestrator-tools RPC is listening", 2.7 s); the run stayed `running`; each item logged `restart-resume` with a worktree head
  and a new `session-start` worker (`xy6mscc0b`, `x6cbs0amk`) on the **same** branches (`queue/2026-09-18-rone-9e08bb`,
  `…rtwo-e7e58c`). The earlier workers' `session-end` events were written at 21:43:58, at quit. Both landed (`c853ab2 rone`
  with `rone-a/b/c.ts`, `16af229 rtwo` with `rtwo-a/b/c.ts`), each after a `verifier-verdict-receipt` event
  (`accepted: true`, `PASS`). LT-701 (a normal quit parks every working item) is not reproduced.
- **Checker case**, run `e8939b9b` (plans `sone`, `stwo`): quit at 22:00:34 while `stwo` was `verifying` (checker `u2ubibuvc`)
  and `sone` `working`. After relaunch `stwo` logged `restart-resume`, `verifying → awaiting-slot → verifying` and a **fresh**
  Cursor checker `u5yizv7cy` (22:02:04); no `PlanQueueRecovery` line (`grep -c` = 0). Receipt `accepted: true`, `PASS`, round 1;
  both items landed (`895a2c7 stwo`, `42512dc sone`). LT-700 (verifier spawned before the tools socket exists) is not reproduced.
  The case did not catch an item in `awaiting-slot` at the moment of the quit; that sub-case is not covered.
- Instances do not survive a restart, so the parent was gone after each quit; I made a new one for the next run. The runs
  themselves survived without it.

### Check 5 — reconciler alert on a seeded unowned queue worktree · PASS

I seeded `git worktree add -b queue/seeded-000000 .worktrees/queue/seeded-000000 main` in the scratch repository at 21:41, before
run `2e90ed86` started (not while the app was stopped; the reconciler reads git itself, so this does not change what is
checked). `planQueueAlerts` returned exactly `unowned-worktree` (`/private/tmp/pq-scratch/.worktrees/queue/seeded-000000`, branch
`queue/seeded-000000`) and `unowned-branch` (`queue/seeded-000000`) before the run, again right after the relaunch, and again after
the run finished, and nothing for the run's own `queue/…` worktrees. At the end the seeded worktree and branch still existed
(`git worktree list`, `git branch --list`); nothing had been deleted. Not repeated: the `task-*` loop-worktree negative case and
the panel's Refresh button.

### Check 6 — relaxation profile restore · PASS

Originals read first (`trusted`, `["copilot"]`). Run `2e90ed86` with `relaxSettings: true`: both read `unrestricted` / `[]` while it
ran, and `plan_queue_runs.relaxation_json` held `{"entries":[{"key":"computerUseAutonomyLevel","original":"trusted","applied":
"unrestricted"},{"key":"providersExcludedFromAutomation","original":["copilot"],"applied":[]}]}`. Workers logged `Plan queue worker
runs under relaxed settings`. After the quit and relaunch: `Plan queue restored a relaxed setting` ×2, then `Plan queue relaxed a
setting for its run` ×2 (21:45:20), workers resumed under the relaxed settings. When the run finished (21:54:58) the log showed
`restored a relaxed setting` ×2 (21:54:59), the settings read `trusted` / `["copilot"]` again and
`relaxation_json` was NULL (`completed|1`).

### What was not done, and what is still stale

- Check 4 and check 7 are unchanged from the sections above; this run did not touch them. The Claude usage block seen here at
  21:15 UTC (item detail "waiting for usage") is a further instance of the wait-and-retry behaviour described under check 4.
- `npm run test:quiet -- src/main/plan-queue` on this checkout: 210 files, 3669 tests passed (ran on the Windows PC; the runner
  printed ✓ and its exit code was not captured by my pipe). No source file was changed in this worker session.
- Not covered: a Claude worker (no usage), a Windows or installed-app run, a stepped-plan restart.

### Cleanup

Terminated every session in the copy (`listInstances` → 0), confirmed the settings read `trusted`, `["copilot"]` and
`queue-page` again, removed the seeded worktree and branch with the scratch repository, deleted `/tmp/pq-scratch` and
`/tmp/pq-spare` on the test Mac, stopped the copy (`dev-app.js status` then said "no Harness copies here") and removed my helper
scripts. The `/tmp/aio-lt-queue-c8275463` data folder stays on the test Mac until its `/tmp` is cleared (no command reaches it
once the copy is stopped). The worktree has no changes; no commit, branch or worktree was made. No defect was reproduced, so
the remediation register is unchanged.

## Evidence run — 2026-12-10 (rerun on tree 931063f3)

Why: the verifier (round 0 of the 10 December resume) found that the section above was built from HEAD `a0a908670`, while this
worktree's HEAD had moved to `c355faf78`, twelve commits later. Those commits change ten Plan Queue main-process files in
`20a36fb93` (new `plan-queue-change-scope.ts`; checker prompts, verification and check grouping now size the review and leave
configured checks out of a documents-only job) and fifteen Plan Queue screen files. None of them touches landing. Every check
below was observed again, 01:15 to 02:02 UTC, on a build of exactly this checkout. Times are UTC from the copy's own database
and `app.log`; the facts are copied here because the copy's data was deleted afterwards.

### Setup

- `dev-app.js start --mac --port 9685 --data /tmp/aio-lt-queue-c8275463` from the worktree (`git status` clean, HEAD
  `c355faf7885c00d6689bd03e3edacbe031848348`). The launch receipt (`AIO_DEV_APP_RECEIPT`) names tree
  `931063f389bbce9c8cb6f8de390fb954295c949d`; `git rev-parse HEAD^{tree}` gives the same hash, and so do the receipts of the two
  relaunches (01:51:05 and 01:58:35). Placed on the **test Mac** (`computer: ct-test-mac`), not this Mac. Starting it stopped an
  earlier copy of the same data folder still running on port 9686. `getStartupCapabilities()`: Claude, Codex, Cursor, OpenCode,
  Copilot detected; Antigravity not installed; Copilot signed out. Focus emulation was enabled on every CDP connection before any
  DOM read (`document.hidden` was `false`).
- The data folder was not fresh (it held earlier workers' finished runs); every run below has an id made in this session
  (`fa1ee26c`, `253db110`, `4f01f7cb`, `01bb8c50`, `756f9232`, `fa3455de`) and older runs were ignored. Plans used new names and
  wording so no recorded readiness decision applied, and triage ran in every run.
- Settings read first: `computerUseAutonomyLevel` `trusted`, `providersExcludedFromAutomation` `["copilot"]`,
  `planQueueQuestionsDestination` `queue-page` (pause settings were already `false` in this throwaway profile).
- Scratch repository `/tmp/pq-scratch` on the test Mac from the recipe above (base commit `3228020`, plans untracked), reset to
  the base commit between runs.
- **Claude had no usage left** (`PlanQueueTriage`, 01:20:27: "triage waits for usage … claude (opus[1m]) has no usage left until
  11 Dec, 21:59"). As on 9 December I used the panel's routing control on each run (`planQueueControl set-routing`, workers Codex,
  checkers Cursor `composer-2.5`); the parent's transcript recorded "James changed this run's workers from claude / opus[1m] to
  codex; checkers from automatic to cursor / composer-2.5". Before that the log showed the automatic choice:
  `Plan queue verifier selected … workerProvider claude → provider codex (gpt-5.6-terra)`. A `routing` given in
  `planQueueStart`'s config was replaced by the saved routing, so the control was needed each time.

### Check 1 — three-item run end to end · PASS (twice)

Run A `fa1ee26c` (lambda, mu, nu): the Claude parent `cpzr1js97` (yolo) was asked in plain words to call `plan_queue_start` with
kind plans, glob `docs/plans/2026-09-18-*_plan.md`, `verifier_gates []`, `post_merge_gate []`, `worker_slots 2`,
`verification_slots 1`. Run B `253db110` (pi, rho, sigma): `planQueueStart` IPC with `workerSlots 3`, `verificationSlots 2` and
one verifier gate, `git diff --check main...HEAD`, so the new checks-left-out path could be seen.

1. Run A's tool result (in the parent's transcript): three items, each `discovered`, run `running`, `baseBranch: main`.
   `planQueueGet`: `config.verifierGates: []`, `config.postMergeGate: []`, `config.baseBranch: main`.
2. Rail, sampled every ~16 s in run A: parent row, then `└Queue triage` with `aria-label` "Plan Queue triage" (01:25:28), then two
   `└Queue · 2026-09-18-…_plan` rows marked "Plan Queue worker" (never more than the two slots), then
   `└Queue verifier · 2026-09-18-lambda_plan (round 1)` marked "Plan Queue verifier", and the same for mu and nu. All child rows
   were gone once the run ended. Workers' working directories (`listInstances`):
   `/private/tmp/pq-scratch/.worktrees/queue/2026-09-18-lambda-860cce` and `…/2026-09-18-mu-20db73`, each with
   `parentId: cpzr1js97`.
3. Panel (`/plan-queue`, Now tab), run B: `3 Discovered` → `3 Working` → `2 Working, 1 Verifying` → `1 Working, 1 Verifying,
   1 Merged` → `2 Verifying, 1 Merged` → `1 Verifying, 2 Merged`; after the run ended the Now tab read "No plan queue runs yet".
   Item states from the event table in both runs: `discovered → queued → preparing → working → awaiting-slot → verifying →
   landing → landed`.
4. Checkers: one Cursor `composer-2.5` checker per item (six), each with a `verifier-verdict-receipt` event (`accepted: true`,
   `PASS`, round 1, no findings); each checker and worker logged `session-end` after its part.
5. **New behaviour from `20a36fb93`, seen live in run B** (checker prompts captured from `listInstances` while each checker ran):
   - rho and pi (code changes): a `checklist-run` event ran the gate; the stored verdicts carry the receipt
     (`git diff --check main...HEAD`, exit 0, `classification: passed`), and each prompt held `<gate_receipts>` and "This is a
     small change. Read the diff and the plan's items for this change; do not audit code the change does not touch."
   - sigma (only `NOTES.md` in the root folder): **no** `checklist-run` event and no `<gate_receipts>` block; its prompt held
     "Harness ran no code checks because only documents changed. Do a short document review: … Do not run tests." It passed and
     landed. The parent's end message for run B added "2 test runs covered 2 jobs", which matches.
6. Git: one `Plan: 2026-09-18-<name>_plan` commit per item (run A `a3d98bd`, `41f4645`, `65bd239`; run B `44b00df`, `759ae50`,
   `6243720`), each holding the code file (`NOTES.md` for sigma), `…_plan_completed.md`, the closure JSON and a history snapshot,
   nothing else. Afterwards `git branch --list 'queue/*'` was empty, `git worktree list` showed only the root, and
   `.worktrees/queue/` was empty. Left behind as before: the queue's untracked `…_history.md` and hidden
   `.…_plan.md.aio-retained-…` copies. Each worktree also held an untracked `.mise.local.toml` while in use; it was in no landed
   commit.
7. Parent messages: `Plan Queue run fa1ee26c… (plans) ended: completed. Landed 3, parked 0, skipped 0, not reached 0.` and the same
   for `253db110…`. No question message was sent.

### Check 2 — a question reaches James through the panel with radio controls · PASS

1. Run `4f01f7cb`, plan `omega` (James must choose Apache-2.0 or a closed licence; nothing records it), glob
   `docs/plans/2026-09-18-ome*_plan.md`. At 01:43:49 the item became `needs-answer`: question "Which licence should this project
   use?", `decision.kind: human-authority`, options `apache-2.0`, `closed`, `skip`.
2. Panel (Now tab): "Needs your answer 1 item needs your answer. These documents are waiting for your decision.", three radios
   `name="pq-question-0"` (`apache-2.0`, `closed`, `skip`, each labelled) and an enabled **Submit answer** button.
3. I clicked the `closed` radio and **Submit answer** (01:44:07): `needs-answer → queued → preparing → working → awaiting-slot →
   verifying → landing → landed` (01:47:27), commit `324ffe1 Plan: 2026-09-18-omega_plan` with `licence.ts`
   (`export const licence = "Keep it closed with all rights reserved";`), the completed plan, closure JSON and history. Stored
   answer: "Which licence should this project use? → Keep it closed with all rights reserved". The parent got only the run-ended
   message (questions destination `queue-page`).
4. Run `01bb8c50` with `planQueueQuestionsDestination` set to `parent-chat`: plan `psi` (release day) became `needs-answer`
   (`human-input`) at 01:48:45, and the parent's transcript held the system message "Plan Queue needs James to decide on 1
   document(s) before they can start… 1. Which day should this project publish releases? item_id "304a5184-…" — option_id
   "monday" … "thursday" … "skip"" with the instruction to record it with `plan_queue_answer (item_id, option_id)`. I answered
   `skip` through `planQueueAnswer`; the item went `skipped`, the run `completed`; the setting went back to `queue-page`.

### Check 3 — restart mid-run · PASS (worker case and checker case)

Both quits were normal (`dev-app.js stop`, then `start` on the same data folder; the log shows `Shutdown trigger observed
(electron-before-quit)`).

- **Worker case**, run `756f9232` (plans `rone`, `rtwo`; also checks 5 and 6): both items `working` with Codex workers, each
  worktree holding three new untracked files (`rone-a/b/c.ts`, `rtwo-a/b/c.ts`). Quit 01:50:44, relaunched 01:51:05, ready
  01:52:29. After relaunch: no `PlanQueueRecovery` line (`grep -c` = 0; recovery logs as `PlanQueueBootstrap` "recovery continuing;
  orchestrator-tools RPC is listening", 2.8 s); the run stayed `running`; each item logged `restart-resume` with a worktree head
  (`7f77fcb`, `04e6a6d`, each a commit "Plan queue checkpoint: before resume" holding the pre-restart files) and a new worker
  (`xcgnd7kzm`, `x7m2iixgl`) on the **same** branches (`queue/2026-09-18-rone-a394a6`, `…rtwo-f52282`) and worktrees. Both new
  workers' first message began "You are resuming a Plan Queue item. … Reason for the resume: the app restarted." The old workers'
  `session-end` was written at 01:50:48, at quit. Both landed (`1b66b36 rtwo`, `9c7657f rone`, each with its three files) after
  `PASS` receipts. LT-701 not reproduced.
- **Checker case**, run `fa3455de` (plans `sone`, `stwo`, new Claude parent `cbd2zvgaw`): quit at 01:58:21 while `sone` was
  `verifying` (checker `u4e3i6cyg`) and `stwo` `working`. After relaunch `sone` logged `restart-resume`, `verifying →
  awaiting-slot → verifying` and a **fresh** Cursor checker `u4vpzxb68` (01:59:58); `stwo` got a new worker `xwthjl7ea`. No
  `PlanQueueRecovery` line. Receipts `accepted: true`, `PASS`, round 1; both landed (`592d48e sone`, `a7b87ff stwo`). LT-700 not
  reproduced. An item in `awaiting-slot` at the moment of the quit was not caught; that sub-case is not covered.
- Sessions do not survive a restart, so each parent was gone after a quit; the runs carried on without it.

### Check 5 — reconciler alert on a seeded unowned queue worktree · PASS

This time the seed was made **with Harness stopped**, as written: after the 01:50 quit, over SSH to the test Mac (no copy process
running), `git worktree add -b queue/seeded-000000 .worktrees/queue/seeded-000000 main` at 01:51:02. After the relaunch
`planQueueAlerts` returned exactly `unowned-worktree` (`/private/tmp/pq-scratch/.worktrees/queue/seeded-000000`, branch
`queue/seeded-000000`) and `unowned-branch` (`queue/seeded-000000`), and nothing for the run's own two queue worktrees. The panel's
Set aside tab showed "Leftover work folders · 2 folders or branches need attention." with its **Refresh** button; pressing it kept
the same two. Negative case: a worktree `.worktrees/task-neg-0001` on branch `task-neg-0001` added at 01:53 produced no new alert.
At the end the seeded worktree and branch still existed; nothing had been deleted by the app.

### Check 6 — relaxation profile restore · PASS

Run `756f9232` with `relaxSettings: true`: right after the start the settings read `unrestricted` / `[]` (from `trusted` /
`["copilot"]`), and `plan_queue_runs.relaxation_json` held `{"entries":[{"key":"computerUseAutonomyLevel","original":"trusted",
"applied":"unrestricted"},{"key":"providersExcludedFromAutomation","original":["copilot"],"applied":[]}]}`. Workers logged
`Plan queue worker runs under relaxed settings`. After the quit and relaunch: `Plan queue restored a relaxed setting` ×2
(01:52:22.94), then `Plan queue relaxed a setting for its run` ×2 (01:52:22.96); the settings read `unrestricted` / `[]` again at
01:52:33 and the resumed workers ran under the relaxed settings. When the run finished (01:54:56) the log showed `restored a
relaxed setting` ×2 (01:54:57), the settings read `trusted` / `["copilot"]` and `relaxation_json` was NULL (`completed|NULL`).

### Checks 4 and 7

- **Check 4:** not re-run as written (the written "parked, `provider-limit`" outcome no longer exists for a limit with a known
  reset; see the 2026-12-09 section). On this tree a genuine Claude limit was again waited out, not parked: every run here began
  with "triage waits for usage … no usage left until 11 Dec, 21:59", and no item was parked.
- **Check 7:** unchanged. James's second authorised real landing was used on 9 December (`72f575e48`); the code changed since then
  (`a0a908670..c355faf78`) does not touch landing, so no further real landing was made or needed.

### What was not done, and what is still stale

- `main` moved on during this run: `bbdbde451` … `5c9e9f6f1` (02:17 to 02:51 UTC) change 18 Plan Queue files (usage wait, run
  hold, timings, history store, item flow, spawn). This worktree does not have them and they were not run live here.
- Not covered: a Claude worker (no usage), a Windows or installed-app run, a stepped-plan restart, an item caught in
  `awaiting-slot` at a quit.
- My own slip, not product behaviour: setting up run F I deleted the previous run's tracked completed plans from the scratch
  checkout; I restored them with `git checkout -- docs/plans` before anything landed.
- `npm run test:quiet -- src/main/plan-queue` on this checkout: 211 files, 3733 tests passed, exit 0 (ran on the Windows PC). No
  source file was changed in this worker session.

### Cleanup

Terminated every session in the copy (`listInstances` → 0), confirmed no run was still `running` and the settings read `trusted`,
`["copilot"]` and `queue-page`, stopped the copy, removed the seeded and negative-case worktrees and branches, and deleted
`/tmp/pq-scratch` and the data folder `/tmp/aio-lt-queue-c8275463` on the test Mac (`ls` confirms both gone). The worktree has no
changes; no commit, branch or worktree was made in the real repository. No defect was reproduced, so the remediation register is
unchanged.

## Evidence run — 2026-12-10 (rerun on tree 9334b0b8)

Why: verifier round 1 of the 10 December resume found that the run above was built from `c355faf78`, while `main` (and now this
worktree, HEAD `c8be9c59a`) has six more commits changing 18 Plan Queue files: `plan-queue-usage-wait.ts` (a wait for usage is
one "stretch" in the job's history, its next try is planned from the reset time, a long wait is reported once),
`plan-queue-run-hold.ts` (the waiting note now ends "Next try at HH:MM."), `plan-queue-timings.ts`, `plan-queue-history-store.ts`,
`plan-queue-item-flow.ts`, `plan-queue-spawn.ts`, `plan-queue-checker-spawn.ts`. None touches landing. Every check below was
observed again on a build of exactly this checkout. Times are UTC from the copy's own database and `app.log`; facts are copied
here because the copy's data was deleted afterwards.

### Setup

- `dev-app.js start --port 9685 --data /tmp/aio-lt-queue-c8275463` from the worktree (clean, HEAD `c8be9c59a`). The launch receipt
  names tree `9334b0b88b7c20994aed748ea8bd7bc63a5a8b5c` = `git rev-parse HEAD^{tree}`; placed on the **test Mac**. The two
  relaunches (04:31:26, 04:42:02) name tree `2b45b7cc…`, which is HEAD plus this run's uncommitted register edit and nothing else
  (checked with a temporary index: `git diff --stat HEAD 2b45b7cc` lists only `livetest-remediation-register.md`).
- The data folder was fresh (deleted after the previous run), so I cleared first-run setup and the role choice, turned the pause
  settings off, and set `providersExcludedFromAutomation` to `["copilot"]` (as in earlier runs, so check 6 has a visible change);
  `computerUseAutonomyLevel` was `trusted`, `planQueueQuestionsDestination` `queue-page`. `getStartupCapabilities()`: Claude,
  Codex, Cursor, OpenCode ready; Copilot installed but "isn't signed in"; Antigravity not installed. Focus emulation was enabled on
  every CDP connection before any DOM read (`document.hidden` `false`).
- Scratch repository `/tmp/pq-scratch` on the test Mac from the recipe above (base `2630682`), plans untracked, new plan names.
- Claude still had no usage (`PlanQueueTriage` 03:32:42: "triage waits for usage … claude (opus[1m]) has no usage left until
  11 Dec, 21:59"). The parents were Claude sessions and could still call tools; for each run I used the routing control
  (`planQueueControl set-routing`: workers Codex, checkers Cursor `composer-2.5`), and the parent's transcript recorded "James
  changed this run's workers from claude / opus[1m] to codex; checkers from automatic to cursor / composer-2.5".

### Check 1 — three-item run end to end · PASS

1. Parent `cm9ieqfs9` (Claude `opus[1m]`, yolo, cwd `/tmp/pq-scratch`) was asked in plain words to call `plan_queue_start` with
   kind plans, glob `docs/plans/2026-09-18-*_plan.md`, `verifier_gates []`, `post_merge_gate []`, `worker_slots 2`,
   `verification_slots 1`. Tool result (in its transcript): run `20e2d85d`, `status: running`, `baseBranch: main`, three items
   (kappa, upsilon, xi) each `discovered`. `planQueueGet`: `config.verifierGates: []`, `config.postMergeGate: []`,
   `baseBranch: main`, slots 2/1. Automatic checker before routing: `workerProvider claude → provider codex (gpt-5.6-terra)`.
2. Rail, sampled every ~16 s: parent row, then `└Queue triage` "Plan Queue triage" (03:37:49), then
   `└Queue · 2026-09-18-kappa_plan` and `…upsilon_plan` "Plan Queue worker" (never more than two), then
   `└Queue verifier · 2026-09-18-kappa_plan (round 1)` "Plan Queue verifier", and the same for upsilon and xi. Workers'
   `listInstances`: `parentId: cm9ieqfs9`, cwd `/private/tmp/pq-scratch/.worktrees/queue/2026-09-18-kappa-4db459` and
   `…/2026-09-18-upsilon-328e42`. After the run only the parent was left.
3. Panel (`/plan-queue`): `3 Discovered` → `1 Queued, 2 Working` → `1 Queued, 1 Working, 1 Verifying` → `1 Queued, 1 Awaiting a
   slot, 1 Verifying` → `1 Working, 1 Verifying, 1 Merged` → `1 Working, 2 Merged` → `1 Verifying, 2 Merged`, with each item's
   "Passed — no findings" and its checks once merged. Each item's events: `discovered > queued > preparing > working >
   awaiting-slot > verifying > landing > landed`.
4. Checkers: one Cursor `composer-2.5` per item (`uolxnvjie`, `utnmqm50y`, `ut4hj9tqe`), each `verifier-verdict-receipt`
   `accepted: true`, `PASS`, round 1, 0 findings; workers and checkers each logged `session-end`.
5. Git: `724213e Plan: …kappa_plan`, `9401738 …upsilon_plan`, `2728f1c …xi_plan`, each "Landed by Plan Queue after 1 verification
   round(s)" and holding only `<name>.ts`, `…_plan_completed.md`, the closure JSON and a history snapshot. Afterwards no `queue/*`
   branch, `git worktree list` only the root, `.worktrees/queue/` empty. Left as before: untracked `…_history.md` and hidden
   `.…_plan.md.aio-retained-…` copies.
6. Parent: no question message; `Plan Queue run 20e2d85d… (plans) ended: completed. Landed 3, parked 0, skipped 0, not reached 0.`

### Check 2 — a question reaches James through the panel with radio controls · PASS (both destinations)

1. Run `5f599e20`, plan `theme` (James must choose light or dark; nothing records it), glob `docs/plans/2026-09-18-them*_plan.md`,
   started by the parent. At 03:50:57 the item was `needs-answer`: "Which default colour theme should this product use?",
   `decision.kind: human-input`, options `light`, `dark`, `skip`.
2. Panel: "Needs your answer 1 item needs your answer…", three radios `name="pq-question-0"` (`light` "Use the light theme",
   `dark`, `skip` "Leave this plan for now") and an enabled **Submit answer**.
3. I clicked `dark` and **Submit answer** (03:51:13). Stored answer "Which default colour theme should this product use? → Use
   the dark theme"; the item went on to land (`227c84c Plan: 2026-09-18-theme_plan`, `theme.ts` =
   `export const defaultTheme = "dark";`). The parent got no question (destination `queue-page`).
4. Run `b6c78bc8` with `planQueueQuestionsDestination` `parent-chat`, plan `font`: `needs-answer` at 04:12:23 and the parent's
   transcript held "Plan Queue needs James to decide on 1 document(s)… 1. Which body typeface should this product use? item_id
   "3abcb752-…" — option_id "serif" … "sans-serif" … "skip"", which the parent relayed without answering. I answered `skip` with
   `planQueueAnswer`; the item went `skipped` and the parent got "…ended: completed. Landed 0, parked 0, skipped 1, not reached
   0." The setting went back to `queue-page`.

### Check 4 — waiting for a genuine usage limit, on the new code · current behaviour seen (written outcome is out of date)

The written "parked, `provider-limit`" outcome no longer applies (see the 2026-12-09 note). In run `5f599e20` above, I set the
workers to Claude (no usage left) just before answering, so the item's start met a genuine limit:

- 03:51:13: the item went back to `queued` with "Waiting for usage: claude has no usage left until 11 Dec, 21:59. Next try at
  03:56." History: one `usage-wait-began` ("claude has no usage left until 11 Dec, 21:59") and one hidden `usage-wait-reset`
  (`resetAt` 11 Dec 21:59).
- 03:56: the second try still had no usage; the note became "Next try at 04:01." and no second `usage-wait-began` or reset row was
  written (one stretch).
- I set the workers back to Codex; at 04:01:21 the next try started worker `xkli18c71` (Codex), and one `usage-wait` row closed
  the stretch (`kind: worker`, `waitedMs: 608109`). No round was counted (the item was at round 0 until its first check and landed at
  round 1) and it was never parked. The 24-hour "long wait" message and the park after a day were not reached (unit tests only).
- The panel showed this job as **"Paused"** and the run summary as "1 Paused" while it waited, with the note only in Details; filed
  as **LT-1278**.

### Check 3 — restart mid-run · PASS (worker case, checker case and an `awaiting-slot` item)

Both quits were normal (`dev-app.js stop`; the log shows `Shutdown trigger observed (electron-before-quit)`), then `start` on the
same data folder. `grep -c PlanQueueRecovery` = 0 after each; recovery logs `PlanQueueBootstrap` "recovery continuing;
orchestrator-tools RPC is listening" (`waitedMs` 2774 and 2762).

- **Checker case and `awaiting-slot`**, run `726b179b` (plans `quick`, `steady`; also check 6): quit at 04:31:08 with `quick`
  `verifying` (checker `uti2ttdpi`) and `steady` `awaiting-slot` (its worker had finished, branch checkpoint `5be846e` "Plan queue
  checkpoint: round 1 work"). After the relaunch: `quick` logged `restart-resume` (worktree head `3a7a941`), `verifying →
  awaiting-slot → verifying` and a **fresh** Cursor checker `unlniht9v` (04:32:51), receipt `accepted: true`, `PASS`, round 1,
  landed `05700ae`. `steady` needed no resume: it waited for the checker slot (`slot-wait` 33 s), got checker `uycqq0lzj`,
  `PASS`, landed `260e60a` with its six files. LT-700 not reproduced; the `awaiting-slot` sub-case missing from the 10 December
  run is now covered.
- **Worker case**, run `47ddbbfa` (plans `wone`, `wtwo`; new Claude parent `c0wqpl75a`, because sessions do not survive a
  restart): quit at 04:41:54 with both `working` (workers `xkm5yh4pc`, `xwwzsfxlj`), each worktree holding seven new untracked
  files (`wone-a…f.ts`, `wone.test.mjs`; the same for `wtwo`). The old workers' `session-end` was written at 04:41:57. After the
  relaunch each item logged `restart-resume` with a worktree head (`2a7d71d`, `3219b9a`, each "Plan queue checkpoint: before
  resume" holding the seven files) and a new Codex worker (`xdth69b3f`, `xba85qup3`) in the **same** worktree on the **same**
  branch (`queue/2026-09-18-wone-2b0ebe`, `…wtwo-b19565`). Both new workers' first message began "You are resuming a Plan Queue
  item. Earlier work on it is already committed on branch `queue/2026-09-18-wone-2b0ebe`… Reason for the resume: the app
  restarted." Both passed round 1 and landed (`31230d3 wtwo`, `6540494 wone`, each with its seven files). LT-701 not reproduced.

### Check 5 — reconciler alert on a seeded unowned queue worktree · PASS

With the copy stopped (no process for the data folder), over SSH to the test Mac at 04:31:23:
`git worktree add -b queue/seeded-000000 .worktrees/queue/seeded-000000 main`, plus a negative case
`.worktrees/task-lt-negative` on `task-lt-negative`. After the relaunch `planQueueList().alerts` was exactly `unowned-worktree`
(`/private/tmp/pq-scratch/.worktrees/queue/seeded-000000`, branch `queue/seeded-000000`) and `unowned-branch`
(`queue/seeded-000000`): nothing for the run's own two queue worktrees, nothing for the parked job's kept branch
`queue/2026-09-18-delta2-fd2cf9`, nothing for `task-lt-negative`. Panel, Set aside tab: "Leftover work folders 2 folders or
branches need attention. Review leftover work folders Refresh"; pressing **Refresh** gave the same. At the end the seeded
worktree and branch still existed (nothing deleted by the app); I removed them in cleanup.

### Check 6 — relaxation profile restore · PASS

Run `726b179b` with `relax_settings: true` (asked of the parent): right after the start the settings read `unrestricted` / `[]`
(from `trusted` / `["copilot"]`) and `relaxation_json` held `{"entries":[{"key":"computerUseAutonomyLevel","original":"trusted",
"applied":"unrestricted"},{"key":"providersExcludedFromAutomation","original":["copilot"],"applied":[]}]}`; both workers logged
`Plan queue worker runs under relaxed settings`. After the quit and relaunch: `Plan queue restored a relaxed setting` ×2
(04:32:48.63) then `Plan queue relaxed a setting for its run` ×2 (04:32:48.64), and the settings read `unrestricted` / `[]` at
04:33:08. When the run ended (04:34) they read `trusted` / `["copilot"]` and the run row was `completed|NULL`.

**Defect found beside this check (LT-1277).** Run `619b1769` (one plan, `relax_settings: true`, workers Codex, checkers left
automatic): with the exclusion list emptied, the queue chose `copilot` (`claude-sonnet-4.6`) as checker although Copilot is signed
out on that computer; both checker sessions failed at start (`copilot_account_route_blocked … failureCode:
profile-unauthenticated`, `Instance background init failed` ×2) and the job was set aside `verifier-unreliable`, "the verifier
failed: instance entered error". Settings were still restored correctly at the end. The same had been seen on this copy early on
10 December (run `77352aa7`) and not filed. Runs for checks 1, 2, 3 and 6 used Cursor checkers, so this did not affect them.

### Check 7

Unchanged. James's authorised second real landing was used on 9 December (`72f575e48`). From `72f575e48` to HEAD no file that
builds, commits or publishes the landing changed (`plan-queue-landing*`, `plan-queue-squash*`, `plan-queue-doc-close*`; the only
match is two `.spec.ts` files in `72c03cb1e`); `plan-queue-git.ts` gained only `branchHoldsNoChange`, used for change sizing. Each of
the eight landings above ran the same landing code in the scratch repository. No further real landing was made or needed.

### What was not done

- Not covered: a Claude worker (no usage), a Windows or installed-app run, a stepped-plan restart, the 24-hour long-wait message.
- `npm run test:quiet -- src/main/plan-queue` on this checkout: 212 files, 3756 tests passed, exit 0 (ran on the Windows PC).
  No source file was changed; the only tracked change is the two new register entries.

### Cleanup

Ended every session in the copy (`listInstances` → 0), confirmed no run was `running` and the settings read `trusted`,
`["copilot"]`, `queue-page`, stopped the copy (`dev-app.js status` no longer lists 9685), removed the seeded and negative
worktrees and branches and the parked `delta2` branch, and deleted `/tmp/pq-scratch` and `/tmp/aio-lt-queue-c8275463` on the test
Mac (`ls` confirms both gone). No commit, branch or worktree was made in the real repository.

## Evidence run — 2026-12-10 (rerun on tree 8436ca07)

Why: verifier round 2 found that the run above (tree `9334b0b8…`) predates `47e854dd5` and `bc8cc5828` on `main`, which changed 32
Plan Queue files: `plan-queue-usage-move.ts` (new: a job that has waited two hours for usage moves to another provider),
`plan-queue-usage-wait.ts` (`holdOrMove`), `plan-queue-checker-routing.ts` and `plan-queue-verifier-select.ts` (a moved job's review
avoids the provider it left), `plan-queue-routing.ts`, `plan-queue-run-hold.ts`, `plan-queue-item-flow.ts`, `plan-queue-spawn.ts`,
`plan-queue-checker-spawn.ts`. No landing file changed. Every check below ran on a build of this checkout. Times are UTC from the
copy's own database and `app.log` (the test Mac's clock is UTC, so the panel's times are UTC too); facts are copied here because the
copy's data was deleted afterwards.

### Setup

- An earlier, paused attempt of this resume had left a copy on port 9685 built from tree `2c37573d…` (HEAD `a1be62c72`). I stopped
  it, deleted its data folder and scratch repository on the test Mac, and started
  `dev-app.js start --port 9686 --data /tmp/aio-lt-queue-c8275463` from the worktree (clean, HEAD `0d37cd663`). Receipts: start
  10:14:11 and relaunches 10:46:36, 10:55:08 name tree `8436ca0749ac2e8372bf5dd6f0cf0e6835ad1878` = `git rev-parse HEAD^{tree}`;
  the relaunch at 13:05 names `0ac0468b…`, which is HEAD plus this run's uncommitted register edit only (temporary index:
  `git diff --stat HEAD 0ac0468b` lists only `livetest-remediation-register.md`). All on the **test Mac**.
- Fresh data folder: cleared first-run setup and the role choice, set `pauseFeatureEnabled` and `pauseOnVpnEnabled` false and
  `providersExcludedFromAutomation` `["copilot"]`; `computerUseAutonomyLevel` `trusted`, `planQueueQuestionsDestination`
  `queue-page`. `getStartupCapabilities()`: Claude, Codex, Cursor, OpenCode ready; Copilot "isn't signed in"; Antigravity not
  installed. Focus emulation on every CDP connection before any DOM read (`document.hidden` `false`).
- Claude usage as the copy read it (`quotaGetProvider('claude')`, 10:15:52): "Weekly (all models)" 68 of 100, **"Weekly (Fable)" 100
  of 100**, both resetting 11 December 22:00. Because of LT-1282 the queue also refuses `opus[1m]`, so a wait on `opus` would not be a
  genuine limit; check 4 therefore used `claude-fable-5-1`, whose allowance really is spent. Other runs used workers Codex and
  checkers Cursor `composer-2.5`, passed in `plan_queue_start` (`workers`, `verifiers`) by a Claude parent asked in plain words.
- Scratch repository `/tmp/pq-scratch` on the test Mac from the recipe above (base `dc2b518`), all plans untracked. The start
  pattern `docs/plans/2026-09-18-[abc]*_plan.md` found nothing (run `0de83727`, "No matching documents were found."; bracket classes
  are not supported, as on 10 December), so the three plans were renamed `trio-*`.

### Check 1 — three-item run end to end · PASS

1. Parent `cqs7jwzhl` (Claude `opus[1m]`, YOLO, cwd `/tmp/pq-scratch`) called `plan_queue_start` with kind plans, glob
   `docs/plans/2026-09-18-trio-*_plan.md`, `verifier_gates []`, `post_merge_gate []`, `worker_slots 2`, `verification_slots 1`.
   It reported run `32cf8468`, base branch `main`, three documents found. `planQueueGet`: `status: running`, items `alder`, `birch`,
   `cedar` each `discovered`, `config.verifierGates: []`, `config.postMergeGate: []`, slots 2/1, routing workers Codex, checkers
   Cursor `composer-2.5` (`checkersChosenBy: run`).
2. Sessions: `SupervisorTree` registered triage `x5frb7gr1` (10:19:38.6) and every worker and checker with `parent: cqs7jwzhl`. The
   triage had ended before my first rail sample; in check 2's run the rail and `listInstances` showed `Queue triage` (Codex, parent
   `cqs7jwzhl`, cwd `/private/tmp/pq-scratch`). Rail, sampled every ~15 s: `└Queue · 2026-09-18-trio-birch_plan` and `…alder_plan`
   with the `[Plan Queue worker]` marker (never more than two), then `└Queue verifier · 2026-09-18-trio-alder_plan (round 1)
   [Plan Queue verifier]`, and the same for birch and cedar; at the end only the parent. Worker working directories, from
   `listInstances` while live in the next runs: `/private/tmp/pq-scratch/.worktrees/queue/<plan>-<hex>` with `parentId` the parent.
3. Item states sampled through IPC, with the panel's run line updating live ("Running · working on …trio-birch_plan.md" → "…trio-cedar"):
   `working, working, queued` → `verifying, awaiting-slot, queued` → `landing, awaiting-slot, queued` → `landed, verifying, working`
   → `landed, landed, working` → `landed, landed, verifying` → all `landed`. Events per item: `discovered > queued > preparing >
   working > awaiting-slot > verifying > landing > landed`; `birch` waited 38.8 s for the single check slot (`slot-wait`).
4. Checkers: Cursor `composer-2.5` `ubuuzvskr`, `ucwv5060i`, `urbwml3d9`, each `verifier-verdict-receipt` `accepted: true`, `PASS`,
   round 1, 0 findings, then `session-end` for checker and worker.
5. Git: `5a086a4 Plan: 2026-09-18-trio-alder_plan`, `af5d318 …birch`, `5222156 …cedar`, each "Landed by Plan Queue after 1
   verification round(s)" and holding only `<name>.ts`, `…_plan_completed.md`, the closure JSON and a history snapshot. No queue
   branch or worktree of this run was left (the remaining ones belonged to check 4's waiting job). Left as before: untracked
   `…_history.md` and hidden `.…_plan.md.aio-retained-…` copies.
6. Parent: no question message; "Plan Queue run 32cf8468… (plans) ended: completed. Landed 3, parked 0, skipped 0, not reached 0."

### Check 2 — a question reaches James through the panel with radio controls · PASS (both destinations)

1. Run `31530ff4`, plan `units` (James must choose metric or imperial), glob `docs/plans/2026-09-18-unit*_plan.md`. At 10:28:35 the
   item was `needs-answer`: "Which measurement system should this product show by default?", `decision.kind: human-input`, options
   `metric`, `imperial`, `skip`.
2. Panel: "Needs your answer 1 item needs your answer…", radios `name="pq-question-0"` `metric` "Use metric units", `imperial`
   "Use imperial units", `skip` "Leave this plan alone for now", and an enabled **Submit answer**.
3. I clicked `imperial` and **Submit answer**; at 10:28:59 the item went `needs-answer > queued > preparing > working`, passed round 1
   and landed `99dc12a` (`units.ts` = `export const measurementSystem = "imperial";`). Stored answer "Which measurement system…? →
   Use imperial units". The parent got no question (destination `queue-page`), only the run's end summary "Landed 1…".
4. With `planQueueQuestionsDestination` `parent-chat`, run `89a998a6` (plan `datefmt`): `needs-answer` at 10:29:50, and the parent
   received "Plan Queue needs James to decide on 1 document(s)… 1. Which date order should this product show? item_id
   "b78116a4-…" — option_id "day-first" … "month-first" … "skip"", which it relayed to James without answering. The panel showed the
   same question (`pq-question-1`); I answered `month-first` there at 10:33:01. The item landed `61dcdad` (`datefmt.ts` =
   `export const dateOrder = "month-first";`), and the parent needed no second answer (it said it had not recorded one and that
   the answer seemed to come from the Plan Queue page). The setting went back to `queue-page`.

### Check 4 — a genuine usage limit · start-time wait and two-hour move PASS; limit mid-turn FAIL (LT-1287)

The written "parked, `provider-limit`" outcome is out of date (see the 2026-12-09 note); the current design waits, and since
`47e854dd5` moves a job after two hours of waiting. Run `a922887c`, one plan (`yew`, exact path, so no triage), workers Claude
`claude-fable-5-1`, checkers Cursor:

- **Waiting at the start (pass).** 10:17:19: `preparing > queued` "Waiting for usage: claude (claude-fable-5-1) has no usage left
  until 11 Dec, 22:00. Next try at 10:22.", one `usage-wait-began` and one `usage-wait-reset` (`resetAt` 11 Dec 22:00). It retried
  every five minutes with no new stretch rows. The panel labelled the job **"Paused"** and the run "1 Paused" (LT-1278 again).
- **Limit mid-turn (fail, LT-1287).** At the 10:47 relaunch the job's first try came before the usage figures were read (the
  LT-1282 restart case), so it closed the stretch (`usage-wait`, `waitedMs` 1838761) and started Claude worker `cu0fxkxb3` on the
  spent model. At 10:48:07 Claude reported the limit: Harness interrupted the session (`origin: usage-overage`), held it until the
  reset and showed "Your Claude account has used its weekly allowance. It resets on Friday 11 December at 22:00… This session is on
  hold until the allowance resets." The worker's last text was "I'll read the plan and check what's already committed on the branch
  before continuing." The queue treated this as a turn without a report and sent "Plan Queue reminder 1 of 2…", which was not
  delivered ("Skipped adapter dispatch because the provider has an active known limit"). From 10:48:07 to the quit at 10:54:50 the
  job stayed `working` with no note, no usage wait and no move. Only the next restart put it back into a wait (10:56:30, new
  stretch, "Next try at 11:01.").
- **Two-hour move (pass).** The new stretch from 10:56:30 retried every five minutes (as one stretch) until 12:58:27. At 12:58:28 the
  history recorded `usage-moved` "Moved from claude to codex after waiting for usage" and a `usage-wait` row (`waitedMs` 7317979),
  the job's note was "Moving to another provider: claude had no usage for two hours, so this is starting on codex.", and a Codex
  worker `x1baw8adl` (`gpt-5.6-sol`, same worktree and branch) started at once with "Reason for the resume: it waited two hours for
  usage, so it moved to another provider." Its checker was Cursor (`PASS`, round 1) and it landed `c552ba1` (`yew.ts` and the
  completed plan). No round was counted and it was never parked. The history's `session-start` row named model
  `claude-fable-5-1` for the Codex worker (**LT-1289**).
- Not reached: the long-wait message (a day after the reset), the park after a day, and a move of a waiting *check*.

### Check 3 — restart mid-run · checker case PASS; worker case FAIL (LT-1286, 1 of 2 quits)

Every quit was normal (`dev-app.js stop`; `Shutdown trigger observed`, `electron-before-quit`), then `start` on the same data folder.
`grep -c PlanQueueRecovery` = 0 after each; recovery logged "recovery continuing; orchestrator-tools RPC is listening".

- **Worker case, quit 1 (fail).** Run `2922e0fe` (plans `duo-wone`, `duo-wtwo`, Codex, `relax_settings` on; also check 6). Quit at
  10:44:35 with both `working` (workers `x3akppnbu`, `xc2100bkh`), each worktree holding seven new untracked files. During the
  shutdown both workers' start-up failed ("Failed to spawn/initialize CLI" ×2, 10:44:38.57) and at 10:44:42.933 `duo-wone` went
  `working > parked`, `worker-error`, "worker failed to start: Codex app-server runtime closed" (files saved in checkpoint `e13c7be`
  on its kept branch). `duo-wtwo` stayed `working`; after the relaunch it logged `restart-resume` (worktree head `039ec69` "Plan queue
  checkpoint: before resume", its seven files) and a new Codex worker `xtocrdry7` in the same worktree and branch whose first message
  began "You are resuming a Plan Queue item… Reason for the resume: the app restarted.", and it landed `41749b3`. `duo-wone` landed
  (`74ab68b`) only after a manual Resume. Filed as **LT-1286**.
- **Checker case (pass).** Quit at 10:54:50 with `duo-wone` `verifying` (checker `u8mxkql8l` busy). After the relaunch: `restart-resume`
  (head `4eb01f3`), `verifying > awaiting-slot > verifying`, a **fresh** Cursor checker `urw8do960`, receipt `accepted: true`, `PASS`,
  landed. (The `awaiting-slot` sub-case was covered on the 9334b0b8 tree; on this tree my quit during check 6's run came too late.)
- **Worker case, quit 2 (pass).** Run `d689552b` (plans `duo2-fern`, `duo2-moss`, new parent `ct9yj8wr2`, because sessions do not
  survive a restart): quit at 13:04:46 with both `working` and seven files in each worktree. The same two start-up failures were
  logged, but neither job was set aside; after the relaunch both logged `restart-resume` and new Codex workers (`xsprvpcz7`,
  `xe1iroe62`) in the same worktrees and branches with "Reason for the resume: the app restarted.", and both landed (`7015981`,
  `32ceb75`, seven code files each). So LT-1286 is a race; with the 10 December runs on older trees it has hit 1 of 4 such quits.

### Check 5 — reconciler alert on a seeded unowned queue worktree · PASS

With the copy stopped (no process for the data folder), over SSH at 10:44:55: `git worktree add -b queue/seeded-000000
.worktrees/queue/seeded-000000 main` and a negative case `.worktrees/task-lt-negative` on `task-lt-negative`. After the relaunch
`planQueueList().alerts` was exactly `unowned-worktree` (`/private/tmp/pq-scratch/.worktrees/queue/seeded-000000`, branch
`queue/seeded-000000`) and `unowned-branch` (`queue/seeded-000000`): nothing for the live `duo-wtwo` and waiting `yew` worktrees,
nothing for the set-aside job's kept branch, nothing for `task-lt-negative`. Panel, Set aside tab: "Leftover work folders 2 folders
or branches need attention. Review leftover work folders Refresh"; after **Refresh** the same. Both seeded folders and branches still
existed at the end (nothing deleted by the app); I removed them with the scratch repository.

### Check 6 — relaxation profile restore · PASS

Run `97d88017` (`relax_settings: true`, plans `pair-quill`, `pair-sprig`): during the run the settings read `unrestricted` / `[]`
(from `trusted` / `["copilot"]`) and `relaxation_json` held `{"entries":[{"key":"computerUseAutonomyLevel","original":"trusted",
"applied":"unrestricted"},{"key":"providersExcludedFromAutomation","original":["copilot"],"applied":[]}]}`; after it ended they read
`trusted` / `["copilot"]` and the row was `completed|NULL`. Run `2922e0fe` (also relaxed) across the 10:44 quit: at boot "Plan queue
restored a relaxed setting" ×2 (10:47:54.648, .656) then "Plan queue relaxed a setting for its run" (10:47:54.665…), and the
settings read `unrestricted` / `[]` after the relaunch. When it ended they read `trusted` / `["copilot"]` and every run row had
`relaxation_json` NULL.

### Check 7

Unchanged. James's authorised second real landing was used on 9 December (`72f575e48`). From `72f575e48` to HEAD the only change in
the files that build, commit or publish the landing (`plan-queue-landing*`, `plan-queue-squash*`, `plan-queue-doc-close*`,
`plan-queue-git.ts`) is the added `branchHoldsNoChange` in `plan-queue-git.ts` (used to size changes), plus one `.spec.ts`; the
repository hooks (`.githooks`) are unchanged and `package.json` only gained `audit:repo-map`. Each of the twelve landings above ran
the same landing code in the scratch repository. No further real landing was made or needed.

### Defects filed

- **LT-1286** (P2): a normal quit can set aside a job whose Codex worker is on its first turn (`plan-queue-worker-sessions.ts`
  handles the start-up failure with no shutdown check).
- **LT-1287** (P1): a worker stopped by Harness at a usage limit mid-turn leaves its job `working` indefinitely (the tracker reads a
  limit only from the final text, and the undelivered reminder looks sent).
- **LT-1289** (P3): after a move, the history names the run's old model for the new provider's worker.
- Seen again, already filed: LT-1278 (waiting job shown as "Paused"), LT-1282 (Claude treated as spent when only Fable's week is,
  and a job's first try after a restart runs before the usage figures are read).

### What was not done

- Not covered: a Claude worker with usage, a Windows or installed-app run, a stepped-plan restart, the 24-hour long-wait message,
  a move of a waiting check.
- `npm run test:quiet -- src/main/plan-queue` on this checkout: 214 files, 3808 tests passed, exit 0 (ran on the Windows PC). No
  source file was changed; the only tracked change is the three new register entries.

### Cleanup

Ended every session in the copy (`listInstances` → 0), confirmed no run was `running` and the settings read `trusted`,
`["copilot"]`, `queue-page`, stopped the copy (`dev-app.js status` no longer lists 9686), and deleted `/tmp/pq-scratch` (with the
seeded and negative worktrees and branches) and `/tmp/aio-lt-queue-c8275463` on the test Mac (`ls` confirms both gone). No commit,
branch or worktree was made in the real repository.


## Evidence run — 2026-12-11 (rerun on the current `main`)

Why: the 10 December run (tree `8436ca07…`) was parked at its round limit and its defect rows never reached `main`; `main` has moved
on (Plan Queue changes of 2 to 7 December among them). This run is from worktree HEAD `23facd8ad`, on a dev app started with
`dev-app.js start --port 9523 --data /tmp/aio-lt-queue-fcc1604c --remote-only`. Times are UTC from the copy's own database and
`app.log` (the test Mac's `date -u`); the copy's data and the scratch repository were deleted afterwards, so the facts are copied here.

### Setup

- Launch receipts name tree `20b6f7f6…` (20:01:44, first start; HEAD plus nothing else) and `3a6f4d14…` (20:28:40 and 20:36 relaunches;
  HEAD plus this run's uncommitted register edit, which re-adds LT-1277, 1278, 1282, 1286, 1287 and 1289 from the parked branch
  `queue/2026-09-18-plan-queue-275463`, because those rows never reached `main`). All on the **test Mac**. A first relaunch attempt
  without `--mac` chose the Windows PC (the test Mac was busy at load 16 on 10 processors); I stopped it before anything ran there and
  used `--mac --remote-only`, which waited about three minutes for the test Mac.
- Fresh data folder: set `aiorch.setup.completed`, dismissed the role choice, set `pauseFeatureEnabled` and `pauseOnVpnEnabled` false,
  `providersExcludedFromAutomation` `["copilot"]`, `computerUseAutonomyLevel` `trusted`, `planQueueQuestionsDestination` `queue-page`.
  `getStartupCapabilities()`: Claude, Codex, Copilot (not signed in), Cursor and OpenCode available. Focus emulation on every CDP
  connection before any DOM read (`document.hidden` `false`).
- Claude usage as the copy read it (`quotaGetProvider('claude')`, 20:03 and 20:42): "Weekly (all models)" 83 to 84 of 100, **"Weekly
  (Fable)" 100 of 100**, both resetting 22:00 UTC on 11 December. Parents were Claude `opus[1m]` sessions (YOLO, cwd `/tmp/pq-scratch`)
  asked in plain words to call `plan_queue_start`; workers Codex, checkers Cursor `composer-2.5` (`routing.checkersChosenBy: run`).
- Scratch repository `/tmp/pq-scratch` on the test Mac from the recipe above (base `de2435e`), plans untracked. Plans are named
  `2026-09-18-trio-{alder,birch,cedar}_plan.md` (the glob `docs/plans/2026-09-18-[abc]*` is not usable: bracket classes are not
  supported, as noted on 10 December).

### Check 1 — three-item run end to end · PASS

1. Parent `cygpas0wv` called `plan_queue_start` (kind plans, glob `docs/plans/2026-09-18-trio-*_plan.md`, `verifier_gates []`,
   `post_merge_gate []`, `worker_slots 2`, `verification_slots 1`). Run `ae5a4287`: `status: running`, three items, `planQueueList`
   `config.verifierGates: []`, `config.postMergeGate: []`, `baseBranch: main`, slots 2/1.
2. Sessions (`listInstances`, 15 s samples from 20:05): `Queue triage` (Codex), then two `Queue · 2026-09-18-trio-…_plan` workers at
   most, each `Queue verifier · …` checker one at a time; at the end only the parent. The rail rows were checked in the next runs
   (check 2): `└Queue triage` with `aria-label="Plan Queue triage"`, `└Queue · 2026-09-18-units_plan` with `Plan Queue worker`,
   `└Queue verifier · 2026-09-18-units_plan (round 1)` with `Plan Queue verifier`, all `.is-child` under the parent row.
3. Item states sampled through `planQueueList`: `working, working, queued` → `verifying, working, queued` → `landed, verifying,
   working` → `landed, landed, working` → `landed, landed, verifying` → all `landed`; run `completed` at 20:13. Checker
   `PlanQueueVerifierSelect: workerProvider codex → provider cursor (composer-2.5) "from James's choices"`; each item `PASS`, round 1.
4. Git: `24118d0 Plan: …trio-cedar_plan`, `b216302 …birch`, `b5cea47 …alder`, each "Landed by Plan Queue after 1 verification
   round(s)" with `<name>.ts`, `…_plan_completed.md`, a closure JSON and a history snapshot (four files). `git status` shows only the
   hidden retained copies `.…_plan.md.aio-retained-…` and `…_history.md`; no `queue/*` branch, `git worktree list` shows only the
   root, `.worktrees/queue/` absent.
5. Parent: no question message; "Plan Queue run ae5a4287… (plans) ended: completed. Landed 3, parked 0, skipped 0, not reached 0."
   The panel's own run line and state chips were not sampled during this run (rail and panel were read in check 2).

> Passed (2026-12-11)

### Check 2 — a question reaches James through the panel with radio controls · PASS (both destinations)

1. Plan `units` (James must choose metric or imperial; nothing records it), glob `docs/plans/2026-09-18-unit*_plan.md`, run
   `4991344b`. After triage the item was `needs-answer`: "Which measurement system should this product show by default?",
   `decision.kind: human-input`, options `metric`, `imperial`, `skip`. Panel (`/plan-queue`): "Needs your answer 1 item needs your
   answer…", radios `name="pq-question-0"` `metric`, `imperial`, `skip` and an enabled **Submit answer**.
2. I clicked `imperial` and **Submit answer** at 20:15:35: `working` → `verifying` → `landing` → `landed` (`fd90f6a`, `units.ts` =
   `export const measurementSystem = "imperial";`). With destination `queue-page` the parent got no question, only the end summary.
3. `planQueueQuestionsDestination` `parent-chat`, plan `datefmt`, run `39edaa96`: `needs-answer`; the parent received "Plan Queue
   needs James to decide on 1 document(s)… 1. Which date order should this product show by default? item_id "3212bf87-…" — option_id
   "day-first" … "month-first" … "skip"" and relayed it without answering. I answered `month-first` in the panel at 20:21:05; the
   item landed (`2bf68ed`, `datefmt.ts` = `"month-first"`) and the parent needed no second answer. The setting went back to `queue-page`.

> Passed (2026-12-11)

### Check 3 — restart mid-run · PASS (worker case, checker case, an `awaiting-slot` item); LT-1286's race seen part-way

Every quit was normal (`dev-app.js stop`, then `start --mac` on the same data folder). `grep -c PlanQueueRecovery` in `app.log` = 0
after each; the boot log read "Plan queue recovery is waiting for the orchestrator-tools RPC server" then "recovery continuing;
orchestrator-tools RPC is listening" (waitedMs 3049).

- **Worker case.** Run `645f67d4` (plans `duo-wone`, `duo-wtwo`, Codex, `relax_settings` on; also checks 5 and 6): both `working`, nine new
  files in each worktree (SHA-256 digest of the file list recorded: `bf1c7c98…`, `b1d46c31…`). Quit at 20:27:44 to 20:28:01. In the
  shutdown both workers logged `session-end` and "Failed to spawn/initialize CLI" ×2 (20:27:44, the LT-1286 start-up failure), and both
  worktrees got a checkpoint commit "Plan queue checkpoint: parked: worker-error" (`16ca712`, `537df87`), but neither job's state
  changed. After the relaunch (20:32): `restart-resume` for each (worktree heads `16ca712` and `537df87`), new Codex workers `xvm2jea5q`
  and `x53vrcr4g` on the same branches, and the file digests unchanged (`bf1c7c98…`, `b1d46c31…`). Both then landed. So in this quit LT-1286
  did not set a job aside, but its start was seen on both jobs; LT-1286 stays open (note added to its register section).
- **Checker case plus `awaiting-slot`.** At 20:35:44 `duo-wtwo` was `verifying` (checker `uxkooi13y`, busy) and `duo-wone`
  `awaiting-slot`; quit 20:35:50. After the relaunch (20:39): `duo-wone` `verifying` with a **fresh** Cursor checker `uoo43chqk`,
  `duo-wtwo` `restart-resume` then `awaiting-slot` then `verifying`, each with a new checker; both PASS and landed (`b497d78`,
  `f059d33`, nine code files for `duo-wone`). The old checker's PASS receipt for `duo-wtwo` was recorded at the quit but the item
  was checked again, as designed.
- The run ended `completed` at 20:41; `plan_queue_runs.relaxation_json` NULL.

> Passed (2026-12-11)

### Check 5 — reconciler alert on a seeded unowned queue worktree · PASS

With the copy stopped, over plain `ssh ct-test-mac` at 20:28: `git worktree add -b queue/seeded-000000 .worktrees/queue/seeded-000000
main` and a negative case `.worktrees/task-lt-negative` on `task-lt-negative`. After the relaunch `planQueueAlerts()` returned exactly
`unowned-worktree` (`/private/tmp/pq-scratch/.worktrees/queue/seeded-000000`, branch `queue/seeded-000000`) and `unowned-branch`
(`queue/seeded-000000`); nothing for the live `duo-*` worktrees or `task-lt-negative`. One oddity: for the first minutes after boot
`planQueueList().alerts` also listed two `missing-worktree` alerts for the `duo-*` jobs (their folders had been removed by the shutdown
park path and were re-made by the resume); they were gone from both calls once the resumed workers were running. Panel, Set aside tab:
"Leftover work folders 2 folders or branches need attention. Review leftover work folders Refresh"; after **Refresh** the same.
Both seeded folders and branches still existed afterwards; I removed them myself.

> Passed (2026-12-11)

### Check 6 — relaxation profile restore · PASS

Originals read first: `computerUseAutonomyLevel` `trusted`, `providersExcludedFromAutomation` `["copilot"]`. Run `645f67d4`
(`relax_settings: true`): while running the settings read `unrestricted` / `[]` and `relaxation_json` held `{"entries":[{"key":
"computerUseAutonomyLevel","original":"trusted","applied":"unrestricted"},{"key":"providersExcludedFromAutomation","original":
["copilot"],"applied":[]}]}`. Across the 20:28 quit: at boot "Plan queue restored a relaxed setting" ×2 (20:32:07.9) then "Plan queue
relaxed a setting for its run" ×2, and the settings read relaxed again. When the run ended (20:41) they read `trusted` / `["copilot"]`
and every run row had `relaxation_json` NULL.

> Passed (2026-12-11)

### Check 7

Unchanged. James's authorised second real landing was used on 9 December (`72f575e48`). From `72f575e48` to HEAD the files that build,
commit or publish the landing (`plan-queue-landing*`, `plan-queue-squash*`, `plan-queue-doc-close*`, `plan-queue-git.ts`, `.githooks`)
changed only in two error-message words in `plan-queue-doc-close.ts` ("checker" to "reviewer"), the `branchHoldsNoChange` helper in
`plan-queue-git.ts` and one `.spec.ts`; `package.json` only gained `audit:repo-map`. No further real landing was made or needed.

Rechecked 12 December on HEAD `b9f3a60af`: `git diff 72f575e48 HEAD` over those files, `.githooks` and `scripts/run-git-hook.js` is the same
four changes (two error-message words, `branchHoldsNoChange`, one spec word, `audit:repo-map`). The second real landing (`72f575e48`, 9
December) therefore still describes the landing code. Its table of expectations is above; the unobservable parts (hook text, `test:staged`
on success) are recorded there as by design.

> Passed (2026-12-12)

### Check 4 — provider-limit wait · FAIL on LT-1287 (no new run; the 10 December observation stands)

Not run again on 11 or 12 December, on purpose. The only genuine limit available on 10 December was Claude's "Weekly (Fable)" allowance,
which reset at 22:00 UTC on 11 December, so a rerun now would have no genuine limit to hit, and no limit was fabricated. The 10 December
evidence (above, "Check 4 — a genuine usage limit") is current for the code: LT-1287 is still listed NOT REPAIRED in the register, and
nothing that decides how a mid-turn limit is read changed after that run. Checked on 12 December from this worktree (HEAD `b9f3a60af`):
`git log --since='2026-12-10 20:00'` over `plan-queue-instance-tracker.ts`, `plan-queue-worker-sessions.ts`, `plan-queue-usage-wait.ts` and
`plan-queue-usage-move.ts` lists only `de54ddd73` (nightly-window result recording; it does not touch limit classification or reminders).

What passed on 10 December and is unchanged: a limit known at the start is waited out as one stretch ("Waiting for usage…", retried every
five minutes), and after two hours the job moved to Codex, was checked and landed with no round counted and no park. What failed: a worker
that Harness stopped at the limit **mid-turn** stayed `working` with no usage wait and no move (**LT-1287**, P1). Check 4's written
"parked, `provider-limit`" outcome is out of date (see the 9 December note). Still not observed live: the park after a day, the long-wait
message and a move of a waiting check.

## Evidence run — 2026-12-13 (LT-1287 repair on a live dev app with a scripted limit)

Resume of this item by a queue worker (worktree HEAD `1d5a52c9b`, tree `937597d893509a22f2037d5df925a7472b758950`, which includes the
LT-1287 tracker repair). Only check 4 is open; checks 1, 2, 3, 5, 6 and 7 carry their passes above and were not rerun.

**What this is, and is not.** No genuine usage limit exists to hit: the production Claude accounts are switching accounts rather than
holding, the copy's own Claude figures read 10 of 100 weekly used, and none was fabricated against a real provider. Instead the repair's
live wiring was exercised with a scripted stand-in `claude` (label: **scripted stand-in, never a provider result**), placed at the
copy's `live-test-overrides/claude`. It is `scripts/remote-checks/claude-limit-stand-in.js` with its limit branch changed to the 10
December shape: one ordinary assistant line ("I'll read the plan and check what's already committed on the branch before continuing."),
then, 1.5 s later, a `rate_limit_event` with `status: rejected` and a reset about 3 minutes ahead, then silence. Everything after that
is the real code path (adapter telemetry, usage-overage stop, provider-limit hold, queue tracker, item flow). The checker case and the
genuine-limit case are not covered.

**Setup.** `dev-app.js start --port 9859 --data /tmp/aio-lt-queue-5cbae448 --mac` landed on the test Mac (`ct-test-mac`), receipt
`startedAt` 14:13:20Z, tree as above. CDP at `http://127.0.0.1:9859` with focus emulation on (`document.hidden` false). Stand-in
installed after the start (the runner empties that folder on each start), then an ordinary Claude parent (no YOLO: a YOLO session failed
to start on the stand-in, "This session could not start", not looked into further) and
`planQueueLiveTestFixtureStart({ parentInstanceId, routing: { workers: [{provider:'claude'}], verifiers: [{provider:'codex'}] }, workload: 'long' })`
(a Claude-only checker is refused, as designed). Run `d0ebe7b4-d34d-47ce-aa29-401491f3a6fe`, started 14:44:11Z.

**Result (pass for the repair's wiring).** From the copy's own log and `plan_queue_item_events`:

| Time (UTC) | Observation |
| --- | --- |
| 14:44:11.77 | `session-start` worker `cmxsdv9a7` (Claude, stand-in), item `preparing > working`. |
| 14:44:13.448 | `InterruptRespawn` "Interrupt requested", `origin: usage-overage`; `InstanceProviderLimitHandler` "Holding regular session on provider limit until window reset (auto-resume off)", `resumeAt` 14:47:11. |
| 14:44:13.456 | `PlanQueueUsageWait` "waiting for usage before starting a session … this worker's provider has no usage left", 3 ms after the hold. |
| 14:44:13.455 | Item event `working > queued`, reason `worker-usage-limit-hold`, round 0; then `session-end` for the worker. 14:44:13.858: note "Waiting for usage: this worker's provider has no usage left. Next try at 14:49." |
| 14:49:17 | The first waiting stretch closed (`usage-wait`, `waitedMs` 300000) and a new worker `cvlo6t60i` started on the next try. |
| 14:49:21.158 | The same sequence again (interrupt, hold, `PlanQueueUsageWait`); item back to `queued`, round 0, "Next try at 14:59." |

No "Plan Queue reminder" line appears in the copy's logs (`grep -c` 0 in `app.out` and `app.err`), no round was counted and the job was
never parked. On 10 December the same shape left the job `working` for six minutes with a dropped reminder. Latency from the limit to
"Waiting for usage" is about 0.4 s here (written acceptance: within a minute).

Also: the focused unit specs `plan-queue-instance-tracker.spec.ts` and `plan-queue-usage-wait-flow.spec.ts` pass (39 tests, exit 0,
on the test Mac).

**Still open for check 4:** a genuine mid-turn limit (Claude, Codex or another provider) with real usage telemetry; the two-hour move
from a mid-turn wait; the same for a checker (a verifier held at a limit); the park after a day. Nothing here needs James: it needs a
real limit to arrive while a queue worker is running.

**Cleanup.** Fixture removed (`planQueueLiveTestFixtureRemove`, list empty), all sessions terminated, the copy stopped
(`dev-app.js stop --port 9859`; `status` lists no copy on 9859), and `/tmp/aio-lt-queue-5cbae448` plus the parent folder deleted over
SSH. The test Mac was briefly unreachable (screen lock) around 14:30 to 14:40 UTC; the copy kept running.

### Cleanup

This resume (the previous session was killed with SIGKILL before it wrote this section) started no dev app, scratch repository or data
folder: it only read the document, git and the register, and checked the landing and usage-limit files. Confirmed over `ssh ct-test-mac`:
no `/tmp/pq-scratch` and no data folder from the earlier 11 December copy (`fcc1604c`) remains, and `dev-app.js status` lists no copy
for this item's port 9859 (the copies on 9624, 9822 and 9827 belong to other jobs and were left alone). No commit, branch or worktree was
made in the real repository, and no source file was changed.


## Evidence run — 2026-12-13 (check 3 restart rerun on the current code)

Why: verifier round 1 noted that the 11 December restart run was on `23facd8ad`, before the shutdown guard of `dc947dac9` (LT-1286)
reached the base branch. This run is on the test Mac (`ct-test-mac`), dev app `dev-app.js start --port 9859 --data /tmp/aio-lt-queue-5cbae448
--mac --remote-only`, receipt tree `39a49ae49668cb15694abeaa46789e1d9529b154` (current base plus this job's uncommitted code and test
changes; relaunches the same tree). CDP with focus emulation on. Times UTC from the copy's `app.log` and `plan_queue_item_events`. Fresh
data folder; setup completed and role choice dismissed over CDP; `pauseFeatureEnabled` and `pauseOnVpnEnabled` false,
`providersExcludedFromAutomation` `["copilot"]`, `planQueueQuestionsDestination` `queue-page`. Providers (`getStartupCapabilities()`):
Claude, Codex, Cursor and others ready. Runs were disposable fixtures (`planQueueLiveTestFixtureStart`, workload `long`, workers
Codex, checkers Cursor `composer-2.5`, parent a Claude session). Every quit was the app menu's own "Quit Harness (Dev)"
(`liveTestNativeUi` `menu-click`), followed by `dev-app.js start` on the same data folder.

### Check 3 — restart mid-run · PASS (worker case and checker case, current code)

- **Worker case.** Run `97548f26`, item `working`, worker `x3vbu1gfh` (Codex) from 15:44:14, one new file in its worktree
  (`queue/queue-fixture-d2a895`, HEAD `f7246de`, untracked-file list digest `475518c558ab`). Quit at 15:44:27. The shutdown logged the
  LT-1286 start-up line once ("Failed to spawn/initialize CLI", 15:44:27), but **no job was set aside**: no `worker-error` row, no
  "Plan queue checkpoint: parked" commit (`git log` still `f7246de` only), item still `working`. After the relaunch (15:47:06)
  `restart-resume` (worktree HEAD `f7246de…`) then `session-start` of a new worker `xmoxh9ew3` (15:47:09), same branch, same worktree; its
  first message read "You are resuming a Plan Queue item. Earlier work on it is already committed on branch
  `queue/queue-fixture-d2a895`, which is checked out in your worktree. Reason for the resume: the app restarted." The worker went on, wrote
  all 30 files (report accepted 15:50:51) and the item went `awaiting-slot` then `verifying`. Not separately checked: that the one
  pre-quit file is byte-identical after the restart (the worker added files in between and the data was deleted afterwards); the
  worker's accepted report says all 30 files and their sequential counts exist.
- **Checker case.** At 15:51:05 the same item was `verifying` with checker `ugqrtgi81` (Cursor, `busy`); quit 15:51:05. After the relaunch
  (15:53:20) `restart-resume` then `verifying → awaiting-slot → verifying` and a **fresh** checker `uyv142ynf` (15:53:22); PASS receipt
  15:53:43 (`accepted: true`, round 1, no findings), then `landing` and `landed` (15:53:50). The run ended `completed`.
- `grep -c PlanQueueRecovery app.log` = 0; boot logs "Plan queue recovery continuing; orchestrator-tools RPC is listening".
- An earlier fixture run (`317c4f2d`) was already `landing` at its quit (my polling was too slow to catch `verifying`), so it proves
  nothing about restarts and is not counted; it landed after the relaunch.

> Passed (2026-12-13) — rerun of check 3, on top of the 11 December pass.

LT-1286 stays "not confirmed live": its race hit 1 of 3 quits on 10 December, so one clean worker quit does not close it (note added to
its register section).

### What changed in code this round (verifier round 1, findings 1 and 2)

Unit-tested, in this worktree (not committed by me):

- `plan-queue-instance-tracker.ts`: `beginTurn` settles the re-armed turn as a provider limit when the session is already held on a limit
  (`waitReason` `quota-park`), so a park that arrived between an idle and the reminder's re-arm (a failed account switch) is not lost; the
  checker reminder and the worker reminder both re-arm through it. Tests: two new cases in `plan-queue-instance-tracker.spec.ts`.
- `plan-queue-usage-wait.ts` / `plan-queue-item-flow.ts`: `PlanQueueUsageWaits.holdAfterLimit` replaces the bare `takeUsageHold` + `start`
  in the worker and checker `provider-limit` outcomes. Holds since the item's last move count as one stretch; at two hours the same
  move as a failed start applies (`applyUsageMove`), after which the new provider starts a fresh stretch. Tests: three new cases in
  `plan-queue-usage-wait-flow.spec.ts`.
- Gates: `npm run test:quiet -- src/main/plan-queue` 225 files, 4170 tests, exit 0; `npm run checks` (typecheck, typecheck:spec, lint,
  ts-max-loc, ui-hints, build:main, build:renderer) all passed.

### Check 4 — still open (verifier finding 4, environment)

No genuine provider usage-limit refusal arrived during an active queue turn on 13 December (copy's Claude usage 10 of 100; none was
fabricated against a real provider). What is missing is a naturally occurring mid-turn limit in the isolated test app; no human action is
outstanding. The unit tests and the 13 December stand-in prove the wiring only. Not ticked.

### Cleanup

Fixtures cleared by stopping the copy (`dev-app.js stop --port 9859`: "stopped the Harness copy on port 9859"); `/tmp/aio-lt-queue-5cbae448`
(data folder and fixture repositories) deleted over SSH; no process from it remains; `dev-app.js status` lists nothing on 9859. My
CDP helper script and log in `_scratch/` were removed.

## Evidence run — 2026-12-13 (check 3 worker restart rerun, with the pre-quit files compared)

Why: verifier round 2 (finding 3) said the earlier 13 December worker run did not show the worker's pre-quit file surviving until the
replacement worker started (it recorded one file before the quit and 30 after the new worker had run). This run records every file
before the quit and compares it with the resumed checkout's first state. Test Mac (`ct-test-mac`), `dev-app.js start --port 9859 --data
/tmp/aio-lt-queue-5cbae448 --mac --remote-only`, receipt tree `f86b4649c8884abfbb47f6e73cb2b3f4e5a85a8f` (current base plus this job's
code, including the round 2 fixes), `dev-app.js reopen` first, CDP with focus emulation on. Fresh data folder; setup and role choice
dismissed over CDP; same settings as the first rerun. Disposable fixture run `4298034e` (workload `long`, Codex worker, Cursor
`composer-2.5` checker, Claude parent). Times UTC from the copy's `plan_queue_item_events` and `app.log`; quit through the app menu
("Harness (Dev)" > "Quit Harness (Dev)", `liveTestNativeUi` `menu-click`).

### Check 3 — worker restart · PASS (pre-quit files present in the resumed checkout before any new work)

| Time (UTC) | Observation |
| --- | --- |
| 16:36:05 | Item `preparing > working`; worker `xqlo5hkmy` (Codex) on branch `queue/queue-fixture-0fee16`, worktree HEAD `06cd696` ("Queue fixture"). |
| 16:36:48 | One untracked work file, `part-01.txt` (plus the Codex `.mise.local.toml`). |
| 16:37:06 | **Pre-quit record:** 30 untracked files `part-01.txt` to `part-30.txt`, each with its SHA-256 (first 12 hex digits) recorded; HEAD still `06cd696`. |
| 16:37:38 | Quit sent. The shutdown logged the LT-1286 start-up line once ("Failed to spawn/initialize CLI", 16:37:37.87). |
| 16:37:48 | `restart-resume` event (worktree HEAD `43abba1…`) and commit `43abba1` "Plan queue checkpoint: before resume": 30 files changed, 30 insertions. |
| 16:37:50 | `session-start` of the new worker `xvdvwxo28` (Codex), same branch, same worktree. **Two seconds after the checkpoint.** |

- **The comparison.** The 30 file digests recorded at 16:37:06 and the 30 blob digests read from commit `43abba1` are identical
  (`diff` of the two sorted lists printed nothing). The checkpoint is dated before the new worker's `session-start`, so those files were in
  the resumed checkout, unchanged, before the replacement worker could touch them.
- **No set-aside.** The branch's log holds only `06cd696` and `43abba1` (no "Plan queue checkpoint: parked"), the history has no
  `worker-error` row, and the item stayed `working`; the LT-1286 guard held (this is the second clean worker quit on this code, so
  LT-1286 stays "not confirmed live": its race hit 1 of 3 on 10 December).
- **After.** The new worker finished, the checker case went through unchanged (`verifier-verdict-receipt` 16:41:24, `landing` 16:41:26,
  `landed` 16:41:28) and the run ended `completed`. `grep -c PlanQueueRecovery app.log` = 0.
- Not checked: the new worker's first message text in this run (the earlier 13 December run recorded the "app restarted" wording); the
  pre-quit record was taken 32 seconds before the quit, so a change in that window is not excluded, but every digest matched the
  checkpoint.

> Passed (2026-12-13) — worker restart with the pre-quit files compared, on top of the earlier passes.

### What changed in code this round (verifier round 2, findings 1 and 2)

Unit-tested, in this worktree (not committed by me):

- `plan-queue-item-flow.ts`: `finishVerification` reads the reviewer's provider **before** `stopInstance`, because closing the session
  removes the instance and a later read gave null, so the two-hour move never ran for a reviewer (finding 1).
- `plan-queue-usage-wait.ts`: `takeUsageHold` counts only holds of the same role (worker or reviewer) on the same provider (the hold
  event now carries `worker:<provider>` or `check:<provider>`), so a newly chosen provider, or a first reviewer, starts its own
  stretch instead of inheriting another's waiting time (finding 2).
- `plan-queue-usage-wait-flow.spec.ts`: three new cases (reviewer moves with its session removed on close; a new provider's first
  limit after another's holds is not moved; a worker's holds are not charged to its reviewer). All three fail with the old code
  (verified by reverting the two source edits temporarily) and pass with it.

### Check 4 — still open (verifier finding 4, environment)

Unchanged: no genuine mid-turn provider usage refusal is available in the isolated copy, and none was fabricated. What is missing is a
naturally occurring limit arriving while a queue turn runs, with the queue's wait, move or park then observable. No human action is
outstanding. Not ticked.

### Cleanup

Fixture removed (`planQueueLiveTestFixtureRemove`), the copy stopped (`dev-app.js stop --port 9859`; `status` lists nothing on 9859),
`/tmp/aio-lt-queue-5cbae448` and its parent folder deleted over SSH, no process from it remains, and my CDP helper in `_scratch/` was
removed.

## Evidence run — 2026-12-13 (verifier round 3: limit stretch repair and a usage read)

Resume of this item after verifier round 3 (worktree HEAD `d90f6285c` plus this round's uncommitted changes). Checks 1, 2, 3, 5, 6 and 7
carry their passes above and were not rerun.

### What changed in code this round (verifier round 3, findings 1 and 2)

- `plan-queue-usage-wait.ts`: a role's limits on one provider count from the last time they stopped counting: a move to another provider,
  James's Pause or Resume (new ordinary event `usage-wait-cleared`, written only when there were limits to clear), or the role getting
  through: a worker that saved a turn (`working` or `fixing` to `awaiting-slot`), or a reviewer whose own verdict call was accepted (its
  receipt; a FAIL Harness writes because its own checks failed does not count) (finding 1). A start refused for usage counts its stretch
  from the first of the same role's mid-turn limits on the same provider just before it, so a job whose worker kept hitting a limit
  mid-turn moves at the first refusal after two hours instead of opening a new two-hour wait (finding 2, `limitStretchStart`).
- A fresh review before reporting found that an extra rule I had first added (a wait at a start carrying on into a limit the started
  session hits mid-turn) credited a reviewer's wait to a worker that a merge conflict started; that rule was removed rather than patched.
  The same review's other two points (Harness-written verdicts resetting the count; Pause and Resume not resetting it) are fixed above.
- A second fresh review found no critical bug and confirmed both verifier scenarios on the real paths. Its one fix: `hold()` in
  `plan-queue-item-flow.ts` now clears the usage wait only when the hold applies, so an account-rule hold the job has already left behind
  does not reset its count (tested). Left as a decision, not a gap: limits at a start followed by a limit mid-turn are not joined, because
  the session could start only once the usage figures said usage was back; joining them needs the waiting role and provider recorded when a
  wait opens (follow-up).
- Tests: four new cases in `plan-queue-usage-wait-flow.spec.ts`: a limit before a real saved turn (through `onWorkerOutcome`) is not
  counted; mid-turn holds then a start refusal move the job; a Pause starts the count afresh; a reviewer limit before its verdict receipt is
  not counted but one before a Harness-written FAIL is. All four fail with the round-2 code (checked by putting it back temporarily), and the
  Pause case also fails with the clear marker ignored. Five other specs' fake histories gained `listEvents`, which `clear()` now reads.
- Gates: `npm run checks` exit 0 (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main, build:renderer);
  full `npm run test:quiet` 4,307 files, 57,890 tests, exit 0; after the `hold()` fix, `npm run test:quiet -- src/main/plan-queue` 225
  files, 4,177 tests, exit 0, and typecheck, typecheck:spec and lint exit 0.

### Check 4 — still open (needs a genuine limit during a queue turn)

`dev-app.js start --port 9859 --data /tmp/aio-lt-queue-5cbae448` landed on the test Mac, tree `f2b3088b…` (a first draft of this round's
code, since revised; this step only read provider usage, which the revision does not touch), ready 17:28 UTC. Over CDP with focus emulation on
(`document.hidden` false): `quotaRefreshAll` then `quotaGetAll` at 17:29 to 17:30 UTC read Claude "Weekly (all models)" 11 of 100 and
"Weekly (Fable)" 0 of 100 (reset 18 December 22:00), Codex weekly 11 of 100 (reset 19 December 04:03), Antigravity 0 of 100, Cursor 49%
of included usage, Copilot not signed in (a sign-in state, not a usage limit), Grok not installed, Gemini none. `planQueueList` answered
with no runs and no alerts, and the copy's `app.log` had no Plan Queue error lines. With every provider well inside its allowance there is
no genuine limit to hit, and none was fabricated or forced by spending real usage. What is missing is a provider reaching its limit while
a queue turn runs; no action from James is needed. Not ticked.

### Cleanup

The copy was stopped (`dev-app.js stop --port 9859`: "stopped the Harness copy on port 9859"; `status` lists nothing on 9859; the copy on
9527 belongs to another job) and `/tmp/aio-lt-queue-5cbae448` was deleted over SSH. No fixture or session was created. My CDP helper and
logs in `_scratch/` were removed.

## Evidence run — 2026-12-13 (verifier round 4: reset-aware limit waits and a stand-in rerun)

Resume of this item after verifier round 4 (worktree HEAD `2e2f46310` plus this round's uncommitted changes; the live copy was built from
exactly that working tree, tree `47f070b7fa3c0c7671aa975cc97ad011b03c059d`). Checks 1, 2, 3, 5, 6 and 7 carry their passes above and
were not rerun.

### What changed in code this round (verifier round 4, findings 1 to 3)

- **Finding 1 (a job moved although its provider reset in minutes).** The tracker's `provider-limit` outcome now carries `resumeAt`
  (from the park event or the held session's wait reason; null for a limit read only from the turn's text), and the item flow passes it
  into the worker's and reviewer's usage error. `holdAfterLimit` decides the move with `usageWaitPlan` (the same rule as a start), so a
  job whose limits have gone on two hours does not move when its provider resets within two hours, and it waits until that reset when
  the reset is sooner than its back-off.
- **Finding 2 (a new reviewer inherited another provider's wait).** A stretch of waiting at starts now records whose it is (hidden
  timing row `usage-wait-source`, `worker:<provider>` or `check:<provider>`; `openUsageStretchAt` returns it). A try for another role or
  provider ends the open stretch (its `usage-wait` row) and opens its own, so its two hours count from its own first try. A stretch opened
  before this change (no source row) still counts for anyone.
- **Finding 3 (an upgrade forgot old holds).** A mid-turn hold saved before holds carried a role and provider (`detailHead` null) counts
  for its role (a worker's waited in `queued`, a reviewer's in `awaiting-slot`) on any provider, so a day of them still parks the job.
- Tests: three new cases in `plan-queue-usage-wait-flow.spec.ts` (two hours of limits then a reset three minutes away: no move, waits
  for the reset, a later reset five hours away moves it; a two-hour Claude check wait then a first Codex refusal: no move, a new stretch,
  Codex's own two hours move it; 24 hourly old-format worker holds park the worker and do not count for a reviewer). All three fail with the
  round-3 module put back temporarily. One new history-store case for the source row; tracker, triage and flow specs give the new field.
- A fresh review (separate agent) then found: a `type` alias plain ESLint rejects (the project's `ng lint` gate does not cover it), now
  an interface; a run-hold spec stub missing the new `source` field, now given it; and old holds without a source could still date a move
  (a start refused on another provider within three hours of them moved at once). Old holds now count toward the one-day park only, never
  toward the stretch's age that decides a move; new test "does not date a move from old holds". Its re-review: `VERDICT: PASS`.
- Gates on the final code: plain `eslint` on the changed files exit 0; `npm run checks` exit 0 (typecheck, typecheck:spec, lint,
  ts-max-loc, ui-hints, build:main, build:renderer, on the Windows PC); full `npm run test:quiet` 4,307 files, 57,895 tests, exit 0.
  The live run below used the code before the review fixes, which touch only how old holds date a move.

### Check 4 — the repaired limit path on a live copy (scripted stand-in), and a usage read

**Not a genuine limit.** `dev-app.js start --port 9859 --data /tmp/aio-lt-queue-5cbae448 --mac` landed on the test Mac (receipt
`startedAt` 18:59:18Z, tree above). Over CDP, focus emulation on (`document.hidden` false), `quotaRefreshAll` then `quotaGetAll` at
19:05 UTC read Claude "Weekly (all models)" 11 of 100 and "Weekly (Fable)" 0 of 100, Codex weekly 11 of 100, Antigravity 0 of 100,
Cursor 49% of included usage, Copilot not signed in, Grok not installed, Gemini none. No provider was out of usage, and none was forced.

The repaired path was then run against a scripted stand-in `claude` (label: **scripted stand-in, never a provider result**) at the copy's
`live-test-overrides/claude`: `scripts/remote-checks/claude-limit-stand-in.js` with its limit branch set to the 10 December shape (one
ordinary assistant line, then 1.5 s later a rejected `rate_limit_event` with a reset 3 minutes ahead, then silence; sha256 `7230bb0d…`).
Parent: an ordinary Claude session `c3hysu1q1`; `planQueueLiveTestFixtureStart` with Claude workers, Codex checkers, workload `long`;
run `f4156b6d-241d-4cfc-bdfd-dccf0f1abeba`. From the copy's `plan_queue_item_events` and `app.log`:

| Time (UTC) | Observation |
| --- | --- |
| 19:06:07.754 | `session-start` worker `coulteo40` (Claude, stand-in), item `preparing > working`. |
| 19:06:09.396–.410 | `InterruptRespawn` "Interrupt requested" (`origin: usage-overage`); `InstanceProviderLimitHandler` holding the session, `resumeAt` 19:09:09. |
| 19:06:09.415 | Item event `working > queued`, reason `worker-usage-limit-hold`, detail `worker:claude`; then `session-end`. |
| 19:06:09.665 | Note "Waiting for usage: this worker's provider has no usage left until 13 Dec, 19:09. Next try at 19:09." (round 3 code said "has no usage left. Next try at" five minutes on). |
| 19:09:13.335 | Wait closed (`usage-wait`, `waitedMs` 179585, about 3 minutes); new worker `ce13bn6z6` started. |
| 19:09:16.111 | The same again; resumeAt 19:12:16; note "…until 13 Dec, 19:12. Next try at 19:12." (the back-off alone would have been ten minutes). |

No "Plan Queue reminder" line in the copy's `app.log` (`grep -c` 0), no `usage-moved` row, round 0 throughout, never parked. This shows
the reset time reaching the wait live. Not covered: a genuine limit, the two-hour move or the one-day park in real time, and a checker held at
a limit (all unit-tested).

**Still open for check 4:** a genuine provider limit during a queue turn. Nothing here needs James. Not ticked.

### Cleanup

Fixture removed (`planQueueLiveTestFixtureRemove`; list empty), parent terminated, copy stopped (`dev-app.js stop --port 9859`:
"stopped the Harness copy on port 9859"; `status` lists nothing on 9859; the copies on 9527 and 9502 belong to other jobs), and
`/tmp/aio-lt-queue-5cbae448` deleted on the test Mac. My CDP helper, the modified stand-in and their outputs in `_scratch/` were removed.

> Plan Queue parked work: `queue/2026-09-18-plan-queue-275463` — 6 commit(s), reason: round-limit.


> Plan Queue parked work: `queue/2026-09-18-plan-queue-c1604c` — 1 commit(s), reason: worker-error.

## Evidence run — 2026-12-14 (verifier round 5: guessed resets, old start waits and holds before tracking)

Resume of this item after verifier round 5 (worktree HEAD `6ddbf9967` plus this round's uncommitted changes). Checks 1, 2, 3, 5, 6 and 7
carry their passes above and were not rerun.

### What changed in code this round (verifier round 5, findings 1 to 3)

- **Finding 1 (a guessed hour treated as a reset).** The provider-limit handler already knew when a hold's time was only the guessed
  hour (`assumedReset`), but the park event and the `quota-park` wait reason did not say so. Both now carry it
  (`ProviderLimitParkedEvent.assumedReset`; `assumedReset: true` on the wait reason), and the queue's tracker turns a guessed hold into a
  `provider-limit` outcome with `resumeAt` null and the notice "no reset time is known", so `holdAfterLimit` moves a job after two hours
  of limits as for any limit with no reset. Automations' run error likewise names no time for a guessed hold. The usage-limit stop used
  to tell a guess from a real reset by whether the reset was within two seconds of one hour away; the full suite showed a provider reset
  exactly one hour away being taken for a guess, so `resolveUsageLimitStop` now reports `assumedReset` from its sources (no hint, no
  usage data, no known limit other than an assumed one).
- **Finding 2 (an old start wait inherited by a new reviewer).** A start wait saved before waits recorded whose they were is now
  nobody's: the next try ends it (its `usage-wait` row) and opens a stretch of its own, so an older wait never moves a reviewer or worker
  on its first refusal. Cost: after the upgrade, a job already waiting at starts counts its two hours afresh once.
- **Finding 3 (a worker held before tracking attached stayed working).** `track()` now checks, a tick later as `beginTurn` does,
  whether Harness is already holding the session on a limit, and reports it as a provider limit even when the session never replied.
- Tests: tracker (guessed hold from the park event and the held session; held before tracking with no reply; not held stays quiet),
  limit handler (park event and wait reason marked guessed for a usage stop with no reset and for a ledger limit only assumed; a given
  reset is not), automations (run error names no time for a guessed hold), and two flow cases (an old start wait then a first Codex
  checker refusal: no move, a stretch of its own, Codex's own two hours move it; a worker's two hours start afresh). The four new tracker
  and flow cases fail with the fixes taken out (checked, then put back).
- A fresh review (separate agent) then found the same defect one step removed: the usage-limit stop saved its guessed hour in the limit
  ledger as an ordinary `usage-overage` row, so a second session on the account (or the pre-send hold after a restart) read it back as a
  known reset. A guess is now saved under its own source `usage-overage-assumed` (helpers `isAssumedProviderLimit` and
  `isUsageOverageLimit` in `provider-limit-ledger.ts`): later readers treat its time as a guess and still keep paid overage off. Also from
  that review: a job start no longer takes a guessed ledger time as a reset (`plan-queue-route-usage.ts` gives no reset for it); a hold
  re-parked after a failed switch to a sibling account keeps its guessed mark; and a start wait whose source row failed to save no longer
  throws. Tests added for each; the existing "records a durable assumed gate" case now expects the new source. Its re-review:
  `VERDICT: PASS`. Compatibility note: an older build reading a `usage-overage-assumed` row (an hour at most, only after a rollback)
  would still hold sends but would not force paid overage off.
- Gates on the final code: plain `eslint` on the changed files exit 0; `npm run checks` exit 0 (typecheck, typecheck:spec, lint,
  ts-max-loc, ui-hints, build:main, build:renderer, on the Windows PC); full `npm run test:quiet` 4,303 files, 57,782 tests, exit 0
  (an earlier run failed six cases in `instance-usage-limit-account-failover.spec.ts`: the old "one hour away" test took a real reset
  exactly one hour ahead for a guess, which is how that was found).

### Check 4 — still open (needs a genuine limit during a queue turn on the repaired code)

- `dev-app.js start --port 9859 --data /tmp/aio-lt-queue-5cbae448` (receipt `startedAt` 2026-12-13T22:06:20Z, tree `ec369d97…`) landed
  on the Windows PC. Over CDP with focus emulation on (`document.hidden` false), `quotaRefreshAll` then `quotaGetAll` at 22:08–22:09 UTC
  gave every provider "CLI not installed": that copy cannot run a provider at all. Stopped it ("stopped the Harness copy on port 9859").
- The same start with `--mac` exited 75: "the test Mac already runs as many Harness copies as it takes (3)". A copy on this Mac was not
  started: it would only repeat a usage read, and could not produce a limit on the repaired code either.
- Read-only look at the installed app's limit ledger (`rlm.db`, `provider_limit_events`, last 36 hours, 22:11 UTC): genuine Claude
  usage stops at 20:34–20:52 UTC on two accounts (one until 21:00 UTC, one until 14 December 22:00 UTC). That app runs the base branch,
  not this repair, so it is not evidence for LT-1287; and draining an account on purpose to force a limit is not something this check
  should do.

**Still open for check 4:** a genuine provider limit during a queue turn on a copy built from this work. Nothing here needs James. Not
ticked.

### Cleanup

The Windows PC copy was stopped as above; no copy is left on port 9859, and no fixture, session or run was created. My CDP helper
`_scratch/quota-read.cjs` was removed.

## Evidence run — 2026-12-14 (resume after James's decision on check 4)

Resume of this item on 14 and 15 December (worktree HEAD `6c98c00eb`, the round 5 work with the base branch `800845386` merged in;
no code change this time). James decided on 14 December that check 4's step needing a genuine usage limit partway through a queue
turn is not completed, won't complete (decision at the top of this file). No dev app was started: the only open step is the one James
closed, and checks 1, 2, 3, 5, 6 and 7 carry their passes and were not rerun.

- **Check 4:** marked closed, not passed, under the check. Its other parts stand: the start-time wait and two-hour move passed live on
  10 December; LT-1287's repair (verifier rounds 1 to 5) is unit-tested and was seen live against a scripted stand-in limit.
- **LT-1287:** its index row lives only in the root checkout's register (the branch's copy has no rows LT-1277 to LT-1289), so its
  status was changed there in place to closed by James's decision, stating the repair is unit-tested, lands with this job and was never
  seen against a genuine mid-turn limit. LT-1277, 1278, 1282, 1286 and 1289 are untouched and stay open.
- **Gates on the merged code (15 December):** focused tests for the changed tracker, usage-wait, history, route-usage, limit-handler and
  automation files, 8 files and 239 tests passed. `npm run checks`: typecheck, typecheck:spec, lint, ui-hints, build:main and
  build:renderer passed; check:ts-max-loc failed only on `src/main/browser-gateway/browser-existing-tab-operations.ts` (707 lines) and
  `browser-extension-command-store.ts` (704 lines), which this branch does not touch and which are already over 700 lines on the base
  branch. Full `npm run test:quiet`: 4,296 files, 57,748 tests passed on the Windows PC (exit 0). Two earlier full attempts did not
  finish: one hit my 10-minute command limit while the PC was busy, the other stopped (exit 69) after the PC connection dropped and
  the test Mac had no free slot; this Mac's test runs are switched off, so neither fell back here.
- `npm run register:archive -- --apply` from the worktree: nothing to move.
- The parked repair plan `capability-5c6715dc-ffae-4d2e-955a-c7e410b50b1d_plan.md` (waiting for a genuine limit) is overtaken by James's
  decision; it was left as it is for its owner to close.

## Evidence run — 2026-12-15 (resume after the park for a genuine limit)

James resumed this item after it was parked waiting for a test computer whose provider account genuinely runs out of usage
partway through a queue turn. That wait is the step James closed as won't complete on 14 December (decision at the top), so it is
not a reason to stay parked, and no repair was started for it. The repair plan `capability-5c6715dc-ffae-4d2e-955a-c7e410b50b1d_plan.md`
is still left for its owner to close. No dev app was started: no check is open. Checks 1, 2, 3, 5, 6 and 7 keep their passes and check 4
stays closed, not passed.

Worktree HEAD `4ebeb2c79` (tree `30171af2d…`), the round 5 work with base branch `616c856f6` merged in; no code change this time.
Gates on that tree, 15 December:

- Focused tests for the 15 spec files this branch changes against `main`: 15 files, 489 tests passed (exit 0, Windows PC).
- `npm run checks`: typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main and build:renderer all passed
  (exit 0, Windows PC). The 14 December size failure on two browser-gateway files no longer happens on the merged base.
- Full `npm run test:quiet`: 4,299 files, 57,807 tests passed (exit 0, Windows PC). A first attempt ran past my 10-minute command
  limit while the test computers were busy and was stopped; the second ran to the end in the background and was waited for.
- `npm run register:archive -- --apply`: nothing to move, no file changed.

## Evidence run — 2026-12-15 (verifier round 1: a turn that ends during an account move)

The independent verifier failed the 15 December resume with two findings.

**Finding 1 (fixed).** A reviewer whose two reminders were spent could have its third turn interrupted by the usage-overage stop
while Harness tried to move it to another account. The interrupted turn went idle first, so the tracker settled it as an ordinary
turn; when the move then failed and Harness held the session on the limit, that park arrived after the turn had settled and was
dropped. The item flow then stopped the reviewer and counted an errored round instead of waiting for usage. Root cause: the
tracker judged a turn at its idle even while an account move for the session was still under way. The real limit handler registers
the move synchronously, before the interrupted turn reports idle (`maybeParkOnUsageLimit` → `startAccountFailover`), so the move
is visible at that idle.

Fix, in `src/main/plan-queue/plan-queue-instance-tracker.ts`: when a turn ends while `accountMoveSettled(instanceId)` reports a
move under way, the tracker waits for it, as `settleTurnEndedOnLimit` in `automation-runner-reconcile.ts` does for automations.
A failed move that holds the session settles the turn as a provider limit (from the park event, or from the held session when the
move settles); a failed move that holds nothing, or a move that throws, judges the turn as before; a move that sent the turn on
leaves the tracker watching the resent turn, which settles only on its own end. The tracker reads the limit handler's shared
instance by default (the coordinator file is at its size ceiling), and tests inject a stand-in. Every other path is unchanged.

Five new tracker tests cover a failed move with a late park, a failed move that left the session held with no park event, a
failed or throwing move with no hold, a move that sent the turn on, and a second idle during the move. Run against the previous
tracker code, three of them fail (the late park was reported as `turn-complete`, and the sent-on turn settled at the first idle);
with the fix all 39 tracker tests pass.

**Finding 2 (environment, not code).** The verifier could not fetch the Windows test computer's result receipt because its SSH
key is refused there (`Permission denied (publickey)`), and Harness refused the Windows worker route for a Linear-scoped session.
Nothing in this job changes that. Recorded as a follow-up.

Worktree HEAD `791e59301` plus the uncommitted tracker change. No dev app was started: every check in this document is already
settled, and the account-move case needs a genuine mid-turn limit, which is the step James closed as won't complete. Gates, 15 December:

- Baseline before editing: tracker, usage-wait flow tests: 2 files, 60 tests passed (exit 0, test Mac).
- `npm run checks`: typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer all passed
  (exit 0, test Mac).
- Full `npm run test:quiet` (exit 1, test Mac; the Windows PC could not be reached): 57,820 of 57,827 tests passed. The 7 failures:
  three are the test-Mac-only failures the verifier reproduced on the untouched base (Tailscale address fixture in
  `dev-app.spec.ts`, invalid worker program fixture in `remote-run-winworker.spec.ts`, Codex home-folder fixture in
  `codex-linear-servers.spec.ts`); four are 5-second timeouts in `plan-queue-capability-service.spec.ts` while the test Mac was
  busy. A first full run ran past my 10-minute command limit and was stopped; the second ran in the background and was waited for.
- Rerun of `plan-queue-capability-service.spec.ts`, `plan-queue-coordinator.spec.ts` and all 15 spec files this branch changes:
  17 files, 664 tests passed (exit 0, test Mac).
- `npm run register:archive -- --apply`: nothing moved, no file changed (exit 0).

## Evidence run — 2026-12-15 (verifier round 2: a failed resend and a slow hold)

The independent verifier failed the round 1 work with two code findings and one environment finding, then the item was parked for
the environment one. James resumed it. Worktree HEAD `a5faee9c7` (round 1 work with base `8589ba4de` merged) plus the changes below.
No dev app was started: every check in this document is already settled, and both code paths need a genuine account move or
mid-turn limit, which is the step James closed as won't complete.

**Finding 1 (fixed).** When Harness moved a session to another account and resending the interrupted message failed, the queue
kept waiting for a turn that would never run. `InstanceManager` emits `instance:account-resend-failed` for that case
(`instance-manager.ts`, `reportResendFailure`), and `AutomationRunner` fails its run on it, but the Plan Queue tracker did not
listen for it. Fix in `src/main/plan-queue/plan-queue-instance-tracker.ts`: the tracker registers that event and settles an
unfinished turn as `failed` with the same reason automations use (`ACCOUNT_RESEND_FAILED`), so a worker is parked `worker-error`
and a reviewer's round is counted as errored, as for any failed session. A turn that has already settled, or a session the queue does
not track, is left alone. Three new tracker tests: a failed resend after the move sent the turn on, a failed resend reported before
the move settles (one outcome only), and an ignored resend failure for a settled or untracked session.

**Finding 2 (fixed).** A worker that hit a limit mid-turn was shown "Next try at" now plus the wait, but the wait itself began only
after the hold finished stopping the worker and saving its files, so a slow save pushed the real try past the time shown (and past a
reset sooner than the usual wait). Fix in `src/main/plan-queue/plan-queue-usage-wait.ts`: `start` now takes the moment the wait was
decided, and `holdAfterLimit` and `holdOrMove` pass the same moment they used for the note, so the try is the time shown. The
at-start path (`holdOrMove`) had the same pattern and is fixed the same way. New flow test: a worker whose stop and save take two
minutes, with a reset three minutes away, shows the reset time and may start again exactly then.

All three new tests were run against the previous code (source changes set aside as a patch, tests kept) and all three failed
(exit 1: two tracker outcomes empty, and the flow item still waiting at the reset); with the fix they pass.

**Finding 3 (environment, still open).** The Windows PC's test route still refuses this Mac's key: one SSH attempt to the
configured `harness-checks` host on 15 December answered `Permission denied (publickey)` (exit 255), so the PC is up and refusing
this key, not unreachable. A likely cause for the repair to confirm: base commit `0d3640cda` ("Test runs no longer rewrite the
computer's real list of allowed logins", 15 December 05:54) stops test runs on the PC rewriting the test account's allowed-login
list, which would explain a key that was accepted on 14 and 15 December and is now refused; the fix does not put the key back.
Repair `capability-18c1ca1c-5747-4357-a4fc-a30975c85997_plan.md` owns this and was not touched. With the base change giving a whole
suite at least 3 test workers (`8589ba4de`), the full suite now finishes on the test Mac.

Gates, 15 December:

- Focused, before the final one-line tidy: tracker, usage-wait flow, usage-wait and timings specs, 4 files, 105 tests passed (exit 0,
  test Mac). After it: the same 4 plus `remote-run.linux.spec.ts`, 5 files, 136 tests passed (exit 0, test Mac).
- `npm run checks` on the final code: typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main and
  build:renderer all passed (exit 0, test Mac).
- Full `npm run test:quiet` (exit 1, test Mac, 40 min 49 s): 57,832 of 57,834 tests passed. The 2 failures are both in
  `scripts/remote-checks/remote-run.linux.spec.ts` ("leaves worker sizing to the test runner" for argv and related runs), which this
  branch does not touch: a whole-suite run sets `AIO_TEST_MIN_FORKS=3` (`remote-run.sh`, from base commit `8589ba4de`) and the spec's
  `startRun` copies the whole environment into the small runs it starts, so they report a minimum of 3 instead of unset. The same file
  passes when run on its own (above). Recorded as a follow-up. This full run was sent before the one-line tidy in the tracker (a
  redundant flag reset removed); the focused run and `npm run checks` above cover the final code.
- `npm run register:archive -- --apply`: nothing moved, no file changed (exit 0).

## Evidence run — 2026-12-15 (verifier round 3: a park after the turn ends, and a fixing note)

The independent verifier failed the round 2 work with two code findings and one test finding. Worktree HEAD `bdeea4817` (round 2
work) plus the changes below. No dev app was started: every check in this document is already settled, and both code paths need a
genuine mid-turn usage limit, the step James closed as won't complete. Each fix has a test that fails on the code before it.

**Finding 1 (fixed).** The adapter's completion path publishes the turn's `complete` event, and sets the session idle, before, in
the same task, it hands a usage limit read from that turn's own data (a structured quota such as Claude's plan 429, or live usage
telemetry) to Harness's limit handling (`instance-communication.ts`, `emitProviderRuntimeEvent(toProviderCompleteEvent(...))`, then
`onProviderLimitTurn`). The text is ordinary, so the tracker settled the turn as finished at once and then dropped the park event.
Fix in `src/main/plan-queue/plan-queue-instance-tracker.ts`: a turn's end is judged a tick later (`decideTurnEnd`, a microtask),
after that limit handling has run in the same task, so a park makes it a usage wait and an account move started there decides it
as before. Background-work blocking is unchanged and still checked at once. Tracker tests whose events stand for separate moments
now let that tick pass between them; two new tests cover a park, and an account move, started straight after the turn reports its
end. Against the old tracker code exactly those two failed (2 of 44, exit 1); with the fix all 44 pass.

**Finding 2 (fixed).** A worker fixing failed checks carries the note "Harness checks did not pass; the worker is fixing them." When
it ran out of usage, the hold kept that note (`holdItem` kept any note that was not an earlier hold's), so the Queue page could not
read the usage wait or its next try (`usageHoldOf`). Fix in `src/main/plan-queue/plan-queue-run-hold.ts`: only James's Pause keeps
such a note; a hold the queue makes (usage, an account, the never-use list, a ticket) writes its reason over any note. The worker's
fix instruction is unaffected: it comes from the failed verdict, read before the note changes. New tests: the low-level hold keeps
the note through a Pause and replaces it for a usage wait, and a fixing worker stopped at a limit shows the wait with its next try.
Against the old hold code both failed (2 of 73, exit 1); with the fix they pass.

**Finding 3 (fixed).** `remote-run.linux.spec.ts` `startRun` copied the whole environment into the small runs it starts, so inside
a whole-suite run (which sets `AIO_TEST_MIN_FORKS=3`, base commit `8589ba4de`) the argv and related runs reported a minimum of 3.
The base commit's whole-suite minimum is kept; `startRun` now leaves out the worker sizing settings (`AIO_TEST_MIN_FORKS`,
`AIO_TEST_MAX_FORKS`) it inherits, as it already pins the slot count. On this Mac, with `AIO_TEST_MIN_FORKS=3` set, the three
worker-sizing tests: old code 2 failed (argv and related, the verifier's two), exit 1; fixed code 3 passed, exit 0. No test
processes were left running (`pgrep` found none).

Gates, 15 December (resumed after the usage pause; worktree HEAD `96ee4ca0c`, which holds all three fixes, tree clean):

- Rechecked finding 1 against the real completion path: `instance-communication.ts` emits `complete` (line 1877), sets the
  session idle (1920) and calls `onProviderLimitTurn` (1928) with no `await` between them, and `maybePark` is synchronous, so the
  tracker's one-tick wait sees the park. Finding 2: the only `holdItem` caller is `PlanQueueItemFlow.holdUnlocked`, whose
  default reason is `'Paused'`; the fixing note is still the pending instruction's fallback, read before the note changes.
- `npm run test:quiet --` tracker, run-hold, usage-wait-flow, usage-wait and limit-handler specs: 5 files, 219 passed, exit 0.
- `npm run checks`: all seven (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main, build:renderer) passed, exit 0.
- `npm run test:quiet` (whole suite, 3 workers, test Mac): first attempt exit 69, not run to the end; this Mac's Tailscale was
  switched off mid-run (`BackendState Stopped`, `WantRunning false`), so neither test computer could be reached. It came back
  on its own at 09:12Z. Second attempt: 1 of 57,887 failed, exit 1: a 60-second timeout in
  `src/main/storage/attachment-generation.spec.ts` (not touched by this branch) while the test Mac's load average was about 14.
  The two `remote-run.linux.spec.ts` tests the verifier named passed inside this whole-suite run.
- Rerun of `attachment-generation.spec.ts` and `remote-run.linux.spec.ts` alone: 2 files, 68 passed, exit 0.


## Evidence run — 2026-12-15 (verifier round 4: a review moved to a provider with no usage, and a test that waited for nothing)

The independent verifier failed the round 3 work with one code finding and one test finding. Worktree HEAD `96ee4ca0c` plus the
changes below. No dev app was started, for the same reason as round 3: every check is settled, and the code path needs a genuine
usage limit partway through a turn, the step James closed as won't complete. Each fix has a test that fails without it.

**Finding 1 (fixed).** When a reviewer's limits had gone on for two hours, `applyUsageMove` moved the check by asking the reviewer
selector for another provider and saving the one that ran out in `usageMove.avoidCheckers`. The selector prefers a reviewer with
usage but falls back to one without, so with Claude and Codex both out the check "moved" to Codex (its start was then refused)
and Claude stayed ruled out for good: once Claude alone had usage again, the review still went to Codex. Fix in
`src/main/plan-queue/plan-queue-usage-move.ts`: `moveCheck` now checks the chosen reviewer's usage (`reviewerHasUsage`, the same
question `chooseUsageMove` already asked of a moved worker's reviewer, now shared) and moves nothing, saving nothing, when it has
none; the job keeps waiting on its own provider. This covers a reviewer stopped partway through a turn and one refused at its
start, which share `moveCheck`. Two existing tests had expected a move to a reviewer with no usage (that is the defect); they now
give the new reviewer usage. New tests: a reviewer stopped at a limit for two hours with no other reviewer usable is not moved,
keeps waiting, and the next reviewer choice does not rule out the provider that ran out; and the same through the real checker
start. With the usage check disabled, exactly those two failed (2 of 30, exit 1); with it, all pass.

**Finding 2 (fixed).** `plan-queue-ticket-ask-open.spec.ts` "a usage wait ending starts nothing" cast `usageWaits.start` to its old
four-argument shape, so its `1` landed in the new `now` argument and the wait was already over when it began. The test now types
the call from the real class (`Pick<PlanQueueUsageWaits, 'start' | 'isWaiting'>`), so a later change to `start` fails to compile,
passes the time and a 300 ms wait, asserts the wait is active straight after it starts, and only then lets it end.

Gates, 15 December (worktree HEAD `96ee4ca0c` plus the three changed files; no commits made):

- `npm run test:quiet --` usage-wait-flow, usage-move and ticket-ask-open specs: 3 files, 63 passed, exit 0 (test Mac). After
  widening the ticket test's wait: ticket-ask-open alone, 15 passed, exit 0.
- `npm run checks`: all seven (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main, build:renderer) passed, exit 0.
- `npm run test:quiet` (whole suite, test Mac): 4,300 files, 57,873 passed, exit 0. A first attempt was cut off by this session's
  10-minute command limit, not by a failure; the second ran in the background and was waited out to its end.
- `npx eslint` on the three changed files: no issues, exit 0.

## Evidence run — 2026-12-16 (resume after a usage wait)

Resume of this item after it waited for usage on its provider. Worktree HEAD `497d42e94` (tree `0dd0ee427…`): the round 4 work
(`reviewerHasUsage` in `plan-queue-usage-move.ts`, the typed wait in `plan-queue-ticket-ask-open.spec.ts`, both confirmed present)
with base branch `b642cc95c` merged in. No code change this time and no dev app started: every check is settled (checks 1, 2, 3, 5,
6 and 7 pass; check 4 is closed, not passed, by James's 14 December decision), so there was nothing to drive. All 20 direct base
changes listed for this job are ancestors of HEAD (`git merge-base --is-ancestor` on each); none was undone.

- `npm run checks`: typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main and build:renderer all passed
  (exit 0, Windows PC, 5 min 25 s).
- Full `npm run test:quiet` (Windows PC, 15 min 37 s): 57,906 of 57,907 passed, exit 1. The one failure is
  `scripts/__tests__/livetest-register-archive.spec.ts` › "keeps every archived entry as a register heading made only of link stubs
  to its own archive detail": 15 problems, all in LT-1037's register stub section, where a `### Findings, 14 December 2026 (read-only
  probes of agy…)` subsection was added below the archived entry's stub link. The same check, run as a script against `main`'s
  register and archive (`b642cc95c`), returns the identical 15 problems; the text arrived on the base branch in `7d4249334`
  (another live-check job's landing, 15 December). This branch does not touch LT-1037, so it is not this job's defect; listed as a
  follow-up.
- `npm run register:archive -- --apply`: nothing to move, no file changed (exit 0).

## Evidence run — 2026-12-16 (base merge with a clash in the generated architecture file)

The coordinator merged `main` (`7ae273e89`) into this branch (HEAD `497d42e94`); the only clash was
`docs/generated/architecture-inventory.json`, in the list of long files (both sides had changed line counts). Resolved with the
repository's generator, not by hand: `npm run generate:architecture` (exit 0), then `npm run verify:architecture` (exit 0,
"Architecture inventory verified"), then `git add`. The merge brings in admin actions, Copilot titles, embeddings and iOS
readiness; none touches Plan Queue code, so no check needed a new live run and no dev app was started. All 20 direct base
changes listed for this job are ancestors of HEAD or of the merged `main` (`git merge-base --is-ancestor`); none was undone. The
branch's one difference from `main` in `scripts/remote-checks/remote-run.linux.spec.ts` is this job's round 4 change (clearing
both test-worker sizing variables for nested runs); `0d3640cda`'s "test worker minimum" lines are intact.

- `npm run checks`: all seven passed (exit 0, Windows PC, 4 min 34 s).
- Full `npm run test:quiet` (Windows PC, 15 min 20 s): 57,951 of 57,952 passed, exit 1. The one failure is the same
  `scripts/__tests__/livetest-register-archive.spec.ts` LT-1037 stub problem recorded in the 16 December resume section above; the register,
  its archive and that test are byte-identical to `main` (`git diff main` is empty for all three), so it is the base branch's.
  A first attempt at this run was cut off by this session's 10-minute command limit and was rerun in full.
- `npm run register:archive -- --apply`: nothing to move, register size unchanged (exit 0).

## Evidence run — 2026-12-16 (recheck after the merge was sent back)

Resume after the coordinator reported that merging `main` before verification clashed in
`docs/generated/architecture-inventory.json`. That clash is already resolved on the branch: HEAD `241ea7d72` is the checkpoint
that merges `main` `7ae273e89`, the file has no conflict markers, and `main` and `origin/main` (fetched) are both `7ae273e89`,
0 commits ahead of HEAD; `git merge-tree --write-tree HEAD main` merges cleanly. No code change and no dev app started: every
check is already settled (see Status). All 20 direct base changes listed for this job are ancestors of HEAD.

- `npm run verify:architecture`: exit 0, "Architecture inventory verified".
- `npm run checks`: all seven passed (exit 0, Windows PC, 1 min 51 s).
- Full `npm run test:quiet` (Windows PC, 9 min 55 s): 57,951 of 57,952 passed, exit 1. The one failure is the same
  `scripts/__tests__/livetest-register-archive.spec.ts` LT-1037 stub problem recorded above; the register, its archive and that
  test have no difference from `main` (`git diff --stat main` empty), so it is the base branch's.
- `npm run register:archive -- --apply`: nothing to move, register size unchanged (exit 0).

## Evidence run — 2026-12-16 (verifier pass: a reviewer's accounts, and a limit straight after a start)

A new independent verification round failed the work with two code findings. Worktree HEAD `e5534ea97` (the merge of `main` on
top of checkpoint `5d5f09454`, which holds the fixes; no further code change this session). No dev app was started: every check is
settled, and both paths need a genuine usage limit, the step James closed as won't complete. All 20 direct base changes listed
for this job are ancestors of HEAD (`git merge-base --is-ancestor` on each); none was undone.

**Finding 1 (fixed).** `reviewerHasUsage` in `plan-queue-usage-move.ts` asked about the reviewer's provider and model only, so a
review kept to an account that was out of usage looked usable when another account of that provider had usage. The review was
then moved there (`avoidCheckers` saved) and its start refused. It now passes the reviewer's `accountProfileIds` and
`copilotProfileId`, the same ones `spawnQueueChecker` launches the session with and `planQueueRouteUsage` applies. Test: "does not
move a check to a reviewer whose allowed accounts are all out of usage" (nothing moved and the job keeps waiting; kept to an
account with usage, the same review does take it over).

**Finding 2 (fixed).** A session that started after a wait at starts closed that wait, and a limit it hit straight away dated its
two hours from the limit, not from the first refused start, so a worker refused at minutes 0, 60 and 110 that started at 119 and
hit the limit at 121 waited again instead of moving. `takeUsageHold` and `limitStretchStart` now count this role's closed
stretches of waiting at starts on the same provider since it last got through (a saved turn, a move, or James's Pause or Resume),
read through a new `PlanQueueHistoryStore.usageStretches`; `clear` now writes `usage-wait-cleared` for an open wait at starts too,
so James's Pause starts the count again. Tests: the verifier's scenario moves the worker to Codex; after a Pause and Resume the
same limit does not move it; a wait that ended in a saved turn does not count; and `usageStretches` lists stretches with their
ends and sources.

Gates, 16 December:

- With `plan-queue-usage-move.ts` and `plan-queue-usage-wait.ts` set back to their pre-fix text, the new tests fail (3 of 34,
  exit 1: worker not moved, no `usage-wait-cleared`, review moved to the spent account); restored, they pass.
- `npm run test:quiet --` usage-wait-flow, usage-wait, history-store, run-hold, route-usage, instance-tracker and timings specs:
  7 files, 205 passed, exit 0 (Windows PC).
- `npm run checks`: all seven (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main, build:renderer) passed, exit 0
  (Windows PC, 3 min 50 s).
- Full `npm run test:quiet` (Windows PC, 15 min 13 s): 58,036 of 58,037 passed, exit 1. The one failure,
  `plan-queue-recheck-readiness.spec.ts` "readiness investigation without answering accepts the item control…", was an `ENOENT`
  while the shared test helper copied a temporary template repository (`/tmp/plan-queue-coord-…/.git/objects`); this branch does
  not touch that spec or its helpers. Rerun alone: 30 of 30 passed, exit 0. The LT-1037 register test that failed before now
  passes. A first full run was cut off by this session's 10-minute command limit and was rerun in the background to its end.
- `npm run register:archive -- --apply`: nothing to move, register size unchanged (exit 0).

## Evidence run — 2026-12-16 (verifier round 2: a limit error, a day's wait, and Pause after a start)

The second independent verification round failed the work with three code findings. Worktree HEAD `c89b156e1`; all 20 direct
base changes listed for this job are ancestors of HEAD (`git merge-base --is-ancestor` on each), none was undone. No dev app was
started: every check is already settled, and all three paths need a genuine usage limit, the step James closed as won't complete.

**Finding 1 (fixed).** `instance-adapter-error-handler.ts` publishes a turn's error before, in the same task, it parks the session
(`tryParkOnProviderLimit`) or starts moving it to another account. The tracker failed the turn on the error, so the park that
followed was ignored and the job was set aside as a worker error. Now an error that may be a usage limit
(`mayBeUsageLimitError`, moved from `automation-runner-reconcile.ts` to `cli/final-output-provider-limit.ts` so both the
automation runner and the queue use it) is decided a tick later, as the automation runner already does: a park (its event, or the
session held by then) is a provider limit; a move decides it (sent on: the new turn is watched; failed: a provider limit); an error
nothing took charge of fails with its own message, also when the session's `error` status arrives first. Ordinary errors still
fail at once. Tests in `plan-queue-instance-tracker.spec.ts`: "a turn that fails on an error that may be a usage limit" (4 tests).

**Finding 2 (fixed).** `takeUsageHold` used the combined waiting (mid-turn limits plus waits at starts) to date the two-hour
move but only the mid-turn limits for the one-day park. It now parks once this role's combined waiting on this provider since it
last stopped counting (including old holds without a source) has gone on for a day without a break. Test: "parks a worker whose
waiting at starts and the limit straight after it have gone on for a day".

**Finding 3 (fixed).** `clear()` (Pause and Resume) wrote `usage-wait-cleared` only for an open wait at starts or a mid-turn limit,
so a wait at starts already closed by a session that started kept counting after Pause. It now writes it for any wait at starts
since the last move or clear, open or closed. Test: "counts afresh after James pauses a worker that has started". Five test
stand-ins for the job history gained the `usageStretches` method that `clear()` now reads.

Gates, 16 December:

- With `plan-queue-instance-tracker.ts` and `plan-queue-usage-wait.ts` set back to their HEAD text, the new tests fail (5 of 84,
  exit 1: `failed` instead of `provider-limit` three times, no park after a day, the job moved after Pause); restored, they pass.
- `npm run test:quiet --` instance-tracker, usage-wait-flow and usage-wait specs: 3 files, 105 passed, exit 0 (Windows PC).
- `npm run checks`: all seven passed, exit 0 (Windows PC, 3 min 57 s). After the stand-in edits, `typecheck:spec` and `lint`
  again: passed, exit 0.
- Full `npm run test:quiet`: a first run found 12 failures, all `this.host.history.usageStretches is not a function` in Pause
  paths of five specs whose history stand-ins lacked the method; fixed, those seven related specs passed (220 tests, exit 0).
  Rerun in full (Windows PC, 18 min 4 s): 4,305 files, 58,033 tests passed, exit 0.
- `npm run register:archive -- --apply`: nothing to move, register size unchanged, exit 0.


## Evidence run — 2026-12-16 (queue worker eed927: no open check, repair already on the base branch)

Fresh worktree `queue/2026-09-18-plan-queue-eed927` at `9a431e37a`, which is the base branch tip with a clean tree. Every check in
this document is settled (checks 1, 2, 3, 5, 6 and 7 pass; check 4 is closed, not passed, by James's 14 December decision, and the
register row for LT-1287 reads CLOSED 14 December 2026 BY DECISION), so no check was run and no dev app was started. Check 4 carries a
Failed line whose defect is closed, so it was not rerun.

- The round 1 to 5 repairs of the earlier branch are already in this base: `reviewerHasUsage` (`plan-queue-usage-move.ts`),
  `usageStretches` (`plan-queue-history-store.ts`, `plan-queue-usage-wait.ts`) and `mayBeUsageLimitError` are all present in the worktree.
- `npm run test:quiet --` instance-tracker, usage-wait-flow, usage-wait and usage-move specs: 4 files, 123 tests passed, exit 0
  (Windows PC, 47 s).
- `npm run register:archive -- --apply`: nothing to move, register size unchanged (exit 0).
- No source file was changed, no defect was reproduced, and nothing was added to the remediation register.


> Plan Queue parked work: `queue/2026-09-18-plan-queue-bae448` — 31 commit(s), reason: round-limit.
