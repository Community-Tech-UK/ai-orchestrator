## Snapshot of capability-d9db7456-584e-4095-9b55-888ce418393d_history.md

# Capability repair d9db7456 history

## Round 1 (worker, 17 Dec 2026)

Copy: `dev-app.js start --mac --port 9451` on the test Mac, built from the worktree (tree 4329916656cb); stopped afterwards (`stopped the Harness copy on port 9451`).

Setup in the copy: `mkdir -p -m 700 $AIO_DEV_USER_DATA_PATH/live-test-overrides`, installed the stand-in as `claude`, wrote `claude-stand-in.json` of `{"mode":"effort-mismatch"}`. (The first try without `mkdir` failed with `install: ... No such file or directory`; the runbook row now has the `mkdir`.)

Probe over CDP: `createInstance` (claude, effort high), `sendInput`, then `changeModel({model: <current>, reasoningEffort: 'low'})` (`changeModel` with no model is refused by its schema).

Before: pid 75237, session a6a6252f, effort high. After: pid 81528, session 1fe5e9d3, effort low. Chat after the change: "Thinking changed from high to low. Harness restarted this session from a summary of the last 2 messages..." and no in-place notice. `app.log`: `RuntimeLiveSwitch: Live model switch refused; falling back to replay`, reason `the CLI reports effort high after switching to low`. Stand-in log: `start` 75237 high, `effort-requested` low/high, `settings-read` appliedEffort high, `exit` 75237, `start` 81528 low. (A spare warm-start process, pid 75263, also started with effort high and was not the session.)

Gates: `npm run checks` all 7 passed; targeted: claude-limit-stand-in.spec, the live-test-stand-in integration and unit specs, claude-live-runtime.spec, runtime-live-switch.spec, dev-app.spec: 6 files, 277 tests passed. No generated files affected.

Not done by the worker: the independent checker's probe on the reviewed checkpoint (open acceptance item); rerun of the originating check (coordinator).


## Verification round 1 fixes

Finding 1: `changeModel({instanceId, reasoningEffort:'low'})` is refused by `InstanceChangeModelPayloadSchema` (`packages/contracts/src/schemas/instance.schemas.ts`, refine: model required unless provider). Runbook row now passes `model: <current model>` and names the refusal. Finding 2: the recipe installs the `claude` executable plus `claude-stand-in.json`; the old cleanup said to delete both, which removes the stand-in and runs the real CLI. Row now says delete only `claude-stand-in.json` (mode defaults to `limit`, `claude-limit-stand-in.js` readSettings/mode default) and that deleting `claude` too gives the real CLI. Only `docs/plans/livetest-capability-repair-runbook.md` changed; no code, so no gates rerun beyond a diff check.
