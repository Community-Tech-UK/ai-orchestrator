## Snapshot of capability-2057f6a3-3e6c-44f8-ba4f-57a30e067e55_history.md

# History: capability repair 2057f6a3-3e6c-44f8-ba4f-57a30e067e55

Evidence for each round. The plan's Status block says what is current.

## Round 1 (29 Dec 2026, implementing worker, queue item e7c02540-e6ee-4dd4-bb85-6fcaae2f6ddb)

### What was found

- The installed PC user's `.ai-orchestrator\remote-checks\config.json` is absent. Read-only check over `harness-checks`
  at 2026-12-29T17:12:36Z; the profile folder is there.
- The installed Windows worker was connected (build 1fd164f576b), takes queue jobs, and its Claude legacy sign-in
  reported signed in.
- James authorised writing that installed config on 21 Dec for the originating check (noted in
  `2026-11-08-plan-queue-jobs-on-other-computers_plan_livetest.md`). This plan supplies no production authority, so it
  was not written here. The sibling repair `capability-38c47191-eeeb-458b-9394-5d6c484c9459_plan.md` covers providing it.
- `dev-app.js worker-start --remote-checks` (capability 10ef67f1) already covers both commands from a job on a disposable
  worker. A job there ran the full suite on the Linux space in 8m 15s on 11 Dec. The missing part was putting that
  worker's config in the "configured but switched off" state.

### Checks

| When | Command | Result |
| --- | --- | --- |
| Before edits | `npm run test:quiet -- remote-run-winworker.spec.ts dev-app.spec.ts remote-checks.spec.ts` (paths under `scripts/remote-checks`) | exit 0, 310 tests, Windows PC |
| After edits | `npm run checks` | `typecheck` failed (a spec type lacked `linuxSpace`); typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer passed |
| After the fix | the same three spec files | 1 of 319 failed (a fixture had a doubled backslash) |
| After both fixes | `npm run checks -- "npm run typecheck" "npm run typecheck:spec" "npm run lint" "npm run check:ts-max-loc"` | exit 0, test Mac |
| Final code | the same three spec files | exit 0, 319 tests, Windows PC (includes the real-PowerShell tests of the new block) |
| Final code | `npm run checks -- "npm run lint" "npm run check:ts-max-loc"`, `bash -n remote-run.sh`, `git diff --check` | exit 0 |

The full suite was not run here (queue worker rule).

### Probe by the implementer on the real PC

Not the independent checker's probe, which is still to do.

1. `dev-app.js start --pc --port 9788 --data /tmp/aio-lt-2057f6a3` (tree 185bb37369b53f89c0465469f0eea81f54bffe5f);
   remote nodes on at port 4979; pairing token piped to
   `worker-start --port 9788 --coordinator-port 4979 --remote-checks`. Node 827a3f55-6b0a-454d-adcf-87113f38e81c,
   `remoteChecks: true`.
2. `worker-linux-space status` gave `testRuns: true`; `off` gave `false`; `status` gave `false`.
3. Windows' own Node ran `scripts/run-tests-quiet.js` with `AIO_REMOTE_CHECKS_DIR` set to the worker's config folder:
   exit 1, "A full run was not started: test runs are turned off for the Windows PC's Linux space." The worker's
   `runs.jsonl` recorded `ranOn: none` with the same reason. This was started by hand, not from a job or a model turn.
4. `on` gave `testRuns: true`. `worker-stop` reported processGone, folderGone, registryGone and nodeRevoked all true;
   afterwards there was no `authorized_keys` line or fixture folder for the port, and the installed config was still
   absent. The copy was stopped and its data folder removed.

The refusal took about 3 minutes to appear (18:14:15 to 18:17:10) because that hand-run started from the copy's Linux
checkout, which Windows reads over `\\wsl.localhost`, and the runner checks installed packages before it decides where
to run. A job folder is on the Windows disk. The time to refuse from a real job has not been measured.

### Still open for the originating check

It asks for an installed Windows-worker job. That needs the installed worker's config (absent) and a job placed on that
worker, which a queue worker cannot start. `npm run checks` from a job on a Windows worker has not been run yet.

## Round 2 (29 Dec 2026, resumed worker): review finding fixed

Finding: the switch only tested that its paths exist, so a Windows directory junction could take its read or write
outside the disposable worker folder.

- Reproduced first, with real PowerShell on the PC: four new tests failed. A junction at the worker folder, `home` or
  `remote-checks` was followed, and a hard link planted as `config.json.next` let the write overwrite an outside file.
- Fix (`remote-run.sh`, Windows block): the worker folder, `home`, `remote-checks` and `config.json` are each refused if
  they are a reparse point, before anything is read. A leftover `config.json.next` is deleted before it is written.
- File symbolic links are not planted by a test (they need extra Windows rights); the same attribute check covers
  `config.json`.
- Also checked, outside this change: `Remove-Item -Recurse -Force` on the PC leaves a junction's target alone, so
  `worker-stop` does not follow one (throwaway temp folders, removed).

| Command | Result |
| --- | --- |
| `npm run test:quiet -- scripts/remote-checks/remote-run-winworker.spec.ts` (before the fix) | 4 of 56 failed, the new tests, Windows PC |
| `npm run test:quiet -- ` winworker, dev-app and remote-checks specs (after) | exit 0, 323 tests, Windows PC |
| `npm run checks -- ` typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints | exit 0, Windows PC |
| `bash -n scripts/remote-checks/remote-run.sh`, `git diff --check` | exit 0 |

The full suite, `build:main` and `build:renderer` were not run this round (no application code changed).

## Round 3 (29 Dec 2026, resumed worker): review finding fixed

Finding: the switch refused reparse points only, so a `config.json` that was an NTFS hard link to a file outside the
worker folder was read, on `status` too.

- Reproduced first with real PowerShell on the PC: the new test failed (`status` answered `linux-space` from a
  hard-linked config).
- Probe on the PC (PowerShell 5.1.26100, not elevated, throwaway temp folder since removed): `Get-Item` `LinkType` says
  `HardLink` for a linked file but is empty while another program holds it open exclusively. `fsutil hardlink list`
  needed no elevation and listed both names in both cases.
- Fix (`remote-run.sh`, Windows block): before the config is read, `fsutil` must list exactly one name for it; a failed
  listing is refused too.

| Command | Result |
| --- | --- |
| `npm run test:quiet -- scripts/remote-checks/remote-run-winworker.spec.ts` (before the fix) | 1 of 57 failed, the new test, Windows PC |
| `npm run test:quiet -- ` winworker, dev-app and remote-checks specs (final code) | exit 0, 324 tests, Windows PC |
| `npm run checks -- ` typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints | exit 0, test Mac |
| `bash -n scripts/remote-checks/remote-run.sh`, `git diff --check` | exit 0 |

A run of these specs that lands on the test Mac passes with fewer tests (311): the real-PowerShell ones are skipped
there. To reach the PC, `AIO_REMOTE_CHECKS_DIR` named a temporary copy of the settings listing the PC only (removed).
The full suite, `build:main` and `build:renderer` were not run (no application code changed). No new probe with a real
disposable worker was made this round; the block that changed is run by the real PowerShell in the tests.

## Round 4 (29 Dec 2026, resumed worker): leading-zero port finding fixed

Finding: `remote-run.sh` accepted `09763` as well as `9763`, and the per-port lock, folders and markers are named from
the text, so the Linux space switch and a start or stop of the same Windows worker could take different locks.

Fix: `devapp_port_ok` refuses a port that starts with `0` (no valid port from 1024 up needs one), so every per-port
action (start, stop, hold, resume, the Linux space switch and the copy actions) names the same lock. `dev-app.js` was
already sending `Number(port)`, and it is the only caller of these commands. Tests: `09500` is refused with exit 4 and
nothing asked of Windows, for hold, resume, the switch, start and stop.

| Command | Result |
| --- | --- |
| `npm run test:quiet -- scripts/remote-checks/remote-run-winworker.spec.ts` | exit 0, 58 tests, Windows PC |
| `npm run test:quiet -- scripts/remote-checks/dev-app.spec.ts` | exit 0, 220 tests, Windows PC |
| `npm run test:quiet -- dev-app-queue, live-test-copy, queue-live, windows-copy specs` | exit 0, 44 tests, Windows PC |
| `npm run checks -- "npm run lint"` | exit 0 |
| `npm run checks -- "npm run typecheck:spec" "npm run typecheck"` | exit 0 |
| `bash -n scripts/remote-checks/remote-run.sh` | exit 0 |

No new probe on the real PC this round; the checker's probe is still the last box.

## Round 5 (29 Dec 2026, verifier round 1 finding): no leftover temporary file after a failed replace

Finding: with the worker's config held open for reading and writing but not deleting, `worker-linux-space off` failed
(correctly, status still on) but left `config.json.next` in the worker's folder.

Fix: in the Windows block of `remote-run.sh`, the write and the replace sit in a `try` whose `finally` deletes
`config.json.next` (already gone when the replace worked; `File.Delete` of a missing file is a no-op). The failure is
still reported as before. New real-PowerShell test: holds the config open that way, asks for `off`, expects the failed
answer, the config unchanged and only `config.json` in the folder, then (released) `off` works.

| Command | Result |
| --- | --- |
| `npm run test:quiet -- scripts/remote-checks/remote-run-winworker.spec.ts` (before the fix) | exit 1, 1 of 59 failed: the new test, folder held `config.json.next`, Windows PC |
| `npm run test:quiet -- ` winworker, dev-app and remote-checks specs (after) | exit 0, 326 tests, Windows PC |
| `npm run checks -- "npm run typecheck" "npm run typecheck:spec" "npm run lint"` | exit 0, Windows PC |
| `bash -n scripts/remote-checks/remote-run.sh` | exit 0 |

No new probe on the real PC this round; the checker's probe is still the last box.

## Merge round (29 Dec 2026): main merged into the branch

- Conflict only in the vitest import line of `scripts/remote-checks/remote-run-winworker.spec.ts`: this branch added
  `createRequire` (route.js tests), main (f2848c124) added `vi` (Windows path mocking). Kept both. `remote-run.sh`
  merged cleanly; main's `Own-HostName` / own-manifest rule is intact and nothing from main is removed (`git diff main`).
- `npm run test:quiet -- scripts/remote-checks/remote-run-winworker.spec.ts scripts/remote-checks/dev-app.spec.ts`:
  exit 0, 2 files, 279 tests, ran on the Windows PC.
- `npm run checks -- "npm run typecheck" "npm run lint"`: exit 0, ran on the test Mac. `bash -n remote-run.sh`: ok.

## Resume round (30 Dec 2026): checker's fixture failure explained, probe on the merged tree

Parked because the verifier's `worker-start --remote-checks` (and the `--claude-stand-in` retry) exited 1, "the worker
did not register with the coordinator", although the copy logged "Node registered via RPC" before the socket closed.

Cause: the verifier's reviewed tree was the branch before b8aecd851, whose `remote-run.sh` called `Start-Worker 60`
(checked with `git show b8aecd851^1:scripts/remote-checks/remote-run.sh`). The PC takes 52 to 67 s to register, so the
worker registered just after the start gave up, killed it and revoked the node, which closed the socket. b8aecd851
merged `main` (ae1ae4be8, `$registerSeconds = 150`). No code change was needed here.

Probe by the resumed worker (not the independent checker's probe), tree b15ced755620c5da001d930d90f5da19e722799d:

1. `dev-app.js start --pc --port 9788 --data /tmp/aio-lt-2057f6a3`; over CDP saved `remoteNodesServerPort` 4979,
   `remoteNodesServerHost` 0.0.0.0, `remoteNodesEnabled` true; stopped and started the copy with the same data folder.
2. Pairing token issued in the copy and piped to `worker-start --port 9788 --coordinator-port 4979 --remote-checks`:
   exit 0 at 08:52:17 UTC (asked 08:50:38). Node c5d309f6-e5d1-44f5-b344-56fe5429fd70, `remoteChecks: true`,
   `remoteNodeList()` showed it connected.
3. `worker-linux-space status` testRuns true; `off` false; `status` false; `on` true (all exit 0). The worker's
   config keys after the round trip: host, label, queueChecks, ssh, sshConfig, testRuns (nothing else changed).
4. Windows Node (`cmd.exe` → `node.exe`, platform win32) ran the copy's real `route.js` against the worker's
   `remote-checks` folder with its `work` folder as root: off gave `{"kind":"stop","reason":"test runs are turned off for
   the Windows PC's Linux space"}` with checks still on the Linux space; on gave `{"kind":"remote","turn":false}`. The
   probe's temporary Windows folder was removed afterwards (confirmed absent).
5. `worker-stop`: processGone, folderGone, registryGone, nodeRevoked all true; `remoteNodeList()` empty. Copy stopped;
   `/tmp/aio-lt-2057f6a3` on the PC's Linux space removed (confirmed absent).

| Command | Result |
| --- | --- |
| `bash -n scripts/remote-checks/remote-run.sh` | exit 0 |
| `npm run test:quiet -- scripts/remote-checks/remote-run-winworker.spec.ts scripts/remote-checks/dev-app.spec.ts` | exit 0, 279 tests, Windows PC |
| `npm run checks -- "npm run typecheck" "npm run typecheck:spec" "npm run lint" "npm run check:ts-max-loc"` | exit 0, Windows PC |
