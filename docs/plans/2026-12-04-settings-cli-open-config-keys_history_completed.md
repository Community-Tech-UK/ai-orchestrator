# History: settings command opens 13 keys (plan 2026-12-04-settings-cli-open-config-keys)

Round 1, 4 December 2026, queue worker. Worktree `queue/2026-12-04-settings-cli-open-c-726bd2`.

## Baseline

Before editing, the area's specs (settings policy, settings tools, settings CLI, RPC settings, Linear folder, handlers)
ran green: 44 files, 596 tests.

## What was built

- `settings-privileged-keys.ts`: the 13 keys left `PRIVILEGED_CLI_OPERATOR_ONLY_KEYS`; 21 stay. A dated 4 December 2026
  comment records James's request and the one-line reason for each key that stays.
- `settings-control-policy.ts`: `isCheckedChannelOnlySettingKey` exported. `CHECKED_CHANNEL_ONLY_SETTING_KEYS` still makes
  the renderer's general write refuse the two Linear lists.
- `orchestrator-settings-tools.ts`: `privilegedSetCheckedSetting` writes `planQueueLinearTeams` and
  `planQueueLinearFolderLinks` only through their checked services, refuses with the check's reasons (`Row N: ...`),
  stores and announces nothing on a refusal, logs `privileged_set` on success. The RPC server sends those two keys to it.
  Reset is unchanged: both defaults are `[]`, which the checks would also accept (pinned by a test).
- `plan-queue-checked-saves.ts` (new, outside `src/main/mcp/` so the mcp folder never names Linear): one place for the
  checked saves and for the Linear read wrapper. The page's handlers use the same `readLinearNotingFailure`.
  `linear-not-agent-reachable.spec.ts` lists the file on purpose, with the reason.
- `provider-account-store.ts`: `notifyProviderAccountsChanged` pulled out of `persist`; the app's settings-change hook
  (`orchestrator-tools-step.ts`) calls it when the command writes `providerAccountProfiles` or `providerAccountPools`, so
  the routing cache, quota probes and sign-in repair react as they do after the Settings page's writes.
- `settings-cli.ts`: `set` waits up to 2 minutes (a checked save makes outside calls, each allowed 30 s); help text says
  the two lists are saved only after the page's checks.
- Documents: both CLI documents (21 anchors, the 13 opened, Linear and checklist paragraphs rewritten, new "Setting up
  Spare time from the command" note); `docs/architecture.md`; comments in the store, lease service, folder-checklists
  and `plan-queue-settings.types.ts`; Settings descriptions (Accounts tab intro, Plan Queue Linear section intro, the
  "propose changes" setting, which named an account profile). Mismatch found and fixed: both docs named
  `settings-control-policy.ts` as the authoritative list; it is `settings-privileged-keys.ts`.

## Linear confirmation (behaviour 5)

`planQueueLinearConnection` is now writable through the command. The connection records the Linear user James
confirmed. A write through the command is the session's word, not his click on the page. The reference says to write it
only when James has given the connector and the user.

## Tests

New: `settings-control-policy.cli-open-config-keys.spec.ts` (each of the 13 writable by the command and closed to the safe
tool with its schema still applied; each of the 21 refused; the two lists exactly equal; the two defaults are `[]`),
`plan-queue-checked-saves.spec.ts` (the command's real checked saves against a fake Linear connector and a pretend disk:
valid team stored; status from another team refused with the check's reason; unknown team refused; malformed row and a
non-list refused; a Linear read failure is noted on the connection; folder link valid stored, non-Git and missing folder
refused; nothing stored on any refusal). Extended: `orchestrator-settings-tools.spec.ts` (13 reported CLI-writable, count
34 to 21, `useSpareUsage: true` on one account round-trips with the others unchanged and a malformed list is refused,
folder checklists, Linear connection, the checked write), the RPC settings spec (dispatch to the checked write), the
proposal spec (the 13 are no longer proposals; test key moved to `providersExcludedFromAutomation`), the step spec
(account listeners told for the two keys only). Updated: keys, context-evidence, settings-defaults, browser-credentials
and settings-cli specs.

## Mutation checks (each run on the narrow spec, then restored)

1. `planQueueRouting` put back in the operator-only set: `...cli-open-config-keys.spec.ts` failed 2 of 63
   ("planQueueRouting can be changed through the privileged settings command" and "exactly these 21").
2. `keepSessionsGoing` removed from the set: failed 4 of 108 (its "refused with the operator-only message", "exactly these
   21", "reports operator-only anchors as not CLI-writable", and the anchor-count test).
3. Team save made to skip the Linear check (`confirmEntry` bypassed in `linear-team-rules.ts`): `plan-queue-checked-saves
   .spec.ts` failed 2 of 7 (the "status not one of the team's statuses" and "team Linear does not list" refusals).
   Files restored byte for byte afterwards (diff against the backups showed no difference).

## Gates

- `npm run checks`: typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer all
  passed (twice: after the main work and after the last spec edit).
- Targeted run: `src/main/core/config`, `src/main/mcp`, `src/main/plan-queue`, `src/main/ipc/handlers`,
  `src/main/providers/account-pool`, `src/main/app`, `src/shared/types`, `src/main/context-evidence`,
  `src/main/mobile-gateway`, renderer settings and plan-queue features: 723 files, 11698 tests passed. The step spec ran
  once more after adding its test (1547 passed). The full suite is the verifier's.
- `npm run generate:architecture` was run; the inventory did not change.

## Not done in this round (and why)

- A rebuilt-app check of the command and of the Accounts tab: deferred to
  `2026-12-04-settings-cli-open-config-keys_plan_livetest.md` (the worker may not open an app, change a setting or call
  Linear).
- No real Linear call was made; the check's behaviour is proved against a fake connector with the real services.

## Notes for the verifier

- The Accounts tab reads the list on open and on Refresh; it does not update on a settings broadcast. A command write
  shows there after Refresh. Not changed here (outside this plan).
- The 2-minute wait for `set` applies to every `set`, not only the two checked keys; it only matters when a call is slow.

## Round 2, 4 December 2026: fresh-gate fixes (coordinator session)

The fresh gate on 72ef515c2 failed on one medium finding and four small ones. Fixed:

1. Whole-list writes of `providerAccountProfiles` / `providerAccountPools` now apply the Accounts page's rules
   (`provider-account-list-rules.ts`, called from `privilegedSetSetting` and `privilegedResetSetting`): one enabled
   account per provider stays enabled, no newly enabled second account before ownership is confirmed, no invented or
   altered one-year token record (only its switch), no change to `acknowledgedOwnershipAt`, no removal of an account a
   live session uses. The in-use lookup moved out of the IPC handler into the same module and is passed to the RPC
   server from the startup step; without it an account write is refused. Both CLI docs now name the rules.
2. `settings-plan-queue-policy.ts` comment names `planQueueQuestionsDestination` as the open key.
3. `settings-review.types.ts` comment no longer says operator-only.
4. The livetest doc links the completed plan.
5. The 2-minute CLI wait applies only to a `set` of the two checked keys; the key list moved to
   `settings-privileged-keys.ts` so the CLI does not load the settings policy.

Evidence: `npm run checks` all 7 passed (Windows PC); `npm run test:quiet` 4153 files, 54906 tests passed. Removing the
guard call from `privilegedSetSetting` fails the 3 new command tests.

Second fresh gate (same day) failed on one gap: before ownership was confirmed, a write could swap which account was on,
or replace it with a new one. The ownership rule now refuses turning on any account while another is or was on (and two
at once in an empty pool), matching the page's one-step-at-a-time path. Also: the rules file's header names the five
rules instead of claiming the page's full behaviour, the CLI picks the long wait from the key even after `--json`, and
the store's header mentions the rules.

Third fresh gate (same day) confirmed the rules match the store with no false refusals or bypass, and asked for a test of
the RPC server handing the in-use lookup to the settings command (added to `orchestrator-tools-rpc-settings.spec.ts`;
removing the line fails it) and tighter doc wording (ownership can't be confirmed or withdrawn; a token record can't be
written or removed). Live check 3 added to the livetest doc.
