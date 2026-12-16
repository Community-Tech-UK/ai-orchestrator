# MiMo value comparison: what the tests showed, and what I need from you

> **Superseded 30 Nov 2026, closed 3 Dec 2026:** James decided to stop using MiMo (subs@ set to cancel, runs out about 10 Dec), so the study is closed like its plan, live test and history. In-app review `dr_f95adbee-24bb-44d0-945f-4bc558360397` came back APPROVED for every item with no spot-check answer chosen, so the blind spot-check is recorded as skipped and the judges' scores stand as the final record. The earlier review `dr_a9538696-5544-49c3-a66b-89209f843636` was superseded.

Updated 30 November 2026 after the extra round (first written 29 November). Full numbers:
[results.md](/Users/suas/work/orchestrat0r/ai-orchestrator/docs/plans/2026-10-26-mimo-value-comparison_evidence/2026-11-29-trial/results.md)
(first round) and
[extra-round-results.md](/Users/suas/work/orchestrat0r/ai-orchestrator/docs/plans/2026-10-26-mimo-value-comparison_evidence/2026-11-29-trial/extra-round-results.md)
(extra round).

**Short answer:** MiMo is as good as Claude and Codex on bug fixes and small features, but weaker on long jobs and on
code reviews, and in Harness it keeps stopping halfway through its turns. Its cost was small.
**Decided 30 November 2026: you have already set the remaining MiMo plan (subs@) to cancel**, so it ends with its paid
month (credits last until 10 December, 23:59 UTC). The tests give no reason to change that.

What I ran: 12 real past jobs in two rounds (4 bug fixes, 3 small features, 2 code reviews, 3 long jobs, one of which
turned out unfair and is left out), each given to Claude, Codex and MiMo on the three accounts you approved, plus two
repeat runs to see how much results vary. Hidden tests marked the code jobs; two model judges marked the reviews
without knowing who wrote them. Nothing was bought and every limit held: MiMo about 3.3B of 9B credits, Claude 9 of
15 points, Codex 4 of 15 points.

1. **Keep, downgrade or cancel MiMo: decided.** You told me on 30 November that the subs@ plan is already set to
   cancel; the james@ plan ran out on 23 November. What the tests showed, for the record:
   - Bug fixes (4) and small features (3): all three passed every one in the end. Passed first time: MiMo 7 of 7,
     Codex 7 of 7, Claude 6 of 7.
   - Long jobs (2 fair ones): Claude and Codex finished both, sometimes with a helper. MiMo stopped early on both
     without writing working code; a helper finished one of them for it but could not finish the other.
   - Code reviews: average marks out of 5: Codex 3.9, Claude 3.0, MiMo 2.1.
   - Consistency: MiMo passed one bug fix and failed it on an identical repeat.
   - Cost: small on every account (about 3 pounds of MiMo allowance and about 3 pounds of Claude for both rounds).
   After 10 December the ComTechMimo account in Harness will have no plan behind it, but it is still allowed to take
   routed work. Turning that off is an account setting only you can change, in Harness's account settings.
2. **Spot-check some anonymous results (about 20 minutes).** Still open. The plan asks you to look at a few results
   without knowing who wrote them. The judges now agree on both reviews, so this matters less than it did, but your
   view is the only human check. The files are in
   [blind-spot-check](/Users/suas/work/orchestrat0r/ai-orchestrator/docs/plans/2026-10-26-mimo-value-comparison_evidence/2026-11-29-trial/blind-spot-check/).
   The same material is in the in-app review sent on 30 November, where you can click your answer for each folder
   instead of reading files. Please do not open `code-key.json` until you have finished. Now that MiMo is cancelled this no
   longer changes anything, so it is optional; I recommend **skipping it**.
3. **Runs that stop by themselves.** In the extra round MiMo ended its turn halfway in 6 of its 7 runs, usually right
   after a test or search result, with no report. Four of those still passed because the code was already done. The
   fix that lets a trial nudge a stopped run ("carry on") is already built, but the running Harness is older than that
   fix. It will be available after Harness is next rebuilt and restarted. Nothing needed from you unless you want the
   restart done sooner.
4. **A side effect I found and cleaned up.** Claude's review helper keeps a notes folder shared by all sessions. During
   the extra round it wrote a note about one of the test jobs there, which would have given away the answer to any
   later Claude run of that job. I checked that no scored result used it, then moved the note out (a copy is kept with
   the evidence, so it can be put back). Nothing needed from you.
5. **Still open from before:** the billing facts (card fees, who pays, the Codex plan price) are not in, so I cannot
   give an exact cost for each finished job. They need you signed in to the billing pages. I have not changed any
   account, renewal or subscription.

Already done since the first version of this memo, at your 29 November request ("you do all these things"): the
unfair long job was rewritten and is now fair, the review marking guide was made clearer, and the 3 extra jobs and the
2 repeats were run.
