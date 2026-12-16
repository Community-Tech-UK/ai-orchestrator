# MiMo Token Plan allowance — Live Test

> **Superseded 30 Nov 2026:** James decided to stop using MiMo, so this document is closed without running its remaining work or checks. Nothing in it was verified by this closure; the code already on `main` is unchanged.

> **Found a defect while running these checks?** Record it in
> `docs/plans/livetest-remediation-register.md` as a new `LT-NNN` item (index row plus observed
> behaviour, root cause, required behaviour, and acceptance), and add a matching implementation
> status section to `docs/plans/2026-07-19-livetest-failure-remediation_plan_completed.md`. Per-check evidence
> stays in this file.
>
> Before continuing, read `docs/plans/livetest-campaign-runbook.md`.

Plan: [2026-09-23-mimo-token-plan-allowance_plan_completed.md](2026-09-23-mimo-token-plan-allowance_plan_completed.md)

## Current status — 2026-09-25 (session-resilience work)

The expired-console-session blocker behind Checks 1 & 2 is addressed by the
2026-09-25 session-resilience work: the probe now auto-renews the console
session through the platform's own Xiaomi SSO URL on 401/403 and re-pulls, and
a rejected session that cannot be renewed is marked on the chip instead of
hidden behind cached numbers. Re-run Checks 1 & 2 against a rebuilt app
together with
[2026-09-25-mimo-session-resilience_livetest.md](2026-09-25-mimo-session-resilience_livetest.md).

## Current status — 2026-09-24 (after commit `39d245ba`)

Open: 3 (Checks 1 and 2 blocked; Check 4 DOM confirmation outstanding) · Closed: 1

Checks 1 and 2 still need a renewed MiMo console session; the last direct
console probe returned 401/403, so cached percentage windows cannot prove the
real token counts, plan name, or strip preference. Check 3's settings copy passed.
The LT-650 `notApplicable` gate fix is committed in `39d245ba` and Check 4
passed live through the app's IPC: switching away cleared the stored snapshot,
and switching back restored the cached windows. The cleared Settings row and
chip strip were **not independently confirmed in the DOM**; their behaviour was
inferred from source and a component test. Keep this live-test plan open until
that on-screen clause and Checks 1 and 2 have passing evidence.

**Prerequisites:**

- A rebuilt, restarted Harness app from this checkout (`npm run build:main` +
  `npm run build:renderer` already pass; restart the app so the main-process probe
  registration and the renderer chip ship together). The restart replaces the process
  hosting the implementing session — that is why these UI checks could not run in-loop.
- James's Chrome on this Mac signed in to the MiMo console
  (`platform.xiaomimimo.com`) — the session cookies are the quota source.
- The configured OpenCode model is `xiaomi-token-plan-*`
  (settings `defaultModelByProvider.opencode`, e.g. `xiaomi-token-plan-ams/mimo-v2.6-pro`).
- token-usage-monitor running (its `~/.usage/state.json` `mimo` entry is the fallback
  source; the native probe is the primary).

In-loop evidence for everything else already exists (keep it in mind while checking):
the Python path wrote a live `mimo` snapshot rendered by `./usage` / `menubar.py`
("MiMo Code", `MC 1%`), and the AIO probe chain ran live under `tsx` with the real
Chrome cookie store, real Keychain read and real console fetch (`ok: true`, `plan: "Pro"`,
`opencode.plan` / `opencode.monthly` token windows, `resetsAt` 2026-10-22 23:59:59 UTC,
`overage: false`). Unit suites: 333 (token-usage-monitor) + 70 (AIO feature specs).

## Check 1 — Quota chip shows the Token Plan windows

- Steps: open the app; click the provider quota chip strip; find the OpenCode row
  (code `OC`).
- Expected: the row lists **Plan** and **Monthly** with real token counts
  (used/limit in tokens, e.g. `1403400780/38000000000 tokens`), the plan name
  **Pro**, and a reset at 2026-10-22 23:59:59 UTC ("resets in ~29d"). A
  **Compensation** row appears only when the console reports a non-zero limit
  for `compensation_total_token`.
- Why deferred: renderer + main-process surfaces in a rebuilt/restarted app.

## Check 2 — Strip headline prefers the Plan window

- Steps: look at the collapsed chip strip without opening the popover.
- Expected: the OpenCode entry's summary percentage comes from the
  `opencode.plan` window (`PREFERRED_SUMMARY_WINDOW_IDS`), not Monthly or
  another row.
- Why deferred: same rebuilt-app renderer surface.

## Check 3 — Settings copy names the console source

- Steps: Settings → Provider usage → OpenCode row.
- Expected: the description explains the MiMo console session source (Chrome
  cookies; API key cannot read quota) and the degraded behaviour — NOT the old
  "OpenCode does not report plan usage… check the console" text.
- Why deferred: same rebuilt-app renderer surface.

## Check 4 — Non-Token-Plan models stay quiet (gate)

- Steps: temporarily set the OpenCode default model to a non-Token-Plan one
  (e.g. `opencode/mimo-v2.6-flash-free`), refresh provider quota, then restore
  the setting.
- Expected: while the model is not `xiaomi-token-plan-*`, the OpenCode row
  shows **no** Token Plan numbers (both the native probe and the
  token-usage-monitor fallback are gated). After restoring the model, the
  numbers return on the next refresh.
- Why deferred: needs the running app's quota service + settings; the gate
  logic itself is unit-tested (`isTokenPlanModelSetting`, `gatedUsageMonitor`).

## Status — 2026-09-24 (runtime)

Checks 1 and 2 are **BLOCKED by a naturally-expired MiMo console session** (a real 401 from the
console API, verified directly — not a code defect). Check 3 (settings copy) **PASSES**. Check 4
(gate) reproduced a genuine live defect: switching away from a Token-Plan model does not clear the
previously-shown Token Plan numbers. See
[Evidence run — 2026-09-24 (runtime)](#evidence-run--2026-09-24-runtime).

## Status — 2026-09-24 (verify-loops run; IPC evidence)

Check 4 (gate/LT-650) re-checked against the working tree at the time (the `notApplicable`
marker fix was later committed in `39d245ba`) — **CONFIRMED FIXED LIVE AT THE IPC LEVEL**, using James's real but stale
`~/.usage/state.json` `mimo` cache (no live MiMo console session needed for this check). See
[Evidence run — 2026-09-24 (verify-loops)](#evidence-run--2026-09-24-verify-loops).

## Evidence run — 2026-09-24 (runtime)

Batch `runtime`. Confirmed the MiMo console cookies exist in this Mac's real Chrome profile
(`~/Library/Application Support/Google/Chrome/Default/Cookies`, 3 rows for
`.platform.xiaomimimo.com` + 1 for `.xiaomimimo.com`), so the stated prerequisite ("James's Chrome…
signed in to the MiMo console") is nominally met at the cookie-presence level.

### Checks 1 & 2 — quota chip windows / strip headline: **BLOCKED — real expired console session, not a code defect**

Set `defaultModelByProvider.opencode = 'xiaomi-token-plan-ams/mimo-v2.6-pro'` on the dev app's own
settings, then triggered `quotaRefresh('opencode')` and the Settings → Provider Quota tab's "Refresh
now". Both consistently returned the **token-usage-monitor fallback** snapshot
(`source: 'inferred'`, `unit: 'percent'`, `used: 1.047`, `takenAt: 1790129083727` — byte-identical to
`~/.usage/state.json`'s cached `mimo` entry, `updated_at: 1790129083.727`), never the native probe's
`unit: 'tokens'` shape with a real `plan` name.

To find out why, ran the actual `MimoConsoleCredentialsReader` and `MimoTokenPlanProbe` classes
directly under Electron's Node (`ELECTRON_RUN_AS_NODE=1 npx electron
./node_modules/tsx/dist/cli.mjs …`, disposable script, deleted after):

- `MimoConsoleCredentialsReader.read()` → `{hasSession: true}` — the Chrome cookie + Keychain read
  path itself works fine from this machine.
- `MimoTokenPlanProbe.probe()` (with the gate forced open) →
  `{ok: false, error: "MiMo console session rejected (401/403) — sign in to the MiMo console in
  Chrome again", needsReauth: true, windows: []}` — a **real 401/403 from the live MiMo console API**
  using the cookies that are actually present in Chrome right now.

So the session cookies exist but are stale/expired — a genuine, currently-true "sign in to the MiMo
console again" state, not a probe wiring bug. `CompositeQuotaProbe`
(`src/main/core/system/provider-quota/composite-quota-probe.ts:39-66`) falls back to the
token-usage-monitor's last-known-good cache when the native probe fails, and deliberately does
**not** stamp `needsReauth` onto a cached fallback result (`:56-62`, by design, per its own comment:
"shows the same cached numbers without a sign-in alarm"). That is why the Settings tab showed
`OpenCode … Signed in · signed in` with no reauth warning even though the console session is
actually rejected underneath — expected, documented behaviour for this exact situation, not a
Check-5 finding either (Check 5 describes a scenario where the fallback *also* has no windows; here
it still does, so reauth is correctly suppressed).

**Both checks stay BLOCKED**, not failed: the real absolute-token/plan-name UI this check wants to
see cannot be produced without James signing back into the MiMo console in Chrome — an actual login
action on his real browser session, which is out of scope for this agent to perform (per the
campaign's credential-autonomy rules, this needs a real interactive console sign-in, not a
Bitwarden-retrievable secret, and touching James's live Chrome session is exactly what this doc's own
Check 5 calls "destructive-ish"). No LT filed for this — it is an external prerequisite, not a
product defect.

### Check 3 — settings copy names the console source: **PASS**

Settings → **Provider Quota** tab (routed via the left-nav "Provider Quota" entry, component
`app-provider-quota-settings-tab`). `LIMIT_UNAVAILABLE_TEXT.opencode`
(`src/renderer/app/features/settings/provider-quota-settings-tab.component.ts:66`) reads: *"MiMo
Token Plan usage is read from the MiMo console's quota API using the console session in Chrome (the
API key cannot read quota). It is shown when the configured OpenCode model is a xiaomi-token-plan-*
one; with Chrome closed or the console signed out the numbers stop refreshing until you sign in to
the MiMo console again."* — this is the new copy, not the old "OpenCode does not report plan usage…
check the console" text. (This text only renders when `limitRows(p.id).length === 0`, i.e. no cached
windows at all — see Check 4 below for what happens when there *is* a stale cache.)

### Check 4 — non-Token-Plan models stay quiet (gate): **FAILS — new defect, filed as LT-650**

Set `defaultModelByProvider.opencode = 'opencode/mimo-v2.6-flash-free'` (non-Token-Plan), then:

1. `quotaRefresh('opencode')` → `{success: true, data: null}` — the gate correctly fired at the probe
   layer (`isTokenPlanModelSetting()` now false, so `MimoTokenPlanProbe.probe()` and
   `gatedUsageMonitor(...)` both return `null`).
2. Immediately after, `quotaGetProvider('opencode')` → **still returned the pre-gate stale
   snapshot verbatim** (`takenAt: 1790129083727`, `ok: true`, two `opencode.plan`/`opencode.monthly`
   Token Plan windows, unchanged from before the model switch).
3. The live Settings → Provider Quota tab's OpenCode row, after clicking its own "Refresh now" button
   with the gated model in place, rendered **`plan 1.047%` / `monthly 1.047%`** — the same Token Plan
   numbers as before, not "no Token Plan numbers" as this check requires.

**Root cause**, read at `src/main/core/system/provider-quota-service.ts:268`
(`ProviderQuotaService.refresh()`): `if (result == null) return null;` — when a probe legitimately
returns `null` (exactly what the MiMo gate does), the method returns early **without** calling
`storeSnapshot()` and without emitting `quota-updated`. The previous snapshot is never cleared, and
the renderer never receives a push telling it the provider now has no data. This is the same
class of problem the neighbouring branch 20 lines above (`:224-238`, the CLI-not-installed check)
explicitly guards against — its own comment reads: "Store a marker snapshot (rather than clearing to
null) so the renderer's push-event flow replaces any stale data and the UI can hide the provider,"
but that pattern was never applied to the ordinary `result == null` path.

**LT-650** — P3 — *Switching an OpenCode default model off Token-Plan leaves stale Token-Plan quota
numbers on screen indefinitely.*
- Observed: see the three steps above; `quotaGetProvider`/UI both keep serving the exact pre-gate
  snapshot after a fresh, correctly-gated `null` refresh.
- Root cause (read, high confidence): `ProviderQuotaService.refresh()`,
  `src/main/core/system/provider-quota-service.ts:268`, `if (result == null) return null;` skips
  `storeSnapshot()`/`quota-updated` emission instead of storing a "no data for this configuration"
  marker snapshot the way the CLI-not-installed branch a few lines above already does.
- Required behaviour: when a probe's `null` result means "no data under the current configuration"
  (model gate, or any other legitimate empty result), the service should store/emit a snapshot that
  replaces the stale one (e.g. `ok: true, windows: []` or a dedicated marker), so the UI stops
  displaying another backend's old allowance as current.
- Acceptance: after switching `defaultModelByProvider.opencode` away from `xiaomi-token-plan-*` and
  refreshing, both `quotaGetProvider('opencode')` and the Settings → Provider Quota row show no
  Token Plan numbers; switching back and refreshing brings real numbers back on the next successful
  probe.
- Owning doc + check: this document, Check 4.

Settings restored: `defaultModelByProvider.opencode` deleted (back to unset), verified via
`getSettings()` returning `{}`  for that key. No James-owned state (real Chrome, real MiMo session)
was modified — only read-only cookie/Keychain reads and this dev app's own isolated settings.

## Check 5 (optional) — Reauth affordance when the console session is gone

- Steps: only if convenient and reversible — quit Chrome (the console cookies
  are browser-session scoped) or sign out of the MiMo console, trigger a quota
  refresh, observe, then restore.
- Expected: the OpenCode row shows "⚠ Reauth needed — No MiMo console session
  in Chrome — sign in to the MiMo console in Chrome to see Token Plan usage"
  (or the Keychain wording if the guarded read is denied); the previous
  numbers are not replaced with zeros.
- Why deferred: destructive-ish to James's live browser session; the failure
  paths are unit-tested and were exercised live under `tsx` (missing-DB path
  returned exactly this message before the cookies adapter run).

## Evidence run — 2026-09-24 (verify-loops)

Batch `verify-loops`, driven against the then-uncommitted working tree (the fix is now
committed in `39d245ba`): `MimoTokenPlanProbe.probe()`'s gate now
returns an explicit `{ ok: false, notApplicable: true, windows: [] }` marker instead of `null`
(`src/main/core/system/provider-quota/mimo-token-plan-probe.ts`), and
`ProviderQuotaService`/`retainLastKnownQuotaWindows` treat `notApplicable` the same as
`cliNotInstalled` — it replaces the stored snapshot rather than being ignored
(`src/main/core/system/provider-quota-service.ts`). Confirmed live via `window.electronAPI` IPC in the
isolated dev profile — no live MiMo console session was needed because the runtime batch's real,
still-present stale fallback (`~/.usage/state.json`'s `mimo` entry, real Token Plan windows from an
earlier genuine fetch, `takenAt: 1790129083727`) reproduces the exact pre-gate state this check needs.

### Check 4 (LT-650) — IPC behavior confirmed live; DOM clause unverified

1. Set `defaultModelByProvider.opencode = 'xiaomi-token-plan-ams/mimo-v2.6-pro'`, `quotaRefresh` →
   returned the real stale Token Plan windows (`plan`/`monthly`, `used: 1.047`, `source: "inferred"`,
   `ok: true`) — confirms the pre-gate baseline matches the runtime batch's finding exactly.
2. Switched `defaultModelByProvider.opencode = 'opencode/mimo-v2.6-flash-free'` (non-Token-Plan),
   `quotaRefresh('opencode')` again → now returns
   `{ provider: "opencode", ok: false, notApplicable: true, windows: [] }`, and an immediate
   `quotaGetProvider('opencode')` returns the **same** cleared snapshot — the stale numbers are gone,
   not just at the probe layer but in the stored/served snapshot too. This is the exact defect
   (`quotaGetProvider` "still returned the pre-gate stale snapshot verbatim") the runtime batch
   reproduced, now fixed.
3. Switched back to the Token Plan model and refreshed → the real windows (`plan`/`monthly`, same
   `used: 1.047` cached values) returned correctly, confirming the acceptance's second half
   ("switching back and refreshing brings real numbers back").

Not independently re-verified this pass: the DOM-level Settings → Provider Quota row and chip-strip
rendering of the cleared state (a route-navigation attempt landed on `/setup` instead of the settings
page and was not pursued further given time budget). This is lower-risk than the IPC-level check
above: `provider-quota-chip.component.ts:379,421` and `provider-quota-settings-tab.component.ts:175,
202` were read directly and both branch explicitly on `snap.notApplicable`, consistent with the spec's
own `LT-650: hides a provider whose quota is notApplicable` component-level test
(`provider-quota-chip.component.spec.ts:499`) — but this is source-reading, not a DOM click, so it is
recorded as **inferred correct**, not independently confirmed on-screen.

### Cleanup

`defaultModelByProvider.opencode` was deleted (restored to unset) and re-read to confirm — this ran
entirely against the isolated dev profile's own settings, never James's real profile.

## Status — 2026-10-04

Checks 1, 2 and 4 (including its DOM clause) now have passing live evidence; Check 3 passed on 2026-09-24. **The MiMo
console session is NOT expired any more**: the native probe returned live numbers (below). Only the optional Check 5
remains unrun (deliberately: it needs James's Chrome signed out or quit). Not renamed `_livetest_completed.md`, because
Check 5 has no evidence; if the owner treats the optional check as waived, every other check passes. Evidence:
[Evidence run — 2026-10-04 (batch C)](#evidence-run--2026-10-04-batch-c).

## Evidence run — 2026-10-04 (batch C)

Dev app (isolated profile `/tmp/aio-lt-1004-c`, port 9481, focus emulation on, HEAD `3d05e250e` working tree). Setting
`defaultModelByProvider.opencode` set to `xiaomi-token-plan-ams/mimo-v2.6-pro` for the checks and reset to its original
empty value afterwards (re-read to confirm, see Cleanup). Evidence copies in `_scratch/lt-2026-10-04/c/`
(`check4-dom-away.json`, `check4-dom-back.json`, `popover-dom.json`, `throttle-samples.log`, screenshots).

Re-check of the earlier blocker: `quotaRefresh('opencode')` at 23:33 BST returned `source: "admin-api"`, `ok: true`,
`plan: "Pro"`, windows `opencode.plan` and `opencode.monthly`, unit `tokens`, used 34,071,234,280 of 38,000,000,000,
`resetsAt` 1792713599000 (2026-10-22 23:59:59 UTC), `overage: false`. That is the native console probe, not the cached
percent shape. I did not see a "renewed through Xiaomi SSO" log line, so the session was simply valid (or was renewed
by the packaged app earlier); I cannot say which.

### Check 1 — chip/Settings show real Token Plan windows: PASS (with a wording mismatch in the doc)

- Chip strip shows `OC 90%` and its tooltip reads `OpenCode: Plan: 34071234280 of 38000000000 tokens`.
- The chip popover's OpenCode row lists **Plan 90%** and **Monthly 90%**, each "resets in 18d 1h 26m", header
  "updated just now". It renders percentages only, for every provider: `formatWindowValue` is
  `Math.round(windowPercent)%` (`provider-quota-chip.component.ts:480`). So the doc's "real token counts in the row" and
  "plan name Pro" are not what the popover shows.
- The token counts and plan name are on **Settings -> Provider Quota**: the OpenCode row reads `Signed in · Pro`, then
  `Plan 34071234280/38000000000 tokens, resets in 18d 1h 26m` and the same for Monthly (screenshot
  `shot-settings-quota-token-plan.png`). The row ordering in the popover has OpenCode last, after Grok.
- The doc's "resets in ~29d" is stale arithmetic: 22 Oct from 4 Oct is 18 days, which is what the UI shows.
- No Compensation row appeared (the console reported none).
- Judged against current intended behaviour (live native-probe numbers, not the cached `1.047%` shape): PASS.

### Check 2 — strip headline prefers the Plan window: PASS

The strip entry is `OC 90%` and the tooltip names the **Plan** window (`OpenCode: Plan: ...`). Plan and Monthly have
identical used and limit values today, so the percentage alone cannot distinguish them; the tooltip text is the proof.
`PREFERRED_SUMMARY_WINDOW_IDS.opencode = ['opencode.plan']` (`provider-quota-chip.component.ts:584`).

### Check 3 — settings copy: previously PASS (2026-09-24)

Seen again in passing: with the gate closed the Settings row shows the console-source copy (see Check 4), not the old
"OpenCode does not report plan usage" text. No new claim.

### Check 4 — non-Token-Plan models stay quiet: PASS, DOM clause now confirmed

Set `defaultModelByProvider.opencode = 'opencode/mimo-v2.6-flash-free'` (`check4-dom-away.json`):
`quotaRefresh('opencode')` and an immediate `quotaGetProvider('opencode')` both return
`{ ok: false, notApplicable: true, windows: [] }` (same `takenAt`). In the rendered DOM, after the next paint:
- Settings -> Provider Quota OpenCode row reads `Not applicable`, followed by the MiMo-console explanation copy, with no
  Plan/Monthly numbers.
- The chip strip is `CC 50% CX 51% AG 21% CP 69% CU 2% GX 0%`: no `OC` entry at all.
Switching back to `xiaomi-token-plan-ams/mimo-v2.6-pro` and refreshing (`check4-dom-back.json`): `ok: true`, 2 windows,
the strip shows `OC 90%` again and the Settings row returns to `Signed in · Pro` with the token counts. The earlier
"inferred from source" caveat for the on-screen clause is therefore replaced by a real DOM observation.

### Check 5 (optional) — Reauth affordance when the console session is gone: NOT RUN

Needs James's Chrome session signed out or Chrome quit (destructive to his live browser). Not attempted.

### Cleanup

`defaultModelByProvider` restored to its original `{}` and re-read (see the provider-hardening evidence run in this batch
for the final confirmation line). No other state touched; the console cookie read is read-only.

## Evidence run — 2026-10-27 (Plan Queue, isolated warning inputs)

### Scope and current status

The only remaining open item was optional Check 5. The recorded choice was to **test the warning
with isolated inputs and preserve the live check**. That safe variant now passes through the running
dev app's main-process probe, quota IPC, pushed state and rendered quota popover. The original
real-Chrome-session sign-out/quit variant remains **OPEN, deliberately not run**. This is not a
request for James to sign out now, and it is not a waiver or a claim that real cookie disappearance
was tested. Checks 1–4 retain their earlier dated evidence; they were not rerun in this campaign.
This document keeps its existing filename for the queue coordinator's independent verification.

### Environment and method

- Ran at **2026-10-27 02:07:35–02:07:37 UTC** (London was also UTC), from the assigned queue
  worktree at base `80412201a`. Built both main and production renderer from that worktree; served
  that renderer on port 9790. No reused renderer server or copied checkout.
- The running main process reported user data `/tmp/aio-lt-queue-7d3110fe`, the assigned worktree
  as its current directory, and renderer CDP port **9791**. Port 9792 was a loopback-only main-process
  inspector used to supply reversible test inputs. This drove only the explicitly requested dev
  app, not a Chrome tab or James's packaged app.
- Enabled `Emulation.setFocusEmulationEnabled` before DOM assertions. This Electron build rejects
  `Emulation.setPageVisibilityOverride` as an unknown method; every captured DOM result nevertheless
  reported `document.hidden: false` and `visibilityState: "visible"`. No forced Angular change
  detection was used.
- Kept the registered `ThrottledAccountQuotaProbe → CompositeQuotaProbe → MimoTokenPlanProbe`
  chain and its actual service/IPC/event/renderer wiring. Temporarily selected the Token Plan model,
  supplied a reader returning `{ session: null, reason: "not-found" }`, and supplied an empty monitor
  fallback. A fetch sentinel counted console-fetch attempts and would throw if called. Synthetic
  usage was labelled `isolated fixture`; none of these numbers are a real allowance reading.
- Exercised `window.electronAPI.quotaRefresh('opencode')`, not a renderer-store replacement or a
  fabricated IPC response. The real handler calls `refreshProviderFamily`
  (`src/main/ipc/handlers/quota-handlers.ts:136`); updates are forwarded at line 209 and consumed at
  `src/renderer/app/core/state/provider-quota.store.ts:222`. The missing-session branch is
  `src/main/core/system/provider-quota/mimo-token-plan-probe.ts:163`; its Chrome message is at line
  424. The rendered warning button is
  `src/renderer/app/shared/components/provider-quota-chip/provider-quota-chip.component.ts:179`.

### Check 5 — safe isolated-input variant: PASS

1. **No session, no cached figures.** Refresh returned `success: true`, `ok: false`,
   `needsReauth: true`, `windows: []`. The rendered OpenCode popover warning read exactly:
   `⚠ Reauth needed — No MiMo console session in Chrome — sign in to the MiMo console in Chrome to see Token Plan usage`.
   The strip showed `OCreauth`; there were no invented zero-valued usage rows. One OpenCode push
   update had arrived when this DOM was captured.
2. **Previous figures survive a failed refresh.** Seeded synthetic Plan **25/100 tokens** and
   Monthly **60/200 tokens** through the actual main-process service. Before failure the popover
   displayed `Plan25%` and `Monthly30%`, with no warning. After another missing-session refresh,
   IPC preserved both windows byte-for-byte and retained their original `takenAt`
   **1793066857488**; it added `needsReauth: true` and the missing-session instruction. The DOM
   still displayed both percentages alongside the warning, and the strip showed `OC25% ⚠`.
   This exercises `retainLastKnownQuotaWindows`
   (`src/main/core/system/provider-quota-service.ts:573`), rather than merely reading its source.
3. **Monitor fallback does not hide the warning.** With the service cache cleared and a synthetic
   fallback Plan window of **25/100 tokens**, refresh returned `source: "inferred"`, `ok: true`,
   `needsReauth: true` and that nonzero window. The live popover displayed both `Plan25%` and the
   same missing-session warning; the strip retained `OC25% ⚠`. This confirms the current composite
   behaviour, superseding the historical 2026-09-24 description of warning suppression for this
   isolated scenario.
4. **Current account-based wording also reaches the UI.** Restored the production
   `MimoUsageCredentialsReader` wrapper with only its underlying Chrome reader returning the
   isolated missing-session result. Refresh produced and the popover rendered:
   `⚠ Reauth needed — MiMo usage login is unavailable. Choose Connect usage in Accounts to sign in.`
   This is the current wrapper's intended wording
   (`src/main/core/system/provider-quota/mimo-usage-credentials-reader.ts:69`), whereas Check 5's
   older exact wording belongs to the direct Chrome-reader branch exercised above.

Across these cases: **4 credential-reader calls, 4 fallback calls, 0 console-fetch attempts**.
The independent Keychain-denial variant, a real console sign-out, restoration by real sign-in,
and real Xiaomi SSO renewal were not tested. The Check 5 recipe retrieved or entered no MiMo
credentials, no real browser session was altered, and no reproduced product defect needs a remediation entry.

### Remaining live action (preserved, not claimed passed)

If the optional real-session variant is pursued later, use an authorised disposable authenticated
console profile or obtain authority before changing James's existing session. Arrange the same
Token Plan model and known previous figures, genuinely remove/expire the relevant console session,
refresh through the app, observe the warning with figures preserved, and restore that session.
This run intentionally substituted inputs at the credential boundary; it does not establish what
Chrome actually does to its cookies on quit, whether a real saved usage login takes precedence,
or whether Xiaomi SSO renews a real session. Those are the exact untested boundaries, not missing
routine agent investigation and not an outstanding request for James today.

### Verification and evidence receipts

- `npm run build:main`: exit **0**.
- `npm run build:renderer`: exit **0**; existing initial-bundle budget warning (1.63 MB against
  1.00 MB), not a build failure.
- `npm run test:quiet -- src/main/core/system/provider-quota/mimo-token-plan-probe.spec.ts src/main/core/system/provider-quota/composite-quota-probe.spec.ts src/main/core/system/provider-quota-service.spec.ts src/renderer/app/shared/components/provider-quota-chip/provider-quota-chip.component.spec.ts`:
  exit **0**, **127 tests passed across 4 files**.
- Automated isolated live Check 5 recipe: exit **0**, all four scenarios above passed. Captured
  IPC snapshots, scoped rendered DOM, focus/isolation results, counters and restoration receipts
  in `2026-09-23-mimo-token-plan-allowance_evidence/2026-10-27/check5.json` beside this document.
- `npx tsc --noEmit`: exit **0**. `npm run typecheck:spec`: exit **0**, using the project's
  required 8 GiB heap ceiling. Typecheck and cleanup receipts are recorded in the same evidence directory's
  `command-receipts.json`; `seal.json` contains SHA-256 hashes of the retained evidence files.
- No application source or tests changed. Full-suite/lint reruns are not needed for this
  evidence-only run; no claim is made that the full suite or lint ran.
- The runbook's instruction to update `livetest-backlog.md` conflicts with that file's current
  header, which explicitly says **“Do not add current status here”** and directs updates to the
  owning live-test file. Current status is therefore recorded here; the historical index is untouched.

### Restoration and cleanup

The original model map, reader and fallback source were restored and re-read successfully.
A final actual refresh returned `{ ok: false, notApplicable: true, windows: [] }`, confirming
the restored non-Token-Plan configuration cleared the synthetic figures. Removed the temporary
renderer event subscription. No sessions or automations were created by the test recipe.

Requested normal app quit and stopped the owned renderer server. The launcher exited **0**.
Saved supervisor/launcher/main PIDs, including the failed initial launch, returned `ESRCH` to
existence checks; ports **9790, 9791 and 9792** no longer answered. A process-table query was denied
by the environment (`ps: Operation not permitted`); the saved-PID and port checks supplied the
cleanup evidence instead. The first launch failed Electron sandbox initialisation; the isolated
retry used `--no-sandbox --disable-gpu` successfully. The isolated app also reported an occupied
default thin-client port and a failed hardened-mode probe; neither prevented the quota checks.

The final cleanup receipt records removal of the disposable profile, generated build output,
compile/test caches and test runtime. Pre-existing queue-provided dependencies were preserved.
Only this report and small evidence/command/seal receipts are retained; no commit, branch switch,
worktree creation, document copy or `_completed` rename was performed.

## Status — 2026-11-10

Checks 3 and 4 pass again on a fresh build; Checks 1 and 2 pass on the rendered screen using a
**synthetic** snapshot pushed into the renderer store, not a live console reading (none was available
today); Check 5 was observed in its natural state (no console session at all). The one thing this
run could not obtain is a **live** MiMo console reading: today Chrome has no console session cookies
and no saved usage login exists, so the native probe cannot authenticate. That residual is listed
under [Deferred — needs a real MiMo console sign-in](#deferred--needs-a-real-mimo-console-sign-in).
Not renamed `_livetest_completed.md` by this worker. Evidence:
[Evidence run — 2026-11-10 (Plan Queue)](#evidence-run--2026-11-10-plan-queue).

## Evidence run — 2026-11-10 (Plan Queue)

Dev app built from the assigned queue worktree (HEAD `f4cc70357`, no source changes), isolated profile
`/tmp/aio-lt-queue-f612d312`, CDP port 9652, renderer served from `dist/renderer` on loopback 4651
(production bundle first, then a development bundle so `window.ng` exists). Focus emulation:
`Emulation.setFocusEmulationEnabled` and `Page.setWebLifecycleState` both accepted; every capture
reports `document.hidden: false`. Receipts and hashes are in
`2026-09-23-mimo-token-plan-allowance_evidence/2026-11-10/` (`seal.sha256`, `command-receipts.json`).
The fresh profile sat behind first-run setup and the role-choice modal; both were cleared in the
throwaway profile only (`aiorch.setup.completed`, "Use this Mac as the main Harness").

### Live state of the console session today (why no live numbers)

- With `defaultModelByProvider.opencode = xiaomi-token-plan-ams/mimo-v2.6-pro`, `quotaRefresh('opencode')`
  returned `source: "inferred"`, `ok: true`, `plan: "Max"`, percent windows 100/100 and
  `needsReauth: true`, error `MiMo usage login is unavailable. Choose Connect usage in Accounts to sign in.`
  (`baseline-token-plan-model-refresh.json`). That is the token-usage-monitor cache
  (`~/.usage/state.json` `mimo`, plan "Max", 82.0B/82.0B), not a console reading.
- Chrome `Default` cookie store: for `platform.xiaomimimo.com` only `cookie-preferences` is present; the
  console session cookies the probe needs are absent (Xiaomi account cookies exist, but no console
  session). Profiles 1 and 2 have no Xiaomi cookies. Read-only, names only; nothing was altered.
- `/Users/suas/work/creds/mimo.env` holds only the API key and base URLs, which cannot read quota. No
  Xiaomi console login is stored, and the dev app's Connect usage flow needs an interactive Xiaomi
  sign-in (credential entry in an Electron window the secure-fill route cannot reach, possibly with
  captcha or 2FA), so I did not attempt it.

### Check 1 — chip / Settings show Token Plan windows: PASS on the rendered screen (synthetic fixture)

Seeded the renderer store (`ProviderQuotaStore.applySnapshot`, the same method the real push event
calls) with a snapshot labelled synthetic: `source: admin-api`, `plan: Pro`, tokens windows Plan
19,000,000,000/38,000,000,000, Monthly 30,400,000,000/38,000,000,000, Compensation 1,000,000/5,000,000.
- Popover MiMo section listed **Plan 50%**, **Monthly 80%**, **Compensation 20%**, each with a reset
  line (`check1-2-seeded-strip-popover.json`). Percentages only, as 2026-10-04 found.
- Settings → Provider Quota (Health group) MiMo row read `Signed in · Pro`, then
  `Plan 19000000000/38000000000 tokens`, `Monthly 30400000000/38000000000 tokens` and
  `Compensation 1000000/5000000 tokens`, each with reset text. **Re-captured 2026-11-10 (verification
  round 2):** the first receipt held only the URL and flags, so the Settings capture was redone on a
  fresh isolated app (CDP 9653, renderer 4653, same synthetic fixture). The saved receipt
  `check1-settings-seeded.json` now contains the row's rendered text and the three matched claims
  (`signedInPro`, `plan`, `monthly` all `true`), with a screenshot `check1-settings-seeded.png`.
- Not shown by this run: real token counts from a live console. The 2026-10-04 PASS with real numbers
  stands as the last live reading.
- Doc wording drift: the provider is now labelled "MiMo" in the popover and Settings (strip code still
  `OC`).

### Check 2 — strip headline prefers the Plan window: PASS (discriminating)

With Plan 50% and Monthly 80% (the fixture above), the strip entry read **`OC 50%`**, i.e. the Plan
window, even though Monthly is the more used one. This separates Plan from Monthly, which the
2026-10-04 run could not (identical values then). Source: `quotaSummaryWindow` /
`PREFERRED_SUMMARY_WINDOW_IDS.opencode = ['opencode.plan']` (`src/shared/utils/provider-quota-account-sections.ts:81`).
The popover tooltip signal named Claude at that moment (most-constrained across providers), so it is
not evidence for this check.

### Check 3 — Settings copy: PASS

With the gate closed (non-Token-Plan model) the MiMo Settings row shows the current copy: "MiMo Token Plan
usage can be checked without Chrome. In Claude, Codex & MiMo Accounts, use Connect usage for each MiMo
account and sign in to its Xiaomi console. Harness saves that session securely … A configured Chrome
profile remains available as a fallback; the API key cannot read usage." The old "does not report plan
usage" text is absent (`check3-4-gate-away.json`). This copy supersedes the doc's "Chrome cookies" wording
(saved Connect-usage login first, Chrome as fallback), which matches the later saved-session work.

### Check 4 — non-Token-Plan models stay quiet: PASS (IPC and DOM)

Set `opencode/mimo-v2.6-flash-free`: `quotaRefresh('opencode')` and `quotaGetProvider('opencode')` both
returned `{ ok: false, notApplicable: true, windows: [] }`. In the DOM the MiMo Settings row read
`Not applicable` plus the explanation copy with no numbers, and the strip was
`CC 98% CX 13% AG 0% CP 5% CU 18% GX 0%`, with no `OC` entry (`check3-4-gate-away.json`). Switching back to
the Token Plan model and refreshing returned numbers again (the monitor-cache windows, `Max`, 100%), the
Settings row returned to `Signed in · Max` with plan/monthly, and the strip showed `OC 100% ⚠`
(`check4-back.json`).

### Check 5 (optional) — reauth affordance: natural no-session state observed

Without any contrived input, the app is in the "no usable console login" state today (see above). After
the Token Plan model was selected and refreshed: strip `OC 100% ⚠`; popover MiMo section shows
**"Signed out of MiMo."** with **Sign in** and **Details** buttons (`quota-reauth-row-opencode`,
`quota-reauth-opencode`, `quota-reauth-details`) while the previous Plan/Monthly percentages stay
(100%, not zeros); the refresh error reads `MiMo usage login is unavailable. Choose Connect usage in
Accounts to sign in.` (`check5-natural-missing-session.json`). Clicking Details did not change the rendered
text. The doc's old wording ("⚠ Reauth needed — No MiMo console session in Chrome …") has been replaced
by this banner since the 2026-10-27 run. Still not tested: a real sign-out of James's console session and
restoring it by sign-in, and real SSO renewal (see the deferred section).

### Verification

- `npm run build:main`: exit 0. `npm run build:renderer`: exit 0 (initial bundle budget warning only).
  `npx ng build --configuration development`: exit 0.
- `npm run test:quiet -- mimo-token-plan-probe, composite-quota-probe, provider-quota-service,
  provider-quota-chip.component, provider-quota-settings-tab.component specs`: exit 0, 5 files,
  148 tests passed.
- `npx tsc --noEmit`: exit 0. No application source or test changed, so no full-suite or lint rerun and
  no claim that either ran. No defect reproduced, so no remediation-register entry.

### Restoration and cleanup

`defaultModelByProvider` set back to `{}` and re-read (`{}`). The dev app was closed with CDP `Browser.close`;
port 9652 no longer answers. **Residual (still open after round 2):** the small loopback-only static file server I started in the
first run for the renderer (node PID 88300, port 4651) is still listening; `kill -TERM` is refused with
`operation not permitted` in this session, and I did not work around that. It only serves static files
and holds no data; it needs stopping from an unrestricted shell (`kill 88300`). The round-2 re-capture
used its own server on port 4653, which was stopped and confirmed gone. Removed the isolated profile, built
`dist/` output and scratch helpers; `node_modules` kept. No automations or sessions were created, nothing
committed, no `_completed` rename.

## Deferred — needs a real MiMo console sign-in

### Live token counts from the real console (Checks 1 and 2)

- Steps: sign in to the MiMo console with a real Xiaomi login, either through Accounts → Connect usage in
  a dev or packaged app or in Chrome (default profile). Select a `xiaomi-token-plan-*` OpenCode model,
  refresh quota, and read the Settings → Provider Quota MiMo row and the strip.
- Expected result: `Signed in · <plan>` with real `used/limit tokens` for Plan and Monthly, the reset date,
  and a strip headline equal to the Plan percentage (Compensation row only when the console reports a
  non-zero limit).
- Why deferred: the probe needs a live console session. Today none exists (no console cookies in
  Chrome, no saved usage login, API key cannot read quota) and the sign-in is an interactive Xiaomi
  credential step that this worker may not type or fill. The rendering itself passed on a
  synthetic snapshot above and a real reading last passed on 2026-10-04.

### Real session sign-out variant of Check 5

- Steps: with a live console session and known previous figures, genuinely quit Chrome or sign out of the
  console (or remove the saved usage login), refresh quota, observe, then sign back in.
- Expected result: the "Signed out of MiMo. Sign in" banner appears, the previous numbers are not replaced
  with zeros, and signing back in restores live numbers.
- Why deferred: needs a live console session first and is destructive to James's own browser or account
  session; optional by the document's own wording.
