## Snapshot of capability-dcfbaf11-54a8-4f17-9f3e-0b7fa753e68f_history.md

# History: capability repair dcfbaf11 (wake-owned-remote-codex-session)

## Round 1 (worker)

Reproduction (source trace): `createSendNodeInput` (`src/main/app/send-node-input.ts`, wired at `orchestrator-tools-step.ts:526`) checked ownership, then refused any status outside `idle`/`ready`, so a `hibernated` owned instance got `not accepting input (hibernated)` before `InstanceManager.sendInput`. The old spec even listed `hibernated` as a refused status. `InstanceManager.sendInput` already wakes a hibernated session (`instance-manager.ts:1558` -> `instance-input-ready.ts:37` -> `lifecycle.wakeInstance`). I did not repeat the live reproduction on the installed worker; the plan's recorded attempts already did.

Change: see the plan's "Refined implementation (as built)".

Checks:
- `npm run test:quiet -- send-node-input.spec.ts orchestrator-node-input-tools.spec.ts tool-schema-budgets.spec.ts`: exit 0, 3 files, 45 tests.
- `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer): all exit 0.

Not done here: fresh-eyes review, runtime probe on the Windows PC / test Mac, and the Check 2 rerun. Not confirmed: that the wake works for a remote Windows Codex session end to end (the unit tests use a fake manager); the probe covers that.
