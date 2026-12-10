## Snapshot of capability-86c6a507-8c54-4e8d-83e4-0a474fbbab9d_history.md

# History: capability 86c6a507 (Codex native retry stand-in)

## Round 1 (worker)

Reproduction (local, headless, temporary CODEX_HOME, scratch stub deleted afterwards): real Codex 0.175.0 `codex exec` with `-c model_provider` and `-c model_providers.<id>={base_url,wire_api="responses",requires_openai_auth=false,request_max_retries=0,stream_max_retries=2}` against a loopback server that sent `response.created` then destroyed the socket on request 1 and a full reply on request 2. Output: `ERROR: Reconnecting... 1/2`, then the reply. No Authorization header sent.

Implementation (worktree branch): `live-test-codex-stand-in.ts` (server, folder registry, spawn overrides, placement guard), `live-test-codex-stand-in-handlers.ts`, contracts channel `LIVE_TEST_CODEX_STAND_IN` and `LiveTestCodexStandInPayloadSchema`, preload `liveTestCodexStandIn`, hooks in `createCodexAdapter` / `createCliAdapter`, `attachAccountRoute` no-op for a claimed folder, provider bypass in `instance-lifecycle.ts` (two places). Generated channels and architecture inventory refreshed.
Cost note: adapter-factory.ts is at 851 lines (ratchet 801 + 50); the logic lives in the new module to stay inside it.

Checks (all exit 0): `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer) on the Windows PC; `verify:ipc`, `verify:exports`, `check:contracts`; `npm run test:quiet` on 10 related spec files (111 tests, including the new 5 spec files and the existing codex factory, account-route, preflight and question-fixture specs).

Runtime self-probe (test Mac, dev copy of this checkout, port 4931, data /tmp/aio-lt-codex-stand-in, `--needs codex`): `liveTestCodexStandIn({action:'start',dropStreams:1})` returned `{instanceId, port}`; `sendInput({instanceId,message})` then `status` read requests 2, dropped 1, completed 1; app.log showed `Retrying error notification from app-server` with `willRetry: true` (CodexCliAdapter). `remove` returned success, the folder was gone, `status`/`remove` of a foreign id gave `NOT_A_LIVE_TEST_CODEX_STAND_IN`, an extra key gave `VALIDATION_FAILED`. Copy stopped, scratch files removed.
Not checked by the worker: the visible retry notice in the renderer and the absence of a competing Harness continuation (that is the originating check, rerun by the coordinator); an independent checker probe (acceptance item 5).

Runbook row added at the root checkout (the runbook is untracked there, so it is not part of the branch).
