# Browser Gateway: choosing the Chrome profile for a new tab — Live Test

> **Found a defect while running these checks?** Record it in
> `docs/plans/livetest-remediation-register.md` as a new `LT-NNN` item (index row plus observed
> behaviour, root cause, required behaviour, and acceptance). Run `node scripts/next-lt-id.mjs` for
> the next identifier. Per-check evidence stays in this file.
>
> Before continuing, read `docs/plans/livetest-campaign-runbook.md`.

No plan document: this was a direct fix on 14 November 2026. It closes the known limit
"`open_tab` with no target opens in whichever working profile polls first" in
[2026-10-15-browser-gateway-multi-profile_plan_completed.md](2026-10-15-browser-gateway-multi-profile_plan_completed.md).

**What changed.** When a computer runs the extension in several Chrome profiles,
`browser.find_or_open` now opens a new tab in the profile agents have used for that website in the
last 30 days (from `browser_audit_entries`), else the profile agents use most on that computer.
A history-based choice also skips a same-site tab in another profile. Agents see each shared tab's
`chromeProfile` (first 8 characters of the install id) in `list_targets` and `find_or_open`
results, can pass `chromeProfile` to `find_or_open`, and get a `reason` note naming the other open
profiles. Code: `src/main/browser-gateway/browser-chrome-profile-choice.ts`, `countChromeProfileUse`
in `browser-audit-store.ts`, `findOrOpen` in `browser-target-discovery-operations.ts`.

**Incident.** 2026-11-13 20:01 UTC: the Daily Marketplace automation's `find_or_open` for
`https://www.facebook.com/marketplace/` on windows-pc opened in install `cfe036dd` (not signed in to
Facebook). Every earlier nightly run used `0b779001`. 30-day history: `0b779001` 1,948 Facebook
actions, `cfe036dd` 3.

**Prerequisites (why these checks were deferred):**

1. Coordinator only. The running Harness is the packaged app built before this change; it needs a
   rebuild and restart. James restarts Harness himself; never restart it while sessions are live.
   No worker or extension update is needed: bound commands already reach a single install.
2. Both Chrome profiles on windows-pc open, each with the extension enabled (`cfe036dd` is only
   connected some of the time). Confirm with `browser.list_targets` (`computer: "windows-pc"`,
   `refresh: true`) that tabs from both `chromeProfile` values are listed.

All browser work runs on windows-pc through the Browser Gateway. Never use the Mac browser.

## Checks

| # | Check | Steps | Expected | Status |
|---|---|---|---|---|
| 1 | Profiles visible | `browser.list_targets` with `computer: "windows-pc"`, `refresh: true` | Each shared tab carries `chromeProfile`; tabs from both profiles show `0b779001` and `cfe036dd` | Pass 16 Dec 2026 (two profiles on a test-Mac stand-in) |
| 2 | New tab opens in the website's profile | With no Facebook tab open in either profile, `browser.find_or_open` `url: "https://www.facebook.com/marketplace/"`, `computer: "windows-pc"`, then `browser.snapshot` | Result `data.chromeProfile` is `0b779001`; `reason` says it was chosen because agents used www.facebook.com there and names `cfe036dd`; the snapshot shows Facebook signed in | Pass 16 Dec 2026 (stand-in, plus the real 29 Nov Facebook run) |
| 3 | Requested profile | `browser.find_or_open` same URL with `chromeProfile: "cfe036dd"` | The tab opens (or is reused) in `cfe036dd`; `reason` says "as requested" | Pass 16 Dec 2026 (stand-in, plus a real 29 Nov call) |
| 4 | Unknown profile refused | `browser.find_or_open` with `chromeProfile: "deadbeef"` | `decision: denied`, `reason` starts `chrome_profile_not_open` and lists both open profiles; no tab opens | Pass 16 Dec 2026 (windows-pc with one profile; both listed on the stand-in) |
| 5 | One profile open | Close the `cfe036dd` window (with James's agreement), wait 40 s, repeat check 2 | Opens in `0b779001` with no `chrome_profile` note | Pass 16 Dec 2026 (windows-pc, Facebook form) |
| 6 | Next nightly Marketplace run | Read the next "Daily Marketplace Mac Hunt" run's audit rows (`sqlite3 -readonly` on `rlm/rlm.db`, `tool_name = 'browser.find_or_open'`, `url LIKE '%facebook%'`) | `profile_id` contains `p.0b779001`; the run reports listings, not a sign-in block | Pass 8 Dec 2026 |

## Evidence

## Evidence run — 8 December 2026

Run by the Plan Queue livetest worker, from this Mac's Harness session through the Browser Gateway
(`computer: "windows-pc"`; nothing opened on the Mac). The installed Harness was rebuilt on 7 Dec,
and its `browser.find_or_open` now accepts `chromeProfile`, so prerequisite 1 is met. Prerequisite 2
is **not** met: `browser.list_targets` with `refresh: true` returned 61 tabs, all with
`chromeProfile` `0b779001`; none from `cfe036dd`. `browser.health` shows windows-pc's extension
channel `fresh`, so the other profile's extension is simply not connected right now.

| # | Result | Evidence |
|---|---|---|
| 1 | Partly run, Open | Every tab carries `chromeProfile` (check passes for that half). Only `0b779001` appears; `cfe036dd` is absent. |
| 2 | Not run, Open | A signed-in Facebook Marketplace tab is already open in `0b779001`, and `cfe036dd` is not connected. The check needs no Facebook tab and both profiles. Closing James's tab was not authorised. A plain `find_or_open` of the Marketplace URL reused that tab (`chromeProfile: 0b779001`), which shows nothing about the history choice. |
| 3 | Partly run, Open | `chromeProfile: "cfe036dd"` was refused with `chrome_profile_not_open` (it is not connected), so the "opens or reuses in `cfe036dd`, reason 'as requested'" half could not be seen. |
| 4 | Partly run, Open | `chromeProfile: "deadbeef"` returned `decision: denied`, `outcome: not_run`, reason `chrome_profile_not_open: Chrome profile "deadbeef" is not open on this computer. Chrome profiles open on this computer: 0b779001. Pass one of those as chromeProfile, or leave chromeProfile out.` No tab opened. The "lists both" part needs `cfe036dd` connected. Audit ids `9e19bcd0…`, `72477864…`. |
| 5 | Partly run, Open | With only `0b779001` connected (the check's starting state, reached without closing anything), `find_or_open` of `https://example.com/` opened in `0b779001` with no `reason` note. I closed that tab. The Facebook-specific version was not run because a Facebook tab is already open. |
| 6 | Pass | `browser_audit_entries` (`rlm.db`, read-only), `tool_name='browser.find_or_open'`, `url LIKE '%facebook%'`, from 14 Nov to 8 Dec 2026: 32 `allowed` rows, every one with `profile_id` containing `p.0b779001`, none with `cfe036dd`. The "Daily Marketplace Mac Hunt" runs of 1, 2, 3, 4, 5 and 7 Dec all `succeeded`; the 7 Dec (20:00) and 5 Dec summaries list real Marketplace deals (St Albans Mac Studio £995, Hitchin MacBook Pro £1,200), not a sign-in block. Caveat: these opens probably reused the Facebook tab already in `0b779001`, so this shows the incident has not recurred, not that the history choice was exercised. |

**Remaining to close this document.** Checks 1, 2, 3, 4 and 5 need Chrome profile `cfe036dd` open on
windows-pc with its extension enabled (prerequisite 2), and checks 2 and 5 also need the Facebook tab
in `0b779001` closed. Nothing agent-runnable fixes this: it is the state of James's Chrome on the PC.

## Finding, 11 December 2026: the extension is already on; only a window is missing

Read-only check of windows-pc's Chrome folder (`Local State` and each profile's `Secure Preferences`, names and extension fields only, over the PC's test SSH). The PC has eight Chrome profiles. The Harness extension (`jbkobgefdoglecnehdhfpgjamiginjfo`, unpacked) is installed and enabled, with no disable reasons, in four of them: `Default` ("James"), `Profile 4` ("communitytech.co.uk"), `Profile 5` ("adaptoxford.org.uk") and `Profile 7` ("CAUK"). `last_active_profiles` is `Default` only. So `cfe036dd` is one of profiles 4, 5 or 7, and it connects only when that profile has a window open. Nothing needs switching on, so do not ask James to enable the extension. Prerequisite 2 only needs one of those profiles' windows open. Agents cannot open one: Harness deliberately refuses to let an agent launch or drive the operator's Chrome (`exec_on_node` and the worker's shared-browser guard), and the PC's test SSH has no Windows interop. Checks 1 to 5 therefore wait until such a window happens to be open. Check with `browser.list_targets` `refresh: true` before each attempt, and do not ask James to open one just for this test.

## Evidence run — 16 December 2026

Run by the Plan Queue livetest worker, 22:15 to 22:40 UTC on 15 December. Nothing was opened on James's Mac.

Three kinds of evidence are used, and each check says which:

- **windows-pc today:** the installed Harness, through the Browser Gateway. Only `0b779001` was connected.
- **windows-pc in the past:** rows the installed Harness wrote to `browser_audit_entries` (`rlm.db`, read-only) while a
  second profile was open.
- **Stand-in:** an isolated copy built from the queue branch (tree `b7cea5dfa0d833665a1608449f87c78af72a0363`, dev mode, on
  the test Mac), one disposable worker, and **two** Chrome for Testing 159.0.8154.59 browsers on that worker, each with the
  real extension and its own user-data folder, so two install ids: `96d0ab73` (A) and `b595599a` (B). The website was a
  loopback page that says whether that browser holds its sign-in cookie. Recipe: "Two Chrome profiles on one disposable
  computer" in the campaign runbook.

**About `cfe036dd`.** It has no successful action since 13 November. Other second ids have connected since (`80490aa9`,
21 to 29 November; `553b8855`, 12 to 13 December). The checks are read as "the second Chrome profile"; the stand-in and the
past rows are what show the two-profile behaviour, not a fresh run with `cfe036dd` on the PC.

History built in the stand-in before the history checks: A signed in to `127.0.0.1:18765` (one open, two snapshots); B had
more actions overall (mainly `127.0.0.1:18766`) and the only use of `localhost:18765`. Successful actions per profile at
the end of the run:

| Website | A `96d0ab73` | B `b595599a` |
|---|---|---|
| `127.0.0.1:18765` | 21 | 4 |
| `127.0.0.1:18766` | 1 | 9 |
| `localhost:18765` | 2 | 7 |
| `localhost:18766` | 0 | 3 |

### Check 1: profiles visible

- windows-pc today: `list_targets` with `refresh: true` returned 127 entries, every one with a `chromeProfile` (all
  `0b779001`).
- Stand-in: `list_targets` returned tabs from both, `b595599a .../keeper-b` and `96d0ab73 .../keeper-a` (audit `8217258f`).

> Passed (16 Dec 2026)

### Check 2: new tab opens in the website's profile

- Stand-in, no tab for the site in either profile, three times running: the new tab opened in A with "chosen because agents
  have used 127.0.0.1:18765 there before. Other Chrome profiles open on this computer: b595599a", and the snapshot read
  "Signed in to the test site" (audits `ecad4a2a`, `81773e6b`, `bbe01ce4`). B was the busier profile at that point, so the
  website history decided it. The reverse site `localhost:18765` opened in B (`b0f44b54`), and a site neither had used
  opened in the busier B with "agents use it most on this computer" (`f417d418`).
- Stand-in, with the same site already open in B only: the history choice did not reuse B's tab and opened one in A
  (`408ad2b0`).
- windows-pc in the past, the real case: `afc9f3ec`, 29 November 20:00:58 UTC, `find_or_open` for Facebook with `80490aa9`
  also open: "Opened a new Chrome tab", in `0b779001`, "chosen because agents have used www.facebook.com there before.
  Other Chrome profiles open on this computer: 80490aa9". That session was the nightly "Daily Marketplace Mac Hunt" (run
  `6fafa6ff`, `succeeded`), whose summary lists real prices, so Facebook was signed in.
- windows-pc today: the Marketplace URL opened a new tab in `0b779001`, signed in (no reason note, as only one profile was
  open; see check 5). Last 30 days on that PC: `0b779001` 3,839 successful Facebook actions, `80490aa9` and `553b8855` none.

> Passed (16 Dec 2026)

### Check 3: requested profile

- Stand-in: `chromeProfile: "b595599a"` opened a tab in B with "as requested" (`724085dc`), and the same call again reused
  that tab (`0c5b5ae1`, same Chrome tab id `17722609`).
- windows-pc in the past: `631cc526`, 29 November 12:06:31 UTC, `chromeProfile` `80490aa9` opened a new tab there, "as
  requested".

> Passed (16 Dec 2026)

### Check 4: unknown profile refused

- windows-pc today: `chromeProfile: "deadbeef"` gave `decision: denied`, `outcome: not_run`,
  `chrome_profile_not_open: ... Chrome profiles open on this computer: 0b779001.` No tab (`6e163f39`).
- Stand-in with two profiles: the same refusal listed `96d0ab73, b595599a`, and `list_targets` showed the same four tabs
  before and after (`71511ff1`).

> Passed (16 Dec 2026)

### Check 5: one profile open

- windows-pc today, the Facebook form as written: only `0b779001` was connected (confirmed by the check 4 refusal) and no
  Facebook tab was listed, so nothing had to be closed. `find_or_open` for `https://www.facebook.com/marketplace/` opened a
  new tab in `0b779001` with no `reason` at all (`7e1778bb`), and the snapshot showed Marketplace signed in (`7d92ad26`).
  I closed that tab, which I had opened (`e7c685bd`).
- Stand-in: B's browser ended, 40 s wait; the same URL opened in A, signed in, with no note (`9199a1c1`). A site whose
  history was only in the closed B opened in A with `chrome_profile_closed: agents have used localhost:18765 in Chrome
  profile b595599a ...` (`e1d25d19`).

> Passed (16 Dec 2026)

### Check 6: next nightly Marketplace run

Already recorded as passed on 8 December; not run again.

> Passed (8 Dec 2026)

### Cleanup and gates

- Stand-in removed: fixture server stopped, `gateway-balance stop` reported `processesGone`, `browsersGone`, `nodesRevoked`
  and `folderGone` all true, the caller session terminated, the copy stopped, its temporary folders deleted from the test
  Mac, and no process naming them was left.
- `npm run test:quiet` on the two Chrome-profile spec files: 2 files, 21 tests passed.
- No defect found in the profile choice.
