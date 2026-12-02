## Snapshot of capability-a22881eb-3a31-453c-8b2b-d28a9fd47f4d_history.md

# History: capability repair a22881eb (Route B executor)

## Round 1 (2 Dec 2026)

**Reproduction.** Source and existing tests only; no live app was started this round. `ProviderSignInRepair.decide` returns `no-route` for Codex because only Route A (Claude, `claude-token-route.ts`) registers an executor; the existing spec "does nothing, quietly, for a tool that has no registered route yet" shows it. The controller's `resolveOwner` needs a live local instance with a minted capability, which the loop lacks. Copilot Route B is not in this branch (`copilotDeviceLogin` and `DEVICE_LOGIN_PAGE_DRIVERS` have no matches; the view schema says `provider: 'codex'`), so Copilot is unbuilt and stays blocked on the parent plan's Step 6.

**Built.**
- `browser-device-login-runtime.ts`: `createInternalOwner(attemptId)` (coordinator-only owner, no tool token; id `route-b-<attempt>-<uuid>`; accepted by `resolveOwner` while held; `release` cancels its operations; `stop` drops all) and a `startedBy` dependency so audit rows say `repair`. `browser-device-login-operation.ts`: optional `startedBy` dependency.
- `route-b-sign-in-executor.ts`: the Route B executor (Codex only).
- `route-b-sign-in-route.ts`: wiring (tab filter, node policy check, open the device page through Browser Gateway).
- `remote-gateway-initialization-steps.ts`: registers it right after the runtime.

**Decisions.** No model-driven helper session (cost, and a model would hold device-login tools for a mechanical job). At most 3 tabs per attempt, a fresh start for each, because a refused fill stops its operation by design. The loop's own `approved`/`succeeded` audit rows and the controller's are both written (different events, the controller's carry the browser computer).

**Evidence.** Baseline before edits: 3 files, 67 tests passed. After: `npm run checks` exit 0 (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer); `npm run test:quiet -- src/main/providers/account-pool src/main/browser-gateway src/main/app`: 271 files, 5410 tests passed; the three new/changed specs after the final prefix rename: 58 passed. `generate:architecture` produced no diff.

**Not done / deferred.** Real end-to-end sign-in (see the livetest document). Copilot. The device tab the executor opens is left open (the next pass can reuse it).

## Merge of main (2 Dec 2026)
Conflict in `browser-device-login-runtime.ts`: main made `getBrowserDeviceLoginController()` return the composed RPC controller (Codex plus CLI sign-ins). Kept main's version and added `getCodexDeviceLoginController()` (typed Codex controller) for the Route B executor; `route-b-sign-in-route.ts` and its spec use it. Regenerated the architecture inventory. `npm run checks` green (7 of 7); account-pool, device-login and all browser-gateway specs pass (3030 tests).
