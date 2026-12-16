# Plan Queue must not undo James's own changes

## Status

Done 18 Nov 2026. Steps 1-3 landed directly on main in `90c7dda64` ("October updates 3"); independent review PASS;
`npm run checks` and the tests green; the dev-app live check in "Done when" passed on the test Mac (stopped, approved
and landed; Resume re-ran it and a real Claude worker kept the change). Core: `src/main/plan-queue/plan-queue-direct-changes.ts`.
Evidence: [history](2026-11-16-queue-must-not-undo-james-changes_history_completed.md).

Decisions (they replace the step text where it differs):
1. Undo = removes lines a change added and puts back lines it removed; a change that only deleted lines counts when
   3 come back. Changes that only added lines are not checked (29 of 140 landings flagged, all ordinary edits).
2. James answers with the card's buttons: Resume keeps the change; Merge without checks takes the job's version and
   approves those exact lines (event record, no migration), landing a passed job as a normal checked landing.
   Every session is refused.
3. Phone: built by another session (17 Nov): "Keep that change" / "Take the job's version" call the same caller-less
   controls as the page, plus a push when a job parks for this reason.
4. Step 3 notes: step jobs only, after landing; the commit must be on main, newer than the plan and touch the job's
   files, and the sentence must be in the plan.
5. Synthetic git fixtures plus the recorded sweep instead of real-history fixtures.
6. Set aside gets the rule in its brief, not a per-job list; the conflict prompt has the rule (the list was in the
   worker's first prompt); ticket prompts get neither (no plan text), and landing still guards tickets.

## What happened

The strip has gone back and forth five times since 6 Nov:

| When | Commit | Who | Strip after |
|---|---|---|---|
| 6 Nov | `9f7be3041` | Phase E job, merged by hand (no Plan Queue line) | names, worst figure only |
| 7-8 Nov | `e6fc6f10e`, `74a28901e` | James | codes, one figure per account |
| 14 Nov | `93fc13907` | Phase 3 Step 7 job, landed by Plan Queue | names |
| 15 Nov | `234b7e405` | James | codes, one figure per account ("CL 45%·11%·4%") |
| 16 Nov 13:10 | `f9dee745c` | Phase E Step 4 job, landed by Plan Queue | names, worst figure only |

The 16 Nov case in detail:

- The Phase E Step 4 body still said "short names plus the worst percentage". Only the plan's Status line mentioned
  James's 15 Nov decision.
- The job merged `main` at `8bfbc079a` (15 Nov 23:25) and resolved the conflict by keeping James's per-account
  figures but swapping his codes for names (history line 431). The codes were lost here, in conflict resolution.
- Verifier round 3 then judged against the Step 4 body and reported "the strip still showed one figure per account" as
  a defect. The worker "Reversed the 15 Nov choice" (its words, `2026-10-20-oct2-phaseE-calm-screen_history.md`,
  "Step 4 round 3", `a9075cac6`) and the job landed.

Also found by running step 2's rule over every landing since 5 Nov (128): `690819486` (Phase 3 Step 10, 16 Nov 05:28)
put back the rule that hides the Control Center side menu on Settings (`showControlNav`), which `2924bfbab`
("October updates", 10 Nov) had removed. James confirmed on 17 Nov that the removal was deliberate; reversed the same
day. Chain: a live tester reported "two navigation columns" on Settings against Phase 3 check 14's old wording "for
James's decision", and the Step 10 job then followed Step 10a's unchanged body, deleting James's test "shows the shell
navigation on Settings, including a stored collapsed menu" on the way.

Root causes:

1. A worker resolving a merge conflict between the plan and a newer direct change on `main` follows the plan (the
   15 Nov merge). A plan step's body is also the only thing the verifier treats as the requirement. A newer direct decision on `main` has
   no standing, so the verifier reports it as a gap and the worker obeys.
2. Nothing at landing notices that a job is putting back lines James removed after the plan was written.
3. Workers record such decisions in Status only. The step body, which the verifier reads, keeps the old instruction.
4. `docs/screen-and-wording-guide.md` said codes go behind Details with no exception, so any renderer review could
   flag "CL" again (exception added 16 Nov).

## Step 1. Tell every agent which direct changes it must keep

The coordinator computes the list and passes it to agents; agents never guess it. It is rebuilt from current `main`
every time a prompt is built and again at landing, because direct changes land while a job runs (`234b7e405` landed
five days into the 16 Nov job and reached it through a merge).

- **The list ("direct changes"):** commits on `main` after the plan's reference date that lack the "Landed by Plan
  Queue" line and touch a relevant file: for prompts, the files the branch has changed so far plus the files the step
  names; at landing, the files the job changes. Reference date: the date in the plan's file name (`2026-10-10-...`),
  else the file's creation time (plan files are untracked, so git has no per-step date). Each entry gives the commit,
  its date, its subject and the files. Every commit here is authored "James Lawrence", agent commits included, so the
  author proves nothing; the subject is what identifies it.
- **Prompts that get the list and the rule "keep these changes; if the plan text contradicts one, the plan text is
  stale":** worker, conflict, fix-round and resume prompts (`plan-queue-prompts.ts`), the step-up instruction
  (`buildStepUpInstruction`, `:306-317`) and the verifier prompt (`buildVerifierPrompt`). Fix-round and step-up must
  refuse a finding whose fix would undo a listed change.
- **Set aside agent** (`plan-queue-set-aside.ts`): its brief is built once per folder (`setAsideAgentBrief`, `:112`),
  so each job's list comes back in that job's `plan_queue_set_aside` result instead. Its merges go through Land
  anyway, which step 2 guards; the rule matters for its direct commits of outside fixes.
- **A structured place to say so:** a `stale_plan_text` list (`{ commit, step, sentence }`) on the verifier verdict
  (`reportVerdict`, `plan-queue-coordinator.ts:646-659`; verdict rules in `plan-queue-verdict-prompts.ts:8-14`) and on
  the worker report (`recordWorkerReport`): in the contract schema, in the agent-facing tool input schemas
  (`src/main/mcp/plan-queue-tools.ts:262` report-ready and `:302` report-verdict, which rejects unknown fields), and in
  the report instructions agents read: `reportReadyTask` and `reportFileTask` (`plan-queue-report-prompts.ts:20`,
  `:39`; the second is all a worker on another computer gets, read back through `remote/plan-queue-remote-turns.ts:216`) and
  the verdict tool's example call in `plan-queue-verdict-prompts.ts`. Entries in it are not findings
  and never fail a round.
- Ordinary interactive sessions are out of reach of these prompts. AGENTS.md gets one line: before undoing a recent
  direct change on `main` to match a plan, ask James.

Tests: `plan-queue-prompts.spec.ts` (list and rule present in each prompt, refusal in fix-round and step-up), a
spec where a direct commit lands mid-job and appears in the next prompt, assertions that both report instructions
and the verdict example name `stale_plan_text`, a
verdict-schema spec (a PASS with `stalePlanText` entries stays a PASS), and the Set aside instruction spec.

## Step 2. Landing guard: park a job that puts back a direct change

In `plan-queue-item-landing.ts`, before the squash commit, on every landing, Land anyway included:

- For each file the job changes, test it against each listed direct change: the job removes lines the change added
  and adds back lines the change removed. Park when both hold for at least 3 lines (or every line, when the change
  touched fewer than 3). Count distinct exact lines, skipping blank lines. Generated files, lockfiles and planning
  documents are skipped; test files are not.
- Measured on the real cases: the 16 Nov job trips against `234b7e405` (chip spec 27 removed / 18 put back) and
  against `e6fc6f10e` (strip source 20/4, strip spec 13/3, chip spec 10/15); the 14 Nov job trips against `e6fc6f10e`
  (chip spec 22/9, strip source 21/3).
- New park reason `undoes-direct-change` in `PlanQueueParkReasonSchema`
  (`packages/contracts/src/schemas/plan-queue.schemas.ts:44`), with the matched commits and files stored on the item.
- The question, worded neutrally because the author proves nothing: "This job would undo a change made directly on
  main on <date> (<commit subject>) in <screen or file>. Keep that change / Take the job's version."
- **Keep that change:** resume the job on its branch (its other work is kept) with a prompt that names the commit and
  tells the worker to restore that change; the guard runs again at the next landing.
- **Take the job's version:** James only, from the Plan Queue page or the phone (both send no caller). It saves an
  approval tied to the matched commits and, for each, the exact lines the job removes and puts back per file (not the
  branch head: the landing's own merge of a moved `main`, `plan-queue-item-landing.ts:305-317`, makes a new head almost
  every time). The guard lets a landing through when every match it finds is covered by the approval; a new match, or
  changed lines, parks again. A plain Land anyway never satisfies the guard, so the Set aside agent's
  Land anyway of older attempts is still checked.
- **Who may answer:** refuse this park reason for every caller in `authorizeLandAnyway`
  (`plan-queue-land-anyway-authority.ts`), the coordinator's Set aside branch (`plan-queue-coordinator.ts:597-604`)
  and `answerOnce` (`:494-498`). `answerOnce` also throws for parked items today (`:530`), so it must accept this park
  reason's question, from the page or phone only.
- Parts: schema and stored payload (store migration if persisted), the approval record, the answer path, the Plan
  Queue page card and its phone equivalent, and the three authority checks.

Tests:

- Landing specs with fixture repos rebuilt from the real history: the 16 Nov and 14 Nov jobs park, and each asserts
  which commits and files matched (as measured above).
- Controls that land: a job editing only its own lines; a job changing a direct change's lines without putting old ones
  back; a job touching lines from direct commits older than the plan.
- Approval specs: a matching approval lands, also after `main` moves between approval and landing; a new match or
  changed lines park again; a plain Land anyway parks.
- Authority specs: every non-page caller is refused on each of the three routes.
- Page and phone specs: the card shows the question and both buttons, and each sends the right answer.

## Step 3. Close the loop on the step text

- When a verdict or worker report carries `stale_plan_text` entries (step 1), the coordinator writes a one-line note
  under that step in the root plan ("Overridden by <commit>, <date>: <sentence>") so later jobs and verifiers read it.
- Step jobs (the plan stays open): write it after the job lands, beside `updatePlanIntegrationStatus`
  (`plan-queue-item-landing.ts:209-211`). Whole-document jobs close the plan at landing (`:152`), and the closed copies
  are built inside `buildAndPromote` (`:194`; `assertUnchangedSince` `:319-321`, `prepareClose` `:339-346`). So write
  the note once, idempotently, before `buildAndPromote`, through the existing `reviewed-document-transformed`
  mechanism (`plan-queue-history-store.ts:207-231`, as `appendParkedBranchNote` in `plan-queue-doc-close.ts:471-482`
  does). Writing later (for example beside `finishDocuments`, `:205-206`) misses the committed copy and fails the
  closure check. A plain write at any other time breaks the reviewed-document check
  (`plan-queue-verification.ts:150-156`, `plan-queue-document-review.ts:27-30`), and nothing is ever added to a
  `_completed` file.
- Specs: the note is added once, at the step, other steps are untouched, and a whole-document job still lands with the
  note in its committed `_completed` copy.

## Done when

- Step 1, 2 and 3 specs pass, including both real-case fixtures and the approval and authority specs.
- In a disposable dev app with a seeded queue (started with `dev-app.js`), a job that undoes a seeded direct commit
  parks with the neutral question, "Take the job's version" from the page lands it, and "Keep that change" re-runs it.
- `npm run checks` and `npm run test:quiet` pass.

## Not in scope

- Old queue worktrees from July to October (`.worktrees/queue/2026-07-19-livetest-failure-re-*`,
  `2026-10-11-oct-followups-*`, `2026-10-13-evidence-startup-de-*`) hold staged edits to the quota strip files from
  before the 15 Nov decision. Step 2 would catch them if they were ever landed; clearing them is the set-aside work's
  job.
