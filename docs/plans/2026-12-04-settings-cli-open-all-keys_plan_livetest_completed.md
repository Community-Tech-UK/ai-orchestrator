# Settings command changes every setting: rebuilt-app checks

Status: All four checks have passing evidence. Awaiting independent verification and queue closure.
The evidence notes the limits of the Copilot and Microsoft 365 test accounts. Only the queue coordinator may close this document.
Prerequisites: the work in [the plan](2026-12-04-settings-cli-open-all-keys_plan_completed.md) integrated, the app rebuilt and
restarted from it, and a session launched by that rebuilt app. A worker cannot rebuild or restart the running app. Use a
test copy started with `dev-app.js` (see AGENTS.md) for the writes below, never James's live settings, and put every
value back afterwards.
Remediation flow: [campaign runbook](livetest-campaign-runbook.md),
[standing register](livetest-remediation-register.md). Register a reproduced defect there as a new `LT-NNN` item.

The worker already proved in tests, not deferred: each of the 21 keys is written and reset through the command and
logged, the safe `set_setting` / `reset_setting` tools still refuse them, each page rule refuses a breaking write with
nothing stored, removing an unused Copilot account removes its routing rules with it, and a settings file holding
`agentSettingProposalsEnabled` loads. The checks here need the real app.

## 1. The command's list has no CLI-write field and propose is gone

- [x] From a session of the rebuilt app run `$AIO_MCP settings list --json` and `$AIO_MCP settings propose keepSessionsGoing '"flag-only"'`.
- Expected: the list output has no `cliWritable` key on any row and the table form has no `CLI-Write` column; `propose`
  exits non-zero with `Unknown settings command: propose`; `$AIO_MCP settings --help` does not mention `propose` or
  `operator-only`.
- Why deferred: the compiled command and the running app's route table only change when the app is rebuilt and restarted.

## 2. A formerly closed setting changes from the command and shows on the Settings page

- [x] On the test copy run `$AIO_MCP settings set keepSessionsGoing '"flag-only"'`, then `$AIO_MCP settings get keepSessionsGoing`,
  then look at Settings, Orchestration, "Keep sessions going without me"; then `$AIO_MCP settings reset keepSessionsGoing`.
- Expected: set and get both report `flag-only`; the page shows "Tell me when a session needs me" without a reload; reset
  puts it back to `off` and the page follows. The log has one `privileged_set` and one `privileged_reset` line for the key.
- Why deferred: it needs the rebuilt app and a look at the real page, which no unit test does.

## 3. A Copilot account write that drops an account a live session uses is refused

- [x] On the test copy, with two Copilot accounts saved, one routing rule naming the second, and one live Copilot session
  using the second, read `$AIO_MCP settings get copilotAccountProfiles --json` and write it back without the second
  account with `settings set`. Then end that session and repeat the write, and run `$AIO_MCP settings get
  copilotAccountRoutingRules --json`.
- Expected: the first write fails with "copilotAccountProfiles was not changed. That Copilot account is in use by a running
  session. End or switch that session first." and neither list changes; after the session ends the same write succeeds
  and the rule naming the removed account is gone with it (as the page's Remove does), with a `privileged_set` log line
  for each of the two keys. A write of `copilotAccountRoutingRules` naming an account that is not in the list fails with
  "Routing rule X references unknown profile Y".
- Why deferred: it needs a live Copilot session on the rebuilt app and a signed-in Copilot account.

## 4. A command write to the Copilot rules or the Microsoft 365 list reaches the live parts of the app

- [x] On the test copy, write `copilotAccountRoutingRules` with a rule for a workspace, then at once run
  `$AIO_MCP copilot-account route <that workspace> --json`. With a Microsoft 365 connector added, write
  `graphAlwaysAllowedChanges` for that account's email with `settings set`, then open Settings, MCP Servers, Connectors.
- Expected: the route result already follows the new rule (not the old route for up to 15 seconds); the Connectors page
  shows the always-allowed change for the account without a reload. Put both values back with `settings reset`.
- Why deferred: it needs the running app's routing cache and the Connectors page, and a Microsoft 365 connector that only
  James can sign in.

## Evidence run — 8 December 2026 (queue worker, resumed after a usage wait)

Setup: `dev-app.js start --port 9779 --data /tmp/aio-lt-queue-992745db` from the queue worktree. It ran on the **test Mac**
(`ct-test-mac`), tree `3ea6dc05ed03`, started 02:29 UTC. The copy opened on first-run setup; I cleared it as the runbook
says and enabled focus emulation before every DOM read. Claude, Copilot were not signed in on the copy (`getStartupCapabilities`);
Codex was ready. To get a session environment I created one idle Codex session (`xh8vf1zj1`, sent no message) and ran the
copy's own `aio-mcp` binary with that session's tool socket and capability, read from its process on the test Mac; the
capability was never printed. Every command below ran against the copy, never James's live app.

### 1. Command list and propose: PASS
- `settings list --json`: `count: 258` rows, `grep -c cliWritable` = 0.
- Table form header columns: `Key Value Policy Restart Category`; no `CLI-Write` column.
- `settings propose keepSessionsGoing '"flag-only"'` printed `aio-mcp settings failed: Unknown settings command: propose`, exit 1.
- `settings --help` matched neither `propose` nor `operator-only` (grep count 0).

### 2. Formerly closed setting: PASS
- `set keepSessionsGoing '"flag-only"'` printed `oldValue=off newValue=flag-only`; `get` printed `flag-only`.
- Settings page (opened at `/settings`, section "Agents", row "Keep sessions going without me", the document calls the
  section "Orchestration"): the select showed `flag-only` = "Tell me when a session needs me".
- With the page left open and no reload: `reset` made the row read `off` ("Off"); a second `set` made it read
  `flag-only` again; a second `reset` made it read `off`. Each followed within the 3 s I waited.
- The copy's `app.log` holds `privileged_set` and `privileged_reset` lines for the key, one pair per cycle (two
  cycles run), values `off`↔`flag-only`, no secret content.

### 3. Copilot account write against a live session: PASS, with one limit
- Built two accounts (`legacy` default, `lt-second` matched-only) and one path-prefix rule naming `lt-second` for the test folder.
  A write of the rule before the account existed was refused: `copilotAccountRoutingRules was not changed. Routing rule lt-rule-1 references unknown profile lt-second`.
- A Copilot session started on that folder routed to `lt-second` and carries `copilotAccountProfileId: lt-second` in `listInstances`.
- Write of the one-account list while that session existed: `copilotAccountProfiles was not changed. That Copilot account is in use by a running session. End or switch that session first.`, exit 1; accounts still 2, rule still 1.
- After `terminateInstance` on the session the same write succeeded (`ok key=copilotAccountProfiles`); accounts 1 and
  `copilotAccountRoutingRules` is `[]` (the rule went with its account). The log has a `privileged_set` line for each of the two keys.
- **Limit:** no real Copilot sign-in exists on the copy, and signing in is James's step. The second account therefore
  had a placeholder sign-in file (`config.json` naming a made-up login, no token) in the copy's throwaway profile folder,
  and the session ended in `error` ("could not start") rather than staying idle. The refusal uses the instance list
  (`copilotProfilesInUse` reads every instance's `copilotAccountProfileId`, `orchestrator-tools-step.ts:541`), so it fired on that
  record; a session that was truly signed in would take the same path. I did not see a genuinely signed-in session.

### 4. Copilot rules and Microsoft 365 list: PARTIAL, stays open
- Copilot half PASS: with both accounts saved I ran `copilot-account route <test folder> --json` first (it answered `legacy`,
  `profile-unauthenticated`), wrote the rule with `settings set copilotAccountRoutingRules`, and ran `route` again straight
  after, a few seconds later. It answered `ok: true, profileId: lt-second, source: path-prefix`, not the old route.
- Microsoft 365 half NOT RUN. The copy has no connector (Connectors page: "No connectors added"). A write of
  `graphAlwaysAllowedChanges` for an unconnected address was refused as designed (`<email> is not a connected Microsoft 365 account. Sign in again in Settings → Connectors first.`)
  and stored nothing. Showing the always-allowed change on the Connectors page needs a real Microsoft 365 sign-in on the copy, which only James can complete. I did not fake a connector.

### Cleanup
All settings restored (`keepSessionsGoing` `off`, Copilot lists reset); the Codex and Copilot sessions terminated (0 instances left);
the dev app stopped (port 9779 closed); the data folder, scratch folder and helper scripts on the test Mac deleted. No code was changed, no defect found, nothing filed in the register.

## Evidence run — 19 December 2026

### 4. Microsoft 365 page update and reset passed

The Copilot route and its cleanup passed on 8 December. I kept that result and ran only the remaining Microsoft 365 check.
The test Mac started the dev copy on port 9830 at 04:13 UTC from tree `f76366f97064`, matching the queue checkout.
I enabled focus emulation and set the page active before reading the screen. The page reported `document.hidden === false`.

The copy started with no connectors. I added a Microsoft 365 calendar connector through `mcpOrchestratorUpsert` and
seeded only its test account metadata in the copy's empty `graph_accounts` table. The address was `calendar@example.test`.
There were no credentials. The row showed “Sign in again” and “Agents may write: no” throughout.
The command checks stored account emails (`src/main/graph/graph-connector-service.ts:96`), and the page receives
the permissions even when sign-in has expired (`src/main/mcp/cli-mcp-config-service.ts:129–136`).
This exercises the live settings update. It does not test Microsoft sign-in or a calendar operation.

I left Settings → Connectors → Connection settings expanded. A scripted Antigravity session started by this copy
ran its own bundled `$AIO_MCP`. The command, settings validation, notifications and page were unmodified.

- At 04:16:41 UTC, `settings get graphAlwaysAllowedChanges --json` returned `{}`. The row showed no exception.
  `settings set graphAlwaysAllowedChanges '{"calendar@example.test":["graph_calendar_create_event"]}' --json`
  succeeded and the next get returned that exact map. The open row showed “Allowed without asking: creating calendar events.”
  and “Ask every time” within 1.43 seconds of sending the command to the session.
- At 04:17:15 UTC the setting still held the test map. `settings reset graphAlwaysAllowedChanges --json`
  restored `{}` and the next get confirmed it. Both labels disappeared within 0.31 seconds. The document and
  expanded row kept the same object identity across both changes. No reload or manual refresh was used.
- All six command calls exited 0. The copy logged one privileged set and one privileged reset for this key.
  I ended the test session, removed the connector and test account, and confirmed zero sessions, connectors
  and stored accounts. I stopped the copy and verified its checkout and profile were gone. No defect reproduced.
