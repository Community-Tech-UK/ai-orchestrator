# Capability repair aef5a61e-815f-4e5a-9367-8f6124624c26

## Status

On main: yes (this landing commit). Closed on 31 December 2026.
Round 8 (31 December 2026) is built, checked and reviewed; it is ready for the verifier. Check 8 is not passed.

Done: `liveTestLinearStandIn({action: 'start', tickets, keepAcrossRestart: true})` records the invented tickets in the
test profile and a reopened copy serves them again (see Design; runbook row for the Linear stand-in). Fixed this round:
Settings could give the running stand-in's connector to AI sessions. The connector list, where every session's access
comes from, now refuses that at once, through both saving routes. Seen in a real copy on the Windows PC: both refused,
access still empty, stand-in still running with its tickets. The refusal at reopen stays, for access written into the
profile some other way.

Next: verifier runs the full gates and the capability probe, then check 8 is rerun.

Decisions: off by default; same port or nothing (the reason shows in `restoreProblem`); the record holds a SHA-256 of
the token, never the token; the stand-in answers in one page, so it has limits instead of paging. Refusals end where
"Next round", part 2, says.

Open: rounds 6 to 8 had no Quit and reopen in a real copy (the test Mac stayed too busy; only Mac copies can reopen).
No runtime run included a comment written by Harness itself. The probe or check 8 can.

Evidence: `capability-aef5a61e-815f-4e5a-9367-8f6124624c26_plan_history_8643efcbed43372f4bbd430c15314cb462531e89a5b50ce369f80bfeb1efb11f_completed.md`.

## Next round (31 December 2026, added while set aside): one fix, and where the refusals end

**1. Refuse a connector that AI sessions may use.** `start` saves the connector with `injectInto: []`, but
`linear-live-test-stand-in-singleton.ts` hands `restore` only the `record`, and the access list is saved beside it, not in it. Pass the
list through as well (`OrchestratorMcpRepository.get` already returns `{ record, injectInto }`), and refuse in `restoreServer`, next to
the switched-off and request-header checks, when it isn't empty. The kept record stays, as with the other refusals. Add the case to
the spec: access given to Claude, then a fresh stand-in with the same record: not running, not restored, the reason shown.

While there, check that every other setting `start` gives the connector is compared in that same place (address, transport, sign-in
type, on/off, headers, access), so "changed connector" is settled once. Change nothing else.

**2. Where the refusals end (for the worker and the reviewer).** This is a test fixture: invented tickets, on this computer only, in a
throwaway profile, behind a token. These must hold:

- it runs only in a live-test copy, for that copy's own profile, and no session tool can reach it;
- after Quit and reopen, the same tickets, statuses, history and comments are there, and Harness can read and change them;
- it is never served to AI sessions, or on a connector that no longer matches what `start` saved;
- `clear` leaves nothing behind.

A record or connector altered by hand in some further way, where all four still hold, isn't a reason to add another check or to fail
the review. The checks already built stay.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "linear-stand-in-restart-history",
  "check": "8. Quitting mid-job and reopening",
  "requiredAction": "Keep the same invented Linear tickets, status history, comments and connection available across Quit and reopen of the owned test Mac profile so recovery and duplicate prevention can be observed.",
  "platform": "macos",
  "provider": "linear",
  "classification": "capability",
  "attempts": [
    {
      "operation": "On tree 0966bf2b7 arm reopen, observe two spare claims, then choose Quit Harness (Dev)",
      "observedAt": 1798595044207,
      "result": "Three tickets. Two In Progress with eight status entries and five comments each, one ready."
    },
    {
      "operation": "Read the new renderer, queue and Linear test service after reopening the same profile",
      "observedAt": 1798595076874,
      "result": "Eight runs including the two active claims. Saved connector and connection present, no listener, zero tickets, connection changed."
    },
    {
      "operation": "Try starting the test service again, check connection, compare saved claim times and inspect supported actions",
      "observedAt": 1798595104231,
      "result": "Start refused because the connector was already saved. Both claim times match. The connection is held. Only start, status, edit and clear are supported."
    }
  ],
  "alternative": "Clearing and starting afresh invents new histories. A generic queue fixture has no Linear claims. Real Linear sign-ins must stay out of the copy.",
  "expectedResult": "After Quit the same run continues with one In Progress ticket and no duplicate comment, or it is handed back to Todo with the explanation. No duplicate claim and no new spare jobs for 30 minutes.",
  "implementation": "Add opt-in restart support to the owned Linear stand-in. Keep only invented ticket data, history and comments scoped to this test profile, re-establish the trusted loopback connection before recovery and keep the original team and ticket identifiers. Use existing protected connector storage. Clear all owned state on explicit clear, refuse other profiles and leave production unchanged. Test restart, duplicate prevention, hand-back and cleanup, then rerun check 8."
}
</capability_evidence>

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Design (refined 30 December 2026)

Cause: `LiveTestLinearStandIn` holds tickets, port and accepted address in memory only. After Quit the connector
record, its encrypted token and the saved connection remain, but nothing listens and `start` refuses the saved record.
The permission boundary is unchanged: live-test copy only, page IPC only, no MCP, `aio-mcp` or session RPC route.

Interface: one optional field, `liveTestLinearStandIn({action: 'start', tickets, keepAcrossRestart: true})`. Default
off keeps today's behaviour. No new action.

Files:
- `linear/linear-live-test-stand-in-state.ts` (new): the workspace's statuses, ticket types and one record,
  `live-test-linear-stand-in.json` in the owned profile: profile path, port, invented tickets, history, comments and
  a SHA-256 of the token (never the token). Only a record `start` and later writes could have produced is served: the
  tickets as `start` makes them, histories and comments in time order, each comment 1 to 50,000 characters, at most 250
  comments and 500 history entries a ticket (the same limits decide what the stand-in takes); a plain file of this user, mode 0600 exactly,
  with one name; another profile's record is refused. `newStandInTicket` is the one definition of a new ticket.
- `linear/linear-live-test-stand-in.ts`: `restore()` serves the record again on the saved connector's own address
  with the token from protected connector storage; refuses if the connector (switched off, given request headers or given to AI sessions included), token (replaced
  included), record or port does not match
  (reason in `status.restoreProblem`, record kept). Writes save before they are answered. `clear` removes the record,
  or whatever has taken its place.
- `linear/linear-live-test-stand-in-singleton.ts`, IPC handler, contracts schema: wiring.
- `mcp/orchestrator-mcp-repository.ts`: refuses to save any AI tool's access to the stand-in's connector id.
- `app/initialization-steps.ts`: an awaited live-test-only step before `IPC handlers`, so no page or queue code can
  ask Linear before it is back.

Acceptance checks:
- Same identifiers, statuses, history times, comments and address after a new instance restores; Harness's own reads,
  moves and comments work against it, and a comment list shows no duplicate.
- Refused: no opt-in (nothing kept), another profile's record, damaged or linked record, changed connector, missing
  token, port in use, outside a live-test copy. None of them deletes the record.
- `clear` removes record, connector, token and connection, also after a failed restore; a later `start` never revives
  old tickets; overlapping restore and clear leave nothing listening.
- On a test Mac copy: start without the option, Quit, reopen shows zero tickets (old behaviour); with it, the tickets,
  history, comments and a usable connection survive Quit and reopen.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "8. Quitting mid-job and reopening",
  "expectedResult": "After Quit the same run continues with one In Progress ticket and no duplicate comment, or it is handed back to Todo with the explanation. No duplicate claim and no new spare jobs for 30 minutes."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
