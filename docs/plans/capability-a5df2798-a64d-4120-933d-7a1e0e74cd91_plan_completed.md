# Capability repair a5df2798-a64d-4120-933d-7a1e0e74cd91

## Status

On main: yes (this landing commit)
Implemented in the queue worktree; awaiting independent review and the runtime probe. Done: live-test-copy-only control `electronAPI.liveTestBrowserChromeControl` that closes a loopback fixture tab inside a disposable worker's test browser (`close-tab`) or stops the extension's service worker (`stop-service-worker`), over the worker's private DevTools pipe; coordinator and worker both enforce ownership; unit tests and all required checks pass (re-run after merging main, round 4). The control and main's shared-tab step now share one DevTools pipe, with separate command-id ranges so replies never cross. Not yet proven against a real Chrome. Probe round 2 found the closed tab still listed with `status: closed`; that is the gateway's designed result for a tab Chrome closed (rows are kept, never deleted), so the acceptance said "gone" wrongly and is now worded as `closed`, not touched before the inventory, and not matched by `find_or_open`. No code change. Next: checker re-probes on `ct-test-mac` per the `_livetest.md` (Windows has no test browser), then the coordinator reruns the originating check (its "gone from the list" wording needs the same reading). Round evidence: the `_history.md`. A repaired control never marks its originating check passed.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "browser-lock-release-and-chrome-tab-control",
  "check": "2. A closed protected tab disappears, including the last tab (Stage 2); 4. Written-value checks survive an extension restart (Stage 4)",
  "requiredAction": "Close a tab inside Chrome on a browser computer and stop the extension service worker, without a person at the machine",
  "platform": "windows",
  "provider": "browser-gateway",
  "classification": "capability",
  "attempts": [
    {
      "operation": "browser.close_tab on a protected MultiQuote tab on windows-pc",
      "observedAt": 1796698383651,
      "result": "Closed through the gateway; row stays listed as closed. That is not a close made inside Chrome."
    },
    {
      "operation": "Look for an agent route to chrome://serviceworker-internals or an extension reload on windows-pc",
      "observedAt": 1796698436498,
      "result": "None found in the gateway tools; computer-use is not granted for that machine and a reload clears session storage, so it is not the same test."
    }
  ],
  "alternative": "A person at the PC closes the tab and stops the service worker.",
  "expectedResult": "A tab closed in Chrome leaves list_targets after the 30 second inventory; the site still releases after a service worker restart without recover_secret_observation.",
  "implementation": "Add a test-only gateway command (disposable browser profile only) that closes a tab through chrome.tabs.remove from the extension and stops the service worker via chrome.runtime.reload on a test-owned browser, with ownership checks and cleanup."
}
</capability_evidence>

## Reproduction and refined design (round 1)

**Reproduced from source (call path), not from a production app.** `browser.close_tab` (`browser-close-tab-operations.ts` `executeClose`) sends the extension a `close_tab` command and then calls `extensionTabStore.detachTab`, so the row is removed or marked closed by the gateway itself; Chrome's own `tabs.onRemoved` and the 30 second inventory are never the thing that removes it. Nothing in the gateway tools, `install_test_browser_extension` or the orchestrator tools stops an extension service worker: `chrome.runtime.reload()` (the only in-extension route) clears `chrome.storage.session`, which is the state Stage 4 tests, and an extension cannot end its own idle worker while its native port is open. A real stop needs the browser's DevTools protocol (`ServiceWorker.stopWorker`), which keeps session storage. Only a worker with its own test browser (`WorkerTestBrowser`, disposable home, non-Windows, never stable Chrome) can offer that safely.

**Chosen control.** Two actions on a disposable worker's test browser, driven by the worker over a private `--remote-debugging-pipe` (fds 3 and 4, so no TCP port and no other process can attach):
1. `close-tab`: closes one page inside Chrome with CDP `Target.closeTarget`, which is what a person closing the tab does (`tabs.onRemoved` fires, the gateway row is untouched until the next inventory). The coordinator resolves the shared tab, requires a loopback fixture URL, and the worker requires exactly one page target with that URL.
2. `stop-service-worker`: attaches to a page, `ServiceWorker.enable`, finds the extension's `chrome-extension://.../background.js` version, `ServiceWorker.stopWorker`, waits for it to report stopped, disables and detaches. The worker restarts on its next alarm (30 s), as after an idle stop.

Files (all in this worktree):
- `src/main/remote-node/test-browser-control-rpc.ts` (new): wire schemas and constants for method `browser.testBrowser.control`; added to `worker-node-rpc.ts` `COORDINATOR_TO_NODE`.
- `src/worker-agent/worker-test-browser-cdp.ts` (new): minimal NUL-delimited CDP client over the pipe (send, events, timeouts, closes on pipe end). `worker-test-browser.ts`: launch with the pipe, `control()` accessor; absent when not running or the pipe is gone. `worker-rpc-dispatcher.ts` + `worker-agent.ts`: handle the method, service scope only.
- `src/main/browser-gateway/browser-live-test-chrome-control.ts` (new): coordinator rules (shared tab on a remote node, node reports `extensionRelay.testBrowser.state === 'running'`, loopback http(s) tab, connected node), calls `sendServiceRpc`, returns a small result with no URL echo or page text. `browser-gateway-service.ts`: `getSharedTabForLiveTestChromeControl`.
- `src/main/ipc/handlers/live-test-browser-chrome-control-handlers.ts` (new), registered from `registerBrowserGatewayHandlers` only when `isHarnessLiveTest()`; channel `browser:live-test-chrome-control`, schema in `browser-input-controls.schemas.ts`, preload `liveTestBrowserChromeControl`; `npm run generate:ipc` and `generate:architecture`.
- Tests: CDP client, test-browser launch and control, dispatcher, coordinator rules (every refusal), handler registration only in a live-test copy, schemas.
- Docs: runbook row in `livetest-capability-repair-runbook.md`; probe recipe in the `_livetest.md` beside this plan.

Acceptance (probe on `ct-test-mac` with a disposable worker and test browser): open two loopback fixture tabs; `close-tab` one; straight after, its `browser.list_targets` row is NOT `closed` (the gateway did not touch it, unlike `close_tab`, which marks it at once); within about 35 s the next inventory turns it into `status: closed` (the gateway's existing "Chrome closed this tab" state, which is how every pruned tab is listed: `BrowserTargetRegistry.markClosed` keeps the row, see `browser-extension-tab-store-inventory.spec.ts`), and it is no longer an open tab (`find_or_open` on its address opens a new tab instead of matching it); close the last fixture tab too (about:blank keeps the browser alive) and see the empty inventory mark it `closed` the same way; `stop-service-worker` returns `stopped`, the extension reconnects within about 35 s with the same `chrome.storage.session` contents (a protected-origin marker still present); refusals: a non-fixture tab, a node without a test browser, a stale target id.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives. (Call path, permissions and alternatives inspected from source; the missing action is also recorded by two remote runs in the originating livetest doc. The independent probe covers a runtime reproduction.)
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "2. A closed protected tab disappears, including the last tab (Stage 2); 4. Written-value checks survive an extension restart (Stage 4)",
  "expectedResult": "A tab closed in Chrome leaves list_targets after the 30 second inventory; the site still releases after a service worker restart without recover_secret_observation."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-a5df2798-a64d-4120-933d-7a1e0e74cd91_plan_history_8248a9221c31fd27127b9bc53462d6c9f04b511a1113b42b108b4d7d360ef8d6_completed.md`.
