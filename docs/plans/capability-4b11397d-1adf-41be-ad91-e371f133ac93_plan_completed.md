# Capability repair 4b11397d-1adf-41be-ad91-e371f133ac93

## Status

On main: yes (this landing commit)
Active. Built, round 3 fixes done, awaiting the checker's runtime probe. `worker-start --tls --test-browser` gives the disposable PC worker its own Chrome for Testing, its own native-host registry entry (`..._relay_test_<hash>`) and a private extension copy that connects to that one host only. The worker is now also isolated from the PC's real Claude and Codex sign-ins (a browser-only start sets `isolatedProviderState`; a join requires the same). Stop and a killed worker's cleanup delete a test key only when its manifest path, resolved (no `..` escape), lies inside the fixture folder. A test browser asked for in the installed (default) home now starts no relay and runs no registration check or repair, so nothing is written before the refusal. Not done by me: the end-to-end run on a test-Mac copy with the PC worker (checker does it). Evidence: the history file beside this plan. A repaired control never marks its originating check passed.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "windows-disposable-browser-gateway-relay",
  "check": "Check 4 / Codex device-login handoff check 1: preflight the Windows Browser Gateway and fill the device login on a shared tab while both worker links to the owned copy are certificate-validated.",
  "requiredAction": "Connect an isolated Windows Browser Gateway browser and extension relay to the owned test Mac copy over a certificate-validated link, then preflight a shared Windows tab through that copy.",
  "platform": "windows",
  "provider": "codex",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Discover the Browser Gateway preflight, remote worker health and owned browser controls",
      "observedAt": 1797446817697,
      "result": "The orchestrator registry does not expose browser.health or browser_preflight as orchestrator tools (Mcp error: -32000: Unknown orchestrator tool). list_remote_nodes shows both browser computers connected with active extension relays at 0.2.69. No disposable test browser was reported for either node on this coordinator; the existing Windows relay belongs to its regular worker."
    },
    {
      "operation": "Read the current verified Windows worker start and receipt",
      "observedAt": 1797446817697,
      "result": "Repair 757e8502 is on main (8f44ce766), superseding the live-test status for check 7(a). scripts/remote-checks/dev-app.js:191-199 and :1489-1517 verify TLS and a live node on the owned copy, but the disposable Windows worker deliberately has no Browser Gateway relay; Windows Chrome native-host registration is machine-wide."
    },
    {
      "operation": "Trace device-login start and fill to the worker connection gates",
      "observedAt": 1797446817697,
      "result": "src/main/browser-gateway/browser-device-login-operation.ts:84 and :162 require separate current confidential connections for the sign-in node and the selected browser node. A verified Windows sign-in worker by itself cannot satisfy the browser-node gate."
    }
  ],
  "alternative": "The test Mac's isolated Chrome route changes the source acceptance, which explicitly requires Windows. The installed Windows relay is connected to its existing coordinator. Repointing it or taking over its registration could disrupt live work and is outside this test; check 7(a)'s separate worker-only test can use the landed TLS route in its owning queue item.",
  "expectedResult": "A disposable Windows relay on the owned copy passes Browser Gateway health and preflight on a shared test tab, and the copy reports a current confidential connection for that browser node. The installed relay stays healthy through setup and cleanup. The original real sign-in and consent still require the original check and its approval card.",
  "implementation": "Provide an owned Windows browser test route through an isolated worker environment or a separately registered test native host. Reuse the landed Windows TLS worker route. Prove a harmless shared test tab through the copy with its verified connection, verify the installed channel retains its registration and health, and verify complete cleanup. Keep existing per-operation approval and encryption checks in force.",
  "repairRepository": "/Users/suas/work/orchestrat0r/ai-orchestrator"
}
</capability_evidence>

## Refined design (round 1)

Reproduction: `src/worker-agent/worker-test-browser.ts:76` refuses every Windows worker with `test_browser_windows_registry_is_machine_wide`; `workerTestBrowserNativeMessagingDir` returns undefined on win32; `remote-run.sh` `WINWORKER_PS` gives the disposable PC worker no browser or extension. The PC's registry holds the real worker's `...relay` and `...relay_home_base` keys (read-only listing, 18 Dec 2026), so a second worker may not reuse either name.

Route: a disposable Windows worker with a test browser registers its own, uniquely named native host (`com.ai_orchestrator.browser_gateway_relay_test_<12 hex of home hash>`) under HKCU `NativeMessagingHosts`, loads a private copy of the extension whose third bridge name is rewritten to that name, and removes the key, the copy and every process it started on stop. Chrome for Testing 159 reads this registry root and runs a uniquely named host from a temp folder (earlier spike on the PC, not mine).

Files: `worker-home.ts` (host name, manifest dir on win32), `worker-test-browser.ts` (allow win32, extension copy, key removal, taskkill and command line on Windows), `worker-agent.ts` (host name), `browser-extension-native-runtime.ts` + `extension-relay-native-registration.ts` (explicit allowance for the temp-folder guard), `remote-run.sh` (`--test-browser`: Chrome for Testing, extension copy, config, chrome.exe cleanup, key cleanup, installed-key before/after), `dev-app.js` (`worker-start --test-browser`, readiness read from the copy), runbook rows, specs.

Acceptance: refusal of default home, stable Chrome, an extension without the bridge constant; the real keys are never named or written; stop and a killed worker's folder removal delete only keys whose manifest lies in the fixture; receipt shows installed key and manifest unchanged and the node's `testBrowser.state` `running`.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks (done; the plan stays open). Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Runtime probe (for the checker)

Use the reviewed checkpoint. All on the test Mac copy plus the PC; use the rows in the capability-repair runbook for the copy and the verified link.
1. `node scripts/remote-checks/dev-app.js start --mac --port <p> --data /tmp/aio-lt-capwin`; `shell --port <p> 'node scripts/remote-checks/disposable-worker.js prepare --port <p> --coordinator-port <n> --tailnet-address <Mac address>'`; stop and start with the same `--data`; issue a pairing token in the copy.
2. Before: note the PC's real entries (`list_remote_nodes` for windows-pc: `extensionRelay` registration `ok`, socket and manifest path).
3. `dev-app.js worker-start --port <p> --coordinator-port <n> --tls --test-browser < token`. Expect exit 0 and a receipt whose `testBrowser` has `state: running`, `sharedTab: shared`, `signedIn: false`, a `hostEntry` named `com.ai_orchestrator.browser_gateway_relay_test_<12 hex>`, `installedRelayUnchanged: true`, plus `verifiedTls: true`.
4. In the copy, Browser Gateway health and preflight against computer `lt-disposable-windows-worker` and its shared tab (`http://127.0.0.1:<port>/`): both pass. Read back that the copy lists the node with a current confidential connection.
5. `list_remote_nodes`: windows-pc still `connected`, registration `ok`, `lastExtensionContactAt` still moving.
6. `worker-stop --port <p>`: `processGone`, `folderGone`, `registryGone` true, `installedRelayUnchanged` true, node revoked; then `disposable-worker.js stop --port <p>` and `dev-app.js stop --port <p>`.
Report the launch receipt and these observations through `plan_queue_report_capability_probe`. If the fetch of Chrome for Testing or the browser start fails, record the exact reason: the likely causes are named in the history file.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Check 4 / Codex device-login handoff check 1: preflight the Windows Browser Gateway and fill the device login on a shared tab while both worker links to the owned copy are certificate-validated.",
  "expectedResult": "A disposable Windows relay on the owned copy passes Browser Gateway health and preflight on a shared test tab, and the copy reports a current confidential connection for that browser node. The installed relay stays healthy through setup and cleanup. The original real sign-in and consent still require the original check and its approval card."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-4b11397d-1adf-41be-ad91-e371f133ac93_plan_history_d266d6e43517756ffe7f8d3e0ac91453c698f4bc662a18dd7a25431d32002c3d_completed.md`.
