## Snapshot of capability-d3d87b17-142e-4e2c-a17d-d908853badb7_history.md

# History: capability repair d3d87b17 (live-test copies using the test Mac's Claude sign-ins)

## Round 1, 25 December 2026

### What was built

`dev-app.js start --claude-sign-in <folder>` (at most twice, development copies on the test Mac). The names travel to
`remote-run.sh`, which passes them to the copy as `AIO_LIVETEST_CLAUDE_SIGN_INS`. The app derives each path itself
(`live-test-context.ts`) and registers an account `ltshared--<folder>` through the existing shared-home map
(`live-test-shared-sign-ins.ts`). For those accounts there is no seeding, Sign in command, token mint, automatic
sign-in repair or use on another computer. `createProfile` gained a fixed ID suffix.

### Runtime evidence (copy on port 9741, test Mac, tree c2771725)

- Wrong folder name: refused, and the six real names were listed. Repeated after the review fix below.
- Without the option (baseline): the copy listed only the default account. This is the missing action reproduced.
- With `claudeadapt-1-e9c1` and `claudeadapt-2-19f0`: both listed `authenticated`, plan `team`, switched off until
  enabled. The same start replaced the baseline copy.
- Enabled both, ordered them before the default account, then one Haiku chat ("Reply with the single word ONE"):
  - 10:09:52 (test Mac clock) routed to account 1; 10:09:54 Claude reported the limit (`usage-overage`), notice shown:
    weekly allowance used, resets Sunday 27 December 16:00.
  - 10:09:55 `account_failover_performed` to account 2, `outcome: switched`, and the account-switched notice.
  - Account 2 was also out (resets Saturday 26 December 07:00); no further move because of the 5-minute switch cooldown,
    and the session held.
  - The request was not sent a second time.
- After the chat and again after `stop`: both folders had the same inode, mode and entry names as before, and neither
  had gained a `.credentials.json`. Claude itself writes its ordinary session files inside them while running.
- The copy's data folder, workspace and its one test chat record were then removed from the test Mac.

### Found, not part of this change

LT-1517 (filed in the live-test remediation register): the limit struck before Claude had saved the first turn, so the
second account's saved chat holds only Harness's "continue" notice and never received the request. The chat was created
with `initialPrompt`.

### Review and checks

A fresh reviewer (same model family) found no way past the safety rules and three small points: a mistyped folder name
stopped a running copy before refusing (fixed: checked first, test added), one refusal test could pass for the wrong
reason (fixed), and an account added after ownership was acknowledged starts switched on (documented in the runbook; it
is the pool's own behaviour). The plan's "Mac only" wording for the far script was corrected. Nothing but the real copy
covers the one-line registration call in `ipc-main-handler.ts`.

Targeted tests, typecheck, spec typecheck, lint, file-size check and main build passed. The one failing test
("writes a Windows worker script that PowerShell parses without errors") also failed before any edit: the PC's Linux
space cannot execute PowerShell. The renderer build and UI-hint check were not run (no renderer change), and the full
suite is left to the verifier.

### Not proven

Codex, a signed package, the Windows PC and worker computers are outside this control. Joining an existing copy with
the same folders is covered by tests, not by a real Mac run.

## Round 2, 25 December 2026: the first independent check's two findings

### Finding 1: a wrong folder name could stop a running copy

Cause: the far refusal answered `failed`, which `dev-app.js` cleans up with an ownerless `devapp-stop <port>`; and the
start stopped older copies (busy or unfit computer) before the far script had looked at the names. Now `dev-app.js` asks
each candidate Mac with the new `devapp-sign-ins` command before it stops anything, stops nothing while none has
answered, and returns with the list of names when none has them. The far start still checks, answers `refused`, and a
`refused` start is not cleaned up.

### Finding 2: a linked parent folder was accepted

Both checks looked only at the named folder. The shell check now also refuses a link at `harness` or
`claude-cli-profiles`; the app requires the folder's real path to be exactly that place under appData; and the account
home resolver refuses a borrowed folder whose real path has changed since launch. A worker's `claudeAccountHomes` entries
resolve as before. No folder on this Mac or the test Mac is reached through a link.

### Checks

- The new tests fail on the round 1 code and pass after the fix. The four launcher tests were re-run that way after a
  mistake in their first version's setup was corrected.
- Seven affected test files: 373 passed on the Windows PC, including join/replace (it needs `ps`, which this session
  refuses, so it fails when run here, before and after the change).
- `typecheck`, spec typecheck, `lint`, `check:ts-max-loc` and `build:main` passed. `eslint` run directly on
  `dev-app.spec.ts` reports one array-type error on a line from 16 December; `npm run lint` does not cover scripts.

### Runtime evidence (copy on port 9747, test Mac, tree e024e6e6, no chat sent)

- Both real folders listed with `bindingState: authenticated` under the stricter check.
- A start on the same port and data folder with `claudeadpat-1-e9c1` exited 1, listed the six names, said nothing was
  stopped or started, and the running copy still answered with both accounts.
- The same names in the other order joined the running copy (not proven on a real Mac in round 1).
- `stop`: both folders had the same inode, mode and entry names as before. The copy's data folder was then removed.

## Round 3, 25 December 2026: full test run failed after main was merged in

- One of 59980 tests failed: "starts a session in exactly that folder and writes nothing into it" in
  `live-test-shared-sign-ins.spec.ts`.
- Cause: main (`342f2a7a7`) now gives every pooled Claude route `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG`
  (`CLAUDE_POOLED_SESSION_ENV`). A borrowed account is a pooled route, so it gets it too. The expectation predated that.
- Fix: the test now expects the shared constant plus `CLAUDE_CONFIG_DIR`. No product code changed.
- `npm run test:quiet`: exit 0, 4378 files and 59965 tests passed (Windows PC). `typecheck`, `typecheck:spec`, `lint`,
  `check:ts-max-loc` and `build:main`: passed. The lines added by the direct change `8a0fb8d16` are all still present.

## Round 4, 26 December 2026: three checker findings fixed

1. A sign-in folder named `none` could stop the running copy instead of joining it. The far script reports the names as a
   string and `sameNames` read `none` as "no names" (the fake-key record's word). Fix: `sameNames` takes the word that
   means none; only fake keys pass `none`, sign-ins use the empty record. `devapp_sign_in_names` now prints nothing (not
   `none`) when there are no folders, and the messages say so in words.
2. A folder owned by another user passed the launcher's checks, so a start could replace the running copy before the
   app refused it. Fix: `devapp_sign_in_folder` also requires `-O` (owned by this user), so both `devapp-sign-ins` and
   `devapp-start` refuse it before anything changes.
3. The app could keep using a borrowed folder after it stopped meeting the launch checks. Fix: one check,
   `isLiveTestSharedSignInFolder` in `live-test-context.ts` (a folder, not a link, this user's, real path equals itself),
   used at launch and by the account home resolver every time a borrowed account is resolved. The Claude quota probe for
   a borrowed account re-resolves before every credential read, so a changed folder is reported and nothing is read.
   Worker `claudeAccountHomes` resolution is unchanged from main.

### Checks

- New tests: `none` folder joins its own copy and a no-names start replaces it (dev-app.spec); folder replaced by a file,
  folder of another user, and quota probe reads nothing after the folder changes (live-test-shared-sign-ins.spec);
  the shared check for own/foreign/link/file/missing/below-a-file/reached-through-a-link (live-test-context.spec). Each
  asserts behaviour the round 3 code did not have.
- Not unit-tested: the shell `-O` refusal, as a folder owned by another user cannot be made without root. The app-side
  owner check is covered by mocking `process.getuid`.
- `test:quiet` on dev-app.spec.ts + live-test-context.spec.ts: 279 of 280 passed, the one failure being my first
  version of the owner launch test (the copy's own ownership checks also call `getuid`); replaced with a direct test,
  then live-test-context.spec.ts 55 passed. live-test-shared-sign-ins.spec.ts 14 passed. account-quota-probes, the
  cli account-pool specs, claude-token-service and provider-sign-in-repair: 7 files, 128 passed.
- `npm run checks`: exit 0 (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main,
  build:renderer; Windows PC). `bash -n remote-run.sh` ok. All 18 lines added by direct change `8a0fb8d16` still present.
- No runtime probe this round; the checker's probe is the remaining plan item.

## Round 5 (27 December 2026): merge of main

- Conflicts in `scripts/remote-checks/dev-app.js` (option defaults; parse checks) and `dev-app.spec.ts` (parse type).
  Kept both sides: main's `checkoutProgram` option and its check that `--checkout-program` excludes stand-in, test
  browser and Codex login identity; this branch's `claudeSignIns` and its test-Mac-only check. The two options belong to
  different actions (`worker-start` and `start`), so they never meet.
- Direct change 8a0fb8d16 (`/init` for Windows programs) kept: `git diff MERGE_HEAD -- remote-run.sh` shows only this
  branch's sign-in additions.
- Checks: targeted tests (dev-app, dev-app-queue, live-test-context, claude-token-service, live-test-shared-sign-ins,
  provider-sign-in-repair) 6 files, 373 passed, exit 0 (Windows PC); `npm run checks` all 7 passed, exit 0 (test Mac);
  `bash -n remote-run.sh` 0; `node --check dev-app.js` 0; generate:ipc/aliases/architecture 0 with no file changes.

## Round 6 (28 December 2026): verification round 1's three findings

1. Folder gone after the launcher's first check, busy test Mac with an older copy: the launcher stopped that copy, then
   refused. Fixed: `remote-run.sh devapp-stop <port> - <folders>` looks at the folders under the start lock and answers
   `refused` (stopping nothing) when one is gone; `dev-app.js` uses it for the busy-computer stop in a sign-in start and
   then exits 1. `devapp-start` now checks the folders after taking the start lock, not before. A copy on another
   computer that this start cannot use (the PC) can still be stopped before the test Mac refuses, as no lock spans two
   computers; the launcher now records every stop it made and the refusal says so instead of "Nothing was stopped".
2. Two folders, one free account slot: the first account was saved, then startup threw. Fixed: registration counts the
   missing accounts first and adds all or none; with no room it logs a warning and the copy starts without them.
3. No shell test for another user's folder: added one that points the test's own copy of remote-run.sh at `/usr` (where
   `bin` is root's) and at an owned folder. Another user's `bin` is refused by `devapp-sign-ins`, `devapp-start` and the
   guarded `devapp-stop`, and the running copy is left alone; the owned one is accepted and the guarded stop stops it.
   Skipped only when the tests run as root.

### Checks

- `npm run test:quiet -- live-test-shared-sign-ins.spec.ts`: 16 passed (2 new), exit 0.
- `npm run test:quiet -- dev-app.spec.ts -t <sign-in, fake-key, busy, paused filters>`: 31 passed, including the 3 new
  launcher/far tests (the other-user test ran, not skipped), exit 0 (Windows PC).
- `npm run test:quiet -- dev-app.spec.ts live-test-shared-sign-ins.spec.ts live-test-context.spec.ts`: 309 passed, exit 0.
- `npm run checks`: all 7 passed, exit 0 (test Mac). `bash -n remote-run.sh` 0. `npx eslint` on the two edited source
  files after the last comment edit: 0. Every line added by direct change 8a0fb8d16 is still present.
- No runtime probe this round; the checker's probe is the remaining plan item.

## Round 7 (28 December 2026): verification round 2's three findings

1. An existing Claude adapter reused its saved borrowed folder on a resident restart or one-shot turn without checking
   it again. Fixed: `ClaudeCliAdapter.spawnProcess` (every process: first, restart, one-shot, `--version`, `--help`) and
   `prepareHandedInLogin` (before a stored login is read or refreshed) call `recheckLiveTestSharedSignIn`
   (`account-adapter-guards.ts`), which resolves the account again and refuses when the folder is no longer valid or is
   not the folder the session was made with. An independent review (Opus subagent) found `ClaudeCliProvider` built its
   adapter without `accountProfileId`, so the recheck could not see the account; it now passes it as the factory does.
2. A restart stopped the busy test Mac's copy, then waited, and could be refused later. Fixed in `dev-app.js`: a sign-in
   start never stops its own copy ahead of time; it waits, except that a computer busy only with copies (its own among
   them) gets the start at once. Copies on computers the start cannot use are stopped, for a sign-in start, only after
   a start succeeds (a tunnel here holding the port still goes just before, as before). In `remote-run.sh devapp-start`,
   every check that can turn the start away (taken, copy count, package and Windows checks) now runs before any copy is
   stopped, and the count leaves out the copies it replaces. This also changes one pre-existing case: a start turned away
   as full no longer stops the data folder's earlier copy first (test updated to the new rule, plus a new test).
3. The guarded `devapp-stop <port> - <folders>` could stop another copy after the port changed hands. Fixed by removing
   it: nothing needs it now, and `devapp-stop` is back to `<port> [owner]` as on main.

Follow-up noted, not in scope: `dev-app.js` non-sign-in stops (`stopOlderCopy` for a busy copy, a copy elsewhere, or
the recorded earlier copy) still stop by port after an earlier look, as on main.

### Checks

- `npm run test:quiet -- scripts/remote-checks/dev-app.spec.ts`: 239 passed, exit 0 (Windows PC), after the last edit.
- `npm run test:quiet --` live-test-shared-sign-ins, claude-cli-provider, provider-parity, adapter-descriptors,
  claude-cli-adapter.hardened-login, claude-cli-adapter specs: 6 files, 160 passed, exit 0. Earlier in the round: all 16
  `claude-cli-adapter*.spec.ts` plus account-pool specs, 20 files, 242 passed, exit 0.
- `npm run checks`: all 7 passed, exit 0 (Windows PC), after the last edit. `bash -n remote-run.sh` 0;
  `node --check dev-app.js` 0. Direct changes 8a0fb8d16 and 806e7b2d3 untouched (this round changed no line of them).
- No runtime probe this round; the checker's probe is the remaining plan item.

## Round 8 (28 December 2026) — parked on `check:ts-max-loc`

- Cause: not this job. `src/main/ipc/handlers/vcs-handlers.ts` is 1043 lines on `main` (commit c9af66fc1, "Dec updates 5"),
  1 over its 992 + 50 limit; this branch never touched it. `base-cli-adapter.ts` (1040 in the verifier's run) is 1037 on
  current main and already passes.
- Fix: applied in the worktree the identical hunk already staged in the root checkout (folds the `setRepos` reply object
  onto one line), so the later merge is the same change on both sides. File now 1039 lines. No behaviour change.
- Checks: `npm run check:ts-max-loc` exit 0 (local); `npm run checks` exit 0 (Windows PC: typecheck, typecheck:spec, lint,
  ts-max-loc, ui-hints, build:main, build:renderer); `npm run test:quiet` on vcs-handlers, dev-app, live-test-context,
  live-test-shared-sign-ins, claude-cli-provider, claude-token-service and provider-sign-in-repair specs: 7 files, 417 tests
  passed, exit 0.

## Round 9 (29 December 2026): post-merge `npm run test:quiet` failure

- Failure: `plan-queue-item-stage.spec.ts` › "landing turns marks the landing job…" threw `Invalid fixture PID: 0`
  (Windows PC run, 1 of 61490). Not this job's code: the spec is unchanged from `main`.
- Cause: the test waited only for the PID file to exist. The gate script writes it with `echo $! > file`, and the
  shell's `>` creates the empty file before `echo` writes, so a read in that gap gives `''`, which `Number` turns into 0.
- Fix: wait until the file holds a positive integer before reading it. Same change to the identical first read in
  `plan-queue-pause-landing.spec.ts`. Test-only; no product change.
- Direct changes d820580d5 (`vcs-handlers.ts`, now identical to main) and 370bb2e3d (`remote-run.sh`, every added line
  still present) are both ancestors of HEAD and kept.
- Checks: `npm run test:quiet --` the two specs: 20 passed, exit 0; `npm run checks -- typecheck, typecheck:spec, lint`:
  exit 0; full `npm run test:quiet`: 4417 files, 61475 tests passed, exit 0 (Windows PC, 15m 52s).

## Round 10 (29 December 2026): verifier round 2 findings

1. Delayed stop could hit another test's copy that took the PC's port while the Mac built. Fix: `stopOlderCopy` now sends
   the data folder it saw (`devapp-stop <port> - <data>`); `cmd_devapp_stop` compares it with the port's record under the
   start lock and answers `refused` (stops nothing) when it differs. Every caller passes it (busy replace, copies elsewhere
   after the start, `leaveEarlierCopy`), and counts a computer as "stopped on" only when the stop went. `leaveEarlierCopy`
   also skips a port with no copy. Tests: launcher fixture changes the PC copy to `/tmp/aio-lt-other` during the Mac build
   and sees the stop refused and that copy kept; far-script test of refuse, wrong forms (exit 4) and matching stop.
2. A folder gone during a replacement's build made the launch fail after the old copy had stopped. Fix: the copy no longer
   checks folder presence at launch (`parseSharedSignIns` still checks names, platform and mode and derives the path);
   the resolver, quota probe and adapter check on every use, so the account is listed but refused.
   `registerLiveTestSharedSignIns` logs a warning naming the folder, and the far job prints a line after ready when a
   folder is gone. The launcher still refuses a wrong name before anything stops. Tests updated in
   `live-test-context.spec.ts` (opens, folder check false) and new ones in `live-test-shared-sign-ins.spec.ts`.
3. Hardened login refresh could run and reread after the folder changed. Fix: `prepareHandedInClaudeLoginEnv` takes
   `checkFolder`, which `prepareHardenedClaudeLoginEnv` runs before the first read, before the refresh request and
   before the reread (a refusal returns null, which leaves the spawn to `spawnProcess`'s own check). The adapter passes
   `recheckLiveTestSharedSignIn` for its profile and folder. Tests: refused before read, folder changed during the first
   read (no refresh, one read), changed during the refresh (no reread), unchanged (3 checks, fresh login).
- Runbook row now says a folder gone during the build leaves the account listed but unusable.
- Checks (all exit 0): `npm run test:quiet -- scripts/remote-checks/dev-app.spec.ts` 241 passed (the first run had 3
  failures on the old stop wording; those expectations now include the data folder); hardened-login,
  adapter hardened-login, live-test-shared-sign-ins, live-test-context specs 101 passed; dev-app-queue,
  queue-read-only, claude-cli-adapter specs 66 passed; `bash -n remote-run.sh`; `npm run checks` all 7 (test Mac);
  after the last small edit, `npm run checks -- lint typecheck` and the four stop-related launcher tests again.

## Round 11 (29 December 2026): verifier round 3 finding

- Finding: a refused sign-in start could already have stopped this test's copy on the Windows PC. Reproduced with the
  launcher's fake-SSH fixture: a new test starts a copy on the PC (`--pc`), holds the port here with a stand-in tunnel
  that ends when the PC copy goes, then runs a sign-in start that the test Mac refuses. Against the old launcher it
  failed: the output began "stopping this test's older copy" and lacked "Nothing was stopped or started".
- Cause: the start loop called `leaveEarlierCopy` (stop the copy whose tunnel here holds the port) before `startOn`, for
  every start. The round 10 test seeded the PC copy without a tunnel record here, so it never took that path.
- Fix (`scripts/remote-checks/dev-app.js`): `startOn` takes `onReady`, run after the far script reports ready and before
  the local port wait and tunnel. A sign-in start passes one that stops the copies elsewhere and then the earlier copy;
  nothing is stopped before. Starts without sign-in folders behave as before. The separate after-success
  `leaveElsewhere` call is gone, as `onReady` covers it, and the earlier copy is stopped once only.
- Test: `keeps this test's earlier copy elsewhere, and its tunnel here, when the test Mac refuses, and stops it once the
  new one is ready`: refused run sends a Mac `devapp-start`, no `devapp-stop`, PC copy and tunnel stand-in still there;
  the next run sends the Mac start before the single PC stop, the stand-in exits and the copy runs on the test Mac.
- Checks: new test against the old launcher: 1 failed (the reproduction above). With the fix,
  `npm run test:quiet -- scripts/remote-checks/dev-app.spec.ts`: 242 passed, exit 0 (Windows PC). `npm run checks`: all 7
  passed, exit 0 (Windows PC). `node --check dev-app.js` 0; `bash -n remote-run.sh` 0.

## Round 12 (29 December 2026): verification round 1 findings

1. A same-Mac sign-in replacement stopped the running copy before the new one had built (`cmd_devapp_start` stopped
   `$dir` and earlier ports under the lock, then launched the job that checks out and builds). Reproduced: the new
   far-script test "joins a copy started with the same folders, never replaces one, and leaves the folders when it
   stops" fails against the old `remote-run.sh` (1 of 241 failed). Decision: on one computer the old and new copy share
   the data folder (and, on one port, the port folder), so build-then-stop needs a staged copy and a swap; instead a start
   with sign-in folders is refused when this data folder already has a live copy there (other names, files or port). It
   prints the port to stop (`dev-app.js stop --port <p>`) and answers `refused`, so `dev-app.js` cleans nothing up and
   says nothing was stopped. Starts without sign-in folders behave as before. `dev-app.js` now sends such a start to the
   test Mac at once (busy or not) to get the refusal, rather than the old copies-minus-one busy rule. Docs: dev-app.js
   header and usage, the runbook row, remote-run.sh comments, live-test-context.ts comment. Tests: the fake far script
   refuses as the real one does; launcher tests updated (refused busy and quiet, copy record unchanged, no stop; joins
   after the copy goes); far-script tests (same port with other names, other port, other files: each refused naming port
   9564, the stand-in job keeps running, record unchanged; the other-user test now stops the copy before taking its own).
2. The credentials reader opened `<configDir>/.credentials.json` after a Keychain miss without checking the folder
   again. Fix: `ClaudeCredentialsReaderOptions.checkFolder`, run right before the Keychain read and again right before
   the file read; its error is passed on. The quota probe passes the resolver check as `checkFolder` (the outer wrapper
   is gone); hardened login passes its `checkFolder` into each `readStoredLogin` (deps signature now takes it) and still
   checks before the refresh request. Reproduced: new reader tests, a hardened-login test with the real reader, and a
   probe test with the real reader and file read (only the Keychain stood in, folder swapped for a link during it) all
   fail against the old code (13 of 61 failed, including those three) and pass with the fix.
- Checks (all exit 0): `bash -n remote-run.sh`; `node --check dev-app.js`; `npm run test:quiet --` reader,
  hardened-login, adapter hardened-login, live-test-shared-sign-ins, account-quota-probes, live-test-context specs: 6
  files, 131 passed (Windows PC); `npm run test:quiet -- scripts/remote-checks/dev-app.spec.ts`: 241 passed (one launcher
  test folded into another); `npm run checks`: all 7 passed (Windows PC).

## Round 13 (29 December 2026): verification round 2 findings

1. Another test's copy could be stopped through a shared checkout and port: `start` treated a running tunnel record as
   this test's whenever the checkout matched (`tunnelHere`), and `leaveEarlierCopy` then stopped the record's data
   folder, even when it differed from this start's `--data`. Pre-existing for starts without sign-in folders too. Fix:
   `tunnelHere` also needs `previous.data === options.data`; otherwise the port here is someone else's and the start is
   refused as "port in use" before anything is sent or stopped. New launcher tests (with and without sign-in folders: a
   PC copy of /tmp/aio-lt-first holding the port, start of /tmp/aio-lt-second) fail against the old code and pass.
2. Cleanup after a failed launch sent a bare `devapp-stop <port>`, which stops whatever holds the port. Fix: `startOn`'s
   cleanup sends `devapp-stop <port> - <data>`, so the far script stops it only while the port still has this start's
   data folder (checked under its lock), and says so when it was left alone. New launcher test (another data folder's
   copy takes the port while the failed copy builds) and the tightened "fails, saying why" test fail against the old
   code and pass.
3. A running session read helper files through its cached borrowed folder without a check (system-message helper usage,
   the exit handler's stopped-helper list, and the resume cost seed). Fix: `ClaudeCliAdapter.claudeFilesConfigDir()`
   runs `recheckLiveTestSharedSignIn` on each read and returns null (read nothing) when the folder fails; the
   system-message host, `reportStoppedHelpers` and the cost seed use it. New test in live-test-shared-sign-ins.spec
   (folder swapped for a link to identical files mid-session: helper meta not read, no transcript path) fails with the
   check disabled and passes with it.
- Checks (all exit 0, Windows PC): `npm run test:quiet -- scripts/remote-checks/dev-app.spec.ts` 244 passed (old code: 4
  failed, the new and tightened tests); live-test-shared-sign-ins, adapter stopped-helpers, subagent-details,
  hardened-login specs 36 passed (check disabled: the new test failed); 8 adapter-adjacent specs 117 passed;
  `npm run checks -- typecheck, typecheck:spec, lint, check:ts-max-loc, build:main` all passed.

## Round 14 (30 December 2026): merge of main (pinned-Codex job ids) and the parked item's two findings

Merge (coordinator-started; conflicts in dev-app.js, dev-app.spec.ts, remote-run.sh, live-test-context.ts and its spec):
main's job-id identity rules win. Removed this branch's own stop-by-data-folder (`devapp-stop <port> - <data>` in
remote-run.sh, `startOn` cleanup and `stopOlderCopy` in dev-app.js, and their tests); every stop now names a job id
(`stopOwnCopy`). `devapp-start` arguments are now `[mode] [unlock] [fake-keys] [owner|none] [codex-pin|none] [sign-ins]`;
a copy joins only with the same tree, fake keys, Codex pin and sign-in folders; `devapp-load` reports `claudeSignIns`
beside `codexPin` and `job`. The launcher's `stoppedOn` bookkeeping is gone: a sign-in start stops nothing before its own
ready line (round 11), so a refusal always says "Nothing was stopped or started". Kept from this branch: `tunnelHere`
needs the same data folder (round 13), refuse-instead-of-replace on the test Mac (round 12), folder checks under the lock.
`live-test-context.ts` keeps both `codexPin` and the sign-in parse. Main's Codex-pin far tests transpile
`live-test-context.ts`, which now imports `live-test-shared-sign-in-ids.ts`, so that fixture transpiles it too.

1. Finding 1 (another test's app reported ready). Main's `cmd_devapp_start` waits on and answers about its own job id
   only. `startOn` now runs `onReady` (stop copies elsewhere, then the earlier copy) only after the ready line's job id
   and Codex-pin checks. Tests: far script, "fails, stopping nothing, when the copy it joined while building is replaced
   by another data folder's ready copy" (real remote-run.sh: a building copy with the folder is joined; after the start
   has read its job id and unlocked, the port gets another job id, data folder and no sign-ins, state ready; result is
   `failed ... replaced` with the joined job id, the stand-in job and the replacement's record stay, its clean-up by that
   id answers `left`). With the job checks taken out of the wait it fails (reports ready), reproducing the finding.
   Launcher: "fails, stopping nothing elsewhere and giving no receipt, when another test's copy replaced its own on the
   test Mac while it built" (no PC stop, no receipt, far stop by job id leaves the replacement).
2. Finding 2 (a running session takes another turn). `ClaudeCliAdapter.checkSignInFolderBeforeTurn()` runs
   `recheckLiveTestSharedSignIn` before each turn is written, in `sendInputImpl` and in `sendRaw`'s user-message path.
   Test "writes no further turn to a running session once its folder is replaced by a file / turned into a link" (real
   `sendInput`/`sendRaw`, recording formatter): with the check disabled both cases fail (turn two resolved), with it
   both pass.
3. The folder rule, where each check is and its test (all in `live-test-shared-sign-ins.spec.ts` unless named):
   - each resolve (`resolveAccountProfileHome`): "refuses once the folder is gone / a link / an ordinary file / another user's";
   - each process start (`ClaudeCliAdapter.spawnProcess`): "starts nothing more from a session made earlier once its folder is %s";
   - each new turn (`checkSignInFolderBeforeTurn`): "writes no further turn to a running session once its folder is %s";
   - each stored-login read and the refresh (`prepareHandedInLogin`): "reads no stored login from the folder once it has
     changed", and `claude-hardened-login.spec.ts` "reads nothing once the folder is refused", "starts no refresh ...";
   - each credentials store read (`ClaudeCredentialsReader` `checkFolder`): `claude-credentials-reader.spec.ts` "checks
     right before the Keychain and again before the file ..."; quota probe: "checks the folder again right before each usage read";
   - each read of the session's own files (`claudeFilesConfigDir`): "reads no helper files from the folder of a running session".
   A turn already running is left to finish. Plan design, runbook row and code comments now say exactly this.

## Round 15 (30 December 2026): verification round 1 findings

1. **Compaction request after the folder changed.** `ClaudeNativeCompaction`'s `writeRaw` callback in
   `claude-cli-adapter.ts` wrote `/compact` through the formatter without the folder check. It now calls
   `checkSignInFolderBeforeTurn()` first; a failed check rejects `writeRaw`, so `compact()` answers `false`, nothing is
   written and no compaction stays pending. Test: `live-test-shared-sign-ins.spec.ts` "sends no compaction request to a
   running session once its folder has changed" (real recording pipe, resident and version-supported).
2. **One-shot turn after the folder changed during attachment preparation.** `sendMessage`'s `sendInput` now calls
   `checkSignInFolderBeforeTurn()` after `processAttachments` and before admission and the write (the formatter has no
   await between there and the stdin write). A failed check goes through `turn.failInput`, which ends the process.
   Test: "writes no one-shot turn once its folder changes while attachments are prepared after the process started".
3. Both new tests were run with the two checks removed: both failed ("still waiting" instead of `false`; "Claude CLI
   exited with code 1" with one write). With the checks: pass. The checker's own reproduction
   (`_scratch/capability-review-vitest.config.ts`, 3 tests) passes.

Checks (Windows PC via the quiet runner / `npm run checks`):
- `npm run test:quiet -- src/main/providers/account-pool/live-test-shared-sign-ins.spec.ts` exit 0 (27 tests)
- `npm run test:quiet --` 17 `claude-cli-adapter*` / `claude-native-compaction` specs + sign-in + hardened-login specs: exit 0 (19 files, 250 tests)
- `node node_modules/vitest/vitest.mjs run --config _scratch/capability-review-vitest.config.ts` exit 0
- `npm run checks -- typecheck, typecheck:spec, lint, check:ts-max-loc`: typecheck, lint, max-loc exit 0; typecheck:spec
  first failed on `Promise.withResolvers` in the new test (lib target), replaced with plain promises, then exit 0.

## Round 16 (30 December 2026): post-merge test failure

- Failure after main was merged in: `npm run test:quiet` on the Windows PC, 1 of 63224 failed:
  `src/main/orchestration/cross-model-review-worker-offload.spec.ts` (new on main) replaced the whole
  `account-adapter-guards` module with a stub holding only `resolveClaudeAccountSpawnEnv`, so this branch's
  `recheckLiveTestSharedSignIn` (called from `ClaudeCliAdapter.checkSignInFolderBeforeTurn` before each turn) was missing.
- Fix: that spec now spreads `importOriginal()` and overrides only `resolveClaudeAccountSpawnEnv`, matching
  `review-sites-readonly.integration.spec.ts`. The real check returns early when no live-test sign-in is in use, which
  is the case in that spec. No product code changed.
- The only other whole-module stub (`claude-live-permission-spawn.spec.ts`) never sends a turn and passes; left as is.
- Checks: `npx vitest run` on the two specs, exit 0 (3 tests); `npx eslint` on the spec, exit 0;
  `npm run typecheck:spec`, exit 0; `npm run test:quiet` (Windows PC, 21m 13s), exit 0, 4470 files, 63209 tests passed.

## Round 17 (30 December 2026): second merge of main

- Conflict: `scripts/remote-checks/remote-run.sh` command dispatch only. Main added a `reporter` command (and a
  `redactor` case that merged cleanly) and put `reporter` in the usage line; this branch added `devapp-sign-ins`.
  Resolved by keeping both cases and both names in the usage line. No other file conflicted; branch diff against main
  is unchanged apart from main's own work.
- Checks: `bash -n remote-run.sh`, exit 0. `npm run test:quiet` on the 11 changed src specs (Windows PC), exit 0,
  228 tests. `npx vitest run scripts/remote-checks/dev-app.spec.ts` on this Mac with `AIO_REMOTE_CHECKS=off`, exit 0,
  325 passed, 1 skipped (PowerShell parse test, needs real PowerShell), 687s. Two earlier attempts at this file through
  `test:quiet` (remote Linux slot) and with a 9-minute `timeout` were cut off by the timeout while still progressing
  (the file runs serially and takes about 11 minutes), not hung. `npm run test:quiet` on `remote-run.linux.spec.ts` and
  `remote-checks.spec.ts` (Windows PC), exit 0, 110 tests. `npm run checks` (test Mac), exit 0: typecheck,
  typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer. `generate:ipc`,
  `generate:aliases`, `generate:architecture` left the tree unchanged.
