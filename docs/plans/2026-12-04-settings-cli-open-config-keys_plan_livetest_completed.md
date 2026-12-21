# Settings command opens 13 keys: rebuilt-app acceptance

Status: Reviewed on 19 December 2026. All three checks were already ticked on 8 December. Checks 1 and 2 have superseded expectations. Check 3 used one Claude account live, with the two-account case covered by automated tests only. Awaiting the coordinator's independent review.
Prerequisites: coordinator integration, a rebuilt Harness app containing the verified change, and a session launched by
that app (or a dev copy started with `dev-app.js start --port <p> --data /tmp/aio-lt-settings-open`, which keeps James's
real settings untouched). Owner: [the plan](2026-12-04-settings-cli-open-config-keys_plan_completed.md).
Remediation flow: [campaign runbook](livetest-campaign-runbook.md),
[standing register](livetest-remediation-register.md). Register a reproduced failure there as a new `LT-NNN` item
(`node scripts/next-lt-id.mjs --reserve`) and update this document.

Everything that unit and integration tests can prove is already proved in the work (the 13 and 21 key lists, the
logging, the whole-list write of the account list, and the team and folder-link checks against a fake Linear connector
and a pretend disk). The checks below need a rebuilt app, because the worker was told not to open or restart one and not
to change any setting or call Linear.

## 1. The CLI-Write column in the rebuilt app

- [x] (8 Dec 2026: the `cliWritable` expectation is stale, see the evidence section) From a session of the rebuilt app (or the dev copy), run `$AIO_MCP settings list --json` and count `cliWritable`.
- Expected: exactly 21 settings have `cliWritable: false` (the six Computer Use keys, the five Microsoft Graph keys,
  `workspaceSecretsEnabled`, `workspaceSecretsAllowAgentRequests`, `browserSecretObservationProtectionEnabled`,
  `browserLocalComputerEnabled`, `allowPrCreation`, `providersExcludedFromAutomation`, `copilotAccountProfiles`,
  `copilotAccountRoutingRules`, `keepSessionsGoing`, `providerSignalFenceEnabled`), and the 13 opened keys
  (`providerAccountProfiles`, `providerAccountPools`, `planQueueRouting`, `planQueueAccountRules`,
  `planQueueFolderChecklists`, `planQueueLinearConnection`, `planQueueLinearTeams`, `planQueueLinearFolderLinks`,
  `codexBackupKeepThree`, `contextEvidenceModeByProvider`, `localAiGuardDefaultFallbackPolicy`,
  `localAiGuardDailyFallbackBudgetUsd`, `localAiGuardConfirmAboveInputTokens`) all report `cliWritable: true` and
  `writable: false`. Keep only the counts and key names.
- Why deferred: it needs the rebuilt app's real settings policy, which the worker cannot start.

## 2. Spare time switch and the two checked lists from the command

- [x] (8 Dec 2026: passed; the folder-link sentence differs, see the evidence section) In the dev copy (not James's real settings), with at least two accounts in `providerAccountProfiles`: run the
  "Setting up Spare time from the command" commands in `docs/llm/AIO_MCP_CLI_REFERENCE.md` to switch `useSpareUsage` on for
  one account, then `settings get providerAccountProfiles --json`. Then run
  `$AIO_MCP settings set planQueueLinearFolderLinks '[{"folder":"/tmp/not-a-git-project","privateProject":null,"clientProjects":[{"id":"p1","name":"P","teamId":"t1","teamKey":"T"}]}]'`
  with `/tmp/not-a-git-project` an existing folder that is not a Git project, and
  `$AIO_MCP settings set planQueueLinearTeams '[...]'` with a team rule while no Linear connection is set up.
- Expected: the account list shows `useSpareUsage: true` on that account only and every other account unchanged; the
  Settings screen's Accounts tab shows the switch on after its Refresh button is pressed (the tab reads the list when it
  opens and on Refresh, not on every settings change). The folder-link write exits non-zero with
  `Row 1: /tmp/not-a-git-project is not part of a Git project, so no runs can start there.` and the saved list is
  unchanged. The team-rule write exits non-zero with Harness's own sentence about Linear not being set up and the saved
  list is unchanged. Each successful write appears in the app log as `privileged_set`.
- Why deferred: it needs a running app with the new command path, and the worker may not open an app, change a setting or
  call Linear. A refusal against a real connected Linear team (a status from another team) is left to James's own
  connection and is not part of this check.

## 3. The account rules refuse a list the Accounts page would refuse

- [x] (8 Dec 2026: passed with one Claude account only, see the evidence section) In the dev copy (not James's real settings), with one Claude account a running session is using and at least one
  other enabled Claude account: read `providerAccountProfiles`, then (a) write it back with every Claude account set to
  `enabled: false`, and (b) write it back without the account the running session uses. Then run
  `$AIO_MCP settings reset providerAccountProfiles`.
- Expected: (a) exits non-zero with `providerAccountProfiles was not changed. At least one Claude account must stay
  enabled.`; (b) exits non-zero naming that account as `in use by a running session`; the reset is refused too. After
  each, `settings get providerAccountProfiles --json` shows the list unchanged, and no `privileged_set` or
  `privileged_reset` entry is logged for them.
- Why deferred: it needs a running app with live sessions on a named account, which the worker cannot start.

## Evidence run: 8 December 2026 (Plan Queue livetest worker)

Copy: `dev-app.js start --port 9534 --data /tmp/aio-lt-queue-f45a8594`, started on the test Mac (`ct-test-mac`) from this
branch (tree `3ea6dc05`, which contains the 4 and 7 December direct changes). The settings command was run as a session of
that copy: one Claude session was created in the copy over its debugging port, and its own tool socket and capability were
read from that session's process on the test Mac by a small wrapper (never printed). The socket path was
`/private/tmp/aio-lt-queue-f45a8594/ot-*.sock`, so every write landed in the copy's data folder and none in James's real
settings. Focus emulation was enabled before any page reading. The copy has no signed-in Claude (its startup check says
so); that did not matter, because no model turn was needed. The copy and its throwaway files were removed afterwards.

### 1. CLI-Write column: stale expectation, replaced by what the code now does

- `settings list --json`: 258 settings, **0** entries have a `cliWritable` field (each entry's fields are `key, value,
  defaultValue, type, category, writable, restartRequired, description, policyTier`). The 13 opened keys, and the older
  blocked ones (`allowPrCreation`, `keepSessionsGoing`, `providerSignalFenceEnabled`, `workspaceSecretsEnabled`,
  `browserLocalComputerEnabled`, `copilotAccountProfiles`, `providersExcludedFromAutomation`), all report
  `writable: false` / `policyTier: read-only`, which now describes only the safe MCP-tool tier (159 true, 99 false).
- Why the literal expectation (21 `cliWritable: false`) cannot hold: commit 8245a29e0 and its predecessors (4 Dec 2026,
  "All of them via the CLI") removed the CLI-Write column and the `cliWritable` field; `docs/llm/AIO_MCP_CLI_REFERENCE.md`
  now says so (around line 201). This is a deliberate change, not a defect. No register item filed.
- Replacement evidence that the command can write keys the old rule blocked: `settings set codexBackupKeepThree false`
  succeeded (rc 0, value read back `false`), then `reset` succeeded; `settings set allowPrCreation '{"x/y":true}'` succeeded
  (read back), then `reset` returned it to `{}`. `codexBackupKeepThree` was set back to its original `true`. (A first
  `allowPrCreation true` was refused by the value check, "expected record, received boolean": my mistake in the
  value's shape, correct behaviour.)

### 2. Spare time switch and the two checked lists

- Account list in the copy: Claude, Codex and MiMo (`opencode`) accounts, all id `legacy`, all enabled. Following the
  reference's commands, `useSpareUsage: true` was written on the Codex account only. Read back: the only changed field
  across all three accounts is `useSpareUsage` on Codex; Claude and MiMo are byte-for-byte unchanged. Exit 0.
- Settings screen, Accounts tab (opened over CDP): the switch for "Existing Codex account" was on when the tab opened and
  still on after Refresh; Claude's was off. Then the switch was removed through the command: the page still showed Codex on
  until Refresh was pressed, and showed it off after (so the tab reads on open and on Refresh, as stated).
- Team-rule write (`planQueueLinearTeams`, one own team) with no Linear connection: exit 1, stderr `aio-mcp settings
  failed: No Linear connection has been set up.`; the saved list stayed `[]`. Passes.
- Folder-link write (`planQueueLinearFolderLinks`, `/tmp/not-a-git-project-f45a8594`, a real folder that `git rev-parse`
  rejects): exit 1, list stayed `[]`, **but the sentence was `No Linear connection has been set up.`, not `Row 1: ... is
  not part of a Git project, so no runs can start there.`** Cause, read in `src/main/plan-queue/plan-queue-checked-saves.ts`
  (`saveCheckedPlanQueueSetting`): since commit a39ddd164 (7 Dec 2026, "Refuse a Linear folder link whose project Linear
  doesn't list") the project check against Linear's list runs first, and it needs Linear. This is the intended order, so
  with no connection the Git-project sentence cannot be reached from the command in this copy. The Git-project refusal
  itself is covered by `linear-folder-links.spec.ts` (`'/work/plain is not part of a Git project...'`), run today with
  `plan-queue-checked-saves.spec.ts` and `settings-cli.spec.ts`: 3 files, 65 tests passed. Not a defect; the plan's sentence
  is stale. Seeing the Git-project sentence live needs a connected Linear account (James's own connection, as the check
  already says).
- App log (copy's `app.log`, times UTC, values left out): `02:35:38 SettingsTools privileged_set providerAccountProfiles`
  (the Spare time switch on) and `02:36:54 ... privileged_set providerAccountProfiles` (switch removed). No
  `privileged_set` for the refused team-rule and folder-link writes.

### 3. Account rules refuse what the Accounts page would refuse

- Precondition difference: the copy has only one Claude account (`Existing Claude account`, used by the one running
  session I created, which was idle). A second enabled Claude account could not be added: the command refused it with
  `Confirm that every Claude account in this pool is one you personally pay for before enabling a second account.` That
  confirmation is James's statement about his own payments and the command cannot give it, so it was not faked. (b) was
  therefore run with the one account.
- (a) every Claude account set to `enabled: false`: exit 1, `providerAccountProfiles was not changed. At least one Claude
  account must stay enabled.` The list read back identical (`cmp` clean). Exactly the expected sentence.
- (b) list written without the Claude account the running session uses: exit 1, `providerAccountProfiles was not changed.
  The Claude account "Existing Claude account" is in use by a running session. End or switch that session first. At least one
  Claude account must stay enabled.` Names the account as in use by a running session. List unchanged.
- `settings reset providerAccountProfiles`: exit 1, refused with the same in-use sentence (plus the one-enabled-account
  sentences for Claude, Codex and MiMo, since the default list would drop their enabled accounts). List unchanged.
- App log after (a), (b) and the reset: no new `privileged_set` or `privileged_reset` for `providerAccountProfiles`.
- Not shown live: the "in use" sentence on its own with a second enabled Claude account present (needs the ownership
  confirmation above). The in-use rule itself did fire with the running session.

### Result

Check 1: passes in intent, literal expectation stale (field removed on purpose). Check 2: passes except the folder-link
sentence, which is stale because of commit a39ddd164. Check 3: passes with one Claude account. No defect reproduced; no
register item filed. Dev copy stopped (`stop --port 9534`), nothing listening on 9534 afterwards.

## Evidence run — 19 December 2026

No unchecked items remained. I kept the 8 December results and did not repeat the settings writes. The test Mac
rebuilt tree `9a9ace8ae` on port 9764. After focus emulation and page activation the app reported
`document.hidden === false` and the page was ready. Today's live observations were read-only.

1. **Settings list.** The all-keys change (`f960dc999`) removed `cliWritable`. The later wording in
   `8245a29e0` retains that policy. The current reference (`docs/llm/AIO_MCP_CLI_REFERENCE.md:216-222`) and
   passing list tests agree with the earlier live observation. The count of 21 no longer applies.
2. **Spare time and Linear.** The earlier run verified the account change, Refresh and unchanged lists after both
   refusals. Today's copy reported no Linear connection. Since `a39ddd164`, the command checks project IDs with
   Linear before checking the folder (`src/main/plan-queue/plan-queue-checked-saves.ts:120-124`). The earlier
   connection refusal is expected. The folder check itself passed in the automated suite.
3. **Account refusals.** The copy listed one enabled Claude profile and no ownership confirmation. No confirmation
   was supplied. The 8 December session showed both refusal reasons together. Today's two-profile test reached
   the in-use refusal with another enabled account remaining and checked that neither removal nor reset wrote
   anything (`src/main/mcp/orchestrator-tools-rpc-settings.spec.ts:251-287`). This is automated coverage only.

The six focused suites passed on the Windows PC. Both project type checks passed. The separate TypeScript 6
`npx tsc --noEmit` check reported TS2488 at `src/renderer/app/shared/tips/working-tip.service.ts:97` on unchanged
code. It passed with `--lib ES2022,DOM,DOM.Iterable`. No settings defect reproduced. The test copy stopped and
its newly created profile was removed after checking ownership and confirming the port was free.
