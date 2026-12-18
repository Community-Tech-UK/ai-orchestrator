## Snapshot of capability-4b11397d-1adf-41be-ad91-e371f133ac93_history.md

# Capability repair 4b11397d: round 1 evidence (18 December 2026)

## Reproduction

- `list_remote_nodes`: both browser computers connected. windows-pc's relay is the real worker's: registration `ok`, socket `\\.\pipe\ai-orchestrator-browser-gateway`, manifest `...\Google\Chrome\NativeMessagingHosts\com.ai_orchestrator.browser_gateway_relay.json`.
- Code path: `worker-test-browser.ts` refused every win32 worker (`test_browser_windows_registry_is_machine_wide`); `workerTestBrowserNativeMessagingDir` returned undefined on win32; `remote-run.sh` `WINWORKER_PS` gave the PC fixture no browser, extension or relay. `dev-app.js` and `disposable-worker.js` also refused a Windows test browser.
- Read-only look at the PC (ssh to its Linux space, `powershell.exe`): `HKCU\Software\Google\Chrome\NativeMessagingHosts` holds `com.ai_orchestrator.browser_gateway`, `..._relay`, `..._relay_home_base` (all real) plus other products' hosts. `HKCU\Software\Google\Chrome for Testing` exists (BLBeacon, PreferenceMACs) from an earlier spike.
- Earlier spike on the PC (another session, 17 Dec, `%TEMP%\aio-spike-cft`, not mine): Chrome for Testing 159.0.8154.59 plus a one-file extension with Harness's manifest key and a host registered under `HKCU\...\Google\Chrome\NativeMessagingHosts\com.aio_spike.probe`, manifest in the temp folder: the host ran (`ran.txt`). So CfT reads the `Google\Chrome` root and runs a uniquely named host from temp.

## Design choice

Alternatives: repoint the real relay (rejected: disrupts live work, out of authority); reuse `_home_base` (rejected: the PC holds it); use the Mac's isolated Chrome (rejected: the check requires Windows). Chosen: unique host name per disposable home, private extension copy with the third bridge name rewritten, own registry entry only, removed with the worker; the fixture removes by manifest location, never by name alone.

## Runtime sub-probes on the PC (mine, cleaned up)

- Parsed the full `WINWORKER_PS` text with the real PowerShell parser: 0 errors (a broken control copy gave 2).
- Ran the new registry helpers on the real PC with a made-up fixture root: `Read-RealRelay` read the three real entries; `Own-HostKeys` found only the test-named entry pointing into the root (a decoy test-named entry pointing elsewhere was left alone); removal worked; the real entries were byte-identical after; no test keys left.
- Spawned the pinned CfT from Windows Node with `--headless=new --remote-debugging-pipe` and stdio fds 3 and 4: `Browser.getVersion` answered `Chrome/159.0.8154.59`; `taskkill /T /F` ended it and the profile was removed.

## Not run by me

The end-to-end start on a test-Mac copy with `worker-start --tls --test-browser` (fetch of Chrome for Testing by `npx` on the PC, extension load in headless Windows Chrome, native host launch through the `.cmd` wrapper, shared tab, gateway preflight). That is the checker's probe. Likeliest failure points, in order: the `npx` fetch inside the 420 s bound; headless Chrome not loading the unpacked extension on Windows; the native host wrapper path. Each has its own stable reason in the receipt or the node's `extensionRelay.testBrowser`.

## Checks (worktree)

`npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer) all passed; lint, both typechecks and max-loc re-run after the last edit. Targeted: worker-test-browser, worker-test-browser-extension, extension-relay-native-registration, browser-extension-native-runtime specs; `src/worker-agent src/main/browser-gateway src/main/remote-node` (396 files, 5825 tests passed); `remote-run-winworker.spec.ts` and `dev-app.spec.ts` (246 passed). `generate:architecture` changed nothing.

## Round 2 (verifier findings)

1. Extension copy connected to installed hosts: `copyExtensionWithRelayHostName` now also replaces `BRIDGE_DEFINITIONS` with a single `{ hostName: HOME_BASE_RELAY_HOST_NAME, kind: 'relay' }` entry (refuses a build whose list is not in the expected shape). Spec runs the copy on the shipped `resources/browser-extension/background.js` and asserts exactly one host, the test host.
2. Shutdown deleted the key by name: `removeBrowserExtensionNativeHostRuntime` with `allowTemporaryWindowsRegistration` now reads the key and runs `reg DELETE` only when it names this host's own manifest (case-insensitive); a key naming another path, or unreadable, is left alone. Specs: matching key deleted; other-path and unreadable key give only a QUERY.
3. Repeat start replaced the fixture: `bundle.sha256` is written whenever a build was sent (was stand-in only); the joined answer now includes `hostKeys` and `installedRelayUnchanged` (against `real-relay.before`). Spec text-checks both (PowerShell cannot run on this Mac).

Checks (worktree): `npm run typecheck` 0; eslint on changed files 0; vitest `remote-run-winworker.spec.ts`, `src/worker-agent`, `src/main/browser-gateway`: 326 files, 5032 passed; `dev-app.spec.ts -t "dev-app Windows worker"` 59 passed. `dev-app.spec.ts` section "remote-run.sh dev-app commands" fails here because `ps` is denied in this session (`operation not permitted: ps`; remote-run.sh Linux/Mac copy paths call it); it does not touch the Windows code changed here. `npm run build:main` failed in `generate-codex-app-server-protocol.ts` (Generated Codex protocol no longer contains thread/start response thread): the installed Codex build here, not this change (it passed in round 1).

## Round 3 (verifier findings)

1. Browser-only worker read the PC's real accounts at start-up: `remote-run.sh` now sets `isolatedProviderState` when there is a stand-in or a test browser (was stand-in only), and a repeated start joins a running worker only if its isolation matches (`$haveIsolated`). Spec text-checks both.
2. Fixture cleanup trusted a raw path prefix: `Own-HostKeys` now resolves the manifest with `[IO.Path]::GetFullPath` (unparseable or empty means not ours) before the prefix test, and compares against the resolved, trimmed fixture folder. Spec asserts the script text and runs the same rule through `path.win32` for the `..\sibling`, `-other` suffix, other drive and case cases. PowerShell cannot run on this Mac, so the script itself was not executed.
3. Default-home test-browser request repaired the installed relay registration: new `WorkerTestBrowser.refusesDefaultHome()`; `WorkerAgent` skips `extensionRelay.start()`, `extensionRelay.reconfigure()` and `checkExtensionRelayRegistration()` while it is true, so the refusal summary is reported and no registration is checked, repaired or written. New worker-agent spec (default-home config path, test browser path set) fails with the guard disabled and passes with it. `worker-discovery-policy.spec.ts` hand-built stub gained the new method.

Checks (worktree): `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer) all passed; after the last stub edit typecheck:spec and lint re-run, both passed. `test:quiet` on `src/worker-agent` and `scripts/remote-checks`: 146 files, 2493 passed.

Not tested: the end-to-end probe on a test-Mac copy with the PC worker (checker's probe), and the PowerShell script on Windows.

