# Capability repair 12afa713-e283-413c-8399-448ab3e2d4ad

## Status

On main: yes (this landing commit)
Active, round 1 built and awaiting independent review. Done: a Windows worker on the PC can now join a copy on the test Mac over Tailscale (`worker-start` / `worker-stop` / `stop` in scripts/remote-checks/dev-app.js; `devapp-coordinator` and the Mac-copy path of `devapp-worker-start` in remote-run.sh; runbook notes). Static checks and all scripts/remote-checks specs pass; the Windows script is parsed by real PowerShell on the PC. Not yet shown: a real worker joining a real Mac copy, and a Plan Queue job on it. Next: fresh review, then the checker's runtime probe (steps in the history file), then the originating check is rerun by the coordinator. A repaired control never marks that check passed. Round evidence: capability-12afa713-e283-413c-8399-448ab3e2d4ad_plan_history_21097bd303ab97b68ff218a59fe7a276ff17a25529bef6a92b67832f086131a4_completed.md.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "windows-worker-joins-model-capable-copy",
  "check": "The PC passes the project check; A real job on the PC lands on main here",
  "requiredAction": "Run the Computers page 'Check' and a real Plan Queue job against a real Windows worker, from a Harness copy that can start a Plan Queue run (has a signed-in AI tool).",
  "platform": "windows",
  "provider": "claude",
  "classification": "capability",
  "attempts": [
    {
      "operation": "dev-app.js start --pc, then worker-start: disposable Windows worker joined to the copy",
      "observedAt": 1796620949353,
      "result": "Worker connected, advertised queueJobs 1; the copy's startup check reported no AI tool installed."
    },
    {
      "operation": "createInstance with provider claude in the PC copy",
      "observedAt": 1796621090761,
      "result": "Session stayed in initializing; claude is not installed in the PC's Linux space."
    },
    {
      "operation": "planQueueStart (plans, keepOnThisMac true) on the copy's own repository",
      "observedAt": 1796621127714,
      "result": "Refused: Plan Queue: claude is not installed. Install its CLI or choose another provider. No run, so the Computers page lists no project to Check."
    },
    {
      "operation": "computersGetQueueJobs on the copy",
      "observedAt": 1796621150000,
      "result": "Computer listed with takesJobs false, jobsAtOnce 2, projects empty; projects: []."
    }
  ],
  "alternative": "The real windows-pc worker is paired with the installed Harness; re-pairing it or restarting that Harness with live sessions is not within a queue worker's authority. A scripted stand-in claude would prove only plumbing, not a provider result.",
  "expectedResult": "Check shows Passed with timings from a real Windows npm ci; a job on the PC lands on main and the PC's job folder is removed afterwards.",
  "implementation": "Extend scripts/remote-checks/dev-app.js worker-start so a disposable Windows worker (own folder, home, node id, token on stdin only) can join a copy running on the test Mac (--mac, Claude installed) over Tailscale, with the copy's remote nodes server bound to an address the PC can reach and the same worker-stop cleanup and node revocation. Test the argument handling and cleanup in scripts/remote-checks/remote-checks.spec.ts. Alternatively give --pc copies an optional scripted stand-in provider, labelled as such in every result.",
  "repairRepository": "/Users/suas/work/orchestrat0r/ai-orchestrator"
}
</capability_evidence>

## Refined design (round 1)

Reproduction: `dev-app.js status` reaches both computers. In source, `worker-start` for a copy on the test Mac stops at `windowsMachineFor` (scripts/remote-checks/dev-app.js, "has no Windows side. Start the copy with --pc"), and `devapp-worker-start` (remote-run.sh) only accepts a copy living on the same computer as the worker. A `--pc` copy has no Claude, so Plan Queue refuses to start there (recorded evidence above). Existing spec 'refuses a copy that is on a Mac, sending nothing' pins the old refusal.

Smallest bounded interface: no new flag. `worker-start --port <p> --coordinator-port <n>` on a copy that lives on a Mac now starts the disposable Windows worker on the PC and points it at that Mac's Tailscale address.
- remote-run.sh: new `devapp-coordinator <port> <coordinator>` (runs on the copy's computer): needs the copy ready, finds this computer's own Tailscale address (100.64.0.0/10 only), and proves the coordinator port accepts connections on it. Anything else is refused with the remedy (set `remoteNodesServerHost` to that address or 0.0.0.0, restart the copy). Port 4878 stays refused.
- remote-run.sh `devapp-worker-start <port> <coordinator> [identity|-] [tailnet address]`: with an address it needs no copy on the PC, re-checks the address is in 100.64.0.0/10, writes `winworker-<port>.remote` (start time) instead of the copy's `winworker` mark, and passes `-CoordinatorHost` to the Windows script, which re-checks the range, tries only that address and joins only a worker already on exactly that URL. `devapp_tidy` stops and removes a remote-copy worker past the standard 4 hour limit; `devapp-status` lists it; `devapp-worker-stop` drops the marker once both process and folder are confirmed gone.
- dev-app.js: `windowsMachineFor` returns the PC and the copy's computer; `worker-start` asks the copy's computer for the address first (before reading the token), writes `<port>.worker.json` in the state folder before starting, adds `copyComputer`/`coordinatorAddress` to the receipt; `worker-stop` works for a Mac copy; `stop` stops and revokes that port's recorded worker first, then the copy. Screen reader actions keep refusing a Mac copy.
- Docs: livetest-capability-repair-runbook.md table row and livetest-campaign-runbook.md paragraph.
Acceptance checks: dev-app.spec.ts covers the Mac-copy path (arguments to both computers, token on stdin only, address refused when outside 100.64.0.0/10 or not reported, record written/cleared, stop-of-copy stops the worker and revokes, worker-stop for a Mac copy, screen reader still refuses) and the far script (address range, listening proof, no-copy-on-PC start, marker, tidy expiry, status, stop). Real Windows PowerShell behaviour is proven only by the checker's runtime probe.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "The PC passes the project check; A real job on the PC lands on main here",
  "expectedResult": "Check shows Passed with timings from a real Windows npm ci; a job on the PC lands on main and the PC's job folder is removed afterwards."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
