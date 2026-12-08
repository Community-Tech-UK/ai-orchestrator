# Set aside agent merges what it can: live checks

Status: all 3 checks passed on 8 December 2026 (check 1 on 16 November, checks 2 and 3 in a rebuilt test copy; see
[Evidence run, 8 December 2026](#evidence-run--2026-12-08)). Check 2's earlier failure was defect
[LT-1185](livetest-remediation-register.md#lt-1185), fixed in
[2026-11-17-sort-out-keeps-tools-after-history-restore_plan_completed.md](2026-11-17-sort-out-keeps-tools-after-history-restore_plan_completed.md).
The one thing not run is a restart of James's installed app, which these checks did not need.

Prerequisites: the installed Harness rebuilt and restarted from a commit that contains the change (James chooses when;
live sessions end on restart). At least one project folder with set-aside jobs. No browser is needed; nothing here
runs on this Mac's screen.

Plan: [2026-11-15-set-aside-agent-merges-itself_plan_completed.md](2026-11-15-set-aside-agent-merges-itself_plan_completed.md).
Remediation flow: read [campaign runbook](livetest-campaign-runbook.md); record a reproduced defect in the
[standing register](livetest-remediation-register.md) with a number from `node scripts/next-lt-id.mjs --reserve` and a
matching section in an active follow-up plan. Never append requirements to the completed plan. Per-check results stay
here. Rename this document `_livetest_completed.md` only after every check passes with evidence.

## Checks

1. **Sort out merges a passed job that only waits on live checks.**
   Steps: on the Plan Queue page, find a folder whose Set aside list holds a job with checker PASS and the reason
   "needs James" because live checks remain (the page says "left N of M acceptance criteria to be checked live").
   Press Sort out and let the agent finish.
   Expected: the agent uses Merge without checks on that job unless a remaining check needs James's approval before
   the code may run at all. The job's landing note reads "Landed without a verifier PASS by the Set aside agent
   (session ...)", its document stays open, and the agent's report does not list it for James.
   Why deferred: needs the rebuilt app's Set aside agent and a real set-aside job.
   Result 16 November 2026: **passed.** At 12:23 Sort out merged the token-savings job without checks by itself,
   saying its remaining checks are live ones that stay in its document. Landing notes read "Landed without a verifier
   PASS by the Set aside agent (session ie1645ks1); the document was left open." It also restarted four jobs a worker
   could fix, and did not list the merged job for James.

2. **Sort out keeps its tools across a restart.**
   Steps: press Sort out on a folder with several jobs. While the agent is working, restart Harness (James's action).
   After the restart, let the revived Sort out session carry on, or send it "carry on".
   Expected: its `plan_queue_set_aside` and `plan_queue_set_aside_clear` calls succeed. None returns "Only the agent
   started from the Set aside tab on the Plan Queue page may use this tool".
   Why deferred: needs a real restart of the installed app.
   Result 16–17 November 2026: **failed.** After the 23:03 restart the session was reopened from History (log:
   "History restore complete", native-resume, 23:08 and 18:53 the next day), not revived by crash recovery, and its
   Set aside calls were refused with the message above. Cause and fix: [LT-1185](livetest-remediation-register.md#lt-1185).
   To rerun: rebuild with the fix, restart, press Sort out, restart again, open the Sort out session from History if
   it is not already open, send "carry on", and confirm its Set aside calls succeed.
   Result 8 December 2026 (rerun with the fix): **passed**, on both History routes (replay and native resume), including
   a Codex Sort out agent's own calls after a restart and "carry on". See the evidence run below.

3. **A run summary no longer closes the window James's message opens.**
   Steps: use a Claude or Codex session (they report when turns start). In a session that owns a Plan Queue run with
   a parked job, type a message asking it to merge that job without checks, timed so the queue's run summary reaches
   the session while it is still replying: the run's last running job ends, or the session takes over a finished
   run. A single job finishing only posts a quiet note, which never closed the window, so it does not test this.
   Expected: Merge without checks succeeds in that reply, and the landing note names "the session that started the
   run, after James's message at HH:MM". If the queue message instead starts a new turn of its own, the refusal
   "Another turn has started since James's message" is correct behaviour, not a failure.
   Why deferred: needs the rebuilt app and a live run reaching its end during a reply.
   Result 8 December 2026: **passed.** Merge without checks succeeded in the reply with the run summary arriving mid-reply;
   the landing note names "the session that started the run, after James's message at 02:19". See the evidence run below.

## Evidence run — 2026-12-08

Run by a Plan Queue live-test worker on branch `queue/2026-11-15-set-aside-agent-mer-92653b` (at the base commit, no code
changes). Environment: dev app started with `dev-app.js start --port 9646 --data /tmp/aio-lt-queue-ba92653b --needs claude`,
which placed the copy on the test Mac (`ct-test-mac`), tree `16807a63…`, driven over CDP with focus emulation on. The
copy's Claude was signed out and Codex was ready, so the model-driven steps used Codex. Test fixtures only: queue runs
made by `planQueueLiveTestFixtureStart` inside the copy's own data folder. Nothing touched the installed app or any real
folder. (Times are the test Mac's, GMT.)

### Check 2 — Sort out keeps its tools across a restart: PASS

The fix under test is in this tree (`history-restore-coordinator.ts` puts the folder marker into the reopened session;
`history-manager.ts` records it when archiving).

1. Made a parked job: a fixture run, its worker session closed, giving a job parked with reason "cancelled" holding new
   code. Pressed Sort out (`planQueueStartSetAsideAgent`) on that folder. Session `cv2pu69de` carried
   `metadata.planQueueSetAsideFolder`. Called `plan_queue_set_aside` as that session over the orchestrator-tools socket
   (the runbook's "speak the RPC as that session" method): it answered with the job. The same call as an ordinary
   session answered "Only the agent started from the Set aside tab on the Plan Queue page may use this tool" (control).
2. Restart 1: `dev-app.js stop`, then `start` with the same data folder. The History list held the Sort out entry with
   `planQueueSetAsideFolder` set (this is the part the old build lost). Reopened it with `restoreHistory` (log
   02:06:17: `History restore complete`, `restoreMode: replay-fallback`, because the signed-out Claude session had no
   saved conversation to resume). The new session `c2p7kfl91` had the marker. Its `plan_queue_set_aside` answered with the
   job and `plan_queue_set_aside_clear` answered `{"cleared":0,"left":1,"more":false,"failed":[]}`. No refusal.
3. The same again with a real model, on the native-resume route that failed on 16 November. Set the copy's default AI
   tool to Codex, pressed Sort out (session `xtw52cs3z`, 02:08:04). The model itself called `plan_queue_set_aside_clear`
   and `plan_queue_set_aside`; both returned `is_error: false` (approved each prompt by hand). With the agent still
   working (waiting on an approval for `plan_queue_control`), restarted the copy. History held the entry with the
   marker. Reopened it (02:11:33, `History restore complete`, `restoreMode: native-resume`, new session `x07jw8zky`
   with the marker), sent "carry on". The model called `plan_queue_set_aside` again and it completed with
   `is_error: false`. The refusal text appears nowhere in the copy's log.

Caveats: the copy's Claude was signed out, so the Claude route was proved only at the tool-handler level (step 2), not
by a Claude model's own calls; the model-driven proof is Codex. The restart was of the dev copy, not James's installed
app. Cleaned up afterwards: sessions closed, fixtures removed, copy stopped.

### Check 3 — a run summary no longer closes the window James's message opens: PASS

Used a Codex session (reports turn starts) as the run's owner, `x8j804ohx` (YOLO, disposable). Setup: run A made and its
job parked ("cancelled"); then a long run B made with the same owner, so B's last job could end during a reply.

- Attempt 1 (my mistake, not a product result): I sent the message through `sendInput` without the "typed by a person"
  mark that the real message box adds (`origin: {kind:'person', typedAt}`). The queue's refusal was "The last thing this
  session received wasn't a message James typed or spoke…", which is correct for an unmarked message. Discarded.
- Attempt 2, 02:19:41: sent "run `sleep 70`, then land the parked job from the earlier run without checks (plan_queue_control,
  action land-anyway)" with the person mark. While the shell command ran, closed run C's only worker at 02:20:01. C
  ended with "Landed 0, parked 1…" and its run summary landed in the owner's transcript during the reply (the session was
  `busy`). After the sleep the model called `plan_queue_control` with `land-anyway`: it answered `{"done":true}`.
  The job's landing note reads: "Landed without a verifier PASS by the session that started the run, after James's
  message at 02:19; the document was left open." The queued summary then started a separate later turn, which
  did not affect the landing.

Not run: a Claude session (signed out in the copy); the "Another turn has started" refusal path was not seen, so its
wording is untested live (its unit tests are in `input-turn-registry` specs).

### Defects and follow-ups

No new defect. Nothing filed in the remediation register. [LT-1185](livetest-remediation-register.md#lt-1185) is now
rechecked live (index row status for the coordinator to update after the verifier).
