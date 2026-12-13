# Remove the Gemini CLI provider: history

Plan: [2026-12-13-remove-gemini-cli-provider_plan_completed.md](2026-12-13-remove-gemini-cli-provider_plan_completed.md)

## Inventory

**Removed**
- Adapter and helpers: `gemini-cli-adapter`, `gemini-json`, `gemini-client-retired`, `gemini-cli-provider`,
  `gemini-cli-auth`, `gemini-retirement-record`, `gemini-mcp-adapter`, their specs and the gemini golden fixtures.
- `orchestration-bootstrap.spec.ts`: its only test covered the sign-in record that no longer exists.
- `gemini` entries in CLI types and registries, adapter factory, update specs, doctor and repair commands, login
  launcher, startup attention, MCP scope and config discovery, native instruction ownership, settings defaults,
  display names, request schemas, help text, tooltips, renderer pickers, phone app picker, remote-check tool lists.
- Retirement wording and its error category.

**Saved data moved to Antigravity (a choice for future work)**
- Settings (single choices, lists, per-provider records, favourites, custom model override, Plan Queue routing) and
  settings import; `upgradePlanQueueRouting`; running or paused Plan Queue runs; automations and their pending or
  running run snapshots; paused and resumable loop configs and checkpoints; campaign nodes; chats; new-session
  drafts; verification reviewers; phone session requests. Shared rules: `src/shared/utils/retired-gemini-provider.ts`.
- A Gemini default also gets Antigravity's primary model. Without it the later per-provider seeding gave
  Antigravity the legacy `defaultModel` (`opus[1m]`), seen in the dev app. Imports without the model map are left alone.

**Records kept as `gemini`**
- History entries (open, show as Gemini, no message box, restore refused with `PROVIDER_REMOVED`), finished
  automation and queue runs, conversation ledger and session recovery schemas, usage-monitor legacy key.

**Kept: model family**
- `model-family`, `models-catalog`, `model-pricing`, `static-context-window` (an earlier round had removed its gemini
  branch; restored), `GOOGLE_MODELS`, secret patterns, instruction source kind `gemini` (GEMINI.md files).

**Kept: Antigravity's `~/.gemini` use**
- Quota probes and `agy-credentials-reader` (keychain service `gemini`). `gemini-oauth-client-discovery` no longer
  searches for a `gemini` binary: the probe reads the Antigravity keychain item first, the dropped half only refreshed
  a token file the Gemini CLI wrote, and on James's Mac (compiled `agy`, no `gemini`) it found nothing anyway.

**Older workers**
- `cliVersions` still accepts `gemini`; `WorkerNodeRegistry` drops it from `supportedClis` on register and heartbeat.

## Evidence (13 December 2026)

- `npm run checks`: all pass except `check:ts-max-loc`, one violation:
  `browser-existing-tab-operations.ts` 702 lines, same size on `main`, not touched by this work.
- Changed and related specs: 267 files, 5883 tests passed. Specs touched afterwards were rerun and passed
  (plan queue 25 files, 629 tests; history preview, restore and helper specs 39 tests; settings specs 7 tests).
- `apps/mobile`: 711 tests passed, build passed. `check:provider-parity` passed. Generators run.
- Dev app on the Windows PC (no AI tool installed, `dev-app.js seed` stand-ins), data seeded with `gemini` settings,
  automation, chat, draft and a history entry: all read as Antigravity with log lines; picker, CLI Health, Models and
  Provider Quota show no Gemini CLI; the saved conversation opens, shows as Gemini and offers no message box.
- `dev-app.js start --needs agy` exited 3: no test computer has `agy`. See the livetest document.

## Resume check (13 December 2026, after James resumed the parked item)

- `dev-app.js start --port 4391 --data /tmp/aio-lt-gemini-removal --needs agy` exited 3 again: the test Mac and the
  Windows PC both lack `agy`. Nothing started. The deferred live check stays open in the livetest document.
- Worktree after the merge from main: `npm run typecheck` exit 0, `npm run lint` exit 0.

## Second resume (13 December 2026, parked for "install agy on the test Mac")

- `dev-app.js start --port 4391 --data /tmp/aio-lt-gemini-removal --needs agy` exited 3 again: the test Mac and the
  Windows PC both lack `agy`. Installing it and signing in needs a Google account James allows for testing; no such
  authority is supplied to this job, so nothing was installed. The live check stays deferred in the livetest document.
- Gates in the worktree after the main merge: `typecheck` 0, `typecheck:spec` 0, `lint` 0, `check:ui-hints` 0,
  `build:main` 0, `build:renderer` 0, `check:ts-max-loc` 1 (only `browser-existing-tab-operations.ts`, 702 lines, same
  on `main`, untouched by this branch).
- Targeted specs (provider name, quota schemas, settings migration and manager, provider quota service, usage monitor
  source, quota auto-refresh, model-change provider swap, plan queue routing and set-aside): 10 files, 289 tests passed.
  The retired-Gemini adapter and transcript specs no longer exist; the plan deletes them on purpose.

## Third resume: live check run on the test Mac (13 December 2026)

- `dev-app.js start --port 9341 --data /tmp/aio-lt-gemini-removal --mac --needs agy` started this branch's tree on
  `ct-test-mac` (exit 0). On that Mac: no `gemini` binary on PATH, `agy` at `~/.local/bin/agy`, keychain item `gemini`
  (the Antigravity sign-in) present.
- Driven over the debugging port: Settings, Provider Quota. The Antigravity row read "Signed in · personal" with
  "Claude/GPT · 5-hour 0/100 requests" and "Claude/GPT · weekly 0/100 requests". Pressing **Refresh now** on that row
  left the same figures. No row, notice or sign-in-again warning mentioned the Gemini CLI.
- Two expectations in the old livetest text were wrong, not the change: the title-bar quota strip leaves Antigravity
  out on purpose (`QUOTA_BAR_PROVIDERS`, James 13 Nov 2026), and the windows show no reset time because Google returns
  none for unused windows (`resetsAt` comes from the bucket's `resetTime`, parsing untouched by this branch). The
  livetest document was corrected and closed on that basis.
- Copy stopped (`dev-app.js stop --port 9341`); the debugging port no longer answers; temporary scripts deleted.
