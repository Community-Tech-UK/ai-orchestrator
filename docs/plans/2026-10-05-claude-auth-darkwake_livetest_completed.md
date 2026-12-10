# Claude renewal after sleep — pending live verification

> Status: closed on 2026-12-10 by James's decision, with every check retired and none passed. The app has no renewal step left to test; the unused helper was removed and merged on 2026-12-10. See the last evidence section.
> Prerequisites: normal rebuilt Harness containing this change, installed-app restart at a safe break in active sessions, macOS coordinator, both Claude account profiles signed in. The standalone monitor already loads its updated source on each launchd invocation.
> Implementation: [active plan](2026-10-05-claude-auth-darkwake_plan_completed.md).
> Remediation flow: read [campaign runbook](livetest-campaign-runbook.md) before executing. Record per-check evidence here. Any newly reproduced defect needs a new entry in [remediation register](livetest-remediation-register.md) and its implementation-status plan. Reopen a completed plan before changing it; never append to a `_completed` document.

## 1. Installed Harness rollout

- [ ] Use the normal packaging/install workflow after unrelated ongoing changes have their own verification. Preserve active sessions; restart only at a safe break.
- [ ] Confirm the installed main-process bundle contains the new readiness guard and 120-second renewal deadline. Record build identity and source evidence without copying credentials or private doctor output.
- [ ] With currently valid credentials, run the ordinary quota refresh for both accounts. Confirm fresh usage timestamps and no sign-in warning; distinguish exhausted quota from missing authentication.

Expected: the installed app executes the guard, and healthy reads continue to work. A compiled source smoke alone is insufficient installed-app evidence.

Why pending: replacing or restarting the current installed app would interrupt active sessions, and the shared checkout also contains independently changing work. This is a rollout prerequisite, not manual work for James to perform.

## 2. Natural maintenance wake with expired access credentials

- [ ] Observe a naturally occurring macOS maintenance wake after access-token expiry. Do not edit, clear, restore or deliberately expire real credentials; do not force sleep on the active computer.
- [ ] Correlate power-state timestamps with the ordinary pollers' renewal readiness messages. Where a poll occurs with CPU/Network but no Graphics, it must defer doctor. No new native doctor renewal should be attributable to that protected invocation.
- [ ] Record only timestamps, safe diagnostic reasons and credential-presence booleans. Never retain access tokens, refresh tokens, credential JSON or raw private subprocess output.
- [ ] If no poll occurs in the relevant maintenance wake, leave this check pending: absence of a failure does not prove the guard executed.

Expected: the usage poller preserves its expired/transient result and starts no doctor while the readiness gate rejects the environment. Existing native Claude sessions remain outside this guard; attribute any separate renewal before drawing a conclusion.

Why pending: this requires a real wake and expiry cycle in the rebuilt installed app. Safe deterministic tests already cover rejection, unknown state, interrupted DNS and dispatch-time power recheck.

## 3. Full wake and subsequent renewal

- [ ] After the observed deferral, allow the normal next poll while fully awake and the network is available. Avoid a manual doctor invocation that would confound attribution.
- [ ] Confirm the protected poll starts renewal, returns successfully and rereads current credentials. Record only the safe result and expiry time.
- [ ] Confirm both accounts return live usage without signing back in. Repeat through a later naturally occurring cycle before describing this as a durable resolution.

Expected: deferred renewal resumes automatically when ready, both accounts stay signed in, and there is no recurring lost-auth warning.

Why pending: both accounts were restored manually today and their current tokens are healthy. Current successful usage reads cannot prove expired-token renewal or survival through sleep.

## Limits and failure handling

The graphical-wake check does not prove DataProtection Keychain is unlocked. Network readiness can change after dispatch. Claude's own running sessions may renew independently. If sign-in is lost again, capture safe power/network/doctor timing before proposing a further change; the final native credential-clearing operation has not been identified.

Do not rename this document `_livetest_completed.md` until every check passes with current evidence. No commits, pushes, live credential manipulation or active-session termination are authorised by this document.

## Evidence run — 2026-11-10 (Plan Queue livetest worker)

Run on the macOS coordinator, read-only. No credentials were read, edited or printed; no Harness restart, no forced sleep, no doctor invocation, no dev app launched (a dev app would only have re-read the real Keychain under a different binary, which risks a Keychain prompt and proves nothing about the installed app). Times are UTC (pmset log and `~/.usage/poller.log` agree with the local clock, which is GMT).

### Headline: the mechanism these checks test is no longer wired anywhere

Checks 2 and 3 assume that a poller starts `claude doctor` once the readiness guard passes. That is no longer true in either place:

- **Harness:** commit `8c4378e0e` (2026-10-07, one day after this plan closed) removed `createClaudeCliAuthRefresh` and the 120-second deadline from `src/main/core/system/provider-quota/claude-credentials-reader.ts`. The file header now says the reader never launches `claude doctor` and "an expired access token is reported as expired and left untouched". `claude-auth-refresh-readiness.ts` is now imported only by its own spec (`rg` over `src` and `scripts`: no other importer). `docs/plans/2026-11-09-test-suite-pruning_plan_completed.md` (section 6) independently flags the same "lost wiring".
- **Installed app:** `/Applications/Harness.app/Contents/Resources/app.asar` was built 2026-11-10 00:03:39, after that commit. Its `dist/main/core/system/provider-quota/claude-credentials-reader.js` has no doctor spawn and no refresh deadline (only a 5 s `security` timeout). `claude-auth-refresh-readiness.js` is in the bundle, but a raw search of the asar finds no `require("…claude-auth-refresh-readiness")` anywhere; the name appears only as the file itself, its type files and source maps.
- **Standalone monitor:** `/Users/suas/work/token-usage-monitor/poller.py` docstring (lines 26-28) says it does not launch `claude doctor`. `claude_refresh_via_cli` (line 631) and its import of `claude_refresh_safety` still exist, but nothing calls the function; `claude_usable_token` (line 661) returns the stored token and never refreshes. The poll log has zero "refresh deferred" lines.

So the guard can never "defer a doctor" because no doctor exists to defer. The plan's as-built text (reader gates doctor, 120 s deadline) is stale. The plan is `_completed` and is not edited here.

### Check 1 — Installed Harness rollout

- [ ] 1.1 Packaging and install. Not performed by this run. The installed bundle is dated 2026-11-10 00:03:39 (version `0.1.0`), so someone has already rolled out a build newer than the 2026-10-07 removal. I did not restart Harness: this worker runs inside it with live sessions, and the process list is not readable from this sandbox, so whether the running process loaded the new bundle is not confirmed.
- [ ] 1.2 Guard and 120 s deadline in the installed bundle. **Cannot pass as written.** Guard code is present but unreferenced, and there is no renewal or 120 s deadline (see headline). I extracted the installed `claude-auth-refresh-readiness.js` and `network-readiness.js` from the asar and ran them under Node 24 with a stub logger (my harness, not the app's) and a stub DNS resolver (resolves means success, rejects means failure, as `net.resolveHost` does):
  - Real `pmset -g systemstate` at 15:15:51, 15:15:56 and 15:16:01: capabilities `CPU Graphics Audio Network`, `ready: true`, resolver asked for `platform.claude.com` then `api.anthropic.com`.
  - Fed the dark-wake line `CPU Network` logged at 15:12: `ready: false`, resolver never called.
  - Unparseable power output: `ready: false`. Graphical wake with `api.anthropic.com` rejecting: `ready: false`.
  (My first run of the host-failure case used a resolver that returned `false` instead of rejecting and wrongly showed `ready: true`; that was my stub, corrected above, not a guard fault.) The guard logic is correct; it is simply not used.
- [ ] 1.3 Ordinary quota refresh for both accounts. **Partly evidenced, no fresh installed-app usage read.**
  - Standalone monitor, 15:12:47-48: legacy `claude` ok (weekly 100%), `claudecomtech-7e12` ok (weekly 52%), `claudeadapt-f899` ok (5h 0%, weekly 19%), `claudeadapt-it-85e7` **"keychain token expired — skipping (not refreshing…)"**. Earlier same-day polls (09:20 to 09:40) had all four ok, so that account's access token expired during the 09:41-15:12 sleep. The log wording (token present but expired, not "no token in keychain") means the stored login was not blanked; this is inferred from the poller's wording, not from reading the Keychain.
  - Installed app: `ClaudeUsageEndpointProbe` logged 147 "usage endpoint rate-limited" warnings in the current `app.log` (last 07:48:07), all `retryAfterMs: 0`. That is the endpoint throttling, not missing authentication, and there are no sign-in warnings. It is not a fresh usage read.

### Check 2 — Natural maintenance wake with expired access credentials

- [ ] **Cannot pass as written; the outcome it cares about was observed once.** `pmset -g log` shows the Mac slept 09:41:51, then dark-woke repeatedly ("DarkWake from Deep Idle"), including 15:12:41 (sleep again 15:12:49) and 15:12:52, 15:13:12. The poller ran at 15:12:47-48, inside the 15:12:41 dark wake, with one account expired. Result: the expired account was skipped and left untouched, no deferral message, no doctor line, and the other three accounts read normally. Right now `pmset -g systemstate` shows `CPU Network` between full wakes. This matches the "preserve expired result, start no doctor" expectation, but because no doctor code exists, not because the readiness guard rejected anything. It does not exercise the guard, so it is not evidence for it.
- Doctor-start negative: I could not list processes (EPERM), so "no doctor ran" rests on the poller log having no doctor or refresh line and the code having no spawn path, not on a process trace.

### Check 3 — Full wake and subsequent renewal

- [ ] **Cannot pass; behaviour is now the opposite by design.** Deferred renewal does not resume, because nothing renews. `claudeadapt-it-85e7` will stay "expired" in both the monitor and Harness quota views until a real Claude session on that profile renews its own login. I did not try to force this and did not touch credentials.

### Disposition and deferred checks

Nothing here reproduced a defect in behaviour (the credential-protecting outcome is stronger than the plan asked for), so no `LT-` item was filed. The problem is a stale test document and dead code. Needs a product choice (see follow-ups in the queue report): retire this livetest and remove the unused helper, or restore a guarded renewal and test it for real. Left open, not renamed. Still deferred, under the same titles as above:

- **1. Installed Harness rollout** — 1.1 restart at a safe break and 1.3 fresh installed-app usage read for each account; neither can be done without interrupting live sessions or waiting for the endpoint cooldown.
- **2. Natural maintenance wake with expired access credentials** — only meaningful if a guarded renewal is restored.
- **3. Full wake and subsequent renewal** — only meaningful if a guarded renewal is restored.

Scratch copies of the extracted installed files were deleted after this run; the evidence above is the record.

## Evidence run — 2026-12-09 (Plan Queue livetest worker): retired by decision

James's recorded decision: "Retire the live test and remove the unused helper and its test." The reasoning is the 2026-11-10 headline above: Harness and the standalone monitor no longer renew Claude logins, so the checks cannot be run as written and the protection they were meant to prove is replaced by something stronger (an expired token is reported and left untouched).

Re-verified today in the worktree before acting:

- `claude-auth-refresh-readiness.ts` was imported only by its own spec (`rg` over `src`, `scripts`, `docs/generated`, `package.json`, `.github`: no other importer). The runtime helpers it used (`getDefaultHostResolver`, `isNetworkReachable` in `src/main/runtime/network-readiness.ts`) are still used by `src/main/automations/automation-network-gate.ts`, so they stay.
- Direct changes on the base branch (`4ca6ef366`, `8c4378e0e`, `81755b3fa`) to `claude-credentials-reader.ts` are kept untouched; the reader still never launches `claude doctor`.

Change made (in the queue worktree, for the coordinator to commit):

- Deleted `src/main/core/system/provider-quota/claude-auth-refresh-readiness.ts` and `claude-auth-refresh-readiness.spec.ts`.

Checks run: `npm run typecheck` exit 0; `npm run lint` exit 0 ("All files pass linting"); `npm run build:main` exit 0 (it rewrote the generated Codex protocol file, which I reverted with `git checkout`); `npm run test:quiet` on `claude-credentials-reader.spec.ts` and `automation-network-gate.spec.ts`: 2 files, 31 tests passed. No dev app was started: nothing in this change has a screen or a running behaviour to drive. No credentials were read or changed.

Status of each check, all retired and none passed:

- **1. Installed Harness rollout** (1.1 to 1.3): retired. It tested the guard and 120-second deadline, which no longer exist.
- **2. Natural maintenance wake with expired access credentials**: retired. There is no renewal for the guard to defer.
- **3. Full wake and subsequent renewal**: retired. Nothing renews, by design.

No deferred checks remain. No defect was reproduced, so no `LT-` item was filed. The linked plan `2026-10-05-claude-auth-darkwake_plan_completed.md` still describes the removed guard (as-built text is stale); it is a closed file and was not edited.


> Plan Queue parked work: `queue/2026-10-05-claude-auth-darkwak-f99c23` — 2 commit(s), reason: needs-james.
