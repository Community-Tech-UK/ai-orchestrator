# Capability repair 70483d69-1c92-4f60-a7f5-0aa35933fdbd

## Status

On main: yes (this landing commit)
Implemented in the queue worktree; awaiting independent review and the runtime probe. Done: live-test-copy-only control that cuts the owned test-browser worker's relay once the extension acknowledges an in-flight `press_key` (armed over CDP with `electronAPI.liveTestBrowserPressInterruption`), with unit and gateway tests. The press path races the command against the claim's `relayDropped` promise and fails the press, discarding any late result. Decision: relay drop, not tab close, because the extension runs commands one at a time. Verifier round 1 (11 Dec): `browser.set_viewport` failed `browser_tab_viewport_dimensions_mismatch` with a 0x0 read-back on the test browser. Reproduced on the test Mac: the tab was a page script injection cannot read (error page or about:blank), so the read-back was 0x0 although the emulation applied. Fixed in extension 0.2.65: the read falls back to the debugger session. Last park (round 8): ct-test-mac was busy, so the probe could not start; code unchanged and rechecked. Next: checker probes on the test Mac when a slot is free (open the fixture and confirm it loaded first), then the coordinator reruns Check 4. Follow-up: a mid-press tab close needs an extension change. Evidence: the `_history.md`.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "browser-inflight-tab-interruption",
  "check": "Check 4 — a tab killed while a key press is in flight",
  "requiredAction": "Coordinate closing the same disposable fixture tab, or dropping its worker connection, after native key dispatch begins and before the press result completes.",
  "platform": "windows",
  "provider": "browser-gateway",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Discover current Browser Gateway key and tab-close controls",
      "observedAt": 1796625601673,
      "result": "browser.press_key and browser.close_tab/browser.close_matching are available as separate completed commands; none accepts a scheduling, delay, or in-flight interruption handle."
    },
    {
      "operation": "Check Browser Gateway health",
      "observedAt": 1796625601673,
      "result": "browser.health reported ready with a polling extension channel; this is not an extension transport outage."
    }
  ],
  "alternative": "The documented stale-target and already-closed-tab cases passed, but neither produces a close during an active native key dispatch.",
  "expectedResult": "The in-flight key call reports failure without applied:true; the same-key retry is suppressed and zoom/viewport resets succeed.",
  "implementation": "Add a test-owned, bounded Browser Gateway fault-injection hook that pauses a press after native dispatch and closes only the owned disposable fixture tab or drops only its owned relay, then releases and verifies cleanup. Restrict it to live-test fixtures and expose no general-purpose interruption of user tabs.",
  "repairRepository": "/Users/suas/work/orchestrat0r/ai-orchestrator"
}
</capability_evidence>

## Reproduction and refined design (round 1)

**Reproduced from source (call path), not from the production app.** `browser.press_key` → `createBrowserInputControlOperations.pressKey` (`browser-input-control-operations.ts`) → `existingTabOperations.sendCommand` → `BrowserExtensionCommandStore.sendCommand` → worker relay → extension `pressKeyCommand` (`resources/browser-extension/background.js`). `browser.close_tab` needs no grant but is also an extension command. The extension drains commands through one promise chain (`commandChain`, `background.js` ~line 1530), so a `close_tab` sent while a press runs queues behind it and can never interrupt it. That is why two separate agent calls cannot produce the case, and why a coordinator-side tab close is not a valid control. The extension acknowledges every command before running it (`command_received` → `BrowserExtensionCommandStore.markReceived`), which is the earliest coordinator-visible point at which the press is in flight.

**Chosen control: drop the owned test-browser relay after the press is acknowledged.** Live-test copy only. Arm it for one target; the next `browser.press_key` on exactly that target, when the extension acknowledges it, closes the worker's connection (non-revoking `resetNodeConnection`, the worker reconnects on its own). The press result is discarded (the press path races the command against the claim's `relayDropped` promise, because a reconnect inside the grace window would otherwise still deliver it), so the call fails without `applied:true`; the burned idempotency key suppresses a same-key retry; the tab, its viewport emulation and zoom survive, so resets can still be issued after reconnect. Tab close during a press needs an extension-side change and is left out (recorded as a follow-up).

Files:
- `src/main/browser-gateway/browser-live-test-press-interruption.ts` (new): arm / claim / disarm / status, one armed plan at a time, one-shot, 60 s expiry, 0 to 2000 ms delay after acknowledgement. Refuses unless: running in a live-test copy; the target is a shared-extension tab on a remote node; that node reports `extensionRelay.testBrowser.state === 'running'` (only a disposable worker home may run a test browser); the tab origin is loopback http(s) (a fixture). Status reports `armed | claimed | fired | expired | disarmed`, the node, timings (`receivedAt`, `droppedAt`, `pressSettledAt`) and the press outcome, with no URLs, page text or secrets.
- `browser-extension-command-delivery.ts` / `browser-extension-command-store.ts`: optional `onReceived` callback on a queued command, invoked once from `markReceived`.
- `browser-existing-tab-operations.ts`, `browser-input-control-operations.ts`, `browser-gateway-service.ts`: pass the claimed plan's `onReceived` through `press_key` only; record the press outcome; expose `liveTestPressInterruption()` on the service.
- `src/main/ipc/handlers/live-test-browser-press-interruption-handlers.ts` (new), registered from `registerBrowserGatewayHandlers` only when `isHarnessLiveTest()`; one channel `browser:live-test-press-interruption` with `{action:'arm'|'status'|'disarm'}`; preload method `liveTestBrowserPressInterruption`; schema in `browser.schemas.ts`; channel in `browser.channels.ts`; `npm run generate:ipc` and `generate:architecture`.
- Tests: unit spec for the module (every refusal, expiry, one-shot, wrong target not consumed, disarm, no fire without receipt, press outcome recorded), command-store spec for `onReceived`, press-key spec for failure without `applied:true` plus suppressed retry, handler spec for registration only in a live-test copy.
- Docs: a row in the capability-repair runbook table, and a probe recipe in the livetest doc for the independent checker.

Acceptance (probe, test Mac with a disposable worker and test browser): arm → press Enter with idempotency key K while viewport 768×1024 and zoom 2 are active → the press result is a failure with no `applied:true`; status shows `finished` with `relayDropped:true`; after the worker reconnects, a repeat of key K returns `deduplicated:true, applied:false, press_key_prior_attempt_outcome_unknown`; set_zoom reset and set_viewport reset succeed; a second arm against a non-test node or a non-loopback tab is refused.

## Implementation and acceptance

- [ ] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives. (Call path, permissions and alternatives inspected from source; no runtime reproduction on a browser computer was run in round 1. The independent probe covers it.)
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Check 4 — a tab killed while a key press is in flight",
  "expectedResult": "The in-flight key call reports failure without applied:true; the same-key retry is suppressed and zoom/viewport resets succeed."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-70483d69-1c92-4f60-a7f5-0aa35933fdbd_plan_history_36447e59cd7f0701958c2f77942af16b0521c1d4dc4b062558e7300b3e96a415_completed.md`.
