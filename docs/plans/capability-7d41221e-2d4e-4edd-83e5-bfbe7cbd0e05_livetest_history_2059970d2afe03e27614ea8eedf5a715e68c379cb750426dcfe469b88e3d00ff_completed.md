## Snapshot of capability-7d41221e-2d4e-4edd-83e5-bfbe7cbd0e05_history.md

# History: capability repair 7d41221e (isolated Windows worker fixture)

## Round 1 (2026-11-16)

- Reproduced the gap from this Mac over the existing remote-check SSH channel (read-only commands): WSL interop to Windows works by full path as the Windows user; Windows Node v24.22.1 and Git present; installed worker checkout and scheduled task found; no `.aio-worker-home` marker there (default home).
- Worker home comes from `.aio-worker-home` two folders above the bundle (`src/worker-agent/worker-home.ts`); self-update is off unless supervised and config `autoUpdate.enabled:false`; relay is off unless configured.
- Implemented in the worktree: `remote-run.sh` (devapp-worker-start/stop, embedded PowerShell, copy-stop hook, status line), `dev-app.js` (`--pc`, worker-start/stop, `readSecretPipe` replacing `readSigningPassword`), tests, campaign runbook; untracked capability runbook got a table row.
- Real-PC findings while building: WSLENV `/u` flag did not pass the token (plain name does); powershell.exe must not inherit stdin; the bundle needs an `electron` module (stand-in written, real one is 362 MB and triggers a download); `Get-CimInstance -Filter` quoting breaks inside bash single quotes (used Where-Object).
- Real failure-path run on windows-pc against a stand-in listener: worker launched natively, reached the port, failed to register, result `processGone:true, folderGone:true`, no leftover Windows files, no leftover listener.
- Checks: `npm run checks` all 7 green (test Mac). `npm run test:quiet -- scripts/remote-checks/dev-app.spec.ts`: 61 passed (before adding the far-side tests); `-t Windows` run: 13 passed. Full file rerun is in the final gate.
- Not verified: registration with a real coordinator; process survival after SSH ends (SSH to the PC from this Mac began timing out on banner exchange; `list_remote_nodes` shows windows-pc connected, 3 ms, so it looks like a source-specific limit, not an outage; retries stopped). Leftover: `/tmp/winworker-probe/remote-run.sh` in the PC's Linux space (a copy of the script).
- Final gate: `npm run test:quiet -- scripts/remote-checks`: 11 files, 339 passed (test Mac). `npm run checks`: 7 of 7 green. A bash 3.2 (macOS) quoting trap in the status line was found by the test Mac and fixed. Stand-in copy readiness now waits for ps.
- The PC was unreachable over SSH from this Mac for the last part of the round (banner timeout, also reported by the checks runner); the leftover `/tmp/winworker-probe` in its Linux space could not be removed: see follow-ups.

## Round 2 (2026-11-17), verifier round 1 findings

- Finding 1 (interrupted start left the worker until the copy stopped): fixed in `remote-run.sh` (`winworker_start_guarded`: trap on HUP/INT/TERM/PIPE and a 240 s bound, both end the start's process tree, then run the stop under the same lock, drop the `winworker` mark only when process and folder are confirmed gone, and answer `failed`). `dev-app.js workerStart` now runs `devapp-worker-stop` itself when the start gave no answer and says whether that was confirmed. Traps found on the way: killing children before the parent let the parent print its own answer; a watchdog that killed the tree itself was itself killed mid-way (the bound now signals the main shell so one trap does the work); on bash 3.2 the tree kill must freeze the parent first.
- New tests: far side bound overrun, far side SIGTERM mid-start (worker process confirmed dead, mark removed, stop recorded), near side automatic stop (confirmed and unconfirmed). `npm run test:quiet -- scripts/remote-checks/dev-app.spec.ts`: 71 passed (test Mac). `npm run checks -- "npm run typecheck:spec" "npm run lint"`: green. The Windows script and real WSL interop signal behaviour were not run: the stand-in PowerShell covers the shell logic only.
- Finding 2 (checker could not reach the PC over SSH) is an environment limit, not code; not worked around.

## Round 3 (2026-11-18), resumed after park

- Park reason was the verifier's inability to reach the PC. No code change needed. From this worker: `dev-app.js status` answered for both computers (Windows PC: "no Harness copies here"); `npm run test:quiet -- scripts/remote-checks/dev-app.spec.ts` ran on the Windows PC: 71 passed. Worktree has no uncommitted changes beyond the round 2 checkpoint.
- Runtime probe (acceptance 5) is left to the independent checker, as the plan requires.

## Round 4 (2026-11-18), verifier round 1 findings (real Windows probe)

- Finding 1 (start waited the full 240 s, then removed a registered worker): reproduced on the real PC with a harmless 20 s background node. Cause: `Start-Process` (with or without redirected stdout, stdin or stderr) hands the WSL pipe to the child, and the WSL caller waits until every holder of it exits. WMI `Win32_Process.Create` returns at once but does not pass the environment (token). Fix: `cmd.exe` started by shell execution (no redirection of its own) runs `node ... > worker.out 2> worker.err`; it takes no handles and keeps the environment. Real run: 0 s in the probe, worker ready in 18 s. Also fixed on the way: `taskkill` errors ended the Windows script (stderr is a terminating error there; now tolerated, the process check decides), the poll tolerates a log file that does not exist yet, and "no answer" now carries a sanitised snippet of what Windows said. A single quote in a PowerShell comment broke the bash block (`bash -n` and the tests catch it).
- Finding 2 (node still in `remoteNodeList` after stop): the roster is live nodes plus the copy's saved sign-in records, so a stopped worker stays listed as disconnected. Fix: far `stop` reports the node id (read from the fixture config before the folder goes; kept in `winworker-<port>.node` beside the lock so a cut-off start's cleanup is not lost; removed when the copy stops); `dev-app.js` revokes it in the copy over CDP (`remoteNodeRevokeNode`), then polls `remoteNodeList()` up to 60 s (the copy drops a dead connection after about 30 s). A busy answer from the far stop (cut-off start still being undone) is asked again, 12 times, 3 s apart. Also done after a failed or unanswered start.
- Real PC run (copy from `start --pc`, remote nodes server started with `remoteNodeStartServer` on 49791, pairing tokens issued over CDP and piped; none printed): worker-start 18 s, node connected, platform win32, workspace under `aio-lt-winworker-<p>\work`; second start `joined: true`; stop 32 s with `nodeRevoked: true`, roster empty, zero node/cmd processes, no folder, no script left; ssh killed 7 s into a start: worker removed, node revoked ("What it left was removed"). Copy stopped afterwards; `/tmp/aio-lt-winworker-fix` and the old `/tmp/winworker-probe` removed on the PC.
- Tests: `npm run test:quiet -- scripts/remote-checks/dev-app.spec.ts` 78 passed (PC); `npm run checks -- "npm run typecheck:spec" "npm run lint" "npm run check:ts-max-loc"` green. New tests: revoke over a fake debugging port (revoked, still listed, refused, copy gone, failed start), busy retry, node id kept past the folder and removed with the copy.
- Not run on real WSL: `AIO_WINWORKER_START_SECONDS` bound, Ctrl-C of the Mac client. Leftover mentioned in earlier rounds (`/tmp/winworker-probe`) is gone.

## Round 5 (verifier round 2)

Finding: `remote-run.sh` line 815 appended `$worker` in `cmd_devapp_start`, but `worker` was only local to `cmd_devapp_load`; under `set -u` the identical rerun while a copy was building died with `worker: unbound variable`.
Fix: `worker=` added to the locals of `cmd_devapp_start`; set to ", with a disposable Windows worker" when `$dir/winworker` exists, before the join message.
Test: new case in `dev-app.spec.ts` ("joins a live copy built from the same files...") runs the real `remote-run.sh devapp-start` against a live stand-in copy with the same tree, with and without the `winworker` mark; asserts exit 0, no "unbound variable", the message text, and a ready result.
Checks: `npm run test:quiet -- scripts/remote-checks/dev-app.spec.ts` 83 passed (exit 0); `npm run lint` pass; `npm run typecheck:spec` pass; `bash -n remote-run.sh` ok.

## Round 6 (resume after verifier round 3)

Finding: worker 39addd31 connected as win32 and ran the forced parent, but `sideChatSend` failed with "RPC error -32003: Worker at capacity (1 instances)" (`local-instance-manager.ts:309`). Cause: `remote-run.sh` wrote `maxConcurrentInstances = 1` in the disposable worker config. Fix: set to 4 (parent, side chat, spare). Added spec `gives the disposable Windows worker room for a session and its side chat` in `dev-app.spec.ts`.

Checks: `test:quiet scripts/remote-checks/dev-app.spec.ts` 84 passed; `bash -n remote-run.sh` ok; lint and typecheck:spec green. Real-PC runtime probe not rerun by me; left to the checker.

## Round 7 (resume after park, no code change)

Park reason was the linked repair wait. Worktree clean beyond the checkpoint. Rechecked on the Windows PC: `test:quiet scripts/remote-checks/dev-app.spec.ts` 104 tests passed (the count includes cases merged from main); `typecheck:spec`, `lint`, `check:ts-max-loc` green; `bash -n remote-run.sh` ok. Runtime probe (acceptance 5) is still left to the checker.

## Round 8 (resume, no code change)

Worktree clean beyond the checkpoint (already on main). Rechecked on the Windows PC: `npm run test:quiet -- scripts/remote-checks/dev-app.spec.ts` 106 passed (exit 0); `npm run checks -- "npm run typecheck:spec" "npm run lint" "npm run check:ts-max-loc"` all green; `bash -n remote-run.sh` ok. The only open item is the checker's runtime probe (acceptance 5) per the livetest doc; not run by the worker, as the plan requires an independent checker.
