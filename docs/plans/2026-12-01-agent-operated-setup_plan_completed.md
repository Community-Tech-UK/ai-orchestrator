## Status

On main: yes (this landing commit)
Built in the queue worktree on 1-2 Dec 2026; waiting for the independent verifier (round 3). Done: all six powers as
code with focused specs, each behind its own off-by-default operator-only setting; the phone now shows the approval card
for protected-setting and administrator requests (new `protected` prompt kind, answered on its own route) and has an
invitation screen on its Hosts page that accepts, pairs and declines. `npm run checks`, the touched desktop specs and the
phone's own 705-test suite and type check pass. Live uses of each power, including the phone taps, are deferred to
[the live-test doc](2026-12-01-agent-operated-setup_plan_livetest.md). Decisions: restart reuses `pauseForRestart`;
settings proposals use the permission card (`decidedBy: user`); a paired Harness can only start and list sessions, ask
for phone codes and remove itself; home-base addresses must be private or Tailscale. Evidence in
[the history file](2026-12-01-agent-operated-setup_plan_history_c873cf794bfe7956ba383e66893b4e7ae8677ad4fa0f4cc75b67f801f81bf7a2_completed.md).

# Let agents do the setup work that still needs James's hands

## What still needed James on 1 Dec 2026, and why

Setting up the test Mac as a home base (plan `2026-11-14-keep-working-while-mac-away_plan.md`) stalled on steps only a
person could do. Agents did manage the Bitwarden new-device login (by reading the emailed code) and the encrypted-connection
settings. These were blocked:

1. **Restarting Harness.** "Pause for restart" exists only in Harness's window. Agents cannot restart safely, so settings
   that need a restart (the encrypted worker connection) wait for James.
2. **Operator-only settings.** Account profiles, pools, switching rules, Plan Queue account rules and the mail connector
   are refused to agents on purpose (`settings-control-policy.ts`). James must click them in Settings.
3. **A session on another Harness.** Nothing lets an agent here start a session on the test Mac's own Harness (the home
   base) or use its settings command, so its setup needs James at its window over Screen Sharing.
4. **Device sign-in codes in a browser.** The Browser Gateway refuses to type a device code (for example GitHub's
   `github.com/login/device`) as a two-factor step (`two_factor_unavailable_parked_to_escalation_queue`), even when the
   code came from a sign-in process the agent itself started on a machine it controls.
5. **Administrator actions.** Turning off automatic macOS updates on the test Mac, and creating a standard Windows
   account on the PC, need an administrator. The test Mac's `suas` is not an admin, and the admin account is not allowed
   to log in over SSH. The PC's Linux side cannot raise Windows rights.
6. **Phone pairing.** Pairing the phone app with a new Harness needs the phone to scan a code.

## Required behaviour

- Every action below is recorded (who, when, what changed) in Harness's existing audit log and can be stopped by James.
- Each new power is off until James turns it on once in Settings (one setting per power, plainly worded). James asked for
  these on 1 Dec 2026, so turning them on for his own profile is part of this plan's live check.
- Nothing weakens existing protections for things an agent did not start (other people's codes, payments, deletions).

## Step 1. Safe restart on request

- [x] An agent-callable "restart Harness when it is safe" operation: pause every session and queue run as the window's
  "Pause for restart" does, wait until nothing is mid-turn (with a time limit and a plain refusal if something will not
  stop), restart, and resume everything afterwards, waking the requesting session with a note. Reuse the existing
  pause-for-restart path rather than a second one.
- [x] Specs for: refusal while work cannot pause; resume after restart; the requesting session is told the outcome.
- [ ] Focused specs and `npm run checks` pass (done); the full `npm run test:quiet` is left to the verifier.

## Step 2. Operator-only settings through a one-tap approval

- [x] An agent can propose a change to an operator-only setting (shown on the phone too) (with the exact before and after, no secrets). James sees
  it as an approval card in Harness and on the phone; one tap applies it, and the change is logged as approved by James.
  Use the existing approval-card and audit paths. Never apply without the tap.
- [x] Specs for: proposal shows before/after; only the approved change is applied; refusal and expiry leave the setting
  unchanged.
- [ ] Focused specs and `npm run checks` pass (done); the full `npm run test:quiet` is left to the verifier.

## Step 3. Run setup on another Harness (the home base)

- [x] Let James's main Harness pair with another Harness he owns (the home base on the test Mac) as a trusted operator,
  once, through the existing mobile/thin-client pairing, so an agent here can start a session on it and run that Harness's
  own settings command there. Generating the one-time pairing code must be possible from the other Harness's own command
  line over SSH, so no one has to click in its window.
- [x] Specs for: pairing refused without the one-time code; a paired operator can start a session and read status; the
  pairing can be revoked from either side.
- [ ] Focused specs and `npm run checks` pass (done); the full `npm run test:quiet` is left to the verifier.

## Step 4. Device sign-in codes an agent started

- [x] Extend the device-login custody from the Codex sign-in plan (`2026-11-15-codex-device-login-handoff_plan.md`,
  Stage 1) so that when an agent starts a command-line device sign-in on a machine it controls (GitHub's `gh auth login
  --web` first), the code is captured privately and the Browser Gateway may enter it on the provider's own device page
  (`github.com/login/device`) in a browser signed in to the expected account, then confirm the command-line tool reports
  the expected account. Codes the agent did not start stay refused.
- [x] Specs for: an agent-started code is accepted only on the matching provider page and account; any other code is
  refused; the code never appears in logs or tool results.
- [ ] Focused specs and `npm run checks` pass (done); the full `npm run test:quiet` is left to the verifier.

## Step 5. Administrator actions from an allow-list

- [x] A small, logged administrator route for James's own machines, limited to an allow-list: on the test Mac, turning
  automatic macOS update installation off and on, and adding a Spotlight exclusion; on the Windows PC, creating or removing
  the standard `HarnessMonitor` account. The test Mac route uses the `ctadmin` login from Bitwarden through a supported
  secure prompt (never on a command line or in a log); the Windows route uses an elevated scheduled task the
  administrator approves once. Anything outside the allow-list is refused.
- [x] Specs for the allow-list and refusals (the live check of one test Mac action and one Windows action is in the live-test doc).
- [ ] Focused specs and `npm run checks` pass (done); the full `npm run test:quiet` is left to the verifier.

## Step 6. Phone pairing without scanning

- [x] Because James's phone is already paired (phone app: invitation screen on the Hosts page) with his main Harness, let that Harness send the phone a one-tap invitation
  to also pair with the home base, so no code needs scanning.
- [x] Specs for: invitation reaches only an already-paired phone; it expires; accepting pairs the phone with the named
  Harness only.
- [ ] Focused specs and `npm run checks` pass (done); the full `npm run test:quiet` is left to the verifier.

Done when: each step's specs and the canonical checks pass, and each power has been used once live for the home-base
setup (recorded in this plan's history file).
