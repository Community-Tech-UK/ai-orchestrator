## Status

On main: yes (this landing commit)
Implemented 29 Nov 2026; round 2 fixed the verifier's finding. Done: `send` action in the lease service, wiring, tool
schema, description, forwarder, budget comment; specs, `npm run checks` and related specs pass; live probe on a test Mac
copy passed (READY, then CONTINUED, lease released, policy restored). Round 2: the wiring returned only when the
provider's turn finished; it now returns as soon as Harness hands the message to the provider (`beforeProviderDispatch`),
passes on a refusal made before that, and logs a later failure. Decision: no new queue; a busy session answers with its
provider's own refusal. Not re-probed live after round 2. Evidence: `2026-11-29-account-trial-send-message_plan_history.md`.

# Let account_trial send a follow-up message to a trial session

## Problem (observed in the MiMo value trial, 29 Nov 2026)

The `account_trial` orchestrator tool (`src/main/mcp/orchestrator-account-trial-tools.ts`, wired in
`src/main/app/account-trial-wiring.ts`, leases in `src/main/providers/account-pool/account-trial-lease-service.ts`)
can reserve accounts, start a session on one, read it, stop it and release the lease. It cannot send a message to a
session it started. In the trial, MiMo ended its turn three times without writing code, and Claude stopped without a
final report in three runs while waiting for its tests; the trial worker could not tell any of them to carry on, so
those runs were lost or needed a separate finisher.

## Required behaviour

1. A new `send` action: `{ action: "send", leaseId, instanceId, message }` sends `message` as an ordinary user
   message to a session started by that lease and returns once Harness has accepted it (it does not wait for the reply).
2. The same ownership rules as `read` and `stop`: refused for a session not started by the caller's lease, for an
   expired or released lease, and for a stopped session, each with a plain error. The caller's own session id is refused
   like any other session not from the lease.
3. Sending to a busy session follows Harness's normal send-while-busy behaviour for that provider (queue or steer as
   the existing send path does); do not add a new queue.
4. Message length is bounded like other orchestrator tool text inputs; secrets are never logged.
5. The tool description, input schema, forwarder schema and `tool-schema-budgets.spec.ts` budget are updated together.

## Step 1. Add the send action

- [x] Read the three files above, their specs, and the existing path Harness uses to send a user message to an
  instance (find it from how the renderer or another orchestrator tool sends a message; do not guess). Write failing
  specs first for behaviours 1 and 2.
- [x] Implement `send` in the lease service (ownership check), the wiring (call the existing send path) and the tool
  (schema, description, switch case, forwarder).
- [x] Specs for: send accepted for an own running session; refused for another lease's session, the caller's own id,
  an expired or released lease and a stopped session; schema budget; forwarder passes the action through.
- [x] Run the focused specs, then `npm run checks` and `npm run test:quiet`.

## Step 2. Live probe

- [x] On a dev copy (start it with `scripts/remote-checks/dev-app.js`, set `defaultYoloMode` true in its fresh profile
  first, because a Codex session that is not auto-approved cannot run shell commands), reserve a Codex account, start a
  session with a short task, wait until it is idle, `send` "Reply with the single word CONTINUED", then `read` and
  confirm the reply. Release the lease and confirm the policy is restored. Record the result in this plan's history file.
  If no signed-in Codex is available on the copy's computer, record the exact blocker as a capability gap instead.

Done when: the specs pass, the canonical checks pass and the live probe is recorded.
