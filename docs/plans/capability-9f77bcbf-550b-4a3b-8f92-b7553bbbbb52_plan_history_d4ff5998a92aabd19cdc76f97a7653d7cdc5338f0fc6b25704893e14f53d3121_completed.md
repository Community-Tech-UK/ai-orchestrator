## Snapshot of capability-9f77bcbf-550b-4a3b-8f92-b7553bbbbb52_history.md

# History: capability 9f77bcbf (test-owned browser relay on a disposable worker)

## Round 1 (1 Dec 2026), worker

Reproduction (read-only): `list_remote_nodes` listed only `ct-test-mac` and `windows-pc`, each a real worker with its own relay; the older disposable nodes are disconnected with no relay. Over the test runner's own SSH route to the PC: Chrome 158.0.8127.38 stable (ignores `--load-extension`), and `HKCU\Software\Google\Chrome\NativeMessagingHosts` already holds `browser_gateway`, `browser_gateway_relay` and `browser_gateway_relay_home_base`. A disposable Windows worker would use the `_home_base` name (any non-default home does, `worker-home.ts` `workerRelayHostName`) and contest a real key, and its test browser would also reach the real worker's relay. So Windows is refused. The only existing disposable-worker route (`dev-app.js worker-start`) is Windows-only and its config never turns `extensionRelay` on; the test-Mac disposable worker is the by-hand recipe in the campaign runbook. Test Mac has no Chrome for Testing in the places searched.

Call path read: `WorkerAgent.connect` -> `extensionRelay.start` -> `ExtensionRelayNativeRegistration.checkAndRepair` (writes the manifest to the default Chrome folder unless `chromeNativeMessagingDir` is given) -> `reportCapabilities` (`hasExtensionRelay = enabled && running`). The extension (`resources/browser-extension/background.js`) connects to three fixed host names, so a browser sees whatever manifests its own profile folder (macOS/Linux) or the registry (Windows) holds.

Built: `worker-test-browser.ts` (+ spec), `testBrowserPath` config field (file only; coordinator `config.update` schema has `enabled` only), profile and manifest folder helpers in `worker-home.ts`, `extensionRelay.testBrowser {state, reason}` in the capability summary (type and Zod), wiring in `worker-agent.ts`, `check-ts-max-loc.ts` ceiling 1066 -> 1072 for that wiring, runbook section.

Independent review (fresh Opus agent, read-only): no blocking findings. Fixed from it: `stop()` touched files even when nothing was started (now no file access without a started or failed browser); stable-Chrome check widened (Beta, Dev, Canary, `/opt/google/chrome`) and applied after resolving symlinks; failure reasons carry error codes, not messages or paths; group-alive check after the polite stop; `ps -ww`; type comment order; runbook wording; added tests for each. Not changed: the test browser starts only at connect (a coordinator turning the relay off or on mid-run does not start or stop it; stopping with the worker still does).

Checks: `npm run checks` exit 0 (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer); `npx vitest run src/worker-agent src/main/remote-node` 171 files, 2146 passed, 3 skipped. A test needed an empty `_scratch` folder in the worktree (`extension-relay-native-registration.spec.ts` makes temp folders there); created, gitignored.

Not done here: no runtime probe (checker's job). Unproven until then: that Chrome for Testing on macOS reads `<user-data-dir>/NativeMessagingHosts` for the loaded extension (from Chromium's source, not run), and the Chrome for Testing download step.
