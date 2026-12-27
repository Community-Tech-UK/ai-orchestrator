# Capability repair ec7334a2-33f9-4f76-a67b-3ecbbc53128e

## Status

On main: yes (this landing commit). Closed on 27 December 2026.
Built, awaiting independent review and the checker's runtime probe (2026-12-26). Uncommitted in the queue worktree.

- Done: `dev-app.js worker-start --checkout-program` runs the calling checkout's worker program on the PC with the PC's own AI tool sign-ins; specs and both runbooks updated. A live probe on the PC connected and cleaned up.
- Next: review, then the checker's probe (`worker-start ... --checkout-program`, then `worker-stop`).
- Decisions: see "Reproduction and design". No sign-in, account or approval is added.
- Open (originating check, not this plan): it needs capability 05db2252's repair, still on its parked branch, in both the copy and the worker, and an approved signed-in Claude account. The probe saw only the PC's default sign-in signed in; whose account it is was not checked.
- Evidence: [capability-ec7334a2-33f9-4f76-a67b-3ecbbc53128e_plan_history_03959b12fbbeff21650b1e2da5226561c0505d25f7816eb37e11f080518a4230_completed.md](/Users/suas/work/orchestrat0r/ai-orchestrator/docs/plans/capability-ec7334a2-33f9-4f76-a67b-3ecbbc53128e_plan_history_03959b12fbbeff21650b1e2da5226561c0505d25f7816eb37e11f080518a4230_completed.md).

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "windows-reply-only-livetest-runtime",
  "check": "With this repair landed and built into both the app and the worker on `windows-pc`, and Claude signed in there, run checks 1, 2 and 4 with `node: \"windows-pc\"` from a live-test worker. If a capability repair started by a job on a real Linear ticket is running then, run check 2 from its worker too.",
  "requiredAction": "Run the reviewed coordinator and worker together on the Windows live-test route after integration, with the approved Claude automation identity signed in.",
  "platform": "windows",
  "provider": "claude",
  "classification": "setup",
  "attempts": [
    {
      "operation": "Discover the installed live-test child control and check connected worker builds",
      "observedAt": 1798310345926,
      "result": "The installed control describes the older launch. The connected Windows worker and test Mac both report build 024b3d8db. The Windows worker source at that build advertises claudeLinearRun and lacks claudeReplyOnly."
    },
    {
      "operation": "Try the installed child control with the four invalid requests from check 3",
      "observedAt": 1798310345926,
      "result": "All four returned their expected refusal. These safe diagnostics do not establish the reviewed Windows launch or a signed-in Windows Claude account."
    }
  ],
  "alternative": "The documented disposable Windows worker route is available for rehearsals. The recorded Windows stand-in proves wiring only. The recorded real-Claude test Mac runs prove the Mac route, while the last Windows account attempt on 26 December was signed out. The existing identity gaps remain open.",
  "expectedResult": "The final Windows path produces both replies, keeps Linear and shell tools unavailable, compacts by restarting from a summary with exactly one session, and cleans up after removal.",
  "implementation": "Use the existing integration and build route to supply matching coordinator and Windows worker builds. Confirm the two readiness flags and rerun the named checks with the approved sign-in. This report records a release and test setup prerequisite."
}
</capability_evidence>

## Reproduction and design

Observed 2026-12-26 from the queue worker (`list_remote_nodes`, `plan_queue_status`, source read):

- Both workers report build `024b3d8db`. `claudeReplyOnly` is not on `main`; it is only on the parked branch of capability 05db2252 (`queue/capability-05db2252-8107-4fa1-52b309`, run 97d61d8d). Landing it is that job's decision, not this one's.
- Its live test allows "an isolated copy of the app with a disposable worker, both built from this repair". On the PC that route cannot be run: `dev-app.js worker-start` either copies the installed worker program and shares the PC's sign-ins (old code), or (`--claude-stand-in`, `--test-browser`) runs the checkout's program with isolated, empty sign-ins (no real Claude). Nothing runs the checkout's worker program with the real Claude sign-in.
- The copied `.source-commit` stamp stays beside a replaced program, so a stand-in or test-browser worker reports the installed build's commit for checkout code.
- A Claude sign-in on the PC stays a person's step. This control does not sign anything in.

Control: `dev-app.js worker-start ... --checkout-program`. The same disposable fixture and cleanup as plain `worker-start`, running the worker program built from the caller's checkout, with the PC user's shared AI tool sign-ins exactly as plain `worker-start` has them. No new computer, account or approval. Refused with `--claude-stand-in` or `--test-browser` (they already run the checkout's program, isolated) and with `--codex-login-identity` (unlanded code must not be given a sign-in route). Not for queue copies; port 4878 still refused; TLS and tailnet rules unchanged.

Files:

- `scripts/remote-checks/dev-app.js`: the flag; build and send the program; require the far script's `checkoutProgram`, unchanged real browser registrations and a node the copy lists as connected; receipt gives the program's commit, uncommitted flag and SHA-256, the copy's `claudeLinearRun` and `claudeReplyOnly` flags and Claude sign-in states (no identities).
- `scripts/remote-checks/remote-run.sh`: 9th argument `checkout-program`; program read from stdin; Windows side refuses without it, never joins a worker running another program, records the real browser registrations for the stop, and removes the copied commit stamp whenever the program is replaced.
- Specs beside both; runbook row in `livetest-capability-repair-runbook.md`.

Acceptance checks: flag parsing and refused combinations; program sent on stdin only; build failure asks the PC nothing; a missing or damaged program is refused before Windows is asked; an ambient environment variable cannot turn the mode on; receipt carries the build identity, flags and sign-in states and no account identity; failures leave a stop command; existing stop and copy-stop cleanup unchanged. Runtime probe: deferred to the checker (`_livetest.md` if it cannot be done there).

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [ ] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "With this repair landed and built into both the app and the worker on `windows-pc`, and Claude signed in there, run checks 1, 2 and 4 with `node: \"windows-pc\"` from a live-test worker. If a capability repair started by a job on a real Linear ticket is running then, run check 2 from its worker too.",
  "expectedResult": "The final Windows path produces both replies, keeps Linear and shell tools unavailable, compacts by restarting from a summary with exactly one session, and cleans up after removal."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
