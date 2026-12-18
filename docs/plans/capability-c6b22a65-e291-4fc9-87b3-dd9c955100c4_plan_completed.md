# Capability repair c6b22a65-e291-4fc9-87b3-dd9c955100c4

## Status

On main: yes (this landing commit)
Active. Implemented and statically verified: worker `omitCapabilities` config key (loads only beside `isolatedProviderState: true`), reporter omission (each omitted name asserted absent), `disposable-worker.js start --omit-capability` (also writes the marker), runbook row. Round 4 (verifier finding): the runbook and script now say which session each name refuses, from `assertRemoteCodexWorkerSupported`: `codexHelperPolicy` and `codexThreadCredits` refuse every Codex session; `codexSpawnMetadata` only a persistent one (a top-level chat is, a child is not); `codexExecSkillsPolicy` only a non-chat session. The probe example stays on `codexHelperPolicy` with an ordinary top-level chat. Targeted specs (150 tests) and `npm run checks` (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main, build:renderer) pass. Still open: independent review, then the checker's runtime probe on the test Mac (`disposable-worker.js start ... --omit-capability codexHelperPolicy`, then a top-level Codex `createInstance` with `forceNodeId` must fail with the helper update-worker text). A repaired control never marks its originating check passed. Round evidence: `capability-c6b22a65-e291-4fc9-87b3-dd9c955100c4_plan_history_8876c3939f44864c878024ad212d3c9265cf6ca894c05e0db34f5676060add38_completed.md`.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "disposable-older-worker-codex-policy-protocol",
  "check": "Related queue rounds/checkers and child sessions retain their root/task trial identity across resume. Repeat through the updated worker; old workers are refused with an update-worker error rather than silently running an unlimited chat policy.",
  "requiredAction": "Join a disposable older worker to a rebuilt isolated Harness copy and exercise the old-worker refusal using the normal receiver and spawn path.",
  "platform": "any",
  "provider": "codex",
  "classification": "setup",
  "attempts": [
    {
      "operation": "Discover live-test worker version and advertised-capability controls",
      "observedAt": 1797608317683,
      "result": "Harness tool search found disposable-child and node-run tools, with no old-worker or capability override control. dev-app worker-start copies the installed Windows worker and offers no worker-version switch; the test-Mac route builds the current worker."
    },
    {
      "operation": "Read dev-app status and the latest document observations",
      "observedAt": 1797608317683,
      "result": "No active disposable app on the test Mac or Windows. The documented disposable worker advertised all current Codex policy capabilities. Production workers were left untouched."
    }
  ],
  "alternative": "The remote adapter protocol tests exercise missing capabilities in source. They cannot produce the refusal from an isolated deployed older worker. An existing authorized historical worker artifact could satisfy this with no change to production nodes.",
  "expectedResult": "The old disposable worker connects but the normal Codex spawn fails with the update-worker message before provider dispatch.",
  "implementation": "Provide an owned historical worker artifact or a disposable-only advertised-capability test mode that uses the existing paired worker spawn and cleanup flow. Scope this prerequisite to the old-worker refusal, leaving the updated-worker signed-in check separate."
}
</capability_evidence>

## Implementation and acceptance

- [ ] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [ ] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [ ] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [ ] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Refined design (round 1)

Cause: the worker always advertises `codexSpawnMetadata`, `codexHelperPolicy`, `codexThreadCredits` and `codexExecSkillsPolicy` (`src/worker-agent/capability-reporter.ts`), and the controller refuses a Codex spawn without them in `assertRemoteCodexWorkerSupported` (`src/main/cli/adapters/remote-codex-helper-policy.ts`, called from `remote-cli-adapter.ts` `spawnRemote` before the spawn RPC). No disposable worker could ever omit them, and `disposable-worker.js` has no switch for it.

Smallest control: a worker-local config key `omitCapabilities` naming only those four capabilities.
- `src/worker-agent/worker-config.ts`: field on `WorkerConfig`; file only (not in `applyConfigUpdate`, so `config.update` cannot set it); entries outside the four names are dropped; a worker whose config lacks `isolatedProviderState: true` (the disposable fixture's marker; no installer writes it, so default-home, custom-home installed and service workers all fail) refuses to load with the key present (loud error, no silent ignore).
- `src/worker-agent/capability-reporter.ts` + `worker-agent.ts` (`capabilityExtras`): the omitted names are not advertised, in the first report and every heartbeat.
- `scripts/remote-checks/disposable-worker.js`: `start --omit-capability <name>` (repeatable, same four names, refused otherwise); written to the disposable config only, together with `isolatedProviderState: true`; `start` fails and cleans up if the copy's row still lists an omitted name (an old build ignoring the key); the receipt lists `omittedCapabilities`. Existing `stop` removes the node, folder and certificates, so cleanup is unchanged.
- Docs: a row in `docs/plans/livetest-capability-repair-runbook.md`.
Out of scope: the Windows PC `worker-start` route (PowerShell config builder), which the probe does not need; production workers and the controller's refusal logic are unchanged.

Acceptance: unit tests for config gating, reporter omission (including the reporter output being refused by `assertRemoteCodexWorkerSupported` with the update-worker text), script parsing/config/start verification; typecheck, lint, build:main, targeted specs; checker probe on the test Mac showing the copy lists the node without the omitted name and a Codex spawn on that node fails with the update-worker message before provider dispatch.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Related queue rounds/checkers and child sessions retain their root/task trial identity across resume. Repeat through the updated worker; old workers are refused with an update-worker error rather than silently running an unlimited chat policy.",
  "expectedResult": "The old disposable worker connects but the normal Codex spawn fails with the update-worker message before provider dispatch."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
