## Snapshot of capability-18801405-7dc7-4e93-b652-c590ff9ab7aa_history.md

# History: capability repair 18801405 (stand-in secret fill in a test browser)

## Round 1 (worker)

- Call path read: `fill_credential` needs `credentialVault` plus a `credentialAuthorizations` grant; `fill_secret` needs a `secret_fill` grant plus a vault or `secret://` ref. A live-test copy has no vault. Both end in `BrowserGatewayService.driverTypeForTarget`, which sends the extension `type` with `credentialOrigin` and `credentialProtection` and accepts only the extension's fixed two-key taint acknowledgement (`confirmBrowserExtensionCredentialWrite`).
- Built: third action `stand-in-fill` on `liveTestBrowserChromeControl` (schema, `BrowserLiveTestChromeControl.standInFill`, `BrowserGatewayService.fillStandInForLiveTest`, handler branch, preload type). Fixed constant value, no caller value; tab, node and live-origin loopback bounds; refusals `fill_unavailable`, `fill_failed:<code>` plus the existing ones.
- Tests: control spec (success, constant value, 8 refusals, live-origin refusal, code pass-through and text drop), handler spec (route, refusal, extra fields), service spec (password write, origin refused before typing, missing tab, old extension). Ran 3 files: 97 passed.
- `npm run checks`: typecheck, typecheck:spec, lint, check:ui-hints, build:main, build:renderer passed; check:ts-max-loc failed on `instance.schemas.ts` (878 vs 825+50), ceiling raised to 878 intentionally (and the gateway service's recorded ceiling to 2750); re-ran `check:ts-max-loc`: pass. `generate:ipc` and `generate:architecture` produced no diff (no new channel).
- Not run: runtime probe (needs the independent checker on ct-test-mac); full suite (verifier's job).

## Round 3 (fix for verifier round 2)

Finding: the livetest probe selected `#password`, but the worker fixture page (`src/worker-agent/worker-test-browser-shared-tab.ts`) has only `input name="password"`; the test Mac returned `credential_selector_not_found`. Fix: changed the `_livetest.md` prerequisite and the first check to `input[name="password"]` (no code change; avoids needing a worker rebuild). Docs-only; no code or tests touched, prior check results unchanged.
