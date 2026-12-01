# Capability repair 9f77bcbf-550b-4a3b-8f92-b7553bbbbb52

## Status

On main: yes (this landing commit)
Active. Built and reviewed in the queue worktree: a worker started from a non-default home can launch its own isolated Chrome for Testing with the extension, with its relay manifest in that browser's own profile folder (`src/worker-agent/worker-test-browser.ts`). Refused on the default home, on Windows (machine-wide registry; the PC already holds a real `_home_base` key) and for stable Chrome. Checks and one independent review passed; see the history file. Remaining: the checker's runtime probe on the test Mac, recorded in the `_livetest.md` beside this plan (runbook section "A test-owned browser relay on a disposable worker"), then rerun of the originating check.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "worker-browser-relay",
  "check": "Browser relay preflight through a test-owned worker (Browser Gateway hardened startup, section 1)",
  "requiredAction": "Enable a test-owned browser relay on a disposable worker so gateway discovery, health, preflight and tab list can run against that node only",
  "platform": "macos",
  "provider": "codex",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Read the disposable worker's reported capabilities after pairing",
      "observedAt": 1796083200000,
      "result": "hasExtensionRelay false, browser automation off, hasBrowserMcp false."
    },
    {
      "operation": "Considered install_test_browser_extension",
      "observedAt": 1796120000000,
      "result": "It installs a branch build of the extension onto an existing browser node under a lease; it does not give a disposable worker its own browser or relay."
    }
  ],
  "alternative": "A worker heartbeat is not browser readiness; hardened Codex forwarder roots and log were verified without a relay.",
  "expectedResult": "Relay reported ready by its own preflight, repeated discovery, health, preflight and tab list twice, forwarder log lines read.",
  "implementation": "Add a documented way to start a test-owned browser with the extension relay on the worker computer for a disposable worker, with ownership marking and guaranteed teardown; expose its relay state through the worker's capability report.",
  "repairRepository": "/Users/suas/work/orchestrat0r/ai-orchestrator"
}
</capability_evidence>

## Design (refined before coding)

Reproduction (1 Dec 2026): `list_remote_nodes` shows only the two real workers (each with its own relay); no disposable worker is connected. Existing route `dev-app.js worker-start` is Windows-only and its config never enables `extensionRelay`. On the PC, Chrome is stable 158 (ignores `--load-extension`) and the registry already holds all three Harness native-host keys including `_home_base`, so a disposable Windows worker would take over a real key and its test browser would also reach the real worker's relay. Windows is therefore refused, not worked around.

Smallest bounded control: worker config `extensionRelay.testBrowserPath` (file only; the coordinator's `config.update` schema cannot carry it). When set, on a non-Windows worker with a non-default home, the worker (1) writes its relay native-host manifest into `<home>/test-browser/profile/NativeMessagingHosts` (Chrome reads that folder only for a browser whose user-data-dir is that profile, so no real worker's manifest is touched), (2) launches that executable headless with that profile and the checkout's unpacked extension, (3) records ownership in `<home>/test-browser/owner.json`, (4) reports `extensionRelay.testBrowser {state, reason}` in its capability summary, and (5) stops the browser and deletes the folder on shutdown, and on the next start kills only a leftover whose command line names this profile.

Refusals (each a stable reason string): default home, Windows, relative path, missing executable, stable Google Chrome, no extension folder.

Files: `worker-home.ts` (paths), `worker-config.ts` (field), `worker-test-browser.ts` + spec (new), `worker-agent.ts` (wire), `worker-extension-relay.ts` (summary), `worker-node.types.ts` + `node-control-rpc-schemas.ts` (summary field), runbook section.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Browser relay preflight through a test-owned worker (Browser Gateway hardened startup, section 1)",
  "expectedResult": "Relay reported ready by its own preflight, repeated discovery, health, preflight and tab list twice, forwarder log lines read."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-9f77bcbf-550b-4a3b-8f92-b7553bbbbb52_plan_history_d4ff5998a92aabd19cdc76f97a7653d7cdc5338f0fc6b25704893e14f53d3121_completed.md`.
