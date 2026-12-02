# Capability repair a22881eb-3a31-453c-8b2b-d28a9fd47f4d

## Status

On main: yes (this landing commit)
Built, awaiting independent review and runtime probe. A coordinator-only owner (`createInternalOwner`) plus a Codex Route B executor (`route-b-sign-in-executor.ts`, wired by `route-b-sign-in-route.ts`) now let the repair loop run the existing device-login controller with every control intact; no model session. Checks green (`npm run checks`; account-pool, browser-gateway and app specs). Not built: Copilot (its Route B pieces are not in this branch; blocked on the parent plan's Step 6). Real sign-in is in the `_livetest.md` beside this plan. Round evidence: the `_history.md` beside this plan. A repaired control never marks its originating check passed.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "route-b-repair-session-owner",
  "check": "Repair-loop Route B executor for Codex and Copilot",
  "requiredAction": "A helper agent session that can own a device-login operation and a browser target",
  "platform": "any",
  "provider": "copilot",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Read BrowserDeviceLoginRuntime resolveOwner and the repair loop",
      "observedAt": 1796174850000,
      "result": "Operations require a running local session as owner; the repair loop has none and registers only a Route A claude executor."
    }
  ],
  "alternative": "Agent-driven sign-in through the MCP device-login tools.",
  "expectedResult": "The repair loop signs in a missing Route B account on a computer.",
  "implementation": "Design a spawned helper session that holds the device-login capability and a chosen signed-in browser tab, registered as the Route B executor, with REPORTED_TOOLS and needsRepair extended to copilot."
}
</capability_evidence>

## Reproduction and refined design

**Reproduced (source and existing tests, 2 Dec 2026):** `ProviderSignInRepair.decide` picks `SIGN_IN_ROUTES.codex = ['B']`, finds no executor for `'B'` (only Route A, Claude, registers one in `claude-token-route.ts`) and returns `no-route` quietly. `BrowserDeviceLoginOperationController.start/fill` need an owner that `resolveOwner` accepts: a live local `InstanceManager` instance plus a minted capability. The repair loop has neither. Copilot: `copilotDeviceLogin`, the GitHub page driver and a per-account Copilot sign-in report do not exist in this branch (the controller view schema is `provider: 'codex'` only), so Copilot is NOT built here. It stays blocked on the parent plan's unlanded Step 6.

**Design change from the proposal:** no model-driven helper session. A spawned agent would cost provider turns and give a model the device-login tools for a fixed, mechanical job. Instead:

1. `browser-device-login-runtime.ts`: `createInternalOwner(attemptId)` returns a coordinator-only owner (`repair-<attemptId>` id, fresh generation, no MCP token, so no model can use it). `resolveOwner` accepts it while it is held; `release()` invalidates its operations (cancels the native login, approval and ledger). Audit rows for it carry `startedBy: repair`. Every other control is unchanged: native node policy, expected identity, standing approval, shared-tab opt-in, extension generation, origin `https://auth.openai.com`.
2. New `route-b-sign-in-executor.ts` (`SignInRepairExecutor` for route `B`, Codex only): acquire owner; list current `auth.openai.com` tabs on connected computers (newest first, at most 3); if none, open the device page through Browser Gateway on the signed-out computer (same call the Claude approver uses; `requires_user` becomes a "needs you"); per tab: `start`, poll to `awaiting_handoff`, `fill`, poll to `authenticated`; always cancel and release in `finally`. A refused fill stops its operation by design, so each tab gets a fresh start. No tab accepted becomes a plain "needs you" (open the page signed in to that account, allow shared-tab sign-in); `requires_approval` (standing approval withdrawn) cancels and becomes "needs you".
3. Wiring: registered in `remote-gateway-initialization-steps.ts` right after the runtime, unregistered by the runtime's cleanup.

**Acceptance:** unit tests for the owner (accept while held, refuse after release/stop, stale generation, unknown id) and for the executor (success path, no tab, open-page denied, refused tab then second tab, requires_approval, start refused, timeout cancel, wrong tool, owner always released); runtime spec proving a real controller accepts the internal owner and rejects it after release; checks green; checkpoint probe by the independent checker.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Repair-loop Route B executor for Codex and Copilot",
  "expectedResult": "The repair loop signs in a missing Route B account on a computer."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-a22881eb-3a31-453c-8b2b-d28a9fd47f4d_plan_history_ddd54eb896eb5af0ecc0fc6475fe5ac58add6644bb4cb68c25240599ff2a54df_completed.md`.
