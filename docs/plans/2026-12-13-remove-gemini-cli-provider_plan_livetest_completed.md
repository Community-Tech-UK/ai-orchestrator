# Remove the Gemini CLI provider: live test

> **Found a defect while running these checks?** Record it in
> `docs/plans/livetest-remediation-register.md` as a new `LT-NNN` item (index row plus observed
> behaviour, root cause, required behaviour, and acceptance), reserving the number with
> `node scripts/next-lt-id.mjs --reserve`. Per-check evidence stays in this file.
>
> Before continuing, read `docs/plans/livetest-campaign-runbook.md`.

Plan: [2026-12-13-remove-gemini-cli-provider_plan_completed.md](2026-12-13-remove-gemini-cli-provider_plan_completed.md)

**Status:** closed 13 December 2026; every check passed (see Result).

**Prerequisites:** a Harness copy rebuilt with this change, on a computer with `agy` installed and signed in and no
`gemini` binary. Since 13 December 2026 both test computers list `agy` (James set up the test Mac), so start the copy with `dev-app.js start --mac --needs agy`.

## Antigravity quota row without the gemini binary

**Steps**
1. Confirm `which gemini` finds nothing and `agy` is signed in.
2. Start the rebuilt copy.
3. Open Settings, Provider Quota and press **Refresh now** on the Antigravity row.

**Expected:** the Antigravity row shows "Signed in" and its usage windows (a reset time appears only when Google sends
one; unused windows have none). No row or notice mentions the Gemini CLI, and no sign-in-again warning appears. The
title-bar quota strip leaves Antigravity out on purpose, so it is not part of this check.

**Result (13 December 2026, test Mac, PASS):** no `gemini` on PATH, `agy` installed with its sign-in item present. The
row read "Signed in · personal" with Claude/GPT 5-hour and weekly windows at 0/100; Refresh now left them unchanged; no
Gemini CLI wording or sign-in warning anywhere on the page. Details in the history file.
