## Snapshot of capability-d7f1f0ee-cfe1-43e2-94bb-98fc001d5861_history.md

# Capability repair d7f1f0ee history

## Round 1 (worker, 18 Dec 2026)

Reproduction (source): `resolveLiveTest*` in `live-test-context.ts` covered Claude, Bitwarden and OpenCode only; `AntigravityCliAdapter` always spawned the real `agy`. `fake-ollama.js --overflow-on` only reaches the local-model adapter. Path traced: agy `result.status ERROR` -> `AntigravityTurnError` -> `handleInstanceAdapterError` / `recoverSendInputOverflow` -> `classifyContextOverflow` (phrase list) -> `compactForOverflow` rule 3 (agy has no native compaction) -> `restartFreshInstance` + continuity package carrying `<interrupted_request>`.

Built (worktree): `scripts/remote-checks/antigravity-overflow-stand-in.js` (installed as `live-test-overrides/agy`; settings `antigravity-stand-in.json` with `marker` and `overflowTimes` 0 to 3; count file and counts-only log beside it; log opened `O_NOFOLLOW`, count file replaced via a `wx` temp name; invalid settings exit 2), `resolveLiveTestAntigravityStandIn()` in `live-test-context.ts`, `setSpawnCommand` in the `AntigravityCliAdapter` constructor, specs (`antigravity-overflow-stand-in.spec.ts` 20 tests incl. the real adapter against the script, `antigravity-cli-adapter.live-test-stand-in.spec.ts`, new resolver cases in `live-test-context.spec.ts`), a row in `livetest-capability-repair-runbook.md` and a bullet in `livetest-campaign-runbook.md`.

Runtime run by the worker on the test Mac (dev copy, port 9917, data `/tmp/aio-lt-agy-overflow`, stopped; overrides folder and work folder removed; the profile folder itself was left on the test Mac): see the livetest file, "Evidence already in hand". One wrong guess corrected by it: the restart delivers the request itself, so there is no "Retrying the original request once" notice on this path.

Gates: `npm run checks` all 7 pass (Windows PC) before the link hardening; after it `lint` and `typecheck:spec` pass and the three targeted specs (65 tests) pass on the PC; the stand-in spec (20, including the real-adapter case that the PC skips) passes on this Mac.

Not done: Cursor (no stand-in, no qualifying setup); a real Antigravity overflow; the independent checker's probe; the originating-check rerun.

## Verification round 1 fixes (18 Dec 2026)

1. Plan acceptance line (runtime acceptance bullet) said a "Retrying the original request once" notice is expected. The summary restart delivers the request itself (`instance-communication-overflow-policy.ts` returns at the `restart-with-summary && resumeDelivered` branch before the notice), so the bullet now says one continuity package, no retry notice, one delivery.
2. Stand-in parsed `--version` and `--print` anywhere in argv, so a marker/prompt equal to either was read as a switch. Now `--version` is answered only as the sole argument, and print mode is `... --print <prompt>` with the prompt last (the adapter's documented order); anything else exits 2. Added spec cases for prompts `--version` and `--print` (overflow given, logged) and for a call not ending in `--print <prompt>` (exit 2). Also replaced `any` in the spec's helpers.
Checks: stand-in spec + adapter wiring spec + live-test-context spec: 67 passed; `typecheck:spec` exit 0; eslint on the changed spec clean.
