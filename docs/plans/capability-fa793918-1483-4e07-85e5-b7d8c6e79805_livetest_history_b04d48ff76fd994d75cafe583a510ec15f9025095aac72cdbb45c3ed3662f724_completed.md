## Snapshot of capability-fa793918-1483-4e07-85e5-b7d8c6e79805_history.md

# Capability repair fa793918: history

## Round 1 (1 December 2026)

**Reproduction (call path, not a live run).** The 30 November run already showed the symptom: a forced Copilot session on a disposable worker could not start because the worker reported `signIns: []`. I traced why no supported route reaches such a worker:

- The only worker sign-in route is the Codex device-login handoff (`src/worker-agent/worker-codex-device-login.ts`, `src/main/browser-gateway/browser-device-login-runtime.ts`). It needs three things on the worker side: a worker-local policy `codexDeviceLogin: { enabled, expectedIdentity }` in the worker's own config (`enabled()` at line 45; the remote `config.update` cannot set it), a verified TLS link (`lease()`: the socket must be a `TLSSocket`, `encrypted` and `authorized`), and Browser Gateway approvals bound to the exact account.
- The disposable worker script in `scripts/remote-checks/remote-run.sh` (`WINWORKER_PS`) wrote no policy, so the worker never reported `codexDeviceLogin: 1` and the coordinator never offered the route to it. It also connects by plain `ws://` to the copy's coordinator.
- Claude has no worker route at all. The Claude one-year-token route is Step 5 of the Codex handoff plan, untouched, and minting one needs James's own Claude login.

**Refined scope (smallest bounded step).** Let the disposable worker's start write the worker-local policy, naming the one account its Codex login may end up on, only when the operator passes that account. Files: `scripts/remote-checks/dev-app.js` (flag `--codex-login-identity`, validated, passed to the far script, receipt field `codexLoginPolicy`), `scripts/remote-checks/remote-run.sh` (`cmd_devapp_worker_start` validates again and hands the value to Windows through `WSLENV`; the Windows script validates a third time, writes `codexDeviceLogin` into the worker config, and only joins an already-running worker if its policy matches), `scripts/remote-checks/dev-app.spec.ts`, and the runbook row. Not changed: the TLS requirement, the approval bindings, the account check after login, production workers. The worker's own home, where the login would land, is inside the fixture folder that `worker-stop` already removes (stale ownership and cleanup are unchanged and still covered by the existing stop tests).

**Tests added** (`dev-app.spec.ts`): argument parsing (accepted address, ten rejected forms, wrong action); the ssh command carries the address and never the token; the receipt records the policy flag; the far script refuses seven bad forms with exit 4 and calls Windows not at all; Windows receives the address only through the environment, and the script text it receives carries the policy write, the join check and the validation pattern; no address means an empty value.

**Checks.** `npm run checks` all seven pass (PC, 2m25s). `dev-app.spec.ts` plus `remote-checks.spec.ts`: 177 passed on the PC. Locally on the Mac the far-script Windows-worker tests fail, including the existing "passes the token to Windows" test, which I did not change: those tests only run correctly on Linux (the PC). Not run: the full suite (the verifier does that), and the Windows script itself (no PowerShell here).

**What is still blocked, for the original check.** The control only enables the route on the worker. A real sign-in on a disposable copy still needs (1) a verified TLS link between the copy's coordinator and the worker (a plain `ws://` loopback copy is refused by design; this needs a disposable certificate the worker trusts, which is a separate change), (2) a Browser Gateway session on the exact account, and (3) for Claude, a route that does not exist yet. Reported as capability gaps with the ready report.

## Round 2 (1 December 2026, resume)

Resumed after the park. Checked the branch: work committed, tree clean, `node --check` on `dev-app.js` and `bash -n` on `remote-run.sh` pass. No code change this round. Ticked the reproduction item (30 Nov live symptom `signIns: []` plus the traced call path in round 1). Only the runtime probe remains, which the independent checker runs per the livetest doc.

## Round 3 (2 December 2026, resume)

Resumed again after the park ("waiting for its linked capability repair"). Tree clean, nothing new to build. `node --check scripts/remote-checks/dev-app.js` and `bash -n scripts/remote-checks/remote-run.sh` pass. The only open item is the checker's runtime probe, recorded in the livetest doc. Reporting ready again.
