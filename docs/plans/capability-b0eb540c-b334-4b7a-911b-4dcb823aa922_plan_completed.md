# Capability repair b0eb540c-b334-4b7a-911b-4dcb823aa922

## Status

On main: yes (this landing commit)
Implemented, awaiting independent review and checker probe (round 2; evidence in `capability-b0eb540c-b334-4b7a-911b-4dcb823aa922_plan_history.md`). Built `scripts/remote-checks/gateway-balance.js` (prepare, start, status, pause, resume, call, stop) with 36 spec tests, a `dev-app.js` export, and a runbook section. Real run on the test Mac showed two sessions landing on different computers, stickiness, pause and a named computer, then clean removal. Decisions: needs `prepare` plus a copy restart (settings are read at launch); workers need browser automation on; sessions on different websites to spread. Not proved: Linux session lookup, three workers. Round 2 fix: `call` takes a gateway temp-folder socket (`/tmp/aio-bg-<pid>-<id>/bg.sock`) only when that pid is a process started with this copy's data folder. A repaired control never marks its originating check passed.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "two-browser-computers-gateway-balance",
  "check": "8. Browser work is shared between the PC and the test Mac (stage D.1 to D.3)",
  "requiredAction": "Run two browser-ready disposable computers and drive the Browser Gateway as two separate sessions in a dev copy, then pause one computer and name one.",
  "platform": "macos",
  "provider": "browser-gateway",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Checked the test Mac for a Chrome for Testing build usable by the worker test-browser relay",
      "observedAt": 1796686900000,
      "result": "Only stable Google Chrome is installed; the relay refuses stable Chrome (test_browser_must_not_be_stable_chrome). No Chrome for Testing folder exists."
    },
    {
      "operation": "Read the runbook route for a test-owned browser relay on a disposable worker",
      "observedAt": 1796686900000,
      "result": "Supports one disposable worker with one test browser; no runner command starts two, and nothing calls the gateway as two sessions (a session's gateway socket must be read from the process environment)."
    },
    {
      "operation": "Ran the balancer, placement, admission and automation-preference specs",
      "observedAt": 1796687000000,
      "result": "10 files, 67 tests passed; they cover the choice logic but not real sessions on real browser computers."
    }
  ],
  "alternative": "The real PC and test Mac with a rebuilt Harness, which cannot be restarted while James has sessions running.",
  "expectedResult": "Two sessions with no computer named land on different computers and each tab says which; a follow-up page stays on the same computer; a paused computer gets no new session; a named computer is obeyed.",
  "implementation": "Add a dev-app.js runner command that starts N disposable test-Mac workers, each with its own home and a pinned Chrome for Testing installed under the check's folder (with cleanup), and a helper that speaks the Browser Gateway RPC as a given local session id (socket and capability read from that session's environment, never printed). Test: two sessions, same-session stickiness, pause and named-computer cases; remove workers, browsers and revoke nodes afterwards."
}
</capability_evidence>

## Design (as built)

Files: `scripts/remote-checks/gateway-balance.js` and `.spec.ts` (new); `scripts/remote-checks/dev-app.js` (exports `cdpEvaluate` and `DATA_FOLDER`, header line); `docs/plans/livetest-campaign-runbook.md` (one section).

Interface (run on the copy's computer with `dev-app.js shell --port <p> 'node scripts/remote-checks/gateway-balance.js <action> ...'`; the copy's data folder arrives in `AIO_DEV_USER_DATA_PATH`):
- `prepare --port <p> --coordinator-port <n>`: saves remote nodes on, loopback host, the port, and browser offload on; the copy reads them only at launch, so it is then stopped and started again with the same `--data`.
- `start ... [--count 2..3] [--chrome-path <abs>]`: refuses Windows, a data folder outside `/tmp/aio-lt-`, port 4878, a too-long socket path, an existing runner folder, and a copy not accepting workers on that port. Owns one folder `<data>-gw` (state written before each spawn). Pinned Chrome for Testing in `<data>-gw/cft` unless given. Per worker: fresh `HOME`, config outside `<HOME>/.orchestrator` with browser automation and `extensionRelay.testBrowserPath`, token issued over the copy's own debugging port and passed in `AIO_WORKER_TOKEN` only, detached start. Waits for connection, browser automation and a running test browser; any failure stops what it started. Writes "no agent sessions" Computers choices for its nodes. Prints a receipt.
- `pause|resume --node <id>`: only a node this runner started; edits the `computers` setting like the Computers page.
- `call --session <id> --method <allow-listed browser.*> [--payload <json>]`: session socket and capability read from the environment of a process with that exact instance id (`ps eww`, `/proc` on Linux), never printed (also blanked where echoed); refuses a socket outside the copy's folder (real path included) or the gateway's `aio-bg-` temp folder, methods outside the list, and non-loopback page addresses. The gateway still applies its own approvals.
- `stop`: stops only processes whose command line names this runner's own config, revokes nodes, removes its Computers choices, ends owned browsers, deletes `<data>-gw` including Chrome for Testing, and says what it could not confirm.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [ ] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "8. Browser work is shared between the PC and the test Mac (stage D.1 to D.3)",
  "expectedResult": "Two sessions with no computer named land on different computers and each tab says which; a follow-up page stays on the same computer; a paused computer gets no new session; a named computer is obeyed."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
