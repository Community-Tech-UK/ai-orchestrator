# Remove the Gemini CLI provider; Antigravity is Google's only provider

## Status

**Done and on main** (629af8f89, 13 December 2026). Work items 1 to 7 are implemented. Item 7 (the first independent
review's findings) was fixed on the job's branch by the owning session with James's OK, and `main` was merged in. On the
branch tip `npm run checks` and `npm run test:quiet` (57,749 tests) passed and a fresh independent review returned PASS.
The Plan Queue kept the job parked on a stale setup item, so James chose Land anyway; the queue's own checker did not run.

**Decisions:** `gemini` was dropped from the OAuth client discovery (the Antigravity keychain path comes first; the
removed half only served the Gemini CLI's own token file). A Gemini default gets Antigravity's primary model. Older
workers' `gemini` is accepted and left out of their tool list. An automation run's saved settings read as Antigravity
whatever the run's state, so the app's types stay true and retries run on Antigravity; the run's conversation keeps
its Gemini record.

**Live check:** passed on the test Mac on 13 December; see
[the livetest document](2026-12-13-remove-gemini-cli-provider_plan_livetest_completed.md).

**Open:** nothing. Possible follow-up, out of scope: the spawn-worker offload path (`CliAdapterWorkerProxy`,
`cli-spawn-worker-gateway`, `enableSpawnWorkerOffload`) only ever served Gemini and is now unused.

Inventory and evidence: [history](2026-12-13-remove-gemini-cli-provider_history_completed.md).

## Why

Google retired the Gemini CLI's personal Google sign-in (Gemini Code Assist for individuals). Since 21 November 2026 every
Gemini run on James's computers ends with Google's "migrate to the Antigravity suite" message. Harness already handles this
as a special case: `gemini-client-retired.ts`, `GeminiRetirementRecord`, the "(legacy)" label from `isLegacyProvider`, and
the retirement wording in `present-error.ts` and `instance-failure-presentation.ts`. James does not use a Gemini API key or
Vertex AI, which are the only ways the CLI still works. Antigravity already runs the Gemini models. Keeping a provider that
cannot run adds a dead choice to every picker, a "Gemini is not installed" entry to CLI health and doctor screens, and a
special case to every provider list.

## Two meanings of "gemini"; keep the second

1. **The Gemini CLI provider** (CLI id `gemini`, provider type `google`, binary `gemini`, npm `@google/gemini-cli`). Remove it.
2. **The Gemini model family** (Gemini 3.x models, which Antigravity runs). Keep it: `model-family.ts`, `models-catalog.ts`,
   `model-pricing.ts`, `static-context-window.ts`, `GOOGLE_MODELS`, history title rules that recognise Gemini model names, the
   `GEMINI_API_KEY` patterns in `secret-detector.ts` and `env-filter.ts`, and anything Antigravity reads from `~/.gemini/`.

`~/.gemini/` stays. Antigravity keeps its own files in `~/.gemini/antigravity-cli/`, and the Antigravity quota probes
(`gemini-usage-endpoint-probe.ts`, `gemini-quota-probe.ts`, `agy-credentials-reader.ts`) read from there and report under
the `antigravity` provider. Those probes must keep working. Where a probe falls back to the Gemini CLI's own files or bundle
(`gemini-oauth-client-discovery.ts` searches both the `agy` and `gemini` binaries), remove only the Gemini CLI half, and only
after confirming the Antigravity path gives the same result without it. If the fallback is still needed, keep it and say why
in the Status block.

## Work

1. **Inventory.** List every place that treats `gemini` as a CLI or provider id (about 150 source files and 300 spec files
   mention Gemini). Sort each into: remove, migrate saved data, keep (model family), or keep (Antigravity's `~/.gemini` use).
   Record the inventory in `<stem>_history.md` beside this plan in the root checkout, not in this plan.
2. **Remove the provider.** Delete the adapter and its helpers (`gemini-cli-adapter.ts`, `gemini-client-retired.ts`,
   `gemini-cli-provider.ts`, `gemini-cli-auth.ts`, `gemini-retirement-record.ts` and their specs), and the `gemini` entries
   in `CliType`, `SUPPORTED_CLIS`, `CLI_REGISTRY`, the adapter factory, the worker proxy and output translators,
   `CLI_UPDATE_SPECS`, provider doctor and repair commands, the login launcher, startup attention, MCP scope and config
   discovery, native instruction ownership (the `providerName === 'gemini'` GEMINI.md digest branch; keep whatever Antigravity
   uses), settings defaults, display names (`isLegacyProvider` and the "(legacy)" label go too), help text, tooltips and every
   renderer picker. Remove the retirement wording and its error category once nothing can produce it. Remove the Gemini
   golden fixtures under `packages/contracts/src/__fixtures__/provider-events/gemini/` if nothing else uses them.
3. **Saved data must keep loading.** Anything stored before this change may say `gemini`. Find every store that persists a
   provider choice (automations, settings including per-provider defaults and reviewer or checker lists, loop and campaign
   configs, Plan Queue routing, side chats, session history and recovery records, mobile gateway session plans). For each:
   - A saved *choice* of provider for future work (an automation's provider, a default, a checker list entry) is migrated to
     `antigravity` when read, or dropped from a list when `antigravity` is already in it. Do it where the data is loaded, once,
     with a log line. A whole list must never fail validation because one entry says `gemini`.
   - A *record* of past work (a finished session in history, a ledger entry) still opens and shows as Gemini. It cannot be
     resumed; offering a fresh Antigravity session is enough. Don't rewrite history records.
   Add a spec per store that loads a saved `gemini` value and shows the migrated or read-only result.
4. **Worker computers.** Remote workers update separately, so for a while an older worker can report a `gemini` CLI version or
   a `gemini` provider. The coordinator must accept and ignore those fields (`rpc-schemas.ts` `cliVersions`, provider enums on
   the wire) rather than reject the whole message. Add a spec with an older worker's payload that includes `gemini`.
5. **IPC and contract schemas.** Remove `gemini` from request enums the app sends today (`instance.schemas.ts`,
   `loop.schemas.ts`, `automation.schemas.ts` and others the inventory finds). Where a schema also parses stored data, apply
   step 3's migration before validation, not by keeping `gemini` in the enum.
6. **Docs.** Update `docs/architecture.md`, `AGENTS.md` (its opening line lists Gemini) and any user help that lists Gemini as
   a provider. Run `npm run generate:ipc`, `npm run generate:aliases` and `npm run generate:architecture` if their inputs change.
7. **Fix the independent review's findings (13 December 2026, review of branch `queue/2026-12-13-remove-gemini-cli-p-42f7bc`). Done.**
   - **Finished automation runs still say `gemini`, and their updates are dropped.** `automation-store-mappers.ts` migrates a
     run's config snapshot only while the run is pending or running. `AutomationRunSchema.configSnapshot` and
     `AutomationRunChangedEventSchema` (`automation.schemas.ts`) use `AutomationActionSchema`, which no longer allows
     `gemini`, so `renderer-event-validation.ts` drops the run-changed event. Result: a run that was waiting during the update
     finishes, `terminalizeRun` rereads it as `gemini`, and the screen shows it running until reload. The same happens to
     delivery-evidence updates (`thread-wakeup-runner.ts`) and retries copied from an old snapshot. Required: every run
     snapshot sent to the renderer or reused for a retry validates. Either the read-side snapshot schema accepts `gemini` as a
     record (as `conversation-ledger.schemas.ts` and `session-recovery.schemas.ts` do), or the mapper migrates the provider in
     every snapshot read. A retry built from an old snapshot must run on Antigravity. Spec: a terminal run whose stored snapshot
     says `gemini` emits a run-changed event that passes `renderer-event-validation`, and its retry uses `antigravity`.
   - **Five built-in skills still tell the model to spawn `gemini` children**, which `SpawnChildPayloadSchema` now refuses:
     `src/main/skills/builtin/{code-review,debate-topic,spawn-research-team,summarize-children,verify-implementation}/SKILL.md`.
     Replace with `antigravity`, and search the other built-in prompts and skills for the same.
   - **The old-worker spec proves too little.** `worker-node-registry.retired-cli.spec.ts` only checks that parsing does not
     throw, but `cliVersions` ends in `.catch(undefined)`. Assert the parsed `capabilities.cliVersions?.claude` survives.
   - Tidy the stale comments the review named: `orchestration-bootstrap.ts` (removed import), `loop-tools-disable.ts`
     (Gemini bullet), `worker-node-registry.ts` near the `gemini` handling.
   - Out of scope, note only: the spawn-worker offload path (`CliAdapterWorkerProxy`, `cli-spawn-worker-gateway`,
     `enableSpawnWorkerOffload`) only ever served Gemini and is now unused. Leave it; it is a separate follow-up.

## Acceptance

- Searching `src/` and `packages/` for `'gemini'` as a CLI or provider id finds only migration code, its specs, and
  model-family names.
- No picker, CLI health row, doctor check, startup notice or help page offers or mentions the Gemini CLI. Antigravity is the
  only Google provider shown.
- With a profile holding an automation, a default and a checker list that say `gemini`, the app starts, the automation list
  loads, and those entries now say Antigravity. A saved Gemini session still opens from history.
- The Antigravity quota probes still produce a usage snapshot when no `gemini` binary exists: proven by unit specs that
  give the probes no `gemini` binary and Antigravity credentials, and get usage windows back. Seeing the quota row with a
  real signed-in `agy` was run on the test Mac on 13 December 2026 and passed; see
  [the livetest document](2026-12-13-remove-gemini-cli-provider_plan_livetest_completed.md).
- `npm run checks` and `npm run test:quiet` pass.
- Verify the picker, CLI health and quota screens in the dev app started with `dev-app.js`, using a data folder seeded with the
  saved values above. If a check genuinely needs the rebuilt installed app, defer it to a `_livetest.md` per AGENTS.md.

## Limits

- Don't touch the Antigravity adapter's behaviour beyond removing shared code that only existed for Gemini.
- Don't change `~/.gemini/` handling that Antigravity relies on, and never delete files from a user's `~/.gemini/`.
- Another session has uncommitted changes in `src/main/instance/instance-provider-limit-detection.ts`,
  `instance-provider-limit-handler.ts`, `instance-lifecycle.ts`, `instance-communication.ts`,
  `lifecycle/initial-prompt-recovery.ts` and `providers/account-pool/account-telemetry-bridge.ts`. None mentions Gemini today;
  don't change them.
- Model-family code stays even where it is spelled `gemini`.
