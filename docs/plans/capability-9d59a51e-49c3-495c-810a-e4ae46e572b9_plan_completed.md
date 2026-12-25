# Capability repair 9d59a51e-49c3-495c-810a-e4ae46e572b9

## Status

On main: yes (this landing commit). Closed on 25 December 2026.
Implemented; all verifier findings fixed (rounds 1 and 2); gates pass. Waiting for independent review and the checker's probe (the last open item).
Done: `approve_tools` gives a hardened Claude child five browser tools; the gateway holds it to them and to `windows-pc` / `ct-test-mac`, passes on the approved computer's node id (never its name) and looks tabs up by profile and tab. A tab listing pinned to a worker no longer reads this Mac's managed browser, even when it names a profile. `disposable-worker.js` gained `--as-test-mac` and `--sign-in-tab`, so the probe needs no real browser computer. Rehearsed on a test-Mac copy (before the listing fix).
Next: checker follows the throwaway-test-browser row in `docs/plans/livetest-capability-repair-runbook.md` (in this job's branch). A tab closes only if it holds a filled value (`stand-in-fill`).
Decisions: browser grants go to the local hardened child only; the gateway's allowed computer list is unchanged.
Evidence: the `_history.md` file beside this plan.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "livetest-child-gateway-session",
  "check": "3. Stale protected tabs are cleared (Stage 3): ending a session closes the tab it opened, then a new session reads the site",
  "requiredAction": "Start a second disposable session that is allowed to call the Browser Gateway tools against windows-pc, fill a login, then end it from the queue worker",
  "platform": "macos",
  "provider": "claude",
  "classification": "capability",
  "attempts": [
    {
      "operation": "plan_queue_livetest_child_start (hardened, claude) with a task to open a portal sign-in via browser_find_or_open",
      "observedAt": 1797871420000,
      "result": "Child stopped at the first gateway call: needs approval and Harness cannot ask for it while the session runs on its own; no tab opened."
    },
    {
      "operation": "plan_queue_livetest_child_start with node ct-test-mac (unjailed claude)",
      "observedAt": 1797871533000,
      "result": "Session status error: could not start; no tab opened."
    }
  ],
  "alternative": "The pre-fill 15 minute clean-up and blocked-read wording were proved from the worker's own session; the session-end close (closeEndedSessionTabs) is covered only by unit tests.",
  "expectedResult": "A child opens a MultiQuote or In-Tend sign-in on windows-pc, fills it and is removed; within the gateway's end-of-session handling the tab shows status closed and a new session reads the site with no approval.",
  "implementation": "Let plan_queue_livetest_child_start take an approve_tools value for the browser gateway tools used in this check (find_or_open, request_credential_access, query_elements, fill_credential, list_targets), restricted to computers the queue may use, and make the ct-test-mac unjailed child start reliably; test that the child's end triggers closeEndedSessionTabs."
}
</capability_evidence>

## Reproduction and refined design (round 1)

Reproduced on the running app (21 Dec 2026): (a) `plan_queue_livetest_child_start` schema accepts only `install_test_browser_extension` / `restore_test_browser_extension` in `approve_tools`, so a child cannot be given any Browser Gateway tool; Claude print mode refuses an unlisted `mcp__browser-gateway__*` call instantly, nobody is asked. (b) `node: "ct-test-mac"` child: starts, then the worker refuses the spawn: the default Claude account is not signed in on ct-test-mac. That is a sign-in boundary, not code; and a worker-computer child is always a Linear run session, which `mcp-role-policy.ts` gives no browser server, so it could never call the gateway anyway. Browser grants therefore go to the local hardened child only (existing refusal of `approve_tools` with `node` stays).

Files:
- `src/main/mcp/livetest-child-tool-approval.ts`: add `LIVETEST_CHILD_BROWSER_TOOLS` (`browser.find_or_open`, `browser.list_targets`, `browser.query_elements`, `browser.request_credential_access`, `browser.fill_credential`), `LIVETEST_CHILD_BROWSER_COMPUTERS` (`windows-pc`, `ct-test-mac`), a second metadata key, and readers. `approve_tools` accepts the union; the service stores the two families separately so the orchestrator-tool restriction is untouched.
- `plan-queue-livetest-child.ts` / `plan-queue-livetest-child-tools.ts`: split the list, store the browser grant on the child's metadata, update the tool description.
- `src/main/cli/adapters/adapter-factory.ts` (+ a small per-instance reader): add the granted tools' `mcp__browser-gateway__*` names to Claude `--allowedTools` on every spawn and respawn (same pattern as `isInstanceLinearRun`). Only Claude has a spawn route here; a Codex child is refused a browser grant.
- `src/main/browser-gateway/browser-livetest-child-scope.ts` (new) + `browser-gateway-rpc-server.ts` + wiring in `browser-gateway/index.ts` / `late-runtime-initialization-steps.ts`: for a child with a grant the gateway itself refuses any method outside grant + read tools + forwarder housekeeping, and any request that does not name `windows-pc` or `ct-test-mac` (discovery) or a target on one of them (target-scoped). Never the local Mac, never an unnamed computer, never another node.
- Unchanged and relied on: `closeEndedSessionTabs` already runs on `instance:removed` (`browser-gateway/index.ts`), which `terminateInstance` reaches; credential approval stays the gateway's own policy (a child that cannot get one is stopped, which is the approval boundary).

Acceptance: schema accepts each browser tool and rejects others (`browser.evaluate`, `browser.navigate`, `run_on_node`); a granted child's Claude argv lists exactly those tool names; the gateway refuses (local, unnamed, other computer, unknown/ local target, ungranted method) and allows windows-pc/ct-test-mac; node + browser grant still refused; an ordinary session is unchanged; typecheck, lint, build gates and targeted tests pass; a checker probe on a reviewed build shows a child open a tab on windows-pc, removed, tab `closed`.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "3. Stale protected tabs are cleared (Stage 3): ending a session closes the tab it opened, then a new session reads the site",
  "expectedResult": "A child opens a MultiQuote or In-Tend sign-in on windows-pc, fills it and is removed; within the gateway's end-of-session handling the tab shows status closed and a new session reads the site with no approval."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-9d59a51e-49c3-495c-810a-e4ae46e572b9_plan_history_0f06157f6710568518a4aa9b494b046fad8108c753ad3607941a19e5c029297b_completed.md`.
