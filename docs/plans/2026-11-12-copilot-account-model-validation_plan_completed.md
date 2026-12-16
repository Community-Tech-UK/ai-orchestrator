# Copilot account model validation

## Status

Source repair complete and independently verified. Account rosters now govern
startup, model changes and provider switches. Unsupported personal selections
use Auto; work Opus remains available without moving conversations between
accounts. Canonical checks and the full quiet suite passed in both the root
verification and the fresh completion gate. Real personal Auto execution also
passed through ACP with xhigh effort. Independent evidence and acceptance
mapping: [completion gate](../../_scratch/copilot-fresh-gate.md).

The installed app was not rebuilt, restarted or exercised with the repair;
deployment is outside this source-repair plan. Selecting Copilot Auto is the
verified immediate workaround. Actual remote conversations were not exercised;
worker model ownership is covered by regression tests.

## Implementation

- [x] Treat a successful account model response as authoritative; help and
  static lists remain discovery fallbacks when the live response is unavailable.
- [x] Resolve the conversation account before initial model validation; preserve
  that route for spawning. Scoped validation must not add other accounts' models
  from the shared catalog. Forward the profile's host for enterprise discovery.
- [x] Retain the existing equivalent/default model selection and transcript
  notice, without moving personal conversations onto work accounts.
- [x] Verify real routed model selection and harmless provider replies, then
  add regression coverage for disjoint accounts, static over-reporting, initial
  selection, runtime selection, enterprise host, and discovery failures.
  Provider switches also resolve the account first and restore the complete
  account stamp on failure. Remote Copilot selection stays with the worker.
- [x] Run focused tests, canonical checks and full quiet suite; obtain a fresh
  task-completion-gate PASS. Do not commit, push, restart or deploy the app.

## Acceptance and limits

Personal selection of an enterprise-only model resolves to an available default
before execution, with the UI and launched model agreeing. The same model stays
selected for the work account. Other provider selection remains unchanged;
remote Copilot model selection is left to the worker, matching create-time
ownership. The provider-wide picker may retain the union of
account models; it must no longer determine account-specific availability.

Source: the user's screenshot and request to repair Copilot. No separate spec.
