# Capability repair 39128c7f-c3a2-4fd8-bea9-036cc0287431

## Status

On main: yes (this landing commit)
Implemented in the worktree. Waiting for independent review and the checker's runtime probe. Done: `dev-app.js start --fake-key anthropic|openai` (names only, `AIO_LIVETEST_FAKE_KEYS`) and `scripts/remote-checks/fake-ollama.js` (start, status and stop; overflow on chosen chat requests; generate always 500). Round 10: Harness compacts an overflowing local chat itself; a live run on the test Mac passed. Rounds 15 to 20: verifier findings, a register test and merges with main, all resolved (`serve` checks the profile marker before listening; the every-address check reads lsof; the stand-in's spec is Mac-only). Round 21: the post-merge full suite failed because the test name `a.spec.ts` in `run-tests-quiet-remote.spec.ts` now matched the Mac-only `fake-ollama.spec.ts`; it now uses a name that matches nothing. That spec, `npm run checks` and a full-suite re-run green. Round 22: merge of main conflicted on the repair-runbook row (main had saved an earlier draft of it); kept the branch row and corrected both runbooks to the code's per-launch `fake-ollama-XXXXXX` folder. Targeted specs and `npm run checks` green. Evidence: history, rounds 15 to 22. Not done: the checker's probe item below.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "dev-app-helper-ladder-env-and-overflow-model",
  "check": "Compression-slot limit at $0.01 (automatic compaction)",
  "requiredAction": "Start a disposable dev app copy whose environment holds an obviously fake ANTHROPIC_API_KEY, and give a local chat a fake local model on loopback that answers a context-overflow error, so Harness compacts the session itself with the helper limit at $0.01.",
  "platform": "macos",
  "provider": "claude",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Read compaction triggers (context-policy-runtime, overflow-compaction-route, compaction-coordinator)",
      "observedAt": 1797252000000,
      "result": "Evidence mode is off for every provider and read-only to the settings CLI; only a provider overflow starts a compaction by itself. cumulativeTokenCompactionTrigger is never read."
    },
    {
      "operation": "Read the paid-fallback ladder (helper-daily-budget.ts, local-ai-runtime.ts)",
      "observedAt": 1797252600000,
      "result": "Compression gets a paid rung only if ANTHROPIC_API_KEY or OPENAI_API_KEY is in the app's process environment; otherwise the fallback is a free local summary, so nothing paid exists to block."
    },
    {
      "operation": "Checked dev-app.js and remote-run.sh for a way to pass environment to a copy",
      "observedAt": 1797253000000,
      "result": "Only AIO_DEV_USER_DATA_PATH and PORT are set; no option adds more."
    },
    {
      "operation": "Started a copy on the test Mac and confirmed CDP",
      "observedAt": 1797253300000,
      "result": "Copy ran on port 9755 and was stopped afterwards; no key or setting was supplied."
    }
  ],
  "alternative": "helper-limit-runtime.spec.ts covers the five-cent unknown reservation, one notice across two compactions and the basic summary in-loop; the 13 Dec live run saw blocked summaries and one notice for the title and routing slots only.",
  "expectedResult": "Paid compression fallback blocked, basic summary produced, one daily-limit notice, none on the repeat.",
  "implementation": "Add an option to dev-app.js start (for example --env NAME=VALUE, limited to ANTHROPIC_API_KEY and OPENAI_API_KEY with an obvious placeholder check) that remote-run.sh passes to the Electron launch; add a loopback fake Ollama runner (modelled on the runbook's fake Ollama) that answers /api/chat with HTTP 400 'maximum context length exceeded' on a chosen turn and 500 on /api/generate. Test that the placeholder is never sent anywhere and is removed with the copy.",
  "repairRepository": "/Users/suas/work/orchestrat0r/ai-orchestrator"
}
</capability_evidence>

## Refined design (decided before editing code)

Reproduced 14 Dec 2026 (worker, no remote computer needed): `dev-app.js start ... --env ANTHROPIC_API_KEY=fake-x` exits 2 "dev-app start doesn't take --env"; `remote-run.sh` launches the copy with only `AIO_DEV_USER_DATA_PATH`, `PORT` and the `AIO_LIVETEST*` values (`devapp_open_app`); no fake Ollama script exists in `scripts/remote-checks/`. Call path read: the paid rung is chosen by `fallbackPriceFor(..., {anthropic: Boolean(process.env.ANTHROPIC_API_KEY)})` in `local-ai-runtime.ts` (boolean only; child CLIs never get the key: `env-filter.ts`, `adapter-spawn-helpers.ts`). A thrown `Ollama API error 400: ...maximum context length...` from `OllamaCliAdapter` reaches `recoverSendInputOverflow` (`instance-communication.ts`) through `classifyContextOverflow`.

Decisions (smaller than the first proposal):
1. **No key value at all** (changed in round 8: a fake value in the app's environment reached the real provider through the provider-status check and through child tools). `dev-app.js start --fake-key anthropic|openai` (repeatable, development copies only; refused with `--packaged`/`--windows`). Names go to `devapp-start` as a 5th word (`none`, `anthropic`, `openai`, `anthropic,openai`; anything else exits 4), are recorded in the copy's own folder (`fake-keys`, removed with it), and the Mac `open --env` / Linux `env` launch adds `AIO_LIVETEST_FAKE_KEYS=<names>`. `initializeHarnessLiveTest` reads it only for a verified live-test copy (an unknown word, or the variable without live-test mode, stops the launch); `liveTestFakeKeys()` feeds the helper ladder's `fallbackPriceFor` keys in `local-ai-runtime.ts`. Nothing else in the app sees a key.
2. A copy started with different fake keys is never joined: same tree/data but a different `fake-keys` record replaces the copy like a changed tree (state file and `devapp-load` carry `fakeKeys`).
3. `scripts/remote-checks/fake-ollama.js` (`start|status|stop`, run through `dev-app.js shell`): loopback-only server on 127.0.0.1:11434 (`--listen-port` to move it), answers `/api/version`, `/api/tags` (one model), `/api/ps`, `POST /api/chat` (reply, or HTTP 400 `maximum context length exceeded` on the 1-based chat requests named by `--overflow-on 2,4`), `POST /api/generate` always 500 (local helper unavailable), anything else 404. Counts only; request bodies never kept. Owner record in `<data>-ollama/owner.json`; `stop` ends the process only when its command line names this owner folder, refuses nothing it cannot prove, removes the folder; a stale record is cleared by the next `start`/`stop`; the server also exits and removes its folder after 4 hours; a port already bound (a real Ollama) is refused and left alone.
4. Docs: runbook row, `dev-app.js` usage, and a `_livetest.md` is not needed for this repair (the originating check is rerun by the coordinator).

Acceptance checks: `dev-app.spec.ts` (parse accepts/refuses, receipt, start word, join/replace logic, remote-run refusals and launch env), `fake-ollama.spec.ts` (endpoints, overflow turns, status, loopback-only, port-in-use refusal, stop ownership, stale record, stand-in not killed when pid reused, cleanup), `npm run checks`, lint, then the checker's runtime probe on the test Mac.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Compression-slot limit at $0.01 (automatic compaction)",
  "expectedResult": "Paid compression fallback blocked, basic summary produced, one daily-limit notice, none on the repeat."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-39128c7f-c3a2-4fd8-bea9-036cc0287431_plan_history_8736a90d6d8163b2178c6414dc71fdf9623969e9d3ec5ed29dbeaba22bfc181a_completed.md`.
