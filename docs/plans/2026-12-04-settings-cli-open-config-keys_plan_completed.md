# Let the settings command change the account, Plan Queue and Linear settings (James's request)

## Status

On main: yes (this landing commit)
Implemented 4 December 2026, awaiting the independent check. No spec; this plan is its own spec.

- **Done:** Step 1 and Step 2. The 13 keys left the operator-only set (21 stay); the command writes the team rules and
  folder links only through the page's checks; both CLI documents, the dated comment and the Settings descriptions match
  the code. Tests and the three mutation checks pass. `npm run checks` passed.
- **Deferred:** a rebuilt-app check, in `2026-12-04-settings-cli-open-config-keys_plan_livetest.md`.
- **Decisions:** the command's checked save lives in `plan-queue-checked-saves.ts`, outside `src/main/mcp/` (a guard keeps
  that folder from naming Linear); the account store's listeners are told when the command writes the account keys.
- **Pointers:** evidence is in `2026-12-04-settings-cli-open-config-keys_plan_history_c5603ed20578b806fe9ea96d298f5ab23ad0a64a73cc56f965fa24122fdf07e6_completed.md`, beside this file.

## Why

On 4 December 2026, while setting up the "Spare time" feature (plan `2026-12-03-spare-weekly-usage_plan_completed.md`),
James said: "Any settings, you should be able to change via the CLI please." Setting it up needs four settings that
`$AIO_MCP settings set` refuses with "Setting is operator-only and cannot be changed by agents": the per-account
"Use what's left before the weekly reset" switch (`useSpareUsage`, a field of `providerAccountProfiles`), and the
three Plan Queue Linear settings (`planQueueLinearConnection`, `planQueueLinearTeams`, `planQueueLinearFolderLinks`).

This follows the same pattern as `2026-12-02-agent-power-switches-cli_plan_completed.md`,
`browserPreApproveAgentFolderLogins` (18 November) and the vault keys (29 August): a key leaves
`PRIVILEGED_CLI_OPERATOR_ONLY_KEYS` in `src/main/core/config/settings-privileged-keys.ts`, stays closed to the safe
`set_setting` / `reset_setting` MCP tools, and every write is logged as `privileged_set` / `privileged_reset`.

## Keys

**Open to the settings command (13):** these are configuration with no reason beyond "James decides", and James has
asked to decide through the command.

- Accounts: `providerAccountProfiles`, `providerAccountPools`.
- Plan Queue: `planQueueRouting`, `planQueueAccountRules`, `planQueueFolderChecklists`.
- Plan Queue Linear: `planQueueLinearConnection`, `planQueueLinearTeams`, `planQueueLinearFolderLinks`.
- Others: `codexBackupKeepThree`, `contextEvidenceModeByProvider`, `localAiGuardDefaultFallbackPolicy`,
  `localAiGuardDailyFallbackBudgetUsd`, `localAiGuardConfirmAboveInputTokens`.

**Stay operator-only (21), unchanged:** the six Computer Use keys (control of this Mac's desktop), the five Microsoft
Graph keys (sign-in and which calendars and changes go out without asking), `workspaceSecretsEnabled` and
`workspaceSecretsAllowAgentRequests` (secrets), `browserSecretObservationProtectionEnabled` (credential fills),
`browserLocalComputerEnabled` (this Mac's own Chrome, which James's browser rule keeps agents off),
`allowPrCreation` (publishing outside), `providersExcludedFromAutomation`, `copilotAccountProfiles` and
`copilotAccountRoutingRules` (the work-only Copilot licence), `keepSessionsGoing` (an agent approving its own work)
and `providerSignalFenceEnabled` (could stop other sessions).

## Required behaviour

1. The 13 keys above are writable through `$AIO_MCP settings set` / `reset` (`cliWritable: true` in
   `settings list --json`), and every such write is logged as `privileged_set` / `privileged_reset`.
2. They stay closed to the safe `set_setting` / `reset_setting` MCP tools (their policy tier is unchanged), and none of
   them can be put on a proposal card if they are not already allowed there today.
3. Each write is still validated against the key's existing schema. `providerAccountProfiles` is the whole account
   list: a write that would drop or change an account's sign-in details fails no worse than today's Settings page
   write does, and the reference says to `get` the list, change only what is needed and write it back.
4. **`planQueueLinearTeams` and `planQueueLinearFolderLinks` keep their checks.** Today only their own checked channels
   may write them (`CHECKED_CHANNEL_ONLY_SETTING_KEYS`, `settings-control-policy.ts:595`), because each team status must
   exist in Linear and each linked folder must be a real Git project. A write through the settings command must make
   the same checks, through the same services the Plan Queue page uses (read the page's IPC handlers and
   `src/main/plan-queue/linear/linear-team-rules.ts` / the folder-link service), and refuse with their plain reason when
   a check fails. Do not write these two keys around those checks.
5. `planQueueLinearConnection` records the Linear user James confirmed. A write through the command is allowed (James
   asked), and the history file says that the confirmation is then the command's word, not a click on the page.
6. A dated comment in `settings-privileged-keys.ts`, in the style of the existing ones, records that James asked for
   this on 4 December 2026 and lists the keys that stay and why in one line each.
7. `docs/llm/AIO_MCP_CLI_REFERENCE.md` and `docs/AIO_MCP_CLI.md` stay accurate: the operator-only count goes from 34 to
   21, the list matches, the paragraphs that call the Plan Queue, account and Linear settings operator-only are
   rewritten (not appended to), and a short "Setting up Spare time from the command" note gives the exact commands for
   switching `useSpareUsage` on for one account and for adding a Linear team as one of James's own.
8. Settings-screen descriptions that say "only you can change this" for an opened key no longer say so.

## Step 1. Open the keys, keep the checks (M)

- Read `settings-privileged-keys.ts`, `settings-control-policy.ts`, `settings-plan-queue-policy.ts`, the privileged
  CLI's set/reset path (find it from `assertPrivilegedSettingsCliWritable`), the specs that pin the operator-only set
  (`settings-control-policy.*.spec.ts`, in particular `keys.spec.ts`, `browser-credentials.spec.ts`,
  `automation-provider-exclusions.spec.ts`), the Plan Queue Linear team and folder-link services and their IPC
  handlers, and `2026-12-02-agent-power-switches-cli_plan_completed.md` for how the last widening was done and tested.
- Remove the 13 keys from `PRIVILEGED_CLI_OPERATOR_ONLY_KEYS`. Leave the other 21.
- Route the command's writes of `planQueueLinearTeams` and `planQueueLinearFolderLinks` through their checks
  (behaviour 4). Keep `CHECKED_CHANNEL_ONLY_SETTING_KEYS` refusing the renderer's general write as today.
- Update the specs that pin the set: they now prove the 13 are CLI-writable and still closed to `set_setting`, and that
  the 21 are still refused.

**Tests**

- Each of the 13: `assertPrivilegedSettingsCliWritable` passes; the safe tool still refuses it.
- Each of the 21: still refused by the command.
- A command write of `useSpareUsage: true` on one account in `providerAccountProfiles` round-trips and the other
  accounts are unchanged.
- A command write of `planQueueLinearTeams` with a status that does not exist in Linear is refused with the check's
  reason and nothing is stored; a valid one is stored. The same for a folder link to a folder that is not a Git project.
- The write is logged as `privileged_set`.

**Mutation checks:** put one of the 13 back in the set (its "writable" test fails); remove one of the 21 (its "still
refused" test fails); write `planQueueLinearTeams` without the check (the "refused" test fails). Record them in the
history file.

Done when:

- [x] The keys are opened, the checks kept, and the tests and mutation checks above pass and are recorded.

## Step 2. Documents (S)

- Behaviours 6 to 8.
- Run `npm run generate:architecture` if the inventory changes.

Done when:

- [x] Both CLI documents, the comment and the Settings descriptions match the code.

## Rules for this job

- Read every file you change whole, with its callers and tests, before editing. Run the area's tests once first.
- Do not commit, push, create branches or worktrees, or install packages. Do not open a browser or desktop app.
- Do not change any setting on this machine, and do not call Linear.
- Keep evidence out of this plan; write it in the history file in the root checkout.

## Acceptance criteria

1. The 13 keys are writable through the settings command, logged, and still closed to the safe tools.
2. The 21 keys are still refused by the command.
3. Team and folder-link writes through the command make the same checks as the Plan Queue page and refuse when they fail.
4. The CLI documents give the right count and list, and show how to switch on "Use what's left before the weekly
   reset" for one account and add a Linear team from the command.
5. `npm run checks` and `npm run test:quiet` pass.

## Verification

Targeted specs with `npm run test:quiet -- <file>`, then `npm run checks` and `npm run test:quiet`.

## Checklist

- [x] Step 1: open the keys, keep the checks
- [x] Step 2: documents
