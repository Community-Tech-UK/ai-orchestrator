# Plan Queue programme: the Linear connection and folder links (steps 7.1 and 7.2) - implementation plan

## Status

On main: yes (30124e42a9fd3dcbc5ca9516fe4696bc5c6bb0e3). Closed 16 November 2026.

- **Done:** all seven steps are built and on main. Each landed after its own independent check passed, in one Plan Queue run (7 landed, none set aside). The 197 Linear tests pass on main.
- **As built:** the Linear section of the Plan Queue page holds the connection, folder-link and team-rule panels. `LinearTeamRuleService` saves team rules only after a live check of every status and checks each saved team; `isLinearTeamReady(teamId)` (`linear-team-rules-singleton.ts`) is the function 7.3 calls.
- **Decisions:** "restricted" counts as private with "private"; an unknown or missing visibility is "cannot be checked" (own team not ready); team checks have their own channel beside the connection check; the general settings write refuses `planQueueLinearTeams`.
- **Not verified:** the eleven live checks in [2026-11-15-pq-e1-linear-connection_livetest.md](2026-11-15-pq-e1-linear-connection_livetest.md). They need James's Linear sign-in and a rebuilt app.
- **Pointers:** round evidence and mutation checks are in `2026-11-15-pq-e1-linear-connection_history_completed.md`.

One slice of the programme plan
[2026-11-03-plan-queue-autonomy-and-linear_plan.md](2026-11-03-plan-queue-autonomy-and-linear_plan.md): steps 7.1
and 7.2 of Phase 7. James lifted the hold on the Linear phases on 15 November 2026.

## In plain English

Harness is going to take work from Linear tickets as well as from plan files. Before it can, it needs three things,
and this plan builds only those:

1. **A way to talk to Linear.** You have already signed Harness in to Linear on the Connectors page. Today only the
   AI sessions use that sign-in. This plan lets the Plan Queue itself use it, so the queue can read teams, projects
   and tickets without a second sign-in and without storing anything new.
2. **Proof of who it is talking as.** Harness asks Linear "who am I?", shows you the answer, and you click to confirm
   it is you. If the sign-in later expires, is taken away, or turns out to be a different person, Linear work stops
   with one plain message. Work from plan files carries on as normal.
3. **A map from Linear to your folders.** You say which Linear project belongs to which project folder, which
   Linear status means "started", "handed back" and "landed" in each team, and which AI providers may see each
   team's ticket text. Only you can change these, on the Plan Queue page. No AI session can.

Nothing in this plan reads a ticket into an AI session, starts a Linear run, or writes to a client's tickets. Those
are later plans. After this one lands you will see a new Linear part on the Plan Queue page and nothing else changes.

## Goal

Build programme steps 7.1 and 7.2 so that a fresh checker can judge them against the acceptance criteria below, and
so that the next phase plan (7.3, discovery and the Start preview) can call Linear through one tested function.

## Read first

- `AGENTS.md`, `docs/architecture.md`, `docs/testing.md`, `docs/screen-and-wording-guide.md`,
  `docs/prompt-engineering-house-style.md` and `docs/decisions/rejected/` (a public address on the Mac and a shadow
  task ledger are both rejected: `privacy-and-architecture.md:17-21`, `ui-and-product-scope.md:42-56`).
- The programme plan, sections: Status, Decisions (3, 4 and 5), Design → "Linear source" → "Connection
  (Decision 3)", "Client", "Settings that decide authority", "Which providers may see client ticket text" and
  "Folder links", and Phases → Phase 7 steps 7.0 to 7.2.
- The programme plan marks itself `Queue: not an item`: **do not edit it.** Record what you build in this plan's
  Status block and in the history file.
- The programme's line numbers are from 3 November. The ones this plan cites were re-read on 15 November 2026.
  Re-check each before relying on it.

## Current state and cautions

**What exists today (read 15 November 2026)**

- The connector sign-in, encrypted storage and refresh live in `src/main/mcp/connector-auth-service.ts`: `signIn`
  (`:71-159`), `getAccessToken` (`:160-179`), `refresh` (`:180-216`). A failed refresh raises one notice and then
  refuses every later call until James signs in again (`:164`, `:235-241`, the notice text at `:298-305`).
- That memory of a failure is held only while the app runs (`notices`, `:40`). After a restart `status()` says
  "signed in" until a call fails (`:43-56`). So the queue cannot trust `status()`; it has to make a real call.
- `connectRemoteConnector` (`src/main/mcp/connector-remote-client.ts:29-69`) is the one place a token is attached.
  It refuses any request to another origin (`:34-37`), refuses a changed address (`:39-41`), does not follow
  redirects (`:45`) and retries once after a 401 with a forced refresh (`:47-51`).
- The main process only lists a connector's tools today (`connector-health.ts:23-33`, used by Test at
  `connector-auth-service.ts:217-229` and `mcp-handlers.ts:724`). Tool calls happen in each session's bridge
  (`connector-forwarder.ts:38-76`), which is given the address and token over the session socket only after a
  per-session grant check (`connector-rpc.ts:129`, `:152-164`; `connector-access.ts:4-10`).
- Connector records can be written from three places, all needing James: the Connectors page
  (`mcp-handlers.ts:640`), the older add-server channel (`mcp-handlers.ts:236`) and the Microsoft 365 add, which an
  agent may ask for but James approves (`orchestrator-tools-rpc-microsoft365.ts:54-71`,
  `microsoft365-connector-add.ts:38`).
- The work-source layer has one source, markdown. `PlanQueueSourceKindSchema` is `['markdown']`
  (`packages/contracts/src/schemas/plan-queue.schemas.ts:21`) and `workSourceForRun` always returns markdown
  (`src/main/plan-queue/plan-queue-work-sources.ts:18-20`). **There is no Linear run yet.** 7.3 adds it.
- A run's hold text belongs to the run breaker. `canStart` treats any hold text as its own and starts trial jobs on
  a timer (`plan-queue-run-breaker.ts:65-76`), and Resume clears it (`plan-queue-run-control.ts:46`). The Linear
  pause therefore must not use `setRunHold` (`plan-queue-host.ts:73`, `plan-queue-coordinator.ts:360-363`).
- Operator-only settings are the set `PRIVILEGED_CLI_OPERATOR_ONLY_KEYS`
  (`src/main/core/config/settings-control-policy.ts:57`), enforced at `:722-730`. A setting also needs
  `readOnly(false, Schema)` (as at `:530`) to close the safe `set_setting` tool. The docs and one test quote the
  count, which is 29 today (`src/main/mcp/orchestrator-settings-tools.spec.ts:538-575`, `docs/AIO_MCP_CLI.md:284`,
  `docs/llm/AIO_MCP_CLI_REFERENCE.md:213`).
- The Plan Queue page's Setup tab holds four sections (`plan-queue-page.component.html:153-196`); the page spec
  lists their headings (`plan-queue-page.component.spec.ts:378`). The folder-list panel is the pattern to copy for
  a draft-then-save editor (`components/plan-queue-folder-list-panel.component.ts:33-132`).
- James's real Harness already has a signed-in connector called `linear` that reaches Linear: on 12 November its
  `whoami` returned the Communitytech workspace (`2026-10-26-plugins-cleanup-and-global-connectors_livetest.md:168`).

**Cautions**

- **This plan runs as one job per step.** It has more than 20 unticked items, so a bulk start splits it by its
  `## Step N` headings (`plan-queue-markdown-source.ts:23-36`, `:54`; `plan-queue-plan-extract.ts:99-113`). Each
  step waits for the one before it to land. So every step must pass every gate on its own and leave the app
  working. Where a step adds code whose caller arrives in a later step, the step says so; that is expected and is
  not a reason to fail it.
- **Files at their size limits get no new lines:** `plan-queue-coordinator.ts` (863, at its ceiling),
  `plan-queue-item-flow.ts` (921), `plan-queue-store.ts` (697 of 700), `plan-queue.schemas.ts` (705 of 719),
  `settings.types.ts` (886 of 891), `settings-control-policy.ts` (908). Put new logic in new modules. Where a
  one-line entry is unavoidable, raise the ceiling in `scripts/check-ts-max-loc.ts` with a reason, as Phase 6 did.
- **Facts about Linear to build against (15 November 2026).** Team COM is public client work with the statuses
  Backlog, Todo, In Progress, In Review, Done, Canceled and Duplicate. James's private team is "James" (key JAM)
  with a private sub-team "orchestrat0r" (key ORC); both also have "Ready for QA/Test", of the started kind. There
  is one workspace label, "Harness". The workspace admins are James, Jim Taylor and Raf. Linear's connector
  addresses are `https://mcp.linear.app/mcp` (read and write), `https://mcp.linear.app/mcp/readonly` (read only)
  and `https://mcp.linear.app/sse` (old, still served), from Linear's connector documentation.
- **Nothing in this plan writes to Linear from Harness's own code.** Every call this plan builds is a read. The
  write path is 7.6, behind its outbox.
- **Text from Linear is data.** Team, project, status and person names are shown as plain text, capped in length,
  and never placed in a prompt. No model prompt is added or changed by this plan.
- **Live proofs go in a scratch project in ORC, never in COM.**

## Step 1. The three operator-only settings (S)

Add the settings and their rules, with no screen yet. Steps 3, 6 and 7 add the code that reads and writes them.

**Build**

- A new schema file `packages/contracts/src/schemas/plan-queue-linear.schemas.ts`, re-exported from
  `plan-queue.schemas.ts` as `plan-queue-folders.schemas.ts` is, so no new import path is needed.
- `planQueueLinearConnection`: `null`, or one record holding the Harness connector's id, James's Linear user id,
  his name as Linear gave it, the workspace name and the time he confirmed. One record, so the user id can never be
  saved against a different connector than the one it was read from.
- `planQueueLinearFolderLinks`: a list. Each entry is a folder (full path), an optional private project and a list
  of client projects. A project is its Linear id plus the name, team id and team key shown when it was saved.
  Rules in the schema: a full path (reuse `isAbsoluteChecklistFolder`); each folder once, compared with
  `normalizeChecklistFolder` (`plan-queue-folders.schemas.ts:32-65`); **each project id once across the whole
  list**; at least one project per entry; at most 100 entries.
- `planQueueLinearTeams`: a list, one entry per team: team id, key and name; whether it is James's own team or a
  client team; the status Harness sets when work starts, when it hands a ticket back, and when the code lands, plus
  the done status for James's own teams; and the providers allowed to see that team's ticket text. Each status is
  its id, name and kind as Linear gave them. Rules in the schema: each team once; the started and landed statuses
  are of the started kind (a landed ticket never counts as done, Decision 5); the hand-back status is of the
  unstarted kind; **a client team has no done status**; an empty provider list is valid and means no provider.
- Wire each key the way `planQueueFolderChecklists` is wired: `settings.types.ts`, `settings-defaults.ts`,
  `settings-metadata-review-network.ts` (hidden), `settings-surfacing.ts` (`bespoke`), and in
  `settings-control-policy.ts` both `readOnly(false, Schema)` and `PRIVILEGED_CLI_OPERATOR_ONLY_KEYS`, each with a
  one-line reason. Update the count from 29 to 32 in the test and both documents named above, and add a short
  paragraph for the three keys to both documents.
- The schemas check shape only. Whether a status or project still exists in Linear is checked live in Steps 6 and
  7 and reported as a problem on its row, so an out-of-date entry can still be opened and corrected. (One bad saved
  entry must never block every later save.)

**Tests:** each schema rule above, accepted and refused; `set_setting` and `$AIO_MCP settings set` both refuse each
of the three keys before reading the value, following the existing test at
`orchestrator-settings-tools.spec.ts:586-619`.

**Mutation checks:** take each key out of `PRIVILEGED_CLI_OPERATOR_ONLY_KEYS` in turn; remove the
one-folder-per-project rule; allow a done status on a client team. A named test fails each time.

Done when:

- [x] The three settings exist with defaults, schemas and metadata, and the count reads 32 in the test and both documents.
- [x] The safe settings tool and the privileged CLI both refuse all three, proved by tests.
- [x] The schema rules are tested, and the three mutation checks are recorded in the history file.

## Step 2. Recognise Linear's connector and call its tools from the main process (M)

One function the rest of Phase 7 uses to call a Linear connector tool. Nothing calls it until Step 3.

**Build** (new folder `src/main/plan-queue/linear/`)

- **Which connector is Linear's, by address and never by name.** A pure function over a connector record
  (`src/shared/types/mcp-orchestrator.types.ts:5-25`): the address parses as a URL, the scheme is `https:`, the
  host is exactly `mcp.linear.app`, there is no user name, password or port, and the path is `/mcp` or `/sse`. The
  record is remote (not `stdio`, not Microsoft 365), turned on, and uses browser sign-in or a key. The read-only
  address `/mcp/readonly` is recognised and refused with a plain reason, because later phases must write.
- **The call.** `callLinearTool(tool, args, resultSchema)`:
  1. reads the saved connection (Step 1) and the connector record, live, on every call;
  2. refuses unless the record still passes the address check. This is what keeps the token on Linear's own
     address even if someone later edits the connector to point elsewhere;
  3. connects with `connectRemoteConnector`, unchanged, passing `getAccessToken` exactly as
     `connector-health.ts:23-28` does. No token is read, copied, logged or stored by the new code;
  4. calls the tool with a 30-second limit, closes the connection in `finally`;
  5. treats a tool error (`isError`) as a failure, reads the result's structured content or its JSON text, and
     checks it with the given Zod schema. A result that fails the schema is an error with the field path, never an
     empty answer.
- **A closed list of tools.** `tool` is a TypeScript union of the tools Harness uses, not a string. This plan needs
  only reads: who am I, list teams, list a team's statuses, list labels, list projects, and list a team's members
  if the connector has such a tool. Take the exact tool and field names from the connector's own tool list (your
  session's Linear tool descriptions if it has them, read-only; otherwise the names recorded in the programme's
  "Linear facts") and say in the history file which source you used.
- **Paging by cursor.** One helper reads every page of a list tool: it passes the cursor the last page returned,
  stops when there is none, and fails with a plain error if the cursor does not change or after 40 pages. It never
  returns a partial list as if it were whole.
- **Typed failures** the caller can tell apart: not set up; the connector is gone, off or no longer Linear's; needs
  sign-in; Linear cannot be reached or is limiting requests (with the wait Linear asked for, when it says); and
  an unexpected result. Decide "needs sign-in" by asking `ConnectorAuthService.status(id)` after a failed call
  (`connector-auth-service.ts:43-56`), not by matching message text.
- **Logging:** the tool name, how long it took and the outcome. Never arguments, results or headers. Error text
  from the connector is cut to 500 characters and passed through `src/main/security/secret-redaction.ts` first.
- **No agent can reach it.** Add no MCP tool, no `aio-mcp` command and no session RPC method that calls it.
- **Result schemas** in their own file. Objects are not strict (Linear may add fields) but every field Harness
  reads is required and typed, and every name is capped at 200 characters.

**Tests against a fake connector.** Add a test helper that starts a real MCP server on `127.0.0.1`, as
`connector-forwarder.spec.ts:52-73` does, with scripted tools. The address check is passed in, so tests can accept
the fake's address while a separate unit test covers the real rule. Cover:

- the address rule: accepted forms, and refusals for `http:`, another host, a look-alike host
  (`mcp.linear.app.example.test`), a user name in the address, a port, another path, the read-only path, a local
  program, a Microsoft 365 record and a connector that is turned off;
- the token goes only to the connector's address: a fake that redirects to a second local server, which must
  receive no request at all;
- a connector whose address was changed after it was chosen is refused before any request is made;
- a good result, a tool error, a result of the wrong shape, text that is not JSON, and a call that never answers;
- paging: three pages joined in order, a cursor that repeats, and more than 40 pages;
- a 401 that a refresh fixes, and a 401 that it does not (needs sign-in, and exactly one notice);
- nothing secret in the log lines.

**Mutation checks:** remove the address check in the call; remove the Zod check; remove the page limit; remove
the repeated-cursor check; treat a tool error as success. A named test fails each time.

Done when:

- [x] The address rule, the call, the paging helper, the typed failures and the result schemas exist with tests.
- [x] The fake-connector helper exists and the token-stays-on-its-address test passes.
- [x] No agent-reachable route calls the function (state how you checked).
- [x] The five mutation checks are recorded in the history file.

## Step 3. Who the connector signs in as, and whether the connection is usable (M)

**Build**

- **A connection service** in the main process (lazy singleton with `_resetForTesting`, as AGENTS.md describes),
  holding one of these states in memory: not set up; checking; ready; needs sign-in; signed in as someone else; the
  connector changed (gone, off, or no longer Linear's); Linear cannot be reached. Nothing new is stored: the state
  is worked out from the saved setting and a real call.
- **Checking.** One check calls "who am I" and compares the user id with the saved one. It runs when the page asks,
  when a start check (Step 4) finds the last result older than five minutes, and straight after any call fails.
  "Cannot be reached" retries by itself after 1, 2 and then every 5 minutes. After a restart the state is
  "checking" until the first check finishes, and "checking" counts as not usable.
- **Choosing and confirming.** Three operations for the page, on new Plan Queue channels
  (`packages/contracts/src/channels/plan-queue.channels.ts`, `src/preload/domains/plan-queue.preload.ts`, a new
  handler file registered beside `registerPlanQueueHandlers` at `src/main/ipc/ipc-main-handler.ts:587`, payload
  schemas in the contracts package; run `npm run generate:ipc` and `npm run generate:architecture`):
  1. *List* the Harness connectors that are Linear's, with the current state.
  2. *Identify:* for a chosen connector, call "who am I" and return the id, name, email and workspace to show
     James. Nothing is saved.
  3. *Confirm:* given the connector and the user id James was shown, call "who am I" again and save
     `planQueueLinearConnection` only if the id is still the same. Otherwise refuse and say the sign-in changed.
  Also *Forget*, which clears the setting. Each save goes through the settings manager and announces the change as
  `settings-handlers.ts:105-110` does, so the page updates.
- **One plain notice.** A sign-in failure already raises the connector's own notice
  (`connector-auth-service.ts:235-241`); add no second one. "Signed in as someone else" and "the connector changed"
  raise one notice each time the state is entered, and only while a run is being held by it (Step 4). "Cannot be
  reached" shows on the page and in the held run's reason only.
- **The reason sentence** for each not-usable state, in fixed words written by Harness plus the connector's name.
  Sessions can read a run's reason, so nothing Linear returned may appear in it. Export it as the one function
  Step 4's check and 7.3's Linear source will use.

**Tests (fake connector)**

- Each state is reached from the right cause, and each has its sentence.
- Confirm saves only what "who am I" returned on the second call; a sign-in that changed between Identify and
  Confirm saves nothing.
- A different user after sign-in gives "signed in as someone else", not "ready".
- **Crash windows:** a restart with nothing saved gives "not set up". A restart with a saved connection and a
  signed-out connector reports not usable before the first check and after it. A Confirm interrupted before the
  save leaves nothing saved.
- **Two at once:** two checks started together make one "who am I" call and share the result. A check that started
  before a new Confirm or Forget does not overwrite the newer state (follow the version check at
  `connector-auth-service.ts:268-279`).
- Exactly one notice for one sign-in failure across several failed calls.

**Mutation checks:** remove the second "who am I" in Confirm; remove the user-id comparison; remove the
stale-result check; make "checking" count as usable. A named test fails each time.

Done when:

- [x] The service, its states, the check, Identify, Confirm and Forget exist and are reachable over the new channels.
- [x] The crash-window and two-at-once tests pass.
- [x] One sign-in failure raises one notice, proved by a test.
- [x] The four mutation checks are recorded in the history file.

## Step 4. Linear work pauses when the connection is not usable (S)

No Linear run exists until 7.3, so this step builds the check and proves it with a stand-in source. Say so in the
history file. The real pause of a real Linear run is checked live by the phase that adds Linear runs.

**Build**

- Add one method to `QueueWorkSource` (`src/main/plan-queue/plan-queue-work-source.ts:52-112`): why this run may
  not start new work now, or null. Markdown returns null. The pump is its caller, which is the file's own rule for
  adding a method (`:11`).
- In `pumpPlanQueue`, ask it in the three places the breaker is asked: before a check starts
  (`plan-queue-pump.ts:65`, reporting the existing `run-on-hold` wait), before triage starts (`:116`) and before a
  worker starts (`:132`). A held run starts nothing new. Work already running is not stopped. The run's own
  `holdReason` and the breaker are not touched.
- Show the reason where a hold shows today: where run data is built for the page
  (`plan-queue-messages.ts:78`), use the run's own hold text, or else the source's reason. Check the other readers
  of that data (the MCP status tool and the phone) show it too. Resume on such a run changes nothing; the reason
  says what to do instead (`plan-queue-run-controls.component.html:3-14`).

**Tests**

- A run whose source reports a reason starts no worker, no check and no triage, while a markdown run in the same
  pass starts its work.
- Work already running in the held run carries on to its end.
- When the reason clears, the next pass starts the waiting work.
- **Two runs at once:** two held runs and one markdown run in the same folder; only the markdown run starts work.
- **Crash window:** the app restarts while a run is held; the first pass after restart starts nothing in it, because
  the connection is "checking" (Step 3).
- The breaker neither starts trial jobs for, nor clears, a hold that is the source's.

**Mutation checks:** remove the check at each of the three places in turn. A named test fails each time.

Done when:

- [x] The source method exists, markdown returns null, and the pump asks it in all three places.
- [x] The reason shows on the run where a hold shows today.
- [x] The tests above pass, and the three mutation checks are recorded in the history file.

## Step 5. The Linear connection on the Plan Queue page (M)

**Build**

- A new section, "Linear", after the existing Setup sections (`plan-queue-page.component.html:153-196`), holding
  this step's panel and later the panels from Steps 6 and 7. Update the heading list in the page spec (`:378`).
- A connection panel (standalone, OnPush, signals, `inject()`), with these parts:
  - **Not set up:** the Harness connectors that are Linear's. With none, one sentence and a link to
    Settings → Connectors, where sign-in stays (the wording guide: status panels explain, a second settings page is
    not allowed, `docs/screen-and-wording-guide.md:23-29`). With one or more, choose one and press "Check who this
    signs in as".
  - **Confirming:** "This connector signs in to Linear as *name* (*email*), in *workspace*. Is this you?" with
    "Yes, use it" and "No". The names are plain text.
  - **Set up:** the connector's name, who it signs in as, and "Test connection". A healthy connection shows no
    badge. A problem shows its sentence and the one action that fixes it. "Stop using this connector" asks first
    and says that Linear work will stop.
- "Test connection" runs Step 3's check and reports the result in words. The connector's own Test on the Connectors
  page stays as it is.
- Follow the visible-error rule the folder-list panel follows (`plan-queue-folder-list-panel.component.ts:124`).

**Tests:** a component spec for each part above with a fake channel service; the page spec's headings.

Done when:

- [x] The Linear section and the connection panel exist, with specs, and `npm run build:renderer` passes.
- [x] Choosing, confirming, testing and forgetting each call the Step 3 channels and show the result.
- [x] The wording check in section 6 of the screen and wording guide is recorded in the history file.

## Step 6. Project-to-folder links (programme step 7.2) (M)

**Build**

- **Reading Linear for the editor:** a channel that returns the teams and their projects through Step 2's function,
  paged. Names only; no ticket is read.
- **Saving, in the main process.** A save channel that takes the whole list, checks it against the Step 1 schema
  and then checks each folder on disk: it exists, and it is the top folder of a git repository, compared the way
  `resolveListedWorkspace` compares them (`plan-queue-saved-folders.ts:42-48`, `plan-queue-git.ts:143`). It saves
  the whole list or nothing, and returns a plain reason per refused row. The panel never uses the general settings
  write for this key.
- **Using a link.** One reader, for 7.3 to call: given a folder, return its linked projects, after checking again
  that the folder is still a repository's top folder. A link whose folder has moved or stopped being a repository
  is reported as broken with its reason and is not used. A project that is not linked is never returned.
- **The folder list.** The programme says the links add to the Plan Queue folder list (6.4). Do it by reading, not
  copying: `plan_queue_start` accepts a `workspace` that is on the saved list or is a linked folder
  (`plan-queue-tool-operations.ts:101`). Nothing is written into `planQueueFolders`, and nothing in
  `planQueueFolders` becomes a link. Change the folder-list section's sentence to say so
  (`plan-queue-page.component.html:189-196`).
- **The panel,** in the Linear section: one row per folder with its private project and client projects, an Add
  row with folder suggestions as in the folder-list panel, pickers fed by the channel above, and Save and Reset.
  A broken link shows its reason on its row. With no usable connection the panel says so and shows the saved links
  read-only.

**Tests**

- Refused: a folder that is not there, a folder that is not a repository, a folder inside a repository (the reason
  names the top folder), the same folder twice in two spellings, one project in two folders, an entry with no
  project. Accepted: one folder with a private project and two client projects.
- A refused row saves nothing at all.
- The reader refuses a saved link whose folder was since deleted or turned into a plain folder.
- `plan_queue_start` accepts a linked folder that is not on the folder list, and still refuses a folder that is on
  neither.
- **Two at once:** two saves in a row keep the last one, each fully checked; a reader between them sees one whole
  list.
- **Crash window:** a save interrupted before the settings write leaves the old list.
- The panel spec: add, remove, a refused save keeps the edits on screen with the reasons, a broken link is shown.

**Mutation checks:** remove the repository check at save; remove the check at use; remove the one-folder-per-project
rule from the save path; make the reader return an unlinked project. A named test fails each time.

Done when:

- [x] Links are saved only through the checked channel, and the reader re-checks each link when it is used.
- [x] A linked folder is accepted by `plan_queue_start`, with nothing copied between the two settings.
- [x] The panel exists with its spec.
- [x] The tests above pass, and the four mutation checks are recorded in the history file.

## Step 7. Per-team statuses and allowed providers, and the team checks (M)

**Build**

- **The panel,** in the Linear section: one row per team that has a linked project. Each row has: James's own team
  or a client team (a new row starts as a client team, the safer choice); the status for started, handed back and
  landed; the done status, offered only for James's own teams; and tick boxes for the providers allowed to see the
  team's ticket text. Statuses come from the connector, shown with their kind.
- **What the panel offers, and James confirms:** started is "In Progress"; handed back is "Todo"; landed is "Ready
  for QA/Test" where the team has it, otherwise "In Review" (COM today, Decision 5); done is "Done" for his own
  teams. Nothing is saved until he presses Save.
- **Providers.** The list of providers comes from the queue's routing code, not a hand-written list; compare them
  through the same aliasing the routing uses (`plan-queue-routing.ts:120-123`, which will need exporting). An empty
  list means no provider. For one of James's own teams the panel ticks the providers in his saved routing as a
  starting point, and he still has to save. Beside the boxes: "Sessions on these providers will be sent this team's
  ticket text."
- **Saving, in the main process:** the Step 1 schema, then a live check that every chosen status exists in that
  team with the kind saved. All or nothing, with a reason per row.
- **Team checks,** added to Step 3's check and shown per team in the panel: the team still exists; each saved
  status still exists with the same kind; one of James's own teams is reported private by the connector; and, if
  the connector can list members, whether James is its only member. Export one function for 7.3: is this team
  ready for a Linear run, and if not, why. A team with no saved entry, or with no allowed provider, is not ready.
- If the connector does not report a team's visibility or members, do not guess: report "cannot be checked" for
  that line, treat one of James's own teams as not confirmed private, and write what you found in the history file.

**Tests (fake connector)**

- The offered defaults for a team with "Ready for QA/Test" and for one without.
- Refused at save: a done status on a client team, a landed status of the completed kind, a status from another
  team, a status that no longer exists.
- Team checks: a deleted team, a renamed status (same id, still fine), a status whose kind changed, an own team
  that is no longer private, a second member in an own team.
- A team with an empty provider list is not ready; with one provider it is.
- **Two at once:** a team check running while James saves does not report against the old entry.
- **Crash window:** a save interrupted before the settings write leaves the old list.

**Mutation checks:** allow a done status on a client team in the save path; remove the live status check; remove
the private check for own teams; make an empty provider list count as "any provider". A named test fails each time.

Done when:

- [x] The panel, the checked save and the team checks exist with tests, and the "is this team ready" function is exported.
- [x] The tests above pass, and the four mutation checks are recorded in the history file.
- [x] The deferred live checks below are moved into `2026-11-15-pq-e1-linear-connection_livetest.md` (the file Step 6 created,
      which already carries the header block AGENTS.md requires), leaving a short pointer here.
- [x] The Status block is rewritten in place, and this plan is renamed `_completed` last.

## Rules for this job

- Do only the step you were given. Other steps of this plan, and steps 7.3 onward, belong to other jobs.
- Read every file you change whole, with its callers and tests, before editing. Run the tests for the area once
  before you edit, so an old failure is not mistaken for a new one.
- Do not commit, push, create branches or worktrees, or install packages. No new package is needed: the MCP SDK is
  already used.
- Do not open a browser or a desktop app. Do not write to Linear, Jira or any outside service. If your session has
  Linear tools you may make read-only calls to learn tool and field names (who am I, teams, statuses, labels,
  projects, and tickets in ORC only), and you record field names, never ticket text.
- Never print, log or store a token. Never put secrets or realistic secret-like values in files, tests or logs; the
  fake connector uses obvious placeholders.
- Text a user can see follows `docs/screen-and-wording-guide.md`; Angular code follows
  `docs/angular-conventions.md`.
- Keep evidence out of this plan. Write it in `2026-11-15-pq-e1-linear-connection_history_completed.md`, in the root
  checkout, not inside the managed worktree. Keep one Status block here, rewritten in place.
- A check that needs a rebuilt app, James's Linear sign-in or a real provider is deferred. Everything else is
  proved in the job.

## Deferred live checks

All eleven deferred live checks are written, with steps, expected results and reasons, in
[2026-11-15-pq-e1-linear-connection_livetest.md](2026-11-15-pq-e1-linear-connection_livetest.md). None has been run.

## Differences from the programme plan

**Where the code differs from what the programme says**

1. **The folder list is no longer operator-only.** `planQueueFolders` left the set on 14 November at James's
   request (`settings-control-policy.ts:110-111`). The programme lists it as operator-only and says the folder
   links "add to the same list". This plan keeps the links in their own operator-only setting and has
   `plan_queue_start` read both, so an agent-editable list never decides which Linear project a folder gets.
2. **The run's hold text cannot carry the Linear pause.** The run breaker treats any hold text as its own
   (`plan-queue-run-breaker.ts:65-76`) and Resume clears it (`plan-queue-run-control.ts:46`). Step 4 adds a
   separate start check instead.
3. **There is no Linear run to pause yet** (`plan-queue.schemas.ts:21`, `plan-queue-work-sources.ts:18-20`). The
   programme puts "the pause on sign-in failure" in 7.1. This plan builds and tests the check with a stand-in
   source; the pause of a real Linear run is proved live by the phase that adds Linear runs.
4. **"Signed in" cannot be read from the connector's status after a restart** (`connector-auth-service.ts:40`,
   `:43-56`). The queue makes a real call instead.
5. **The connector's existing Test only lists tools** (`connector-health.ts:29-30`). The programme says the test
   button is "the connector's existing Test". It cannot say whose sign-in it is, so the Linear panel's test also
   asks "who am I".
6. **Connector records have three write paths, not one** (`mcp-handlers.ts:236`, `:640`,
   `microsoft365-connector-add.ts:38`). All need James, so the programme's conclusion holds, but the address is
   re-checked on every call instead of once when chosen.
7. **Moved line numbers:** `mcp-handlers.ts:639` is now `:640`; the host interface at `plan-queue-host.ts:62-83`
   is now `:68-99`. The other connector lines the programme cites are unchanged.

**Where this plan chooses differently, and why**

8. **Two settings become one record.** The connector choice and James's user id are saved together, so they cannot
   disagree after an interrupted save or a change of connector.
9. **Two settings become one entry per team.** The status mapping and the allowed providers share one list keyed
   by team, with one editor. 7.12's per-team go-ahead can join the same entry.
10. **The write proofs do not go through new Harness code.** They run through a session's tools on the same Harness
    connector (live check 8). Building an ungated write path now, only to prove the connector, would be replaced
    by 7.6's outbox.
11. **The request-limit measurement uses the panel's test in a loop** (live check 9), not a new measuring tool.
12. **No as-built section in this plan.** The model plan (`pq-d1`) has one; AGENTS.md now asks for one Status block
    and a history file. The verification list also follows AGENTS.md's current two commands.
13. **A known Linear connector already exists.** The pending live check says to add `linear-comtech` and enable
    Copilot; James's Harness already has `linear`, and Decision 3 keeps Copilot off. Either connector is accepted,
    because the choice is by address.

## Not in this plan

- Reading tickets, the Start preview, the brief, triage, write-back, polling and blocking agents' Linear tools
  (7.3 to 7.12).
- The Linear tools session exclusion of Decision 4 (7.7). Until then, sessions keep their Linear tools as today.
- Updating James's ticket guide (`~/.claude/docs/linear-ticket-writing.md`) with his private teams. The programme
  lists it under 7.1, but it is outside the repository and a queue job cannot write there.
- Creating Linear teams, statuses or projects for James's other folders (Phase 8).
- Checking whether ORC inherited JAM's two auto-close switches, left unchecked in 7.0.

## Questions for James

None that change what this plan builds. Two things are his to do, and neither blocks Step 1:

1. Upgrade the workspace to Business before the trial ends on 27 November 2026, or say that the live checks should
   wait. The private teams this plan checks for need it.
2. Read the list from live check 11 before any later plan posts on a client ticket.

## Acceptance criteria

- [x] One main-process function calls a Linear connector tool. It works only for a connector whose address is
      Linear's, the token is attached only by `connectRemoteConnector` and only to that address, results are
      checked with Zod, and lists are read page by page with a limit.
- [x] Linear's connector is recognised by its address, never its name, and the address is checked again on every
      call.
- [x] James's Linear user id is read from the connector, shown to him, and saved only after he confirms and a
      second read agrees.
- [x] The connection reports not usable when it is not set up, still checking, signed out, signed in as someone
      else, changed, or unreachable; one sign-in failure raises one notice.
- [x] A run whose source reports a reason starts no new work, running work carries on, and plan-file runs are
      unaffected.
- [x] `planQueueLinearConnection`, `planQueueLinearFolderLinks` and `planQueueLinearTeams` are operator-only: the
      safe settings tool and the privileged CLI both refuse them.
- [x] The Plan Queue page has editors for the connection, the folder links, and each team's statuses and allowed
      providers.
- [x] A folder link is refused unless the folder is the top folder of a git repository, each folder appears once
      and each project belongs to one folder; a link is checked again when used.
- [x] A client team can never be given a done status; a landed status is always of the started kind; a team with no
      allowed provider is not ready.
- [x] Every test against Linear uses the fake connector; no test needs the network.
- [x] Each new state has a crash-window test and a two-at-once test, and each new rule has a recorded mutation
      check.
- [x] No model prompt changed, nothing agent-reachable calls Linear, and nothing was written to Linear.
- [x] The deferred live checks are in the `_livetest.md` file and are described as not yet verified.

## Verification

Run the targeted tests for what you changed with `npm run test:quiet -- path/to/file.spec.ts`, then the canonical
gates from AGENTS.md:

- `npm run checks` (typecheck, spec typecheck, lint, file-size check, UI hints, `build:main` and
  `build:renderer`; it says which computer ran them)
- `npm run test:quiet`

After adding channels: `npm run generate:ipc` and `npm run generate:architecture`; never edit the generated files by
hand. Before the plan is closed, a fresh agent that did not write the code reviews it with the
`task-completion-gate` skill.

## Checklist

- [x] Step 1: the three operator-only settings
- [x] Step 2: recognise Linear's connector and call its tools
- [x] Step 3: who the connector signs in as, and the connection state
- [x] Step 4: the pause
- [x] Step 5: the connection panel
- [x] Step 6: project-to-folder links (7.2)
- [x] Step 7: per-team statuses, allowed providers and team checks
- [x] Live-test file written and this plan renamed `_completed`
