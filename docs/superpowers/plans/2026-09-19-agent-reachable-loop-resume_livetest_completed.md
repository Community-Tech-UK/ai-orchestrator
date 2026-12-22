# Agent-Reachable Loop Resume — Live Test

> **Found a defect while running these checks?** Record it in
> `docs/plans/livetest-remediation-register.md` as a new `LT-NNN` item (index row plus observed
> behaviour, root cause, required behaviour, and acceptance), and add a matching implementation
> status section to `docs/plans/2026-07-19-livetest-failure-remediation_plan_completed.md`. Per-check evidence
> stays in this file.
>
> Before continuing, read `docs/plans/livetest-campaign-runbook.md`.

Plan: none — this was a direct request ("we should have the ability to resume a loop"), implemented
without a plan document.

**Prerequisites:**

- Rebuild and restart the packaged Harness app from this checkout, and rebuild the CLI binary
  (`npm run build:main && npm run build:aio-mcp-dist`). The parent process registers
  `orchestrator_tools.loop.*`; the app that was running while this was implemented does not.
  Confirmed on 2026-09-19 against the then-running app:
  `aio-mcp loop failed: Unknown orchestrator-tools RPC method: orchestrator_tools.loop.list`.
- Run the checks from a Harness-spawned agent shell, so `$AIO_MCP`,
  `AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_SOCKET`, `AI_ORCHESTRATOR_INSTANCE_ID` and
  `AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_CAPABILITY` are injected. Do not print those values.
  The capability token is a separate, concurrent change by another session that landed in
  `orchestrator-tools-rpc-client.ts` on 2026-09-19; without it every `aio-mcp` socket command,
  not just `loop`, fails with "parent socket/instance id missing". If you see that message,
  the app predates the capability change — rebuild and restart it before judging these checks.
- The spawn-depth refusal (a session at `maxSpawnDepth` may run `loop list` but not `loop resume`)
  is covered by `src/main/mcp/orchestrator-tools-rpc-server.spec.ts` and is not repeated here;
  reproducing it live would need a nested session at the ceiling.

Already verified in-loop on 2026-09-19 and not repeated here: argv parsing and refusal messages
(`src/main/mcp/loop-cli.spec.ts`), RPC payload/result validation
(`src/main/mcp/orchestrator-tools-rpc-loop.spec.ts`), the resumable/`live`/checkpoint rules
(`src/main/orchestration/default-loop-cli-operations.spec.ts`), the shared resume sequence
(`src/main/orchestration/loop-resume.spec.ts`), and a full CLI → real Unix socket → RPC server →
coordinator round-trip that lists a parked loop and resumes it
(`src/main/mcp/loop-cli.integration.spec.ts`), the spawn-depth refusal
(`src/main/mcp/orchestrator-tools-rpc-server.spec.ts`), the renderer handler's no-checkpoint and
fail-closed-restore branches (`src/main/ipc/handlers/__tests__/loop-handlers.spec.ts`), and the
mobile thin client restoring a loop parked before a restart
(`src/main/event-bus/thin-client-command-executor.spec.ts`), and the durable provider-limit
auto-resume automation doing the same (`src/main/automations/automation-runner.spec.ts`).
The mobile and automation tests were each confirmed to fail with their fix reverted. `npx tsc --noEmit`, the spec typecheck,
`npm run lint`, `npm run lint:fast`, `npm run check:ts-max-loc`, `npm run build:main`,
`npm run build:renderer` and `npm run build:aio-mcp-dist` all pass, and every spec listed above is
green.

## Status

On main: yes (this landing commit)
As of 2026-12-22 (queue run, second pass). **All four checks pass.** Checks 1 and 4: 2026-09-24 (LT-642 fixed and
re-checked live). Check 2: 2026-12-22, a provider-limit park (seeded, throwaway loop) resumed from the command line while
the desktop Loop panel was watched: it showed `RUNNING`, and `loop list` no longer offered the loop while it ran
([section](#evidence-run--2026-12-22-check-2-desktop-loop-panel)). The original parked loop was closed as `cancelled`.
Check 3: 2026-12-22, real iPhone app in an iOS 27.3 simulator (James, 8 November 2026: simulator only), plus the
thin-client WebSocket `loop:resume` ([section](#evidence-run--2026-12-22-queue-run)). One unrelated cosmetic fault filed:
LT-1467. Nothing is waiting on James.
Earlier write-ups: [2026-09-24 loops batch](#evidence-run--2026-09-24-loops-batch),
[2026-09-24 verify-loops](#evidence-run--2026-09-24-verify-loops), [2026-10-04 batch D](#evidence-run--2026-10-04-batch-d),
[2026-11-14 queue run](#evidence-run--2026-11-14-queue-run), [2026-12-11 queue run](#evidence-run--2026-12-11-queue-run).

## Outstanding checks

### 1. `loop list` finds the real parked loop through the rebuilt app

> Passed (2026-09-24)

Why deferred: needs the rebuilt parent process — the RPC method does not exist in the app that was
running when this was written.

1. `$AIO_MCP loop list`

Expected: `loop-1789608176316-f9af53a7` is listed as `provider-limit (parked)`, with its workspace
`/Users/suas/work/orchestrat0r/ai-orchestrator`, the goal "Please work through all the livetests,
fix any issues you find.", the park reason "Parked on a recorded provider limit from loop-quota",
and the line `resume: aio-mcp loop resume loop-1789608176316-f9af53a7`. Exit code 0.

Evidence to record: the command output verbatim.

Note: no `loopProviderLimitResume` automation exists for this run (checked read-only against
`rlm.db`: zero rows in `automations` whose `action_json` mentions it). Nothing was going to resume
it on its own — which is why the manual route matters here. The automation path was fixed in the
same change for future parks, not to rescue this one.

State on 2026-09-19 (read-only from `loop-mode.db`): that run is `provider-limit` with
`ended_at` NULL, a 6,643-byte checkpoint exists, and its isolated worktree
`.worktrees/task-please-work-through-all-the-li-mu4ui30h` is still registered in
`git worktree list`. If any of those three have changed by the time this runs, pick another parked
loop from `$AIO_MCP loop list` and say which.

### 2. `loop resume` actually restarts that loop and it begins an iteration

> Passed (2026-12-22)

Why deferred: needs the rebuilt app, and starts real provider work that spends tokens.

1. `$AIO_MCP loop resume loop-1789608176316-f9af53a7`
2. Watch the loop in the app's Loop panel, and
   `~/Library/Application Support/harness/logs/app.log`.

Expected: the CLI prints `Resumed loop-1789608176316-f9af53a7 (re-hydrated from its stored
checkpoint): provider-limit -> running` and exits 0. The log carries
`Loop resumed via aio-mcp loop CLI` followed by the coordinator's `Loop resumed`. The Loop panel
shows the run as running, and an iteration starts in the existing worktree — not in the repository
root. `$AIO_MCP loop list` no longer lists it as resumable.

Evidence to record: CLI output, the two log lines, and the iteration's working directory.

### 3. Resuming a parked loop from the mobile client works after a restart

> Passed (2026-12-22)

Why deferred: needs the rebuilt app and a paired mobile client.

Background: `loop:resume` on the thin client previously called `coordinator.resumeLoop` only, which
returns false for any loop the coordinator no longer holds in memory — so a mobile resume of a loop
parked before a restart was a silent no-op. It now shares the renderer's restore-then-resume path.

1. With a loop parked and the app freshly restarted, resume it from the mobile client.

Expected: the loop starts running, the same as check 2. Before this change it would have appeared
to do nothing.

Evidence to record: the mobile UI state and the `Loop resumed` log line.

### 4. A terminal loop is refused with a non-zero exit code

> Passed (2026-09-24)

Why deferred: needs the rebuilt app.

1. Pick a terminal run from `$AIO_MCP loop list --all --limit 20` (for example a `cap-reached` or
   `cancelled` one).
2. `$AIO_MCP loop resume <that-id>; echo "exit=$?"`

Expected: `aio-mcp loop failed: Loop <id> is <status>, which is terminal. Only paused loops and
provider-limit loops parked with no end time can resume.` and `exit=1`. Nothing starts.

Evidence to record: the command output and the exit code.

---

## Evidence run — 2026-09-24 (loops batch)

Run against `$AIO_MCP` (`/Applications/Harness.app/Contents/Resources/aio-mcp-cli/aio-mcp`), which
per this doc's own design talks to the **packaged** app — i.e. James's real running Harness, not this
batch's disposable dev app. `AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_SOCKET` /
`AI_ORCHESTRATOR_INSTANCE_ID` / `AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_CAPABILITY` were present in this
agent's own environment (never printed).

### Check 1 — `loop list` finds the real parked loop · PASS

`$AIO_MCP loop list`, exit `0`:

```
loop-1789608176316-f9af53a7 | provider-limit (parked) | started 2026-09-17T01:22:58.949Z | 0 iteration(s)
  workspace: /Users/suas/work/orchestrat0r/ai-orchestrator
  goal: Please work through all the livetests, fix any issues you find.
  why: Parked on a recorded provider limit from loop-quota
  resume: aio-mcp loop resume loop-1789608176316-f9af53a7
```

Matches the check's expected id, workspace, goal, park reason and resume hint exactly.

### Check 2 — `loop resume` actually restarts that loop · NOT RUN (scope-safety decision)

`loop-1789608176316-f9af53a7`'s workspace is the **real** `ai-orchestrator` checkout, and this
campaign's hard rule is "never point a loop at the ai-orchestrator repo" / only run loops against a
disposable scratch repo under `/tmp/aio-lt-0924-loops-work/`. Actually resuming this loop would spend
real provider tokens and run a real, unsupervised agentic turn inside a live worktree of the
production repo (`.worktrees/task-please-work-through-all-the-li-mu4ui30h`) while other sessions may
be relying on it — indistinguishable in effect from this batch pointing a loop at that repo itself,
even though the loop was parked by someone else before this batch started. Judged out of scope for an
agent-run batch; not attempted. The mechanism itself already has in-loop coverage per this doc's own
prerequisites section (`loop-cli.integration.spec.ts`, a real socket→RPC→coordinator round trip that
resumes a parked loop) — this pass only adds the read-only `loop list` and the terminal-refusal check
below.

### Check 3 — mobile-client resume after a restart · assessed, not attempted

A synthetic mobile-gateway client *can* in principle be paired on loopback against a dev app (per the
`devapp-mobile-gateway-blocked-by-firewall` pattern from an earlier campaign: bind `'all'` +
loopback, pair a synthetic client, drive it over the gateway's own protocol). But this check
specifically needs **the packaged app**, because it is exactly the packaged app that holds the real
parked loop, has been "freshly restarted", and would need a synthetic mobile client paired against
*it* — a materially bigger and riskier step than the dev-app case the memory note describes: it means
minting a real mobile-gateway pairing against James's live profile, and then, to see anything happen,
actually resuming a real parked loop against a real repo (the same objection as check 2). Not cheap
or safe enough for this batch to attempt; recommend a dedicated pass with explicit authorisation if
mobile-resume coverage is wanted, using a disposable parked loop in a scratch repo rather than the
three real ones currently parked.

### Check 4 — a terminal loop is refused with a non-zero exit code · exit code PASSES, message text
FAILS (new defect LT-642)

Two different real terminal loops from `$AIO_MCP loop list --all --limit 20`:

```
$AIO_MCP loop resume loop-1789605860183-bf4aaa91   # cancelled
→ aio-mcp loop failed: Cannot restore non-paused loop checkpoint: cancelled
→ exit=1

$AIO_MCP loop resume loop-1788642269159-5d07a91f   # cap-reached
→ aio-mcp loop failed: Cannot restore non-paused loop checkpoint: cap-reached
→ exit=1
```

The **exit code (1) and the refusal itself are correct** — nothing started for either loop. But the
**message text does not match** what this check (and the codebase's own tests) specify: `Loop <id> is
<status>, which is terminal. Only paused loops and provider-limit loops parked with no end time can
resume.` Root cause and full write-up: **LT-642** below.

### Defects filed from this run

**LT-642 (P3) — resuming an old terminal loop (one no longer held live in memory) prints the wrong,
confusing refusal message, even though it still safely refuses.**

*Observed:* `$AIO_MCP loop resume <id>` for two different real terminal loops
(`cancelled`, `cap-reached`) — both from before this session, so neither was held live in the
packaged app's in-memory coordinator — printed `Cannot restore non-paused loop checkpoint: <status>`
instead of the documented/tested `Loop <id> is <status>, which is terminal. Only paused loops and
provider-limit loops parked with no end time can resume.` The exit code is still `1` and nothing
starts in either case — this is a message-quality defect, not a safety one.

*Root cause (verified by reading code, high confidence):* `resumeLoopRun`
(`src/main/orchestration/loop-resume.ts:50-93`) only reaches its own well-worded
`notResumableReason()` (`:95-108`, exactly the string this check expects) when the coordinator
already holds the loop's state **in memory** (`state` truthy after `coordinator.resumeLoop()` /
`getLoop()`). For any loop whose only remaining record is its on-disk checkpoint — which is the
normal case for a loop that finished before the current app session, i.e. after almost any restart —
the guard `if (!ok && !state)` at `:59` takes the checkpoint-restore branch instead and calls
`coordinator.restoreLoopFromCheckpoint(checkpoint)`, which throws the unrelated, unfriendlier
`` `Cannot restore non-paused loop checkpoint: ${state.status}` `` at
`src/main/orchestration/loop-coordinator.ts:1202-1203` for any checkpoint whose status isn't `paused`
or `provider-limit` — before `resumeLoopRun` ever gets a chance to build the nicer message. The
existing unit test for the terminal-refusal message
(`src/main/orchestration/default-loop-cli-operations.spec.ts:203-215`,
`'throws the refusal reason when the coordinator declines the resume'`) only covers the case where
the terminal state is *already live in memory* (`liveStates: [live]`, `checkpoints: {}`); there is no
test for a terminal loop reachable only via checkpoint, which is exactly the gap this live check
found and exactly why the doc's own expected text was never actually reachable for two real loops out
of the three checked.

*Required behavior:* resuming any terminal loop — whether its state is live in memory or only on
disk — prints the same clear `Loop <id> is <status>, which is terminal…` message and exits
non-zero.

*Acceptance:* `resumeLoopRun` (or `restoreLoopFromCheckpoint`) recognises a checkpoint whose own
`status` is terminal (anything other than `paused`/`provider-limit`-with-`endedAt: null`) and routes
it through `notResumableReason()`'s message before throwing, rather than surfacing
`restoreLoopFromCheckpoint`'s internal, implementation-facing error text. A regression test covering
a terminal loop reachable only via checkpoint (not live in the coordinator) should accompany the fix.

*Owning doc + check:* this doc, check 4.

### Cleanup

Both commands run this section were read/refusal-only (`loop list`, and two refused `loop resume`
attempts that started nothing). Nothing was created, resumed, or modified in James's real profile or
any repo.

## Evidence run — 2026-09-24 (verify-loops)

Batch `verify-loops`, driven against the **working tree** (dist/main rebuilt ~03:00 from today's
uncommitted fixes, not HEAD `f04f6748`). Never resumed a loop whose workspace is the real
`ai-orchestrator` repo — instead created a disposable terminal loop of our own in a scratch repo
(`/tmp/aio-lt-0924-verify-loops-work/repo1`) and resumed it via the dev app's own orchestrator-tools
socket, which required a restart to reproduce the checkpoint-only (not-live-in-memory) path check 4
actually needs.

### Check 4 — a terminal loop is refused with the documented message · CONFIRMED FIXED LIVE

1. Ran a short Claude loop (`loop-1790215260126-8d148a43`) to a real terminal `completed` status in
   the scratch repo (the same run used for this campaign's stranded-worktree-rescue LT-2/LT-4 check).
2. Restarted the dev app (killed and relaunched only this batch's own verified pid,
   `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-0924-verify-loops`, same profile and port) so the coordinator no
   longer holds the run in memory — the exact condition the LT-642 fix targets (a checkpoint-only
   terminal loop, reachable only via `loop-mode.db`, not the live coordinator map).
3. Spawned a fresh Claude instance in the restarted app (`workingDirectory` still the scratch repo) and
   asked it to run, via its own Bash tool (which carries the Harness-injected
   `AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_SOCKET`/`_INSTANCE_ID`/`_CAPABILITY` env — the same
   `$AIO_MCP` route the doc specifies, just pointed at this dev app's own socket instead of the
   packaged app's), and report the verbatim output:

   ```
   $AIO_MCP loop resume loop-1790215260126-8d148a43; echo "EXIT_CODE=$?"
   ```

   Verbatim result: `aio-mcp loop failed: Loop loop-1790215260126-8d148a43 is completed, which is
   terminal. Only paused loops and provider-limit loops parked with no end time can resume.` and
   `EXIT_CODE=1`.

This is the **exact** documented/tested message this check specifies, for a run that was genuinely
terminal-only-via-checkpoint (not live in memory) — the precise gap the loops batch's pre-fix run hit
(`Cannot restore non-paused loop checkpoint: completed`). Exit code 1, nothing started. **LT-642 is
confirmed fixed live**, closing the "live re-check pending" note in the remediation register.

### Cleanup

The loop-resume verification instance was terminated (`window.electronAPI.terminateInstance`);
`window.electronAPI.listInstances()` returned `[]` at the end of the batch. The scratch repo and
electron profile were removed. The dev app restart used only this batch's own recorded pid, confirmed
against the pre-existing process snapshot before killing.

## Evidence run — 2026-10-04 (batch D)

Batch D, dev app from the working tree (HEAD `3d05e250e`), profile `/tmp/aio-lt-1004-d`, throwaway git repo
`/tmp/aio-lt-1004-d-repos/lt1`. In the dev app `$AIO_MCP` talks to the dev app's own orchestrator-tools socket
(`loop list` printed only my loops), so none of this touched James's packaged app or its real parked loops.
Evidence in `_scratch/lt-2026-10-04/d/` (`lt1-*.json`, `loopresume-applog-slice.ndjson`, `mobile-*.txt`).

### Check 2 — `loop resume` restarts a parked loop and an iteration begins · PASS on a substituted loop

Why substituted: the doc's loop is the real one in the real repository; resuming it was ruled out of scope for this
campaign. I used a loop I created instead, and **paused** (not provider-limit parked) it — the resume path
(`resumeLoopRun`) accepts both. The provider-limit variant was not exercised live.

1. Claude loop `loop-1791158223017-04b45e99` in `lt1` with `isolateLoopWorkspaces` + `autoIntegrateWorktree`, task:
   create twelve files. After iteration 0 completed I paused it (`status paused`, 1 iteration).
2. Before any restart, a Claude agent's `$AIO_MCP loop list` showed it as `paused (live)`.
3. Dev app stopped gracefully and relaunched, so the coordinator no longer held the loop (checkpoint-only). A new
   Claude agent then ran, verbatim:
   - `$AIO_MCP loop list` → `Resumable loops: 1` … `loop-1791158223017-04b45e99 | paused | started … | 1
     iteration(s)` … `resume: aio-mcp loop resume loop-1791158223017-04b45e99`, exit 0.
   - `$AIO_MCP loop resume loop-1791158223017-04b45e99` → `Resumed loop-1791158223017-04b45e99 (re-hydrated from its
     stored checkpoint): paused -> running`, exit 0 (matches the doc's expected sentence, with `paused` in place of
     `provider-limit`).
4. `app.log` (`loopresume-applog-slice.ndjson`): `1791158503586 LoopCoordinator: Loop restore: re-registered existing
   worktree {worktreePath: …/lt1/.worktrees/task-in-the-workspace-create-twelve-muuhcy4e}`, `…598 Loop resumed`,
   `…598 LoopCliOperations: Loop resumed via aio-mcp loop CLI {previousStatus: paused, restoredFromCheckpoint: true}`,
   then iteration `::1` completed at `…514024` and the loop ended `completed` ("Converged after 1 consecutive clean
   fresh-eyes reviews") at `…514186`.
5. "An iteration starts in the existing worktree, not the repository root": the restore re-registered the existing
   worktree path before the iteration ran (log above); I did not capture the iteration process's working directory
   directly, so this part is inferred from that line and from the loop's isolation flow completing normally.
6. "`loop list` no longer lists it as resumable": the loop finished 11 s after the resume; the mobile list afterwards
   (below) shows it `completed`. I did not re-run the CLI `loop list` after it finished.

### Check 3 — resuming a parked loop from the mobile client after a restart · PASS (gateway protocol, synthetic client)

The mobile client path **can** be exercised without a device: the mobile gateway binds on loopback in a dev app
(profile settings only: `mobileGatewayEnabled true`, `mobileGatewayBindInterface all`, `mobileGatewayPort 4892`; the
packaged app owns 4879 and was not touched). A synthetic client was paired entirely from code
(`mobileGatewayIssuePairing` → `POST /pair` → device token), which is what the app does.

1. A second paused Claude loop `loop-1791158604709-b807c148` (iteration 1 done, `paused`), then a graceful dev-app
   restart (checkpoint-only again).
2. `GET /api/loops` (Bearer device token) listed it as `paused`.
3. `POST /api/loops/loop-1791158604709-b807c148/resume` → `HTTP 200 {"ok":true,"run":{… "status":"running",
   "iteration":1 …}}` (`mobile-resume-response.txt`). This route goes through `resumeLoopRun`
   (`mobile-gateway-loop-source.ts:115-119`), the shared restore-then-resume sequence the doc describes.
4. `app.log`: `1791158698660 Loop restore: re-registered existing worktree`, `…687 Loop resumed`; the loop ran and
   ended `completed` at `…708309`. Before the fix this call would have returned `ok:false` for a loop the coordinator
   no longer held.

Not covered: the real iOS app's UI state ("the mobile UI state" the doc asks to record), and the separate thin-client
WebSocket command `loop:resume` (`thin-client-command-executor.ts:151`), which calls the same `resumeLoopRun` but was
not driven. The synthetic device was revoked, the gateway stopped and the settings left in the discarded profile.

### Checks 1 and 4

Not repeated (closed 2026-09-24). Side evidence: the dev app's `loop list` works both for a live paused loop
(`paused (live)`) and for a checkpoint-only one (`paused`).

### Cleanup

Both loops ended `completed`; instances terminated; dev app stopped; profile and scratch repo removed; the
real parked loop and its worktree (`.worktrees/task-please-work-through-all-the-li-mu4ui30h`) untouched.

## Evidence run — 2026-11-14 (queue run)

Plan Queue livetest worker, dev app from this item's worktree on the test Mac (`dev-app.js start --port 9856 --data
/tmp/aio-lt-queue-2056c732`), throwaway git repo `/tmp/aio-lt-queue-2056c732-repo` (a `package.json` with a `test` script
was needed because loops refuse to start without a verify authority). Focus emulation was on for every CDP call. James's
recorded answer for this run: "Resume the real paused loop".

### Check 2 on the real loop — NOT POSSIBLE, state changed since this document was written

`$AIO_MCP loop list --all --limit 40` (this session's own tools socket, i.e. the real app), exit 0:

```
loop-1789608176316-f9af53a7 | cancelled | started 2026-09-17T01:22:58.949Z | 0 iteration(s)
  workspace: /Users/suas/work/orchestrat0r/ai-orchestrator
  goal: Please work through all the livetests, fix any issues you find.
  why: closed: parked on a usage limit for over two weeks
  not resumable: cancelled is a terminal state
```

`git worktree list` has no `task-please-work-through-all-the-li-*` entry any more and `.worktrees/` does not contain it.
Attempting the resume is therefore only a refusal, and nothing started:

```
$AIO_MCP loop resume loop-1789608176316-f9af53a7; echo "exit=$?"
aio-mcp loop failed: Loop loop-1789608176316-f9af53a7 is cancelled, which is terminal. Only paused loops and provider-limit loops parked with no end time can resume.
exit=1
```

This is the document's own fallback case ("if any of those three have changed … pick another parked loop"). `loop list`
showed two other resumable (paused, reason `app-restart`) loops, `loop-1783903491071-cf218202` (ai-orchestrator) and
`loop-1781078465160-f34c04e2` (`/Users/suas/work/micro-businesses/binsout`). I did **not** resume either: James's
approval named the one loop, these are different real work in real workspaces (one in another project), and an approval
for one does not cover them. They are left exactly as found. If James wants one resumed as the real-loop proof, that
needs a fresh yes naming it.

### Check 2 — provider-limit variant, throwaway loop · PASS (parked state seeded)

The 2026-10-04 run only exercised the `paused` variant. This run covers the `provider-limit` one the doc names.

1. Loop `loop-1794652145130-c9cd529b` (Claude, `isolateLoopWorkspaces` + `autoIntegrateWorktree`, "create one note file
   per iteration") started in the scratch repo; it acquired worktree
   `/tmp/aio-lt-queue-2056c732-repo/.worktrees/task-in-the-workspace-create-exactl-mwg9jtp1`, ran iterations 0-2, and I
   paused it (`status paused`).
2. Dev app stopped. **Seeded, not organic:** with the app stopped I set `loop_runs.status`, `loop_checkpoints.status` and
   the checkpoint's `state_json.status` to `provider-limit` (`ended_at` left NULL) and `end_reason` to "Parked on a
   recorded provider limit (seeded by live test)" in the dev profile's `loop-mode.db`. A real provider limit could not be
   provoked on demand. The seeded row matches what `LoopProviderLimitHandler` writes when it parks
   (`status 'provider-limit'`, `endedAt null`, `endReason` set), but the real park path was not exercised here.
3. Dev app restarted on the same data folder (coordinator holds nothing in memory). A fresh Claude agent in the app ran,
   verbatim result:

   ```
   $AIO_MCP loop list
   Resumable loops: 1

   loop-1794652145130-c9cd529b | provider-limit (parked) | started 2026-11-14T10:29:05.288Z | 3 iteration(s)
     workspace: /tmp/aio-lt-queue-2056c732-repo
     goal: In the workspace, create exactly one new text file per iteration named note-N.txt (N = 1, 2, 3, ...) containing the word hello. …
     why: Parked on a recorded provider limit (seeded by live test)
     resume: aio-mcp loop resume loop-1794652145130-c9cd529b
   EXIT_CODE=0
   ```

4. Same agent: `$AIO_MCP loop resume loop-1794652145130-c9cd529b; echo "EXIT_CODE=$?"` →
   `Resumed loop-1794652145130-c9cd529b (re-hydrated from its stored checkpoint): provider-limit -> running`,
   `EXIT_CODE=0`. This is the doc's expected sentence word for word.
5. `app.log` (the dev app writes into the profile log on the test Mac; slice cited by `loopRunId`):

   ```
   1794652323058 LoopCoordinator       Loop restore: re-registered existing worktree {worktreePath: …/.worktrees/task-in-the-workspace-create-exactl-mwg9jtp1}
   1794652323075 LoopCoordinator       Loop resumed
   1794652323075 LoopCliOperations     Loop resumed via aio-mcp loop CLI {previousStatus: provider-limit, restoredFromCheckpoint: true}
   1794652323075 LoopProviderLimitHandler  Quota throttle skipped for one iteration by manual resume
   ```

   Both lines the doc asks for are present. The loop ran iterations 3 to 12 and ended `completed` at `1794652395713`.
6. **Where the iteration ran (closes the gap left on 2026-10-04):** Claude writes each session under a folder named for
   its working directory. On the test Mac the resume produced a new session file
   `bdb83d67-…jsonl` (first entry 10:32:03.540Z, 0.46 s after `Loop resumed` at 10:32:03.075Z; last entry 10:33:14Z)
   under `~/.claude/projects/-private-tmp-aio-lt-queue-2056c732-repo--worktrees-task-in-the-workspace-create-exactl-mwg9jtp1/`,
   with 103 entries whose `cwd` is `/private/tmp/aio-lt-queue-2056c732-repo/.worktrees/task-in-the-workspace-create-exactl-mwg9jtp1`
   and none anywhere else. The only session recorded under the repository-root folder was the helper agent that typed the
   CLI commands. So the resumed iterations ran in the existing worktree, not the repository root.
7. **`loop list` after it finishes (also closes a 2026-10-04 gap):** the same agent afterwards ran
   `$AIO_MCP loop list` → `No resumable loops. Add --all to list every recorded run.` (exit 0), and
   `$AIO_MCP loop resume loop-1794652145130-c9cd529b` → `aio-mcp loop failed: Loop loop-1794652145130-c9cd529b is completed,
   which is terminal. Only paused loops and provider-limit loops parked with no end time can resume.` (exit 1).

Side observation, not a defect in this feature: the loop's work reached both `integration/main` and `main` in the
scratch repo (auto-integrate), and the loop terminated at iteration 13 rather than 12 because of the review round.

### Check 3 — mobile client · still partial

Not re-run. The 2026-10-04 gateway-protocol pass stands. Two residuals remain, both unchanged:

- The real iOS app's own screen after a resume ("the mobile UI state"). Needs a physical iPhone/iPad paired to a
  Harness build; I have none. Only James (or a person with the device) can observe it.
- The thin-client WebSocket command `loop:resume` (`thin-client-command-executor.ts:151`). I looked at driving it: the
  server only starts at boot when `thinClientWsEnabled` is set (a setting agents cannot write over the settings CLI,
  `settings-control-policy.ts:558`), and each connection must present the IPC auth token, which lives only inside the
  preload script (`preload.ts:65`) and is not readable from the renderer. It shares `resumeLoopRun` with the paths
  proved above, and `thin-client-command-executor.spec.ts` covers it (confirmed to fail with the fix reverted on
  2026-09-19). Not driven live.

### Cleanup

Throwaway loop `completed`; helper instance terminated (`listInstances` → 0); dev app stopped (port 9856 no longer
answers); `/tmp/aio-lt-queue-2056c732`, `/tmp/aio-lt-queue-2056c732-repo` and the two Claude project folders for them
removed from the test Mac; nothing left in this worktree (`git status --short` empty). The real app was only read
(`loop list`) and given one refused resume; the two other real resumable loops were not touched.

## Evidence run — 2026-12-11 (queue run)

Plan Queue livetest worker, resumed by James. No dev app was started: James's recorded answer for this run was "Accept the
existing evidence (synthetic phone client passed, unit tests cover the WebSocket command) and close the document, recording
the two leftovers as not tested." Nothing new was driven live; the only thing run was a current-code check of the two specs
the accepted evidence leans on.

Current-code re-check (worktree, `npm run test:quiet -- src/main/event-bus/thin-client-command-executor.spec.ts
src/main/mcp/loop-cli.integration.spec.ts`): 2 files, 21 tests passed. That includes the thin-client `loop:resume` restore-then-resume
case and the CLI → Unix socket → RPC → coordinator round-trip for resuming a parked loop.

### Check 3 residual — real iOS app screen after a resume · NOT TESTED (accepted by James, 2026-12-11)

Steps (unchanged): with a loop parked and the app freshly restarted, resume it from the real iPhone app and watch the
loop's screen on the phone. Expected: the phone shows the loop running, as in check 2.
Why not tested: needs a physical iPhone/iPad paired to a Harness build; an agent has none. Covered instead by the
2026-10-04 synthetic-client pass: `GET /api/loops` listed the parked loop and `POST /api/loops/<id>/resume` returned
`ok:true, status running` through the same `resumeLoopRun` the phone's route uses. What that does not show is how the
phone app draws the result.

### Check 3 residual — thin-client WebSocket `loop:resume` command · NOT TESTED (accepted by James, 2026-12-11)

Steps (unchanged): connect to the thin-client WebSocket with the IPC auth token and send `loop:resume` for a parked loop.
Expected: the loop starts running, as in check 2.
Why not tested: the server only starts at boot when `thinClientWsEnabled` is set (agents cannot write that setting,
`settings-control-policy.ts:558`) and each connection needs the IPC auth token, which lives only in the preload script
(`preload.ts:65`). Covered by `thin-client-command-executor.spec.ts` (passes today; confirmed to fail with the fix reverted
on 2026-09-19). It shares `resumeLoopRun` with the paths proved live on 2026-10-04 and 2026-11-14.

### Cleanup

No dev app, loops, profiles or scratch folders were created in this run.

## Evidence run — 2026-12-22 (queue run)

Plan Queue livetest worker. Harness dev copy of this item's checkout (tree `80e543fc`) on the test Mac
(`dev-app.js start --mac --remote-only --port 9878 --data /tmp/aio-lt-queue-3a392132`), throwaway git repo
`/tmp/aio-lt-queue-3a392132-repo`, two Claude (`haiku`) loops with `isolateLoopWorkspaces` + `autoIntegrateWorktree`,
each paused after iteration 1. Times are UTC, 22 December 2026.

**Setup, stated plainly.** With the copy stopped, loop A `loop-1797944748333-f95634a8` was **seeded** to
`provider-limit` (`ended_at` NULL) in `loop_runs`, `loop_checkpoints` and the checkpoint's `state_json`; a real provider
limit cannot be provoked on demand. Loop B `loop-1797944766745-57abac80` stayed `paused`. The copy was then started again,
so neither loop was held in memory. Copy-only settings: mobile gateway on (Tailscale address, port 4893) and thin-client
port 4897, because another live-test copy on that Mac held 4880.

**Correction to the 2026-11-14 and 2026-12-11 write-ups:** `thinClientWsEnabled` defaults to **true**
(`src/shared/types/settings-defaults.ts`), so nothing had to be enabled, and `app:ready` returns the IPC token to the app's
own window (`app-handlers.ts`), so a test-owned copy can supply it to a client. Neither residual needed new authority.

### Check 3 — real iPhone app, simulator · PASS

The app was built from `apps/mobile` in the copy's checkout for an iPhone 17 / iOS 27.3 simulator created for this run
(unsigned Debug build). In that throwaway checkout only, the MLKit barcode pod was removed from the Podfile, as
`apps/mobile/README.md` advises for Apple-silicon simulators. Maestro drove the app: it paired with the paste-code route
(Add host, Paste connection code, Review connection, Pair host) and showed the host connected.

1. Loops screen: two runs, `paused · 1` and `provider limit · 1`, both for the scratch repo.
2. Loop A's page: subtitle `provider limit`, buttons Pause, Resume, Stop.
3. Tapped **Resume**. The page changed to `running`, `1 of 50 · IMPLEMENT`, with iteration 1's summary.
4. `app.log`:

   ```
   13:16:06.927Z LoopCoordinator          Loop restore: re-registered existing worktree {…/.worktrees/task-in-the-workspace-create-exactl-mxypvqko}
   13:16:06.927Z LoopCoordinator          Loop resumed {loopRunId: loop-1797944748333-f95634a8}
   13:16:06.927Z LoopProviderLimitHandler Quota throttle skipped for one iteration by manual resume
   ```

5. A new Claude session started at 13:16:07.446Z under the worktree's project folder; all 116 of its `cwd` entries are
   that worktree, none the repository root. The loop ended `completed-needs-review` after 7 iterations (13:17:13Z).

### Check 3 — thin-client WebSocket `loop:resume` · PASS

A script on the test Mac took the copy's IPC token over the copy's own debugging port (held in memory, never printed) and
sent `{cmd: "loop:resume", payload: {ipcAuthToken, loopRunId}}` for loop B to `ws://127.0.0.1:4897`.

- Wrong token first: `success: false`, `THIN_CLIENT_AUTH_FAILED`; the loop stayed `paused`.
- Real token: `success: true`, `data.ok: true`; the loop read `running` two seconds later (it was `paused`, 1 iteration).
- `app.log`: `13:17:43.420Z Loop restore: re-registered existing worktree {…-mxypw4s4}`, `13:17:43.440Z Loop resumed`.
- A new Claude session started at 13:17:44.427Z, all 125 `cwd` entries in worktree `…-mxypw4s4`. The loop ended
  `completed-needs-review` after 7 iterations (13:18:47Z).

### Checks 1, 2 and 4

Not re-run: recorded passes, marked above. Check 2's desktop Loop panel is not separately described in the 2026-11-14
evidence; it was not looked at today either.

### Found on the way

LT-1467: the Back button on the phone app's Loops list touches the left screen edge (filed in the remediation register).

### Not covered

A physical iPhone or iPad (ruled out by James), QR-code pairing, push notifications, the installed app, and a limit
that parked a loop by itself.

### Cleanup

Copy stopped (port 9878 closed). On the test Mac the simulator, the phone app's installed dependencies and Pods, the
build folder, the data folder, the scratch repo, the Maestro folder and the Claude project folders for the scratch repo
were removed, and a follow-up listing found none left. Screenshots are in the item worktree under
`_scratch/lt-2026-12-22/` while that worktree exists.

## Evidence run — 2026-12-22 (check 2, desktop Loop panel)

Second pass of the same Plan Queue job, after the independent checker found that no earlier run had recorded the desktop
Loop panel for check 2. Harness dev copy of this item's checkout (tree `cfa7da0d`) on the test Mac
(`dev-app.js start --mac --remote-only --port 9878 --data /tmp/aio-lt-queue-3a392132`), throwaway git repo
`/tmp/aio-lt-queue-3a392132-repo`, focus emulation on. Times are UTC.

**Setup, stated plainly.** A chat (`lt-resume-panel`, Claude `haiku`) owned loop `loop-1797956181902-6def6c03`
(`isolateLoopWorkspaces` + `autoIntegrateWorktree`, one note file per round up to 25). It was paused after two rounds and
the copy stopped. **Seeded, not organic:** `status` was set to `provider-limit` (`ended_at` NULL) with an `end_reason` in
`loop_runs`, `loop_checkpoints` and the checkpoint's `state_json`. The copy was started again, so nothing was in memory.

1. **Before the resume** the chat's Loop area showed only `Past loop prompts (1)`, with no active loop card
   (`01-before-resume.png`). The code says this is deliberate for a usage-limit park after a restart
   (`loop-resume.ts`, `loopStateRestoringPaused`: only `paused` runs are put back).
2. The chat stayed on screen while a second session in the copy (`lt-cli-helper`) ran the commands with its own
   `$AIO_MCP`. Verbatim output:

   ```
   16:20:35
   Resumed loop-1797956181902-6def6c03 (re-hydrated from its stored checkpoint): provider-limit -> running
   EXIT_CODE=0
   16:20:38
   No resumable loops. Add --all to list every recorded run.
   EXIT_CODE=0
   Loop runs: 1

   loop-1797956181902-6def6c03 | running (live) | started 2026-12-22T16:16:22.051Z | 2 iteration(s)
     workspace: /private/tmp/aio-lt-queue-3a392132-repo
     goal: In the workspace, create exactly one new text file per iteration named note-N.txt (N = 1, 2, 3, ...) containing the word hello. Do one file per iteration only. The task is complete only when note-1.t…
     not resumable: already running

   EXIT_CODE=0
   ```

3. **The desktop Loop panel** showed the run as running, with no reload or click: at 16:20:35.855 its card read
   `RUNNING LAST ITER · OK round 3 running · max 50 · phase editing` with Pause, Inspect, Hint, Follow-up and Stop.
   The screenshot at 16:20:38.919, the same second as `loop list` above, shows that card, `Work: in progress`, and Live
   activity headed by the loop's worktree path, with `CLI child spawned` rows at 16:20:35
   (`02-after-resume-panel.png`). It still read `running` at round 7 (16:21:18) and round 8 (16:21:33).
4. `app.log`:

   ```
   16:20:35.672Z LoopCoordinator          Loop restore: re-registered existing worktree {…/.worktrees/task-in-the-workspace-create-exactl-mxywosrv}
   16:20:35.690Z LoopCoordinator          Loop resumed {loopRunId: loop-1797956181902-6def6c03}
   16:20:35.690Z LoopCliOperations        Loop resumed via aio-mcp loop CLI {previousStatus: provider-limit, restoredFromCheckpoint: true}
   16:20:35.691Z LoopProviderLimitHandler Quota throttle skipped for one iteration by manual resume
   ```

5. **Where the iteration ran:** the Claude session file started after the resume (16:20:36.069Z) is under the worktree's
   project folder, and all 128 of its `cwd` entries are that worktree, none the repository root.

**Cleanup.** The loop was cancelled once the evidence was taken (the card then went). Copy stopped (port 9878 closed);
data folder, scratch repo, helper folder and their Claude project folders removed from the test Mac and checked gone.
Screenshots and raw outputs are in the item worktree under `_scratch/lt-2026-12-22b/` while that worktree exists.
