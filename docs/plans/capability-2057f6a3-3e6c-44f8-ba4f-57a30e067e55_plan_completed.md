# Capability repair 2057f6a3-3e6c-44f8-ba4f-57a30e067e55

## Status

On main: yes (this landing commit). Closed on 30 December 2026.
Active. Control built (29 Dec): `dev-app.js worker-linux-space status|off|on --port <p>` switches test runs off and on
for a disposable Windows worker made with `--remote-checks`. Review findings fixed in rounds 2 to 5 (directory links, a
hard-linked config, a leading-zero port, a leftover `config.json.next`).

Verifier round 2 failed only at the fixture: its tree (pre-merge, a4e409593) waited 60 s for the worker to register, and
the PC takes about a minute, so the worker registered after the start had already given up. The merge of `main`
(b8aecd851) brought the 150 s wait. Resumed run (30 Dec, tree b15ced75): a real `worker-start --remote-checks` on the PC
succeeded in about 100 s; `status`/`off`/`status`/`on` gave true/false/false/true with the config keys unchanged; the
real `route.js` under Windows Node stopped a full run when off and sent it to the Linux space when on; `worker-stop`
removed and revoked everything. Targeted tests and static checks re-passed. No code change this round.

Next: independent review, then the checker's own probe (last box). A repaired control never marks its originating check
passed.

Open: the originating check asks for a job on the installed PC worker, whose test-machine config is absent. This plan
gives no authority to write it (sibling repair 38c47191 covers it). `npm run checks` from a Windows-worker job is not yet
seen.

Design: "Refined implementation". Evidence: `capability-2057f6a3-3e6c-44f8-ba4f-57a30e067e55_plan_history_8b794819694308401bd64ddf74b0ee2cbddcef435d853faa890d60744c0a9007_completed.md`.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "installed-windows-queue-job-linux-checks",
  "check": "In a job running on the PC, an agent (or you, in that job's folder) runs `npm run test:quiet`. Time it, and run `npm run checks`.",
  "requiredAction": "Confirm the installed Windows worker’s Linux test-machine setup, then capture both commands from an actual job placed on that worker and the immediate full-test refusal with the Linux space disabled in the configuration.",
  "platform": "windows",
  "provider": "claude",
  "classification": "setup",
  "attempts": [
    {
      "operation": "Read current worker roster and available read-only controls",
      "observedAt": 1798547972000,
      "result": "Windows worker connected; the running coordinator provides neither the Plan Queue readiness block nor a live sign-in list."
    },
    {
      "operation": "Start an owned, read-only Claude diagnostic child on the Windows worker",
      "observedAt": 1798548102000,
      "result": "The child ended in initialization error before it could inspect the test-machine configuration. The tool did not provide a specific cause. The child was removed."
    },
    {
      "operation": "List worker file-transfer roots",
      "observedAt": 1798548120000,
      "result": "The installed worker’s private test-machine configuration folder is outside the allowlisted roots."
    }
  ],
  "alternative": "A disposable Windows worker already ran the Linux full suite successfully and separately refused a run with no configuration. That evidence omits the job-run checks command and the configured-disabled case. Coordinator-side remote check runs do not run inside a Windows job.",
  "expectedResult": "From an installed Windows-worker job, both commands show Linux routing and the full-suite receipt shows elapsed time; with the Linux space configured but disabled, a full test run promptly refuses with a plain reason.",
  "implementation": "Resolve as installed test setup first. Use an authorised ordinary Harness session with a worker account eligible on Windows and the existing test-machine settings. Collect receipts for both enabled commands and the configured-disabled run. No product change has been demonstrated."
}
</capability_evidence>

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Refined implementation (written before code, 29 Dec 2026)

What already exists (not rebuilt): `dev-app.js worker-start --remote-checks` (landed by capability 10ef67f1) gives a
disposable Windows worker its own test-machine config naming the PC's Linux space, so a job there can run
`npm run test:quiet` (seen 11 Dec) and `npm run checks` (not yet run; no new control needed).

The missing operation: nothing can put that config in the "configured but switched off" state. The only routes are a
job's agent editing a file behind `AIO_REMOTE_CHECKS_DIR` by hand, or editing the PC user's real config, which is
outside this plan's authority.

Control: `dev-app.js worker-linux-space status|off|on --port <p>`, for that port's disposable worker only.

- `scripts/remote-checks/remote-run.sh`: `devapp-worker-linux-space <port> <status|off|on>`, under the same per-port lock
  as start, stop and hold. The Windows side reads `%TEMP%\aio-lt-winworker-<port>\remote-checks\config.json`, sets only
  `testRuns` (the Computers page's test-runs switch) and replaces the file in one step. It refuses when there is no
  worker on that port or the worker was started without `--remote-checks`.
- `scripts/remote-checks/dev-app.js`: the action, its receipt and help text.
- Docs: the capability repair runbook row and `docs/testing.md`.

Acceptance:

1. `off` then `status` reports test runs off; `on` reports them on; nothing else in the config changes.
2. With the config the worker writes and test runs off, the real routing code (`route.js`, as Windows) stops a full run
   with a plain reason, and checks still go to the Linux space. With them on, the full run goes to the Linux space.
3. A bad switch, a bad port, a computer with no Windows side, no worker on the port, a worker without remote checks and
   a worker folder holding a junction or symbolic link, or a config that is a hard link, are each refused and change
   nothing. `worker-stop` still removes
   everything.
4. The PC user's own profile is never read or written.

Out of scope, and still open for the originating check: the installed PC worker's own config (absent on 29 Dec;
capability 38c47191 covers providing it) and a job run on that installed worker.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "In a job running on the PC, an agent (or you, in that job's folder) runs `npm run test:quiet`. Time it, and run `npm run checks`.",
  "expectedResult": "From an installed Windows-worker job, both commands show Linux routing and the full-suite receipt shows elapsed time; with the Linux space configured but disabled, a full test run promptly refuses with a plain reason."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
