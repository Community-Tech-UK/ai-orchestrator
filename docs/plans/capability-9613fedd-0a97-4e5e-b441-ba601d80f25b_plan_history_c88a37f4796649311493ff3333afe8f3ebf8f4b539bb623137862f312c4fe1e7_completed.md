## Snapshot of capability-9613fedd-0a97-4e5e-b441-ba601d80f25b_history.md

# Capability repair 9613fedd: round 1 evidence

Worker round 1, 9 December 2026.

Reproduction (source and state, nothing run against the real queue): placement needs takes-jobs, a passed project check, a connected node with a usable Claude sign-in, and the node named in the test-machine file. The existing coordinator controls (`computersChangeQueueJobs`, `computersCheckQueueProject`, `computersSetUseThisMac`, the Plan Queue fixture) already cover the first two and the switch. The base `dev-app.js worker-start` makes a Windows worker with no AI tool, so `signIns` is empty and placement refuses it; `worker-stop` deletes the folder and revokes the node, so no way to drop and return the same computer; a copy read the real `~/.ai-orchestrator/remote-checks/config.json` on its computer.

Built: `test-machine-file.ts` copy-owned folder; stand-in Claude `auth status` and work mode; `worker-start --claude-stand-in [--stand-in-seconds]`; `worker-hold` / `worker-resume` (far script and dev-app.js); runbook recipe.

Checks (all run on the Windows PC's Linux space via the quiet runner, exit 0): test-machine-file spec (17), claude-limit-stand-in spec plus the existing adapter integration spec (7), dev-app.spec (171 incl. 7 new), remote-run-winworker.spec (10, incl. a real PowerShell parser pass over the worker script with no errors), computers / plan-queue-test-machine / computers-handlers specs; `npm run checks` (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main, build:renderer) exit 0.

Not run: the PowerShell actions themselves (start with stand-in, hold, resume) and the Windows PATH lookup of `claude.cmd` by the worker's capability scan and its sign-in check. These are the runtime probe for the independent checker, recorded in the `_livetest.md`.

Design note: no new IPC and no production permission change; the only runtime code change is the live-test copy's test-machine folder.

## Round 2 (9 December 2026)

Verifier finding: the stand-in worker's node list showed non-placeholder Claude and Codex sign-ins. Cause traced in source: `WorkerAgent` set `AI_ORCHESTRATOR_STATE_ROOT` to the shared `~/.orchestrator` for every user-session worker (so Claude account-profile folders there were listed), and the default Codex sign-in check read the real `~/.codex` (`HOME`/`USERPROFILE`).

Fix: `isolatedProviderState` (file-only config flag, dropped unless `true`; `config.update` cannot carry it) written by `remote-run.sh` only when a stand-in is requested; `applyWorkerProviderStateEnv` in `worker-home.ts` sets the state root to the worker's own home and `CLAUDE_CONFIG_DIR` / `CODEX_HOME` to empty `claude-default` / `codex-default` folders there; the Codex default check now reads `CODEX_HOME` when set. Specs added: worker-home.spec (state root, env, config flag, config.update refusal), provider-account-binding-service.spec (CODEX_HOME), remote-run-winworker.spec (flag written only with the stand-in).

Checks: vitest on worker-home, provider-account-binding-service, remote-run-winworker, worker-sign-ins specs: 57 passed, 1 skipped (exit 0; the quiet runner only waited on unreachable test machines, so plain vitest was used); `npm run typecheck`, `typecheck:spec`, `lint`, `check:ts-max-loc`, `build:main` exit 0. Not run: `build:renderer`, `check:ui-hints` (no renderer change), the PowerShell actions on a real PC.

## Round 3 (10 December 2026)

Verifier finding: with the checked tree the disposable worker connected but still reported six real Claude accounts and one real Codex account. Cause: the far script (`remote-run.sh`, Windows action) copied `dist\worker-agent` from the PC's installed worker, an older build without `isolatedProviderState` handling, so the config flag was ignored.

Fix: `dev-app.js` `buildWorkerBundle` runs `build-worker-agent.ts` with `AIO_WORKER_BUILD_OUTFILE` in a temp folder (the way `worker-self-update.ts` does), gzips the result and sends it as the third stdin line of `devapp-worker-start` (only with `--claude-stand-in`; a failed build stops before the PC is asked anything). `remote-run.sh` validates it (base64, 16 MB cap, `gzip -t`), copies it to the Windows temp folder, passes `-Bundle`, and the PowerShell script unpacks it over the copied `index.js` (hooks and rtk files stay the installed ones), records its hash in `stand-in\bundle.sha256`, and joins an already running fixture only when that hash matches. It is a file, not an environment variable, because Windows caps one at 32,767 characters. Real build measured on this Mac: 5.8 MB, 1.2 MB gzipped, 1.4 s, and it contains `isolatedProviderState` and `CODEX_HOME`.

Checks: vitest `remote-run-winworker.spec.ts` (all pass, incl. new bundle cases) and `dev-app.spec.ts` (154 pass, 27 fail; the same tests fail on an unmodified copy of the base commit, checked for three of them, all macOS far-script process checks; no stand-in or worker-program test fails); `typecheck`, `typecheck:spec`, eslint on the touched files, `check:ts-max-loc` exit 0. Not run: the PowerShell actions on a real PC.

## Round 4 (2026-12-10)

Verifier finding: on the reviewed tree the stand-in worker connected (real Windows worker, copy on ct-test-mac) but `remoteNodeList` after 30 s showed Claude legacy signed out and Codex legacy signed out, not `stand-in@example.invalid`. Cause, traced in code: `remote-run.sh` put `stand-in\` first on the worker's PATH, but every CLI lookup goes through `buildCliPath` (`src/main/cli/cli-environment.ts`), which puts the usual install folders (`%APPDATA%\npm`, nvm, `~/.local/bin`, ...) before the inherited PATH; the binding check's `execFile('claude', ...)` and the adapter's Windows launcher lookup (`windows-cli-spawn.ts` `pathDirs`) both use it, so the PC's real `claude` answered, in the isolated (empty) `CLAUDE_CONFIG_DIR`, as signed out. Codex signed out is the intended isolation.

Second defect found while tracing: `resolveWindowsCliLauncher` turns a `.cmd` that names a `.js` into `node.exe <script>` with `shell:false`, so the `set AIO_STAND_IN_MODE=work` lines in the stand-in's `claude.cmd` never ran; every turn would have reported the usage limit instead of working.

Fix:
- `cli-environment.ts`: `ISOLATED_WORKER_CLI_DIR_ENV` (`AIO_ISOLATED_WORKER_CLI_DIR`), read from `process.env` (callers pass filtered or hand-built child envs), is first in `getCliAdditionalPaths` when set.
- `worker-home.ts`: `isolatedWorkerFolders(home)` adds `cliDir` = `<home>/bin`; `applyWorkerProviderStateEnv` sets the variable only when the config file asks for `isolatedProviderState`, and deletes an inherited one otherwise.
- `claude-limit-stand-in.js`: work mode and seconds come from `claude-stand-in.json` beside the script (missing file = limit mode as before; a broken file fails loudly). The `AIO_STAND_IN_MODE` / `AIO_STAND_IN_WORK_SECONDS` variables (added on this branch only) are gone.
- `remote-run.sh`: stand-in, settings and a launcher with no `set` lines go in `$root\home\bin`; the bundle hash moves to `$root\bundle.sha256`; the join check reads `workSeconds` from the settings file; Start-Worker no longer edits PATH.
- Docs: runbook recipe, `dev-app.js` help, live-test doc step 2 (new file locations and the expected signed-in identity).

Tests: `claude-limit-stand-in.spec.ts` new case reproduces the finding on POSIX (real `claude` in a fake `~/.local/bin`, stand-in first on PATH: still `unauthenticated`) and shows `applyWorkerProviderStateEnv(..., true)` makes the default binding check return `authenticated` as `stand-in@example.invalid`; settings-file cases; `worker-home.spec.ts` (folder first on both platforms, cleared when not isolated); `windows-cli-spawn.spec.ts` (the fixture's `claude.cmd` resolves to node + stand-in script ahead of an installed claude); `remote-run-winworker.spec.ts` updated (real PowerShell parse passed on the PC).

Checks (all ran on the Windows PC through the quiet runner / `checks.js`): `npm run checks` exit 0 (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main, build:renderer); `npm run checks -- "npm run lint" "npm run typecheck:spec"` exit 0 after the last edits; quiet tests: 8 CLI/stand-in/worker files 102 pass, `windows-cli-spawn.spec.ts` 23 pass, dev-app + remote-run.linux + test-machine-file + cli-environment 238 pass, `dev-app.spec.ts` 172 pass after the help-text edit. Not run here: the PowerShell actions on a real worker (left to the checker probe).

## Round 5 (2026-12-10)

Verifier finding (round 1 of 3): with `worker-start --claude-stand-in --stand-in-seconds 2`, the copy's `remoteNodeList` showed no Claude or Codex sign-ins for the stand-in worker after more than two minutes, although `remoteNodeProviderDiagnose` said Claude authenticated at 2.1.999. Its receipt is `_scratch/capability-9613-verifier-runtime-receipt.json` in the worktree.

Investigation:
- The verifier's copy log on ct-test-mac (`/tmp/aio-lt-capability-9613-verifier/logs/app.log`) has no "Malformed node.heartbeat" drop and a 7.3 s heartbeat age at close, so heartbeats were accepted and replaced the node's capabilities.
- The capability report's code run directly (this Mac and the Windows PC, same isolated env as the worker): report 0 has no `signIns` (by design: cached, filled in the background), every later report has Claude legacy signed-in as `stand-in@example.invalid` and Codex legacy signed-out.
- `where claude` / `where codex` both resolve on the PC from the far script's environment, so the installed-tool list is not the cause.
- Full reproduction on tree 36dacba0 (copy on ct-test-mac port 9661, coordinator 4961; worker on windows-pc): with `--stand-in-seconds 30`, `capabilities.signIns` was there within 60 s; repeated with `--stand-in-seconds 2` plus `remoteNodeProviderDiagnose` immediately after connecting, polled every 20 s for 3 minutes: empty at 20 s, then signed-in as the placeholder from 40 s on, every poll. Not reproduced. The most likely explanation is that the verifier read a field outside `capabilities` (the receipt names `claudeSignIns` / `codexSignIns`, which no code produces); unconfirmed.

Change: `dev-app.js` `worker-start --claude-stand-in` now waits in the copy (CDP, `remoteNodeList()` every 2 s, up to 180 s) for the node's Claude `legacy` sign-in to be `signed-in`, checks it is `stand-in@example.invalid` (another account means a real sign-in leaked), says so and adds `claudeSignIn: {state, identity}` to the receipt; otherwise exits 1 naming what the copy showed (no sign-ins reported, Claude's state, node not listed, copy not answering) and leaves the worker running with the stop command. Fixed the indentation of three lines in `workerStart` from round 3. Help text, runbook recipe and live-test step 2 updated (including where the sign-ins live: `data[i].capabilities.signIns`).

Tests: `dev-app.spec.ts` new cases (waits and records the sign-in; fails for never-listed, another account, no copy; the in-page wait run with a stubbed `electronAPI` keeps asking until signed in, gives up after 91 asks with the last state). Existing stand-in start cases now have a fake copy answering the wait.

Checks: `npm run test:quiet -- dev-app.spec.ts remote-run-winworker.spec.ts claude-limit-stand-in.spec.ts` 191 passed (Windows PC); after the last edit `dev-app.spec.ts` 175 passed (PC); `npm run checks` exit 0 (all seven, PC); after the last edit `npm run checks -- "npm run lint" "npm run typecheck:spec"` exit 0. On this Mac 12 far-script tests in `dev-app.spec.ts` fail as in earlier rounds (macOS process checks; they pass on the PC).

Live run with the new script: receipt `_scratch/capability-9613-round5-runtime-receipt.json` (worker node 19f1691d, `claudeSignIn: {"state":"signed-in","identity":"stand-in@example.invalid"}`). Cleaned up: worker stopped and revoked (process and folder gone), copy stopped, its data folder on ct-test-mac removed, the PC repro folder removed.

## Round 6 (2026-12-10)

Verifier finding (round 2 of 3): on tree bb551c59, two fresh tokens issued in the test-Mac copy and piped to `worker-start --claude-stand-in --stand-in-seconds 60` were rejected by the copy as "Invalid or expired pairing token"; no node registered.

Investigation:
- The verifier's copy log (`/tmp/aio-lt-capability-9613-checker/logs/app.log` on ct-test-mac): token 1 issued 07:10:37Z with a 5-minute life, first rejection 29 s later; token 2 issued with an hour's life, first rejection 26 s later. No "paired" line before either, so neither token was used or expired: the worker was sent text that was not the issued token.
- Same tree, same steps, done here (copy on ct-test-mac port 9671, coordinator 100.67.43.114:49801, worker on windows-pc), piping the bare token: worker registered and the start reported `claudeSignIn: signed-in, stand-in@example.invalid`. Code path is fine.
- The easy way to send a wrong token is to pipe a script's JSON output (`"<token>"` in quotes): it passes the far script's one-word check and the copy refuses it on the PC.

Change: `dev-app.js` `pairingTokenHeld` checks, for a stand-in start, after the token is read and before the PC is asked anything, that the copy holds the piped token unused (only its SHA-256 goes to the copy, which hashes its own `remoteNodeListPairings()` tokens) with at least 120 s left; otherwise exit 1 with a plain reason (bare token, no quotes or JSON; used, run out or another Harness). Help text, runbook and live-test step 1 say to pipe the bare token.

Tests: `dev-app.spec.ts` fake copy answers the check; new cases: unknown token refused with no PC contact and only the hash sent; token running out refused; copy listing failure refused; in-page check matches only the exact token and refuses a quoted one. Existing sign-in-wait cases updated for the extra question.

Checks: `npm run test:quiet -- scripts/remote-checks/dev-app.spec.ts` 177 passed; `remote-run-winworker`, `claude-limit-stand-in`, `worker-home`, `test-machine-file` specs 43 passed; `npm run checks` exit 0 (all on the Windows PC).

Live: quoted token refused at once (exit 1, PC untouched); bare token: worker d7d4e9af registered, `claudeSignIn` signed-in as the placeholder. Receipt `_scratch/capability-9613-round6-runtime-receipt.json`. Worker stopped and revoked, copy stopped, its data folder on the test Mac removed.
