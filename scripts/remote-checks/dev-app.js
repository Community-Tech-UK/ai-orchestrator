#!/usr/bin/env node
'use strict';
/**
 * A live test's Harness copy, on another computer when one can take it. The agent stays here; the install, the builds,
 * the screens' server and Harness itself run on the first of these that isn't busy: the test Mac, then the PC (in its
 * Linux space, on a screen nobody sees), then this Mac (James's order, 14 November 2026). A signed package needs a Mac,
 * and so does a check that needs a signed-in AI tool (`--mac`): those skip the PC. Busy means a 5-minute load of 1.5
 * per processor or more, or as many copies as it takes. A computer already running this port's copy is used even when
 * busy if the start would join it; replacing it means a fresh build, which goes to a computer that isn't busy. When
 * every one is busy, start looks again every 2 minutes until one isn't: it never gives up for being busy. A tunnel then
 * carries this Mac's debugging port to the copy's, so the agent drives it over CDP at http://127.0.0.1:<port> exactly
 * as it would a copy started here. The tunnel closes by itself when the copy stops. A tunnel that is slow to come up, or
 * that nothing answers behind, is stopped and tried again (3 tries); if all fail the copy is stopped and the failure
 * names each try's reason and whether the copy itself answers on its computer, in that copy's tunnel log.
 *
 *   node <Harness checkout>/scripts/remote-checks/dev-app.js start --port <debugging port> --data /tmp/aio-lt-<name>
 *   node .../dev-app.js shell --port <debugging port> '<command>'   # runs beside the copy, its data folder in
 *                                                                    # AIO_DEV_USER_DATA_PATH
 *   node .../dev-app.js stop --port <debugging port>
 *   node .../dev-app.js extend --port <debugging port> --hours <1-168>   # keep that one copy longer, 7 days at most
 *   node .../dev-app.js reopen --port <debugging port>   # a Mac copy opens Harness again the next time it quits
 *   node .../dev-app.js status
 *   node .../dev-app.js start --pc ...                 # a copy on the PC, for a check of Windows paths
 *   node .../dev-app.js worker-start --port <p> --coordinator-port <n> [--codex-login-identity <email>] < token    # a disposable Windows worker for it
 *                                                                   # (a copy on the test Mac, which has the AI tools, is joined over Tailscale)
 *   node .../dev-app.js worker-start ... --tls < token             # over verified TLS (a copy on the test Mac prepared with disposable-worker.js prepare --tailnet-address)
 *   node .../dev-app.js worker-start ... --claude-stand-in [--stand-in-seconds <n>] < token    # the worker reports Claude signed in (a stand-in)
 *   node .../dev-app.js worker-start ... --remote-checks < token    # test runs from that worker's jobs go to the PC's Linux space
 *   node .../dev-app.js worker-start ... --test-browser < token     # the worker has its own Chrome for Testing and Browser Gateway relay (never the PC's real ones)
 *   node .../dev-app.js worker-start ... --checkout-program < token # this checkout's worker program, with the PC's own AI tool sign-ins
 *   node .../dev-app.js worker-hold --port <p> | worker-resume --port <p>   # drop and bring back the same worker (same node)
 *   node .../dev-app.js worker-linux-space status|off|on --port <p>   # a --remote-checks worker's own test-runs switch
 *   node .../dev-app.js worker-stop --port <p>
 *   node .../dev-app.js start --windows ...                         # on the PC's Windows desktop, not its Linux space
 *   node .../dev-app.js seed --port <debugging port>                # stand-ins for a copy with no AI tool signed in
 *   node .../dev-app.js sr-start --port <p> | sr-focus --port <p> | sr-log --port <p> [--after <n>] | sr-stop --port <p>
 *                                                                   # a Windows screen reader (NVDA) on a --windows copy
 *   node .../dev-app.js shell --port <p> 'node scripts/remote-checks/gateway-balance.js prepare|start|status|pause|resume|call|stop ...'
 *                                                                   # two disposable browser computers on a --mac copy
 *
 * Run it from inside the checkout being tested; the files on disk go, uncommitted ones included. Exits 0 when done, 1
 * when the copy failed to build or start (its output says why), 2 for a usage mistake, and 75 when this Mac is the one
 * to use: start the copy here, as the live-test runbook's "On this Mac" part says. With --remote-only or --codex-pin, and
 * always for a signed package (which has no procedure on this Mac), start waits for an eligible remote computer instead and never
 * returns 75. `--needs codex,copilot` names the AI tools the check needs: only a computer that has every one installed
 * may take the copy, this Mac never does, and when every computer has answered and none has them, start sends nothing
 * and exits 3 saying what each lacks. That is installation only; whether a tool is signed in is for the copy to report.
 *
 * --fake-key anthropic|openai (repeatable, development copies only) makes the copy act as if it held that provider's API key,
 * so the paid rung of the helper ladder exists for a check that must see it blocked. Only the name travels (the copy's
 * AIO_LIVETEST_FAKE_KEYS, read by src/main/app/live-test-context.ts in a verified live test): no key value exists in the
 * copy, so nothing can send one. It is applied only when the copy is started on another computer (not on this Mac after
 * exit 75), and a copy started with different fake keys is replaced, never joined. Pair it with fake-ollama.js.
 *
 * --claude-sign-in <folder> (at most twice, development copies on a Mac only) lets the copy use sign-ins the test Mac's own
 * Harness already holds, for a check that needs real accounts, a real usage limit or a real account switch. Only the folder
 * name travels; the copy uses the folder where it is (nothing is copied or linked) and lists it as an account of its own
 * (src/main/providers/account-pool/live-test-shared-sign-ins.ts). It implies --mac and never runs on this Mac. The test Mac
 * is asked for the folders before any copy is stopped, so a wrong name changes nothing. A copy of the same data folder
 * already on the test Mac is never stopped or replaced: devapp-start refuses the start, as a replacement there stops the
 * old copy before the new one builds, and says which port to stop first. This test's copy on another computer goes only
 * once the far script reports this start's own copy ready (by its job id), even when its tunnel here holds the port.
 *
 * --codex-pin <x.y.z> (development copies only) runs that exact Codex CLI in the copy instead of the computer's own, and builds
 * the copy's protocol snapshot with it: scripts/remote-checks/codex-pin.js installs only that one package into the copy's own
 * folder (no global install, Codex home or sign-in is touched), the builds put it first on PATH, and the running copy runs it
 * wherever Harness starts Codex (src/main/app/live-test-context.ts `codexCommand`). The start reads both back
 * and fails, stopping the copy, unless the pinned command and the protocol compiled into the copy are the pin; the receipt
 * carries `codexPin: {requested, cli, protocolStamp}`. A copy started with another pin is replaced, never joined. The pin and the
 * launcher issued for it are in the copy's ownership receipt, so a copy whose launcher is lost, replaced or made unsafe fails
 * instead of using another Codex, and a join stops it.
 *
 * --windows starts the copy on the PC's own Windows desktop (navigator.platform Win32, Windows keyboard labels) instead of
 * its Linux space: scripts/remote-checks/windows-copy.js does the install, builds and launch with Windows' Node. It is
 * a dev copy (never packaged), always waits for the PC (never this Mac, never exit 75), and a window opens on the PC's
 * desktop. start checks over the debugging port that the copy really reports a Windows platform, and stops it if not.
 */

const { execFileSync, spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { appendRunLog, isLoopRun, readConfig, remoteChecksDir } = require('./route');
const { SSH_OPTIONS, sendScript, sendSnapshot, sshCommand } = require('./run-remote');
const { SnapshotRefused, cleanGitEnv, snapshotFileHash, takeSnapshot } = require('./snapshot');
const { seedExpression } = require('./dev-app-seed');
const { HOLD_LOCK } = require('./mac-turn');

const STAY_HERE = 75;
const USAGE_ERROR = 2;
/** No computer that answered has the AI tools `--needs` names. Waiting would not change that. */
const TOOLS_MISSING = 3;
/** The tools `--needs` may name: the fixed list `devapp-providers` in remote-run.sh looks for. */
const NEEDABLE_TOOLS = ['claude', 'codex', 'copilot', 'agy', 'opencode', 'cursor-agent', 'grok'];
/**
 * What `--fake-key` may name: the two providers whose key opens a paid rung of the helper ladder. Only the name goes
 * anywhere (receipt, state file, the copy's launch environment); there is no key value, real or fake.
 */
const FAKE_KEY_NAMES = ['anthropic', 'openai'];
/**
 * A folder name `--claude-sign-in` may give, under the test Mac's Harness `claude-cli-profiles`; Harness and remote-run.sh
 * apply the same form (live-test-shared-sign-in-ids.ts).
 */
const SIGN_IN_FOLDER = /^[a-z0-9][a-z0-9-]{0,52}$/;
const MAX_CLAUDE_SIGN_INS = 2;
/** What `--codex-pin` may name: one released version, three plain numbers. Only this ever reaches the far script. */
const CODEX_PIN_VERSION = /^\d+\.\d+\.\d+$/;
/** A copy's job id (remote-run.sh `devapp_new_job_id`), in a start's result lines and a look at the copy, so a stop reaches only that copy. */
const JOB_ID = /^[0-9a-f]{32}$/;
/** A disposable Windows worker's id, made here for each worker-start and recorded on the PC, so a stop reaches only that worker. */
const WORKER_ID = /^[0-9a-f]{32}$/;
/**
 * The id a browser's debugging port gives itself, at the end of its /json/version webSocketDebuggerUrl. It is new each time
 * the browser starts, so it tells one copy's Harness from any other that answers on the same port.
 */
const BROWSER_ID = /^[0-9A-Za-z-]{8,64}$/;
/** What `worker-linux-space` takes; remote-run.sh accepts the same three. */
const LINUX_SPACE_SWITCHES = ['status', 'off', 'on'];
const RESULT_PREFIX = 'AIO_REMOTE_RESULT ';
/** Covers a first install of every package, both builds and Harness starting. */
const START_LIMIT_MS = 25 * 60_000;
const SHELL_LIMIT_MS = 10 * 60_000;
/** How long one try at the tunnel waits for the far end to say `held`; AIO_DEVAPP_TUNNEL_WAIT_MS changes it. */
const TUNNEL_WAIT_MS = 30_000;
/** A tunnel that does not come up, or that nothing answers behind, is tried again this many times before the copy is given up on. */
const TUNNEL_ATTEMPTS = 3;
const PROBE_LIMIT_MS = 30_000;
const PORT_FREE_WAIT_MS = 15_000;
const ANSWER_WAIT_MS = 15_000;
/** Busy from this 5-minute load per processor: the first step of src/main/runtime/system-load-monitor.ts. */
const BUSY_LOAD_PER_CORE = 1.5;
/** How long to wait before looking again when every computer is busy. AIO_DEVAPP_RECHECK_MS changes it. */
const RECHECK_MS = 2 * 60_000;
const SEED_WAIT_MS = 30_000;
const PLATFORM_WAIT_MS = 30_000;
const CDP_LIMIT_MS = 15_000;
/**
 * What a checkout needs for the copy to be owned as a live test: the far script runs the first, the app reads the second.
 * A branch cut before they landed has neither, and without this check it fails only after the install and both builds.
 */
const LIVE_TEST_FILES = ['scripts/remote-checks/live-test-copy.js', 'src/main/app/live-test-context.ts'];
/** What a pinned copy needs besides those: the helper the far job runs. */
const CODEX_PIN_FILES = ['scripts/remote-checks/codex-pin.js'];
const DATA_FOLDER = /^\/tmp\/aio-lt-[A-Za-z0-9._-][A-Za-z0-9._/-]*$/;
/** The installed Harness's own coordinator port. A disposable worker never joins it. */
const INSTALLED_COORDINATOR_PORT = 4878;
// The account a disposable worker's own Codex sign-in must end up on. Plain address characters only: it travels in a
// command line and a Windows script, and remote-run.sh and the Windows script apply this same pattern again.
const EXPECTED_IDENTITY = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,250}\.[A-Za-z]{2,24}$/;
const WORKER_LIMIT_MS = 5 * 60_000;
/** A start with a test browser also fetches Chrome for Testing on the PC; its far script is bounded at 420 seconds (remote-run.sh). */
const WORKER_BROWSER_LIMIT_MS = 8 * 60_000;
/** How long the copy gets to show a worker's node as connected, and how recently it must have heard from it. */
const LIVE_NODE_WAIT_SECONDS = 30;
/** A test browser's sign-in tab is shared once the relay has a coordinator, retried for up to a minute (worker-test-browser-shared-tab.ts). */
const BROWSER_NODE_WAIT_SECONDS = 90;
const LIVE_NODE_HEARD_MS = 25_000;
/** The line disposable-worker.js prints its receipts on. */
const LINK_RECEIPT_PREFIX = 'AIO_DISPOSABLE_WORKER_RECEIPT ';
/** The stand-in `claude` a worker may be given (--claude-stand-in), within the checkout it is sent from, and how long a turn of it pretends to take by default. */
const STAND_IN_FILE = path.join('scripts', 'remote-checks', 'claude-limit-stand-in.js');
const DEFAULT_STAND_IN_SECONDS = 120;
/** The placeholder account the stand-in's `auth status` answers with (claude-limit-stand-in.js). */
const STAND_IN_IDENTITY = 'stand-in@example.invalid';
/**
 * How long a stand-in start waits for the copy to list the worker's Claude sign-in. A worker's first report carries none;
 * its check runs in the background and a later heartbeat (every 10 seconds) carries it: under a minute on the PC.
 */
const STAND_IN_SIGN_IN_WAIT_SECONDS = 180;
const MAX_STAND_IN_SECONDS = 3600;
/** The least life a piped pairing token must have left: the longest the far start may take to register the worker (remote-run.sh). */
const TOKEN_MARGIN_SECONDS = 420;
const WORKER_BUILD_LIMIT_MS = 5 * 60_000;
/** The range Tailscale gives its machines. A worker on the PC is only ever pointed at an address in it. */
const TAILNET_ADDRESS = /^100\.(?:6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])\.(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])$/;
/** The longest `extend` may ask for; the far script also refuses anything past 7 days after the copy started. */
const MAX_EXTEND_HOURS = 168;
/** How long a revoked worker may stay in its copy's list of nodes before that counts as a failure. */
const REVOKE_WAIT_SECONDS = 60;
/** A stop that finds the worker's lock taken is asked again this many times, this far apart. */
const WORKER_STOP_ATTEMPTS = 12;
const WORKER_STOP_PAUSE_MS = 3_000;
/** sr-start fetches about 50 MB, makes the portable copy and waits for NVDA; the other two only read or delete. */
const SR_START_LIMIT_MS = 12 * 60_000;
const SR_LIMIT_MS = 3 * 60_000;

const USAGE = `dev-app: a live test's Harness copy, run on another computer and driven from here.

  start --port <debugging port> --data /tmp/aio-lt-<name> [--remote-only] [--mac | --pc | --windows] [--needs <tools>] [--packaged] [--checked-tree <tree>] [--fake-key anthropic|openai] [--codex-pin <x.y.z>]
        [--claude-sign-in <folder>]
      Sends this checkout's files, builds and starts Harness on the first computer that isn't busy (the test Mac,
      then the PC, then this Mac), and connects http://127.0.0.1:<port> here to it. Takes a few minutes, longer
      after a package change. When all are busy it waits, looking again every 2 minutes, until one isn't. Exit 75
      means use this Mac. Running it again with the same files joins the copy already starting or running.
      --mac skips the PC, whose copy has no AI tool signed in: for a check that needs one.
      --pc uses only the PC, never this Mac: for a check that needs Windows beside the copy (worker-start).
      --remote-only waits for an eligible remote computer; it never chooses this Mac or exits 75.
      --windows runs the copy on the PC's Windows desktop, not in its Linux space: for a check that needs Windows
      itself (key labels, a Windows screen reader). A window opens on the PC. Not with --mac, --packaged or --needs.
      --needs <tool,tool> (${NEEDABLE_TOOLS.join(', ')}) takes only a computer that has each installed, and never
      this Mac. When every computer has answered and none has them, nothing is sent and it exits 3, saying what each
      lacks. It proves installation only: whether a tool is signed in is for the copy to report.
      --packaged builds a signed directory package in the owned copy; it never installs or publishes it.
      --fake-key anthropic|openai (repeatable) makes the copy act as if it held that provider's API key, so Harness
      offers its paid helper fallback and a check can see it blocked. Only the name is passed: no key value exists in
      the copy, so none can be sent anywhere. Not with --packaged or --windows. A copy started with other fake keys is
      replaced.
      --codex-pin <x.y.z> runs exactly that Codex CLI in the copy, never the computer's own, and builds the copy's protocol
      snapshot with it. Both read back as that version or the start fails. It waits for a remote computer, never using
      this Mac. Not with --packaged or --windows. A copy started with another pin is replaced.
      --claude-sign-in <folder> (at most twice) lets the copy use a Claude sign-in the test Mac's own Harness holds, named
      by its folder under ~/Library/Application Support/harness/claude-cli-profiles there; a name with no folder is
      refused with the names there are, and nothing is stopped or started. Nothing is copied or linked, and the copy never
      seeds, signs in to or removes the folder. It lists as an account named after the folder; enable it with the pool's
      own controls. Implies --mac; not with --pc, --windows, --packaged or a queue copy, and never on this Mac. A copy
      of the same data folder already on the test Mac is never replaced: the start is refused, nothing stops, and the
      output names the port to stop first.
      --checked-tree sends the index only and refuses a tree mismatch before sending any files.
      --signing-password-stdin (packaged only) unlocks the signing keychain in that build's SSH session.
      Supply the password through a secure pipe; never a command argument, environment variable or file.
  start | stop --queue-computer <paired name> --queue-run <unique copy id> --port <debugging port>
      Only that computer can take this queue copy. Start makes its own data folder and returns if the computer is busy.
      Stop needs the same computer, run and port, even after a restart.
  shell --port <debugging port> '<command>'
      Runs a shell command in the copy's checkout, on its computer, with its data folder in AIO_DEV_USER_DATA_PATH.
  stop --port <debugging port>
      Stops the copy and closes the connection.
  extend --port <debugging port> --hours <1-168>
      Keeps that copy running until that many hours from now, for a check that must outlast a real sign-in expiry. It
      never shortens a copy's time, touches only the copy on that port, and is refused when it would run longer than
      7 days after it started. The copy still stops by itself at the new time; stop it when the check ends.
  reopen --port <debugging port>
      For a check that quits Harness and opens it again (a Mac copy only): the next time Harness quits, the copy opens
      it again, the same way and with the same data, and waits until it is ready, instead of ending. Once per ask.
  worker-start --port <debugging port> --coordinator-port <port> [--codex-login-identity <email>] [--tls] [--claude-stand-in [--stand-in-seconds <1-${MAX_STAND_IN_SECONDS}>]] [--remote-checks] [--test-browser] [--checkout-program]
      Starts a disposable Windows worker on the PC and joins it to the copy's coordinator on <coordinator port> (not
      4878, the installed Harness's). For a copy on the PC that is by Windows's loopback or, when that cannot reach it, by
      the Linux space's own address. For a copy on the test Mac (which has the AI tools the PC lacks) it is by that Mac's
      Tailscale address, which the Mac reports and proves the coordinator listens on: save the copy's remote nodes host
      as that address (or 0.0.0.0) as well as its port. The copy needs its remote nodes server on, from
      launch, and a pairing token from it: pipe the token in on stdin, never on the command line. The worker has a
      folder, home, node id and workspace of its own in Windows's temp folder and never touches the installed worker.
      --codex-login-identity <email> writes the worker-local Codex sign-in policy into that worker's own config, naming
      the one account its Codex login may end up on, so the worker reports the sign-in route as available. It signs
      nothing in: the route still needs an encrypted coordinator link and the Browser Gateway approvals, and the
      login lands in the worker's own home, which worker-stop removes. Without the flag the worker has no policy.
      --tls (a copy on the test Mac only) joins the worker over a verified encrypted link: \`wss://\` at the Mac's Tailscale
      address, which the worker checks against the copy's own one-day certificate authority (added to that worker's process). Prepare the
      copy first on the Mac: \`shell --port <p> 'node scripts/remote-checks/disposable-worker.js prepare --port <p>
      --coordinator-port <n> --tailnet-address <the Mac's address>'\`, then stop and start the copy with the same --data. Before
      the token is read the Mac proves its server answers TLS that the authority verifies for that address, and sends
      the authority's public certificate (never a key) with the start; the worker keeps it in its own folder, trusts it
      for its own process only, and worker-stop removes it. The receipt shows \`verifiedTls: true\` and the \`wss://\` address
      only when the Windows side proves its own check is enforced (a probe from that worker's own Node environment connects with
      the authority and is refused without it) and the copy itself then lists the node as connected. Without --test-browser this worker
      carries no Browser Gateway relay. Changes no trust on either computer.
      --test-browser gives the worker its own Chrome for Testing (the pinned build, fetched into its folder) and Browser Gateway relay.
      Windows keeps Chrome's native hosts in one registry folder for the whole user, where the PC's real workers hold their entries, so
      the worker never uses those names: it registers one of its own (\`..._relay_test_<12 hex digits>\`, pointing at a manifest in its
      folder) and its browser loads a private copy of the extension that connects to that name only. It runs the worker program of the
      checkout you run it from (built here, like --claude-stand-in) and the browser extension of that checkout (resources/browser-extension, sent
      packed; the Windows side answers with the hash of the archive it was sent and the receipt names it as extensionSha256), and adds nothing
      but that one registry entry. The start waits until the copy lists the node with browser automation, the relay and a running test browser and
      shares its harmless local sign-in tab with the gateway, its relay registration ok, and the copy's own browser health showing
      the extension's requests reaching the copy since then with commands deliverable, and puts that in the receipt (testBrowser).
      A start whose test browser falls short of that stops the worker and removes what it made. The receipt also says installedRelayUnchanged: the real workers' three entries, and
      the manifest files they name, read before and after. worker-stop ends the browser (and every process whose command line names the
      fixture folder), deletes the registry entry and the folder, and says registryGone and installedRelayUnchanged. Needs npm
      access from the PC to fetch the browser. The browser is not signed in to anything.
      --checkout-program runs the worker program of the checkout you run it from (as start does, so the two match; built
      here) with the PC user's own AI tool sign-ins, as a plain worker has them, for a check of a change that needs a real
      signed-in Claude before it is released. It signs nothing in. The receipt gives the claudeLinearRun and claudeReplyOnly flags as the copy sees them, and the state of each
      Claude sign-in on the worker (claudeSignIns, account ids and states only; null when none had been reported after
      ${STAND_IN_SIGN_IN_WAIT_SECONDS} seconds). Not with --claude-stand-in or --test-browser (those workers run the checkout's program already, with
      sign-ins of their own) or with --codex-login-identity.
      With any of --checkout-program, --test-browser and --claude-stand-in, everything of ours the worker runs (its program, the stand-in
      and the extension) comes from the checkout you run it from, never from the folder this script is in, and the receipt gives
      that checkout's commit, whether it had uncommitted changes and the program's SHA-256 (checkoutProgram). Run outside a Harness
      checkout, they are refused. This script and remote-run.sh are the tool that sends them, not what is tested.
      --claude-stand-in gives the worker a \`claude\` of its own, in a folder it searches before any installed one,
      that answers \`auth status\` as signed in (a placeholder account) and takes --stand-in-seconds (default ${DEFAULT_STAND_IN_SECONDS}) over each turn, then reports
      success and changes nothing. The worker then reports Claude as signed in, which is what the Plan Queue needs
      before it will place a job there: the start waits (up to ${STAND_IN_SIGN_IN_WAIT_SECONDS} seconds) until the copy lists that
      sign-in, puts it in the receipt as claudeSignIn, and fails, leaving the worker running, if it never does. Before
      the PC is asked anything it checks that the copy holds the piped token unused, with at least ${TOKEN_MARGIN_SECONDS} seconds left
      (pipe the bare token, no quotes or JSON), and fails saying so if not. It
      copies no real login and never contacts a provider. Without the flag the worker has no Claude. The worker also
      reads none of the real Claude or Codex sign-ins of the PC: it uses its own empty folders for them. That needs the worker program of this checkout, so a stand-in start builds it here (a
      minute or so) and sends it to the PC in place of the installed one.
      --remote-checks gives the worker a test-machine config of its own (in its own folder, found through
      AIO_REMOTE_CHECKS_DIR, which only that worker's jobs inherit) naming the PC's Linux space, and a key only that worker holds,
      so \`npm run test:quiet\` and \`npm run checks\` in its jobs go to the Linux space as they do from the PC user's own
      profile, which is never read or changed. The key's public half sits in the Linux user's authorized_keys (tagged, limited
      to this computer's own addresses) until worker-stop, a failed or cut-off start or the 4-hour tidy removes it. The start signs in to
      the Linux space with that key before the worker runs, and fails, leaving nothing, if it cannot. The receipt says remoteChecks.
  worker-hold --port <debugging port>
      Ends that worker's processes but keeps its folder and its node in the copy, so the copy sees the computer go
      away while it keeps what it saved for it (takes jobs, jobs at once, project checks). The copy notices after about
      30 seconds. Says whether the processes are gone. Does not revoke anything: worker-stop still removes it all.
  worker-resume --port <debugging port>
      Starts a held worker again from its own folder; it reconnects as the same node. A worker already running and
      registered is kept; anything else left in its folder (a test browser, a cmd.exe) is ended first. It is done only once
      the copy lists the node as connected. A resume that fails on the PC leaves it held. Needs no token: the worker saved its own.
  worker-linux-space status|off|on --port <debugging port>
      For a worker started with --remote-checks: reads (status) or sets the test-runs switch of that worker's own
      test-machine config, the one its jobs read. \`off\` leaves the PC's Linux space configured but switched off, so a full
      \`npm run test:quiet\` in its jobs stops at once with the reason (\`npm run checks\` still goes to the Linux space);
      \`on\` switches it back. The next run of a job reads it, so no restart is needed. The receipt says testRuns. It stays
      as set until \`on\` or worker-stop, through a hold, a resume and a repeated worker-start that joins the same worker.
      Nothing else in that config, the PC user's own settings or any other worker is touched.
  worker-stop --port <debugging port>
      Stops that worker, removes its folder and revokes its node in the copy (through the debugging port), so the copy
      no longer lists it; says whether each happened. A copy that stops takes its worker too (stop does it first, so the
      revoke can still reach the copy); a worker for a copy on another computer also ends by itself 4 hours after it started.
  status
      Lists the copies on each computer.
  seed --port <debugging port>
      Fills the copy's screens with labelled stand-ins (an AI tool shown as installed, two sessions with queued
      messages, an unavailable account, a Browser page) for a copy with no AI tool signed in. Screen only: nothing reaches
      a provider or account. Run it again after opening the Browser or Plan Queue account rules screen.
  sr-start --port <debugging port>
      For a copy started with --windows: fetches NVDA, a pinned and checksum-verified build, into the copy's own folder on
      the PC, makes a portable copy there (nothing is installed), runs it with a log of everything it speaks, and brings
      the copy's window to the front. Refuses if another NVDA already runs on the PC. Download about 50 MB.
  sr-focus --port <debugging port>
      Brings the copy's window to the front again, as NVDA speaks only the window in front (another program may take it).
  sr-log --port <debugging port> [--after <n>]
      Prints what NVDA spoke while the copy's window was in front, one line each with its time, with personal paths and
      token-like text blanked. Speech while another window was in front is withheld and only counted. --after <n> skips
      the n lines already read.
  sr-stop --port <debugging port>
      Quits that NVDA, puts the system's screen-reader flag back, and deletes its folder, log included; says whether each
      happened. Stopping the copy does the same.`;

class UsageError extends Error {}

function parse(argv) {
  const [action, ...rest] = argv;
  if (!action || ['help', '--help', '-h'].includes(action)) return { action: 'help' };
  if (!['start', 'stop', 'extend', 'reopen', 'shell', 'status', 'seed', 'worker-start', 'worker-stop', 'worker-hold', 'worker-resume', 'worker-linux-space', 'sr-start', 'sr-focus', 'sr-log', 'sr-stop'].includes(action)) throw new UsageError(`there is no dev-app ${action}`);
  const options = {
    port: null, data: null, command: [], mode: 'dev', windows: false, macOnly: false, pcOnly: false, remoteOnly: false, needs: [],
    checkedTree: null, unlockSigning: false, coordinatorPort: null, after: 0, hours: null, codexLoginIdentity: null,
    claudeStandIn: false, standInSeconds: null, remoteChecks: false, testBrowser: false, checkoutProgram: false, tls: false, fakeKeys: [],
    claudeSignIns: [], codexPin: null, linuxSpace: null,
  };
  for (let at = 0; at < rest.length; at += 1) {
    const arg = rest[at];
    if ((arg === '--queue-computer' || arg === '--queue-run') && (action === 'start' || action === 'stop')) {
      const field = arg === '--queue-computer' ? 'queueComputer' : 'queueRun';
      const value = rest[++at];
      if (options[field] || !value || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(value)) throw new UsageError(`${arg} requires one plain name`);
      options[field] = value;
    } else if (arg === '--remote-only') {
      if (action !== 'start') throw new UsageError(`dev-app ${action} doesn't take ${arg}`);
      options.remoteOnly = true;
    } else if (arg === '--packaged' && action === 'start') {
      options.mode = 'packaged';
    } else if (arg === '--mac' && action === 'start') {
      options.macOnly = true;
    } else if (arg === '--pc' && action === 'start') {
      options.pcOnly = true;
    } else if (arg === '--windows' && action === 'start') {
      options.windows = true;
    } else if (arg === '--needs' && action === 'start') {
      const value = rest[++at];
      const names = value ? value.split(',') : [];
      const unknown = names.filter(name => !NEEDABLE_TOOLS.includes(name));
      if (!names.length || unknown.length) {
        throw new UsageError(`--needs takes a comma-separated list from ${NEEDABLE_TOOLS.join(', ')}${unknown.length ? `, not ${unknown.join(', ')}` : ''}`);
      }
      options.needs = [...new Set(names)];
    } else if (arg === '--fake-key' && action === 'start') {
      const value = rest[++at];
      if (!FAKE_KEY_NAMES.includes(value)) throw new UsageError(`--fake-key takes ${FAKE_KEY_NAMES.join(' or ')}`);
      options.fakeKeys = [...new Set([...options.fakeKeys, value])].sort();
    } else if (arg === '--claude-sign-in' && action === 'start') {
      const value = rest[++at];
      if (!value || !SIGN_IN_FOLDER.test(value)) throw new UsageError('--claude-sign-in takes the name of one Claude sign-in folder on the test Mac, not a path or an email address');
      options.claudeSignIns = [...new Set([...options.claudeSignIns, value])].sort();
      if (options.claudeSignIns.length > MAX_CLAUDE_SIGN_INS) throw new UsageError(`--claude-sign-in takes at most ${MAX_CLAUDE_SIGN_INS} folders`);
    } else if (arg === '--codex-pin' && action === 'start') {
      const value = rest[++at];
      if (!CODEX_PIN_VERSION.test(value ?? '')) throw new UsageError('--codex-pin takes one version of three plain numbers, such as 0.177.4');
      options.codexPin = value;
    } else if (arg === '--signing-password-stdin' && action === 'start') {
      options.unlockSigning = true;
    } else if (arg === '--checked-tree' && action === 'start') {
      const value = rest[++at];
      if (!value || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)) throw new UsageError('--checked-tree takes a full hexadecimal tree identity');
      options.checkedTree = value;
    } else if (arg === '--coordinator-port' && action === 'worker-start') {
      const value = Number(rest[++at]);
      if (!Number.isInteger(value) || value < 1024 || value > 65535) throw new UsageError('--coordinator-port takes a number from 1024 to 65535');
      if (value === INSTALLED_COORDINATOR_PORT) throw new UsageError(`port ${INSTALLED_COORDINATOR_PORT} is the installed Harness's own`);
      options.coordinatorPort = value;
    } else if (arg === '--codex-login-identity' && action === 'worker-start') {
      const value = rest[++at];
      if (!value || !EXPECTED_IDENTITY.test(value)) throw new UsageError('--codex-login-identity takes one plain email address, the account the worker\'s Codex login must end up on');
      options.codexLoginIdentity = value;
    } else if (arg === '--claude-stand-in' && action === 'worker-start') {
      options.claudeStandIn = true;
    } else if (arg === '--remote-checks' && action === 'worker-start') {
      options.remoteChecks = true;
    } else if (arg === '--test-browser' && action === 'worker-start') {
      options.testBrowser = true;
    } else if (arg === '--checkout-program' && action === 'worker-start') {
      options.checkoutProgram = true;
    } else if (arg === '--tls' && action === 'worker-start') {
      options.tls = true;
    } else if (arg === '--stand-in-seconds' && action === 'worker-start') {
      const text = rest[++at];
      if (!/^[1-9][0-9]{0,3}$/.test(text ?? '') || Number(text) > MAX_STAND_IN_SECONDS) throw new UsageError(`--stand-in-seconds takes a whole number from 1 to ${MAX_STAND_IN_SECONDS}`);
      options.standInSeconds = Number(text);
    } else if (action === 'worker-linux-space' && options.linuxSpace === null && LINUX_SPACE_SWITCHES.includes(arg)) {
      options.linuxSpace = arg;
    } else if (arg === '--after' && action === 'sr-log') {
      const value = Number(rest[++at]);
      if (!Number.isInteger(value) || value < 0) throw new UsageError('--after takes the number of speech lines already read');
      options.after = value;
    } else if (arg === '--hours' && action === 'extend') {
      const text = rest[++at];
      const value = Number(text);
      if (!/^[1-9][0-9]{0,2}$/.test(text ?? '') || value < 1 || value > MAX_EXTEND_HOURS) throw new UsageError(`--hours takes a whole number from 1 to ${MAX_EXTEND_HOURS}`);
      options.hours = value;
    } else if (arg === '--port' || arg === '--data') {
      const value = rest[at + 1];
      if (value === undefined) throw new UsageError(`${arg} needs a value`);
      options[arg.slice(2)] = value;
      at += 1;
    } else if (action === 'shell') {
      options.command = rest.slice(arg === '--' ? at + 1 : at);
      break;
    } else {
      throw new UsageError(`dev-app ${action} doesn't take ${arg}`);
    }
  }
  if (action !== 'status') {
    const port = Number(options.port);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new UsageError('--port takes the debugging port, a number from 1024 to 65535');
    options.port = port;
  }
  if (options.queueComputer || options.queueRun) {
    if (!options.queueComputer || !options.queueRun) throw new UsageError('--queue-computer and --queue-run go together');
    if (options.data !== null || options.mode !== 'dev' || options.windows) throw new UsageError('a queue copy uses its own development data folder');
    if (action === 'start') {
      options.owner = crypto.randomUUID();
      options.data = `/tmp/aio-lt-queue-${options.owner}-${options.port}`;
    }
  }
  if (action === 'start' && (!options.data || !DATA_FOLDER.test(options.data) || options.data.includes('..'))) {
    throw new UsageError('--data takes the copy\'s own data folder, starting /tmp/aio-lt-');
  }
  if (action === 'extend' && !options.hours) throw new UsageError('extend needs --hours');
  if (action === 'shell' && !options.command.join(' ').trim()) throw new UsageError('dev-app shell needs a command');
  if (action === 'worker-linux-space' && !options.linuxSpace) throw new UsageError(`worker-linux-space takes ${LINUX_SPACE_SWITCHES.join(', ')}`);
  if (action === 'worker-start' && !options.coordinatorPort) throw new UsageError('worker-start needs --coordinator-port');
  if (options.standInSeconds !== null && !options.claudeStandIn) throw new UsageError('--stand-in-seconds goes with --claude-stand-in');
  if (options.checkoutProgram && (options.claudeStandIn || options.testBrowser || options.codexLoginIdentity)) {
    throw new UsageError('--checkout-program uses the PC\'s own sign-ins, so it does not go with --claude-stand-in, --test-browser or --codex-login-identity');
  }
  if (options.claudeSignIns.length) {
    if (options.mode === 'packaged' || options.windows || options.pcOnly || options.queueRun) {
      throw new UsageError('--claude-sign-in is only for a development copy on the test Mac, not --packaged, --windows, --pc or a queue copy');
    }
    options.macOnly = true;
  }
  if (options.macOnly && options.pcOnly) throw new UsageError('--mac and --pc cannot be used together');
  if (options.pcOnly && options.mode === 'packaged') throw new UsageError('a signed package needs a Mac, so it cannot use --pc');
  if (options.unlockSigning && options.mode !== 'packaged') throw new UsageError('--signing-password-stdin requires --packaged');
  if (options.fakeKeys.length && (options.mode === 'packaged' || options.windows)) {
    throw new UsageError('--fake-key is only for a development copy on a Mac or the PC\'s Linux space, not --packaged or --windows');
  }
  if (options.codexPin && (options.mode === 'packaged' || options.windows)) {
    throw new UsageError('--codex-pin is only for a development copy on a Mac or the PC\'s Linux space, not --packaged or --windows');
  }
  if (options.windows) {
    if (options.mode === 'packaged' || options.macOnly || options.needs.length) throw new UsageError('--windows is a development copy on the PC; it does not go with --packaged, --mac or --needs');
    options.mode = 'windows';
  }
  return { action, options };
}

/** Bounded pipe input only; a secret must never turn into an interactive prompt. `what` names it in the errors. */
function readSecretPipe(input = process.stdin, timeoutMs = 15_000, what = 'The signing password') {
  if (input.isTTY) return Promise.reject(new UsageError(`${what} must arrive through a secure pipe`));
  return new Promise((resolve, reject) => {
    const chunks = [];
    let used = 0;
    const finish = (error) => {
      clearTimeout(timer);
      input.off('data', onData).off('end', onEnd).off('error', onError);
      input.pause();
      const value = error ? null : Buffer.concat(chunks);
      chunks.forEach(chunk => chunk.fill(0));
      if (error) { input.destroy(); reject(error); } else resolve(value);
    };
    const onData = (chunk) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      chunks.push(bytes);
      used += bytes.length;
      if (used > 4096) finish(new UsageError(`${what} pipe must contain 1 to 4096 bytes`));
    };
    const onEnd = () => finish(used ? null : new UsageError(`${what} pipe must contain 1 to 4096 bytes`));
    const onError = () => finish(new UsageError(`Could not read ${what.toLowerCase()} pipe`));
    const timer = setTimeout(() => finish(new UsageError(`${what} pipe timed out`)), timeoutMs);
    input.on('data', onData).once('end', onEnd).once('error', onError);
  });
}

function gitPath(cwd, ...args) {
  return execFileSync('git', ['rev-parse', '--path-format=absolute', ...args], {
    cwd, encoding: 'utf8', env: cleanGitEnv(), stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
}

/** The checkout `cwd` is in, when it is a checkout of the repository `commonDir` belongs to; null otherwise. */
function harnessRoot(cwd, commonDir) {
  try {
    if (fs.realpathSync(gitPath(cwd, '--git-common-dir')) !== fs.realpathSync(commonDir)) return null;
    return fs.realpathSync(gitPath(cwd, '--show-toplevel'));
  } catch {
    return null;
  }
}

/**
 * The computers a copy may start on, in the order to try them: Macs first, so the test Mac comes before the PC. `only`
 * 'mac' leaves out the PC, and 'pc' leaves out the Macs: a copy for the PC's Windows side (--pc or --windows) goes to a
 * computer that isn't a Mac, whose far script says if it has no Windows desktop.
 */
function copyMachines(config, only = null) {
  const usable = (config?.machines ?? []).filter(machine => !machine.paused
    && (only !== 'mac' || machine.platform === 'darwin') && (only !== 'pc' || machine.platform !== 'darwin'));
  return [...usable.filter(machine => machine.platform === 'darwin'), ...usable.filter(machine => machine.platform !== 'darwin')];
}

/** Why a computer can't take another copy now, from its `{ load, cores, copies, limit }`; null when it can. */
function busyReason(label, { load, cores, copies, limit }) {
  if (copies >= limit) return `${label} already runs as many Harness copies as it takes (${copies})`;
  if (load >= cores * BUSY_LOAD_PER_CORE) return `${label} is busy (load ${Math.round(load)} on ${cores} processors)`;
  return null;
}

/** This Mac's own load, for when it is the last choice. Copies started here aren't counted: their load is. */
function thisMacLoad() {
  return { load: os.loadavg()[1], cores: os.cpus().length, copies: 0, limit: Infinity };
}

/**
 * Sends the far script and asks how busy the computer is and about the copy on `port` there, if one lives there:
 * `{ machine, script, reachable, busy, copy, kept, job }`, `reachable` whether it gave an answer (a connection that ends
 * without a readable result line gave none, so it never counts as "nothing there"), `busy` null when it isn't, `copy`
 * `{ tree, data, mode, fakeKeys, codexPin, claudeSignIns, job }` or null, `kept` whether that port's folder is there, running
 * or not, and `job` that folder's job id, running or not, or null when there is none or it could not be read steadily.
 */
async function lookAt(machine, port) {
  const { script, sent } = await sendScript(machine, `devapp-load ${port}`);
  if (sent.code !== 0 || sent.timedOut) {
    return { machine, script, reachable: false, busy: `${machine.label} could not be reached`, copy: null, kept: false, job: null };
  }
  const load = resultOf(sent.stdout);
  // A reply without `copy` or `kept` is not "no copy here": it is an answer that says nothing about the copy.
  const copyShape = load?.copy === null || (typeof load?.copy === 'object' && !Array.isArray(load.copy) && typeof load.copy.tree === 'string');
  if (!['load', 'cores', 'copies', 'limit'].every(name => Number.isFinite(load?.[name])) || !copyShape || typeof load.kept !== 'boolean') {
    return { machine, script, reachable: false, busy: `${machine.label} did not say how busy it is`, copy: null, kept: false, job: null };
  }
  const job = typeof load.job === 'string' && JOB_ID.test(load.job) ? load.job : null;
  return { machine, script, reachable: true, busy: busyReason(machine.label, load), copy: load.copy, kept: load.kept, job };
}

/**
 * Which of `machines` have every tool in `needs` installed, asked of each: `{ able, lacking, unasked }`, `lacking` being
 * `[{ machine, missing }]`. A computer that can't be asked, or answers oddly, is `unasked`, never `lacking`: it may have
 * them, so it is waited for rather than counted out. With nothing needed every machine is able and nobody is asked.
 */
async function haveTools(machines, needs) {
  if (!needs.length) return { able: machines, lacking: [], unasked: [] };
  const able = [];
  const lacking = [];
  const unasked = [];
  for (const machine of machines) {
    const { sent } = await sendScript(machine, 'devapp-providers');
    const line = sent.code === 0 && !sent.timedOut ? sent.stdout.split('\n').find(row => row.startsWith(RESULT_PREFIX)) : null;
    let installed = null;
    try {
      installed = line ? JSON.parse(line.slice(RESULT_PREFIX.length)).installed : null;
    } catch {
      installed = null;
    }
    if (!Array.isArray(installed)) {
      unasked.push(machine);
      continue;
    }
    const missing = needs.filter(name => !installed.includes(name));
    if (missing.length) lacking.push({ machine, missing });
    else able.push(machine);
  }
  return { able, lacking, unasked };
}

/**
 * Which of `machines` have every Claude sign-in folder in `signIns`, asked of each: `{ able, refused, unasked }`,
 * `refused` being `[{ machine, names }]` with the folders that computer has. Asked before anything is stopped, so a wrong
 * name changes nothing. With no folders asked for every machine is able and nobody is asked.
 */
async function haveSignIns(machines, signIns) {
  if (!signIns.length) return { able: machines, refused: [], unasked: [] };
  const able = [];
  const refused = [];
  const unasked = [];
  for (const machine of machines) {
    const { sent } = await sendScript(machine, `devapp-sign-ins ${signIns.join(',')}`);
    const answer = sent.code === 0 && !sent.timedOut ? resultOf(sent.stdout) : null;
    if (typeof answer?.present !== 'boolean') unasked.push(machine);
    else if (answer.present) able.push(machine);
    else refused.push({ machine, names: answer.names });
  }
  return { able, refused, unasked };
}

function recheckMs(env) {
  const value = Number(env.AIO_DEVAPP_RECHECK_MS);
  return Number.isFinite(value) && value >= 0 ? value : RECHECK_MS;
}

function clockTime(at) {
  return new Date(at).toTimeString().slice(0, 5);
}

function stateDir(env) {
  return path.join(remoteChecksDir(env), 'dev-apps');
}

function stateFile(env, port) {
  return path.join(stateDir(env), `${port}.json`);
}

function readState(env, port) {
  try {
    return JSON.parse(fs.readFileSync(stateFile(env, port), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Runs `fn` while holding the lock on the port's record here (mac-turn.js's kernel file lock, which goes with the process
 * holding it, so there is never a stale one to clear), which every check-then-change of that record takes, so no
 * start (in this process or another) changes the record between another's read and its write. Resolves `{ held: true,
 * value }` with what `fn` returned, or `{ held: false }`, without running `fn`, when the lock could not be taken.
 */
async function underRecordLock(env, port, fn) {
  fs.mkdirSync(stateDir(env), { recursive: true });
  const holder = spawn('perl', ['-e', HOLD_LOCK, path.join(stateDir(env), `${port}.lock`)], { stdio: ['pipe', 'pipe', 'ignore'] });
  const closed = new Promise(resolve => holder.once('close', resolve));
  holder.stdin.on('error', () => { /* the helper has already gone */ });
  const held = await new Promise((resolve) => {
    holder.stdout.once('data', () => resolve(true));
    holder.once('error', () => resolve(false));
    holder.once('close', () => resolve(false));
  });
  try {
    return held ? { held, value: fn() } : { held };
  } finally {
    holder.stdin.end();
    await closed;
  }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** The browser id (see BROWSER_ID) in a debugging port's /json/version answer, or null. */
function browserIdOf(body) {
  let url;
  try {
    url = JSON.parse(body)?.webSocketDebuggerUrl;
  } catch {
    return null;
  }
  const id = typeof url === 'string' ? /\/devtools\/browser\/([^/]+)$/.exec(url)?.[1] : undefined;
  return id && BROWSER_ID.test(id) ? id : null;
}

/** The id of the browser the debugging port here answers for, within `waitMs`; null when nothing answers there as one. */
async function browserOnPort(port, waitMs = ANSWER_WAIT_MS) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const id = await new Promise((resolve) => {
      const request = http.get({ host: '127.0.0.1', port, path: '/json/version', timeout: 2_000 }, (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => { if (body.length < 65_536) body += chunk; });
        response.on('end', () => resolve(response.statusCode === 200 ? browserIdOf(body) : null));
        response.on('close', () => resolve(null));
      });
      request.on('timeout', () => request.destroy());
      request.on('error', () => resolve(null));
    });
    if (id || Date.now() >= deadline) return id;
    await sleep(500);
  }
}

function portIsFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

async function waitForFreePort(port, waitMs = PORT_FREE_WAIT_MS) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    if (await portIsFree(port)) return true;
    if (Date.now() >= deadline) return false;
    await sleep(500);
  }
}

/**
 * Runs `expression` in the copy's window over its debugging port (here, through the tunnel) and resolves with the value.
 * Only ever the copy this runner started: the port is the tunnel to it, never an everyday app's.
 */
async function cdpEvaluate(port, expression, limitMs = CDP_LIMIT_MS) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(limitMs) })).json();
  const page = targets.find(target => target.type === 'page' && target.webSocketDebuggerUrl && /^http:\/\/localhost[:/]/.test(target.url ?? ''));
  if (!page) throw new Error('the copy has no window showing its screens yet');
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(page.webSocketDebuggerUrl);
    const timer = setTimeout(() => { socket.close(); reject(new Error('the copy did not answer')); }, limitMs);
    socket.addEventListener('open', () => socket.send(JSON.stringify({
      id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true },
    })));
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id !== 1) return;
      clearTimeout(timer);
      socket.close();
      if (message.error || message.result?.exceptionDetails) {
        reject(new Error(message.error?.message ?? message.result.exceptionDetails.exception?.description ?? 'the page refused it'));
      } else {
        resolve(message.result.result.value);
      }
    });
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('could not connect to the copy')); });
  });
}

/** Runs devapp-start, passing on what it prints. Resolves with its result line, or null if none arrived. */
function streamStart(machine, remoteCommand, data, write) {
  return new Promise((resolve) => {
    const child = spawn(machine.ssh || 'ssh', [
      ...(machine.sshConfig ? ['-F', machine.sshConfig] : []), ...SSH_OPTIONS, machine.host, remoteCommand,
    ], { stdio: ['pipe', 'pipe', 'pipe'] });
    let pending = '';
    let result = null;
    const timer = setTimeout(() => child.kill('SIGKILL'), START_LIMIT_MS);
    const takeLine = (line) => {
      if (!line.startsWith(RESULT_PREFIX)) {
        write(`${line}\n`);
        return;
      }
      try {
        result = JSON.parse(line.slice(RESULT_PREFIX.length));
      } catch {
        result = null;
      }
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      pending += chunk;
      const lines = pending.split('\n');
      pending = lines.pop();
      lines.forEach(takeLine);
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => write(chunk));
    child.stdin.on('error', () => { /* the far end went away; `close` reports it */ });
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (pending) takeLine(pending);
      resolve(result);
    };
    child.on('error', finish);
    child.on('close', finish);
    // The folder name travels as data. Built into the command, a shell on the test Mac would read it.
    child.stdin.end(data, () => { if (Buffer.isBuffer(data)) data.fill(0); });
  });
}

/**
 * Each copy's tunnel has a log of its own, named by `holder` (a queue copy's owner, any other copy's job id). One per port
 * would be shared by two starts on that port at once, and the older could read the newer's tunnel saying held as its own.
 */
function tunnelLogPath(env, port, holder) {
  return path.join(stateDir(env), `${port}.${holder}.tunnel.log`);
}

/** What names a tunnel log's holder: a queue copy's owner or another copy's job id. Anything else names no file. */
const HOLDER = /^(?:[0-9a-f]{32}|[0-9a-f-]{36})$/;

/**
 * The one place a port's record here is removed (a spec fails if any other line removes one), so no older start or stop
 * can remove a newer copy's. It runs under the record's lock and removes the record only while it still names the copy
 * the caller chose before its remote call, `chosen`: `{ owner }` for a queue copy, `{ job }` for any other, and
 * `{ record }`, the exact record read then, for one that names neither. A record that is none of those is a newer
 * start's, and stays. With `log`, the removed copy's own tunnel log goes too, and the chosen copy's (each copy's log is
 * named by its holder, see tunnelLogPath) when the record goes; another holder's log on the port is never touched. Resolves 'removed' (also
 * when there was no record), 'kept' when another copy's record was there, or 'unlocked' when the lock could not be taken.
 */
async function forgetRecord(env, port, chosen, { log = false } = {}) {
  const outcome = await underRecordLock(env, port, () => {
    const current = readState(env, port);
    const ours = current === null
      || (chosen.owner !== undefined && current.owner === chosen.owner)
      || (chosen.job !== undefined && current.job === chosen.job)
      || (chosen.record !== undefined && JSON.stringify(current) === JSON.stringify(chosen.record));
    if (!ours) return 'kept';
    if (current) fs.rmSync(stateFile(env, port), { force: true });
    if (log) {
      for (const holder of new Set([chosen.owner, chosen.job, current?.owner, current?.job])) {
        if (typeof holder === 'string' && HOLDER.test(holder)) fs.rmSync(tunnelLogPath(env, port, holder), { force: true });
      }
    }
    return 'removed';
  });
  return outcome.held ? outcome.value : 'unlocked';
}

function tunnelWaitMs(env) {
  const value = Number(env.AIO_DEVAPP_TUNNEL_WAIT_MS);
  return Number.isFinite(value) && value > 0 ? value : TUNNEL_WAIT_MS;
}

/**
 * Opens the tunnel from this Mac's port to the copy's, as a process of its own that outlives this command. Its far end
 * (devapp-hold) says `held <browser id>` once the forward is in place, naming the browser that copy's debugging port
 * answers for, and lasts as long as the copy named by `holder` (a queue copy's owner, any other copy's job id): it
 * refuses, or ends, when another copy has that port. Its output and the reason for any failure go to `logPath`, that
 * copy's own log (see tunnelLogPath), which is only ever added to. Resolves `{ child, browser }` once the far end has
 * spoken, or `{ failure }`. A tunnel that did not speak in time, or named no browser, is stopped here, so it cannot
 * connect later and hold the port against the next start.
 */
async function openTunnel(machine, script, port, logPath, waitMs, holder) {
  const from = fs.statSync(logPath).size;
  const out = fs.openSync(logPath, 'a');
  const child = spawn(machine.ssh || 'ssh', [
    ...(machine.sshConfig ? ['-F', machine.sshConfig] : []), ...SSH_OPTIONS,
    '-o', 'ExitOnForwardFailure=yes', '-L', `127.0.0.1:${port}:127.0.0.1:${port}`,
    machine.host, `bash ${script} devapp-hold ${port} ${holder}`,
  ], { detached: true, stdio: ['ignore', out, out] });
  fs.closeSync(out);
  let exited = false;
  let spawnError = null;
  child.on('exit', () => { exited = true; });
  child.on('error', (err) => { exited = true; spawnError = err.message; });
  const printed = () => fs.readFileSync(logPath).subarray(from).toString('utf8').trim();
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    const text = printed();
    const held = /^held(?: (.*))?$/m.exec(text);
    // A connection that has already ended forwards nothing, whatever its far end said before it went.
    if (held && exited) return { failure: 'the far end said it held the copy, but the connection then ended' };
    if (held) {
      if (held[1] && BROWSER_ID.test(held[1])) return { child, browser: held[1] };
      await stopTunnel(child);
      return { failure: 'the far end held the copy without naming the browser it answers for' };
    }
    if (exited) {
      const lastLine = text.split('\n').pop();
      return { failure: `the connection to the far end ended before it was ready${spawnError ? ` (${spawnError})` : lastLine ? ` (${lastLine})` : ''}` };
    }
    await sleep(200);
  }
  await stopTunnel(child);
  return { failure: `the far end did not say it was ready within ${Math.round(waitMs / 1000)} seconds` };
}

// Only signal the process we just spawned. Wait for Node to reap it before another attempt can claim the port.
async function stopTunnel(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise(resolve => child.once('close', resolve));
  child.kill('SIGKILL');
  await closed;
}

/** Asks the far computer whether the copy's debugging port answers there, where the tunnel's far end reaches it. */
async function probeFar(machine, script, port) {
  const ran = await sshCommand(machine, `bash ${script} devapp-probe ${port}`, { timeoutMs: PROBE_LIMIT_MS });
  const result = ran.code !== 0 || ran.timedOut ? null : resultOf(ran.stdout);
  if (result?.status === 'answers') return `the copy does answer on ${machine.label} itself, so it is the connection from this Mac that fails`;
  if (result?.status === 'silent') return `the copy does not answer on ${machine.label} either (${result.reason})`;
  return `${machine.label} could not be asked whether the copy answers there`;
}

/**
 * Brings up the tunnel from this Mac's port to the copy's and checks the copy answers through it, trying again when it does
 * not (a slow far computer is the usual cause). It answers through it only when the port here names the browser the far end
 * named for the copy: anything else answering there (a tunnel of the copy that replaced it, once this one has closed) is
 * not this copy, and neither is a connection that has ended since it opened. `remember(pid, browser)` is told each tunnel
 * that comes up, before it is checked, and resolves null once it has saved the port's record here, or why it could not:
 * the record has since become another start's copy's (that copy has replaced this one), or its lock could not be taken.
 * Either way this start gives way at once. Resolves `{ ok: true, browser }`, or
 * `{ ok: false, why }` with every attempt's reason and what the far computer says of the copy itself; the same lines are
 * added to the copy's tunnel log, which stays for whoever reads it afterwards.
 */
async function connectTunnel({ machine, script, port, env, browserOn, write, remember, holder }) {
  fs.mkdirSync(stateDir(env), { recursive: true });
  const logPath = tunnelLogPath(env, port, holder);
  fs.writeFileSync(logPath, '');
  const faults = [];
  const note = (text) => {
    faults.push(text);
    fs.appendFileSync(logPath, `dev-app: ${text}\n`);
  };
  for (let attempt = 1; attempt <= TUNNEL_ATTEMPTS; attempt += 1) {
    if (attempt > 1) {
      write(`dev-app: the connection to ${machine.label} did not come up (${faults[faults.length - 1]}); trying again (${attempt} of ${TUNNEL_ATTEMPTS}).\n`);
      if (!await waitForFreePort(port)) {
        note(`port ${port} here was not free again after attempt ${attempt - 1}`);
        break;
      }
    }
    const opened = await openTunnel(machine, script, port, logPath, tunnelWaitMs(env), holder);
    if (opened.child) {
      const refused = await remember(opened.child.pid, opened.browser);
      if (refused) {
        await stopTunnel(opened.child);
        note(`attempt ${attempt}: ${refused}, so this start gave way`);
        return { ok: false, why: faults.join('; ') };
      }
      let seen = null;
      let alive = false;
      try {
        seen = await browserOn(port);
      } finally {
        alive = opened.child.exitCode === null && opened.child.signalCode === null;
        if (seen === opened.browser && alive) opened.child.unref();
        else await stopTunnel(opened.child);
      }
      if (seen === opened.browser && alive) return { ok: true, browser: opened.browser };
      note(!alive
        ? `attempt ${attempt}: the connection ended right after it opened`
        : seen
          ? `attempt ${attempt}: port ${port} here answered for another browser than the copy's, so not through this connection`
          : `attempt ${attempt}: the connection opened but nothing answered behind it on port ${port}`);
    } else {
      note(`attempt ${attempt}: ${opened.failure}`);
    }
  }
  note(await probeFar(machine, script, port));
  return { ok: false, why: faults.join('; ') };
}

function isRunning(pid) {
  if (!Number.isInteger(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function logRun(env, started, machine, exitCode, reason, waitedMs = 0) {
  appendRunLog({
    at: new Date(started).toISOString(), project: 'ai-orchestrator', kind: 'dev-app', loop: isLoopRun(env),
    ranOn: exitCode === STAY_HERE ? 'none' : machine?.host ?? 'none', waitedMs,
    tookMs: Date.now() - started, exitCode, fellBackBecause: reason ?? null,
  }, env);
}

/** The name live-test receipts give the computer: its paired name (windows-pc) or its host (ct-test-mac). */
function computerName(machine) {
  return machine.nodeName ?? machine.host;
}

/**
 * Whether a recorded copy was launched with the fake keys or sign-in folders this start asks for. A record without the field
 * had none, and so does one holding `noneWord`: the far script writes `none` for no fake keys but an empty record for no
 * sign-in folders, as `none` is a folder name a sign-in may have.
 */
function sameNames(recorded, wanted, noneWord = '') {
  const have = Array.isArray(recorded) ? recorded : typeof recorded === 'string' && recorded && recorded !== noneWord ? recorded.split(',') : [];
  return have.length === wanted.length && have.every((name, index) => name === wanted[index]);
}

/** Whether a recorded copy was launched with the Codex pin this start asks for; a record without the field had none. */
function sameCodexPin(recorded, wanted) {
  return (typeof recorded === 'string' && recorded !== 'none' ? recorded : null) === (wanted ?? null);
}

/** What the start printed of a pinned copy's read-back: both versions must be the pin, or the copy is not the one asked for. */
function codexPinProblem(readback, requested) {
  const expected = `codex-cli ${requested}`;
  if (!readback || typeof readback !== 'object') return 'the copy sent no read-back of its Codex pin';
  if (readback.requested !== requested || readback.cli !== expected || readback.protocolStamp !== expected || readback.protocolCheck !== 'current') {
    return `the copy's Codex pin reads back as CLI ${readback.cli ?? 'nothing'}, protocol ${readback.protocolStamp ?? 'nothing'}, not ${expected}`;
  }
  return null;
}

/**
 * Stops the copy a start made or joined, and nothing else: by its job id, which the far side checks under its start lock,
 * so a newer copy that has since replaced it on the same port is left alone. By port alone that newer copy would go
 * instead. Resolves with a phrase saying what happened, for the start's own message.
 */
async function stopOwnCopy(machine, script, port, job) {
  if (typeof job !== 'string' || !JOB_ID.test(job)) {
    return `it sent no job id, so it was left running; stop it with stop --port ${port} if it is this test's`;
  }
  const stopped = await sshCommand(machine, `bash ${script} devapp-stop ${port} ${job}`);
  const said = stopped.stdout.trim().split('\n').filter(line => line && !line.startsWith(RESULT_PREFIX)).at(-1);
  return stopped.code === 0 && !stopped.timedOut && said ? said : `its stop could not be confirmed; run stop --port ${port} and check status`;
}

// The paired name must have one configured destination. A host alias by itself is never a pairing.
function queueMachine(config, name) {
  const matches = config?.machines.filter(entry => entry.nodeName === name);
  if (matches?.length !== 1) return null;
  const [machine] = matches;
  const host = machine.host.split('@').pop().toLowerCase();
  if (/^(localhost\.?|127(?:\.\d+){0,3}|\[?::1\]?|0\.0\.0\.0)$/.test(host)) return null;
  return machine;
}

function sameRoute(machine, record) {
  return machine && machine.host === record.host && machine.ssh === record.ssh && machine.sshConfig === record.sshConfig
    && machine.platform === record.platform && machine.nodeName === record.nodeName;
}

async function stopQueueCopy(options, env, write) {
  const { port, queueRun, queueComputer } = options;
  const record = readState(env, port);
  const machine = queueMachine(readConfig(env), queueComputer);
  // A pause stops new starts, but it must still be possible to clean up this computer's own copy.
  if (record?.queueRun !== queueRun || record.port !== port || !sameRoute(machine, record)
      || !/^[0-9a-f-]{36}$/.test(record.owner) || record.data !== `/tmp/aio-lt-queue-${record.owner}-${port}`
      || (options.owner && options.owner !== record.owner)) {
    write('dev-app: the saved queue copy does not match this run and computer. Nothing was stopped.\n');
    return 1;
  }
  const { sent } = await sendScript(machine, `devapp-stop ${port} ${record.owner}`);
  const answer = resultOf(sent.stdout);
  if (sent.code !== 0 || sent.timedOut || answer?.status !== 'stopped') {
    write('dev-app: could not confirm that the queue copy stopped. Its record was kept.\n');
    return 1;
  }
  await forgetRecord(env, port, { owner: record.owner }, { log: true });
  write(`AIO_DEV_APP_STOP ${JSON.stringify({ computer: queueComputer, port, queueRun })}\n`);
  return 0;
}

/**
 * Starts the copy on one computer, its far script already sent. Resolves `{ code }` when that settles it, or
 * `{ busy: reason }` when the computer turned it away for being busy or out of reach, so the next one can be tried.
 * `onReady`, when given, runs once the copy there reports ready and before its tunnel here opens.
 */
async function startOn({ machine, script, own, previous, root, snapshot, options, signingPassword, env, write, browserOn, evaluate, started, onReady }) {
  const { port, data, mode, unlockSigning, owner, queueRun } = options;
  // The commits it already has, so only what is new travels.
  const bases = await sshCommand(machine, `bash ${script} bases`);
  if (bases.code !== 0 || bases.timedOut) return { busy: `${machine.label} could not be reached` };
  const stillChosen = () => {
    const current = queueMachine(readConfig(env), options.queueComputer);
    return sameRoute(current, machine) && !current.paused;
  };
  if (owner && !stillChosen()) return { busy: 'the chosen computer changed or was paused' };
  write(`dev-app: sending this checkout to ${machine.label}\n`);
  const fault = await sendSnapshot(root, snapshot, machine, script, bases.stdout.split('\n').filter(Boolean), '');
  if (fault) return { busy: fault };

  const receipt = {
    tree: snapshot.tree, root, startedAt: new Date(started).toISOString(), computer: computerName(machine), mode, needs: options.needs,
    fakeKeys: options.fakeKeys, codexPin: options.codexPin,
    ...(options.claudeSignIns.length ? { claudeSignIns: options.claudeSignIns } : {}),
    ...(owner ? { port, queueRun, data } : {}),
  };
  if (owner) {
    if (!stillChosen()) return { busy: 'the chosen computer changed or was paused' };
    // Claim the port before requesting the launch. A coordinator killed during the build can still stop it.
    const claim = await underRecordLock(env, port, () => {
      try {
        fs.writeFileSync(stateFile(env, port), JSON.stringify({ ...receipt, ...machine, owner }), { flag: 'wx' });
        return true;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        return false;
      }
    });
    if (!claim.held) return { busy: 'the lock on this port\'s record here could not be taken' };
    if (!claim.value) return { busy: 'another copy has claimed this port' };
  }
  // Stops the copy this start made or joined and nothing else: a queue copy by its owner, any other by its job id (see
  // stopOwnCopy). Resolves with a phrase saying what happened, for the start's own message.
  const cleanup = async job => {
    if (owner) return await stopQueueCopy(options, env, write) === 0 ? 'it was stopped' : 'its stop could not be confirmed';
    return stopOwnCopy(machine, script, port, job);
  };
  write(`AIO_DEV_APP_START ${JSON.stringify(receipt)}\n`);

  const payload = signingPassword ? Buffer.concat([Buffer.from(`${data}\n`), signingPassword]) : data;
  // The sign-in folders come last; a queue copy never has them (parse).
  const signIns = options.claudeSignIns.length ? ` ${options.claudeSignIns.join(',')}` : '';
  const result = await streamStart(machine, `bash ${script} devapp-start ${port} ${snapshot.commit} ${mode} ${unlockSigning ? 1 : 0} ${options.fakeKeys.length ? options.fakeKeys.join(',') : 'none'} ${owner ?? 'none'} ${options.codexPin ?? 'none'}${signIns}`, payload, write);
  if (!result) {
    if (owner) {
      write('dev-app: the connection was lost during the queue launch. Checking cleanup.\n');
      await cleanup();
      return { code: 1, reason: 'the connection was lost' };
    }
    write(`dev-app: the connection to ${machine.label} was lost while Harness started. Run the same command again: `
      + 'it joins the copy if it is still starting.\n');
    return { code: 1, reason: 'the connection was lost' };
  }
  if (owner && ['taken', 'busy'].includes(result.status)) {
    await forgetRecord(env, port, { owner });
  }
  if (result.status === 'busy') return { busy: `${machine.label}: ${result.reason}` };
  if (result.status === 'refused') {
    // Turned away before anything there changed, so there is nothing to clean up: a stop would reach another copy.
    write(`dev-app: ${machine.label} refused the start: ${result.reason}.\n`);
    return { code: 1, reason: result.reason, refused: true };
  }
  if (result.status === 'taken') {
    if (owner) write(`dev-app: ${result.reason}. No copy was started.\n`);
    else write(`dev-app: ${result.reason}, for another data folder, so it was left alone. Use the port you were given.\n`);
    return { code: 1, reason: result.reason };
  }
  if (result.status !== 'ready') {
    write(`dev-app: Harness did not start on ${machine.label}: ${result.reason}. What it printed is above.\n`);
    // A queue launch is always cleaned up, so a start still waiting for the far lock cannot launch afterwards. Otherwise a
    // failure before the far side made a copy has no job id and nothing of this start's to stop.
    if (owner) await cleanup();
    else if (typeof result.job === 'string') write(`dev-app: the failed copy: ${await cleanup(result.job)}.\n`);
    return { code: 1, reason: result.reason };
  }

  if (!owner && (typeof result.job !== 'string' || !JOB_ID.test(result.job))) {
    // Without it the tunnel could not be held to this copy, nor a stop kept off a copy that replaces it.
    write(`dev-app: the copy on ${machine.label} was reported ready without its job id; ${await cleanup(result.job)}.\n`);
    return { code: 1, reason: 'the copy was reported ready without its job id' };
  }

  if (options.codexPin) {
    // The far job already refused a mismatch; this is the start's own check of what it was told.
    const problem = codexPinProblem(result.codexPin, options.codexPin);
    if (problem) {
      write(`dev-app: ${problem}; ${await cleanup(result.job)}.\n`);
      return { code: 1, reason: problem };
    }
    receipt.codexPin = { requested: result.codexPin.requested, cli: result.codexPin.cli, protocolStamp: result.codexPin.protocolStamp };
    write(`dev-app: Codex pinned for this copy: ${receipt.codexPin.cli}, protocol ${receipt.codexPin.protocolStamp}.\n`);
  }
  // Whatever must go only once this start's own copy runs, such as an earlier copy elsewhere whose tunnel here holds the
  // port. The far script reports ready only while the port there still has the job id this start made or joined, and with
  // that id, so a copy that replaced it there while it built never counts (it answers failed instead).
  await onReady?.();

  // A copy joined from this checkout's earlier start may still have its tunnel here. Only the same copy, by its job id, and
  // only while the port here still answers for the browser its tunnel was held for: a tunnel recorded for one that has
  // since been replaced on the port is not this copy's.
  const joined = own && previous.job === result.job && previous.tree === snapshot.tree && previous.data === data && previous.mode === mode
    && sameNames(previous.fakeKeys, options.fakeKeys, 'none') && sameCodexPin(previous.codexPin, options.codexPin)
    && sameNames(previous.claudeSignIns, options.claudeSignIns)
    && typeof previous.browser === 'string' && BROWSER_ID.test(previous.browser) && await browserOn(port, 2_000) === previous.browser;
  // Written as soon as a new tunnel exists, so a start cut off after this point can be run again and reuse it. A join
  // writes nothing: the record it joined already describes this copy and its tunnel, and a newer start may have saved its
  // own copy's record since that record was read, which rewriting it here would overwrite and then forget below. For the
  // same reason a new tunnel's record replaces only the one this start found, or its own: anything else is a newer start's
  // copy's, which tells connectTunnel to give way. The check and the write happen under the record's lock, so a newer
  // start cannot save its record between them. A queue copy's record is the claim written before its launch.
  const remember = async (tunnelPid, heldBrowser) => {
    if (owner) return null;
    const saved = await underRecordLock(env, port, () => {
      const current = readState(env, port);
      if (current && current.job !== result.job && JSON.stringify(current) !== JSON.stringify(previous)) return false;
      fs.writeFileSync(stateFile(env, port), `${JSON.stringify({
        host: machine.host, label: machine.label, port, data, root, tree: snapshot.tree, mode, fakeKeys: options.fakeKeys, codexPin: options.codexPin,
        ...(options.claudeSignIns.length ? { claudeSignIns: options.claudeSignIns } : {}), job: result.job, tunnelPid,
        browser: heldBrowser, startedAt: new Date(started).toISOString(),
      })}\n`);
      return true;
    });
    if (!saved.held) return `the lock on port ${port}'s record here could not be taken`;
    return saved.value ? null : `another start has saved its own copy's record for port ${port} here since this one began`;
  };
  // A failed start forgets the port's record only while it is still this copy's, checked under the record's lock: a newer
  // start may have saved its own copy's record during the wait, and without it that copy's tunnel here would look like
  // someone else's. A lock that could not be taken leaves the record, which a later start or stop clears.
  const forget = async () => {
    if (owner) return;
    await forgetRecord(env, port, { job: result.job });
  };
  let browser = joined ? previous.browser : null;
  if (!joined) {
    if (!await waitForFreePort(port)) {
      write(`dev-app: port ${port} is in use on this Mac, perhaps by a copy started here. Stop that, then run this again.\n`);
      write(`dev-app: the copy on ${machine.label}: ${await cleanup(result.job)}.\n`);
      return { code: 1, reason: 'the port was in use here' };
    }
    // The tunnel reaches only the copy the ready line was for, and names that copy's browser.
    const tunnel = await connectTunnel({ machine, script, port, env, browserOn, write, remember, holder: owner ?? result.job });
    if (!tunnel.ok) {
      write(`dev-app: Harness started on ${machine.label}, but the connection to it from here did not work: ${tunnel.why}. `
        + `The same is in ${tunnelLogPath(env, port, owner ?? result.job)}.\n`);
      write(`dev-app: the copy on ${machine.label}: ${await cleanup(result.job)}.\n`);
      await forget();
      return { code: 1, reason: 'the tunnel did not open' };
    }
    browser = tunnel.browser;
  }
  if (mode === 'windows') {
    // The test is of Windows itself, so a copy that doesn't say it is Windows is no result at all.
    // The window may still be loading its screens, which it cannot be asked until it has.
    let platform = null;
    for (const until = Date.now() + PLATFORM_WAIT_MS; ;) {
      platform = await evaluate(port, 'navigator.platform').catch(() => null);
      if (typeof platform === 'string' || Date.now() >= until) break;
      await sleep(1_000);
    }
    if (typeof platform !== 'string' || !/^Win/.test(platform)) {
      write(`dev-app: the copy on ${machine.label} reports its platform as ${platform ?? 'nothing'}, not Windows: `
        + `${await cleanup(result.job)}.\n`);
      await forget();
      return { code: 1, reason: 'the copy did not report a Windows platform' };
    }
    write(`dev-app: the copy reports navigator.platform ${platform}.\n`);
  }
  if (owner && readState(env, port)?.owner !== owner) return { code: 1, reason: 'the queue launch was cancelled' };
  // The receipt describes the copy from the ready line, so it is given only while the port here still answers for that
  // copy's browser. A tunnel that closed since, with another copy's answering on the port, is no reason to describe that one.
  if (await browserOn(port, 2_000) !== browser) {
    write(`dev-app: port ${port} here no longer answers for the copy on ${machine.label} that this start launched, so there is `
      + `no receipt; the copy: ${await cleanup(result.job)}.\n`);
    await forget();
    return { code: 1, reason: 'the port no longer answered for this copy' };
  }
  if (!owner) write(`dev-app: Harness is running on ${machine.label}, reached here at http://127.0.0.1:${port} (CDP). Its data `
    + `folder there is ${data}; read it with dev-app shell. Stop it with: node ${__filename} stop --port ${port}\n`);
  write(`AIO_DEV_APP_RECEIPT ${JSON.stringify(receipt)}\n`);
  return { code: 0, reason: null };
}

/**
 * Stops this test's copy on a computer this start passes by. Its tunnel here, if any, closes by itself as the copy
 * stops (devapp-hold ends with it), freeing the port; nothing on this Mac is ever signalled, as a recorded process id
 * may by now be another program's. The stop names the job id the look saw (see stopOwnCopy), so a copy that replaced
 * that one on the port since is left alone.
 */
async function stopOlderCopy(look, port, why, write) {
  write(`dev-app: stopping this test's older copy on ${look.machine.label}, ${why}: `
    + `${await stopOwnCopy(look.machine, look.script, port, look.copy?.job)}.\n`);
}

/**
 * Before this start's copy goes anywhere but where its earlier copy is, that copy goes, wherever it is: the computer may
 * since have been paused or left out of this start's choice, and its tunnel here would hold the port until it stops.
 * Only the recorded copy itself is stopped, by its data folder and job id: a record days old may name a port another test
 * now uses there, and a copy that has since replaced the recorded one on the port is not held by the tunnel here (that
 * ended with the copy it was held to), so it has no reason to go.
 */
async function leaveEarlierCopy(config, previous, port, write) {
  const machine = config?.machines.find(entry => entry.host === previous.host);
  if (!machine) return;
  const look = await lookAt(machine, port);
  if (look.copy?.data === previous.data && typeof previous.job === 'string' && look.copy.job === previous.job) {
    await stopOlderCopy(look, port, 'before starting elsewhere', write);
  }
}

async function start({ options, root, env, write, browserOn, evaluate, localLoad }) {
  const { port, mode, checkedTree, unlockSigning, needs } = options;
  const windowsOnly = mode === 'windows';
  const only = options.macOnly || mode === 'packaged' ? 'mac' : options.pcOnly || windowsOnly ? 'pc' : null;
  // A signed package and a Windows desktop have no procedure on this Mac, and it can't be asked what it has installed,
  // so a start that needs tools never lands here either.
  // A copy started by hand on this Mac would have no Codex pin, and sign-in folders are the test Mac's, so such starts wait
  // for a remote computer too.
  const remoteOnly = options.remoteOnly || mode === 'packaged' || options.pcOnly || windowsOnly || needs.length > 0 || Boolean(options.codexPin)
    || options.claudeSignIns.length > 0;
  const started = Date.now();
  // The port here may only be held by this test's own earlier copy's tunnel (this checkout and data folder), which this
  // start reuses or replaces. Held by anything else, even this checkout's copy of another data folder, it is someone
  // else's, and nothing is sent.
  const previous = readState(env, port);
  if (previous?.queueRun || (options.queueRun && (previous || readWorkerRecord(env, port)))) {
    write('dev-app: this port already belongs to another copy. Nothing was sent.\n');
    return 1;
  }
  const tunnelHere = previous?.root === root && previous.data === options.data && isRunning(previous.tunnelPid);
  if (!tunnelHere && !await portIsFree(port)) {
    write(`dev-app: port ${port} is in use on this Mac, perhaps by a copy started here or another live test. Use the `
      + 'port you were given, or stop that copy first.\n');
    logRun(env, started, null, 1, 'the port was in use here');
    return 1;
  }

  // Taken again after every wait: the wait has no end, and a snapshot a day old is cleared away as abandoned.
  let snapshot;
  const takeChecked = () => {
    snapshot?.cleanup();
    snapshot = null;
    try {
      snapshot = takeSnapshot(root, checkedTree ? { folders: [] } : {});
    } catch (err) {
      if (!(err instanceof SnapshotRefused)) throw err;
      write(`dev-app: this checkout's files can't be sent: ${err.message}\n`);
      return false;
    }
    if (checkedTree && snapshot.tree !== checkedTree) {
      write('dev-app: the actual index snapshot does not match the checked tree; nothing was sent.\n');
      return false;
    }
    const missing = [...LIVE_TEST_FILES, ...(options.codexPin ? CODEX_PIN_FILES : [])].find(file => snapshotFileHash(root, snapshot, file) === 'none');
    if (missing) {
      write(`dev-app: this checkout has no ${missing}, which a live-test copy needs. It was probably cut before that landed: `
        + 'merge main into it, then run this again. Nothing was sent.\n');
      return false;
    }
    return true;
  };
  let signingPassword;
  try {
    if (!takeChecked()) return 1;
    if (unlockSigning) signingPassword = await readSecretPipe();
    let waitedMs = 0;
    for (;;) {
      // Read each time round, so pausing or unpausing a computer during the wait counts.
      const config = readConfig(env);
      if (options.queueRun) {
        const machine = queueMachine(config, options.queueComputer);
        if (!machine || !copyMachines(config, only).includes(machine)) {
          write('dev-app: the chosen computer needs one matching, unpaused test machine. Nothing was sent.\n');
          return 1;
        }
        const { lacking, unasked } = await haveTools([machine], needs);
        if (lacking.length || unasked.length) {
          write(`dev-app: ${machine.label} ${lacking.length ? 'lacks ' + lacking[0].missing.join(' and ') : 'could not report which tools are installed'}.\n`);
          return lacking.length ? TOOLS_MISSING : 1;
        }
        const look = await lookAt(machine, port);
        const outcome = look.busy || look.copy
          ? { busy: look.busy || 'the debugging port is already taken' }
          : await startOn({ machine, script: look.script, root, snapshot, options, env, write, browserOn, evaluate, started });
        if (outcome.busy) write(`dev-app: ${outcome.busy}. The queue must try again later.\n`);
        logRun(env, started, machine, outcome.code ?? 1, outcome.busy ?? outcome.reason);
        return outcome.code ?? 1;
      }
      const reasons = config ? [] : ['no test machines are set up'];
      // Every unpaused computer is asked, so this test's copy is found even where this start can't go (a rerun with
      // --mac while it is on the PC); such a copy is stopped below, as its tunnel here would hold the port.
      const tools = await haveTools(copyMachines(config, only), needs);
      const { lacking } = tools;
      if (needs.length && !tools.able.length && !tools.unasked.length && lacking.length) {
        const gaps = lacking.map(({ machine, missing }) => `${machine.label} lacks ${missing.join(' and ')}`).join('; ');
        write(`dev-app: no computer has ${needs.join(' and ')} installed: ${gaps}. Nothing was sent. Install and sign in `
          + `on a test computer, then run this again. This only checks installation, which is looked for on each login `
          + 'shell\'s PATH and the usual install folders.\n');
        logRun(env, started, null, TOOLS_MISSING, gaps, waitedMs);
        return TOOLS_MISSING;
      }
      const folders = await haveSignIns(tools.able, options.claudeSignIns);
      if (folders.refused.length && !folders.able.length && !folders.unasked.length && !tools.unasked.length) {
        const have = folders.refused.map(({ machine, names }) => `${machine.label} has ${names || 'no sign-in folders'}`).join('; ');
        write(`dev-app: no computer has a Claude sign-in folder of each name given: ${have}. Nothing was stopped or started.\n`);
        logRun(env, started, null, 1, 'no such Claude sign-in folder', waitedMs);
        return 1;
      }
      const eligible = folders.able;
      const unasked = [...tools.unasked, ...folders.unasked];
      // Until a computer has confirmed the folders no copy is stopped: the name may yet turn out to be wrong.
      const unconfirmed = options.claudeSignIns.length > 0 && !eligible.length;
      const looks = [];
      const elsewhere = [];
      for (const machine of copyMachines(config)) {
        const look = await lookAt(machine, port);
        if (eligible.includes(machine)) looks.push(look);
        // One that couldn't be asked what it has is not known to be unfit, so a copy on it is left running.
        else if (!unconfirmed && look.copy?.data === options.data && !unasked.includes(machine)) elsewhere.push(look);
      }
      const leaveElsewhere = async () => {
        for (const look of elsewhere.splice(0)) {
          await stopOlderCopy(look, port, 'which this start can\'t use', write);
        }
      };
      // With sign-in folders, only once the new copy is ready (onReady below): the start may yet be turned away (a
      // folder gone, a busy computer), and nothing should have been stopped then.
      if (!options.claudeSignIns.length) await leaveElsewhere();
      if (needs.length) for (const machine of tools.unasked) reasons.push(`${machine.label} could not be asked what is installed`);
      for (const machine of folders.unasked) reasons.push(`${machine.label} could not be asked which sign-in folders it has`);
      // A computer already running this port's copy goes first, busy or not, when the start would join it (same files,
      // data folder and mode: a start cut off part-way, run again) or the copy is another data folder's, which
      // devapp-start leaves alone. Replacing a copy means a fresh build, so a busy computer's old copy is stopped and
      // the build goes to the first computer that isn't busy, in order.
      const first = [];
      for (const look of looks) {
        const { copy } = look;
        if (!copy) continue;
        const joins = copy.tree === snapshot.tree && copy.data === options.data && copy.mode === mode
          && sameNames(copy.fakeKeys, options.fakeKeys, 'none') && sameCodexPin(copy.codexPin, options.codexPin)
          && sameNames(copy.claudeSignIns, options.claudeSignIns);
        // A copy in the other mode is never replaced (devapp-start answers "taken"), so it is tried there to say so.
        if (joins || copy.data !== options.data || copy.mode !== mode || !look.busy) {
          first.push(look);
        } else if (options.claudeSignIns.length) {
          // Never stopped here: devapp-start refuses a start with sign-in folders rather than replace a copy of this data
          // folder (a replacement stops the old copy before the new one builds), so it goes there now to say so.
          first.push(look);
        } else {
          await stopOlderCopy(look, port, 'which is busy', write);
        }
      }
      const order = [...first, ...looks.filter(look => !first.includes(look) && !look.busy)];
      for (const look of looks) if (look.busy && !first.includes(look)) reasons.push(look.busy);
      for (const { machine, script } of order) {
        const own = tunnelHere && previous.host === machine.host;
        // The earlier copy elsewhere goes before this one's tunnel opens, as its own tunnel here holds the port. With
        // sign-in folders it and the copies elsewhere wait until the new copy is ready (startOn calls onReady before
        // opening its tunnel), as the start may yet be turned away.
        const leaveEarlier = async () => {
          if (tunnelHere && !own) await leaveEarlierCopy(config, previous, port, write);
        };
        if (!options.claudeSignIns.length) await leaveEarlier();
        const outcome = await startOn({
          machine, script, own, previous, root, snapshot, options, signingPassword, env, write, browserOn, evaluate, started,
          ...(options.claudeSignIns.length ? { onReady: async () => { await leaveElsewhere(); await leaveEarlier(); } } : {}),
        });
        if (outcome.busy) {
          reasons.push(outcome.busy);
          continue;
        }
        // A sign-in start stops nothing before its own copy is ready (onReady), so a refusal has changed nothing.
        if (outcome.refused) write('dev-app: Nothing was stopped or started.\n');
        logRun(env, started, machine, outcome.code, outcome.reason, waitedMs);
        return outcome.code;
      }
      // James, 14 November 2026: when the test Mac and the PC are busy, a live-test copy may use this Mac. That holds even
      // with "Use this Mac when the others are busy or away" off, which still governs test runs and checks.
      if (!remoteOnly) {
        const here = busyReason('this Mac', localLoad());
        if (!here) {
          if (tunnelHere) {
            await leaveEarlierCopy(config, previous, port, write);
            if (!await waitForFreePort(port)) {
              write(`dev-app: this Mac is free, but port ${port} is still in use here. Stop the copy with: node `
                + `${__filename} stop --port ${port}, then run this again.\n`);
              logRun(env, started, null, 1, 'the port was in use here', waitedMs);
              return 1;
            }
          }
          write(`dev-app: ${reasons.join('; ') || 'no other computer takes live-test copies'}. Start Harness on this Mac `
            + 'instead, as the live-test runbook\'s "On this Mac" part says.\n');
          logRun(env, started, null, STAY_HERE, reasons.join('; '), waitedMs);
          return STAY_HERE;
        }
        reasons.push(here);
      }
      const pause = recheckMs(env);
      const waiting = remoteOnly ? 'waiting for a remote computer that can run this copy' : 'every computer is busy';
      write(`dev-app: ${waiting} (${reasons.join('; ') || 'no unpaused remote computer supports this launch'}). Looking again at ${clockTime(Date.now() + pause)}, `
        + 'and on until one is free. Leave this running; if it is cut off, run the same command again.\n');
      await sleep(pause);
      waitedMs += pause;
      if (!takeChecked()) {
        logRun(env, started, null, 1, 'the files could not be sent', waitedMs);
        return 1;
      }
    }
  } finally {
    signingPassword?.fill(0);
    snapshot?.cleanup();
  }
}

/**
 * The computer a copy is on: the one its record here names, if that one still has it (or can't be asked), else
 * whichever says it has a copy on that port. The record can be out of date: a later start that moved the copy elsewhere
 * and was cut off before connecting never rewrote it. `{ machine, copy, asked, job, answered }`, `copy` being what that
 * computer said of its live copy on the port (with its job id), null when it has only the folder or couldn't be asked,
 * `asked` whether it answered, and `job` the job id of what it has on the port, running or not (see lookAt); or
 * `{ reason, answered }` when none can be named, with `none` when every computer asked answered that it has nothing on the
 * port. `answered` is always the hosts of the computers asked before that answered they have nothing on the port (a
 * paused one is never asked).
 */
async function machineFor(env, port) {
  const config = readConfig(env);
  const state = readState(env, port);
  const named = state && config?.machines.find(entry => entry.host === state.host);
  const answered = [];
  if (named) {
    const look = await lookAt(named, port);
    if (look.copy || look.kept || !look.reachable) return { machine: named, copy: look.copy, asked: look.reachable, job: look.job, answered };
    answered.push(named.host);
  }
  const machines = copyMachines(config).filter(machine => machine !== named);
  if (!machines.length && !named) return { reason: config ? 'every test machine is paused' : 'no test machines are set up', answered };
  const unreachable = [];
  for (const machine of machines) {
    const look = await lookAt(machine, port);
    if (look.copy || look.kept) return { machine, copy: look.copy, asked: true, job: look.job, answered };
    if (look.reachable) answered.push(machine.host);
    else unreachable.push(machine.label);
  }
  if (unreachable.length) return { reason: `${unreachable.join(' and ')} could not be reached to look for the copy on port ${port}`, answered };
  return { reason: `no computer has a Harness copy on port ${port}`, none: true, answered };
}

/**
 * A copy on a Mac may have a worker on the PC, which no stop on the Mac reaches. It goes first, while the copy still
 * answers on its debugging port and can revoke the worker's node, but only on evidence from the computer of the copy it
 * was made for (its record's `copyHost` and `copyJob`): that this stop is for that very copy (`place` and `job`, see
 * stop), or that the computer answered it has nothing running on the port. Anything else (that computer could not be
 * asked, is paused, gave no readable answer, or has another copy; or the copy this stop is for is on another computer)
 * leaves it running. So does a record from before workers had ids (`workerId`): the PC is only ever told to stop the
 * worker that id names (see stopWorker), so a newer start's worker on the port is never stopped in its place. 0 when there
 * was none, it is confirmed gone, or it was made for another copy that runs; 1 when it could not be stopped, or it was
 * left because whether its copy still runs is not known.
 */
async function stopLinkedWorker(env, port, place, job, write) {
  const record = readWorkerRecord(env, port);
  if (!record) return 0;
  const onItsComputer = place.machine?.host === record.copyHost;
  const copyGone = onItsComputer ? place.asked && !place.copy : place.answered.includes(record.copyHost);
  const itsCopy = onItsComputer && job !== null && record.copyJob === job;
  if (!copyGone && !itsCopy) {
    if (onItsComputer && place.copy && job !== null && typeof record.copyJob === 'string') {
      write(`dev-app: the Windows worker recorded for port ${port} was made for another copy than the one this stop is for, so it was left running; its record is ${workerRecordFile(env, port)}. `
        + `If no copy it was made for is still running, stop it with: node ${__filename} worker-stop --port ${port}\n`);
      return 0;
    }
    write(`dev-app: the Windows worker recorded for port ${port} was left running, as whether the copy it was made for still runs is not known; its record is ${workerRecordFile(env, port)}. `
      + `If that copy has gone, stop it with: node ${__filename} worker-stop --port ${port}\n`);
    return 1;
  }
  if (!WORKER_ID.test(record.workerId ?? '')) {
    write(`dev-app: the Windows worker recorded for port ${port} was made before workers had ids, so it cannot be told apart from a newer start's worker there and was left running; its record is ${workerRecordFile(env, port)}. `
      + `If no copy it was made for is still running, stop it with: node ${__filename} worker-stop --port ${port}\n`);
    return 1;
  }
  const machine = readConfig(env)?.machines.find(entry => entry.host === record.host);
  if (!machine) {
    write(`dev-app: the copy's Windows worker was on a computer that is no longer in the test machines, so it was not stopped; its record is ${workerRecordFile(env, port)}.\n`);
    return 1;
  }
  return stopWorker({ machine, port, env, write, record, retry: () => stopLinkedWorker(env, port, place, job, write) });
}

/**
 * Stops the one copy on the port that this stop looked at before stopping anything: by the job id its computer gave for
 * it, running or not, which the far script checks under its start lock, so a copy that has replaced it there since is
 * left alone (that is said, and the stop fails). Nothing is ever stopped by port alone: when the computer could not be
 * asked, or gave no steady id, nothing is stopped there and the stop fails. The record here goes only while it is that
 * copy's, or unchanged since this stop read it (see forgetRecord), so a newer start's record stays.
 */
async function stop({ options, env, write }) {
  const { port } = options;
  if (options.queueRun) return stopQueueCopy(options, env, write);
  const record = readState(env, port);
  if (record?.queueRun) {
    write('dev-app: stopping this queue copy needs its computer and run.\n');
    return 1;
  }
  const place = await machineFor(env, port);
  const { job = null } = place;
  const workerCode = await stopLinkedWorker(env, port, place, job, write);
  if (place.machine && !job) {
    write(place.asked
      ? `dev-app: ${place.machine.label} gave no steady job id for what is on port ${port} (it changed while this stop looked, or it is a stopped copy from before job ids), so nothing was stopped and the record here was kept.\n`
      : `dev-app: ${place.machine.label} could not be reached. Its copy stops by itself at its time limit (4 hours, longer only if extended), and the `
        + 'connection here closes when the link drops.\n');
    return 1;
  }
  const chosen = job ? { job, record } : { record };
  const newer = `dev-app: another start has saved a record for port ${port} here since this stop began, so it was kept.\n`;
  const unlocked = `dev-app: the lock on port ${port}'s record here could not be taken, so the record was kept.\n`;
  if (!place.machine) {
    const forgotten = await forgetRecord(env, port, chosen);
    write(`dev-app: ${place.reason}${place.none ? ', so there was nothing to stop' : ''}.\n`);
    if (forgotten === 'kept') write(newer);
    if (forgotten === 'unlocked') write(unlocked);
    return place.none && !workerCode && forgotten === 'removed' ? 0 : 1;
  }
  const { sent } = await sendScript(place.machine, `devapp-stop ${port} ${job}`);
  if (sent.code !== 0 || sent.timedOut) {
    write(`dev-app: ${place.machine.label} could not be reached. Its copy stops by itself at its time limit (4 hours, longer only if extended), and the `
      + 'connection here closes when the link drops.\n');
    return 1;
  }
  write(sent.stdout.split('\n').filter(line => !line.startsWith(RESULT_PREFIX)).join('\n'));
  const answer = resultOf(sent.stdout);
  if (answer?.status === 'left') {
    // The chosen copy is gone, so a record still naming it may go; the newer copy's, or any other, stays.
    await forgetRecord(env, port, { job }, { log: true });
    write(`dev-app: a newer copy has replaced the one this stop was for on ${place.machine.label}, so that copy and any record of it here were left alone. `
      + 'Run stop again if it should go too.\n');
    return 1;
  }
  if (answer?.status !== 'stopped' && answer?.status !== 'none') {
    write(`dev-app: ${place.machine.label} did not confirm the stop, so the record here was kept.\n`);
    return 1;
  }
  const forgotten = await forgetRecord(env, port, chosen, { log: true });
  if (forgotten === 'kept') write(newer);
  if (forgotten === 'unlocked') write(unlocked);
  if (!await waitForFreePort(port)) write(`dev-app: port ${port} is still in use here; something else may hold it.\n`);
  return forgotten === 'removed' ? workerCode : 1;
}

/**
 * Keeps the one copy on `port` running longer: its computer's time limit for that copy moves, nothing else does. The far
 * script refuses a copy that is not live and any ask that would pass 7 days after the copy started.
 */
async function extend({ options, env, write }) {
  const place = await machineFor(env, options.port);
  if (!place.machine) {
    write(`dev-app: ${place.reason}.\n`);
    return 1;
  }
  const { sent } = await sendScript(place.machine, `devapp-extend ${options.port} ${options.hours}`);
  if (sent.code !== 0 || sent.timedOut) {
    write(`dev-app: ${place.machine.label} could not be reached, so the copy's time was not changed.\n`);
    return 1;
  }
  const result = resultOf(sent.stdout);
  write(sent.stdout.split('\n').filter(line => !line.startsWith(RESULT_PREFIX)).join('\n'));
  if (result?.status !== 'extended') {
    write(`dev-app: the copy on port ${options.port} was not extended: ${result?.reason ?? 'no answer from the far script'}.\n`);
    return 1;
  }
  return 0;
}

/** Asks the live Mac copy on `port` to open Harness again the next time it quits (remote-run.sh devapp-reopen). */
async function reopen({ options, env, write }) {
  const place = await machineFor(env, options.port);
  if (!place.machine) {
    write(`dev-app: ${place.reason}.\n`);
    return 1;
  }
  const { sent } = await sendScript(place.machine, `devapp-reopen ${options.port}`);
  if (sent.code !== 0 || sent.timedOut) {
    write(`dev-app: ${place.machine.label} could not be reached, so nothing was asked.\n`);
    return 1;
  }
  const result = resultOf(sent.stdout);
  write(sent.stdout.split('\n').filter(line => !line.startsWith(RESULT_PREFIX)).join('\n'));
  if (result?.status !== 'armed') {
    write(`dev-app: the copy on port ${options.port} will not open Harness again: ${result?.reason ?? 'no answer from the far script'}.\n`);
    return 1;
  }
  return 0;
}

async function shell({ options, env, write }) {
  const place = await machineFor(env, options.port);
  if (!place.machine) {
    write(`dev-app: ${place.reason}\n`);
    return 1;
  }
  const { script, sent } = await sendScript(place.machine, null);
  if (sent.code !== 0 || sent.timedOut) {
    write(`dev-app: ${place.machine.label} could not be reached\n`);
    return 1;
  }
  const ran = await sshCommand(place.machine, `bash ${script} devapp-shell ${options.port}`, {
    input: `${options.command.join(' ')}\n`, timeoutMs: SHELL_LIMIT_MS,
  });
  write(ran.stdout);
  if (ran.stderr) write(ran.stderr);
  if (ran.timedOut) write('dev-app: the command took over 10 minutes and was stopped\n');
  return ran.code;
}

/** The far script's answer, the last result line it printed, or null when it printed none. */
function resultOf(stdout) {
  const line = stdout.split('\n').filter(row => row.startsWith(RESULT_PREFIX)).pop();
  try {
    return line ? JSON.parse(line.slice(RESULT_PREFIX.length)) : null;
  } catch {
    return null;
  }
}

/**
 * The PC (a computer with a Windows side) for the copy on this port: `{ machine, copyOn, copyJob }`, `copyOn` being the Mac
 * the copy is on when `acrossComputers` lets a Mac's copy have its worker on the PC, and null when the copy is on the PC
 * itself or gone; `copyJob` that copy's job id as its computer gave it, if it did. A worker is only ever made for a live copy, so `needCopy` refuses where none is found; a stop has no such need,
 * as the copy may have gone. Null when no PC can be named.
 */
async function windowsMachineFor(env, port, needCopy, write, acrossComputers = false) {
  const place = await machineFor(env, port);
  if (place.machine) {
    if (place.machine.platform !== 'darwin') return { machine: place.machine, copyOn: null };
    if (!acrossComputers) {
      write(`dev-app: the copy on port ${port} is on ${place.machine.label}, which has no Windows side. Start the copy with --pc.\n`);
      return null;
    }
    const pc = copyMachines(readConfig(env), 'pc')[0];
    if (!pc) write('dev-app: no PC is set up to run a Windows worker for the copy.\n');
    return pc ? { machine: pc, copyOn: place.machine, copyJob: place.copy?.job } : null;
  }
  if (needCopy || !place.none) {
    write(`dev-app: ${place.reason}${needCopy ? `; start the copy with ${acrossComputers ? '--mac or --pc' : '--pc'} first` : ''}.\n`);
    return null;
  }
  const machine = copyMachines(readConfig(env), 'pc')[0];
  if (!machine) write('dev-app: no PC is set up, so there is no Windows worker to stop.\n');
  return machine ? { machine, copyOn: null } : null;
}

/** One Runtime.evaluate over the copy's debugging port; its value, or an error text. */
function targetEvaluate(port, targetId, expression, timeoutMs) {
  return new Promise((resolve) => {
    let socket;
    const finish = (value) => {
      clearTimeout(timer);
      try { socket?.close(); } catch { /* already closed */ }
      resolve(value);
    };
    const timer = setTimeout(() => finish({ error: 'the copy did not answer in time' }), timeoutMs);
    try {
      socket = new WebSocket(`ws://127.0.0.1:${port}/devtools/page/${targetId}`);
    } catch (error) {
      finish({ error: error.message });
      return;
    }
    socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    socket.onerror = () => finish({ error: 'the connection to the copy failed' });
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id !== 1) return;
      finish(message.error || message.result?.exceptionDetails ? { error: message.error?.message ?? 'the copy raised an error' } : { value: message.result?.result?.value });
    };
  });
}

/**
 * The first page of the copy behind the debugging port here: `{ page }`; `{ refused: true }` when nothing listens on the
 * port (the copy, or only the tunnel to it, has gone: copyStillRunning tells which); or `{ error }` when something
 * answered but gave no page to ask, or did not answer in time, which never says the copy has gone.
 */
function firstPageOf(port) {
  return new Promise((resolve) => {
    let timedOut = false;
    const request = http.get({ host: '127.0.0.1', port, path: '/json/list', timeout: 3_000 }, (response) => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('error', () => resolve({ error: 'the copy stopped answering part way through its page list' }));
      response.on('end', () => {
        if (response.statusCode !== 200) {
          resolve({ error: `the copy answered its page list with status ${response.statusCode}` });
          return;
        }
        let list;
        try {
          list = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          resolve({ error: 'the copy\'s page list could not be read' });
          return;
        }
        const page = Array.isArray(list) ? list.find(target => target.type === 'page' && !String(target.url).startsWith('devtools://')) : undefined;
        resolve(page ? { page } : { error: 'the copy lists no page to ask' });
      });
    });
    request.on('timeout', () => {
      timedOut = true;
      request.destroy();
    });
    request.on('error', (error) => resolve(error.code === 'ECONNREFUSED' && !timedOut ? { refused: true }
      : { error: timedOut ? 'the copy did not answer in time' : `the connection to the copy failed (${error.code ?? error.message})` }));
  });
}

/**
 * Nothing answers on the debugging port here. A copy of this runner's is on another computer and the port is the tunnel to
 * it, which also drops while the copy runs (this Mac asleep, the network down), so the computers are asked, the ones its
 * record and its worker's record name first, as the copy may have moved. The record here can be gone while the copy runs
 * (removed by hand, or a start cut off before it was written), so every test computer is asked without one too. A paused
 * computer is asked as well: pausing stops new copies there, not one already running. Every computer that gives no readable
 * answer counts, paused or not: one that cannot be reached may only have lost its link for now, and one whose command failed
 * is on, so neither says the copy is gone. Null when no test computer has a copy on the port now (or none is set up);
 * otherwise why the copy may still be there.
 */
async function copyStillRunning(env, port) {
  const state = readState(env, port);
  const workerRecord = readWorkerRecord(env, port);
  const config = readConfig(env);
  if (!state && !workerRecord && !config) return null;
  const all = config?.machines ?? [];
  const unasked = [];
  const named = [];
  for (const host of new Set([state?.host, workerRecord?.copyHost].filter(Boolean))) {
    const machine = all.find(entry => entry.host === host);
    if (machine) named.push(machine);
    else unasked.push(`${host} (no longer in the test machines)`);
  }
  const machines = [...named, ...all.filter(machine => !named.includes(machine))];
  if (!machines.length) return 'no test computer could be asked whether the copy is still running';
  for (const machine of machines) {
    const look = await lookAt(machine, port);
    if (look.copy) return `the copy is still running on ${machine.label}; only the connection to it from here has closed`;
    if (!look.reachable) unasked.push(machine.label);
  }
  return unasked.length ? `${unasked.join(' and ')} could not be asked whether the copy is still running` : null;
}

/**
 * A stopped worker's node stays in its copy's list of nodes: the copy keeps a record of every worker that signed in, and
 * lists it as disconnected until the record is revoked. A worker made for a check is revoked with its stop, so the copy
 * lists nothing of it. Says what happened, plainly; `ok` is true without a revoke only when the copy is shown to have
 * stopped, and false whenever a copy that may still be there could not do it.
 */
async function revokeWorkerNode(port, nodeId, env, write) {
  const found = await firstPageOf(port);
  const running = found.refused ? await copyStillRunning(env, port) : null;
  if (found.refused && !running) {
    write(`dev-app: the copy on port ${port} does not answer and is not running, so there is no record of the worker's node ${nodeId} left to revoke.\n`);
    return { ok: true, revoked: false };
  }
  if (!found.page) {
    write(`dev-app: the worker's node ${nodeId} could not be revoked in the copy (${running ?? found.error}): run electronAPI.remoteNodeRevokeNode('${nodeId}') in it.\n`);
    return { ok: false, revoked: false };
  }
  const target = found.page;
  if (typeof WebSocket === 'undefined') {
    write(`dev-app: this Node has no WebSocket, so the worker's node ${nodeId} was not revoked in the copy: run electronAPI.remoteNodeRevokeNode('${nodeId}') in it.\n`);
    return { ok: false, revoked: false };
  }
  const id = JSON.stringify(nodeId);
  const done = await targetEvaluate(port, target.id, `(async () => {
    const api = window.electronAPI;
    if (!api || !api.remoteNodeRevokeNode || !api.remoteNodeList) return { error: 'the copy has no remote node controls' };
    const revoked = await api.remoteNodeRevokeNode(${id});
    if (!revoked || !revoked.success) return { error: 'the copy refused the revoke' };
    // The copy closes a dead worker's connection only after its own wait (about 30 seconds), and lists it until then.
    for (let tries = 0; ; tries += 1) {
      const listed = await api.remoteNodeList();
      if (!listed || !Array.isArray(listed.data)) return { error: 'the copy did not list its nodes' };
      if (!listed.data.some(row => row.id === ${id})) return { listed: false };
      if (tries >= ${REVOKE_WAIT_SECONDS}) return { listed: true };
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  })()`, (REVOKE_WAIT_SECONDS + 15) * 1000);
  if (done.value && done.value.listed === false) {
    write(`dev-app: the worker's node ${nodeId} was revoked in the copy and is no longer listed.\n`);
    return { ok: true, revoked: true };
  }
  const why = done.error ?? done.value?.error ?? 'the node is still listed';
  write(`dev-app: the worker's node ${nodeId} could not be revoked in the copy (${why}): run electronAPI.remoteNodeRevokeNode('${nodeId}') in it.\n`);
  return { ok: false, revoked: false };
}

/**
 * Waits until the copy lists the stand-in worker's default Claude sign-in as signed in, the sign-in a Plan Queue job
 * needs before it is placed there, and gives that entry, or `{ error }` saying what the copy showed instead.
 */
async function standInSignIn(port, nodeId) {
  const found = await firstPageOf(port);
  if (!found.page) return { error: found.refused ? 'the copy does not answer' : found.error };
  const target = found.page;
  if (typeof WebSocket === 'undefined') return { error: 'this Node has no WebSocket to ask the copy with' };
  const id = JSON.stringify(nodeId);
  const done = await targetEvaluate(port, target.id, `(async () => {
    const api = window.electronAPI;
    if (!api || !api.remoteNodeList) return { error: 'the copy has no remote node controls' };
    for (let tries = 0; ; tries += 1) {
      const listed = await api.remoteNodeList();
      if (!listed || !Array.isArray(listed.data)) return { error: 'the copy did not list its nodes' };
      const node = listed.data.find(row => row.id === ${id});
      const signIns = node && node.capabilities ? node.capabilities.signIns : undefined;
      const claude = Array.isArray(signIns) ? signIns.find(entry => entry.provider === 'claude' && entry.profileId === 'legacy') : undefined;
      if (claude && claude.state === 'signed-in') return { signIn: claude };
      const seen = !node ? 'the node is not listed' : !Array.isArray(signIns) ? 'the worker has reported no sign-ins'
        : claude ? 'Claude is ' + claude.state : 'the worker reported no Claude sign-in';
      if (tries >= ${STAND_IN_SIGN_IN_WAIT_SECONDS / 2}) return { error: seen + ' after ${STAND_IN_SIGN_IN_WAIT_SECONDS} seconds' };
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  })()`, (STAND_IN_SIGN_IN_WAIT_SECONDS + 15) * 1000);
  const signIn = done.value?.signIn;
  if (!signIn) return { error: done.error ?? done.value?.error ?? 'the copy gave no answer' };
  // Any other account means the worker read a real sign-in on the PC instead of its stand-in.
  if (signIn.identity !== STAND_IN_IDENTITY) return { error: 'Claude is signed in, but not as the stand-in\'s placeholder account' };
  return { signIn: { state: signIn.state, identity: signIn.identity } };
}

/**
 * What the copy shows of a worker running this checkout's program on the PC's own sign-ins: connected now, its Linear-run
 * and reply-only flags (null when it advertises none) and the state of each Claude sign-in, never the account's address.
 * A worker reports its sign-ins a little after it joins, so this waits for them; `claudeSignIns` is null when none came.
 * Gives `{ facts }` or `{ error }` saying what the copy showed instead.
 */
async function checkoutWorkerFacts(port, nodeId) {
  const found = await firstPageOf(port);
  if (!found.page) return { error: found.refused ? 'the copy does not answer' : found.error };
  const target = found.page;
  if (typeof WebSocket === 'undefined') return { error: 'this Node has no WebSocket to ask the copy with' };
  const id = JSON.stringify(nodeId);
  const done = await targetEvaluate(port, target.id, `(async () => {
    const api = window.electronAPI;
    if (!api || !api.remoteNodeList) return { error: 'the copy has no remote node controls' };
    for (let tries = 0; ; tries += 1) {
      const listed = await api.remoteNodeList();
      if (!listed || !Array.isArray(listed.data)) return { error: 'the copy did not list its nodes' };
      const node = listed.data.find(row => row.id === ${id});
      const connected = Boolean(node) && node.status === 'connected' && Date.now() - (node.lastHeartbeat ?? node.connectedAt ?? 0) < ${LIVE_NODE_HEARD_MS};
      const capabilities = (node && node.capabilities) || {};
      const signIns = Array.isArray(capabilities.signIns) ? capabilities.signIns.filter(entry => entry.provider === 'claude') : null;
      const last = tries >= ${STAND_IN_SIGN_IN_WAIT_SECONDS / 2};
      if (connected && (signIns || last)) {
        return { facts: {
          claudeLinearRun: capabilities.claudeLinearRun ?? null,
          claudeReplyOnly: capabilities.claudeReplyOnly ?? null,
          claudeSignIns: signIns && signIns.map(entry => ({ profileId: entry.profileId, state: entry.state })),
        } };
      }
      if (last) return { error: (node ? 'the copy no longer hears from the node (' + node.status + ')' : 'the node is not listed') + ' after ${STAND_IN_SIGN_IN_WAIT_SECONDS} seconds' };
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  })()`, (STAND_IN_SIGN_IN_WAIT_SECONDS + 15) * 1000);
  const facts = done.value?.facts;
  return facts ? { facts } : { error: done.error ?? done.value?.error ?? 'the copy gave no answer' };
}

/**
 * Waits until the copy itself lists the worker's node as connected right now: its status is connected and the copy heard
 * from it a moment ago. The worker's own answer cannot say this (a worker that is still running may have lost its link
 * since it registered), and the copy's server takes only encrypted connections, so a live node there is on the verified
 * link. With `wantBrowser` it also waits for what a worker with a test browser reports: browser automation, the extension
 * relay, a test browser that is running and its harmless local sign-in tab shared with the gateway (a refused or failed
 * browser or tab ends the wait at once with the worker's own reason). The shared state is set once and kept, so it also
 * needs the relay's native-host registration ok or repaired now, and the copy's own Browser Gateway health to show a request
 * from the extension that reached the copy after everything else was ready, on a channel it calls fresh with commands
 * deliverable. The worker's own relay contact time is no proof: the relay stamps it before forwarding, so it moves on while
 * nothing reaches the copy (relay_not_forwarding). The poll's age is measured on the copy's clock, so comparing it with the
 * copy's time when everything else became ready mixes no clocks, and a request from before the registration recovered does
 * not count. The extension asks the copy for work about every 10 seconds, so a working browser shows one well inside the wait.
 * Gives `{ node }` (with `testBrowser: { state, sharedTab, extensionVersion, channelState, commandsDeliverable }` then) or
 * `{ error }` saying what the copy showed instead.
 */
async function liveWorkerNode(port, nodeId, wantBrowser = false) {
  const found = await firstPageOf(port);
  if (!found.page) return { error: found.refused ? 'the copy does not answer' : found.error };
  const target = found.page;
  if (typeof WebSocket === 'undefined') return { error: 'this Node has no WebSocket to ask the copy with' };
  const id = JSON.stringify(nodeId);
  const waitSeconds = wantBrowser ? BROWSER_NODE_WAIT_SECONDS : LIVE_NODE_WAIT_SECONDS;
  const done = await targetEvaluate(port, target.id, `(async () => {
    const api = window.electronAPI;
    if (!api || !api.remoteNodeList) return { error: 'the copy has no remote node controls' };
    let seen = 'the node is not listed';
    // The copy's time at the first listing where everything but a request reaching the copy is ready; null until then.
    let baseline = null;
    for (let tries = 0; ; tries += 1) {
      const listedAt = Date.now();
      const listed = await api.remoteNodeList();
      if (!listed || !Array.isArray(listed.data)) return { error: 'the copy did not list its nodes' };
      const node = listed.data.find(row => row.id === ${id});
      if (node) {
        const heardAgo = Date.now() - (node.lastHeartbeat ?? node.connectedAt ?? 0);
        const browser = node.extensionRelay && node.extensionRelay.testBrowser;
        if (${wantBrowser} && browser && (browser.state === 'refused' || browser.state === 'failed')) {
          return { error: 'the worker test browser is ' + browser.state + ': ' + String(browser.reason ?? 'no reason given').slice(0, 120) };
        }
        const tab = browser && browser.sharedTab;
        if (${wantBrowser} && tab && tab.state === 'failed') return { error: 'the worker test browser could not share its sign-in tab: ' + String(tab.reason ?? 'no reason given').slice(0, 120) };
        const relay = node.extensionRelay ?? {};
        const registered = relay.registration === 'ok' || relay.registration === 'repaired';
        const browserUp = node.hasBrowserMcp === true && node.hasExtensionRelay === true && browser && browser.state === 'running' && tab && tab.state === 'shared';
        const restReady = node.status === 'connected' && heardAgo < ${LIVE_NODE_HEARD_MS} && browserUp && registered;
        if (!restReady) baseline = null;
        else if (baseline === null) baseline = listedAt;
        // What the copy's Browser Gateway says of the channel to this node: read only once everything else is ready.
        let channel = null;
        if (${wantBrowser} && restReady) {
          const askedAt = Date.now();
          const health = api.browserGetHealth ? await api.browserGetHealth() : null;
          // The IPC answer wraps the gateway's own result, whose data is the health report.
          const report = health && health.success && health.data ? health.data.data : null;
          const rows = report && report.remoteExtensions && report.remoteExtensions.nodes;
          const row = Array.isArray(rows) ? rows.find(entry => entry.nodeId === ${id}) : undefined;
          // The age was taken in the copy after askedAt, so askedAt minus it is never later than the request itself.
          channel = !Array.isArray(rows) ? { unread: true }
            : !row ? { unlisted: true }
            : { state: row.channelState, deliverable: row.commandsDeliverable === true, reason: row.commandsUndeliverableReason,
              pollAt: typeof row.coordinatorPollAgeMs === 'number' ? askedAt - row.coordinatorPollAgeMs : undefined };
        }
        const channelUp = channel !== null && channel.state === 'fresh' && channel.deliverable === true;
        const reached = channelUp && channel.pollAt !== undefined && channel.pollAt > baseline;
        const browserReady = !${wantBrowser} || (restReady && reached);
        if (node.status === 'connected' && heardAgo < ${LIVE_NODE_HEARD_MS} && browserReady) {
          return { node: { status: node.status, platform: node.platform ?? null, ...(${wantBrowser} ? { testBrowser: { state: browser.state, sharedTab: tab.state, extensionVersion: relay.extensionVersion ?? null, channelState: channel.state, commandsDeliverable: true } } : {}) } };
        }
        seen = node.status !== 'connected' ? 'the node is ' + node.status
          : heardAgo >= ${LIVE_NODE_HEARD_MS} ? 'the copy last heard from the node ' + Math.round(heardAgo / 1000) + ' seconds ago'
          : !browserUp ? 'the worker test browser is ' + (browser ? browser.state : 'not reported') + ', its sign-in tab ' + (tab ? tab.state : 'not reported') + ' (browser automation ' + (node.hasBrowserMcp ? 'reported' : 'not reported') + ', extension relay ' + (node.hasExtensionRelay ? 'on' : 'off') + ')'
          : !registered ? 'the extension relay registration is ' + String(relay.registration ?? 'not reported') + (relay.registrationError ? ' (' + String(relay.registrationError).slice(0, 120) + ')' : '')
          : channel.unread ? "the copy's browser health could not be read"
          : channel.unlisted ? "the copy's browser health does not list the node's extension channel"
          : !channelUp ? "the copy's browser health says the extension channel is " + String(channel.state ?? 'not reported') + ' with commands ' + (channel.deliverable ? 'deliverable' : 'not deliverable' + (channel.reason ? ' (' + String(channel.reason).slice(0, 120) + ')' : ''))
          : channel.pollAt === undefined ? 'no request from the extension has reached the copy'
          : 'no request from the extension has reached the copy since the registration and the test browser were ready';
      }
      if (tries >= ${waitSeconds / 2}) return { error: seen + ' after ${waitSeconds} seconds' };
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  })()`, (waitSeconds + 15) * 1000);
  const node = done.value?.node;
  return node ? { node } : { error: done.error ?? done.value?.error ?? 'the copy gave no answer' };
}

/**
 * Whether the copy still holds the piped pairing token unused, with long enough left. Otherwise the copy only refuses it once
 * the worker runs on the PC ("Invalid or expired pairing token"), which says nothing of why. Only the token's SHA-256 goes to
 * the copy, which compares it with the hashes of its own unused tokens. `{ ok: true }` or `{ error }`, in plain words.
 */
async function pairingTokenHeld(port, token) {
  const found = await firstPageOf(port);
  if (!found.page) return { error: `${found.refused ? 'the copy does not answer' : found.error}, so the pairing token could not be checked` };
  const target = found.page;
  if (typeof WebSocket === 'undefined') return { error: 'this Node has no WebSocket, so the pairing token could not be checked with the copy' };
  const digest = JSON.stringify(crypto.createHash('sha256').update(token).digest('hex'));
  const done = await targetEvaluate(port, target.id, `(async () => {
    const api = window.electronAPI;
    if (!api || !api.remoteNodeListPairings) return { error: 'the copy has no remote node controls' };
    const listed = await api.remoteNodeListPairings();
    if (!listed || !Array.isArray(listed.data)) return { error: 'the copy did not list its pairing tokens' };
    for (const pairing of listed.data) {
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(pairing.token))));
      if (Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('') === ${digest}) return { held: true, expiresAt: pairing.expiresAt };
    }
    return { held: false };
  })()`, CDP_LIMIT_MS);
  const value = done.value;
  if (!value || value.error || typeof value.held !== 'boolean') {
    return { error: `the pairing token could not be checked with the copy: ${done.error ?? value?.error ?? 'it gave no answer'}` };
  }
  if (!value.held) {
    return { error: `the copy on port ${port} holds no unused pairing token matching the one piped in. Issue one in this copy `
      + '(electronAPI.remoteNodeIssuePairing) and pipe only its token, the bare text with no quotes or JSON around it; a token '
      + 'that was used, has run out or came from another Harness is refused the same way' };
  }
  const left = Math.floor((Number(value.expiresAt) - Date.now()) / 1000);
  if (!(left >= TOKEN_MARGIN_SECONDS)) {
    return { error: `the pairing token piped in runs out in ${Math.max(left, 0)} seconds, too soon for the worker to register with it. `
      + `Issue one that lasts at least ${TOKEN_MARGIN_SECONDS} seconds (without ttlMs it lasts an hour)` };
  }
  return { ok: true };
}

/** The record that a copy on another computer may have a worker on the PC, kept here until that worker is confirmed stopped. */
function workerRecordFile(env, port) {
  return path.join(stateDir(env), `${port}.worker.json`);
}

function readWorkerRecord(env, port) {
  try {
    const record = JSON.parse(fs.readFileSync(workerRecordFile(env, port), 'utf8'));
    return typeof record?.host === 'string' ? record : null;
  } catch {
    return null;
  }
}

/**
 * The Tailscale address a worker on another computer reaches the copy's coordinator at, asked of the copy's own computer: it
 * names its address and proves the port accepts connections on it. Null, after saying why, when it cannot. The address is
 * checked here too, as it goes to the PC.
 */
async function coordinatorAddress(copyOn, port, coordinatorPort, write) {
  const { script, sent: placed } = await sendScript(copyOn, null);
  if (placed.code !== 0 || placed.timedOut) {
    write(`dev-app: ${copyOn.label} could not be reached\n`);
    return null;
  }
  const ran = await sshCommand(copyOn, `bash ${script} devapp-coordinator ${port} ${coordinatorPort}`, { timeoutMs: PROBE_LIMIT_MS });
  const result = ran.code !== 0 || ran.timedOut ? null : resultOf(ran.stdout);
  if (result?.status === 'listening' && TAILNET_ADDRESS.test(result.address ?? '')) return result.address;
  const why = !result ? `${copyOn.label} gave no answer` : result.status === 'listening' ? 'it did not give a Tailscale address' : result.reason;
  write(`dev-app: a worker on the PC cannot join the copy on ${copyOn.label}: ${why}\n`);
  return null;
}

/** The text a worker may be given to trust: one certificate that is a certificate authority, as base64 of its PEM. */
function validCaCertificate(base64) {
  if (typeof base64 !== 'string' || !/^[A-Za-z0-9+/=]{100,12000}$/.test(base64)) return false;
  const pem = Buffer.from(base64, 'base64').toString('utf8');
  if ((pem.match(/-----BEGIN /g) ?? []).length !== 1 || !/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----\r?\n?$/.test(pem)) return false;
  try { return new crypto.X509Certificate(pem).ca === true; } catch { return false; }
}

/**
 * The copy's own proof that its coordinator answers TLS the copy's disposable authority verifies for `address`, and that
 * authority's public certificate (base64 PEM); null, after saying why, when it cannot be had. Run in the copy's checkout
 * on its computer (disposable-worker.js check-link): nothing secret is read and nothing is started.
 */
async function verifiedLink(copyOn, port, coordinatorPort, address, write) {
  const { script, sent: placed } = await sendScript(copyOn, null);
  if (placed.code !== 0 || placed.timedOut) {
    write(`dev-app: ${copyOn.label} could not be reached\n`);
    return null;
  }
  const command = `node scripts/remote-checks/disposable-worker.js check-link --port ${port} --coordinator-port ${coordinatorPort} --tailnet-address ${address}`;
  const ran = await sshCommand(copyOn, `bash ${script} devapp-shell ${port}`, { input: `${command}\n`, timeoutMs: PROBE_LIMIT_MS });
  const line = ran.stdout.split('\n').filter(row => row.startsWith(LINK_RECEIPT_PREFIX)).pop();
  let receipt = null;
  try { receipt = line ? JSON.parse(line.slice(LINK_RECEIPT_PREFIX.length)) : null; } catch { /* handled below */ }
  if (ran.code === 0 && !ran.timedOut && receipt?.verifiedTls === true && receipt.address === address && validCaCertificate(receipt.ca)) return receipt.ca;
  const said = ran.stdout.split('\n').filter(row => row.startsWith('disposable-worker:')).pop();
  const why = ran.timedOut ? 'it gave no answer in time' : said ? said.slice('disposable-worker:'.length).trim().replace(/[^\x20-\x7e]/g, ' ').slice(0, 300) : 'it gave no usable answer';
  write(`dev-app: the link to the copy on ${copyOn.label} is not verified TLS, so no worker was started: ${why}\n`);
  return null;
}

/** The commit of the checkout at `root` and whether it holds changes beyond it, or null when git could not say (the reason is written). */
function readCheckoutState(write, root) {
  const git = (...args) => execFileSync('git', args, {
    cwd: root, encoding: 'utf8', env: cleanGitEnv(), stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  try {
    return { commit: git('rev-parse', 'HEAD'), uncommittedChanges: git('status', '--porcelain') !== '' };
  } catch (err) {
    write(`dev-app: git could not say which commit this checkout is at, so no worker was started: ${String(err.stderr || err.message).trim().slice(0, 200)}\n`);
    return null;
  }
}

/** The build id the worker program is built with, replaced afterwards by one named from its content (`nameBuildByContent`). */
const PENDING_BUILD_ID = 'checkout-build-id-pending';

/**
 * The worker program as built with PENDING_BUILD_ID, with that id replaced by one named from these bytes. A build embeds an id
 * that is otherwise new each time, so two builds of the same checkout would differ and the PC would replace a running worker
 * of this very build instead of joining it; another build still gets another id, which the relay and its native host compare.
 * Throws when the build does not carry the pending id.
 */
function nameBuildByContent(built) {
  const text = built.toString('latin1');
  if (!text.includes(PENDING_BUILD_ID)) throw new Error('the built worker program does not carry its build id');
  const id = `checkout-${crypto.createHash('sha256').update(built).digest('hex').slice(0, 16)}`;
  return Buffer.from(text.replaceAll(PENDING_BUILD_ID, id), 'latin1');
}

/**
 * The worker program built from the checkout at `root`, gzipped, or null when it could not be built (the reason is written).
 * Built the way the worker's own updater builds it (build-worker-agent.ts with AIO_WORKER_BUILD_OUTFILE), into a folder
 * of its own that is removed again, so nothing in the checkout is touched but its ignored dist/worker-tools. The same
 * checkout gives the same bytes (`nameBuildByContent`).
 */
function buildWorkerBundle(write, root) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'aio-worker-bundle-'));
  const outfile = path.join(folder, 'worker-agent', 'index.js');
  try {
    write('dev-app: building the worker program from this checkout for the disposable worker\n');
    execFileSync(process.execPath, [path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'build-worker-agent.ts'], {
      cwd: root, env: { ...process.env, AIO_WORKER_BUILD_OUTFILE: outfile, AIO_WORKER_FIXED_BUILD_ID: PENDING_BUILD_ID }, stdio: ['ignore', 'ignore', 'pipe'], timeout: WORKER_BUILD_LIMIT_MS,
    });
    return zlib.gzipSync(nameBuildByContent(fs.readFileSync(outfile)), { level: 9 });
  } catch (err) {
    const detail = String(err.stderr || err.message).trim().split('\n').slice(-3).join(' ').slice(0, 300);
    write(`dev-app: the worker program could not be built from this checkout: ${detail}\n`);
    return null;
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * The browser extension folder (resources/browser-extension) of the checkout at `root` as a gzipped tar, or null when it could
 * not be packed (the reason is written). A worker with a test browser loads a private copy of it, so the extension under test is
 * the one in that checkout, never the one installed on the PC. Hidden files are left out (the far side refuses them); ustar and
 * COPYFILE_DISABLE keep macOS metadata out of the archive, and the gzip is made here so the same folder packs the same way.
 */
function packBrowserExtension(write, root) {
  const folder = path.join(root, 'resources', 'browser-extension');
  try {
    const names = fs.readdirSync(folder).filter(name => !name.startsWith('.')).sort();
    if (!names.includes('manifest.json')) throw new Error(`${folder} has no manifest.json`);
    const packed = execFileSync('tar', ['-cf', '-', '--format=ustar', '-C', folder, ...names], {
      env: { ...process.env, COPYFILE_DISABLE: '1' }, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024,
    });
    return zlib.gzipSync(packed, { level: 9 });
  } catch (err) {
    const detail = String(err.stderr || err.message).trim().split('\n').slice(-3).join(' ').slice(0, 300);
    write(`dev-app: the browser extension of this checkout could not be packed: ${detail}\n`);
    return null;
  }
}

async function workerStart({ options, env, write, secretInput, buildBundle, packExtension, checkoutState, cwd, commonDir }) {
  const { port, coordinatorPort, codexLoginIdentity } = options;
  const standInSeconds = options.claudeStandIn ? options.standInSeconds ?? DEFAULT_STAND_IN_SECONDS : null;
  // A stand-in worker runs the checkout's worker program: the one installed on the PC may predate its isolation from the PC's real sign-ins.
  // So does a worker with a test browser: only the checkout knows how to give it a host name of its own. --checkout-program
  // asks for the program alone, on the PC's own sign-ins. Whichever it is, the program, the stand-in and the extension all come
  // from the caller's checkout, as `start` sends the copy's, so the copy and its worker are one build even when this script is
  // the main folder's; the receipt names that checkout's commit. This script and remote-run.sh are the tool, not what is tested.
  const ownProgram = standInSeconds !== null || options.testBrowser || options.checkoutProgram;
  const root = ownProgram ? harnessRoot(cwd, commonDir) : null;
  if (ownProgram && !root) throw new UsageError('run it from inside a Harness checkout (the main checkout or a queue worktree)');
  const source = root ? checkoutState(write, root) : null;
  if (root && !source) return 1;
  // Read before anything is sent, so a checkout with no stand-in fails here, plainly, and not on the PC.
  let standIn = null;
  if (standInSeconds !== null) {
    try {
      standIn = fs.readFileSync(path.join(root, STAND_IN_FILE)).toString('base64');
    } catch (err) {
      write(`dev-app: the stand-in Claude of the checkout at ${root} could not be read, so no worker was started: ${err.message}\n`);
      return 1;
    }
  }
  const bundle = ownProgram ? buildBundle(write, root) : null;
  if (ownProgram && !bundle) return 1;
  // Its test browser loads that checkout's extension too; the Windows side answers with the hash of the archive it was sent.
  const extension = options.testBrowser ? packExtension(write, root) : null;
  if (options.testBrowser && !extension) return 1;
  const extensionSha256 = extension && crypto.createHash('sha256').update(extension).digest('hex');
  const found = await windowsMachineFor(env, port, true, write, true);
  if (!found) return 1;
  const { machine, copyOn, copyJob } = found;
  if (options.tls && !copyOn) {
    write('dev-app: --tls is for a copy on the test Mac (start it with --mac): a copy on the PC is reached over that computer\'s own loopback, where there is no certificate to verify.\n');
    return 1;
  }
  // Asked before the token is read: a copy that cannot be reached takes nothing from the pipe.
  const address = copyOn ? await coordinatorAddress(copyOn, port, coordinatorPort, write) : null;
  if (copyOn && !address) return 1;
  // The copy proves its link to that address is verified TLS before the PC is asked anything; its authority's public certificate comes back with the proof.
  const authority = options.tls ? await verifiedLink(copyOn, port, coordinatorPort, address, write) : null;
  if (options.tls && !authority) return 1;
  const token = await readSecretPipe(secretInput, 15_000, 'The pairing token');
  try {
    // The pipe's own bytes, minus a trailing newline: the secret is never made into a string here.
    let end = token.length;
    while (end > 0 && [0x0a, 0x0d, 0x20].includes(token[end - 1])) end -= 1;
    // A stand-in start has taken a minute to build by now, and the copy answers its debugging port (the sign-in wait below
    // needs it too), so the token is checked with the copy before the PC is asked anything.
    const held = bundle === null ? null : await pairingTokenHeld(port, token.subarray(0, end));
    if (held?.error) {
      write(`dev-app: no worker was started: ${held.error}.\n`);
      return 1;
    }
    const { script, sent: placed } = await sendScript(machine, null);
    if (placed.code !== 0 || placed.timedOut) {
      write(`dev-app: ${machine.label} could not be reached\n`);
      return 1;
    }
    const started = new Date().toISOString();
    // Names this start's worker on the PC, so a stop that names it never reaches a newer start's worker on the port.
    const workerId = crypto.randomBytes(16).toString('hex');
    // Recorded before anything starts, so a stop of the copy finds the worker even when this start is cut off. It names the
    // copy by its job id, so a stop of another copy on the port leaves this worker alone (see stopLinkedWorker), and the
    // worker by its id.
    const own = copyOn ? {
      host: machine.host, copyHost: copyOn.host, ...(typeof copyJob === 'string' && JOB_ID.test(copyJob) ? { copyJob } : {}), workerId, port, startedAt: started,
    } : null;
    if (own && !await recordWorker(env, port, own)) {
      write(`dev-app: the lock on port ${port}'s record here could not be taken, so no worker was started.\n`);
      return 1;
    }
    // A stop that ran while this start was on its way to the PC found the earlier start's worker there and put its record
    // back, or removed it (see stopWorker); the PC may have taken this start since. So once the PC has answered, unless
    // this start's worker is known gone, the record names it again.
    const recordAgain = async () => {
      if (own && !await recordWorker(env, port, own)) {
        write(`dev-app: the lock on port ${port}'s record here could not be taken to check it still names this start's worker; its record is ${workerRecordFile(env, port)}.\n`);
      }
    };
    write(`dev-app: starting a disposable Windows worker on ${machine.label} for the copy on port ${port}${copyOn ? ` on ${copyOn.label}, at ${address}${authority ? ', over verified TLS' : ''}` : ''}\n`);
    // The pipe's lines in order: the token, the stand-in Claude (stand-in only), the worker program (stand-in, test browser or
    // --checkout-program), the browser extension (test browser only), the authority's public certificate (--tls only).
    const input = Buffer.concat([token.subarray(0, end), Buffer.from(`\n${standIn === null ? '' : `${standIn}\n`}${bundle === null ? '' : `${bundle.toString('base64')}\n`}`
      + `${extension === null ? '' : `${extension.toString('base64')}\n`}${authority === null ? '' : `${authority}\n`}`)]);
    // In order: the Codex sign-in account, the coordinator's address, the stand-in's work time, remote checks, verified TLS, test browser, checkout program;
    // `-` stands for none, and what none follows is left off.
    const positional = [codexLoginIdentity ?? '-', address ?? '-', standInSeconds === null ? '-' : String(standInSeconds), options.remoteChecks ? 'linux-space' : '-', authority ? 'tls' : '-', options.testBrowser ? 'test-browser' : '-', options.checkoutProgram ? 'checkout-program' : '-'];
    while (positional.length && positional[positional.length - 1] === '-') positional.pop();
    const extra = positional.length ? ` ${positional.join(' ')}` : '';
    const ran = await sshCommand(machine, `bash ${script} devapp-worker-start ${port} ${coordinatorPort} ${workerId}${extra}`, { input, timeoutMs: options.testBrowser ? WORKER_BROWSER_LIMIT_MS : WORKER_LIMIT_MS });
    input.fill(0);
    const result = resultOf(ran.stdout);
    if (ran.code !== 0 || ran.timedOut || !result) {
      // The far script cleans up after itself when it is cut off, but the line to it may be what failed, so ask again.
      const clean = await undoWorkerStart({ machine, script, port, workerId, own, env, write });
      write(`dev-app: the worker's start on ${machine.label} gave no answer${ran.timedOut ? ' in time' : ''}. `
        + (clean ? 'What it left was removed.\n'
          : `Its clean-up could not be confirmed: run worker-stop --port ${port}. If ${machine.label} stays unreachable it is removed when the copy stops${copyOn ? ' or, at the latest, 4 hours after it started' : ''}.\n`));
      return 1;
    }
    const replaced = await revokeReplacedNodes(port, result, env, write);
    if (result.status !== 'ready') {
      // A start the far side cut off (its own time bound, while this side still listens) answers with the facts of the stop that undid it.
      write(`dev-app: the Windows worker did not start: ${result.reason}${result.folderGone === false || result.processGone === false ? ' (its clean-up could not be confirmed: run worker-stop)' : ''}`
        + `${result.installedRelayUnchanged === false ? ' (the real workers\' browser registrations changed while it ran)' : ''}\n`);
      if (result.nodeId) await revokeWorkerNode(port, result.nodeId, env, write);
      if (!(result.processGone === true && result.folderGone === true)) await recordAgain();
      return 1;
    }
    await recordAgain();
    // A start that came up but cannot be used ends here. With a test browser it undoes itself (stops the worker, removes its folder
    // and registry entry, revokes its node): a browser and a registry entry on the PC that nothing would use must not stay. A worker
    // without one stays for its owner to look at.
    const notUsable = async (reason) => {
      if (!options.testBrowser) {
        write(`dev-app: ${reason}. The worker is still there; stop it with: node ${__filename} worker-stop --port ${port}\n`);
        return 1;
      }
      const clean = await undoWorkerStart({ machine, script, port, workerId, own, nodeId: result.nodeId, env, write });
      write(`dev-app: ${reason}. ${clean ? 'The worker was stopped, its folder and registry entry removed and its node revoked.'
        : `Its clean-up could not be confirmed: run worker-stop --port ${port}.`}\n`);
      return 1;
    };
    // Only the Windows side can say the worker registered over the encrypted address, so a start that asked for it is not a success without that answer.
    const linkUrl = `wss://${address}:${coordinatorPort}`;
    if (options.tls && !(result.tls === true && result.tlsEnforced === true && result.coordinatorUrl === linkUrl)) {
      return notUsable(`the Windows worker started but did not report a verified link at ${linkUrl} that it proved it enforces (it said ${JSON.stringify(result.coordinatorUrl ?? null)})`);
    }
    // The worker's own answer can come from a registration that has since dropped, so the copy has to show the node connected now.
    let live = null;
    if (options.tls || options.testBrowser) {
      live = await liveWorkerNode(port, result.nodeId, options.testBrowser);
      if (live.error) {
        return notUsable(`the copy does not show the Windows worker ${options.testBrowser ? 'connected with a running test browser that reaches it' : 'connected over verified TLS'}: ${live.error}`);
      }
    }
    // The real workers' registry entries must be what they were before the fixture touched anything; the Windows side read them before and after.
    // Its browser must load the extension sent from this checkout: the Windows side names the hash of the archive it was sent.
    if (options.testBrowser && !(result.testBrowser === true && result.installedRelayUnchanged === true && Array.isArray(result.hostKeys) && result.hostKeys.length === 1
      && result.extensionSha256 === extensionSha256)) {
      return notUsable(`the Windows worker started with a test browser but its own answer is not the expected one (testBrowser ${JSON.stringify(result.testBrowser ?? null)}, `
        + `installedRelayUnchanged ${JSON.stringify(result.installedRelayUnchanged ?? null)}, host entries ${JSON.stringify(result.hostKeys ?? null)}, `
        + `extension ${JSON.stringify(result.extensionSha256 ?? null)} where this checkout sent ${extensionSha256})`);
    }
    // Unreleased code on the PC's own sign-ins: the Windows side must say it runs that program and left the real workers alone.
    if (options.checkoutProgram && !(result.checkoutProgram === true && result.installedRelayUnchanged === true)) {
      write(`dev-app: the Windows worker started but its own answer is not the expected one (checkoutProgram ${JSON.stringify(result.checkoutProgram ?? null)}, `
        + `installedRelayUnchanged ${JSON.stringify(result.installedRelayUnchanged ?? null)}). The worker is still there; stop it with: node ${__filename} worker-stop --port ${port}\n`);
      return 1;
    }
    write(`dev-app: the Windows worker "${result.name}" (node ${result.nodeId}) is connected to the copy on port ${port}${options.tls ? ` over verified TLS at ${linkUrl}` : ''}. Its workspace `
      + `is ${result.workspace}. Stop it with: node ${__filename} worker-stop --port ${port}\n`);
    // The stand-in is only of use once the copy sees its Claude sign-in: the Plan Queue places no job before that.
    const claude = standInSeconds === null ? null : await standInSignIn(port, result.nodeId);
    if (claude?.error) return notUsable(`the copy does not show the stand-in worker signed in to Claude: ${claude.error}`);
    if (claude) write(`dev-app: the copy shows the worker signed in to Claude as ${claude.signIn.identity}, so the Plan Queue can place jobs there.\n`);
    const checkout = options.checkoutProgram ? await checkoutWorkerFacts(port, result.nodeId) : null;
    if (checkout?.error) {
      write(`dev-app: the copy does not show the Windows worker connected: ${checkout.error}. The worker is still there; `
        + `stop it with: node ${__filename} worker-stop --port ${port}\n`);
      return 1;
    }
    if (checkout) {
      write(checkout.facts.claudeSignIns
        ? `dev-app: Claude sign-ins on the worker: ${checkout.facts.claudeSignIns.map(entry => `${entry.profileId} ${entry.state}`).join(', ') || 'none'}.\n`
        : `dev-app: the worker had not reported its Claude sign-ins after ${STAND_IN_SIGN_IN_WAIT_SECONDS} seconds.\n`);
    }
    write(`AIO_DEV_APP_WORKER_RECEIPT ${JSON.stringify({
      computer: computerName(machine), port, startedAt: started, joined: result.joined, nodeId: result.nodeId, name: result.name,
      ...(replaced ? { replacedNodeIds: replaced.ids, replacedNodeRevoked: replaced.revoked } : {}),
      workspace: result.workspace, folder: result.folder, codexLoginPolicy: result.codexLoginPolicy === true, remoteChecks: result.remoteChecks === true,
      ...(standInSeconds === null ? {} : { claudeStandIn: result.claudeStandIn === true, standInSeconds, claudeSignIn: claude.signIn }),
      ...(copyOn ? { copyComputer: computerName(copyOn), coordinatorAddress: address } : {}),
      ...(options.tls ? { verifiedTls: true, coordinatorUrl: linkUrl, copyShowsNodeConnected: true } : {}),
      ...(options.testBrowser ? { testBrowser: { ...live.node.testBrowser, signedIn: false, hostEntry: result.hostKeys[0], installedRelayUnchanged: true, extensionSha256, copyShowsNodeConnected: true } } : {}),
      ...(bundle ? { checkoutProgram: { ...source, bundleSha256: crypto.createHash('sha256').update(bundle).digest('hex') } } : {}),
      ...(checkout ? { ...checkout.facts, installedRelayUnchanged: true, copyShowsNodeConnected: true } : {}),
    })}\n`);
    // The new worker is kept, but a start that leaves an earlier worker's node listed is not a success.
    if (replaced && !replaced.ok) {
      write(`dev-app: the new worker (node ${result.nodeId}) is running, but ${replaced.listed.length === 1 ? `the earlier worker's node ${replaced.listed[0]} is` : `the earlier workers' nodes ${replaced.listed.join(', ')} are`} still listed in the copy. `
        + `Remove ${replaced.listed.length === 1 ? 'it' : 'each'} with ${replaced.listed.map(id => `electronAPI.remoteNodeRevokeNode('${id}')`).join(' and ')} in the copy; worker-stop --port ${port} also tries again when it stops the new worker.\n`);
      return 1;
    }
    return 0;
  } finally {
    token.fill(0);
  }
}

/**
 * Asks the far script to stop a port's worker and remove its folder; its answer, or null when there was none. With
 * `workerId` only the worker of the start that made that id goes: the far script answers "left" for another start's, and
 * "none" when none of that start is there. A start that was just cut off is still being undone there and holds the
 * worker's lock, so a "busy" answer is asked again.
 */
async function stopRemoteWorker(machine, script, port, workerId) {
  for (let attempt = 1; ; attempt += 1) {
    const ran = await sshCommand(machine, `bash ${script} devapp-worker-stop ${port}${workerId ? ` ${workerId}` : ''}`, { timeoutMs: WORKER_LIMIT_MS });
    const result = ran.code !== 0 || ran.timedOut ? null : resultOf(ran.stdout);
    if (result?.status !== 'busy' || attempt >= WORKER_STOP_ATTEMPTS) return result;
    await sleep(WORKER_STOP_PAUSE_MS);
  }
}

/**
 * Whether a far stop answer shows the worker gone: its processes, and its folder with its own test host registry entry
 * (`folderGone` covers both). A change to the real workers' entries is never clean.
 */
function workerStopClean(result) {
  return result?.status === 'stopped' && result.processGone === true && result.folderGone === true && result.installedRelayUnchanged !== false;
}

/**
 * An earlier worker for this port that the PC ended to make a later one (another build, say) stays listed in the copy,
 * disconnected, until it is revoked; nothing on the PC knows it once its folder is gone, so every start's and stop's answer names
 * each such node (`replacedNodeIds`) until the copy goes (the PC cannot tell that an answer it wrote arrived here, and a node
 * revoked again stays revoked). Revokes them all: null when the answer names none, else the nodes, whether every one is
 * confirmed revoked, and those that may still be listed (`ok` only when there are none).
 */
async function revokeReplacedNodes(port, result, env, write) {
  const ids = Array.isArray(result?.replacedNodeIds)
    ? [...new Set(result.replacedNodeIds.filter(id => typeof id === 'string' && id !== '' && id !== result.nodeId))] : [];
  if (!ids.length) return null;
  const listed = [];
  let revoked = true;
  for (const id of ids) {
    const one = await revokeWorkerNode(port, id, env, write);
    revoked &&= one.revoked;
    if (!one.ok) listed.push(id);
  }
  return { ids, ok: listed.length === 0, revoked, listed };
}

/**
 * Undoes a worker start that is of no use: asks the far script to stop this start's worker (`workerId`) and remove its folder,
 * revokes its node in the copy (the one the stop read, else `nodeId` from the start's answer) and any earlier workers' nodes
 * the stop names. Once all are done the record that a copy elsewhere has this worker (`own`) goes, while it is still that one;
 * otherwise it names this start's worker again (see recordAgain in workerStart). True when the worker is confirmed gone and revoked.
 */
async function undoWorkerStart({ machine, script, port, workerId, own = null, nodeId = null, env, write }) {
  const cleared = await stopRemoteWorker(machine, script, port, workerId);
  const node = cleared?.nodeId ?? nodeId;
  const revoked = node ? await revokeWorkerNode(port, node, env, write) : { ok: true };
  const replaced = await revokeReplacedNodes(port, cleared, env, write);
  const clean = workerStopClean(cleared) && revoked.ok && (replaced?.ok ?? true);
  if (own) {
    const unlocked = clean ? await replaceWorkerRecord(env, port, own) === 'unlocked' : !await recordWorker(env, port, own);
    if (unlocked) write(`dev-app: the lock on port ${port}'s record here could not be taken to bring it up to date; its record is ${workerRecordFile(env, port)}.\n`);
  }
  // Said here and nowhere else: once this answer has reached this side the far script forgets the change, so a later worker-stop cannot repeat it.
  if (cleared?.installedRelayUnchanged === false) {
    write(`dev-app: stopping the worker found that the real workers' browser registrations on ${machine.label} changed while it ran (worker-stop will not report this again).\n`);
  }
  return clean;
}

/**
 * Replaces this computer's record that a copy elsewhere has a worker with `next`, or removes it when `next` is null, under
 * the record's lock, only while it is still `chosen`, the record read before a remote call (the same worker id, or the
 * same record when it has none), so a newer start's record stays. 'done' (also when there was none to remove), 'kept', or
 * 'unlocked'.
 */
async function replaceWorkerRecord(env, port, chosen, next = null) {
  const outcome = await underRecordLock(env, port, () => {
    const current = readWorkerRecord(env, port);
    if (!current) return next ? 'kept' : 'done';
    const same = WORKER_ID.test(chosen?.workerId ?? '') ? current.workerId === chosen.workerId : JSON.stringify(current) === JSON.stringify(chosen);
    if (!same) return 'kept';
    if (next) fs.writeFileSync(workerRecordFile(env, port), `${JSON.stringify(next)}\n`);
    else fs.rmSync(workerRecordFile(env, port), { force: true });
    return 'done';
  });
  return outcome.held ? outcome.value : 'unlocked';
}

/**
 * Records that a copy elsewhere has a worker, `own`, under the record's lock, over the current record, which it keeps as
 * `replaces` (and so every earlier one), unless that record or one it replaced already names `own`'s worker. Until the PC
 * has taken a start, the worker there is still an earlier start's, which a stop then finds by the id the PC names (see
 * stopWorker). The PC names only the last start it took, so an entry whose worker has since been replaced is never
 * matched, and the chain needs no trimming. False when the lock could not be taken.
 */
async function recordWorker(env, port, own) {
  const outcome = await underRecordLock(env, port, () => {
    const current = readWorkerRecord(env, port);
    if (current?.workerId === own.workerId || replacedWorkerRecord(current, own.workerId)) return;
    fs.writeFileSync(workerRecordFile(env, port), `${JSON.stringify({ ...own, ...(current ? { replaces: current } : {}) })}\n`);
  });
  return outcome.held;
}

/** The record of an earlier start that `record` replaced (see workerStart) whose worker has the id `workerId`, or null. */
function replacedWorkerRecord(record, workerId) {
  if (!WORKER_ID.test(workerId ?? '')) return null;
  for (let entry = record?.replaces; entry; entry = entry.replaces) {
    if (entry.workerId === workerId) return entry;
  }
  return null;
}

/**
/**
 * Stops the worker on `port` on `machine`, removes its folder and revokes its node in the copy, and any earlier worker's
 * nodes the stop names (revokeReplacedNodes); says what happened. With
 * `record` (this computer's record of a worker for a copy elsewhere, read before this stop) only the worker that record
 * names by its id is stopped (see stopRemoteWorker), and the record goes only while it is still that one (see
 * replaceWorkerRecord). When the PC holds an earlier start's worker that the record replaced (a later start it never
 * took), that start's record is put back and `retry` asked, which reads it again and decides afresh whether to stop that
 * worker. 0 when the worker is confirmed gone and revoked (or there was none), else 1.
 */
async function stopWorker({ machine, port, env, write, record = null, retry }) {
  const { script, sent: placed } = await sendScript(machine, null);
  if (placed.code !== 0 || placed.timedOut) {
    write(`dev-app: ${machine.label} could not be reached. The worker stops by itself when its copy does, at its time limit (4 hours unless extended).\n`);
    return 1;
  }
  const workerId = WORKER_ID.test(record?.workerId ?? '') ? record.workerId : null;
  const result = await stopRemoteWorker(machine, script, port, workerId);
  if (!result) {
    write(`dev-app: ${machine.label} gave no answer to the stop. Look with: node ${__filename} status\n`);
    return 1;
  }
  const kept = `dev-app: another start has saved a worker record for port ${port} here since this stop began, so it was kept.\n`;
  if (result.status === 'left') {
    write(`AIO_DEV_APP_WORKER_RECEIPT ${JSON.stringify({ computer: computerName(machine), port, ...result })}\n`);
    const earlier = replacedWorkerRecord(record, result.worker);
    if (earlier) {
      const restored = await replaceWorkerRecord(env, port, record, earlier);
      if (restored === 'done') {
        write(`dev-app: the Windows worker on port ${port} is still an earlier start's, as the PC has not taken the later one, so that start's record is back.\n`);
        return retry();
      }
      write(restored === 'kept' ? kept : `dev-app: the lock on port ${port}'s record here could not be taken, so the Windows worker on port ${port}, an earlier start's, was left running; its record is ${workerRecordFile(env, port)}.\n`);
      return 1;
    }
    write(`dev-app: the Windows worker on port ${port} is now another start's, so it was left running. Run worker-stop --port ${port} if it should go too.\n`);
    // The PC holds a worker of a start that took the port after the recorded one, so the recorded worker is gone and its
    // record may go; a newer record here stays.
    if (await replaceWorkerRecord(env, port, record) === 'kept') write(kept);
    return 1;
  }
  if (result.status === 'none') {
    write(`dev-app: ${result.reason}.\n`);
    // An earlier stop found that worker gone; the PC still names its node (and earlier workers' nodes) until the copy goes,
    // so one that could not be revoked then is revoked now, and the record stays until it is.
    const revoked = result.nodeId ? await revokeWorkerNode(port, result.nodeId, env, write) : { ok: true, revoked: false };
    const replaced = await revokeReplacedNodes(port, result, env, write);
    write(`AIO_DEV_APP_WORKER_RECEIPT ${JSON.stringify({ computer: computerName(machine), port, ...result,
      ...(result.nodeId ? { nodeRevoked: revoked.revoked } : {}), ...(replaced ? { replacedNodeRevoked: replaced.revoked } : {}) })}\n`);
    if (result.installedRelayUnchanged === false) {
      write(`dev-app: the earlier stop of that worker found that the real workers' browser registrations on ${machine.label} changed while it ran (worker-stop will not report this again).\n`);
    }
    if (!revoked.ok || !(replaced?.ok ?? true) || result.installedRelayUnchanged === false) return 1;
    const forgotten = await replaceWorkerRecord(env, port, record);
    if (forgotten === 'kept') write(kept);
    return forgotten === 'unlocked' ? 1 : 0;
  }
  const clean = workerStopClean(result);
  write(clean ? `dev-app: the Windows worker for port ${port} is stopped and its folder removed.\n`
    : `dev-app: the Windows worker for port ${port} could not be confirmed gone (${result.reason ?? (result.installedRelayUnchanged === false ? 'the real workers\' browser registrations changed while it ran' : 'see the receipt above')}).\n`);
  const revoked = result.nodeId ? await revokeWorkerNode(port, result.nodeId, env, write) : { ok: true, revoked: false };
  const replaced = await revokeReplacedNodes(port, result, env, write);
  write(`AIO_DEV_APP_WORKER_RECEIPT ${JSON.stringify({ computer: computerName(machine), port, ...result, nodeRevoked: revoked.revoked,
    ...(replaced ? { replacedNodeRevoked: replaced.revoked } : {}) })}\n`);
  if (!clean || !revoked.ok || !(replaced?.ok ?? true)) return 1;
  const forgotten = await replaceWorkerRecord(env, port, record);
  if (forgotten === 'kept') write(kept);
  return forgotten === 'unlocked' ? 1 : 0;
}

/**
 * worker-hold and worker-resume: one call to the far script, then what it answered. Neither removes anything, so there is
 * no revoke and no record to clear; the worker stays the copy's until worker-stop. 0 when the worker is as asked: for a
 * resume, only once the copy itself lists the node as connected, whether the far side started the worker or found it running.
 */
async function workerHoldOrResume(action, { options, env, write }) {
  const { port } = options;
  const found = await windowsMachineFor(env, port, action === 'resume', write, true);
  if (!found) return 1;
  const { machine } = found;
  const { script, sent: placed } = await sendScript(machine, null);
  if (placed.code !== 0 || placed.timedOut) {
    write(`dev-app: ${machine.label} could not be reached\n`);
    return 1;
  }
  const ran = await sshCommand(machine, `bash ${script} devapp-worker-${action} ${port}`, { timeoutMs: WORKER_LIMIT_MS });
  const result = ran.code !== 0 || ran.timedOut ? null : resultOf(ran.stdout);
  if (!result) {
    write(`dev-app: ${machine.label} gave no answer to worker-${action}${ran.timedOut ? ' in time' : ''}. Look with: node ${__filename} status\n`);
    return 1;
  }
  const done = action === 'hold' ? result.status === 'held' && result.processGone === true : result.status === 'resumed';
  // The far side's answer says a worker registered or is running there, not that the copy holds its node now.
  const live = done && action === 'resume'
    ? (result.nodeId ? await liveWorkerNode(port, result.nodeId) : { error: 'the PC did not say which node the worker is' })
    : null;
  write(`AIO_DEV_APP_WORKER_RECEIPT ${JSON.stringify({ computer: computerName(machine), port, ...result, ...(live ? { copyShowsNodeConnected: !live.error } : {}) })}\n`);
  if (!done) {
    write(`dev-app: the worker for port ${port} was not ${action === 'hold' ? 'held' : 'resumed'}: ${result.reason ?? 'its processes could not be confirmed gone'}.\n`);
    return 1;
  }
  if (live?.error) {
    write(`dev-app: the worker for port ${port} was not confirmed back: the copy does not show it connected: ${live.error}. `
      + `Hold it again with: node ${__filename} worker-hold --port ${port}, or stop it with: node ${__filename} worker-stop --port ${port}\n`);
    return 1;
  }
  write(action === 'hold'
    ? `dev-app: the worker for port ${port} is held: its processes are gone and its node stays the copy's. The copy notices in about 30 seconds. Bring it back with: node ${__filename} worker-resume --port ${port}\n`
    : `dev-app: the worker for port ${port} is back as node ${result.nodeId}${result.joined ? ' (it was already running)' : ''}.\n`);
  return 0;
}

/** worker-stop: the worker this computer has a record of on the port, by its id, or with no record whatever worker is there. */
async function workerStop({ options, env, write }) {
  const record = readWorkerRecord(env, options.port);
  const found = await windowsMachineFor(env, options.port, false, write, true);
  if (!found) return 1;
  return stopWorker({ machine: found.machine, port: options.port, env, write, record, retry: () => workerStop({ options, env, write }) });
}

/**
 * worker-linux-space: reads or sets the test-runs switch of the config a --remote-checks worker's jobs read, then says what
 * the far script reports the file now holds. 0 when it holds what was asked for.
 */
async function workerLinuxSpace({ options, env, write }) {
  const { port, linuxSpace } = options;
  const found = await windowsMachineFor(env, port, false, write, true);
  if (!found) return 1;
  const { machine } = found;
  const { script, sent: placed } = await sendScript(machine, null);
  if (placed.code !== 0 || placed.timedOut) {
    write(`dev-app: ${machine.label} could not be reached\n`);
    return 1;
  }
  const ran = await sshCommand(machine, `bash ${script} devapp-worker-linux-space ${port} ${linuxSpace}`, { timeoutMs: WORKER_LIMIT_MS });
  const result = ran.code !== 0 || ran.timedOut ? null : resultOf(ran.stdout);
  if (!result) {
    write(`dev-app: ${machine.label} gave no answer to worker-linux-space${ran.timedOut ? ' in time' : ''}. Look with: node ${__filename} worker-linux-space status --port ${port}\n`);
    return 1;
  }
  write(`AIO_DEV_APP_WORKER_RECEIPT ${JSON.stringify({ computer: computerName(machine), port, asked: linuxSpace, ...result })}\n`);
  if (result.status !== 'linux-space' || (linuxSpace !== 'status' && result.testRuns !== (linuxSpace === 'on'))) {
    write(`dev-app: the Linux space switch of the worker for port ${port} was not ${linuxSpace === 'status' ? 'read' : 'set'}: ${result.reason ?? 'its config does not show what was asked'}.\n`);
    return 1;
  }
  write(result.testRuns
    ? `dev-app: test runs are on for ${result.label} in the config of the worker for port ${port}: a full run in its jobs goes there.\n`
    : `dev-app: test runs are off for ${result.label} in the config of the worker for port ${port}: a full run in its jobs stops at once and says so. `
      + `Switch them back with: node ${__filename} worker-linux-space on --port ${port}\n`);
  return 0;
}

/** sr-start, sr-focus, sr-log and sr-stop: one call to the far script, then what it answered. */
async function screenReader(action, { options, env, write }) {
  const { port } = options;
  // A stop has no need of the copy: it may have gone, and its screen reader's folder with it.
  const found = await windowsMachineFor(env, port, action !== 'stop', write);
  if (!found) return 1;
  const { machine } = found;
  const { script, sent: placed } = await sendScript(machine, null);
  if (placed.code !== 0 || placed.timedOut) {
    write(`dev-app: ${machine.label} could not be reached\n`);
    return 1;
  }
  const started = new Date().toISOString();
  if (action === 'start') write(`dev-app: starting NVDA for the copy on port ${port} on ${machine.label}; this fetches about 50 MB and takes a few minutes\n`);
  const ran = await sshCommand(machine, `bash ${script} devapp-sr ${action} ${port}${action === 'log' ? ` ${options.after}` : ''}`, {
    timeoutMs: action === 'start' ? SR_START_LIMIT_MS : SR_LIMIT_MS,
  });
  const result = ran.code !== 0 || ran.timedOut ? null : resultOf(ran.stdout);
  if (!result) {
    write(`dev-app: ${machine.label} gave no answer to sr-${action}${ran.timedOut ? ' in time' : ''}. `
      + `${action === 'stop' ? '' : `Run sr-stop --port ${port} to remove anything it left. `}${ran.stderr ? ran.stderr.trim().slice(0, 300) : ''}\n`);
    return 1;
  }
  const receipt = { computer: computerName(machine), port, startedAt: started, action, ...result };
  delete receipt.lines;
  if (result.status === 'refused' || result.status === 'failed') {
    const left = result.processGone === false || result.folderGone === false;
    write(`dev-app: the screen reader ${result.status === 'refused' ? 'was refused' : 'did not start'}: ${result.reason}${left ? ' (its clean-up could not be confirmed: run sr-stop)' : ''}\n`);
    write(`AIO_DEV_APP_SR_RECEIPT ${JSON.stringify(receipt)}\n`);
    return 1;
  }
  const front = result.windowInFront ? 'is in front' : 'could not be brought to the front: nothing it says is kept until it is (run sr-focus)';
  if (action === 'start') {
    write(`dev-app: NVDA ${result.version} is running on ${machine.label} from ${result.folder}. The copy's window ${front}. `
      + `Read what it says with: node ${__filename} sr-log --port ${port}. Remove it with: node ${__filename} sr-stop --port ${port}\n`);
    write(`AIO_DEV_APP_SR_RECEIPT ${JSON.stringify(receipt)}\n`);
    return 0;
  }
  if (action === 'focus') {
    write(`dev-app: the copy's window on ${machine.label} ${front}.\n`);
    write(`AIO_DEV_APP_SR_RECEIPT ${JSON.stringify(receipt)}\n`);
    return result.windowInFront ? 0 : 1;
  }
  if (action === 'log') {
    if (result.status === 'none') {
      write(`dev-app: ${result.reason}\n`);
      return 1;
    }
    for (const line of result.lines) write(`${line}\n`);
    write(`dev-app: ${result.total} spoken line${result.total === 1 ? '' : 's'} so far while the copy was in front (${result.lines.length} shown); `
      + `read on with --after ${result.total}. ${result.withheld} more ${result.withheld === 1 ? 'was' : 'were'} withheld, spoken while another window was in front. `
      + `NVDA is ${result.running ? 'still running' : 'no longer running'}.\n`);
    return 0;
  }
  const clean = result.status === 'none' || (result.processGone === true && result.folderGone === true);
  // The copy's own window keeps NVDA's helper files loaded until the copy stops; nothing else of it is left, its log included.
  const deferred = !clean && result.processGone === true && result.leftUntilCopyStops === true;
  const holder = result.heldBy?.join(', ');
  const flagFailed = result.flagRestored === false ? ', but the system screen-reader flag could not be put back' : '';
  write(result.status === 'none' ? `dev-app: ${result.reason ?? 'there was no screen reader to stop'}.\n`
    : clean ? `dev-app: NVDA for port ${port} is stopped and its folder removed${flagFailed}.\n`
      : deferred ? `dev-app: NVDA for port ${port} is stopped and everything it heard is deleted. Two of its helper files remain only because ${holder}, the copy's own window, still has them loaded; they go when the copy stops${flagFailed}.\n`
        : `dev-app: NVDA for port ${port} could not be confirmed gone (process gone: ${result.processGone}, folder gone: ${result.folderGone})${holder ? `, because ${holder} still has its helper files loaded (run sr-stop again later, or close it)` : ''}.\n`);
  write(`AIO_DEV_APP_SR_RECEIPT ${JSON.stringify(receipt)}\n`);
  return (clean || deferred) && result.flagRestored !== false ? 0 : 1;
}

async function status({ env, write }) {
  const config = readConfig(env);
  const machines = copyMachines(config);
  if (!machines.length) {
    write(`dev-app: ${config ? 'every test machine is paused' : 'no test machines are set up'}\n`);
    return 1;
  }
  let code = 0;
  for (const machine of machines) {
    const { sent } = await sendScript(machine, 'devapp-status');
    if (sent.code !== 0 || sent.timedOut) {
      write(`dev-app: ${machine.label} could not be reached\n`);
      code = 1;
    } else {
      write(`On ${machine.label}:\n${sent.stdout}`);
    }
  }
  return code;
}

/**
 * Fills the copy on `port` with fixtures (see dev-app-seed.js). Only a copy this runner started has a record here, so the
 * port is a tunnel to a copy of this runner's. The first-run flag needs a reload, so it is set first; then the fill is
 * repeated until the screens that exist have taken what they hold, since the sessions' screen appears only once the AI
 * tool list has been filled.
 */
async function seed({ options, env, write, evaluate }) {
  if (!readState(env, options.port)) {
    write(`dev-app: no copy started by this runner is on port ${options.port}. Start one first.\n`);
    return 1;
  }
  const run = async (stage) => JSON.parse(await evaluate(options.port, seedExpression(stage)));
  const applied = [];
  let last;
  try {
    const prepared = await run('prepare');
    if (prepared.error) throw new Error(prepared.error);
    applied.push(...prepared.applied);
    await sleep(Math.min(3_000, recheckMs(env)));
    const deadline = Date.now() + SEED_WAIT_MS;
    for (;;) {
      last = await run('fill').catch(() => null);
      if (last?.error) throw new Error(last.error);
      if (last) applied.push(...last.applied);
      // The two screens' fixtures wait for those screens to be opened; the rest settle by themselves.
      const settling = (last?.waiting ?? ['the screens']).filter(what => !what.startsWith('open '));
      if (!settling.length) break;
      if (Date.now() >= deadline) throw new Error(`still waiting for: ${settling.join(', ')}${last?.path ? ` (the copy's page is ${last.path})` : ''}`);
      await sleep(Math.min(1_000, recheckMs(env)));
    }
  } catch (err) {
    write(`dev-app: could not fill the copy's screens: ${err.message}\n`);
    return 1;
  }
  for (const what of applied) write(`dev-app: filled: ${what}\n`);
  for (const what of last.waiting) write(`dev-app: not yet filled: ${what}; run seed again once it is open\n`);
  return 0;
}

/**
 * Resolves with the exit code. `commonDir` (the Harness repository's git folder), `browserOn` (the browser a debugging port
 * answers for), `localLoad` (this Mac's load), `secretInput` (where a pairing token is piped in), `buildBundle` (builds the
 * worker program a disposable worker runs), `checkoutState` (the commit it is built from) and `packExtension` (packs the
 * browser extension a test browser loads) are only ever different in tests.
 */
async function main(argv, {
  cwd = process.cwd(), env = process.env, write = text => process.stdout.write(text),
  commonDir = gitPath(__dirname, '--git-common-dir'), browserOn = browserOnPort, localLoad = thisMacLoad, evaluate = cdpEvaluate,
  secretInput = process.stdin, buildBundle = buildWorkerBundle, packExtension = packBrowserExtension, checkoutState = readCheckoutState,
} = {}) {
  try {
    const { action, options } = parse(argv);
    if (action === 'help') {
      write(`${USAGE}\n`);
      return 0;
    }
    if (action === 'status') return await status({ env, write });
    if (action === 'stop') return await stop({ options, env, write });
    if (action === 'extend') return await extend({ options, env, write });
    if (action === 'reopen') return await reopen({ options, env, write });
    if (action === 'shell') return await shell({ options, env, write });
    if (action === 'worker-start') return await workerStart({ options, env, write, secretInput, buildBundle, packExtension, checkoutState, cwd, commonDir });
    if (action === 'worker-stop') return await workerStop({ options, env, write });
    if (action === 'worker-hold' || action === 'worker-resume') return await workerHoldOrResume(action.slice('worker-'.length), { options, env, write });
    if (action === 'worker-linux-space') return await workerLinuxSpace({ options, env, write });
    if (action === 'seed') return await seed({ options, env, write, evaluate });
    if (action.startsWith('sr-')) return await screenReader(action.slice(3), { options, env, write });
    const root = harnessRoot(cwd, commonDir);
    if (!root) throw new UsageError('run it from inside a Harness checkout (the main checkout or a queue worktree)');
    return await start({ options, root, env, write, browserOn, evaluate, localLoad });
  } catch (err) {
    if (err instanceof UsageError) {
      write(`dev-app: ${err.message}\n`);
      return USAGE_ERROR;
    }
    throw err;
  }
}

if (require.main === module) {
  // exitCode, not exit(): a long log can be more than a pipe holds, and exit() would cut it off.
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (err) => {
      process.stderr.write(`dev-app: ${err.stack || err.message}\n`);
      process.exitCode = 1;
    },
  );
}

module.exports = { main, parse, readSecretPipe, cdpEvaluate, validCaCertificate, nameBuildByContent, PENDING_BUILD_ID, DATA_FOLDER };
