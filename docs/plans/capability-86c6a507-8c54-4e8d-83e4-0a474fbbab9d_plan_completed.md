# Capability repair 86c6a507-8c54-4e8d-83e4-0a474fbbab9d

## Status

On main: yes (this landing commit)
Active. Control built: `electronAPI.liveTestCodexStandIn({action: start|status|remove})` (live-test copy only) runs a disposable Codex session against a loopback Responses stand-in that cuts the first N streams. Items 1-4 done: reproduced with real Codex 0.175; checks, typecheck, lint, builds and related specs pass; self-probe on the test Mac showed one native retry (`willRetry: true`) then completion, and clean removal. Next: independent checker probe (item 5), then the coordinator reruns the originating check. Evidence: the history file beside this plan. A repaired control never marks its originating check passed.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "codex-native-retry-injection",
  "check": "Native retry notice: when a native Claude or Codex retry happens, confirm a safe retry notice and continued activity with no competing Harness continuation.",
  "requiredAction": "Make a disposable Codex session hit a native stream retry on demand (for example via a test-owned model-provider stand-in).",
  "platform": "macos",
  "provider": "codex",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Provoke a Claude native retry with a scripted local server through project settings",
      "observedAt": 1796837852000,
      "result": "Worked for Claude (ANTHROPIC_BASE_URL in project settings); no equivalent per-project control found for Codex, whose provider config lives in Harness's managed Codex home."
    }
  ],
  "alternative": "A real Codex retry cannot be provoked on demand and production accounts are outside test authority.",
  "expectedResult": "Codex retries natively, Harness shows its safe retry notice, no competing Harness continuation, then the turn completes.",
  "implementation": "Add a test-owned option to point a disposable Codex instance at a local stand-in Responses-API server (custom provider in a disposable Codex home), with ownership and cleanup tests."
}
</capability_evidence>

## Refined design

Reproduced locally with the real Codex 0.175.0 CLI, a temporary `CODEX_HOME` and a 30-line loopback Responses stand-in (`response.created`, then the socket is destroyed; the next request answers normally). With `-c model_provider=... -c model_providers.<id>={base_url,wire_api="responses",requires_openai_auth=false,request_max_retries=0,stream_max_retries=N}` Codex printed `Reconnecting... 1/2` and then completed. No auth header was sent. The existing `configOverrides` plumbing already adds `-c` to every app-server and exec spawn, so no new Codex-home mechanism is needed (the live-test config overlay is deliberately mcp-servers-only and stays so).

Smallest control: live-test copy only, `electronAPI.liveTestCodexStandIn({action:'start'|'status'|'remove', ...})`.
- `start {dropStreams?: 0-10 (default 1)}`: makes a folder in the copy's data folder, starts an in-process HTTP server on 127.0.0.1 (ephemeral port, serves only `POST /v1/responses`), claims the folder, and creates a non-YOLO `codex` session there. Max 2 at once. The first `dropStreams` requests send `response.created` then drop the connection (Codex retries natively); later requests stream a short assistant reply. 0 to 5 drops recover; above that Codex gives up (the "stopped retrying" notice).
- `status {instanceId}`: `{requests, dropped, completed, port}` counts only, never request content.
- `remove {instanceId}`: closes the server and its sockets, terminates the session (if still there), deletes the folder. Refused for a session this control did not make.
Files: `src/main/cli/adapters/live-test-codex-stand-in.ts` (server, folder registry, spawn overrides), `src/main/ipc/handlers/live-test-codex-stand-in-handlers.ts`, contracts channel and schema, preload domain, factory hook in `createCodexAdapter`, `attachAccountRoute` no-op for a claimed folder, provider-kind bypass in `instance-lifecycle.ts`, runbook row, specs.
Restrictions kept: no real account is routed (no pool route, empty sign-in source so no `auth.json` is linked, ambient OpenAI keys stripped); remote placement and a non-codex provider for a claimed folder are refused; a normal app registers no handler and the registry answers null.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Native retry notice: when a native Claude or Codex retry happens, confirm a safe retry notice and continued activity with no competing Harness continuation.",
  "expectedResult": "Codex retries natively, Harness shows its safe retry notice, no competing Harness continuation, then the turn completes."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-86c6a507-8c54-4e8d-83e4-0a474fbbab9d_plan_history_bab2b8831ea93a7bf7235a2500a80d41908c0e62b0bf4496fa939c96f23330bd_completed.md`.
