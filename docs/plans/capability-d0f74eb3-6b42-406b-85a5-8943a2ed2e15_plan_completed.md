# Capability repair d0f74eb3-6b42-406b-85a5-8943a2ed2e15

## Status

On main: yes (this landing commit). Closed on 29 December 2026.
Built and checked by the worker (29 December 2026, round 10: fixed both findings from verification round 1); waiting for independent review and the checker's runtime probe.

- Done: `list_remote_nodes` gives each paired computer `planQueueJobs` (read only). A computer's sign-in list is read through the schema
  `node.register` uses, so a malformed list is dropped and every computer is still listed.
- Rounds 4 and 6: a broken Plan Queue computers file or test machine settings file is named by full path in `planQueueJobsError`, text never repeated.
- Rounds 7 and 8: kept main's tool-list ceiling; raised two file-size ceilings main's c9af66fc1 outgrew.
- Round 10: a computer whose pairing was just removed (still connected in the 30 s grace) is no longer a Plan Queue computer, so it gets no block and no job; a file that can't be opened at all (for example EISDIR) is named by path.
- Checks (round 10): six related spec files pass (Windows PC); generators unchanged; `npm run checks` all seven pass (Windows PC).
- Next: the checker's capability probe ("Refined design"), then the coordinator reruns the originating check on an installed build.
- Decision: no control turns the switch on, signs an account in or starts a run; those stay where they are.
- Open: the installed PC worker refused `claudecomtech-7e12` as not signed in (25 December). Which accounts it holds shows once the installed app is rebuilt.
- Evidence: [history](capability-d0f74eb3-6b42-406b-85a5-8943a2ed2e15_plan_history_c1a84ad1ab83d4078036dbe80571c57a8cee8d7f07e87301ad678cd9f10fb3b7_completed.md), rounds 4 to 10.

A repaired control never marks its originating check passed.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "installed-windows-queue-job-setup",
  "check": "Settings, Computers, the Windows PC: turn on \"Plan Queue jobs\", then choose \"Check\" beside this repository.",
  "requiredAction": "In the installed Harness, turn on Plan Queue jobs for windows-pc, press Check, sign the PC in to the Claude account jobs use, and start checks 2 and 5 from a session the queue did not start.",
  "platform": "windows",
  "provider": "claude",
  "classification": "setup",
  "attempts": [
    {
      "operation": "Read the installed queue-job-computers.json",
      "observedAt": 1798092700000,
      "result": "Jobs are on for the test Mac only; no entry for windows-pc."
    },
    {
      "operation": "Start a read-only live-test child session on windows-pc",
      "observedAt": 1798092610203,
      "result": "Refused: the Claude account it was placed on is not signed in on that node."
    }
  ],
  "alternative": "The same flow was checked earlier on a disposable Windows worker joined to a test-Mac copy; that does not cover the installed worker.",
  "expectedResult": "The project check passes on windows-pc and a queue job can be placed there.",
  "implementation": "No code change proposed; this is setup in the installed Harness and on the PC."
}
</capability_evidence>

## Refined design (worker, round 1)

Reproduction (25 December 2026):

- `list_remote_nodes`: `windows-pc` connected, build `593ff449f`. No queue-job ability, sign-ins, "Plan Queue jobs" switch or project checks.
- Installed `queue-job-computers.json` (read only): `windows-pc` now takes jobs (6 at once) and this repository's check passed there on 24 December.
  The turn-on and Check halves of the gap have happened since it was reported.
- `plan_queue_livetest_child_start` (`node: windows-pc`, Claude): refused, `claudecomtech-7e12` "is not signed in on this node".
- The queue's job-placement history never names the PC; jobs went to `ct-test-mac`.

The missing agent action is reading whether the queue can place a job on a computer. The rest stays where it is: the switch is a person's
(`queue-job-computers.ts`), sign-in is a credential step, and a queue worker may not start a queue run. No control is added for those.

Control (read only): each computer in `list_remote_nodes` gains `planQueueJobs`: `label`, `queueJobs` (absent when unreported), `takesJobs`,
`paused`, `jobsAtOnce`, `signIns` (account id and state as placement reads them; never the address; absent until reported), `claudeToken`,
and `projectChecks` (project key, `ok`, `checkedAt`, `revision`, `failure`, `summary`). An unreadable settings file leaves the list working
and returns `planQueueJobsError`.

Files: new `src/main/app/remote-node-tool-list.ts` (the list mapping moved out of `orchestrator-tools-step.ts`, which is at the 700-line
limit), its caller, the result types in `orchestrator-tools.ts`, one sentence in `orchestrator-tool-copy.ts`, a runbook row, and specs.

Acceptance:

1. A paired computer's block matches the saved switch, limit, pause and project checks the Computers page shows.
2. A sign-in's state is what `nodeSignInState` gives placement, one-year token included; no address, expiry or path appears.
3. Nothing is written, the tool still takes no arguments, and an unpaired computer gets no block.
4. A disconnected computer reports no ability or sign-ins, only the saved choices and past checks.
5. A broken settings file is named in `planQueueJobsError`; the computers are still listed.
6. Cancellation and cleanup do not apply: the read creates nothing.

Capability probe for the checker: in a copy built from the checked tree on the test Mac (`--needs claude`), join a disposable worker
(`disposable-worker.js`, campaign runbook). Run `npm run build:aio-mcp-dist` in the copy before making a session, or it gets no Harness tools.
Call `orchestrator_tools.list_remote_nodes` as that session over its socket (campaign runbook recipe) and see the worker's `planQueueJobs` with
`takesJobs: false`; from the page, `computersChangeQueueJobs({nodeId, change: {takesJobs: true}})`, call again and see `takesJobs: true` with
`queueJobs: 1`. Stop the worker and the copy.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Settings, Computers, the Windows PC: turn on \"Plan Queue jobs\", then choose \"Check\" beside this repository.",
  "expectedResult": "The project check passes on windows-pc and a queue job can be placed there."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
