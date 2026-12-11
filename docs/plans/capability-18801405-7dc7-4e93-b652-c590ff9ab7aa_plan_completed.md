# Capability repair 18801405-7dc7-4e93-b652-c590ff9ab7aa

## Status

On main: yes (this landing commit)
Implemented in the queue worktree; awaiting independent review and the runtime probe. Done: live-test-copy-only third action `stand-in-fill` on `electronAPI.liveTestBrowserChromeControl`: types one fixed non-secret string into a field of a loopback fixture tab on a disposable worker's test browser through the same secure password write a real login uses, so the origin becomes protected, with no vault or authorization. Bounds: test-owned connected node, loopback tab and live origin, current extension; refusals unit-tested. Required checks pass (round evidence in the `_history.md`). Round 2 fix: the `_livetest.md` probe now selects `input[name="password"]`, the field the worker's built-in sign-in page really has (it has no `#password` id). Next: checker probes on `ct-test-mac` per the `_livetest.md`, then the coordinator reruns the originating check. A repaired control never marks its originating check passed.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "stand-in-secret-fill-test-browser",
  "check": "4. Written-value checks survive an extension restart (Stage 4)",
  "requiredAction": "Fill a stand-in secret into a loopback fixture sign-in page in a disposable worker's test browser so the origin becomes protected, then stop the extension service worker and read the site",
  "platform": "macos",
  "provider": "browser-gateway",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Looked for a fill route in a test-copy gateway session (gateway-balance.js call allows only health, list_targets, preflight_target, find_or_open, select_target, navigate, snapshot, close_tab)",
      "observedAt": 1796934000000,
      "result": "No fill method is allowed there."
    },
    {
      "operation": "Read browser_fill_secret and fill_credential requirements",
      "observedAt": 1796934100000,
      "result": "Both need a vault item and a standing authorization; the test copy has no vault, so no stand-in value can be written through the normal fill route."
    }
  ],
  "alternative": "None safe: using real windows-pc logins would hit the MultiQuote lock (LT-1296), and windows-pc has no test browser.",
  "expectedResult": "After the service worker stop, the site still releases or a masked read works with no recover_secret_observation, and chrome.storage.session holds digests only.",
  "implementation": "In a live-test copy only, add a stand-in login item for a loopback fixture origin (fixed non-secret test value, no real vault) that fill_credential can use on a disposable worker's test browser, with ownership checks and cleanup; then combine with the existing liveTestBrowserChromeControl stop-service-worker action."
}
</capability_evidence>

## Reproduction and refined design (round 1)

**Reproduced from source (call path).** `browser.fill_credential` (`browser-form-fill-operations.ts`) needs a Bitwarden item (`credentialVault`) and a standing `CredentialAuthorization`; `browser.fill_secret` (`browser-secret-fill-operation.ts`) needs a `secret_fill` authorization plus a vault or `secret://` workspace reference. A live-test copy has neither, and the test-copy gateway call allows no fill method. Both finish in `driverTypeForTarget` (`browser-gateway-service.ts`), which sends the extension a `type` command with `credentialOrigin` and `credentialProtection: 'password'`; the extension then taints the origin (`secretObservation`, `chrome.storage.session`). That one step is all the check needs.

**Chosen control.** A third action on the existing live-test-only channel: `electronAPI.liveTestBrowserChromeControl({action: 'stand-in-fill', profileId, targetId, selector})`. It types one fixed, non-secret stand-in string (a constant in the control; the caller cannot supply a value) into the named field of a loopback fixture tab, through the same origin-bound secure write a login password uses, so the origin is protected exactly as after a real fill. No vault, no authorization, no value echo.

Bounds (coordinator): live-test copy only (handler registered only then); shared tab on a connected remote node whose own test browser is `running`; tab URL and the LIVE origin (re-read from the page immediately before typing) both loopback http(s); the current secure extension (the same support check `fill_credential` uses); selector 1 to 500 characters. Out-of-scope tabs, a stale target id, a real browser computer, a tab that navigated off loopback, an old extension are each refused with a reason. Cleanup: nothing is persisted outside the disposable worker; the taint lives in its test browser's `chrome.storage.session`, ended by closing the tab or removing the worker.

Files: `packages/contracts/src/schemas/instance.schemas.ts` (new action), `src/main/browser-gateway/browser-live-test-chrome-control.ts` (`standInFill`), `src/main/browser-gateway/browser-gateway-service.ts` (`fillStandInForLiveTest`, the only code path that reaches the private writer), `src/main/ipc/handlers/live-test-browser-chrome-control-handlers.ts`, `src/preload/domains/live-test-browser-chrome-control.preload.ts`, their specs, the runbook row and a `_livetest.md` probe recipe.

Acceptance (probe on `ct-test-mac`, disposable worker + test browser, loopback fixture page with a password field): `stand-in-fill` returns `filled`; `list_targets`/`snapshot` of that tab now reads masked or is refused as a protected origin; `stop-service-worker` then the site still releases or reads masked with no `recover_secret_observation`; refusals: non-fixture tab, non-test node, stale id.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives. (Call path, permissions and alternatives inspected from source; the missing action is also recorded in the originating evidence. The checker's probe is the runtime demonstration.)
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "4. Written-value checks survive an extension restart (Stage 4)",
  "expectedResult": "After the service worker stop, the site still releases or a masked read works with no recover_secret_observation, and chrome.storage.session holds digests only."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-18801405-7dc7-4e93-b652-c590ff9ab7aa_plan_history_975ac7b64b48d69268b765ceb5214d179eac89c93e5d1726ee47c2c8f7e0f164_completed.md`.
