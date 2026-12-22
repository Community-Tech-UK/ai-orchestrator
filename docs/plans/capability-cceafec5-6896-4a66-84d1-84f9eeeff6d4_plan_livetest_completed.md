# Live test: the next child start ends a restart orphan, and spares valid sessions

Plan: [capability-cceafec5-6896-4a66-84d1-84f9eeeff6d4_plan_completed.md](capability-cceafec5-6896-4a66-84d1-84f9eeeff6d4_plan_completed.md).
Defects found here go into `docs/plans/livetest-remediation-register.md` as a new LT-NNN (reserve with `node scripts/next-lt-id.mjs --reserve`); evidence stays in this file.

Prerequisites: the reviewed checkpoint built and started as a fresh dev copy with `node "$(git rev-parse --path-format=absolute --git-common-dir)/../scripts/remote-checks/dev-app.js" start --port <p> --data /tmp/aio-lt-restart-orphan` (it picks the test Mac or the PC; no AI tool sign-in is needed, the stand-ins use no provider). Drive the copy at `http://127.0.0.1:<p>` over CDP. Make a parent session with `electronAPI.createInstance`, start a `kind: 'livetests'` fixture with `electronAPI.planQueueLiveTestFixtureStart({parentInstanceId, routing, workload: 'small', kind: 'livetests'})`, and make callers with `planQueueLiveTestChildCallerCreate({fixtureId, role: 'worker'})`. The control is `electronAPI.planQueueLiveTestChildOrphan({action})` (runbook row "See the live-test child tools' next `start` end a child whose owner is gone", in [the capability repair runbook](livetest-capability-repair-runbook.md)). Cleanup: `planQueueLiveTestChildOrphan({action: 'clear'})`, `planQueueLiveTestChildCallerRemove` for each caller, `planQueueLiveTestFixtureRemove`, then `stop --port <p>` and remove `/tmp/aio-lt-restart-orphan` on that computer.

What this proves and does not: Harness keeps no real session alive across a restart (a stop ends them, and the next boot files the autosaves into History), so the orphan the reaper exists for cannot be carried across; the control records the orphan's identity and makes the stand-in again after the restart (`restore`). It shows the real `start` tool, in the running app, ending a live child whose owner is gone, and leaving valid sessions alone. It does not show a real Codex child being reaped (the stand-in has no provider) or a real restart that keeps the child alive.

## The next start ends a restart orphan and leaves valid sessions alone

- Steps: (1) `planQueueLiveTestChildOrphan({action: 'make'})`; `status` shows one child with `ownerPresent: false` and a status that is not `terminated`. (2) Stop the copy (`dev-app.js stop --port <p>`) and start it again with the same `--data`; the fixture is still listed by `planQueueLiveTestFixtureList()`. (3) `{action: 'status'}` shows `records: 1` and no live child. (4) `{action: 'restore'}`; `status` shows a live child again with the same `ownerId` as in step 1. (5) Make caller B and caller C on the surviving fixture. Optional, only if the copy's computer is a Mac with Codex signed in: start a real child under B with `planQueueLiveTestChildCall({callerInstanceId: B, tool: 'start', args: {provider: 'codex', task: 'Say hello.'}})`. (6) As caller C run `planQueueLiveTestChildCall({callerInstanceId: C, tool: 'start', args: {provider: 'gemini', task: 'x'}})`. (7) `{action: 'status'}`, `listInstances`, and the copy's `app.log` lines from `PlanQueueLivetestChildOrphan` and `PlanQueueLivetestChild`.
- Expected: step 6 is refused with "Cannot start a hardened test child: ..." (the provider is not allowed), yet in step 7 the orphan child's `status` is `removed` (ending a session deletes it, so the control reports a stand-in it made that is no longer a session as `removed`; `listInstances` no longer has it either), callers B and C (and the real child under B, if made) are still live, and `ownerPresent` is false for the orphan only. The log shows the orphan's creation and re-making (`PlanQueueLivetestChildOrphan`) and its ending (`PlanQueueLivetestChild`: `Live-test child ended`, `reason: 'owner gone or ended'`, the orphan's `childId`).
- Why deferred: needs the rebuilt copy of the app and a real stop and start of it, which a unit test cannot do.

> Passed (2026-12-22)

## Evidence run — 2026-12-22

Result: **passed**. No defect found, no code changed.

Copy: test Mac (`ct-test-mac`), dev mode, port 9814, data `/tmp/aio-lt-queue-a326ea95`, tree `4edf47b3bbe6043c064e41990a60c4768169ec92` (the tree of branch `queue/capability-cceafec5-6896-4a66-26ea95` at `4b2f148a5`). Driven over CDP with focus emulation on. Times are UTC.

| Step | Observed |
|---|---|
| Setup | Parent `cpaso4dus` (`createInstance`, Claude). Fixture `c33d0f37-2f22-4d1c-8171-d025b28fbe3c`, run `2986a283-5c48-48af-ba3a-20794a1d18f0`, `kind: 'livetests'`, `runStatus: 'running'`. Routing is objects, not names: `{workers: [{provider: 'claude'}], verifiers: [{provider: 'antigravity'}]}`. |
| 1 | `make` (10:35:02): child `id51j4u87`, owner `retired-owner-5ef2c83b-ccdb-48a1-84e0-9e0b2f2df46c`, `ownerPresent: false`, status `initializing`, then `idle`. `records: 1`. |
| 2 | `dev-app.js stop` then `start` with the same `--data` (10:35:18 to 10:35:30, then rebuild). `planQueueLiveTestFixtureList()` still listed the fixture, run `running`. |
| 3 | `status`: `records: 1`, `children: []`. |
| 5 (first half, see note) | Caller B `itvxhyn1w`. Under B, two real hardened children started: Claude `clg51m9ou` and Codex `xffh1lwtr` (10:37:24.74). |
| 4 | `restore`: `restored: 1`, child `iaa52eg14` with the same owner id as step 1, `ownerPresent: false`, then `idle`. |
| 5 (second half) | Caller C `iv8c8rixu`. Just before step 6 the orphan `iaa52eg14` was still listed `idle` and the run was `running`. |
| 6 | 10:37:24.84, `start` as C with `{provider: 'gemini', task: 'x'}`: refused, "Refused: Cannot start a hardened test child: Hardened mode is not supported for Gemini yet. Start this session without hardened mode, or use Claude. Do not retry unless the reason above has changed." |
| 7 | Orphan `iaa52eg14` status `removed`, `ownerPresent: false`, absent from `listInstances`. B, C, both of B's children and the queue's worker session were still listed. At 10:38:16 both children were `idle`, hardened, owned by B, and had replied ("Hello ..." to "Say hello."). |

Copy's `app.log`, lines from the two subsystems (the two `Live-test child started` lines for B's children left out):

```
10:35:02.281 PlanQueueLivetestChildOrphan  Live-test restart orphan made  childId=id51j4u87 ownerId=retired-owner-5ef2c83b-…
10:37:24.749 PlanQueueLivetestChildOrphan  Live-test restart orphan made  childId=iaa52eg14 ownerId=retired-owner-5ef2c83b-…
10:37:24.849 PlanQueueLivetestChild        Live-test child ended          childId=iaa52eg14 ownerId=retired-owner-5ef2c83b-… reason="owner gone or ended"
```

That is the only `Live-test child ended` line in that log, so the reaper ended nothing else.

Note on step order: the written order (restore, then start a real child under B, then step 6) would not test step 6, because B's `start` also reaps orphans and would end the stand-in first. The real children were therefore started after step 3 and before `restore`, so the refused `start` in step 6 is what ended the orphan.

Cleanup: orphan `clear` (`records: 0`), callers B and C removed, fixture removed (run cancelled, 1 job discarded), remaining sessions terminated (`listInstances` empty), copy stopped, data folder removed from the test Mac (confirmed gone, no process naming it).
