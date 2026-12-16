## Snapshot of capability-39128c7f-c3a2-4fd8-bea9-036cc0287431_history.md

# History: capability repair 39128c7f (dev-app fake provider key and fake local model)

Evidence only. The plan's Status block is the current state.

## Round 1 (worker, 14 Dec 2026)

Reproduction (no remote computer needed): `node scripts/remote-checks/dev-app.js start --port 9755 --data /tmp/aio-lt-repro --env ANTHROPIC_API_KEY=fake-x` exits 2 with "dev-app start doesn't take --env". `remote-run.sh devapp_open_app` launched only `AIO_DEV_USER_DATA_PATH`, `PORT` and `AIO_LIVETEST*`. No fake Ollama existed in `scripts/remote-checks/`.

Call path read before editing:
- Paid rung choice: `src/main/local-ai-guard/local-ai-runtime.ts` `resolveFallbackModel` passes `Boolean(process.env.ANTHROPIC_API_KEY)` / `OPENAI_API_KEY` to `fallbackPriceFor` (`helper-daily-budget.ts`). Boolean only; the key is not sent by this path.
- Child AI tools never receive either key (`src/main/security/env-filter.ts`, `src/main/cli/adapters/adapter-spawn-helpers.ts`). Nothing in `src/main` deletes the variables at startup.
- A local chat uses `OllamaCliAdapter` at localhost:11434 (`createOllamaAdapter`; `ollamaEndpoint` is set only by scaffolding). Its HTTP errors are thrown as `Ollama API error <status>: <body>`; `instance-communication.ts` classifies them with `classifyContextOverflow` and calls `overflowPolicy.recoverSendInputOverflow`. The new spec proves the adapter produces a matched overflow from the stand-in's 400 and lets the retry through.

Design change from the first proposal: the caller cannot choose the value. `--fake-key anthropic|openai` selects a name; the value is one constant in `remote-run.sh`. Same precedent as the `stand-in-fill` constant in the live-test notes.

Files: `scripts/remote-checks/dev-app.js`, `remote-run.sh`, new `fake-ollama.js`, specs `dev-app.spec.ts` (extended) and `fake-ollama.spec.ts` (new). Runbook row added to the untracked root `docs/plans/livetest-capability-repair-runbook.md` (not in the worktree, so it does not travel with the branch).

Checks (run on the Windows PC's Linux space through the project's own runners):
- `npm run test:quiet -- scripts/remote-checks`: 22 files, 744 tests passed (includes 10 new `--fake-key` / launch-environment tests and 23 `fake-ollama` tests; the launch tests run the real `devapp_open_app` with stand-in `open`, `Xvfb` and executable on both the Mac and Linux routes).
- `npm run checks`: typecheck, typecheck:spec, lint, check:ui-hints, build:main, build:renderer pass. `check:ts-max-loc` fails: `src/main/browser-gateway/browser-existing-tab-operations.ts` 707 and `browser-extension-command-store.ts` 704 lines against a 700 limit. Neither file is in this diff (`git status` shows no `src/` change); the failure is on the base.
- First typecheck run failed on my own spec typing (missing `fakeKeys` in the parse type, two index-signature accesses); fixed and rerun green.

Sandbox note: `ps` is blocked in this worker's own shell, so a local smoke run of `fake-ollama.js stop` could not read the server's command line and treated the record as not provably ours. That exposed one real gap: an unreadable command line was handled like a reused process id. It is now `unproven`: nothing is killed, the folder stays, `stop` exits 1 and `start` refuses (tested). The real-`ps` test ran on the PC and passed.

Not done / for the checker: the runtime probe on the test Mac (start a copy with `--fake-key anthropic`, read the launched process's environment through `dev-app.js shell`, start `fake-ollama.js`, drive a local chat to an overflow, then stop and confirm both are gone). The originating check is not marked passed.

## Post-merge fix: check:ts-max-loc

After main was merged, `npm run check:ts-max-loc` failed on `browser-existing-tab-operations.ts` (707) and `browser-extension-command-store.ts` (704). Neither file differs from main (main's committed copy is also 707 lines), so main itself crossed 700 there. Added both to the allowlist in `scripts/check-ts-max-loc.ts` at their current size. Re-ran: ratchet passed; `npm run lint` passed.

## Round 2 verifier findings (14 Dec 2026)

Three high findings on `fake-ollama.js`, all reproduced by reading the code and fixed:
1. Recursive delete of an unowned directory: `removeOwned` now needs a real folder (not a link) holding `.fake-ollama-folder` with fixed text and no files other than owner.json, server.out, server.err and the marker; it deletes only those names then `rmdir` (no recursive delete). `start` writes the marker right after `mkdir`. `stop` on an unowned directory exits 1 and says it was left alone; `start` refuses it.
2. Signalling an unrelated process: `namesOwnFolder` replaced by `namesOwnServer`, which needs tokens `<exe> .../fake-ollama.js serve --dir <folder> --nonce <record's nonce> ...`. Owner records must have an integer pid/port and a 32-hex nonce. The SIGKILL re-check uses the same test.
3. Overlapping stop vs replacement: `start` and `stop` run under an exclusive lock file `<data>-ollama.lock` (holder pid recorded, dead holder cleared, 20 s wait then error). `stop` also re-reads the owner record after the process ends and leaves the folder if another nonce was recorded. The lifetime timer takes the lock without waiting and removes the folder only while the record names its own pid and nonce.

Tests added in `fake-ollama.spec.ts`: ordinary directory with and without owner.json (stop and start), marked folder with a foreign file, look-alike process arguments, same folder with another nonce, replacement recorded during the stop wait, lock serialisation and timeout, dead-holder lock, lifetime cleanup with a different pid / nonce / held lock.

Checks: `npm run test:quiet -- scripts/remote-checks` 22 files, 751 passed (ran on the Windows PC); local vitest of the fake-ollama spec 29 passed, 1 skipped (real-ps test, `ps` blocked in this sandbox; it passed on the PC); `npm run checks` all seven green.

## Round 3 verifier findings and fixes (14 Dec 2026, resumed worker)

Findings (all on `fake-ollama.js`): (1) the stale-lock clearing deleted any regular file at `<data>-ollama.lock` without a live numeric holder, including one it never made; (2) exclusive create made the lock file before its token was written, so a competing call saw an empty file, treated it as stale and both entered; (3) `new URL(request.url)` threw on an invalid absolute target (`GET http://[`), killing the server.

Fixes:
- Lock rebuilt with no file: holding the lock is listening on a loopback port derived from the folder (`lockPortFor`: 20000 + sha256(dir) mod 10000, below the Linux and macOS outgoing-connection ranges). Taking it is one atomic bind (EADDRINUSE = held), the system frees it when the holder dies however it dies, and nothing is ever deleted to take it, so findings 1 and 2 cannot occur. `withLock` awaits release in `finally`; the 4-hour self-cleanup (`removeOwnFolder`) takes it the same way and surfaces errors on stderr. `start` refuses `--listen-port` equal to the lock port. Checked on this Mac that a second listen gets EADDRINUSE and a release frees it; the reviewer confirmed the detached serve child does not inherit the lock socket.
- Bad request target: answered 400 "the request target is not a valid URL" (counted as other), server keeps answering. Checked on this Mac with curl `--request-target 'http://['`: 400, then /api/version 200.
- From an independent review subagent (fresh context): on macOS a server bound to 0.0.0.0 does not make a 127.0.0.1 bind fail, so the stand-in could sit in front of a real Ollama with OLLAMA_HOST=0.0.0.0. `start` now connects to 127.0.0.1:<port> first and refuses (exit 2, nothing made) if anything accepts; checked on this Mac with a server on 0.0.0.0. Also: a failed spawn (`error` event) no longer crashes the CLI and is cleaned up; a process that ends just before its signal (ESRCH) counts as stopped. Re-review: no actionable findings.

Tests added: invalid URL target (raw socket), lock free after both calls, two stops at the same moment serialised (one signals, the other only after), a SIGKILLed holder process frees the lock and a file at the old lock path is left untouched, lock-port clash refused, port held on 127.0.0.1 and on 0.0.0.0 refused with no folder, launch failure (ENOENT) cleaned up, ESRCH treated as stopped. Removed the dead-holder lock-file test.

Checks: `npm run test:quiet -- scripts/remote-checks/fake-ollama.spec.ts` 36 passed; `npm run test:quiet -- scripts/remote-checks` 22 files, 757 passed (Windows PC); `npm run checks` all seven green (Windows PC). Leftover check: no `/tmp/aio-lt-*` test folders or processes remain.

## Round 4 verifier findings and fixes (14 Dec 2026, resumed after a usage pause)

Findings (verification round 1 of 3, against checkpoint 31e3dbe): (1) on macOS a service that starts listening on every address after the availability check and before the stand-in binds 127.0.0.1 is hidden by the stand-in; (2) `start` read `owner.json` with a blocking read before checking the folder was its own, so a named pipe there hung it while it held the lock.

Fixes in `fake-ollama.js` (part written before the pause, checked and finished this round):
- Finding 2: `readOwnFile` opens with O_NOFOLLOW|O_NONBLOCK and checks `fstat().isFile()` on the open file, so a pipe, device or link is never read and cannot be swapped in between check and read; every read of owner.json, the marker and server.err goes through it. `start` and now `status` refuse an existing folder that is not marked as theirs before opening anything in it (`stop` already did).
- Finding 1: after its own server answers, `start` on macOS tries to claim 0.0.0.0 on the port (`everyAddressTaken`); EADDRINUSE means another server holds every address, so it stops the stand-in and reports. Checked on this Mac: with the stand-in on 127.0.0.1, that claim is refused when another server is on 0.0.0.0, `::` or Node's default, and allowed when none is. Linux refuses the stand-in's own bind instead.
- Found while reproducing finding 1: `getStatus` used Node's default keep-alive agent, so once the first status request reached the other service every later one went down the same connection and `start` waited its full 10 s without hearing from its own server (so the macOS check never ran). Now `agent: false`; the race run refuses in 0.24 s with the every-address reason.

Tests added: concurrent start race (the availability check is replaced by one that binds a server on 0.0.0.0 and reports the port free): start fails with the platform's reason, no folder, the other service still answers loopback, lock free. Named pipe as owner.json in an unmarked folder: start/stop/status refuse at once and free the lock. Named pipe as owner.json in a marked folder: treated as no record, nothing signalled, folder removed; pipe as marker: not owned, left.

Proof the tests catch the bugs: with the macOS check disabled the race test fails ("expected 'started' to match /began listening on every address/"); against checkpoint 31e3dbe the named-pipe tests were still hung after 25 s (run stopped, orphaned worker and pipe fixture removed).

Checks: `npx vitest run scripts/remote-checks/fake-ollama.spec.ts` on this Mac 38 passed, 1 skipped (real-ps test; `ps` is blocked in this sandbox); `npm run test:quiet -- scripts/remote-checks` 22 files, 760 passed (Windows PC, Linux); `npm run checks` all seven green (Windows PC). No stand-in processes or `/tmp/aio-lt-fo-*` folders remain.

## Round 5 verifier finding and fix (14 Dec 2026, resumed worker)

Finding (verification round 2 of 3): `start` launched and detached the server before writing `owner.json`; if that write failed (verifier injected ENOSPC) the server kept answering, and `stop` saw no record, reported success and removed the folder while it still answered.

Fix in `fake-ollama.js`, two layers:
- `serve` now listens only once `owner.json` names its own process id and launch nonce; it polls for up to 10 s and otherwise writes a reason to stderr and exits 1 without ever listening. This covers a start cancelled or killed between the launch and the record.
- `start` writes the record with `writeOwnerRecord` (new file, `wx`, fsync). Any failure from the launch through the record ends the launched server through its own child handle (SIGKILL, waits for exit, up to 5 s), removes the folder, and throws "the stand-in's owner record could not be saved (<code>); the stand-in it had launched was ended and its folder removed". The log file handles are closed in a `finally` round the launch.

Tests added: owner write fails with ENOSPC after a real launch: start rejects with that message, the launched process is gone, the port refuses, no folder, `stop` reports "no stand-in" (exit 0, now true), lock free. `serve` with no record, then a record for another launch: never answers, returns 1. The lifetime test now changes the record while the server runs, since a server no longer starts without its own record.

Real-process check on this Mac: `fake-ollama.js serve --dir /tmp/aio-lt-fo-cancel…-ollama --nonce <random> --listen-port 47613` with no record: no answer at 2 s, exit 1 after 10 s, process gone, no folder.

Checks: `npm run test:quiet -- scripts/remote-checks/fake-ollama.spec.ts` 41 passed (Windows PC); `npx vitest run scripts/remote-checks/fake-ollama.spec.ts` on this Mac 40 passed, 1 skipped (real-ps test, `ps` blocked in this sandbox); `npm run checks` all seven green (Windows PC). No stand-in processes or `/tmp/aio-lt-fo-*` folders remain.

## Round 6 verifier finding and fix (14 Dec 2026, resumed after park)

Finding (parked after 3 rounds): `start` made the folder, then wrote the marker; if that write failed (verifier injected ENOSPC on it alone) the empty, unmarked folder stayed, and every later `start` refused it as not ours and `stop` returned 1.

Fix in `fake-ollama.js`: new `makeFolder(paths, deps)` makes the folder, then creates the marker, `server.out` and `server.err` as new files (`wx`, 0600), writes and closes the marker, and returns the two output descriptors for the launch. If any step fails it closes and deletes the files it created, removes the folder (`rmdir`, never recursive, so a file someone else added keeps the folder) and throws "the stand-in's folder could not be set up (<code>); the folder it had made was removed" (or names the folder to delete by hand if removal failed). A partly written marker is covered because the file is tracked from its creation, not from a whole write. `deps.writeMarker` is the test hook, matching `deps.writeOwner`.

Test added: marker write writes part of the text then throws ENOSPC: start rejects with that message, no folder, lock free, `stop` exits 0 ("no stand-in"), and a second start runs a real server that answers, then stop exits 0 and the folder is gone.

Reproduction of the verifier's method on this Mac (patched `fs.writeFileSync` to throw ENOSPC once, then restored): first start reported the folder was removed, folder absent, second start exit 0 and answered. The closing `stop` there returned 1 only because `ps` cannot read command lines in this sandbox (same reason one spec test is skipped on this Mac); the process was already gone and the folder was removed by hand. The full spec, including that stop, passed on the Windows PC.

Checks: `npm run test:quiet -- scripts/remote-checks/fake-ollama.spec.ts` 42 passed (Windows PC), exit 0; `npm run checks` all seven green (Windows PC), exit 0. No stand-in processes or `/tmp/aio-lt-*` test folders remain.

## Round 7 (verification round 1 findings), 14 Dec 2026

1. Failed start claimed "stopped" while the stand-in still answered. Cause: `startLocked` called `stopLocked` and ignored its result; `stopLocked` leaves an unproven process (command line unreadable) and its folder alone. Fix: new `abandonLaunch(child, paths)` ends the launch through its own spawn handle (`endChild`, SIGKILL, waits for exit) and removes the folder only once it has ended; used by both the owner-record failure path and the start-problem path. The thrown message now reports `ended` / `folderGone` truthfully ("did not confirm ending and may still answer there: run stop" otherwise).
   - New spec: "ends its own launch when it gives up, even when the launch's command line cannot be read" (`command: () => ''`, `startLimitMs: 0`, real child; asserts process gone, folder gone, port silent after 300 ms, stop finds nothing, lock free). Swapped in the HEAD version of fake-ollama.js: this test failed ("expected [Function] to throw", the process was still alive); restored the fix: passes.
2. Runbook row only in an untracked root file. `docs/plans/livetest-capability-repair-runbook.md` is untracked on main and belongs to other work, so it was not committed from this branch. The usage now lives in tracked `docs/plans/livetest-campaign-runbook.md` section 3 (new bullet: `--fake-key`, fixed fake value, refusals, `fake-ollama.js start/status/stop`, overflow numbering, generate 500, survives `shell` return until stop or 4 hours, refuses an occupied port). The untracked row was shortened to point there.

Checks: `npm run test:quiet -- scripts/remote-checks/fake-ollama.spec.ts scripts/remote-checks/dev-app.spec.ts` exit 0 (235 passed, Windows PC); `npm run checks` exit 0 (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main, build:renderer; Windows PC).

## Round 8 (verification round 2 findings), 14 Dec 2026

1. Fake key could reach a real provider. Confirmed by reading the code: `AnthropicApiProvider.checkStatus` (`anthropic-api-provider.ts:146`) builds a real SDK client from `process.env.ANTHROPIC_API_KEY`; `embedding-service.ts:335` and `voice-service.ts:388` read the keys too; `env-filter.ts` `TRUSTED_PROCESS_ALLOWED_KEYS` hands both keys to trusted child processes, so the old runbook line "child AI tools never get either key" was also wrong. Blocking every path one at a time was not workable, so the copy now gets no key value at all. The only reader that mattered is the helper ladder's `fallbackPriceFor` keys (`local-ai-runtime.ts:361`), which only use the key's presence.
   - `remote-run.sh devapp_launch_env` prints `AIO_LIVETEST_FAKE_KEYS=<anthropic|openai|anthropic,openai>` (nothing for any other record); `DEVAPP_FAKE_KEY_VALUE` removed.
   - `live-test-context.ts`: `initializeHarnessLiveTest` parses the variable after the copy is verified (unknown word throws; the variable alone, without live-test mode, throws like a stray `AIO_LIVETEST`); `liveTestFakeKeys()` returns none outside a verified live test.
   - `local-ai-runtime.ts`: ladder keys are `env key || liveTestFakeKeys()`.
   - Tests: `helper-limit-runtime.spec.ts` new case (real runtime, env keys empty: compression rung ollama, then openai with fake openai, then Haiku with both); `live-test-context.spec.ts` two new cases (names read only in a verified live test, refusals, never enables live-test mode alone); `dev-app.spec.ts` launch-env cases now expect `AIO_LIVETEST_FAKE_KEYS` and no `API_KEY` at all, on both the Mac `open --env` and Linux `env` routes.
2. Fake Ollama start could wait past its deadline. `getStatus` used the socket idle timeout. It now has a whole-request timer (destroys the request and resolves null), and `startLocked` passes `min(2 s, time left)`. Also fixes a hang when a reply passed 4096 bytes (`response.destroy()` never resolved before).
   - New spec: a loopback listener on the port writes a byte every 100 ms indefinitely; `start` with `startLimitMs: 1000` rejects with "did not start ... stand-in was stopped" in under 4 s, folder gone, lock free. Swapped in the HEAD `fake-ollama.js`: the test timed out at 30 s (failed); restored the fix: passes.

Checks (all on the Windows PC through the quiet runner, exit 0): `fake-ollama.spec.ts` + `dev-app.spec.ts` 236 passed; `live-test-context.spec.ts` 30 passed; `helper-limit-runtime.spec.ts` 24 passed; `npm run checks` seven green; `bash -n remote-run.sh` ok; `npm run generate:architecture` refreshed the committed inventory (line counts only).

## Round 9 (parked after verification round 3), 14 Dec 2026

Finding: a `start` SIGKILLed right after `mkdirSync` of `<data>-ollama` (before the marker was written) left an empty, unmarked folder; the next `start` exited 2 and `stop` exited 1, both refusing it as not theirs.

Cause: the folder existed unmarked between `mkdirSync` and the marker write, and again in `removeOwned` between deleting the marker and `rmdir`.

Fix (`scripts/remote-checks/fake-ollama.js`):
- `makeFolder` builds under `fs.mkdtempSync('<folder>.tmp-')`: marker (written, closed), `server.out`, `server.err`, then `renameSync(temp, folder)` as the last step. A failure removes exactly the files it made and the temp folder.
- `removeOwned` reserves a temp name with mkdtemp, renames the proven-owned folder onto it (POSIX allows renaming onto an empty folder), then `clearTemp` deletes only this script's files, marker last, then `rmdir`.
- `clearTemp` deletes a temp-named folder only when it is a real folder (not a link) that is empty, holds only a marker that is empty or a prefix of the marker text, or passes `isOwnedFolder`. `clearTemps` sweeps `<folder>.tmp-[A-Za-z0-9]{6}` siblings; anything else is left alone and named (stop output and receipt `leftAlone`), without failing stop.
- Start sweeps after its not-ours check; stop sweeps first. Both under the copy's lock, as is every other folder change (serve's lifetime removal takes the lock too).

Tests (`fake-ollama.spec.ts`): a separate node runs the real `main()` with one fs call wrapped to SIGKILL itself after returning, at five points: start after mkdtemp, start after the marker's `wx` open, start after the rename into place, stop after the rename away, stop after the marker delete. Each asserts the kill happened (signal SIGKILL), then start answers on the port, stop exits 0, folder and temp folders are gone. Also: stop alone clears a start killed after mkdtemp ("no stand-in", exit 0); temp-named folders with a foreign file, a non-marker marker, or a symlink are left alone, named, and do not block start. The older ENOSPC test's final stop now supplies the command line like its neighbours (it needed `ps`, which this session's sandbox blocks; it failed here on the old script for that reason too).

Against the HEAD script (swapped in, then restored and compared byte for byte): both new interruption tests fail. With the fix: pass.

Checks: `npm run test:quiet -- scripts/remote-checks/fake-ollama.spec.ts scripts/remote-checks/dev-app.spec.ts` exit 0, 239 passed (Windows PC); `npx vitest run scripts/remote-checks/fake-ollama.spec.ts` on this Mac exit 0, 46 passed, 1 skipped (needs `ps`); `npm run checks` exit 0, seven green (Windows PC). `eslint` on fake-ollama.js clean. No `/tmp/aio-lt-fo-*` folders left. Runbook section 3 gained one sentence: run an interrupted start or stop again.

## Round 10 (verification round 1 findings), 14–15 Dec 2026

1. Fake Ollama overflow ended the local turn instead of compacting it. Reproduced in a test with the real `InstanceCommunicationManager`, the real `OllamaCliAdapter` against `createFakeOllama`, and the epoch rule from `InstanceContinuationDispatch.onState`: log sequence identical to the checker's ("Context overflow detected via output path" inFlightSend=true, "Instance error", nothing else; 2 chat requests, no compaction). Cause: `BaseLocalModelChatAdapter.sendInputImpl` emitted `status: 'error'` before its `error` event; Ollama is not a stateless exec adapter (it supports native compaction), so the instance went to `error`, `InstanceContinuationDispatch.onState` invalidated the recovery epoch, and `compactThenMaybeRetry` returned at `dispatch.isRecoveryCurrent() === false`. Fix: the adapter no longer emits that status; `handleInstanceAdapterError` already sets `error` when nothing recovers.
   The live run on the test Mac then exposed two more faults on the same path, both fixed:
   - `restartFreshInstance` (what overflow compaction's restart-with-summary uses) rebuilt the adapter without `modelRuntimeTarget`, so the local chat came back as Claude CLI ("There's an issue with the selected model (livetest-local:latest)"). The same omission was in wake, native resume and replay after restart (`instance-lifecycle.ts`) and agent-mode change (`agent-mode-change.ts`); all five now pass `instance.modelRuntimeTarget` like `interrupt-respawn-handler.ts` does.
   - The first message of every new local session failed its send ("Instance request or provider changed before native input dispatch", chat left busy), because the output handler adopts the adapter's own session id mid-turn and `createInstanceAdapterInputDispatch` compared the session id strictly. It now also accepts the same adapter's own session id (a restart or newer request still fails on the adapter or request count). This is also why the carried retry was reported failed and "Claude Code's own session is unchanged" appeared.
   Tests: new `src/main/instance/local-model-overflow-recovery.spec.ts` (real communication manager, real Ollama adapter over HTTP to the stand-in, real `InstanceContinuationDispatch`): first message delivered though the session id is adopted mid-turn; overflow on request 2 is compacted (route called once with the resume turn carrying "second question") and retried once, 3 chat requests, never `error`; a non-overflow failure still ends in `error`. New `src/main/instance/__tests__/instance-lifecycle-local-model-target.spec.ts`: fresh restart, wake, native resume, replay, agent-mode change keep the target; a CLI chat gets none. Each fails on the old code (adapter status line put back: 2 chat requests; dispatch file from HEAD: all three fail with the live AbortError; the five lifecycle lines removed: five fail) and passes with the fix.
2. and 3. Folder leftovers. The stand-in's folder moved into the copy's own data folder (`<data>/fake-ollama`), with its temporary folders beside it there (`<data>/fake-ollama.tmp-XXXXXX`); nothing in `/tmp` is read or removed. The data folder must be a real folder of this user's (a link, file or someone else's folder is refused before anything in it is touched); start needs it, stop and status report no stand-in without it. A temporary folder is cleared when empty, marked and holding only this script's files, or exactly what an interrupted setup leaves (marker that is empty or a prefix of its text, plus empty `server.out`/`server.err`, regular files, no record). The server ends within a second once its record no longer names it (data folder deleted), so it never answers without a record. Tests: kill points extended from 5 to 11 (start after mkdtemp, marker open, server.out open, server.err open, marker write, rename; stop after mkdtemp, rename, owner rm, server.err rm, marker rm), each recovers through start and stop; stop alone clears a start killed after the server.out open; written output or output without a marker is left alone; an empty `<data>-ollama.tmp-Other1`, `<data>-ollama` and `/tmp/fake-ollama.tmp-Other2` survive stop/start/stop; a symlinked or missing data folder is refused/reported; the record watch ends the server within 2 s of the data folder's deletion. Against the old script the new interruption and outside-folder tests fail.
   Found live: replacing or stopping the copy also ends the stand-in (`remote-run.sh sweep_orphans` kills orphans whose working folder is the copy's checkout); the next stop cleared the stale record (`processGone` and `folderGone` true). Script header and runbook corrected (they said stopping the copy does not stop it).

Live run, test Mac, copy on port 9461, data `/tmp/aio-lt-cap39128-r11`, tree 8503af33 (receipt `startedAt` 2026-12-14T22:00:06Z): fake-ollama start `--overflow-on 2` receipt folder `/tmp/aio-lt-cap39128-r11/fake-ollama`; inventory listed `livetest-local:latest` healthy; local chat `ir32na9d8` created with the local-model target. Send 1 delivered, reply, idle. Send 2: Ollama 400, "Context is too long. Compacting conversation history...", restart-with-summary ("restart-with-summary compaction completed", "Compaction completed"), carried request answered by the stand-in, idle. Stand-in status: chatRequests 3, overflowsSent 1, generateRefused 2. Then fake-ollama stop (processGone, folderGone, no ollama entries left in the data folder) and dev-app stop (port no longer answers). Earlier runs on trees 632ba3c0 and df8f281a showed the restart-as-Claude and first-message faults above.

Checks: `npm run test:quiet` on 20 send/overflow/lifecycle files, 460 passed (Windows PC); fake-ollama + dev-app + local-model specs, 328 passed (Windows PC); `npx vitest run scripts/remote-checks/fake-ollama.spec.ts` 49 passed, 1 skipped (needs ps) on this Mac; `npm run checks -- typecheck typecheck:spec lint check:ts-max-loc` exit 0 (Windows PC, before the dispatch change); an earlier full `npm run checks` had only typecheck:spec failing (two type errors in the new spec, fixed). Generators run: generate:ipc, generate:aliases, generate:architecture.

## Round 11 (resumed after a usage pause), 15 Dec 2026

The round 10 fixes were already committed (checkpoint "paused"); the coordinator then merged main. The merge left `scripts/check-ts-max-loc.ts` with the two LT-1318 allowlist keys (`browser-existing-tab-operations.ts` 707, `browser-extension-command-store.ts` 704) twice, once from this branch and once from main; removed this branch's copy, so the file now equals main. Regenerated generate:ipc, generate:aliases, generate:architecture (inventory line counts only).

Finding 3 scope note: an empty folder is still cleared without a marker only when it carries this script's reserved name `fake-ollama.tmp-XXXXXX` inside the copy's own data folder (which must match `/tmp/aio-lt-*` and be a real folder of this user's); that is exactly what `mkdtemp` leaves when interrupted, and the data folder is the disposable copy's. Nothing in shared /tmp is enumerated; the spec checks an empty `/tmp/fake-ollama.tmp-Other2` and `<data>-ollama.tmp-Other1` survive.

Checks (all on the Windows PC through the repo's runners):
- `npm run test:quiet -- fake-ollama.spec, dev-app.spec, local-model-overflow-recovery.spec, instance-lifecycle-local-model-target.spec, live-test-context.spec, helper-limit-runtime.spec`: 6 files, 305 passed, exit 0.
- `npm run test:quiet --` 18 caller specs of the dispatch, local-model adapter, Ollama adapter, continuation dispatch, agent-mode change, send-input and overflow-owner: 380 passed, exit 0.
- `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer): exit 0.
No new live run: the code under test is unchanged since the round 10 live run except the allowlist de-duplication.

## Round 12 (verifier round 2 findings), 15 Dec 2026

1. Stop cleared a leftover in an unmarked profile. Reproduced as the verifier described: with the round 11 script, a same-user `mkdtemp('/tmp/aio-lt-')` folder with no `.aio-livetest-profile.json` and an empty `fake-ollama.tmp-Abc123` inside; `fake-ollama.js stop` exited 0 ("there is no stand-in for this copy") and removed the folder. Fix: `dataFolderPresent` (used by start, status and stop before anything in the data folder is read) now also requires the profile marker that `prepareOwner` in `live-test-copy.js` writes, as a regular file opened without following links (`readOwnFile`), with `schemaVersion` 1 and `dataPath` equal to the folder's real path (the same proof `prepareOwner` asks before reusing a profile). Anything else is a usage error (exit 2), nothing touched. New test `refuses, through its command line, a data folder that is not a live-test copy's profile` runs the script as a process for stop, start and status against: no marker, a marker naming another folder, and a link to a marker that would name this folder; all exit 2, the leftover stays, no `fake-ollama` folder appears; once marked as dev-app marks it, stop exits 0 and clears the leftover. With the round 11 script the test fails ("expected +0 to be 2" on stop); with the fix it passes. `freshData()` in the spec now marks the profile as dev-app does.
2. Runbook row out of date in the tracked checkpoint. The worktree's row in `docs/plans/livetest-capability-repair-runbook.md` (tracked, edited in the worktree) now says: `--fake-key` passes only the provider name (`AIO_LIVETEST_FAKE_KEYS`), no key value exists in the copy; the stand-in's record is in `<data>/fake-ollama`; stopping or replacing the copy ends it; it works only in a dev-app profile; the local chat is made with `createInstance` and `modelRuntimeTarget` set to the `livetest-local:latest` inventory entry (kind `local-model`, source `this-device`, endpoint `ollama`) because `InstanceCreateProviderSchema` (`packages/contracts/src/schemas/instance.schemas.ts:34`) has no `ollama`. The campaign runbook bullet said "provider `ollama`" too and is corrected the same way, plus the profile rule. The script header no longer says "provider `ollama`". Note: the root checkout holds an older uncommitted edit of the same runbook row (from an earlier round, written at the root by mistake); the branch's row supersedes it.

Checks:
- `npx vitest run scripts/remote-checks/fake-ollama.spec.ts` (this Mac): 50 passed, 1 skipped, exit 0.
- `npm run test:quiet -- scripts/remote-checks/fake-ollama.spec.ts scripts/remote-checks/dev-app.spec.ts` (test Mac): 242 of 243 passed, exit 1. The failure is `dev-app.spec.ts` "names this computer's first Tailscale address": with `AIO_TAILNET_ADDRESSES=''` `remote-run.sh:1978` falls back to the computer's real Tailscale address, so it fails on any computer running Tailscale (also on this Mac). That code and test are on main (commit 43b5b6c7e) and untouched by this branch; recorded as a follow-up.
- `npm run checks` (Windows PC: typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer): exit 0.
- `generate:ipc`, `generate:aliases`, `generate:architecture`: exit 0, no changes.
No new live run: the server, chat and compaction paths are unchanged; only the data-folder check before start/status/stop and docs changed.

## Round 13 (resumed after two check timeouts; main merged), 15 Dec 2026

Merge of main left one conflict: `docs/generated/architecture-inventory.json` (line counts only). Took main's side and regenerated with `npm run generate:architecture` from the merged index; `--check` verifies it. Main's other changes auto-merged and were kept: `remote-run.sh` (`AIO_TEST_MIN_FORKS=3`, `AIO_TAILNET_ADDRESSES` set-but-empty now means no address, safer authorized_keys removal), its specs, and the remediation registers. Main's Tailscale change (0d3640cda) fixes the round 12 follow-up, so it is dropped. `bash -n remote-run.sh` ok. generate:ipc and generate:aliases: exit 0, no changes.

Checks (test Mac, through the repo runners, each under a `timeout` so a hang would show):
- `npm run test:quiet -- dev-app.spec, fake-ollama.spec, live-test-context.spec, local-model-overflow-recovery.spec, helper-limit-runtime.spec`: 5 files, 299 passed, exit 0, 286 s.
- `npm run test:quiet -- src/main/instance/__tests__/instance-lifecycle-local-model-target.spec.ts scripts/remote-checks/remote-run.linux.spec.ts`: 2 files, 37 passed, exit 0.
- `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer): exit 0, 1 m 54 s.
No hang reproduced in any of these. No code change this round beyond the merge.

## Round 14 (post-merge full suite failed: 3 tests), 15 Dec 2026

The coordinator's post-merge `npm run test:quiet` on the test Mac failed 3 of 57,863 tests, none in this branch's code:
1. `remote-run.linux.spec.ts` "leaves worker sizing to the test runner for argv runs" and "... for related runs": expected `test worker minimum: unset`, got `3`. Cause: a whole suite on a test computer runs under `remote-run.sh`, which starts vitest with `AIO_TEST_MIN_FORKS=3` (main, 0d3640cda); the spec's nested argv/related runs inherit it, and `remote-run.sh` only ever set it, never cleared it. Reproduced on this Mac with `AIO_TEST_MIN_FORKS=3 node node_modules/vitest/vitest.mjs run scripts/remote-checks/remote-run.linux.spec.ts -t "leaves worker sizing"`: 2 failed, same messages. Fix: `remote-run.sh` run job now does `unset AIO_TEST_MIN_FORKS` before choosing the run kind; only the whole-suite branch sets it. Same command after the fix: 3 passed. Main has the same gap; this change is independent of main's later commit.
2. `codex-linear-servers.spec.ts` "skips the home folder ...": the home folder was compared without resolving links (`/var` vs `/private/var` on the test Mac). Main fixed this after our merge in 8589ba4de (with `AIO_TEST_MIN_FORKS` read by `vitest.pool.ts`, a 20 s default test limit, docs). Applied that commit's diff unchanged to the worktree (`git diff 8589ba4de^ 8589ba4de | git apply --3way`) so a later merge of main sees identical hunks; regenerated `architecture-inventory.json` from the index (matches main's).

Checks:
- `AIO_TEST_MIN_FORKS=3 npm run test:quiet -- remote-run.linux.spec.ts codex-linear-servers.spec.ts vitest-pool.spec.ts` (test Mac): 3 files, 55 passed, exit 0.
- `npm run checks` (test Mac, all 7): exit 0.
- `npm run test:quiet` (full suite, test Mac, 37 m 52 s after waiting for a free slot): 4,302 files, 57,849 passed, exit 0.

## Round 15 (verification round 2 findings), 15 Dec 2026

1. A failed request on a worker left the chat busy. Cause: round 10 moved the local adapter's `error` status into the coordinator's error handler, but a worker's `LocalModelSessionManager` forwards only status changes, not error events, so the coordinator never heard that the turn had ended. Fix: the worker now sends the `error` state when its adapter reports an error (`local-model-session-manager.ts`), the same message the worker sent before round 10. No new channel between worker and coordinator. Aborted requests are unaffected (the adapter rethrows an abort without an error event). New test in `src/worker-agent/__tests__/local-model-session-manager.spec.ts`: a real `OllamaCliAdapter` against a loopback model answering 503 ends in `error`. With the new line removed, the test fails with `expected 'busy' to be 'error'`; with it, the test passes.
2. Stop deleted an unrelated empty `fake-ollama.tmp-*` folder. The clean-up now deletes a leftover temporary folder only when `isOwnedFolder` proves it is the script's: the whole marker is there and the folder holds nothing but the script's files. `isFolderBeingMade` and the empty-folder case were removed. Folders left before the marker was written, or after it was removed, are left alone. Stop's receipt (`leftAlone`, or the "Left alone" line) names them, and they go when the data folder does. `removeOwned` only removes (`rmdir`) the empty folder it reserved itself when its rename fails. The tests now expect these folders to be named and left in place, and an empty `fake-ollama.tmp-AbC123` was added to the leave-alone test. Runbook sentence updated.
3. The profile check was weaker than dev-app's. `live-test-copy.js` now exports `isOwnProfileMarker(marker, dataPath, mode?)` and `PROFILE_MARKER`. `prepareOwner` uses this with its mode. `fake-ollama.js` uses it without a mode, so it accepts a `dev` or `packaged` marker and refuses one that has no mode or a mode dev-app never writes. The CLI refusal test now also covers a marker with no mode and one with the mode `other`, and checks that `dev` and `packaged` markers are both accepted.

Checks (test Mac through the repo runners):
- `npm run test:quiet -- scripts/remote-checks/fake-ollama.spec.ts`: 51 passed, exit 0.
- `npm run test:quiet -- fake-ollama.spec, live-test-copy.spec, local-model-session-manager.spec, worker-rpc-dispatcher.local-model-session.spec`: 1 failure (stop-receipt assertion wording), fixed, then fake-ollama.spec passed alone (above).
- `npm run test:quiet -- dev-app.spec, live-test-copy.spec, local-model-overflow-recovery.spec, local-model-input-dispatch.spec, local-model-chat-adapter.compact-context.spec, local-model-session-manager.spec`: 6 files, 222 passed, exit 0.
- `npm run test:quiet -- src/worker-agent/__tests__/local-model-session-manager.spec.ts`: 4 passed, exit 0.
- `npm run checks` (all 7): exit 0. `generate:architecture`, `generate:ipc`: exit 0, no changes.
Follow-up outside scope: an overflow on a worker-hosted local chat probably still ends in `error` rather than being compacted, as it did before this branch (not verified).

## Round 16 (resumed after usage pause), 16 Dec 2026

Branch already had main merged (75b079baf) and the round 15 fixes in the paused checkpoint (ff27df7a4); confirmed `isOwnProfileMarker` use in fake-ollama.js, the worker `error` state in local-model-session-manager.ts and `isOwnedFolder` clean-up are present. Changes this round: spacing fix in `live-test-context.ts` (`context = {`), and `docs/generated/architecture-inventory.json` regenerated (fake-ollama.spec.ts line count was stale after the checkpoint).

Checks (Windows PC through the repo runners):
- `npm run test:quiet -- dev-app.spec, fake-ollama.spec, live-test-copy.spec, live-test-context.spec, local-model-overflow-recovery.spec, helper-limit-runtime.spec, instance-lifecycle-local-model-target.spec, local-model-session-manager.spec`: 8 files, 323 passed, exit 0.
- `npm run checks` (all 7): exit 0.
- `generate:ipc`, `generate:aliases`: exit 0, no changes. `generate:architecture`: exit 0, inventory refreshed; `--check` exit 0. `bash -n remote-run.sh`: ok.
Remaining: the checker's runtime probe on the test Mac or Windows PC.

## Round 17 (post-merge full-suite failure)

Cause: `scripts/__tests__/livetest-register-archive.spec.ts` ("keeps every archived entry as a register heading made only of link stubs") failed with 15 problems, all LT-1037. The base branch (main `b642cc95c`, which is the merge base, so main itself fails this test) had a "Findings, 14 December 2026 (read-only probes of `agy` 1.5.30 ...)" subsection written as full text into LT-1037's register stub section, after LT-1037 had been archived. This branch did not touch either register file before this round.

Fix (worktree): moved that subsection verbatim into the LT-1037 archived detail in `livetest-remediation-register-archive-2026.md`, before its "Required behaviour and acceptance" heading; the register keeps the heading followed by the standard `[Read the detail]` stub link. No wording changed.

Checks:
- `npx vitest run scripts/__tests__/livetest-register-archive.spec.ts`: before 1 failed / 4 passed; after 5 passed.
- `npm run test:quiet` (full suite, Windows PC): 4305 files, 57921 passed (57880 passed, 1 expected fail, 55 skipped of 57936), exit 0.

## Round 18 (verification round 1 failure: register test)

Finding: the verifier's full suite failed `livetest-register-archive.spec.ts` ("register heading made only of link stubs") with 15 problems. These are the LT-1037 problems fixed in round 17: `git diff ea9d33a95 8c07e6db7` shows the round 2 checkpoint replacing the 14 December findings in LT-1037's register stub with the `[Read the detail]` link. The later main merge (`1187ba7a7`) touched nothing under `docs/plans/`. On head `1187ba7a7`, `npx vitest run scripts/__tests__/livetest-register-archive.spec.ts` gives 5 passed. No code change was needed. `docs/generated/architecture-inventory.json` was refreshed: the register and archive line counts were stale after round 17's move (19353 to 19339, 7239 to 7257).

Checks (Windows PC through the repo runners):
- `generate:ipc`, `generate:aliases`: exit 0, no changes. `generate:architecture`: exit 0, inventory refreshed (two line counts).
- `npm run test:quiet -- livetest-register-archive.spec, generate-architecture-inventory.spec, dev-app.spec, fake-ollama.spec, live-test-copy.spec`: 5 files, 268 passed, exit 0.
- `npm run test:quiet --` all 13 specs that mention `livetest-remediation-register` (archive-register, next-lt-id, plan-queue landing/discovery/remote and others): 306 passed, exit 0.
- `npm run checks` (all 7): exit 0.

## Round 19 (merge of main into the branch)

Conflicts and resolution:
- `scripts/remote-checks/dev-app.js` parse defaults: main added `tls: false` (worker-start `--tls`), the branch added `fakeKeys: []`; both kept. The two options are independent (`--tls` is worker-start only; `--fake-key` is start only).
- `scripts/remote-checks/dev-app.spec.ts` parse type: both `tls: boolean` and `fakeKeys: string[]` kept.
- `docs/plans/livetest-remediation-register.md` LT-1037 stub: main dropped the "Findings, 14 December" stub heading (the findings live in the archive detail); took main's side, so the register matches main.
- `docs/generated/architecture-inventory.json`: took main's copy, then regenerated with `npm run generate:architecture` after staging the other resolutions.
- `remote-run.sh` (auto-merged) still carries the branch's fake-keys argument and `devapp-launch-env`.

Checks:
- `npm run test:quiet -- dev-app.spec, fake-ollama.spec, remote-run-winworker.spec, disposable-worker.spec, archive-register.spec, generate-architecture-inventory.spec, livetest-register-archive.spec`: 7 files, 398 passed, exit 0 (Windows PC).
- `npm run checks` (all 7): exit 0 (Windows PC).
- `node scripts/generate-architecture-inventory.js --check`: exit 0.

## Round 20 (verification round 1 findings: serve ownership, wildcard bind), 16 Dec 2026

The fixes were written before the usage pause and are in checkpoint `826cae1f7`; this round reviewed them and re-ran the checks.

Findings and fixes:
- Finding 1 (serve reached `listen` without the profile-marker check): `serve` now calls `dataFolderPresent(paths)` right after the folder-name check, before `recordNamesThisLaunch`, so a data folder without dev-app's profile marker naming it is refused (UsageError, exit 2) before anything in it is read. New test "never listens in a data folder that is not a live-test copy's profile, nor from a folder it did not provably make"; the command-line refusal test now covers `serve` beside start, status and stop.
- Finding 2 (macOS every-address check bound 0.0.0.0 for a moment): `everyAddressTaken` now runs `/usr/sbin/lsof -nP -w -a -iTCP:<port> -sTCP:LISTEN -Fn` and looks for an `n*:<port>` line; exit 1 with no output means none; any other failure is an error that makes start stop its launch. It opens no listener. New tests: a spy on `net.Server.prototype.listen` proves every listen in start and stop is on 127.0.0.1; parsing of lsof's output and failures; on macOS the real lsof tells a 0.0.0.0 listener from a 127.0.0.1 one. `scripts/remote-checks/fake-ollama.spec.ts` added to `MAC_ONLY_SPECS` so the real-lsof test runs on a Mac in every suite run.

Checks:
- `npm run test:quiet -- scripts/remote-checks/fake-ollama.spec.ts scripts/remote-checks/dev-app.spec.ts`: 2 files, 259 passed, exit 0 (Windows PC; the stand-in's spec ran on the test Mac through the Mac-only route, its real-lsof test passed there).
- `AIO_REMOTE_CHECKS=off npm run test:quiet -- fake-ollama.spec.ts`: exit 69, not run (this Mac is switched off for tests); the test Mac run above covers it.
- `npm run checks` (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main, build:renderer): exit 0 (Windows PC).
- `npm run generate:architecture` (refreshed the spec's line count), `npm run generate:ipc` (no change), `node scripts/generate-architecture-inventory.js --check`: exit 0.

## Round 21 (post-merge full-suite failure: Mac-only name collision), 16 Dec 2026

Failure: `npm run test:quiet` after the merge with main failed one test, `run-tests-quiet-remote.spec.ts` › "sends a name that is not a file (a.spec.ts) as Vitest's own filter…" (`expected [ { macOnly: false } ] to deeply equal []`).

Root cause (reproduced locally with `-t "not a file"`): round 20 added `scripts/remote-checks/fake-ollama.spec.ts` to `MAC_ONLY_SPECS`. `macOnlySpecsFor` matches arguments as a case-insensitive part of each path, as Vitest's filter does, so the test's made-up name `a.spec.ts` now matches `fake-ollama.spec.ts` and the runner correctly starts a Mac-only run here. The test's stand-in only labels a run Mac-only when its argv names `signal-fence`, so that run counted as "ran here". The runner was right; the test's premise ("a name that matches nothing") had stopped holding.

Fix: the test's made-up name is now `no-such-name.spec.ts` (checked against `MAC_ONLY_SPECS` and `git ls-files`: matches nothing). The other made-up names in the file (`src/a.spec.ts`, `src/missing.spec.ts`) match no Mac-only spec.

Checks:
- `npm run test:quiet -- scripts/remote-checks/run-tests-quiet-remote.spec.ts -t "not a file"` before the fix: 1 of 51 failed, the same failure (reproduced).
- `npm run test:quiet -- scripts/remote-checks/run-tests-quiet-remote.spec.ts` after: 51 passed, exit 0 (Windows PC).
- `npm run checks`: all seven green, exit 0 (Windows PC).
- `npm run test:quiet` (full) after the fix: the original failure did not recur; 1 of 58070 failed, `plan-queue-group-landing.spec.ts` › "landing a member of a passing combined check…" with `ENOENT … /tmp/queue-group-landing-*/.git/objects` from `cpSync` in `git-repo-template.test-helpers.ts`, on a heavily loaded PC (3 workers, 34m 43s). This branch changes nothing under `src/main/plan-queue` or `src/main/workspace`; the file run alone passed 37 of 37, exit 0. Recorded as a follow-up, not fixed here.
- `npm run test:quiet` (full) re-run: 4308 files, 58055 tests passed, exit 0 (Windows PC, 23m 16s).

## Round 22 (merge of main: repair-runbook conflict), 16 Dec 2026

- Conflict: `docs/plans/livetest-capability-repair-runbook.md`, the fake-key / fake Ollama row. Main's side came from direct commit `ab0b0756b` ("Docs: save the live-test register, repair runbook and wording guide notes"), which saved an earlier draft of this same row; every sentence of it is also in the branch row. Kept the branch row (it adds the `modelRuntimeTarget` route, profile-only use and stand-in ending with the copy, all matching `fake-ollama.js`).
- While checking the row against the code: it said the record lives in `<data>/fake-ollama`; `fake-ollama.js` makes one `<data>/fake-ollama-XXXXXX` folder per launch (`FOLDER_PREFIX`, `mkdtemp`). Corrected the row, and the campaign runbook bullet (section 3), which still described a single `fake-ollama` folder and `fake-ollama.tmp-*` leftovers that the code no longer makes.
- Generators (`generate:ipc`, `generate:aliases`, `generate:architecture`): no changes beyond the merge.
- `npm run test:quiet -- scripts/remote-checks/dev-app.spec.ts scripts/remote-checks/fake-ollama.spec.ts scripts/remote-checks/run-tests-quiet-remote.spec.ts`: 3 files, 310 passed, exit 0 (Windows PC; `fake-ollama.spec.ts` 57 tests, 1 skipped).
- `npm run checks`: all seven green, exit 0 (Windows PC).
