## Snapshot of capability-28cf1214-df37-4d1f-a40c-4c15318787c8_history.md

# History: capability repair 28cf1214 (stand-in fill into a cross-origin frame)

Round 1 (worker, 19 Dec 2026, this Mac for edits; checks sent to the Windows PC by the project's runner)

- Cause: `BrowserGatewayService.fillStandInForLiveTest` passed the top page's origin as both authorised origin and page origin, so the extension's origin-bound writer found no field in frames of that origin.
- Change: frame origin resolved with `probe_field_origin`/`read_control`; both origins pass `assertOrigin` (loopback only); write bound to the frame origin with the top page as navigation guard. New `scripts/remote-checks/frame-fixture.js` (+ spec). Runbook row updated.
- Checks: `npm run checks` all seven passed after the spec typing fix (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main, build:renderer). Targeted tests: credentials spec 63, chrome-control spec 36, handler spec, frame-fixture spec 4 (also run locally with vitest on this Mac: real start/second-start/stop, no leftover process or folder).
- Not done: no live run of the stand-in fill into the framed fixture (needs a copy plus joined worker with a running test browser); recorded in the livetest file.

Round 2 (worker, 21 Dec 2026), after verifier round 1 failed it

- Finding 1 (concurrent starts): reproduced cause was two starts racing over the owner record, plus an empty lock-style read. Fix: `start`/`stop` take turns on `frame-fixture/start.lock`, linked into place already holding the holder's pid (a plain exclusive create showed other starts an empty file, which read as stale; that was caught by a 1-in-10 failure of my first version). The server child writes its owner record under a per-pid temp name and exits instead of serving when it cannot. `stop` waits out a start in progress. New spec runs three simultaneous starts: one wins, the others say `already running`, one stop leaves nothing listening. 25 repeat runs of the spec file on this Mac passed, no leftover processes or folders.
- Finding 2 (probe): the extension protects only the origin that receives a value (`markSecretTaint`, background.js), so one `#password` fill protects one site. The outer page now has `#outer-password`; the probe fills both. Masked snapshots succeed on a protected tab whose value is known, so the probe now uses `browser.screenshot` (refused until release, per browser-secret-masked-reads.spec.ts) as the readability test, before and after approval, and requires a clean screenshot before any fill. Added the simultaneous-start step. Runbook row updated.

Round 3 (worker, 24 Dec 2026), after verifier round 2 failed it

- Findings: two starts could both take over a stale lock; a timed-out start could serve after `stop` said nothing ran; no copy slot for the launch on the test Mac.
- Fixture start/stop rewritten without a lock: each start and stop claims the next `run-<n>.claim` (hard-linked, never overwritten), and a background process answers only while its run is the highest, checked on every request. Its record is refreshed while it lives, so a reused pid is not mistaken for it. In-session reviews found further gaps in the rewrite (`stop` ignoring a lost claim; several protections untested). `stop` now retries its claim, looks again after claiming, and reports `stopped: true` when a start took its number first (reproduced by a failing test before the fix).
- Test Mac dry run (not the checker's probe; checkout tree 25c921b62266ea06c8eed18ed850b591c364f634, an earlier fixture version): disposable worker and test browser; baseline screenshot succeeded; both fills returned `filled: true`; screenshot then refused `browser_secret_observation_blocked_for_tainted_origin`; the recovery card named both loopback sites; after "Recover access" the screenshot succeeded; a missing selector was refused; stop left nothing answering; three simultaneous starts gave one fixture. Copy, worker, browser and data folders removed. The rewritten start/stop has not been run in a copy.
- Break-it checks on a temporary copy: removing each start/stop/serve protection (per-request check, exclusive claim, in-use refusal, retiring claim, read order, heartbeat, staleness, stop's wait, claim retry and second look, leaving when superseded, loopback binding, lifetime, marker ownership) fails the spec.
- Final checks: fixture spec 23 passed; with the chrome-control and credentials specs 122 passed; `npm run checks` for typecheck, typecheck:spec, lint and ts-max-loc passed on the Windows PC.
- Seen, not changed: running eslint directly on `browser-gateway-service.credentials.spec.ts` reports two `array-type` errors at lines 2220 and 2248, already on main; `npm run lint` does not report them.


Round 4 (worker, 24 Dec 2026), after the next verification failed it (findings: old server served again after its folder was removed; a linked `frame-fixture` folder reached another profile)

- Both reproduced first as failing tests (5 new tests failed, 23 passed). Run numbers restarted with a new folder, and record names held only the number.
- Fix: each run has a random token. The record is named by it, and a process answers only while the highest claim holds its token. `frame-fixture` must be a real folder of this user's; run files are read only as plain files and created exclusively; the log is now `run-<n>.log`.
- Fresh-context review (same session, adversarial, about 6,300 probes) passed both fixes and reproduced three smaller faults, fixed after 4 failing tests: a paused start could take over a replacement folder's fixture (the claim file is now written before earlier runs are judged); a linked data folder was accepted; `stop` crashed when the folder was removed while it waited. Left as is: of several simultaneous `stop`s with nothing running, some print `stopped: true`.
- The last three fixes were not re-reviewed in-session; the queue verifier is the next independent pass.
- Final checks: fixture spec 32 passed on this Mac; fixture, chrome-control and credentials specs 131 passed on the Windows PC; `npm run checks` for typecheck, typecheck:spec, lint, ts-max-loc and ui-hints passed there. Builds not rerun: only `scripts/remote-checks/` changed this round.

Round 5 (worker, 25 Dec 2026), after verification round 2 failed it (finding: the heartbeat could update a file outside the folder through a linked server record)

- Reproduced first: two new tests (record swapped for a symbolic and for a hard link, just after the background process reads it) failed on the old code.
- Fix: the heartbeat refreshes through the handle the record was written with, never by name, and the process leaves when the name no longer holds its record (it removes the record only while it is still its own). Putting the by-name refresh back changes the outside file's time and fails both tests.
- Fresh-context review (same session, read-only) returned PASS and reproduced two test gaps: the exclusive creation of the record and `stop` waiting for every earlier run. A test added for each; both fail with the protection removed. The second test also showed `stop` printing `stopped: false` after waiting for a live earlier run; fixed (one line).
- Left as is (reviewer finding, no header promise broken): simultaneous `stop`s take extra run numbers from each other before all finishing, and may print `stopped: true` with nothing running.
- Final checks: fixture, chrome-control and credentials specs 135 passed on the Windows PC; fixture spec 36 passed and eslint clean on this Mac; `npm run checks` for typecheck, typecheck:spec, lint, ts-max-loc and ui-hints passed on the Windows PC. Builds not rerun: only `scripts/remote-checks/` changed this round.

Round 6 (worker, 25 Dec 2026), after verification failed it (finding: a data path whose parent folder is a link to another copy passed the ownership check)

- Reproduced first: a new spec case (another copy's data folder one level down, reached through a linked parent) was accepted by `ownedDataFolder` on the old code and the test failed.
- Fix: `ownedDataFolder` now requires the whole path to be canonical through `canonical()` from `live-test-copy.js` (now exported), the check `prepareOwner` already applies when dev-app.js makes a copy; it allows the macOS `/tmp` alias and compares case-insensitively on Windows. Any mismatch or missing folder is refused as "not a plain folder" before anything is read. Added a case that the folder is accepted by both its `/tmp` and its real name.
- On this Mac (direct node check, since the test router has this Mac switched off): `/tmp/...` and `/private/tmp/...` names accepted, linked parent refused, `..` inside the path accepted (resolves to itself). dev-app copies on a Mac or Linux pass `/tmp/aio-lt-<name>` as given, so real copies are unaffected.
- Checks: fixture and live-test-copy specs 48 passed on the Windows PC; `npm run checks` for typecheck, typecheck:spec and lint passed there. Builds not rerun: only `scripts/remote-checks/` changed this round.
- Checked, no change needed: `fake-ollama.js` and `opencode-fixture.js` accept only a direct child of `/tmp` (`/^\/tmp\/aio-lt-[A-Za-z0-9._-]{1,80}$/`), so no parent folder of theirs can be a link.

Round 7 (worker, 25 Dec 2026), after the post-merge `npm run test:quiet` failed (6 of 59,920)

- The six failures are every test that starts the PC's real `powershell.exe`: five in `remote-run-winworker.spec.ts`, one in `dev-app.spec.ts` ("writes a Windows worker script that PowerShell parses"). Output `''` / `temp[0]` undefined. `git diff main...HEAD` touches none of `remote-run.sh`, `remote-run-winworker.spec.ts`, `dev-app.js`, `dev-app.spec.ts`. The same tests passed in this branch's 24 Dec full run (808 ms parse test).
- This branch's own specs passed in that same run: frame-fixture 38, live-test-copy 10, chrome-control 36, gateway credentials 63.
- Rerun of `remote-run-winworker.spec.ts` alone on the PC (about 15:00 UTC): exit 1, the same 5 of 40.
- Over the checks ssh (15:05 and 15:07 UTC): `/proc/sys/fs/binfmt_misc` holds `python3.12`, `register`, `status` and no `WSLInterop` (folder changed 12:16:15 UTC); `powershell.exe` and `cmd.exe` are read as shell scripts; `sudo -n` asks for a password. Same fault another repair job (capability-1a1c6d13) recorded from at least 11:27 UTC.
- Not done: root on the PC through the Windows side; this plan grants no such authority. No test changed; a Mac run (where these tests skip) is not a pass.
- Repair (James, PowerShell on the Windows PC): `wsl -u root -e sh -c "echo ':WSLInterop:M::MZ::/init:PF' > /proc/sys/fs/binfmt_misc/register"`, then rerun `npm run test:quiet`.

Round 8 (worker, 26 Dec 2026), resumed by James after the PC's PowerShell hook was repaired

- Checked over the checks ssh first: `/proc/sys/fs/binfmt_misc` now holds `WSLInterop-late` (enabled, interpreter `/init`); `/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe -NoProfile -Command "Write-Output ok"` printed `ok`, exit 0. (Plain `powershell.exe` is not on the ssh PATH; the tests use the full path through `real-powershell.testing.ts`.)
- `npm run test:quiet -- scripts/remote-checks/remote-run-winworker.spec.ts scripts/remote-checks/dev-app.spec.ts`: 2 files, 250 passed, on the Windows PC (5m 15s). These held all six round-7 failures.
- This branch's specs after merging main (`frame-fixture`, `live-test-copy`, gateway `credentials`, `chrome-control`): 4 files, 147 passed, on the Windows PC.
- `npm run checks -- typecheck, typecheck:spec, lint, check:ts-max-loc`: all passed, on the test Mac. Builds not rerun: no code changed this round.
- No code changed this round. Full `npm run test:quiet` left to the verifier, as the worker rules require.

Round 9 (worker, 26 Dec 2026), after verification round 1 failed on one finding

- Finding: a claim with no server record and a live process at its pid (a reused pid) counted as a start still at work forever, so `start` was refused ("already running or starting") and `stop` printed `{"stopped":true}` with nothing running (`frame-fixture.js` `isInUse` used `alive(pid)` alone for the claim's taker).
- Reproduced first with a new spec (stale claim held by the test process): `start` exited 1. A second new spec (a waiting stop's claim back-dated 60 s is refreshed again) also failed before the fix.
- Fix in `scripts/remote-checks/frame-fixture.js`: `claimNext` creates the pending claim file exclusively, keeps its handle and refreshes the file time through it every 500 ms (the claim is a hard link to the same file) until `release()`; `start` and `stop` release in `finally`; `isInUse` judges the taker with the same `isLive` rule as records (refreshed within 10 s and pid alive). One test hook moved from `writeFileSync` to `openSync` on `.pending`, since the claim is now written through the handle.
- Checks: `npx vitest run scripts/remote-checks/frame-fixture.spec.ts` 40 passed on this Mac; `npm run test:quiet -- frame-fixture.spec.ts live-test-copy.spec.ts` 50 passed on the Windows PC, exit 0; `npm run checks` for typecheck, typecheck:spec, lint, check:ts-max-loc all passed on the Windows PC, exit 0; eslint on both changed files exit 0. Builds not rerun: only `scripts/remote-checks/` changed.

Round 10 (worker, 26 Dec 2026), after verification round 2 failed on one finding

- Finding: the internal `serve` command passed its token argument straight into the record's file name, and wrote and renamed the record before checking its run held that token, so a crafted token could put a file outside the fixture folder.
- Reproduced first: `serve 1 '../../escaped'` in an owned copy renamed its record to `frame-fixture/escaped.server.json` (path printed by a rename hook), outside the run's own name. A new spec watching every `openSync`/`renameSync` of the serve process failed on the old code (exit 0 instead of 1).
- Fix in `scripts/remote-checks/frame-fixture.js`: a `TOKEN` pattern (exactly `randomUUID()`'s form); `runServer` refuses a run that is not a positive whole number or a token that does not match, before any file is named (exit 1, "serve needs a run number and its token"), and leaves without writing anything when its run is not current; `readClaim` accepts only a token of that form.
- Checks: targeted `npx vitest run` of the new and serve-related specs, 4 passed on this Mac; `npm run test:quiet -- frame-fixture.spec.ts live-test-copy.spec.ts` 51 passed on the Windows PC (Linux, none skipped), exit 0; `npm run checks` for typecheck, typecheck:spec, lint, check:ts-max-loc all passed on the Windows PC, exit 0. Builds not rerun: only `scripts/remote-checks/` changed.
