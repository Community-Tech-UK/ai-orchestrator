# Is MiMo good value next to Claude and Codex for our Harness work? Comparison plan

> **Superseded 30 Nov 2026:** James decided to stop using MiMo, so this document is closed without running its remaining work or checks. Nothing in it was verified by this closure; the code already on `main` is unchanged.

On main: no (a study; the Status below records no product code).

## Status

**Pilot (29 Nov) and extra round (30 Nov 2026) run and scored.** 9 usable implementation jobs (pilot L2 excluded):
first-time passes Claude 7, Codex 7, MiMo 7; with finishers 9, 9, 8 (MiMo stalled on both long jobs). Bugs 4/4 and features 3/3 for every arm with finishers. Reviews under marking guide v2 are consistent:
means Codex 3.9, Claude 3.0, MiMo 2.1. MiMo's B3 result changed between identical runs; 6 of 7 MiMo extra-round sessions
ended mid-turn (app predates `send`). Study allowance so far: MiMo about 3.3B of 9B, Claude 9 of 15 points, Codex 4 of 15,
no top-ups. Reading: rule 3 not met (MiMo 11 points below best), rules 1-2 need Phase 0 facts, so rule 5 applies.
Evidence: `..._evidence/2026-11-29-trial/` `results.md`, `extra-round-results.md`, `runs-extra.csv`, `scores-extra.csv`;
decisions memo updated 30 Nov.
**Decided (James, 30 Nov 2026):** subs@ MiMo is already set to cancel (james@ expired 23 Nov); credits last to 10 Dec.
Still open: James's own spot-check, billing U3 to U5, and a Harness rebuild so trials
can use `send`. A trial note in Claude's shared reviewer memory was moved out.
Delegation as the coordinator recorded it (29 Nov, "you do all these things"): keep both plans; run the extra round within the same caps
(9B MiMo credits, 15% of each weekly window, no top-ups); rewrite L2; spot-check by an AI agent; `send` plan
[2026-11-29-account-trial-send-message_plan_completed.md](2026-11-29-account-trial-send-message_plan_completed.md) since landed.

## Current as-built state

(Items 1 to 6 below date from 3 November and are superseded by the Status above where they say no trial ran.)

1. **Round-9 finding 1: open.** Actual pilot runs, blind scoring, matched accepted-task
   costs, expansion assessment and final D2 remain required. Fresh filesystem checks
   find no actual `runs.csv` or `scores.csv`. No trial, finisher or judge was dispatched.
   Historical provider totals and templates cannot replace comparison outcomes.
2. **Finding 2: open.** Retained spending rows still total 110, with 28 unknown.
   The five retained baseline source hashes and all 32 frozen task-document pins
   match their previous records. This checks unchanged evidence, not invoice truth
   or completeness. U3 tax/card fees, U5 payer/scope, per-account interruptions and
   missing Codex/MiMo reset history remain open. No Phase 0 item newly closes.
3. **Finding 3: open and blocking the pilot.** The retained 3 November 10:12 UTC
   Windows account observation reports 82,015,973,228 / 82,000,000,000 credits used,
   with zero included credits available. This response did not revisit the console
   or infer renewal from its validity date. No top-up, replacement account,
   reservation or settings change was made. Trial execution requires actual usable
   included allowance, execution scope consistent with the recorded authority,
   clean historical gates, isolated arms and supported reservation/restoration.
4. **Finding 4: open with the study.** The existing live-check document cannot close
   this study. Trial/scoring/cost/decision work remains in this active plan. No new
   completion deferral or `_completed` rename was made.
5. **Finding 5: confirmed preparation-only scope.** The merge-base-to-HEAD diff
   contains the pricing regression spec and two pinned model constants, in addition
   to handover records. They do not deliver the study. No new application source,
   tests, dependencies or configuration changed in this response. Fresh targeted
   and static results are recorded in the current report; they do not establish
   trial readiness or a full-suite pass. No additional software feature is needed
   to disguise missing study outcomes.
6. **Integrity and ownership.** Before edits, all 654 prior seal file pins matched.
   The prior plan/report are archived in the round-9 evidence folder. This plan and
   its existing live-check document remain root-only and untracked; no linked spec
   is identified by this plan. The original requirements and checklist below remain
   unchanged. No staging, commit, branch/worktree operation or completion rename
   was performed. Previous full-suite and historical-baseline failures remain
   historical failures, irrespective of focused successes.

Current report and per-finding evidence:
[round-9 handover](/Users/suas/work/orchestrat0r/ai-orchestrator/.worktrees/queue/2026-10-26-mimo-value-comparis-a484b2/docs/plans/2026-10-26-mimo-value-comparison_report.md).
[Round-9 retained-record checks](/Users/suas/work/orchestrat0r/ai-orchestrator/.worktrees/queue/2026-10-26-mimo-value-comparis-a484b2/docs/plans/2026-10-26-mimo-value-comparison_evidence/2026-11-03-round9-response/records-check.json).
[Last retained allowance observation](/Users/suas/work/orchestrat0r/ai-orchestrator/.worktrees/queue/2026-10-26-mimo-value-comparis-a484b2/docs/plans/2026-10-26-mimo-value-comparison_evidence/2026-11-03-round8-remediation/browser-allowance.json).
[Prior plan and historical authority record](/Users/suas/work/orchestrat0r/ai-orchestrator/.worktrees/queue/2026-10-26-mimo-value-comparis-a484b2/docs/plans/2026-10-26-mimo-value-comparison_evidence/2026-11-03-round9-response/prior_plan.md).
[Existing live-check dependency list](2026-10-26-mimo-value-comparison_livetest_superseded.md).

The historical 1 November eight-task approval and its 9B/15% limits are retained,
not independently reverified here. This resume explicitly records preparation-only
scope. No authority for purchases, replacement accounts, subscription changes,
optional instrumentation or expanded trials is inferred. No trial may proceed merely
because an expiry date or future renewal is expected. Repeating static checks cannot
supply the absent trial results or historical financial/account facts.

## The answer so far

Earlier observations below retain their collection dates. The current as-built state above
supersedes earlier readiness, allowance and ownership statements.

**Update from execution:** OpenCode's local assistant-message metadata implies about 188.76B
MiMo credits after the time-of-day discount, within about 2.6% of the updated, inferred Xiaomi
counter total of 193.83B (reasoning/upgrade assumptions remain explicit). Harness's separate log
still contains only 3.753B. The large gap is therefore explained at aggregate scale by records
present in OpenCode but absent from that log; its precise software cause is not established.
Billing evidence also reveals a 62,500-credit OpenAI grant and an auto-reload-off notice from
13 October. Current remaining credit and settings are unknown, so historical paid reloads do
not establish the marginal cash cost of replacing MiMo today. See the linked baseline report.

**27 October follow-up:** Xiaomi's direct subs-account daily records and OpenCode differ by
0.1354% in tokens; the discounted credit estimate is 0.3888% below Xiaomi's precise counter.
The subs account's first charge is confirmed at US$88, with auto-renewal enabled at US$100 on
10 November. Community Tech ChatGPT's Pro200 payment of £147.98 on 8 October is also confirmed;
access still ends 8 November. MiMo tax/card conversion and shutupandshave's current Codex grant
balance remain unknown. The paid trial has not started.

**31 October follow-up:** the direct Codex allowance endpoint confirmed the expected
shutupandshave identity and reports **0 available credits** and **94% weekly usage**, resetting
4 November at 06:35:32 UTC. This resolves today's available-credit balance, not the grant's
transaction history or the plan fee/renewal. Both MiMo accounts now show 100% used in the monitor;
subs is independently confirmed in its console. ClaudeSUAS shows 4% weekly usage after reset.
The subs US$100 renewal on 10 November and Community Tech ChatGPT's cancelled access until
8 November were re-read on Windows. A provider notice announces lower Pro 200 included usage
from 30 October; earlier percentages are not proof of identical current capacity. The linked
dated report records the source times, limits and unchanged authority boundary.

**Additional 31 October receipt check:** `spending.csv` now includes the separate 28 October
US$50 payment (receipt's GBP amount £39.02; quoted rate 0.7804). The account is explicitly
unconfirmed. It is not assigned to the primary Max upgrade or either renewal. The earlier
£410.78 October known-GBP subtotal becomes **£449.80**, still a partial cash subtotal, not
total cost. U3 remains open: this receipt supplies neither itemised VAT nor a separate bank fee.
Community Tech's 30/31 October Claude notices also supersede the historical Max20x name and
five-hour-limit description for that account only; they are not proof of other accounts' rollout.

The following numbered observations are the **initial 26 October investigation**, retained with
their original dates and qualifications, not a claim that all figures are still current. Its
35-landed MiMo snapshot predates the later 36-landed evidence table; neither is a quality ranking.

We cannot yet say whether MiMo is better value. What we can say from the records:

1. **The two subscriptions of roughly £100 each are both Xiaomi MiMo Token Plans, and both belong to
   Community Tech.** One Xiaomi account is `james@communitytech.co.uk`. Harness calls it "SuasMimo",
   even though it is not the shutupandshave account. The other is `subs@communitytech.co.uk`
   ("ComTechSpare" in Harness). Both are now on the **Max** plan. Max is listed at $100 a month,
   which comes to about **£78** at the exchange rate on our receipts, before any card fee. That is
   less than the £100 assumed. See section 1.
2. **MiMo allowances run out long before the month ends.** james@ used its whole Pro allowance in
   18 days. subs@ used its whole Max allowance in about 11 days. james@ used 89% of its new Max
   allowance in about 4½ days. When MiMo runs out it simply stops: there is no pay-as-you-go
   overage. Claude and Codex instead keep going on paid top-ups. Those top-ups are the real "extra
   cost" today. Claude (shutupandshave) had about £418 of extra usage in September. Codex
   (shutupandshave) had credit reloads of about $821 between 15 September and 13 October (helper
   reading of receipts, see 1.2).
3. **Harness records only a small fraction of the MiMo usage that Xiaomi counts.** Harness's
   MiMo token counts since 22 September come to roughly 3.8 billion credits at Xiaomi's published
   rates. Xiaomi's own counters show about 193 billion credits used over the same period. Until
   that is explained, nobody can say what one MiMo task costs (unknown U1).
4. **Existing Plan Queue history gives hints, not a fair comparison.** Since 26 September, items
   that Codex worked on landed 82 times and parked 126 times. MiMo landed 35 and parked 174, and 41
   of those MiMo items parked on the round limit. Claude landed 32 and parked 298, almost all
   errors before any work started. The documents differ, the time periods differ, and many items
   parked because of Harness faults rather than the model. A controlled trial is needed.

## Contents

- 0 Scope and what was checked
- 1 Facts: subscriptions, money and allowance (observed)
- 2 How Harness records usage today (verified in code)
- 3 Facts vs estimates vs unknowns
- 4 Phase 0: baseline from existing records (no spend)
- 5 Phase 1: build the task set (no spend)
- 6 Phase 2: the pilot trial (approved; allowance and setup pending)
- 7 What we measure and how
- 8 Independent assessment
- 9 Expanding the trial
- 10 Decision rules
- 11 Optional small instrumentation (separate, each needs approval)
- 12 Key dates
- 13 Risks
- 14 Checklist

## 0 Scope and what was checked

Comparison: **Xiaomi MiMo-V2.6-Pro** (via OpenCode in Harness, model id
`xiaomi-token-plan-ams/mimo-v2.6-pro`, the only MiMo model in Harness's cost log since 26 September)
against **Claude** (model alias `opus` in Harness) and **Codex** (`gpt-6.1-sol`, the main Codex
model in the log). Other providers (Copilot, Cursor/Grok, Antigravity, local models) are out of
scope except as alternative finishers.

Rejected-decision register read first (`docs/decisions/rejected/`). Stances that constrain this plan:

- "Maximum effort as a savings lever": rejected. So the trial runs every model at its **normal
  production setting**, not maximum effort.
- "Strip James's plugins and servers from machine-started Codex": rejected. So the trial does not
  remove tools from Codex to make the arms look equal. Tool differences are recorded instead (7.3).
- "Shared rate-limit pacing/admission gate": rejected. So this plan proposes no new pacing feature.

The usage-bar screenshot was absent from the forwarded planning message. On 3 November it
was recovered from the original 26 October Harness conversation attachment and inspected.
Step 0.1 is now done; the dated report compares all visible strip labels, values and colours
and records the unavailable installed-build identifier.

How facts were gathered (2026-10-26, all read-only):

- Harness settings via `$AIO_MCP settings get providerAccountProfiles` (identities redacted).
- Harness data folder `~/Library/Application Support/harness/`: `cost-attribution/*.jsonl`,
  `rlm/rlm.db` (`provider_limit_events`, `outcomes`) and `loop-mode/loop-mode.db`
  (`plan_queue_runs`, `plan_queue_items`, `loop_runs`, `loop_iterations`). All read with
  `sqlite3 -readonly`.
- The standalone usage monitor `~/.usage/state.json`, `~/.usage/history.jsonl` and
  `~/work/token-usage-monitor/capture.py`.
- Billing emails in the communitytech and shutupandshave mailboxes, through the read-only IMAP
  tool. Amounts were read from receipts. Nothing was sent or changed.
- Official pricing pages, fetched with WebFetch or curl. No browser was used.

## 1 Facts: subscriptions, money and allowance (observed)

### 1.1 Accounts configured in Harness

Source: `providerAccountProfiles` setting, read 2026-10-26.

| Harness label | Provider | Plan label | Login (redacted) | Billed to |
|---|---|---|---|---|
| ClaudeSUAS (legacy) | Claude | max | j***@shutupandshave.com | shutupandshave: Max 20x |
| ClaudeComTech | Claude | max | j***@communitytech.co.uk | communitytech: Max 20x |
| ClaudeAdapt | Claude | team | j***@adaptoxford.org.uk | Adapt Team plan. No billing mailbox here, so cost unknown |
| CodexSUAS (legacy) | Codex | (none) | (none recorded) | shutupandshave ChatGPT Pro (probable; charge not found) |
| CodexComTech | Codex | prolite (out of date: now Pro 200) | j***@communitytech.co.uk | communitytech ChatGPT Pro 200 since 8 Oct. **Cancelled: ends 8 Nov 2026** |
| SuasMimo (legacy, Amsterdam) | MiMo | (none) | (none recorded) | Xiaomi account **james@communitytech.co.uk** (inferred, see below) |
| ComTechSpare (Amsterdam) | MiMo | (none) | (none recorded) | Xiaomi account **subs@communitytech.co.uk** (inferred, see below) |

Which Xiaomi account is which Harness profile is inferred from two matching dates. Each pair of
sources is independent:

- **SuasMimo = james@.** The 23 Sep allowance spec read the legacy profile as plan "Pro" with
  period end 22 Oct 23:59:59 (`2026-09-23-mimo-token-plan-allowance_spec_completed.md`, contract
  item 5). james@ bought Pro Monthly on 22 Sep and was reminded that it expires 22 Oct 23:59:59.
- **ComTechSpare = subs@.** Harness recorded ComTechSpare's limit on 20 Oct with resume time 10 Nov
  23:59:59 (`provider_limit_events`). subs@ bought Max Monthly on 10 Oct.

### 1.2 What we pay (receipts)

GBP is the amount charged unless marked. "Helper" means a helper agent read the receipt and I
re-checked only the date and count. Every other row I read myself.

| Subscription | Latest charges found | Renewal terms |
|---|---|---|
| MiMo james@ | 22 Sep Pro $44.00 = £34.26 (first-purchase 12% off). 22 Oct Pro renewal $50.00 = £38.82. 22 Oct "Max Monthly" $50.00 = £38.82 on a second card | Monthly auto-renew in USD via Stripe/Onelink. Next renewal 22 Nov at Max price (probably $100; inferred) |
| MiMo subs@ | 10 Oct Max Monthly **US$88.00** (first-month trial price; one charge, despite two confirmation emails). Billing page read on the Windows PC on 27 Oct; the page shows no GBP amount or tax line | **Auto-renewal on. Next charge US$100.00 on 10 Nov 2026**, then monthly until cancelled. Valid until 10 Nov 23:59:59 UTC. The separate API-billing view displayed $0.00 during this read; that view does not measure Token Plan fees |
| Claude shutupandshave Max 20x | 10 Oct £150.00. Extra usage: Sep £337.32 + £81 prepaid (helper). Oct top-ups £10.01, £11.41, £12.34 and £11.11 = £44.87. The September top-ups show "Partially refunded" (the VAT refund) | Billing page read on the Windows PC on 26 Oct: "Max plan, 20x more usage than Pro", "auto renew on Nov 10, 2026". Auto-reload is on: "Top off to £15 when your balance is £5" (balance £5.34). It also has $200 of monthly API credit linked to Shut Up And Work Ltd, next due 12 Nov |
| Claude communitytech Max 20x | 16 Oct £150.00 (helper checked receipt) | Monthly on the 16th |
| ChatGPT communitytech | 16 Sep Pro 100 £74.17, with tax explicitly £0 on that receipt. **8 Oct Pro 200 £147.98** (billing page read on the Windows PC on 27 Oct); October's tax amount is not shown and remains unknown. The account's VAT registration is marked verified, which does not establish zero tax on that charge | Billing page: "Your plan is canceled and won't renew … access to ChatGPT Pro 200 until Nov 8, 2026" |
| ChatGPT shutupandshave | Plan charge not found. Codex credit reloads: 8 "credit balance reloaded" emails 15–25 Sep (read myself); total $821.23 for 15 Sep–13 Oct (helper) | Auto-reload switched on 17 Sep (email) |

The $50 "Max" charge on 22 Oct is probably an upgrade payment. Xiaomi's terms say an upgrade
charges the difference ($100 Max − $50 Pro = $50). A Max-only referral email followed two minutes
later. This is inferred, not shown on any receipt.

Out of scope but noticed: GitHub Pro/Copilot $14/month, GitHub Team $24/month, and an Emergent
credit purchase of $2,300 on 14 Oct (helper). James should say whether Emergent is part of this
workload.

### 1.3 Official prices and terms (checked 2026-10-26)

**MiMo** (read myself from `https://mimo.mi.com/static/docs/price/token-plan.md`):

- **Monthly plans:** Lite $6 (4.1B credits), Standard $16 (11B), Pro $50 (38B), Max $100 (82B).
- **Annual plans:** 12% off, for example Max $1,056 a year for 984B credits.
- **Credit cost per MiMo-V2.6-Pro token:** 2.5 credits for a cached input token, 300 for an
  uncached input token, 600 for an output token.
- **Off-peak discount:** usage counts at 0.8× during 16:00–24:00 UTC.
- **When the allowance runs out:** "the system will suspend the service", with no overage.

From Xiaomi's FAQ pages (helper agent):

- No refunds. Unused credits do not roll over.
- Upgrades charge the difference. Downgrades are not possible mid-term.
- Overseas payments are charged in USD.
- VAT is not stated anywhere. **UK VAT and card foreign-exchange fees are unknown.**

**Claude** (helper agent, official pages; prices in USD):

- Max 5x $100 and Max 20x $200 a month. Usage resets on a rolling 5-hour window plus a weekly limit.
- Extra usage bills at API rates on top of the plan.
- UK customers can get a pro-rated refund within 14 days.
- **UK price:** the official GBP price could not be read. Our receipts show £150 a month for Max 20x
  since October. September invoices included VAT, and that VAT was later refunded.

**ChatGPT/Codex** (helper agent; most official pages blocked):

- "Pro from $100/month", with $100, $200 and $500 tiers.
- Codex is included. Extra credits can be bought after a limit is reached.
- **Not verified:** GBP prices, credit prices, renewal, refund and VAT terms. Our receipt shows
  £74.17 with tax £0.00.

To close these gaps (step 0.6): read each provider's logged-in billing page or the invoice PDFs.
This is a browser task for the `windows-pc` worker only, or James reads them himself.

### 1.4 Allowance state on 2026-10-26 21:49 UTC

Source: `~/.usage/state.json` (usage monitor).

| Account | Window: used | Resets |
|---|---|---|
| MiMo james@ (SuasMimo) | Max plan 72.7B of 82B credits (88.7%) | 22 Nov 23:59 UTC |
| MiMo subs@ (ComTechSpare) | Max plan 82B of 82B (100%) | 10 Nov 23:59 UTC |
| ClaudeSUAS | 5-hour 23%, weekly 64% | rolling |
| ClaudeComTech | weekly 100% | rolling |
| ClaudeAdapt | 5-hour 56%, weekly 6% | rolling |
| CodexSUAS | weekly 11% | 2 Nov 06:07 UTC |
| CodexComTech | weekly 52% | 2 Nov (account ends 8 Nov) |

How fast MiMo allowance was used, from Xiaomi's emails and counters:

| Account and plan | Started | 50% | 90% | 100% |
|---|---|---|---|---|
| james@ Pro | 22 Sep | 1 Oct | 9 Oct 23:00 | 10 Oct 06:00 (18 days) |
| subs@ Max | 10 Oct | – | – | limit recorded 20 Oct 17:18 (about 11 days) |
| james@ Max | 22 Oct | – | – | 88.7% on 26 Oct (about 4½ days) |

## 2 How Harness records usage today (verified in code)

### 2.1 What the usage bar means

The bar is one title-bar chip: `src/renderer/app/app.component.html:41`, component
`src/renderer/app/shared/components/provider-quota-chip/provider-quota-chip.component.ts`. I read
the lines below myself.

- **The percentages show how much is used, not how much is left.** The formula is
  `used / limit × 100`, kept within 0–100 (`windowPercent`, around line 501).
- **Strip:** one provider code per provider: CC Claude, CX Codex, GM, AG, CP Copilot, CU Cursor,
  GX Grok, OC OpenCode/MiMo. Each code is followed by one percentage per account, for example
  `CC 64%·100%·6%`.
  - Each account's percentage comes from a fixed "summary" window: Claude **weekly**, Codex
    **weekly**, MiMo **plan** (`PREFERRED_SUMMARY_WINDOW_IDS`, line 610). Other providers
    use their most-used window.
  - **The 5-hour Claude/Codex windows never appear in the strip.**
  - A ` ⚠` after a number, or a red "reauth", means the login behind those numbers has expired
    and the figures are the last ones known.
- **Strip colours:** red at 90% or more, orange at 75% or more, otherwise light grey
  (`stripEntryColor`, around line 593). Each provider code takes the colour of its worst account.
- **Chip colour** (`colourBand`, around line 304) uses the single most-constrained window across
  all providers and accounts, including Claude's paid-credit window. The bands are:
  - green below 50%;
  - yellow 50–75%;
  - orange 75–90%;
  - red 90% and above;
  - neutral grey when no window has a limit.

  **These bands differ from the strip's**, so the chip and strip can disagree in colour for the
  same reading.
- **Main text:** "Provider · used/limit" for the most-constrained window. "resets in …" shows the
  time until that window's reset.
- **Misleading labels (display defects, not trial blockers):**
  - Claude and Codex windows are percentages stored as "N of 100 messages/requests", so the
    tooltip reads like "35 of 100 messages" when it means 35% used
    (`claude-usage-endpoint-probe.ts:236-246`).
  - MiMo windows are labelled `tokens` (`mimo-token-plan-probe.ts:385-397`), but Xiaomi's figures
    are **credits**. One MiMo-V2.6-Pro output token costs 600 credits, so the "tokens" shown are
    not model tokens.

### 2.2 Records that exist, and their limits

| Record | What it holds | Limits for this comparison |
|---|---|---|
| Live quota snapshots (`ProviderQuotaService`) | Current windows per provider/account | **Memory only. No history.** (helper trace: `provider-quota-service.ts:89-93`) |
| Usage monitor `~/.usage/history.jsonl` | Time series since 5 Oct for Claude (all 3 accounts), Copilot, Cursor, Grok, Antigravity | **No Codex or MiMo rows.** The poller writes those directly to `state.json` and skips `_record()` (`capture.py:114-124`). Trimmed to 20,000 lines once it passes 8 MB: about 6 MB after 3 weeks, so roughly 4 weeks are kept |
| `cost-attribution/*.jsonl` | Per-call provider, model, tokens, purpose, `usage.cost` | **No account field.** Dollar figures are API-equivalent estimates, not bills. MiMo cost is always 0 (no price row). Claude rows before 20 Oct look cumulative per session: one turn with 1,075 output tokens shows $1,330. **Do not use the dollar figures.** Use tokens only |
| `rlm.db` `cost_entries` | Tokens/cost per instance | No provider or account column. Older Claude rows were repaired to deltas (migration 077) |
| `rlm.db` `provider_limit_events` | Limit hits with provider, account, detected time, resume time | 11 rows survive. Rows lifted early are **deleted** (`clearActive`, `provider-limit-ledger.ts:266-297`), and `deleteExpired` has no production caller. So it under-counts interruptions |
| `loop-mode.db` `plan_queue_runs/items` | Run worker provider and model; item state, rounds, errored rounds, park reason, verdict, cost | No account or reasoning effort. Item-level worker provider only since 25 Oct. Items cost includes checker spend |
| `loop-mode.db` `loop_runs/iterations` | Loop outcomes | Little use since late September |
| `rlm.db` `outcomes` | Intended for task outcomes | **Empty.** Orchestration writes `modelUsed: 'unknown'` |
| Vendor emails | MiMo 50/90/100% alerts. Anthropic extra-usage receipts. OpenAI credit reloads | Indirect evidence of hitting limits, per account |

Separation of the three kinds of money:

- **Subscription allowance:** plan windows, plus `usageAccess.ordinaryUsageAllowed` in snapshots.
- **Purchased credits:** Claude extra usage, Codex credits, and `usageAccess.creditsAvailable`.
- **API billing:** none in use for these three providers. Harness's dollar figures are estimates,
  not API bills.

## 3 Facts vs estimates vs unknowns

**Observed:**

- the accounts in 1.1;
- the charges in 1.2 that are not marked helper;
- MiMo prices and credit rates;
- the allowance readings in 1.4;
- the MiMo usage-alert dates;
- the Plan Queue counts in section 0 of this plan (queried 2026-10-26);
- the code behaviour in 2.1.

**Estimates (my arithmetic):**

- MiMo Max at about £78 a month each, using the receipt exchange rates of 0.7764–0.7786.
- Credits Xiaomi counted since 22 Sep: 38B + 82B + 72.7B = about 193B. This assumes the 22 Oct
  upgrade started the Max counter fresh.
- Harness-recorded MiMo usage priced in credits: 7.48M uncached input × 300, 0.33M output × 600,
  1.38M reasoning × 600 and 191.7M cached × 2.5 come to about 3.75B, or about 2% of the above.
  This assumes reasoning tokens are charged at the output rate.
- Weekly cost of a Claude Max 20x plan is £150 × 12 ÷ 52 = £34.62, so 1% of the weekly
  allowance is about £0.35.

**Unknowns that matter:**

- **U1. Exact MiMo accounting remains open; the aggregate gap is explained within the plan's
  20% tolerance under stated assumptions, and direct subs-account daily tokens now match within
  0.14% (discounted credits within 0.39%).** See the execution report for the OpenCode message
  totals and sensitivity to reasoning/discount/upgrade treatment. The initial candidates were:
  - use outside Harness (OpenCode or MiMo Code run directly, the Windows PC, or another person:
    Jim Taylor emailed about "Xiaomi login and Harness" on 11–12 Oct);
  - OpenCode under-reporting usage to Harness;
  - Xiaomi charging thinking tokens differently.

  Per-task MiMo cost must still come from Xiaomi's counter on a reserved account, not Harness
  tokens. Other users and Windows sessions have not been ruled out.
- **U2. Closed 27 Oct** (Windows PC billing page): the subs@ Max plan cost US$88 for its first
  month. Auto-renewal is on, and the next charge is US$100 on 10 Nov 2026.
- **U3.** UK VAT and card foreign-exchange fees on MiMo charges.
- **U4. Partly resolved 31 Oct.** The direct legacy Codex allowance endpoint matched the
  expected shutupandshave email and requested account, with Pro status and **0 available credits**.
  The monitor's legacy path reads this same local Codex login. The subscription's actual price,
  next renewal date, current auto-reload setting and the old grant's transaction history remain
  unknown; zero available balance is not a reconstructed grant ledger.
- **U5.** Who pays for ClaudeAdapt (Team), and whether it should count in this decision. **Answered 29 Nov 2026 (James): Adapt pays,
  so ClaudeAdapt stays out of this cost comparison.**
- **U6.** Whether limits interrupt work more often than the 11 surviving ledger rows show (very
  likely, see 2.2).

## 4 Phase 0: baseline from existing records (no spend, agent can do now)

Goal: actual monthly spending, usable allowance, how often limits interrupt work, and a first
look at outcomes, before spending anything on a trial.

- **0.1 Done 3 November:** recovered the original image from the 26 October user message;
  checked every visible usage-strip label, percentage and colour against 2.1 and source.
  No strip mismatch was found. The cropped image does not show tooltip content or its build.
- **0.2 Spending table:** for each subscription and the last 3 billing months, record plan fee,
  extra usage or credits bought, currency, exchange rate and VAT. Sources: receipts (1.2), and for
  missing items the logged-in billing pages, read through `windows-pc` only (see 13). Output:
  `docs/plans/2026-10-26-mimo-value-comparison_evidence/spending.csv` (untracked).
- **0.3 Resolve U1:** compare three counts for the same days:
  - Xiaomi's per-account counter (usage monitor `state.json` readings, plus the console's usage
    detail if it has a per-day breakdown);
  - OpenCode's own session database (`~/.local/share/opencode/opencode.db`, read-only, token
    totals per day);
  - Harness `cost-attribution` OpenCode rows.

  Also ask James who else uses the two Xiaomi accounts, and check Windows PC sessions. **Done
  when** the gap is explained to within 20%, or the unexplained part is stated plainly.
- **0.4 Interruptions:** count limit events per account for 1 Sep–26 Oct from all sources:
  `provider_limit_events`, rotated `app.log` lines matching provider-limit parks, MiMo 90%/100%
  emails, Anthropic extra-usage receipts and OpenAI credit-reload emails. Treat each top-up or
  reload as "this account was beyond its allowance". For each account, report:
  - days with no usable allowance;
  - how many top-ups were bought;
  - sessions or queue items that parked on a limit.
- **0.5 Spare allowance at reset:** from `history.jsonl` (Claude accounts), record each weekly
  window's percentage just before it reset, for the last 3 weeks. Codex and MiMo have no history
  (2.2). Use manual readings from `state.json` for them, or instrumentation I-1 if James approves.
  This shows whether Claude or Codex could absorb MiMo's work at no extra cost.
- **0.6** Close U2–U5 where a record exists. List what is still unknown.
- **0.7 Retrospective outcome table** (hypotheses only, labelled not comparable). Source: Plan
  Queue items since 26 Sep, grouped by run worker provider. Columns:
  - landed vs parked;
  - average rounds;
  - park reasons, split into **model problems** (round-limit, verifier FAIL) and
    **Harness/setup faults** (worker-error at round 0, worktree-error, no-diverse-verifier);
  - the 83 documents that more than one provider attempted, noting that later attempts may have
    reused earlier work.

  Read-only per-document MiMo report: `npm run audit:queue-mimo-spend` (2026-10-28-plan-queue-mimo-spend Step 1).

  Initial queried counts (2026-10-26; the later evidence collection recorded 36 MiMo landings):

  | Provider | Landed | Average rounds to land | Top park reasons |
  |---|---|---|---|
  | Codex | 82 | 1.44 | cancelled 32, worker-error 28, worktree-error 27, land-blocked 22 |
  | MiMo | 35 | 2.20 | worker-error 87, round-limit 41, land-blocked 13, verifier-unreliable 11 |
  | Claude | 32 | 1.72 | worker-error 271 (round 0), round-limit 16 |

- **0.8 Write up Phase 0** in the evidence folder:
  - spending per month;
  - **overall value**: fee ÷ landed work attributable to each account, where attribution allows;
  - **marginal cost now**: zero while an account has spare allowance that would otherwise expire;
    the top-up price once it is exhausted (Claude and Codex); for MiMo, the cost of buying more or
    the delay of waiting for reset;
  - interruption counts.

  This feeds decision D1 (section 12) even if the trial has not finished.

## 5 Phase 1: build the task set (no spend)

Use tasks from our real work, replayed from history, so the right answer is known.

- **5.1 Categories and pilot quota (8 tasks):**
  - 2 bug fixes, taken from remediation-register (LT) items that have a reproducer and a fix
    commit;
  - 2 small features, from completed plans with tests;
  - 2 code reviews;
  - 2 longer tasks touching 5 or more files.

  At least 2 of the 8 come from another repository we work on through Harness (for example
  `~/work/communitytech`), so the result is not only about this codebase.
- **5.2 Replay construction** (as in the earlier A/B plan, `2026-10-14-local-model-plan-execute-ab_plan.md`
  lines 776–807):
  - choose a fix commit C whose tests fail on its parent P and pass on C;
  - the starting code is P, except for the explicit B1/B2 setup correction below;
  - hidden tests are the tests added or changed in C, plus the project's normal gates;
  - write the requirements in plain words from the original plan or LT entry, with as-built notes
    and solution hints removed.

  Calibrate difficulty: the earlier pilot's cloud arms each solved only 3 of 10, which taught
  little. Pick tasks a strong model should solve at least half the time.

  **B1/B2 pre-trial setup correction, 3 November:** use their pinned parent plus only the
  hashed `PendingApprovalItem` type-export patch in each task's `baseline_normalization`
  provenance. The pristine parent has an unrelated compile failure. This historical,
  compile-time-only correction is disjoint from both task solutions and hidden tests;
  normalized gates and exact-oracle red/green evidence are linked above. Apply the same
  correction to every arm and private scorer before start, and anchor arm diffs after it.
  Preserve the original failure receipts. This changes the declared setup, not behavior,
  test expectations or reference patches. Full suites and remaining behavioral acceptance
  still need verification; this correction does not establish pilot readiness.
- **5.3 Code-review tasks:** use a historical diff where a later commit fixed a real defect that
  the diff introduced. The reviewer sees the original diff and the requirements. Scoring:
  - did it find the known defect(s);
  - how many other findings were valid, judged blind;
  - how many false alarms it raised.
- **5.4 Acceptance criteria written in advance** for each task, before any run:
  - hidden tests that must pass;
  - gates that must stay green (typecheck, lint, build where relevant);
  - a short checklist of required behaviours;
  - things that must not change.

  Save them as `tasks/<id>/acceptance.md` in the evidence folder and record a SHA-256 of each file
  in `tasks/index.csv`, so later edits are visible.
- **5.5 Starting copies:** export P with `git archive P | tar -x` into a fresh folder per
  task-and-arm under the system temp folder or `_scratch/mimo-value-trial/`. Then run `git init`
  and make one "start" commit, so no later history is reachable.
  - **Pre-trial input correction, 3 November (round 6):** for F1 and F2, remove only
    `docs/superpowers/plans/2026-04-16-worker-agent-autostart-service.md` from every arm and
    private scorer before anchoring result diffs. It contains the path-helper solution
    and tests (lines 491–580) and command-capture solution and tests (lines 163–280).
    Verify the exact excluded-file hashes and prepared input manifests in
    [prepared-input audit](/Users/suas/work/orchestrat0r/ai-orchestrator/.worktrees/queue/2026-10-26-mimo-value-comparis-a484b2/docs/plans/2026-10-26-mimo-value-comparison_evidence/2026-11-03-round6-remediation/prepared-input-audit.json).
    This is a declared input-only correction before any trial; it changes no code,
    hidden oracle, acceptance criterion, requirement or reference solution. Raw-archive
    findings are retained separately. The in-memory archive audit proves this exclusion
    and unchanged metadata pins, not actual sandbox isolation or absence of paraphrased hints.
  - For B1/B2 apply and verify only the declared setup-normalization patch before the
    start snapshot/diff anchor, identically for arms and private scorers. Never include
    the hidden oracle or reference production solution in arm input. Queue workers make
    no commits or Git initialization under their current instructions.
  - **No branches or worktrees in the main repo.**
  - Delete every copy when the trial ends. Keep only patches, logs and scores.

## 6 Phase 2: the pilot trial (approved 1 November; allowance and setup still required)

**Trial authorised (James, 27 Nov 2026, in chat: "run it").** This replaces the earlier standing answer "Continue
records review and test preparation only". The capped eight-task trial may run: at most 9B MiMo credits and 15% of
each Claude and Codex weekly allowance, no top-ups, on the reserved accounts in 6.2. It still needs a fresh,
identity-confirmed reading showing usable included MiMo credits first; with none, record the reading and stop rather
than buy credits. The missing account and billing records (personal ChatGPT, primary Xiaomi, invoice tax and card
fees, payer and scope) were not supplied with this answer and stay open in Phase 0.

**Which MiMo account (James, 27 Nov 2026, in chat).** One of the two Xiaomi subscriptions has been cancelled. If the
cancelled one is subs@, the trial uses the other account (james@) instead; in short, use whichever MiMo account is
still active. Harness now holds a single MiMo profile, label "ComTechMimo" (id `comtechspare-f7a6`), which began as
subs@ and was last changed on 16 Nov 2026; which Xiaomi login it now holds is unverified. Establish that from the
fresh identity-confirmed reading before reserving it. If it holds the active account, use it. If it holds the
cancelled one, the MiMo arm waits for James to sign the active account into Harness.

- **6.1 Arms:** each runs at its normal production setting in an ordinary Harness chat session
  (not Plan Queue, not a loop), so Harness's checkers and routing do not mix providers into one
  attempt:
  - **MiMo:** `mimo-v2.6-pro` via OpenCode.
  - **Claude:** the `opus` alias. Record the resolved model id.
  - **Codex:** `gpt-6.1-sol` at its configured reasoning effort.
- **6.2 Reserved accounts:** each arm uses one account that nothing else touches during its runs,
  so the before-and-after allowance readings belong to the task alone.
  - Approved: ClaudeSUAS; CodexSUAS; the still-active MiMo account (subs@, or james@ if subs@ was cancelled; see
    the 27 Nov note above) after verified available allowance.
    ClaudeAdapt and other replacement accounts require separate approval.
    Both MiMo accounts show exhausted plan allowance on 31 Oct, so the earlier primary-account
    spare-credit proposal is no longer available. Recheck all accounts immediately before setup.
  - Reserving means setting the profile's automation policy to `manual-only` for the trial and
    restoring it afterwards. **James authorized these temporary changes on 1 November.**
    Save the prior values before changing them and restore them on every exit path.
- **6.3 Same inputs for every arm:**
  - identical starting copy, requirements text and acceptance gates;
  - the same task prompt template, saved with the evidence;
  - the same time limit: 60 minutes of agent time for bug, feature and review tasks, 150 minutes
    for long tasks;
  - the same rule for operator input (7.4);
  - each arm starts a **new session** with no earlier conversation.
- **6.4 No arm benefits from another's solution:**
  - each arm has its own copy;
  - arm order is randomised per task, and the arms of one task run at the same time where the
    accounts allow;
  - transcripts are audited for any read outside the task copy, especially the main repository,
    which contains the answer. **A contaminated run is voided and re-run.**
  - Claude's per-folder memory and OpenCode's session database are keyed by folder, so new
    folders start empty. Check this per run.
- **6.5 Time of day:** run MiMo arms between 00:00 and 16:00 UTC (Xiaomi's full-rate hours), so
  credits are comparable. Record the 20% off-peak saving separately as a possible routing choice.
- **6.6 Spending limits for the pilot:**
  - no purchased credits or top-ups. If an arm would continue only on paid credits, stop it and
    record "would have needed extra spend";
  - MiMo at most 9B credits;
  - Claude at most 15% of one weekly window;
  - Codex at most 15% of one weekly window.

  Auto-reload settings are James's choice and are not changed by this plan.
- **6.7 Finisher rule:** when an arm's result fails acceptance, a fixed **finisher** gets that
  arm's own tree and failing evidence, and nothing from other arms. The finisher is Codex
  `gpt-6.1-sol` on the reserved account, the same for every arm (Claude is used to finish failed
  Codex attempts). It has 45 minutes to complete the task. Its allowance use and any operator time
  are **charged to the failed arm**. If the finisher also fails, the task counts as not completed,
  with all costs still counted.

## 7 What we measure and how

Record one row per task and arm in `runs.csv` in the evidence folder.

### 7.1 Outcome

- **Accepted first time:** passes all acceptance criteria with no finisher.
- **Accepted with finisher.**
- **Not completed.**
- **Defects:** acceptance items failed, plus defects found in blind review. For later real-work
  use, also count fix commits or reverts touching the same change within 14 days.

### 7.2 Effort and time

- **Elapsed time:** from first prompt to accepted result (wall clock), plus agent time.
- **Operator interventions:** count and minutes, split into three kinds:
  - "continue" nudges;
  - answers to the model's questions;
  - corrections of wrong work.
- **Retries:** extra turns after a failed gate, restarts, and Harness or provider failures. Record
  Harness or provider failures separately so a Harness bug is not blamed on the model.

### 7.3 Settings and context (recorded per run, not equalised)

- Model id, reasoning effort, CLI version and Harness build.
- Context window size and peak context used.
- Cache hits and misses. Every run starts a new session, so caches start cold. Record cached
  tokens anyway.
- Instruction files loaded: Claude reads `CLAUDE.md`, which imports `AGENTS.md`, plus the global
  file; Codex reads `AGENTS.md` plus the global file; check what OpenCode loads.
- Tools and MCP servers available, the account, and UTC start and end times.

### 7.4 Operator rule

The operator sends the fixed prompt. They may send "continue" when the model stops before the
time limit without asking anything. They answer a direct question with facts from the
requirements only. They correct wrong work only if the arm would otherwise fail, and each
correction counts as a high-cost intervention.

### 7.5 Allowance used and money

- **MiMo:** Xiaomi credits used, read from the counter before and after on the reserved account.
  This is exact to the credit. **Do not estimate from Harness tokens** (U1).
- **Claude and Codex:**
  - 5-hour and weekly percentages before and after, on the reserved account. Claude reports to
    0.01%; Codex reports whole percent only.
  - Because one task may move Codex by less than 1%, also measure each arm's whole batch of tasks
    as one before-and-after reading, and split it across tasks by Harness token counts.
  - Report the ±1-point reading error.
- **Conversion to money (average cost):** allowance share × plan fee for that window.
  - MiMo Max: £77.6 ÷ 82B, about **£0.95 per billion credits**.
  - Claude Max 20x: about £0.35 per 1% of a weekly window.
  - Codex: price per weekly % once the plan price is known (U4).
- **Marginal cost**, reported alongside: zero when the account would end the period with spare
  allowance (from 0.5); the top-up price when it would not (Claude extra usage, Codex credits);
  for MiMo, the price of the next plan step or the cost of waiting.
- **Full cost per accepted task:** (arm's own allowance cost + finisher cost + any extra £) ÷
  accepted tasks. Report operator minutes beside it, not converted to money unless James gives an
  hourly value.

## 8 Independent assessment

- **8.1 Hidden tests decide pass or fail first.** No judge can overrule a failing hidden test.
- **8.2 Hiding the provider:** before review, turn each result into a plain diff:
  - remove commit messages, author and co-author lines, model names in comments, and CLI-specific
    files such as `.claude/` and `.opencode/`;
  - run the project formatter over it;
  - label it with a random code. The code key is kept apart from the reviewers.
- **8.3 Reviewers:** two model judges from different providers. Each sees the requirements,
  acceptance criteria and anonymised diffs, and scores against the pre-written checklist (5.4).
  Run each pair in both orders. Measure self-preference by recording when a judge favours its own
  provider's diff. Report the effect, and if it is above 10%, rely on the other judge plus James.
- **8.4 James's blind spot-check:** at least 1 in 5 diffs, chosen at random, plus every case
  where the judges disagree. He uses the same checklist without knowing the provider.
  - Present them as a review artifact with choice controls, per the `doc-review-artifact` skill.
    Do not make him type option letters.
- **8.5 Release the code key** only after all scores are locked in `scores.csv`.

## 9 Expanding the trial

The 1 November approval covers the eight-task pilot only. The expansion rules below describe
the proposed next stage; obtain separate approval before running additional tasks.

After the 8-task pilot (24 runs), per category:

- **Clear:** one arm accepted 2 of 2 and another 0 of 2, or the full cost per accepted task differs
  by more than 2× with equal acceptance. No expansion is needed for that comparison.
- **Close:** accepted counts differ by 1 or less, or full cost differs by less than 30%. Add 3 tasks
  in that category, and repeat MiMo and the nearest competitor once on 2 tasks to see how much
  results vary between identical runs.
- **Inconsistent:** judges disagree with each other or with hidden tests on more than 25% of
  items, or an arm swings from best to worst within one category. First fix the rubric or task
  calibration (record what changed and why), then add tasks.
- **Limit:** stop at 20 tasks (60 runs) unless James approves more. Never run beyond the spending
  limits in 6.6.

## 10 Decision rules (agreed before results)

Definitions:

- "Acceptance rate" includes finisher results, with first-time acceptance also shown.
- "Competitive" means within 10 percentage points of the best arm's acceptance rate in a category.
- "Main categories" are those making up most of the work MiMo currently does (from 0.7).

Rules:

1. **Keep both MiMo Max plans** if all of these hold:
   - MiMo is competitive in the main categories;
   - its full cost per accepted task is lower than the alternatives' marginal cost at the time;
   - Phase 0 shows Claude and Codex lack enough spare allowance to take MiMo's work without
     top-ups.
2. **Downgrade one plan to Pro, or keep only one Max**, if MiMo is competitive but our measured
   monthly MiMo use (Xiaomi counters across a full period, after U1) fits the smaller allowance,
   or if spare Claude/Codex allowance covers the difference.
   - MiMo cannot be downgraded mid-term. Switch auto-renew off before the renewal date and buy
     the lower plan at renewal.
3. **Cancel MiMo** if either holds:
   - it is 20 or more points below the best arm overall;
   - its full cost per accepted task, including finisher repairs, is higher than the
     alternatives' marginal cost.
4. **Assign work by kind:** for each category, use the provider with the lowest full cost per
   accepted task among the competitive ones.
   - This uses the existing Plan Queue ranked worker list and account settings. No new feature is
     needed.
   - Review it after one month with the Phase 0 measures.
5. **Results close even after expansion:** decide on Phase 0 evidence (extra spend and
   interruptions), not on quality. Remeasure after one more billing period.
6. The same rules apply to Claude and Codex. If MiMo plus one of them does the work at lower total
   spend, recommend reducing the other, with the same evidence.

Each recommendation goes to James as a numbered plain-English decision. Nothing is changed for
him.

## 11 Optional small instrumentation (separate, each needs approval)

None is required for the pilot. Manual readings and the files above are enough. Each item would
make the monthly baseline cheaper to repeat.

| Item | Change | Purpose | Validation |
|---|---|---|---|
| I-1 | Usage monitor (`~/work/token-usage-monitor`, not a git repo): write Codex and MiMo snapshots to `history.jsonl` as well as `state.json`, and raise the size trim or keep a weekly dated copy | Allowance-use history for all three providers, which gives spare-at-reset and burn rate | Run one poll. Confirm history rows for each Codex and MiMo account with account ids and no secret fields. Confirm existing monitor tests pass |
| I-2 | Harness: add the account profile id to each `cost-attribution` row | Usage per account, not just per provider | Unit test of the attribution writer. One live turn on each pooled provider shows the id |
| I-3 | Harness: keep limit history. Record a lift time instead of deleting rows in `clearActive`, or append each limit event to a dated JSONL | Honest count of how often limits interrupt work | Unit test: park, then early lift, keeps one row with a lift time. The routing tests that read active rows still pass |

Display defects found (report only; fix separately if wanted):

- MiMo amounts labelled "tokens" instead of credits.
- Claude and Codex tooltips showing "N of 100 messages/requests" for a percentage.
- Chip and strip using different colour bands.
- Claude `cost-attribution` dollar figures before 20 Oct inflated by session-cumulative totals.

## 12 Key dates

| Date (2026) | What happens | Decision needed before |
|---|---|---|
| 8 Nov | Fresh 3 Nov reading: CodexSUAS reset 12:21:31 UTC; monitor ComTech reset 22:57:27 UTC. Supersedes the 31 Oct forecast of 4 Nov | Recheck alternative capacity before D1 |
| 8 Nov | ChatGPT communitytech Pro ends (already cancelled) | Whether Codex capacity is still enough without it |
| 10 Nov | Claude shutupandshave renews (£150). **MiMo subs@ auto-renews at US$100**: auto-renew is confirmed on | **D1:** renew subs@ for one more month? The pilot cannot finish by then, so decide on Phase 0 evidence |
| 16 Nov | Claude communitytech renews | – |
| 22 Nov | **MiMo james@ renews, probably at the full Max price** | **D2:** keep Max, change to Pro, or cancel, using pilot evidence if available |

**D1 is provisional, to decide before 9 November.** The subs account is scheduled to renew at
US$100 on 10 November. Its actual first charge was US$88; no GBP conversion for that payment
has been verified. The current records do not justify an unconditional renewal or cancellation.

1. **Check available alternatives first.** The 3 November direct Codex reading shows **62%
   weekly use and 0 available credits**, with the weekly reset on 8 November at 12:21 UTC. Its old
   62,500-credit grant must not be assumed still available. ClaudeSUAS currently shows only
   22% weekly use in the monitor. Recheck capacity on 8 November and before 9 November,
   allowing for Community Tech Codex access ending 8 November. These point samples do not
   establish how much of MiMo's work the alternatives can absorb, and the announced
   30 October Pro-allowance change limits comparison with earlier percentages.
2. **Consider one more month only if that capacity is needed.** MiMo has 36 landed queue items
   in the historical run-provider grouping, and Claude/Codex paid extras are documented. Those
   observations support keeping renewal as an option. Renewing is justified only if the
   available alternatives cannot absorb the expected work without extra purchases or delays,
   and the additional MiMo capacity is worth the US$100 while pilot evidence is pending.
3. **Otherwise consider ending the renewal, with James's approval.** Already owned allowance
   or credits may cover the work and pilot. Do not switch renewal settings. Reserve only the
   approved trial accounts after current allowance, clean task baselines and isolation are
   confirmed, using a supported settings/approval route.

The roughly 35-day MiMo total spans staggered subscription periods and the primary account's
Pro-to-Max change. It cannot be compared directly with a 164B-credit monthly allowance for two
Max plans to prove future monthly capacity is insufficient. Likewise, subscription estimates
divided by the historical landed-item count would mix billing periods and omit checking/repair
costs; no reliable cost per accepted task is inferred from that calculation. The controlled
pilot and matched-period spending records are still required for the final value decision.

## 13 Risks

- **MiMo's Harness integration has had its own defects:** multi-account routing, a reasoning cap,
  startup locks and OpenCode 2 handling (`docs/audits/2026-10-10-mimo-multi-account-review.md`;
  LT-705 and LT-706 in the remediation register). Classify each failed run as model or Harness
  before scoring. Re-run Harness-caused failures once, then report them separately.
- **MiMo allowance is exhausted in both 31 October monitor readings.** Schedule the MiMo arm
  after a verified reset, subject to explicit trial/account authority and a fresh counter read.
- **Shared accounts:** if anyone else uses a reserved account during a run, the before-and-after
  readings are wrong. Check for other activity in the run window and void the reading if found.
- **Browser steps** (billing pages) run only on the `windows-pc` worker through the Browser
  Gateway. If it is unavailable, stop and ask James. Never use the Mac browser without his
  permission.
- **The plan triggering itself:** a Plan Queue run over `docs/plans` would read this file.
  Apply the dated approval and limits at the top; approval does not prove allowance is available
  or the trial prerequisites have passed.

## 14 Checklist

- [x] Round-6 bounded remediation: reported guard/dependency failures reproduced and fixed;
      local exact-lock dependencies and native runtime prepared; focused/static/build checks
      pass. Eight raw input archives audited; F1/F2 answer-plan exclusion declared and checked
      in memory. Fresh Windows allowance remains zero. Whole study and historical full gates
      remain incomplete; no pilot, reservation, full-suite run or acceptance PASS claimed.
- [x] Verification-round-4 bounded preparation: current header consolidated with original bytes
      archived; fresh Windows allowance still exhausted; surviving logs/ledger and all retained
      weekly reset transitions reanalysed. Type/spec/lint pass; three focused failures remain
      in unchanged app code/shared dependencies. No study completion or full-suite pass claimed.
- [x] Verification-round-3 bounded evidence: fresh Windows subs identity/allowance and
      renewal readback; current type/spec/lint pass; B1/B2 historical native probe pass;
      full historical suite failure preserved and all 56 original assertions mapped to
      exact focused reruns (54 pass, two sandbox-dependent failures remain). Source and
      frozen tasks unchanged. Runtime and known fixtures removed; original descendant
      verification unavailable. This is preparation evidence, not Phase 1 or study completion.
- [x] Verification-round-2 ownership correction: stale tracked worktree plan/live-check
      copies removed in the working diff; canonical root documents remain untracked.
      Prior seal validated before edits; current typecheck, spec typecheck and lint passed.
      This corrects the handover and advances preparation, not whole-plan acceptance.
- [x] Remaining six historical starting snapshots checked with exact locked dependencies
      and applicable non-test gates. F1/F2/L1/R1/R2 pass after documented local setup;
      B1/B2 has a verified unchanged-start compilation failure and remains unready.
      Full suites, native/runtime preparation, isolated arms and answer-leakage checks
      remain open. Small evidence is retained in the worktree handover; runtime removed.
- [x] B1/B2 setup-only normalization explicitly declared and re-frozen before any trial:
      six non-test gates pass; exact focused oracles fail on the normalized parent and
      pass with scoped references. Original failure receipts and all old metadata/index
      bytes retained; behavioral requirements, hidden blobs and reference patches unchanged.
      This resolves the unrelated compile blocker, not whole behavioral/full-suite readiness.
- [x] 31 October authorised read-only follow-up: current allowance/balance, two signed-in
      billing histories and Claude reset history rechecked; dated report and receipts saved
      for independent verification. This completes the bounded follow-up, not Phase 0 or the trial.
- [x] Verification-round-2 read-only attempts documented; missing 28 October receipt added;
      human/future checks separated from ordinary agent work. This is not an acceptance PASS.
- [ ] Phase 0 steps 0.1–0.8 done, with evidence in `…_evidence/` (untracked)
      Item status: 0.1 recovered and compared on 3 November; 0.2 partial spending with unknowns preserved;
      0.3 aggregate tolerance met, Windows historical tables checked with no matching-date rows,
      other-user attribution remains open; 0.4 bounded counts
      only, current logs demonstrably postdate the historical window, exact outage days/per-account
      parks unresolved; 0.5 surviving history reanalysed (12 transitions), sampled Claude resets only;
      0.6 U2 closed, U3–U5 partial/open; 0.7 historical outcomes saved but no new quality claim;
      0.8 provisional write-up saved, matched cost per accepted task unavailable.
      The [round-3 report](2026-10-26-mimo-value-comparison_evidence/2026-10-31-round3-response.md)
      maps each remaining item to its evidence or exact next action.
- [x] 3 November safe follow-up: original image recovered; fresh allowance/billing and
      account-policy metadata saved; Windows filesystem diagnostic executed and terminated;
      historical baseline diagnostics and pre-trial gate corrections recorded. This does
      not complete Phase 0, Phase 1 or the pilot.
- [x] U1 aggregate reconciliation and remaining uncertainty stated plainly in the evidence report
- [x] D1 provisional renewal choice put to James on 3 November through an interactive
      review artifact. **8 November: after a capacity refresh, James chose to renew subs MiMo
      (US$100, 10 November).** Renewal was already on; no subscription setting changed.
      Recorded in the live-check document, section 5.
- [x] Phase 1 task bank prepared: 8 tasks with acceptance criteria, checksums and focused historical
      fixture proof saved before any provider trial. Non-test baselines are recorded, including
      the explicit B1/B2 normalization. Full historical suites, remaining behavioral/native
      checks and isolated task/arm copies remain open; this is not full Phase 1/2 readiness.
- [x] Historical 1 November pilot-approval record retained above, with its limits.
      This resume supplies a preparation-only readiness answer; this worker performs no trial
      or reservation and does not reverify that earlier conversation. Trial outcomes remain open.
- [x] Pilot runs complete and scored blind (29 Nov: 24 first runs, 3 stalled MiMo L1 starts, 5 finishers, 14 judge sessions; hidden tests plus two model judges; code key released after scores locked. James's own spot-check of 10 of 21 results is open, see `_livetest.md` section 7)
- [ ] Expansion per section 9, if triggered (triggered for bugs, features, reviews; needs James's separate approval, memo item 2).
      29 Nov evening: jobs B3, B4, F3, the L2 rewrite and review marking guide v2 are frozen (no spend); the runs are not done, see `_livetest.md` section 9
- [x] Decision memo to James (numbered plain-English items), D2 before 21 Nov (memo written 29 Nov, so after the 22 Nov date; it says so)
- [x] Trial copies deleted, and reserved-account settings restored (29 Nov; policies read back after the last release)
- [ ] This plan updated with as-built notes and renamed `_completed` only when every item above is
      done and verified
      Queue ownership: this worker updates status only. The coordinator owns any completion rename
      after independent verification; the unchecked rename is not a worker implementation task.

> Plan Queue parked work: `queue/2026-10-26-mimo-value-comparis-81f83e` — 3 commit(s), reason: round-limit.

> Plan Queue parked work: `queue/2026-10-26-mimo-value-comparis-a484b2` — 13 commit(s), reason: needs-setup.
