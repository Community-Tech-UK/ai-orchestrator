# Capability repair dbe4a238-4fb3-4644-a331-d37c254f90e0

## Status

On main: yes (this landing commit). Closed on 29 December 2026.
Built (28 rounds), awaiting independent review and runtime probe. Done: test-owned CLI install control (`cli-updater-fixture.js`, `live-test-cli-updater.ts`, hooks in `cli-detection.ts`, `cli-update-service.ts`), runbook row, tests; no downgrade, npm pinned to its registry and taken from the app's PATH (never from `cli-updater`), exact read-back of the target, receipts required. Round 28 (verifier round 2, finding 1): an update lock or half-made install whose recorded process group still runs now counts as in use at any age, in the app and the fixture, so restarting a copy or `remove` can no longer delete an install under a stopped copy's npm; the age limit applies only to the recorded process. Tests reproduce it on the old code. Targeted tests and `npm run checks` pass.

Next: checker probes on the test Mac (`--mac` copy; runbook row `install`/`status`/`remove`): pill lists only the owned CLI, plan targets `npm install --prefix <owned>`, others unsupported, `receipts.jsonl` holds a `finished` receipt when a newer release was installed, or `skipped` when there was none (never force one with a downgrade). Then coordinator reruns the original check.

Decisions: opt-in by the `cli-updater` folder, sticky for the running copy; an owned copy without it never auto-updates; opencode, grok and Windows copies not covered; live-test npm uses registry.npmjs.org and an exact checked version; receipts are required evidence, so a write failure fails the update; the update's program is decided under its lock (`LiveTestUpdate.command`), never taken from the plan. Evidence: `_history.md`.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "isolated-cli-auto-update",
  "check": "With `cliUpdatePolicy=auto`, keep idle and hibernated sessions open. When a safely installable update is genuinely available, observe it apply while these sessions remain open. Do not install a downgrade solely to create a test.",
  "requiredAction": "Observe a genuine safely installable CLI update apply on a test-owned installation while one idle and one hibernated Harness session both stay open.",
  "platform": "macos",
  "provider": "cli-updater",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Inspect 18 December disposable dev-app evidence",
      "observedAt": 1797567528041,
      "result": "Four real session states were established on the test Mac without installing. The 18 December installed-app logs show real applies with hibernated sessions, but they do not show any idle session at the same time."
    },
    {
      "operation": "Discover the dev-app launcher and trace CLI update execution",
      "observedAt": 1797567528541,
      "result": "The dev-app status command answered for the test Mac and Windows PC. The launcher isolates the user-data profile, and its supported launch environment only adds test key names. The primary update service invokes the resolved global package-manager or self-update command, so the copy alone does not isolate what would be installed."
    },
    {
      "operation": "Check the live-test capability runbook and this item's linked repairs",
      "observedAt": 1797567529041,
      "result": "The runbook has a disposable app control and provider stand-ins, with no supported isolated CLI updater. The run lists ongoing Copilot and Savings boundaries and no CLI updater repair for this item."
    }
  ],
  "alternative": "The installed coordinator logs show actual updates with sleeping sessions and an immediate retry after an ordinary active turn. The disposable test Mac showed the waiting pill, but its normal updater targets the shared CLI installation. A stub or a deliberate downgrade cannot establish the first check.",
  "expectedResult": "A genuine offered update applies and the before/after version and both continuously open session states are recorded.",
  "implementation": "Provide a disposable test route using a CLI install and updater confined to a test-owned directory or machine, with read-back of the resolved target and refusal of shared install paths. Use it only when a genuine newer release is offered and no downgrade is needed. Retain the ordinary application update and permission-lifecycle paths and capture dates, session states, pill count, and update receipts."
}
</capability_evidence>

## Refined design (round 1)

Reproduction (source trace, see history): in a live-test copy `CliUpdateService.buildPlan` resolves the CLI from the computer's PATH and runs `npm install -g <pkg>@latest` (or the CLI's own `update`), i.e. the shared install. `dev-app.js` isolates only the profile. Nothing confines the updater, and `cliUpdatePolicy=auto` in a copy would update every shared CLI.

Control: a test-owned install folder inside the copy's own `live-test-overrides`, honoured only in an owned live-test copy.

- `scripts/remote-checks/cli-updater-fixture.js` (run through `dev-app.js shell`): `install --cli <claude|codex|copilot> [--version v]` runs `npm install --prefix <data>/live-test-overrides/cli-updater/<cli>/install <pkg>@<v>` with a private HOME/cache and only PATH/network variables, and writes `fixture.json`; refuses a version below the highest the computer has (found on PATH and the usual install folders), a chosen version when the computer's cannot be read, one above the registry's latest, or an unowned profile (Grok excluded: its install script writes the shared Grok folder); `status` (installed version, registry latest, whether an update is genuinely offered, receipts); `remove` (also clears stopped half-made installs, never a running one; reports `updaterFolderRemoved`).
- `src/main/app/live-test-context.ts`: `resolveLiveTestOverrideFolder` (marker, owner, no links, inside the overrides folder), same checks as the other stand-ins.
- `src/main/cli/live-test-cli-updater.ts`: reads the fixture (present but unsafe throws, never falls back to the shared install); `liveTestCliUpdaterMode()` (folder exists = copy opted in); `confinePlan` (npm `--prefix` must equal the fixture prefix; refuses anything else); append-only receipts (`receipts.jsonl`: started/finished, before/after version, resolved target).
- `cli-detection.ts`: with a fixture, `checkCli` and `runInstallScan` report only the owned install (CLI Health reads the scan).
- `cli-update-service.ts`: with the mode on, a CLI without a fixture has an unsupported plan ("live-test copies update only test-owned installs"); a CLI with one gets `npm install --prefix <prefix> <pkg>@latest`, checked by `confinePlan` again just before it runs, run with the same private HOME/cache, and a receipt is written. Once a running copy has seen the `cli-updater` folder it stays owned-only until restart, so a plan or waiting automatic update is confined again at run time and refused if its install has since been removed.
- Unchanged outside live-test copies and in copies with no `cli-updater` folder.
- Tests: `live-test-cli-updater.spec.ts`, additions to `cli-update-service.spec.ts` and `cli-detection` spec, `cli-updater-fixture.spec.ts`.
- Docs: new row in the capability runbook; `_livetest.md` for the probe.

## Next round (29 December 2026, added while set aside)

Seven reviews faulted the same thing in different ways: `status` in `cli-updater-fixture.js` works out for itself whether the app would offer an update, and that copy of the app's decision keeps disagreeing with the app or with a change under way. The last finding (a registry lookup that finishes after the update did) is one more. Remove the prediction instead of correcting it.

1. **Delete `appOffersUpdate`, `updateOffered` and `notGenuine`** from `status` and `updateOffered` from `install`, with the code, comments and tests that exist only for them. Do not replace them with another verdict field.
2. **`status` reports plain facts only:** the package record's version, what the executable says, whether it is usable, the registry's latest, `updateRunning`, and the receipts. Read the local facts and receipts together, after the registry answers. They are for a person reading along and prove nothing.
3. **The proof is the app's own receipt.** `live-test-cli-updater.ts` writes `finished` under the update lock only when the package record reads back as the target, and never starts an update that would not install something newer (`skipped`). Check that a `finished` receipt always carries the before and after versions with after newer than before, and test that once. Whether an update is on offer is what the app's own pill shows.
4. **Runbook row:** say the same, and shorten it. The signal for a genuine update is a `finished` receipt; a `skipped` one means npm had nothing newer, so ask again after the next release.

Do not add further cases for npm versions, folders or races that this route does not meet. The installed-against-latest comparison that `install` uses to refuse an older version stays.

**Probe.** The last checker ran the real copy on the test Mac and saw the real skip and its receipt, because npm had nothing newer. It listed only the originating check as still open. Whether a skip is enough for this repair's own probe is the checker's decision; if a newer release exists by then, let it apply and keep the `finished` receipt. Watching a newer release apply with an idle and a hibernated session open belongs to the originating check, which the coordinator reruns after landing.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "With `cliUpdatePolicy=auto`, keep idle and hibernated sessions open. When a safely installable update is genuinely available, observe it apply while these sessions remain open. Do not install a downgrade solely to create a test.",
  "expectedResult": "A genuine offered update applies and the before/after version and both continuously open session states are recorded."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-dbe4a238-4fb3-4644-a331-d37c254f90e0_plan_history_148f62a2452f936f4c358a20ece7f4f6b30cbfc0745d5918f344c6917c32537f_completed.md`.
