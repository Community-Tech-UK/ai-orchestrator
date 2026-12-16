# iPhone builds and simulator testing on the test Mac — implementation plan

## Status

Done 12 November 2026, apart from three live checks in [the live-test document](2026-11-12-iphone-builds-on-test-mac_plan_livetest.md).
James said "Please implement", taken as yes to the three recommendations below. `aio-ios` builds all eight listed
apps on the test Mac; the redirect is installed on this Mac and checked live in a Claude session; a Maestro flow
passes there; Queue health, the Computers page and `report:where-work-ran` count iPhone jobs. Changes from the design,
with reasons, are in "As built". Tests: `scripts/remote-ios/remote-ios.spec.ts` and `remote-ios.darwin.spec.ts`.

Works alongside [2026-11-06-offload-heavy-work_plan.md](2026-11-06-offload-heavy-work_plan.md), which moved test runs and
checks off this Mac but never covered Xcode or the simulator (the test Mac arrived on 6 November, after it was written).

---

## In plain English

### Why it happens today

- When an agent works on one of your iPhone apps, it runs Xcode and the iPhone simulator **in its own session, on this
  Mac**. Nothing sends that work anywhere else.
- Last week's work moved **test runs** automatically, because the test command itself was taught to go to the Windows PC
  or the test Mac. Nobody taught Xcode, the simulator or Maestro (the tool that taps through an app) to do the same.
- Harness *can* already start an agent on the test Mac for iPhone work, but only when an agent chooses to, and none do:
  the iPhone instructions agents read only describe this Mac.

At 00:05 on 12 November this Mac was running more than twice what its 18 cores can handle. One agent's iPhone check
accounted for the simulator, Maestro, its Java runtime, an Xcode build and the Swift compiler. The test Mac was connected,
ready for iPhone work, and doing nothing.

### What I recommend

Make iPhone work go to the test Mac **by itself**, the way test runs now go to the PC, so it doesn't depend on agents
remembering:

1. **One command for iPhone work**, which sends the app's current files to the test Mac, builds there, runs it in a
   simulator there, and brings back the screenshots, logs and results. Agents use it for build, run, tap-through tests and
   screenshots.
2. **A gentle redirect on this Mac.** When an agent inside Harness types the usual Xcode, simulator or Maestro commands,
   they don't run here. The agent gets one line telling it the matching command for the test Mac. If the test Mac can't be
   reached (it's away from Tailscale, asleep, or waiting for someone to log in after a restart), the work runs here as it
   does today and says why. You, typing in Terminal or using Xcode yourself, are never affected.
3. **App Store builds stay here for now.** Archiving and uploading need your distribution signing, which is deliberately
   kept off the test Mac.

### What you'd notice

- No Xcode builds or simulators on this Mac from agent work, unless the test Mac is away (and then it says so).
- The first build of each app on the test Mac is slow; later ones reuse its build cache and should be quicker than they
  are here today, because nothing else is fighting for the processor there.
- A line per iPhone job in the same "where work ran" log the test runs use.

### Decisions for James

1. **Which apps may go to the test Mac.** Proposed: HeyFocus, 12steps, Binsout, MyTradeMail (both iPhone projects),
   Undistilled member app, App Studio (template and demo), and the paid video calls iPhone shell. Nothing under EBRD, ever.
   Strike any you want kept here. *Taken as approved. The paid video calls shell is left out: it isn't in git, and
   its web files are copied in from `../paid-video-calls`, so there is nothing to send.*
2. **Redirect, not silent forwarding (recommended, taken).** The agent is told the command to use rather than having Xcode quietly
   run elsewhere. Silent forwarding breaks the next step: the agent would build "here", the app would actually be on the
   test Mac, and its next simulator command would find nothing.
3. **One iPhone job at a time on the test Mac** (taken), with a second one waiting its turn (it prints a line each
   minute while it waits). Raise to two later if the test Mac stays comfortable: `SLOT_COUNT` in `remote-ios.sh`.

---

## Evidence (12 November 2026)

- Harness's process list at 00:05: load average 43 on 18 cores. Running for one agent's iPhone check: a Java process that started `xcodebuild` (Maestro,
  judging by the `maestro-driver` runner it built), `xcodebuild` building `maestro-driver-iosUITests-Runner`, `swift-frontend`, four iOS simulator
  processes and four `log` streams. Spotlight (`mds_stores`, about 1.7 cores, 5 GB) and Harness itself (about one core)
  were the other big users.
- `list_remote_nodes`: `ct-test-mac` connected, `iosAutomation.ready: true`, Xcode 27.2 (27B52), licence accepted, iOS
  27.2 simulators, Apple account present, `activeInstances: 0`. Its worker build is behind (`autoUpdate` waiting for idle).
- Over SSH (`ssh ct-test-mac`): 10 cores, 308 GB free. `xcodebuild`, Homebrew `node` and `npm` present. **No `maestro`,
  no `pnpm`.** App copies under `~/work` are hand-copied and stale (HeyFocus last commit 13 March, 12steps 2 November).
- iPhone projects on this Mac (`*.xcodeproj` under `~/work`, excluding examples): heyfocus, 12steps `apps/web`,
  micro-businesses/binsout `mobile/capacitor-shell`, easy-tech/mytrademail `frontend/ios` and `frontend/ios-sbe`,
  undistilled `apps/member`, app-studio `template/app` and `apps/demo-app`, paid-video-calls-ios-shell. All are Capacitor
  apps. DockAnchor is a macOS app and is out of scope.
- Agent instructions: `~/.agents/skills/ios-testing/references/ios-workflow.md` and `~/work/mobile-app-release-runbook.md`
  give only local `xcrun simctl` / `xcodebuild` commands. Neither mentions the test Mac.
- Harness already supports `run_on_node` with `requiresIos` (`src/main/app/run-on-node-support.ts:308`), but it is
  opt-in and starts a second agent; nothing routes ordinary commands.
- **PATH order matters.** Harness prepends the `aio-mcp` folder to a session's PATH
  (`src/main/instance/lifecycle/spawn-config-builder.ts`, `getHarnessCliEnv`), but in a Claude session the shell profile
  rebuilds PATH and puts `/usr/bin` (where `xcodebuild` and `xcrun` live) ahead of it. In the same session `~/.local/bin`
  comes before `/usr/bin`. So a redirect placed only in Harness's own folder would never be reached from Claude sessions.

## As built (12 November 2026)

What differs from the design below, and why:

- **A script of its own on the test Mac, not an `ios` mode in `remote-run.sh`.** A test run holds its slot for one SSH
  connection; an iPhone job holds a simulator across many commands (build, then screenshots, logs, `stop`), so it needs
  a lease, not a lock held by a running process. `scripts/remote-ios/remote-ios.sh` reuses the same pieces in its own
  copy: Perl `flock`, a process group per job with a watcher on the connection, and the orphan sweep by working folder.
  The local side reuses `snapshot.js` and `run-remote.js`'s pack sender (`sendSnapshot`, `sshCommand`, now exported).
- **Recipes live only in `apps.js`** and travel with each job as `recipe.sh`. `remote-run.sh`'s recipes are on the far
  side so the far machine can refuse names; here the SSH user can run anything anyway, so one list is simpler.
- **`pnpm` is corepack's** on the test Mac, first on PATH for each job, so it is the version a repository's
  `packageManager` names (12steps failed with Homebrew's pnpm 12).
- **App Studio** builds with its device-test configuration (`ng build --configuration smoke`, `APP_STUDIO_DEVICE_TEST=1`,
  its native set-up step), as `studio/src/apps/device-smoke.ts` does. The default production build showed a blank
  screen in the simulator. The template's iPhone project is never committed, so its recipe makes it with `cap add`.
- **Added:** `aio-ios test --env NAME=VALUE` (Maestro's `-e`; App Studio's flows need three values), `--fresh` and
  `--wait` on `run`, and `aio-ios help`. A job ended by `aio-ios stop` reports "stopped", not a test Mac fault.
- **The test Mac's answer is remembered:** a minute after an SSH check, ten minutes after `aio-ios` finds it can't do a
  job, so the redirect then lets the usual commands run here instead of sending the agent back to a failing command.
- **`run` waits until two screenshots match**, up to `--wait` seconds. A blank screen also matches, so the help says a
  blank screenshot may mean the app is still starting.
- **The redirect is narrower than designed,** after the completion review found it broke the listed repositories' own
  scripts (App Studio's release check and device smoke test, Fastlane, the xcodebuildmcp servers some projects use).
  Only what a shell ran by name is redirected (a shell sets `_` to the command's path; a program passes its own), and
  never inside a Fastlane lane or an Xcode build step. For `xcodebuild` only simulator builds count, so device builds,
  XCTest runs, `clean` and `-create-xcframework` run here. Consequences, accepted: `npx cap run ios` now runs here,
  since Capacitor's CLI starts xcodebuild itself, and so does a command behind `timeout`, `nice` or `caffeinate`;
  agents are pointed at `aio-ios` by the iOS workflow reference instead. What goes through a shell (npm scripts,
  Makefiles, Node `exec`) is still redirected; none in the listed repositories runs simulator work that way today.
- **One app at a time on a simulator:** `run` and `test` uninstall any other app the session installed there first.
  Found by running the App Studio demo's flow after the template in the same session: the template took the demo's
  link back, and the flow failed.
- **Only the test Mac's own faults** (unreachable, checkout, simulator, Maestro, build machinery) send the usual
  commands back here for ten minutes; a busy simulator, a Node download or a job's time limit doesn't.
- **Stage 0 was skipped:** Stage 3.2 rewrote the iOS workflow reference directly, the same day.

Measured on the test Mac (10 cores, Xcode 27.2), with nothing else running there:

| App | First build (packages, web, Xcode) | Again |
|---|---|---|
| HeyFocus | 114 s | 37 s for build, install, launch and screenshot |
| 12steps | 84 s | |
| Binsout | 99 s | |
| MyTradeMail / SBE | 67 s / 62 s | |
| Undistilled member | 49 s | |
| App Studio template / demo | 56 s / 67 s | about 35 s for `run` |

The first-launch Maestro flow of the App Studio demo passed in 21 s (58 s with its build). Build times on this Mac were
not measured: its load average was 10 to 15 all session, so the figure would have said nothing.

## Design

### The command: `aio-ios`

Lives in this repository as `scripts/remote-ios/` and is reached through a link at
`~/.ai-orchestrator/remote-ios/aio-ios` (the same pattern as `harness-remote-check.js`), so other repositories need no
copy. It reuses the remote-checks pieces rather than adding new ones:

- `snapshot.js` captures the app repository's files on disk, uncommitted included, without writing to the real
  repository, and with the same secret-name exclusions.
- `run-remote.js` / `remote-run.sh` carry it over SSH using `~/.ai-orchestrator/remote-checks/ssh_config` and the test Mac
  entry already in `config.json`. SSH runs over Tailscale's IPv6 address, so this works away from the home network,
  unlike the Harness worker connection (which dials the main Mac's LAN address).
- A recipe per app in a new `scripts/remote-ios/apps.js`, matched by real git folder like `projects.js`: the Xcode project
  or workspace, scheme, bundle id, install and web-build commands (`npm ci` or `pnpm install`, the web build,
  `npx cap sync ios`), and any ignored-but-needed non-secret files to send (for example `GoogleService-Info.plist`).

Subcommands, all run from inside the app repository:

| Command | What happens on the test Mac | What comes back |
|---|---|---|
| `aio-ios build` | Snapshot unpacked into the app's own persistent checkout; install (cached by lockfile hash), web build, `cap sync ios`, `xcodebuild` for the simulator with `CODE_SIGNING_ALLOWED=NO` and a persistent DerivedData | Build result, last 30 lines on failure, full log in `_scratch/aio-ios/<run>/` |
| `aio-ios run` | `build`, then install and launch on the job's simulator, wait for first frame, screenshot | Screenshot path, launch log |
| `aio-ios test <flows...>` | `build`, install, then `maestro test` on the given flow files | Maestro report, screenshots, pass/fail exit code |
| `aio-ios sim <simctl args>` | `xcrun simctl` on the job's simulator, for the subcommands in the iOS workflow reference (screenshot, recordVideo, openurl, push, privacy, launch, terminate, uninstall, get_app_container) | Any output file is copied back to the local path the agent gave |
| `aio-ios logs [--seconds N]` | `simctl spawn ... log stream` with the app's predicate for N seconds | Log text |
| `aio-ios status` / `aio-ios stop` | Show or end this session's job and free its simulator | — |

**Simulators:** one warm, named simulator per slot (`aio-ios-slot-1`), kept booted between jobs. App data is reset by
uninstalling, not by `simctl erase`, because a freshly erased or booted simulator leaves Capacitor apps blank for the first
one to two minutes (recorded in memory, 8 November). A job owns its slot from `build` until `stop` or 30 minutes idle.

**Slots:** a separate iPhone slot pool from test runs (decision 3: one slot). Waiting prints a line each minute. Test runs
already try the Windows PC first, so they rarely compete for the test Mac.

**Results:** everything that comes back lands in the app repository's `_scratch/aio-ios/<run>/`, and the command prints
the paths so an agent can open the screenshot. Each job appends one line to
`~/.ai-orchestrator/remote-checks/runs.jsonl` with `"kind":"ios"`, so `report:where-work-ran` and Queue health count it.

**Cleanup:** when a job ends or is stopped, its process group on the test Mac is killed, then anything left whose working
folder is inside the job's checkout (the rule `remote-run.sh` already uses). Simulators stay booted on purpose.

### The redirect

Small shell scripts named `xcodebuild`, `maestro` and `xcrun`, installed in `~/.local/bin` (ahead of `/usr/bin` in the one
Claude session checked so far; Stage 1 confirms it for each AI tool Harness starts). Each one:

1. If `AI_ORCHESTRATOR_INSTANCE_ID` is not set, it is not a Harness session: run the real tool unchanged. James's
   Terminal, Xcode and scripts are unaffected.
2. `xcrun` with anything other than `simctl` (for example `altool`, `notarytool`, `devicectl`) runs the real tool.
   `xcodebuild` with `archive`, `-exportArchive`, `-showBuildSettings`, `-list`, `-version` or `-showsdks` runs the real
   tool (App Store builds and read-only queries stay here).
3. Otherwise, if the current repository is in `apps.js` and the test Mac answers a 5-second SSH check: print one line
   naming the matching `aio-ios` command and exit 64. Example: `iPhone builds run on the test Mac. Use: aio-ios build`.
4. If the test Mac can't be reached, or the repository isn't listed: run the real tool here and print one line saying
   why. `AIO_IOS_LOCAL=1` forces a local run when James asks for one.

`npx cap run ios` calls `xcodebuild` by name, so it is redirected by the same script. Release scripts that archive are not.

### What is deliberately not in this plan

- App Store and TestFlight builds (archive, export, upload). They need distribution signing kept off the test Mac.
- Physical iPhones and iPads (James, 8 November: simulator only).
- Android. The Android emulator already lives on the Windows PC; a separate plan can do the same for Gradle if it shows
  up as load here.

## Stages

### Stage 0 — Tell agents now (S)

- [x] 0.1 *Skipped: 3.2 replaced the reference's commands the same day.* Add one line to the iOS workflow reference and the release runbook's simulator section: simulator builds and
  tests go to the test Mac; until `aio-ios` exists, use `run_on_node` with `requiresIos: true` on `ct-test-mac`.
  `~/.agents` is outside this project, so a hardened session prepares an idempotent script and James runs it.

### Stage 1 — Prepare the test Mac and measure (S)

- [x] 1.1 Install Maestro (and the Java it needs) and `pnpm` on the test Mac as `suas`. Record versions. *Maestro
  2.12.1 in `~/.maestro`, Homebrew `openjdk@21` (21.0.13), Homebrew `pnpm` 12.18.0 (jobs use corepack's instead).*
- [x] 1.2 PATH order for each AI tool Harness starts: Claude checked live; the other five moved to live check 1 in the
  [live-test document](2026-11-12-iphone-builds-on-test-mac_plan_livetest.md).
- [x] 1.3 *Test Mac times are in "As built"; this Mac was too busy to time.* Build HeyFocus for the simulator on the test Mac by hand from a snapshot, cold and warm, and on this Mac when
  quiet, to set expectations. Record the times here.

### Stage 2 — `aio-ios` (M)

- [x] 2.1 `scripts/remote-ios/apps.js` with recipes for the apps James approves (decision 1), each checked by one real
  `aio-ios build`.
- [x] 2.2 *Built as `remote-ios.sh`, a script of its own; see "As built".* Remote side: an `ios` mode in `remote-run.sh` (persistent per-app checkout, install stamp, web build,
  `cap sync`, `xcodebuild`, warm slot simulators, iPhone slot lock), reusing its process-group cleanup.
- [x] 2.3 Local side: `scripts/remote-ios/aio-ios.js` with the subcommands above, results copied into
  `_scratch/aio-ios/<run>/`, one `runs.jsonl` line per job, and exit codes that mirror the remote tool.
- [x] 2.4 Tests beside the scripts, following `remote-checks.spec.ts` and `fake-ssh.testing.ts`: routing, recipe
  matching, refusal of unlisted repositories and EBRD, file copy-back, slot waiting, and cleanup.
- [x] 2.5 Link installed at `~/.ai-orchestrator/remote-ios/aio-ios`, and the remote-checks section of `docs/testing.md`
  extended with an iPhone section.

### Stage 3 — The redirect (S)

- [x] 3.1 The three scripts in `~/.local/bin`, installed and refreshed by a setup script in `scripts/remote-ios/`, with
  tests for each rule (no Harness session, pass-through subcommands, listed and unlisted repositories, test Mac away,
  `AIO_IOS_LOCAL=1`).
- [x] 3.2 Rewrite the iOS workflow reference so its commands are the `aio-ios` ones, keeping the local commands only for
  the "test Mac away" case.

### Stage 4 — Visible in Harness (S)

- [x] 4.1 Queue health and `report:where-work-ran` count `"kind":"ios"` lines: iPhone jobs on the test Mac, and ones that
  ran here, with the reason.

## Checks

- Unit and end-to-end tests for every new script, `npm run checks` and `npm run test:quiet`: passed (46,787 tests).
- One Maestro flow from an app that already has flows passes on the test Mac: passed (App Studio demo, `first-launch`).
- The live checks with real agents and with the test Mac away are in the
  [live-test document](2026-11-12-iphone-builds-on-test-mac_plan_livetest.md).

## Risks

- **Tailscale or login on the test Mac drops** (it has, when James left the CT Admin login). The redirect falls back to
  this Mac and says why, so work never stops; the log shows how often.
- **Ignored files the web build needs** (for example an `.env` with API addresses) are not sent, by the snapshot's secret
  rules. Each recipe records what its app needs; anything secret stays here and that app stays local.
- **Two Harness copies or worktrees of one app** share the app's persistent checkout on the test Mac. The slot lock
  serialises them; the checkout is reset to the snapshot at the start of every job.
