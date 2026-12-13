## Snapshot of capability-aaff79b8-05b8-4c56-98d0-c69dc2c0af60_history.md

# History: capability repair aaff79b8 (roster-opencode-major)

## Round 1

Reproduced: `list_remote_nodes` (running app, build 58527cf) returned ct-test-mac and windows-pc, both with `opencode` in `supportedClis`, and no OpenCode major field on any entry.

Call path: `list_remote_nodes` tool (`orchestrator-tools.ts`) -> `context.listRemoteNodes` -> built in `orchestrator-tools-step.ts` from `getRemoteNodeRosterService().list()`; `capabilities.openCodeMajor` (type `worker-node.types.ts:309`, schema `rpc-schemas.ts:152`) was never copied out.

Change: see "Refined implementation" in the plan.

Checks (run in worktree, remote machines):
- `npm run test:quiet -- orchestrator-tools-step.spec.ts orchestrator-tools.spec.ts remote-nodes-cli.spec.ts`: exit 0, 1618 tests passed.
- `npm run checks`: exit 0 (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer).

Not done: the runtime probe (needs a rebuilt coordinator; the checker does it).

## Round 2 (13 Dec 2026, resume after provider wait)

Branch had `main` merged in; `orchestrator-tools-step.ts` was then 701 lines (limit 700, `main` itself is at 700), so the adjacent `hasExtensionRelay` spread was put on one line (699).

Probe rehearsal on the test Mac, copy built from tree `4bb600a90bdf16a14f1ea246402b65cd6c87a886` (before that one-line reformat). The session's own call to `mcp__orchestrator__list_remote_nodes` returned `{"name":"lt-aaff79b8-worker","status":"connected","openCodeMajor":2,"supportedClis":["claude","copilot","cursor","opencode"]}`. Not exercised live: an unreported (absent) value or a 1.x worker (unit test only). Worker, session, copy and temp folders removed.

### Probe steps that worked (for the checker)

1. `dev-app.js start --port <p> --data /tmp/aio-lt-<name> --mac --needs opencode --checked-tree <HEAD^{tree}>`. The test Mac was full (3 copies) for about 30 minutes; leave it waiting.
2. `dev-app.js shell --port <p> 'npm run build:worker-agent && npm run build:aio-mcp-dist'` (without the second, sessions get no orchestrator tools).
3. No restart needed. Over CDP in the copy: `setSetting` `remoteNodesServerPort` (free, not 4878), `remoteNodesServerHost` `127.0.0.1`, `remoteNodesEnabled` true; `remoteNodeStartServer({port, host})`; `remoteNodeIssuePairing({label})`.
4. On the test Mac, start `node dist/worker-agent/index.js --config <tmp>/worker-node.json` with `HOME=<tmp>` and `AIO_WORKER_TOKEN` in its environment (config fields: campaign runbook, "A disposable worker node"; `ws://127.0.0.1:<port>`).
5. Over CDP: `createInstance({provider:'claude', model:'haiku', workingDirectory})` (Claude is signed in there), `sendInput` asking it to call `list_remote_nodes` and print `openCodeMajor`; read `outputBuffer` from `listInstances()`.
6. Cleanup: terminate the session, kill the worker, `remoteNodeRevokeNode(id)`, `dev-app.js stop`.

### Checks

- `test:quiet` on `orchestrator-tools-step.spec.ts`, `orchestrator-tools.spec.ts`, `remote-nodes-cli.spec.ts`: exit 0 (1619 tests); step spec again after the reformat: exit 0 (1549).
- `npm run checks` (all), before the reformat: exit 1, only `check:ts-max-loc` (two files over). After it, `checks` with typecheck, typecheck:spec, lint, check:ts-max-loc, build:main: exit 1, only `browser-gateway/browser-existing-tab-operations.ts` 702/700, unchanged from `main`. `check:ui-hints` and `build:renderer` passed in the first run.

## Round 3 (13 Dec 2026, post-merge check failure)

`npm run check:ts-max-loc` failed after `main` was merged in: `browser-existing-tab-operations.ts` 702/700, inherited from `main` (LT-1318, 0f2098a53). Moved `cachedCopyMustNotAnswer` unchanged into `browser-extension-command-failures.ts` (now 693 and 91 lines).

- `check:ts-max-loc`: exit 0.
- `test:quiet` on the seven existing-tab / command-failure specs before the move: exit 0 (119 tests); the same plus `orchestrator-tools-step.spec.ts` after: exit 0 (8 files, 1668 tests).
- `npm run checks` (all seven) on the Windows PC: exit 0.
