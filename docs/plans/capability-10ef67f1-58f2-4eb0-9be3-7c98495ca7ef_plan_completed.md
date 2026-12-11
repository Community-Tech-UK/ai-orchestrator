# Capability repair 10ef67f1-58f2-4eb0-9be3-7c98495ca7ef

## Status

On main: yes (this landing commit)
Implemented and checked in the worktree; waiting for independent review and the runtime probe. `dev-app.js worker-start --remote-checks` gives the disposable Windows worker its own remote-checks config (naming the PC's Linux space, with a key only it holds, removed on every stop path) and starts it with `AIO_REMOTE_CHECKS_DIR`; the PC user's real profile is untouched. Done: reproduction, design (below), code, specs, `npm run checks` green, real PowerShell parse and a real run of the new Windows steps on the PC. Next: checker probes it on a real worker, then the originating check reruns. Evidence: `capability-10ef67f1-58f2-4eb0-9be3-7c98495ca7ef_plan_history_32dc649b2cee15c55a5ec26dc892fc8abede441d95e4024219c3b57f2dbcbba4_completed.md`.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "pc-remote-checks-config-for-job",
  "check": "4. Test runs from a job on the PC go to its Linux space",
  "requiredAction": "Put a remote-checks config.json naming the PC's Linux space in the PC user's .ai-orchestrator folder (prerequisite 3), or add a way for dev-app.js worker-start to give a disposable worker's jobs their own remote-checks folder (AIO_REMOTE_CHECKS_DIR in the worker's environment).",
  "platform": "windows",
  "provider": "none",
  "classification": "setup",
  "attempts": [
    {
      "operation": "Ran npm run test:quiet from a job on the disposable Windows worker (lt-p12)",
      "observedAt": 1796960485000,
      "result": "Exit 1 by 142 s: no test machine is set up on this computer; points at the PC user's real remote-checks config.json. The worker's jobs read the PC user's profile, not the worker's own home."
    },
    {
      "operation": "Read scripts/remote-checks/route.js for a config override",
      "observedAt": 1796962800000,
      "result": "AIO_REMOTE_CHECKS_DIR overrides the folder, but worker-start does not set it for the worker's jobs, and writing the PC's real profile is outside what a queue worker may do."
    }
  ],
  "alternative": "Check the no-config stop (done) and the routing in specs; the Linux-space run itself cannot be shown without the config.",
  "expectedResult": "npm run test:quiet in a job on the PC prints 'Ran on the Windows PC's Linux space in N minutes' and the suite passes or fails as on this Mac.",
  "implementation": "Smallest route: have dev-app.js worker-start set AIO_REMOTE_CHECKS_DIR in the disposable worker's environment to a folder holding a config that names the PC's Linux space, so jobs on that worker route there without touching the real profile."
}
</capability_evidence>

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Refined implementation (written before code, 11 Dec 2026)

Reproduction (read-only, over the authorised `harness-checks` route into the PC's Linux space): the Windows user `shutu` has `.ai-orchestrator\remote-checks\` holding only `runs.jsonl` (no `config.json`), and its `~\.ssh` key is not in the Linux user `checks`' `authorized_keys`; sshd listens on 2222 there. So a worker's job on Windows has no route, as the evidence says, and plain `AIO_REMOTE_CHECKS_DIR` alone is not enough: the config also needs an `ssh` route Windows can use.

Design: opt-in `dev-app.js worker-start --remote-checks`. The far script (`remote-run.sh`) then, for that worker only:
1. makes a one-off ed25519 key pair in a private temp folder, appends the public half to the `checks` user's `authorized_keys` tagged `aio-lt-winworker-<port>-<random>` (options `restrict`, `from="127.0.0.1,172.16.0.0/12"`), deletes the pair's files, and sends the private half and the Linux space's sshd host key to Windows only through the environment (as the token is). The Windows user already has full access to this distro through `wsl.exe`, so this adds no reach.
2. PowerShell writes, inside the worker's own folder `...\remote-checks\`: the key (owner-only ACL), `known_hosts` pinned to the host key, `ssh_config`, and `config.json` (`host`, label "the Windows PC's Linux space", `sshConfig`, `ssh` = Windows OpenSSH, `queueChecks: true`). It starts the worker with `AIO_REMOTE_CHECKS_DIR` pointing there (set only for this worker process tree, so the PC user's real profile is never read or written).
3. Removal: `worker-stop`, a cut-off or failed start, and the 4-hour tidy all go through `devapp-worker-do stop`, which removes every `authorized_keys` line tagged for that port; a start that only joins an existing worker removes the key it just added.
Files: `scripts/remote-checks/remote-run.sh` (key, authorized_keys, env, PowerShell block, `ready` result gains `remoteChecks`), `scripts/remote-checks/dev-app.js` (flag, positional argument, receipt, help), specs `remote-run-winworker.spec.ts` and `dev-app.spec.ts`, `docs/plans/livetest-capability-repair-runbook.md` row and `docs/testing.md` note, plus a test that the worker's safe-env filter passes `AIO_REMOTE_CHECKS_DIR`.
Acceptance: with the flag the receipt shows `remoteChecks: true`; a job on that worker running `npm run test:quiet` prints "Ran on the Windows PC's Linux space in ..."; without the flag nothing changes; stop leaves no tagged line in `authorized_keys` and no folder; a bad key, host key, user or port value is refused; the PC's real `config.json` is never touched.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "4. Test runs from a job on the PC go to its Linux space",
  "expectedResult": "npm run test:quiet in a job on the PC prints 'Ran on the Windows PC's Linux space in N minutes' and the suite passes or fails as on this Mac."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
