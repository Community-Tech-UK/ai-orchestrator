# Capability repair 9a27dc62-d9b8-4f36-9efe-532d4c69d047

## Status

On main: yes (this landing commit)
Built, awaiting independent review and runtime probe. `electronAPI.liveTestTestMac` (live-test copies only): `set {nodeName}` stages a stand-in test Mac in the copy's profile, `status {automationId?}` reads it and a job's placement, `clear` removes it. Jobs are made with the ordinary `automationCreate`. Reproduction was by reading the call path only (no app driven); the checker's probe is the runtime proof. Typecheck, spec typecheck, lint, builds and targeted tests pass. Next: the checker probes it on the PC or test Mac, then the coordinator reruns LT-B1a to LT-B1c. Deferred checks: [_livetest.md](capability-9a27dc62-d9b8-4f36-9efe-532d4c69d047_plan_livetest.md). Round evidence: [_history.md](capability-9a27dc62-d9b8-4f36-9efe-532d4c69d047_plan_history_65824400e1b76976c2dcc8935f801c3efc81d3a7040f96800079c78f98316400_completed.md).

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "form-made-automation-in-installed-app",
  "check": "LT-B1a to LT-B1c: create a scheduled job the way the Automations form does and watch it run on, wait for, or stay off the test Mac",
  "requiredAction": "Create an automation with no execution authority attached in the installed app and read where its session ran",
  "platform": "macos",
  "provider": "claude",
  "classification": "capability",
  "attempts": [
    {
      "operation": "create_automation (orchestrator tool) in a scratch folder, provider claude, one-off at 21:23:30 UTC, then read app.log and the run output",
      "observedAt": 1796678610000,
      "result": "Ran on this Mac: Resolved execution location type local, no DefaultComputerPlacement line, no 'Running on this Mac' transcript line. Source shows the tool sets executionAuthority, which automationPrefersOtherComputer treats as 'never asks'."
    },
    {
      "operation": "Looked for another route into the installed app: Harness is hard-denied for Computer Use and has no debugging port",
      "observedAt": 1796678700000,
      "result": "No agent-reachable way to save a form-made job; update_automation without caller metadata is not available to a session."
    }
  ],
  "alternative": "Production automations made by agents are outside the rule by design; unit specs (41 tests) cover the rule but are not live evidence.",
  "expectedResult": "A form-equivalent job runs on the test Mac (B1a), waits with the reason when it is away (B1b), and in a Git repository stays here with the stated line (B1c).",
  "implementation": "Add a test-owned way to create an automation without execution authority in a Harness copy that has a test Mac (for example a dev-app.js option that starts the copy with its own AIO_REMOTE_CHECKS_DIR naming a signed-in worker, and an electronAPI/CDP path to create the job as the form does), or a narrowly gated orchestrator-tool flag for live tests that marks a job as form-equivalent. Test: job runs on the named worker, waits when it is paused, stays with the reason in a repository; cleanup removes the job and worker."
}
</capability_evidence>

## Refined design (as investigated)

Reproduction, from source (no app was driven): `electronAPI.automationCreate` (`automation.preload.ts`, `automation-handlers.ts`) already saves a job exactly as the form does (no `executionAuthority`), so a dev-app copy reached over CDP can create one. What a copy lacks is a test Mac of its own. `automationComputerRule` (`automation-computer-preference.ts`) reads `readTestMachines()` from `remoteChecksDir()` (`test-machine-file.ts`), i.e. the computer's real `~/.ai-orchestrator/remote-checks/config.json`: on this Mac that is James's real file (and `computersSetUseThisMac` would rewrite it), on the test Mac there is none ("no test Mac is set up"). `computersChangeTestMachine` and `computersSetUseThisMac` refuse when no file exists. The orchestrator tool path always sets `executionAuthority` (`enforceAutomationAuthority`), so it can never reproduce the form; it stays unchanged.

Smallest bounded control: a live-test-copy-only IPC `electronAPI.liveTestTestMac({action})`:
- `set {nodeName}`: makes a stand-in test Mac in `<profile>/live-test-remote-checks/config.json` (fixed host `live-test-stand-in`, platform darwin, `useThisMac:false`, the given worker node name), and points this copy's `remoteChecksDir()` at it. The real file is never read or written while armed; `nodeName` need not be connected (that is how B1b "away" is made).
- `status {automationId?}`: armed state, stand-in machines, `useThisMac`, whether the named worker is connected; with an automation id also the placement the rule gives it (`prefersOtherComputer`, rule, wait reason) from the same functions the runner uses.
- `clear`: removes the folder and un-points. In-memory only, so a restart clears it too; `set` always starts from a fresh folder.
Refused: any app that is not a live-test copy (no handler), extra fields, bad `nodeName`. Files: `src/main/computers/live-test-test-mac.ts` (+spec), `test-machine-file.ts` (`remoteChecksDir`), `src/main/ipc/handlers/live-test-test-mac-handlers.ts` (+spec), contracts channel and schema, preload domain, `ipc-main-handler.ts`, generated files, runbook row, `_livetest.md` for the runtime probe.

## Implementation and acceptance

- [ ] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "LT-B1a to LT-B1c: create a scheduled job the way the Automations form does and watch it run on, wait for, or stay off the test Mac",
  "expectedResult": "A form-equivalent job runs on the test Mac (B1a), waits with the reason when it is away (B1b), and in a Git repository stays here with the stated line (B1c)."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
