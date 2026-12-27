## Snapshot of capability-ade24a9b-ae32-452e-85c2-74b196d9dcd4_history.md

# Capability repair ade24a9b: round evidence

## Round 1, 26 December 2026

**Existing repairs.** Jobs 8952d59d (run 7f6f5cc9, awaiting a slot) and bf002c21 (run 94241ffb, running checks) had built this control on `queue/capability-8952d59d-6ee2-4ede-d6eead` and `queue/capability-bf002c21-3b45-4274-a67fbf`. Neither was on `main` (`203723a43`). Copied unchanged from bf002c21: `signal-fence.ts`, its spec, three comment or description lines and one runbook row. Test merges of this work with each branch had no conflicts.

**Call path.** `local-instance-manager.ts` (worker) and the controller both build the adapter with `createCliAdapter`; `BaseCliAdapter.spawnProcess` wraps the spawn with `resolveHardenedSpawn`, which applies the fence to every non-hardened session. No `hardened` setting is passed by queue jobs.

**Reproduced before the change.**

- In this job session (coordinating Mac, installed fence): `ps` "operation not permitted"; `disposable-worker.spec.ts` 10 failed, 80 passed with the signal fence spec.
- New tests applied before the rule: 2 failed (`/bin/ps: Operation not permitted`), 11 passed.

**After, on `ct-test-mac`** (disposable copy, tree `06d828a52a2e329bf783414137d8732b4d041b07`, port 9873; stopped, data folder removed).

- Outside any sandbox: `signal-fence.spec.ts` 13 passed, none skipped.
- `ps` under the rules without the new line: exit 126. With it: exit 0.
- Inside the new fence: `disposable-worker`, `opencode-fixture` and `dev-app` specs, 396 passed, 1 skipped, 175 s.
- Built `resolveHardenedSpawn`: ordinary session `ps` exit 0, hardened session exit 126.
- `npm run build:worker-agent`: `dist/worker-agent/index.js` carries the rule.

**What `ps` outside the fence can see.** With placeholder values, printing only yes/no and counts:

- Same user: the old fence could already read another process's environment through `sysctl`, without `ps`.
- Root's processes (203): `ps -E` under the new fence printed no `PATH=` entry for any of them.

**Gates.** 11 targeted spec files via `test:quiet` (Windows PC): 1662 passed. `npm run checks` (Windows PC): all 7 passed. `npm run tighten:records`: no change. Full suite not run (the checker's).

**Not covered.** A queue job on an updated worker running `npm run test:quiet` (live check). `claude-env-pack.spec.ts` fails 3 of 29 in this queue session; the originating evidence does not list it and the sibling branches carry a fix.
