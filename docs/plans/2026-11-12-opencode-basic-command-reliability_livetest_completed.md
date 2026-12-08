# OpenCode command reliability: installed-app checks

> **Found a defect while running these checks?** Record a reproduced defect in
> `docs/plans/livetest-remediation-register.md` as a new `LT-NNN` item (index row
> and observed behaviour, root cause, required behaviour, acceptance). Run
> `node scripts/next-lt-id.mjs` and recheck before allocating the identifier.
> Per-check evidence belongs here. Before running a campaign, read
> `docs/plans/livetest-campaign-runbook.md`.

**Plan:** [OpenCode reliability plan](2026-11-12-opencode-basic-command-reliability_plan_completed.md)

## Status

On main: yes (this landing commit)
All three checks have passing evidence, 7 December 2026; awaiting the independent
checker. Checks 1 and 2 ran in a signed packaged copy on the test Mac with a real
OpenCode CLI and a scripted stand-in model (not the installed app, not MiMo).
Check 3 comes from the originally affected session's own records on 13 and 14
November. No defect in this fix. One unrelated layout defect filed as LT-1254.
Nothing needs James. Evidence is in the dated section at the end. Checker round 1 failed on one full-suite test
(`plan-queue-spare-time-run.spec.ts`, "a ticket that changes stops the run"), which has nothing to do with this fix: the
test waited a fixed 150 ms for a stop reason that is written after the service is told, and lost that race on a loaded
machine. It now waits for the write; full suite 55,343 passed, 7 December 2026.

## Prerequisites and reason for deferral

Rebuild and install Harness containing this fix, then restart it when James
chooses. Restarting the app ends live sessions, including this investigation.
Do not restart it automatically. Select OpenCode with MiMo and a working account;
leave existing timeout and tool-loop protection settings unchanged.

## 1. Different harmless commands with equal output

In a throwaway session ask for six separate shell calls, with no chaining:
`printf same # probe-1` through `printf same # probe-6`. Each returns `same`.
Then ask for a short final reply.

Expected: all six run, the final reply appears, and Harness produces no
repeated-command warning or automatic stop. If OpenCode batches the commands,
repeat while explicitly requiring six separate calls; a batch does not exercise
the defect.

## 2. Stop during a tool call

In a throwaway session ask OpenCode to run a harmless waiting command such as
`sleep 20`. Press Stop while it is running, then leave the session idle for at
least nine minutes. Note the stop time and inspect the app log for that session.

Expected: its final aborted/cancelled tool result may appear, but the session
stays stopped. There is no subsequent stuck-process warning or automatic restart.
The fake-timer runtime regression already verifies the equivalent 41-minute
sequence without an actual wait; this check confirms the packaged app wiring.

## 3. Resume useful work

Return to the affected session after the new build starts and ask it to continue
checking the queue using the Harness queue tools. Use its existing account.

Expected: it can run commands and give a result without the false repeated-call
stop seen in the report. A genuine provider error must remain visible and should
be investigated separately, rather than being recorded as this defect recurring.

## Evidence run — 2026-12-07 packaged copy and real session history

**Results:** check 1 PASS, check 2 PASS, check 3 PASS (from retained records, not driven today).

### What differs from the procedure above

- **Not the installed app.** Checks 1 and 2 used `dev-app.js start --mac --packaged --needs opencode` from the
  queue worktree (tree `4df93b2facfc56d8bd19f2ac88f9cb0b32ceb78d`, base commit `1545e35a8`, which contains the fix
  commit `186958a63`): a signed directory package on the test Mac with its own data folder. No install, no restart
  of James's Harness.
- **Not MiMo.** James stopped using MiMo on 30 November. OpenCode 1.19.6 ran against a small scripted model on the
  test Mac's loopback address (`enabled_providers` limited to it by an `opencode.json` in the scratch folder), so no
  prompt left that computer and the six calls could not be batched. Its log shows one command per model request.
- Timeout and tool-loop settings were left at their defaults (`toolLoopAutoInterrupt: false`). Sessions used
  auto-approve.

Times below are UTC on 7 December 2026.

### 1. Different harmless commands with equal output: PASS

Session `ikddwpp8e`. Six separate calls, `printf same # probe-1` to `# probe-6`, between 22:17:34.07 and
22:17:34.30. Six tool results, each `same`, each carrying a **different** completed-argument hash. Final reply
"All six probes ran." appeared. No `instance:doom-loop` event, no system notice, session `idle`.

Control, to show the detector was live in this build: session `iphcupkod` ran `printf same` with a different
caption each time. All results carried the **same** argument hash; after the sixth, Harness emitted
`repeat-no-progress` / `critical` / `harnessStopping: true`, wrote "Harness is stopping this turn because the agent
kept repeating tool calls with the same results...", and stopped the turn
(`InstanceToolLoopWiring Auto-interrupting instance after critical tool loop`, 22:18:08.361).

### 2. Stop during a tool call: PASS

Session `ixc9nxwru`, command `sleep 20`. The `sleep 20` process was seen running under that session's
`opencode acp` process, then the real **Stop current turn** button was clicked with a mouse event (22:19:05.99).

- 22:19:05.970 `InterruptRespawn Interrupt requested`; .973 `Interrupt settled in place via adapter status`; session
  `idle`.
- 22:19:05.997 the aborted result arrived **after** the session was already idle ("User aborted the command"), which
  is the ordering that previously rearmed the watchdog. The `sleep` process was gone.
- Observed again at 22:29:17, 10 minutes 11 seconds later: still `idle`, `restartCount: 0`, no status change since
  the stop, no new message in the session, no further model request.
- The copy's `app.log` has no line for this session after 22:19:05.973, and a search of the whole log for stuck,
  restart, respawn or auto-interrupt matched only three recovery-recipe registrations at startup, the control's stop
  above and this Stop.

### 3. Resume useful work: PASS (retained records)

The affected session is history entry `739eff92`, "Plan queue work through plans" (OpenCode,
`xiaomi-token-plan-ams/mimo-v2.6-pro`, account `comtechspare-f7a6`). Its 12 November records show the reported
sequence: stop at 15:52:12, aborted result at 15:52:13, "No output for 130s" at 15:54, reconnect at 16:00.

- **The fixed build was running from 13 November 10:35:40 UTC at the latest.** Commit `fb8eb1e65` (10:20 UTC)
  contains the fix; the installed app quit at 10:24:16; the first cost-attribution row carrying fields that only the
  fix commit added (`includedInParentTurn`, `helperTranscript…`) is stamped 10:35:40.
- The session was then continued: Harness's after-restart prompt at 10:46, and "continue" from James at 18:25 on
  13 November and 13:57 on 14 November.
- From 10:46 on 13 November to its end: 652 tool calls with 652 results, 435 of them shell results, 153 calls to the
  Harness queue tools (`plan_queue_status`, `plan_queue_start`, `plan_queue_control`), 28 assistant messages,
  **0** stop notices and **0** stuck or restart notices. The 13-14 November instance (`ipst6ycbd`) has no
  interrupting, respawning or error status in `lifecycle.ndjson`.
- OpenCode's own database for that session over the same period: 435 shell commands completed; queue-tool calls
  129 completed and 20 returned an error (those errors were not loop stops). It records four fewer queue calls than
  Harness's history; that difference was not traced.
- Across all 24 OpenCode sessions active after that build, the saved histories record two automatic loop stops (session `895fa96d`,
  16 November 14:58:52 and 15:09:16). OpenCode's own database shows each followed six `bash` calls with identical
  input and identical output, so both were genuine repeats. Just before the second run, a different command with
  the same output was correctly not counted.

Limit: the affected session never produced six identical results in a row after the build (longest run 4), so check 3
alone does not recreate the trigger. Check 1 does.

### Defect found outside this check

LT-1254 (register): at the 800 x 600 minimum window size the conversation has 0 px of height with the setup banner and
15 px without it. Unrelated to this fix.

### Receipts and cleanup

Small receipts (results, log slice, screenshots, stand-in model, scan output) are in the root checkout at
`_scratch/lt-2026-12-07-opencode-reliability/`; the facts relied on are quoted above. The three sessions were
terminated and their three OpenCode records deleted, the stand-in model stopped, the copy on port 9595 stopped, and
its data, scratch and model folders removed from the test Mac. The temporary Bitwarden folder used for the signing
unlock was locked and deleted. Production history, logs and OpenCode data were only read.
