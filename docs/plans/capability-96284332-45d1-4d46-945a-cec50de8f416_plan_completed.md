# Capability repair 96284332-45d1-4d46-945a-cec50de8f416

## Status

On main: yes (this landing commit)
Active. Built and checked in the queue worktree: `scripts/remote-checks/disposable-worker.js` (landed from the parked 3a7d84e8 work, adapted) now takes `--test-browser`: a worker over verified TLS with its own running test browser and extension relay, signed out. Run for real on the test Mac: `codexDeviceLogin 1`, verified TLS, test browser `running`, extension contact; stop (also after a kill -9) left nothing. Seven gates green; 42 helper tests pass. Not done: signing the browser in to OpenAI (needs the secure credential route and a person's account approval) and the checker's probe ([live-test doc](capability-96284332-45d1-4d46-945a-cec50de8f416_plan_livetest.md)). Evidence: [history](capability-96284332-45d1-4d46-945a-cec50de8f416_plan_history_11cda28fbe834fd2569652010361f71d124811573c7a7b415f987eddaa865bc6_completed.md).

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "route-b-verified-tls-browser-worker",
  "check": "Check 1: the loop signs in a signed-out Codex account",
  "requiredAction": "Join a disposable worker to a live-test copy over a verified encrypted link, where that worker's own node has a browser the Browser Gateway can drive and that is signed in to OpenAI as the test identity",
  "platform": "any",
  "provider": "codex",
  "classification": "capability",
  "attempts": [
    {
      "operation": "dev-app.js start --pc, remote nodes on port 4981, worker-start --codex-login-identity",
      "observedAt": 1796961400000,
      "result": "Worker joined; codexDeviceLogin 1. Coordinator requireTls false (plain ws://); the worker only accepts the device sign-in on an authorized TLSSocket (worker-codex-device-login.ts lease())."
    },
    {
      "operation": "remoteNodeList() for the disposable worker",
      "observedAt": 1796961420000,
      "result": "hasExtensionRelay false, browserComputer false, browserAutomation.enabled false: no browser for Route B to open the device page on."
    },
    {
      "operation": "Looked for scripts/remote-checks/disposable-worker.js in this branch and main",
      "observedAt": 1796961300000,
      "result": "Not present; only on parked branch queue/capability-3a7d84e8-687e-4519-137e36 (ab7d5d335), and it builds the worker on the copy's own computer, not the PC."
    }
  ],
  "alternative": "Joining the installed windows-pc worker to the copy would reconfigure the real worker, which the runbook forbids; a Windows test browser is refused by design.",
  "expectedResult": "remoteNodeList shows a connected node with codexDeviceLogin 1, a verified TLS link and a running test browser; the repair loop's Route B pass can open auth.openai.com on it.",
  "implementation": "Land the disposable-worker.js verified-TLS helper (already built on queue/capability-3a7d84e8) and combine it with the test-owned browser relay on a test Mac worker (shared sign-in tab); document how that worker's browser is signed in to OpenAI as the test identity through the secure credential route. Probe the result with remoteNodeList and a Route B repair pass. Do not reuse the real windows-pc worker.",
  "repairRepository": "/Users/suas/work/orchestrat0r/ai-orchestrator"
}
</capability_evidence>

## Refined scope (as built)

Files: `scripts/remote-checks/disposable-worker.js` and `.spec.ts` (new on this branch; verified-TLS helper from parked branch `queue/capability-3a7d84e8-687e-4519-137e36`, moved onto main's `cdpEvaluate`), `scripts/remote-checks/gateway-balance.js` (exports `installChromeForTesting`, shared pinned Chrome for Testing install), `docs/plans/livetest-campaign-runbook.md` (recipe). New: `start --test-browser [--chrome-path <abs>]` writes the worker-local `browserAutomation` and `extensionRelay.testBrowserPath` config, waits until the node shows browser automation, `hasExtensionRelay` and test browser `running` (a worker-refused browser fails the start with its reason), reports `signedIn: false`; `stop` also ends a browser a killed worker left, only if its command line names the worker's own profile. Refused: Windows, stable Chrome (by the worker), relay socket path over 100 bytes, relative browser path, `--chrome-path` without `--test-browser`. No credential is created, read or typed; the OpenAI sign-in is a separate approval-gated step.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Check 1: the loop signs in a signed-out Codex account",
  "expectedResult": "remoteNodeList shows a connected node with codexDeviceLogin 1, a verified TLS link and a running test browser; the repair loop's Route B pass can open auth.openai.com on it."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
