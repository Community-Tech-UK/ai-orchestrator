## Snapshot of capability-10ef67f1-58f2-4eb0-9be3-7c98495ca7ef_history.md

# History: capability repair 10ef67f1 (pc-remote-checks-config-for-job)

## Round 1 (worker, 11 Dec 2026)

Reproduction (read-only, over the `harness-checks` route into the PC's Linux space): Windows user `shutu` has `.ai-orchestrator\remote-checks\` holding only `runs.jsonl`; no `config.json`. Its `~\.ssh` key is not in the `checks` user's `authorized_keys`; sshd listens on 2222. So the config alone (`AIO_REMOTE_CHECKS_DIR`) was not enough: Windows also needed a way to sign in to the Linux space.

Built (worktree `queue/capability-10ef67f1-58f2-4eb0-7c5445`): `dev-app.js worker-start --remote-checks` -> `remote-run.sh devapp-worker-start ... linux-space`.
- Linux side (`winworker_checks_prepare`): one-off ed25519 pair, public half appended to `checks`' `authorized_keys` (`restrict,from="127.0.0.1,172.16.0.0/12"`, tag `aio-lt-winworker-<port>-<id>`), private half + host key + user + sshd port sent only through WSLENV. Refuses with a plain reason when the Linux space has no host key or test-machine ssh port.
- Windows side (worker PowerShell): writes key (icacls owner-only), known_hosts (pinned), ssh_config, config.json (label "the Windows PC's Linux space", `ssh` = OpenSSH, `queueChecks` true) in `<worker folder>\remote-checks`, proves a sign-in with that same ssh + config before the worker starts, and starts the worker with `AIO_REMOTE_CHECKS_DIR` set (only for that process tree; Start-Worker so hold/resume keep it). Joining an already-running worker needs the same remote-checks state.
- Removal: every stop path (`devapp-worker-do stop`, copy stop, cut-off/failed start, 4-hour tidy) calls `winworker_forget_keys <port>`; a start that failed or only joined removes just its own tag.
- Receipt gains `remoteChecks`. `AIO_REMOTE_CHECKS_DIR` survives the worker's safe-env filter (new spec).

Evidence:
- `npm run checks` exit 0 (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main, build:renderer), "Ran on the Windows PC in 2m 1s".
- `vitest run remote-run-winworker.spec.ts src/main/security/__tests__ remote-checks.spec.ts`: 215 passed, 1 skipped (the skipped one is the real-PowerShell parse, which needs the PC's Linux space).
- `dev-app.spec.ts -t "remote-checks|worker"`: my 2 new tests pass; 12 failures, all of which also fail on the unchanged base (verified by reversing the patch and running `remote-run.sh dev-app commands`: 27 fail there; sandbox denies `/bin/ps` and snapshot fetch). None are new.
- Real PowerShell parse of the whole worker script on the PC: "parsed ok".
- Real run on the PC of the new Windows block (script text extracted verbatim, throwaway folder, real `winworker_checks_prepare`): key written with owner-only ACL, ssh_config/known_hosts/config.json produced, Windows OpenSSH signed in via 127.0.0.1:2222 and ran a command with stdin ("via-config-ok"), folder removed, `authorized_keys` back to 0 tagged lines. Probe folder and staged files on the PC removed.

Not done here (needs the reviewed checkpoint on the PC): a real `worker-start --remote-checks` against a live copy, and a job on that worker printing "Ran on the Windows PC's Linux space in N minutes".

Capability probe for the checker: start a copy with `dev-app.js start --pc ...` with remote nodes on, issue a pairing token, run `worker-start --port <p> --coordinator-port <n> --remote-checks < token`; the receipt must show `remoteChecks: true`; then, from a job on that worker (or a process started with the worker's `AIO_REMOTE_CHECKS_DIR`), `npm run test:quiet` must print "Ran on the Windows PC's Linux space in ...". Then `worker-stop` and confirm over `harness-checks` that `grep -c aio-lt-winworker ~/.ssh/authorized_keys` is 0 and the worker folder is gone.

Left for others: `docs/plans/livetest-capability-repair-runbook.md` is an untracked root file, so a row for the new flag was not added there (text for it is in the as-built notes). The queue-job-on-the-PC livetest (check 4) stays open until rerun.

## Round: post-merge test fix
After main was merged, `npm run test:quiet` failed one test (dev-app.spec.ts, "starts a worker for a copy that is not here"). Cause: `winworker_ps` in remote-run.sh looked up the Linux address on every start, so a far-copy start without remote checks passed a real address instead of `-LinuxAddress none`. Fix: look it up only when the copy is here or `AIO_WORKER_CHECKS` is set. Re-run: dev-app.spec.ts 179 passed; full `npm run test:quiet` 57243 passed, exit 0.
