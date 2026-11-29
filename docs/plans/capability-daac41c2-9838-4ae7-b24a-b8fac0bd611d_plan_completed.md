# Capability repair daac41c2-9838-4ae7-b24a-b8fac0bd611d

## Status

On main: yes (this landing commit)
Implemented in the queue worktree; waiting for independent review and the runtime probe. Done: `start_session` returns once the CLI is up (status leaves `initializing`), so a long first turn is no longer stopped at 120 s; new `read` and `stop` actions limited to the caller's own lease. Checks: `npm run checks` green earlier; focused specs and typecheck re-run green in round 6. Round 7: the last park (Codex refused the no-tools 20,000-number prompt) is a setup problem, not code. Check 1 of the [livetest](capability-daac41c2-9838-4ae7-b24a-b8fac0bd611d_plan_livetest.md) now has the coordinator's fixture: set `defaultYoloMode` true in the dev copy, then use the `sleep 170` prompt (no no-tools fallback). No code change. Next: checker probes using that fixture. Round evidence: [history](capability-daac41c2-9838-4ae7-b24a-b8fac0bd611d_plan_history_87f0c3acad964bc8a6ac53bddaacd1181b20565d1a9fd5e11d3f740bf7d43ff9_completed.md). Not covered: runtime proof with real Codex/MiMo.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "account-trial-long-first-turn",
  "check": "Run the eight-task pilot: start a fresh ordinary Harness chat session per arm on reserved Claude, Codex and MiMo accounts",
  "requiredAction": "Let account_trial start_session return once the CLI is accepted (not after the first turn finishes), and let the owning worker read and stop its own trial sessions",
  "platform": "macos",
  "provider": "harness",
  "classification": "capability",
  "attempts": [
    {
      "operation": "account_trial start_session, Claude opus, real task prompt, arm folder",
      "observedAt": 1795910460000,
      "result": "Returned an instance id at once; the session ran the task."
    },
    {
      "operation": "account_trial start_session, Codex gpt-6.1-sol, real task prompt, arm folder (twice, then a fresh folder)",
      "observedAt": 1795910560000,
      "result": "Error 'did not start within 120 seconds' each time. App log shows 'Failed to spawn/initialize CLI' when the 120 s race ends, then the session is terminated. The Codex session had already edited files by then."
    },
    {
      "operation": "account_trial start_session, OpenCode xiaomi-token-plan-ams/mimo-v2.6-pro, real task prompt, arm folder (twice)",
      "observedAt": 1795910700000,
      "result": "Same 120 s error and termination. (The bare model name mimo-v2.6-pro is refused with a message naming the xiaomi-token-plan-ams/ prefix.)"
    },
    {
      "operation": "account_trial start_session, Codex, prompt 'Reply with the single word OK', empty folder and a clone of the arm folder",
      "observedAt": 1795910950000,
      "result": "Started at once, so the folder and account are fine."
    },
    {
      "operation": "account_trial start_session, Codex, prompt 'Run sleep 170 then reply DONE', empty folder",
      "observedAt": 1795911300000,
      "result": "Same 120 s error: the wait covers the whole first turn, not just startup."
    },
    {
      "operation": "read_session and ListAgents on the trial session ids",
      "observedAt": 1795911400000,
      "result": "read_session refused (cross-session messaging off); ListAgents lists none of them, so SendMessage cannot reach them. A worker cannot read a transcript, count tokens, audit file reads or stop one session at its deadline."
    }
  ],
  "alternative": "Only Claude arms can be started, so no matched comparison is possible. Starting Codex or MiMo with a trivial prompt and sending the task afterwards needs a second-message route that does not exist for these sessions.",
  "expectedResult": "All three arms of a task start together with the frozen prompt and keep running past 120 s; the worker can read each transcript for the contamination audit and stop a session at its deadline; release still restores policies.",
  "implementation": "In src/main/app/account-trial-wiring.ts confirmSessionStarted waits on instance.readyPromise with START_TIMEOUT_MS=120000 and terminates the instance on timeout. For codex and opencode readyPromise appears to settle only after the first turn (confirm in the adapters' spawn path). Change the wait to settle when the adapter reports the CLI process is up and the account route was accepted (status leaves 'initializing', or a refused-route failure), keeping the refusal-as-error behaviour; do not terminate a session that is merely busy. Add: account_trial actions read {leaseId,instanceId,cursor} returning that session's messages and tool activity (limited to sessions in the caller's own lease) and stop {leaseId,instanceId} for one session. Test with a fake instance whose readyPromise settles after 200 s and a busy-status instance, plus lease-scoping tests. Rebuild and restart are needed before a live probe."
}
</capability_evidence>

## Design (as built)

- `src/main/app/account-trial-wiring.ts`: `confirmSessionStarted` now settles when the status leaves `initializing`, when `readyPromise` rejects (its message is kept), when the status is `error`/`failed`/`terminated` or the instance is gone. Only a session still `initializing` after 120 s is stopped. `readTrialSession` reads a live instance (`getCompleteInstanceMessages`) or, once stopped, the history entry with the matching `originalInstanceId`, through `projectSessionTranscript` (same redaction and caps as `read_session`).
- `src/main/providers/account-pool/account-trial-lease-service.ts`: `readSession` and `stopSession` require an owned lease and an id in that lease's `sessionIds`; any other id, caller or lease gets the same refusal. `stop` keeps the id on the lease.
- `src/shared/types/account-trial.types.ts`, `src/main/mcp/orchestrator-account-trial-tools.ts`: new `read {leaseId,instanceId,view?,cursor?,limit?}` and `stop {leaseId,instanceId}` actions (strict schemas; the owner always comes from the authenticated call). The schema byte ceiling in `tool-schema-budgets.spec.ts` went 90,624 to 91,136.
- Tests: wiring spec (200 s first turn, busy session not stopped, stuck `initializing` stopped at 120 s, background refusal, live and post-stop reads, out-of-lease refusal), lease service spec (scoping, repeat stop, sweep and restart cleanup), tool spec (arguments, rejected shapes).
- Production and approval limits are unchanged: no new way to touch sessions outside a lease, and no change to accounts, policies or permissions.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Run the eight-task pilot: start a fresh ordinary Harness chat session per arm on reserved Claude, Codex and MiMo accounts",
  "expectedResult": "All three arms of a task start together with the frozen prompt and keep running past 120 s; the worker can read each transcript for the contamination audit and stop a session at its deadline; release still restores policies."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
