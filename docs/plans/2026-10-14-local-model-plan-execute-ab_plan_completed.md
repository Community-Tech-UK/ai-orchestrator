# Can cheaper models do the coding? A head-to-head test — plan

On main: no (code is on `queue/2026-10-14-local-model-pl*` branches; the experiment is incomplete).

## Status

On main: yes (this landing commit)
**IN PROGRESS; whole-experiment acceptance not claimed.** Round 15, 3 Dec 2026, 10:50 UK (round 14 as below). No GPU, model or paid call: the PC is in daytime use (see Choices).
**Authority (James, 1 Dec "Sure"; earlier dates shown):** 1) paid blind judges within the $170 pilot ceiling (8 Nov),
$66.28 logged; stop before any call that could pass $170. 2) Re-run only the 16 cut-off local cells at the largest
window the RTX 5090 holds with the helper unloaded, starting 131,072; report both windows. 3) Arm E hosted sharing
(8 Nov). 4) 30-task run after a sound pilot (27 Nov). 5) Prices: Claude $500, OpenCode $200, ChatGPT/Codex $200 a month.
GPU work only after 02:00 UK. 6) (2 Dec) Pause the Harness PC target (`$AIO_MCP local-ai set-lifecycle
afa37744-ae04-4e0d-9efd-eca955d37777 paused --json`) before `open`; set it `enrolled` after `close` reads the helper
back (health checks reload the helper beside the window even with routing `off`).
**Done:** all three local arms ten of ten at 65,536: B 1 solved, C1 2, C2 3 (A 3, D 3 of 9, G 3). Stop rule not
triggered; C2 does not clearly beat C1 ([round10 report](../../.worktrees/queue/2026-10-14-local-model-plan-ex-7dbbde/benchmarks/plan-execute-ab/evidence/round10/REPORT.md)).
**Choices:** judges wait for the bigger-window cells; 12ST-03 keeps its amended prompt for the pilot.
3 Dec: the PC was offline because the Mac's Tailscale was stopped; `tailscale up` fixed it. Read-only look: helper loaded
(229376/2), GPU 5% busy, desktop apps open, so a night window only (rule read as overnight).
**Next:** night run (a session started 02:00 to morning, Tailscale on first), judges, report, 30-task run: `_livetest.md` last four sections
(night re-run; full 30-task run and report; arm E proof; PC cleanup residuals). Round 15 only wrote the full-run, arm E and cleanup sections.
Open: steps 10 to 14, B1 to B4. Checked: 1 to 4, 8, 9. No completion rename is justified.

## Verification-round-four continuation, 2 November 2026

**IN PROGRESS; not ready for whole-experiment acceptance.** The worker read this canonical
ROOT document and the assigned branch history before continuing. The worktree's tracked
plan snapshot was not edited. No commit, staging, stash, branch/worktree operation, source
export outside the worktree, or completion rename was made.

- **The local scoring restriction remains real.** A fresh independent context found the
  Docker CLI at `/Users/suas/Applications/Docker.app/Contents/Resources/bin/docker` despite
  the broken PATH symlink. Its read-only version request reports client 29.6.2, no server,
  and exit 1 for the configured local socket. Checked alternative socket paths are absent.
  `sandbox-exec` again exits 71 and unprivileged `chroot` exits 1. No desktop app or VM was
  started. This corrects the overly broad prior description that no Docker executable
  exists; it does not establish a usable isolated runtime. An explicit exception for one
  reusable temporary historical export was requested this turn and has not been granted.
  Seven controls and eighteen eligible rescores remain open local work. The three
  incomplete historical D inputs remain excluded; this continuation does not relabel them.
- **A native 35B cache measurement now exists.** Native 2.60.0 at context 65,536 / parallel 1
  processed a 30,498-token synthetic prompt with `cache_n=0`, `prompt_ms=2859.539`, and
  128 output tokens in `predicted_ms=560.502`. The suffix request had 30,517 total tokens,
  `cache_n=30494`, `prompt_n=23`, `prompt_ms=151.228`, and 42 output tokens in
  `predicted_ms=178.426`. The second request's 23 newly evaluated tokens are not its total
  prompt size. PCIe was observed at Gen5 x16 with GPU utilization 99%. The native process
  exited, port 1235 was empty, and the original 35B helper was restored to backend 2.64.0 /
  context 229376 / parallel 2 / IDLE / queue 0. This is a synthetic native-cache diagnostic,
  not the real-prompt C2 gate or a scored task. All-model tool/cache acceptance stays open.
- **Additional setup diagnostics returned, without whole-item acceptance.** One constructed coding
  context contains AIO-06's actual outcome prompt and six unmodified parent-revision source
  files, with file/prompt hashes recorded. It has no repeated synthetic filler and is
  explicitly not a captured CLI request. It and a bundle of the current translator were
  transferred through the supported node-file route for bounded translator/real-context
  model diagnostics. All three models now have two uncached 31k-token native requests and
  a separate third cached suffix request. Second cold prompt/write rates were 13,659.8/241.8
  for 35B, 3,500.9/52.9 for 27B and 784.2/18.3 for Flash. Flash's first cold prompt was
  slower at 201.9 tok/s; that result is preserved. Output was forced with `ignore_eos=true`.
  These constructed-context `/completion` diagnostics are not a captured Claude Code request,
  actual CLI tool runs, or an accepted C2 gate. All three suffix requests evaluated 22 new
  tokens; they are third requests, not the required second tool turn. The unchanged translator
  lifted a trailing system message and native returned HTTP 200 with the exact sentinel.
  Its earlier reasoning-only response remains recorded. Raw requests, responses, scripts,
  settings, tokenizer results and final readbacks are retained and independently reconciled.
  All eight owned native/translator PIDs are gone; ports 1235/8900 are empty. The helper was
  restored to backend 2.64.0 / context 229376 / parallel 2 / IDLE / queue 0. The current-session
  settings CLI restored/read back the saved `local-first` routing value, without restart.
- **Verification is current but is not experiment acceptance.** Root/spec and benchmark
  typechecks, root/benchmark lint, the 320-test benchmark suite (zero failed/pending/todo),
  archive integrity, LOC/UI checks and both builds have terminal exit 0 under the pinned
  Node 24.22.1. The earlier ambient-Node-26 batch is retained separately; it is not the pinned
  verification receipt. The root full suite is reserved for the verifier
  by the worker's explicit instructions. No new planner, coder or judge spending occurred.

The historical archive is now xz-compressed: 794,416 bytes instead of 2,065,608. The complete
decompressed tar stream and all 1,472 member bytes/paths/modes are identical. The reader's
gzip-only failure was reproduced and its format changed to xz; all integrity checks pass.
The new Windows bundle preserves all 202 files in 128,196 bytes. No historical report or
receipt was rewritten. Current report, raw output, receipts and cleanup disposition are in
[round4/REPORT.md](../../.worktrees/queue/2026-10-14-local-model-plan-ex-7dbbde/benchmarks/plan-execute-ab/evidence/round4/REPORT.md).
No copied checkout or dependencies belong in the plan directory. The earlier report below
is historical and is not overwritten. Original items 1 and 9 alone remain closed.

**Fourth-continuation cleanup:** after report/receipts and the pre-cleanup seal were written,
normal `Remove-Item` for the new diagnostic folder was rejected before process start with
`blocked by policy`. All further deletion stopped; there was no alternate removal route.
Readback confirms all seven exact targets remain with unchanged metadata: the new diagnostic
folder, its ZIP and the two uploaded input files, plus the older security folder, protected
key file and unused cleanup script. The primary rejection and before/after metadata are in
`round4/remote-cleanup-primary.json` and `remote-cleanup.json`. Native/translator processes
are stopped, the helper and routing restored. One preceding cleanup spawn timed out during
initialization; its coordinator instance was archived, and a bounded worker-log check found
no attributable provider PID. No unscoped process sweep or unrelated kill was performed.
All later tasks that returned usable IDs were terminated. Remote cleanup remains open.

## Earlier resume evidence, 2 November 2026

- **Two verifier findings remain repaired; whole-plan acceptance remains open.** This resume
  made no runnable source, test, compiler, lint, dependency or scoring-contract change. Current
  root/spec and benchmark typechecks, root/benchmark lint, LOC/UI hints, both builds and the
  focused benchmark tests all exited 0. The focused suite has 320 passes and no failures or
  pending tests. The full repository suite was not run, as this worker is explicitly forbidden
  to run it; the verifier still needs a successful terminal result. These are current command
  results, not a complete experiment result. See the [resume report and receipts](../../.worktrees/queue/2026-10-14-local-model-plan-ex-7dbbde/benchmarks/plan-execute-ab/evidence/resume-20261102/REPORT.md).
- **Evidence preservation checked against Git, not just the new manifest.** All 1,078 tracked
  evidence blobs and modes from `d69d6e71d` match the archive. The archive verifier independently
  checks all 1,472 members. The actual root compiler file selection contains no historical
  evidence files. No archive member was extracted or executed.
- **Local isolation still blocks scoring.** A fresh empty in-worktree fixture resolves the
  root checkout's TypeScript through both Node and native esbuild; the unchanged guard rejects
  it. `sandbox-exec` again exits 71, `sandbox_apply: Operation not permitted`, and Docker,
  Podman, Colima, Lima and QEMU commands are absent from PATH. The worker requested a bounded
  exception for one reusable system-temporary historical export with frozen dependencies and
  deletion after scoring. No answer has been received; no outside-worktree copy was made.
  Seven controls and eighteen eligible rescores remain local work, not a live-test deferral.
- **The three uncertain D inputs remain excluded.** A separate fresh context re-read all six
  exact original transcripts and their original session trees. Their hashes still match the
  sealed receipts; no complete final-source snapshot, raw final diff or missing per-phase
  completion proof was recovered. Candidate replay and later passing commands cannot fill
  those gaps. See `historical-candidate-input-review.json` in the resume evidence.
- **Current private-key/binding proof is now captured for the 35B server.** The documented
  Bitwarden CLI route unlocked, synced and searched successfully; no relevant benchmark key
  was found. A newly generated private key was saved/read back in Bitwarden and the current
  supported file transfer accepted it. The older transfer rejection is not a current blocker.
  In a bounded Windows window, native 2.60.0 loaded the 35B at context 65,536 / parallel 1;
  missing/wrong/private-key requests returned 401/401/200. The listener was only on the
  Tailscale address. The new key's ACL permits only the current user and SYSTEM. Native PID
  exit and empty port 1235 were observed, and the original helper was restored at context
  229376 / parallel 2 / backend 2.64.0, IDLE with queue zero. The current-session settings CLI
  restored `auxiliaryLlmRoutingMode` from `off` to its saved `local-first` value, with no restart
  required. See `security-receipt.json`, `security-final-verification.json` and
  `helper-routing.json` in the resume evidence. No inference or repository prompts were sent.
  **A2 remains partial:** translator/message-format proof and the remaining A3–A7 results
  are untested. Independent setup does not depend on local scoring; scored matrices do.
- **Remote temporary cleanup is now a recorded approval boundary.** Normal `Remove-Item`
  was rejected by automatic approval review with `rejected: blocked by policy`. A separate
  readback confirms all three new temporary paths remain: the twenty-file diagnostic folder,
  protected 65-byte key file and unused 2,041-byte cleanup script. Their exact paths and
  evidence are in `remote-cleanup.json` and the live checklist's finishing section. No
  alternate deletion was attempted after that rejection. Native serving is stopped; helpers
  and routing are restored. All successfully returned remote task IDs were terminated.
  One earlier cleanup spawn timed out without returning an ID; its referenced coordinator
  instance is absent, while shared capacity is 3 versus the earlier 2. That count does not
  establish an owned active process, so no unscoped sweep or user-process kill was attempted.
- **Paused-checkpoint finishing correction.** Round2's report describes a future final seal,
  cleanup receipt and compressed raw logs, but those files were absent from its checkpoint.
  Its retained hashes are not substitutes for missing output. This resume retains its own
  full command output, report, receipts and source/document seal before removing owned runtime
  caches; it does not reconstruct or claim the missing round2 files existed.

The original fourteen-item checklist remains unchanged: items 1 and 9 are checked; twelve
items and repair acceptance item 6 remain open. No completion or readiness for whole-plan
acceptance is claimed. The coordinator must preserve this open disposition.

## Round 2 findings and actual disposition

1. **Experiment acceptance remains OPEN.** Original items 1 and 9 are technically checked;
   twelve of fourteen original items and repair acceptance item 6 remain open. Historical
   evidence captures three of ten task controls and nine of twenty-seven eligible strict
   baseline rescores. Seven controls/eighteen eligible scores remain. Three additional D
   candidates (AIO-04, 12ST-03, 12ST-04) lack original-writer completion/final-source proof and
   are not eligible. B/C2 have no accepted matrix; C1 requires all ten fresh uniform-format
   cells. No complete pilot comparison, C2 speed decision, stop-rule verdict, final pilot
   report, thirty-task full run or subscription recommendation exists. No checkbox or live
   deferral was used to turn these gaps into a completion claim.
2. **Root typecheck regression reproduced and repaired at its source.** The current baseline
   `npx tsc --noEmit` exited 2 with exactly 100 TS4111 errors in three copied historical `.mts`
   scripts. The prior green command had not covered that final retained-file population;
   its earlier completion evidence was insufficient. Historical scripts are preserved as
   inert archive members, not changed or compiler-suppressed. Root compiler settings,
   exclusions, test expectations and runnable benchmark code remain unchanged. Current
   commands/results are retained in [round2](../../.worktrees/queue/2026-10-14-local-model-plan-ex-7dbbde/benchmarks/plan-execute-ab/evidence/round2/).
   All ten current requested checks now finish with exit 0: root/spec typechecks, root lint,
   LOC/UI hints, both builds, benchmark typecheck/lint and focused tests (320 passed, zero
   failed/pending). Archive verification separately passes for all 1,472 retained members.
   These terminal results do not claim a full-suite or completed experiment pass.
3. **Evidence consolidation.** Loose historical transcripts, raw logs, receipts and copied
   drivers are consolidated in a deterministic archive. The complete original paths, bytes,
   modes and SHA-256 identities remain verifiable without extracting a checkout or executable
   script tree. See [archive access and verification](../../.worktrees/queue/2026-10-14-local-model-plan-ex-7dbbde/benchmarks/plan-execute-ab/evidence/README.md).
   All earlier report/seal/receipt names below refer to archive members through that index.
   New round2 raw command output stays in ignored scratch until sealed; only the compact
   report, command receipts and compressed sealed logs remain beside the source.
4. **Local scoring is still local work, not a live deferral.** The unchanged setup rejects
   nested source exports because of installed ancestor dependencies. This round rechecked
   `sandbox-exec`: exit 71, `sandbox_apply: Operation not permitted`. Docker/Podman/Colima/Lima
   and the checked QEMU command remain absent from PATH. The current worker instruction
   explicitly forbids checkout/dependency copies outside its worktree; no such copy or guard
   bypass occurred. A narrowly bounded exception for one disposable system-temporary export
   with historical frozen dependencies has been requested, not presumed granted. Until an
   explicit answer or a proved allowed isolation route exists, the seven controls/eighteen
   eligible rescores remain unexecuted. This is not an inference outage or model failure.
5. **Windows-dependent steps are already split into the existing live checklist.**
   [A2–A7](2026-10-14-local-model-plan-execute-ab_plan_livetest.md) contain executable setup,
   security, speed, tool/cache smoke and local-model cell checks, with expected outcomes and
   prerequisites. A8 waits for real results; B1/B3 retain separate hosted-sharing/full-spend
   boundaries. Local scoring and ordinary code checks remain here and cannot justify closure
   through that document. No new live pass, serving change, remote model call or spend is
   claimed in this round.
6. **Full suite remains unverified.** The independent verifier reported two stopped attempts,
   without a terminal successful exit. This worker is explicitly instructed not to run the
   full suite and has not done so. Neither a timeout, partial run, archived success nor focused
   test pass substitutes for that missing current gate. The coordinator must record a terminal
   full-suite result before whole-task acceptance. This round does not change runner limits,
   concurrency policy, tests or the suite to produce an apparent pass.

## Current implementation and historical evidence

The standalone benchmark and both scoring/cache and protocol repair sets were restored from
parked revision `f27ea296f3d85c70b1609b7e64ae7ce754a3a9b6`. Its original restoration manifest,
current-source hashes and earlier receipts are preserved in the archive. Runtime changes are
not part of the evidence repair. Frozen dependency protection, missing-tool classification,
AIO-01 additions-only ordering amendment, duplicate-cell/repeat coverage, two-request measured
speed provenance, scored/judged patch identity matching, read-only Codex judging, strict judge
results, process/Stop/raw-log cleanup and Arm F accounting remain implemented. Existence and
offline checks do not establish finished experiment acceptance.

The historical clean AIO-01 exact one-await qualification used the same 41-assertion population:
parent 40 pass/1 intended failure, fixed 41 pass, mutation 40 pass/1 intended failure, no skips.
AIO-02 and AIO-03 have parent/fixed controls and nine A/D/G rescores across those first three
tasks: AIO-01/02 solved, AIO-03 hidden checks failed while damage checks passed. These are
retained scores, not new round2 runs or a complete comparative population. The batch stopped
on AIO-04's parent before its fixed control or scoring.

The historical diagnostic driver searched JSON-escaped collection errors and missed the known
new `./archive-message-merge` product import. Its parent had 24 passing/two failing assertions
plus that collection failure. A future separately named continuation must read structured
collection messages directly, preserve exact source-proven known-import checks, require a
positive fixed population with no skips/todos/collection failures, and use unchanged hidden
and damage commands. Archive members `2026-11-02-scoring/REPORT.md` and `diagnostic-output.json`
retain the diagnosis and qualification/score reconciliation; old driver bytes are unchanged.

Retained portable data remains 32 records (A/D/G ten each, C1 two), fourteen quarantines, ten
frozen plans and twenty-two judge files. Eighteen later C1/C2 records are missing (LT-1004);
printed summaries cannot fill cells. All thirty raw judge embeddings are lossy/unreplayable.
Recovery provides 27 strict inputs and three ineligible D candidates; source recovery alone
proves no score. Forty-four unmatched historical judge/test comparisons remain unavailable.
G stays descriptive until equal native execution budgets are proved. C2 eligibility remains
UNKNOWN until both requests contain at least 30,000 measured real prompt tokens. All ten C1
cells must restart with the frozen plans and `translator-blocks-v2`; do not mix old formats.

The prior 2 November read-only Windows inventory remains dated evidence, not a current health
or load acceptance claim: 27B 25,299,061,664 bytes; Flash shards 93,682,584,224 total; backend
manifest 2.60.0/vendor directory; 35B helper idle/queue zero/context 229376/parallel 2; no Windows
listeners on 1235/8900/8901; idle PCIe x16/gen1. That diagnostic agent was terminated. That
inventory alone did not verify model integrity, private binding/key enforcement, native
second-request timing or helper restoration; later diagnostics and their limits are above.
Eight prior Windows diagnostic files
remain subject to their historical cleanup rejection; no new cleanup result is implied.

## Spend, ownership and acceptance

**8 Nov 2026: James raised the pilot ceiling to $170, covering both judges** (see Decisions). The figures below are
the logged spend at that date. Originally only the **~$40–80 pilot** was approved. Retained CLI billing totals remain $66.278098505
(A $23.042690705, D $4.9797044, planners $12.4069146, Claude judges $25.8487888, including
quarantines). Logs are not invoices and may understate spend. Apparent $13.721901495 headroom
is not an overrun allowance. Paid judging requires enforceable budget reservation or more
authority. Hosted repository sharing and the $300–600 full run still need separate decisions.
The earlier security resume made no benchmark planner/coder/judge or local-inference call. A bounded native
server authentication window and credential provisioning ran without inference or metered
benchmark spend; the new credential remains in Bitwarden as the source of truth.

Canonical root documents remain at their current paths and names. Their pre/post hashes,
review, report/seal/receipts and owned-runtime cleanup are recorded in round2 evidence.
Worktree planning snapshots are not edited. The coordinator owns evidence-link normalization,
integration and eventual closure. Archived reports/seals remain historical and are not silently
rewritten to match this round. The new archive manifest records their exact originals.

### Repair acceptance checklist

1. [x] Restore scoring/cache and protocol repairs with exact source provenance.
2. [x] Preserve Codex-cycle limits, descriptive G status and duplicate-cell rejection.
3. [x] Require thirty distinct tasks and complete repeats before full recommendations.
4. [x] Require real provenance and both measured 30,000-token requests for C2 eligibility.
5. [x] Match judge/test comparisons by scored patch identity; preserve unavailable history.
6. [ ] Whole-experiment acceptance: missing local controls/scores, strict inputs, live results
   and the current full-suite gate remain open. No completion rename is justified.

The original decisions, dated 14 October research, design, fourteen steps and estimates follow.
The research is historical rationale, not freshly verified claims.

**Question (James, 2026-10-14):** could the setup in
[this Medium article](https://medium.com/data-science-collective/i-replaced-my-200-month-claude-code-with-this-open-source-stack-ca24f67eded5)
(Anubhav, 6 Oct 2026) realistically replace the Claude / Codex / OpenCode subscriptions, and would "Claude plans,
cheaper models execute" actually get results?

---

## Decisions

**James's review answers, received 8 November 2026.** James approved the *original* 14 October review (overall
APPROVED, every recommended option, no comments). How each answer applies to the current plan:

- **Where local models run:** that review offered "install Ollama on the Mac" as its default. James's later explicit
  chat answer (14 Oct) chose the Windows PC, and all setup since has used it. **The Windows PC stands; nothing is
  installed on the Mac.**
- **Spend (decision 2):** pilot only, ~$40–80, confirmed. The full run still needs a separate approval.
- **Repositories (decision 3):** approved as recommended (ai-orchestrator plus a smaller project; the task bank already
  uses ai-orchestrator and 12steps). No change.
- **Hosted open model, arm E (decision 4):** **approved**, for repositories James is happy to share. ai-orchestrator
  and 12steps are his own projects, not client code, so arm E may use them. Livetest B1's hosted-sharing gate is
  answered.
- **Codex arm G (decision 5):** approved, no change.
- **Prices (decision 6):** answered later the same day; see below.
- **Throwaway copies for scoring:** the approved design says each run works in a throwaway copy under `/tmp`.
  - James's standing direction of 6 November 2026 is that agents should not bounce undoable actions back to him.
  - Together these authorise the pending "one disposable temporary historical export" exception for scoring
    controls and rescores. A disposable system-temporary export is that kind of undoable action.
  - Record the export's path and remove it after use.
  - The Linux space on the Windows PC (the remote checks setup, live since 6 November) is an acceptable alternative
    isolation route.
- **Updated (Windows PC) review, also approved 8 Nov 2026:** same answers as above, plus:
  - **Helper models pause during local runs (decision 8):** approved. Run local arms overnight, and reload the helper
    models afterwards.
  - **Memory speed (decision 7):** James chose to try the faster setting himself, using
    [the separate memory plan](/Users/suas/work/2026-10-14-windows-pc-memory-speed_plan.md). His first attempt
    started but failed memory tests; the sticks pass two days of testing at 3,600. Local arms run at whatever speed
    the PC is set to; record the memory speed with each run. Do not wait for a faster setting.
- **Pilot budget raised to $170 (James, 8 Nov 2026, in chat: "yeah raise the budget").**
  - The pilot keeps both judges, Claude and Codex.
  - The $170 ceiling covers everything metered in the pilot, including the $66.28 already logged.
  - The full run still needs its own approval.
- **Prices (James, 8 Nov 2026):** Claude $500, OpenCode $200, ChatGPT/Codex $200 a month, $900 in total. Use these in
  the final report.
- **Full run approved (James, 27 Nov 2026, in chat: "run it").** The separate approval for the Phase 3 thirty-task run
  and its metered spend is given. The plan's own conditions still apply: run it only after a sound pilot and the
  stop-rule verdict, and keep its metered spend within this plan's estimate of $300–600.
- **Seven module-name cells (decided 27 Nov 2026 under James's standing direction to make undoable calls rather than
  ask).** Amend those seven task prompts to state the module or file name the scorer requires. This is an explicit,
  recorded revision of the scoring contract: rescore the seven cells under the amended prompts, keep the old results
  as history, and report both. No alias is added.
  - **Done 27 Nov (round 7):** bank v3 records each amendment (`promptAmendment`, additions only, version stamped on
    new score rows). The cells were re-run, not re-applied to the old patches, because the old patches were written
    under the old prompts. AIO-05 and 12ST-04 are clean; 12ST-03 still failed after two amendments and should be
    replaced (see round 7 report). Round 6's "filename" label for 12ST-04 was wrong: it needed `showSaving`.

1. **Where the local models run: the Windows PC.** *Decided by James, 14 Oct, in chat.* The RTX 5090 (32 GB) runs
   the models; its 192 GB of system RAM holds the bigger model's overflow. See [Local models](#local-models).
2. **Approve the metered spend.** Automated Claude runs (`claude -p`) draw on the Agent SDK credit and then API rates,
   not the interactive subscription. Estimate: pilot ~$40–80, full run ~$300–600 (derivation in
   [Cost](#cost-and-time)). Recommendation: approve the pilot only; decide the full run from pilot results.
3. **Pick the test repositories.** Recommendation: `ai-orchestrator` plus one or two smaller repos in another stack
   (a Python or PHP project), so results are not only about one large TypeScript codebase.
4. **Hosted open model arm (optional):** sends code from the chosen repos to a third party (Z.ai for GLM, or OpenCode
   Zen). Recommendation: include it, but only for repos you are happy to share. Skip it for client code.
5. **Codex as a competitor, not only a judge (optional):** adds one arm so the test also answers "is Codex worth
   keeping". Recommendation: include it in the pilot.
6. **Confirm what you currently pay** for Claude, ChatGPT/Codex and OpenCode, so the final verdict can put a real
   number on any saving.
7. **Memory speed on the Windows PC (optional, James's hands-on step).** The four 48 GB sticks are rated 6400 MT/s but
   run at **3600 MT/s** (checked 14 Oct). Four large sticks on this platform usually cannot hold their rated speed, so
   the board has most likely fallen back to a safe setting. Turning on the memory profile (EXPO), or setting
   4800–5600 by hand, and then running a memory stability test could make the big model write 30–50% faster. It only
   matters for the big model in arm C2; the other local models sit entirely on the graphics card. Recommendation: try
   it before the pilot if you are comfortable in the BIOS; otherwise test at 3600 and note it.
   - **Update 14 Oct:** James tried raising the speed without success.
     - The memory stays at 3600 for the pilot. 3600 is reportedly AMD's official limit for four dual-rank sticks on
       Ryzen 9000 (a forum quote of AMD's spec, not re-checked).
     - Revisit only if C2 beats C1 clearly in the pilot.
     - A conservative manual recipe (5200 first, newest BIOS) was given to James in chat. An unstable memory setting
       would also wreck overnight test runs, so stability beats speed here.
8. **Helper models pause during test runs.** Harness's helper tasks (titles, summaries) currently use the 5090 and the
   3080 Ti. During local test runs those models are unloaded and the helpers fall back as designed. Recommendation:
   run local arms overnight and reload the helper models afterwards.

---

## What the research already says (2026-10-14)

Sources were checked against the originals where marked ✔; the rest are labelled.

**The article is narrower than its headline.** The author moved from the $200 Max plan to the $20 Pro plan and still
uses Claude Code for hard work. Local models handle "contained work" (one function, one test, one file). Their stated
rule: "Start a task locally, and hand it to Claude when the local agent starts going in circles." It does not describe
a plan/execute split. It ran on a 48 GB M5 Pro. (Read in full via a mirror; Medium itself blocks automated fetches.)

**Quality gap on independent tests.** SWE-rebench ✔ (111 fresh real GitHub tasks, 15 May–1 Jul 2026):

| Model | Tasks solved |
|---|---|
| Fable 5 [high] | 64.5% |
| Opus 5 [high] | 63.4% |
| GLM-5.2 (open weights, far too big to run locally) | 62.9% |
| GPT-5.6 Sol [medium] | 62.3% |
| Sonnet 5 [high] | 56.8% |
| MiniMax M3 (open weights) | 47.2% |
| Qwen3.6-27B | 31.2% |
| **Qwen3.6-35B-A3B (the article's agent model)** | **24.7%** |

Qwen's own model card claims 73.4% on SWE-bench Verified for the 35B model. That is a vendor number on an older,
easier benchmark; the independent figure is about a third of that. The newer Qwen3.8 models (August 2026) have no
independent agentic score yet. Artificial Analysis ✔ rates the 35B model 18 on its overall index against 58 for Opus 5.5.

**Planner/executor evidence is thin and mixed.**
- Aider's architect mode (2024–25, small single-file exercises): a strong planner helps a mid-tier editor, but the best
  split still lost ~3 points to the strong model alone (o3 + gpt-4.1: 78.2% vs o3 alone 81.3%) and saved only ~17%.
  The only fully local pairing scored 26.2%.
- ARIA (arXiv 2610.13870 ✔, 9 Oct 2026): a cheap executor that consults a stronger advisor "recovers 44–81% of the
  executor-advisor success gap at less than half the advisor model's cost". So the split stays below the strong model
  alone.
- Plan adherence (arXiv 2609.38108 ✔, 29 Sep 2026): "only 22–45% of trajectories preserve" the declared plan
  structure, worse for longer plans. Handing a cheap model a good plan does not mean it follows it.
- Most of the cost in an agentic coding task is the execution loop (reading code, running tests, retrying), not the
  planning (arXiv 2604.22750, not re-checked). So "Claude plans" keeps the cheap part on Claude and moves the hard
  part to the weaker model.

**Your usage volume** (ccusage, all tools): 1–14 Oct ≈ 21.7 billion tokens, ≈ $7,100 at API list prices; September ≈
36 billion tokens, ≈ $20,000. Claude Opus 5.5 alone, 1–14 Oct: 360 M tokens of fresh context, 15 B cached re-reads,
55 M output; the heaviest day produced 22 M output tokens. One local model serves roughly one session at a time at
~30–100 tokens a second (M5 Max measurement ✔, June 2026; 5090 figures below). That heaviest day's output alone
would take 60+ hours of non-stop generation. One machine cannot carry this volume, whichever machine it is.

**Rules that shape the test.**
- Never put the Claude subscription login inside OpenCode, a router or any other tool. Anthropic forbids it and
  OpenCode removed it. Claude runs only in the official `claude` CLI.
- Anthropic says Claude Code does not support non-Claude models through gateways. It works, but expect rough edges.
- When Claude Code points at a third-party host, use a separate config folder holding only that host's key, so the
  Claude login token is never sent to the third party.

**Working answer before testing:** as a *replacement*, no. The quality gap is large, one machine cannot carry this
volume, and the subscriptions are heavily subsidised. As a *supplement* for small, well-specified tasks, maybe. That
is what the test measures, along with two cheaper alternatives that may beat it: Sonnet as the executor, and large
hosted open models (GLM) through cheap plans.

---

## Local models

### The Windows PC (checked 14 Oct through the worker)

- **CPU:** Ryzen 9 9950X3D, 16 cores. **Board:** ASUS ROG Crosshair X870E Hero, BIOS 2202.
- **RAM:** 4 × 48 GB Kingston KF564C32 (rated 6400), running at **3600 MT/s**, dual channel. About 44 GB in use.
- **GPUs:** RTX 5090 32 GB and RTX 3080 Ti 12 GB. Both report a PCIe link width of x8 (maximum x16), probably because
  the two cards share the CPU's lanes. The reading was taken at idle, so re-check under load in setup step 3.
  - At x8, a model whose weights stream from system RAM reads long prompts more slowly.
  - **Update 27 Nov 2026 (James):** the RTX 3080 Ti has been removed. The RTX 5090 is now the only card and also
    drives the screen; about 3.3 GB of it is held by desktop apps with every model unloaded. `nvidia-smi` on 27 Nov
    reports its link as x16 of x16 (gen 1 at idle, which is normal power saving; read the generation under load in
    setup step 3). The `qwen3.5-9b` helper no longer has its own card, so any helper now shares the 5090.
- **Disks:** 2 × 8 TB NVMe, ~6 TB and ~4 TB free.
- **Software:** LM Studio 0.4.25 serves `qwen3.6-35b-a3b` (5090) and `qwen3.5-9b` (3080 Ti) for Harness helpers.
  - Already downloaded: `qwen3-coder-next` (48 GB) and `qwen3.6-27b`.
  - Ollama 0.31.1 is installed but would not start.
  - WSL2 Ubuntu is installed (stopped). Node 24.
  - The worker agent reported that `claude` and `opencode` failed to launch from its shell. Not yet confirmed; this
    design does not need them on the Windows PC.

### Using the 192 GB for a bigger model

This works for mixture-of-experts models. The always-used parts sit on the 5090, and the large "expert" sections
that each word only partly uses sit in system RAM. llama.cpp does this with `--n-cpu-moe`.
- **What you gain:** a bigger, smarter model.
- **What you pay:** writing speed is limited by RAM bandwidth, and reading long prompts is limited by the PCIe link.

| Model | Size | Fits how | Quality evidence | Expected speed on this PC |
|---|---|---|---|---|
| Qwen3.6-35B-A3B (article) | 22 GB | all on 5090 | SWE-rebench 24.7% ✔ | fast |
| **Qwen3.8-27B** | ~25 GB at 6-bit | all on 5090 | vendor SWE-bench Pro 61.7 ✔; Artificial Analysis 34 | ~2,800 prompt / ~98 write tok/s (one user report on a 5090, unverified) |
| **Qwen3.8-Flash-Next** | 125B + 51B lookup table, 6B active ✔; 94–111 GB at 4-bit | 5090 + system RAM | vendor SWE-bench Pro 62.5 ✔; Artificial Analysis 40 | 5090 + DDR5-5200 + 2-bit, stock llama.cpp: ~770–930 prompt, 32 falling to 12 write ✔ |
| GLM-5.3-Flash | 320B / 18B active; 147–157 GB | 5090 + system RAM | Artificial Analysis 42; no independent coding score | likely a few hundred prompt / ~10–18 write; nobody has measured this setup |
| MiniMax M3 | 428B / 23B active | barely | SWE-rebench 47.2% ✔ | unstable at low quants, poor llama.cpp support (reports); skip |

Sources: Hugging Face model cards and Unsloth/AesSedai quant pages, the Unsloth Flash-Next speed thread (Aug–Sep
2026 ✔), and Artificial Analysis.

**What this means.** Qwen's own figures put Flash-Next only slightly ahead of the 27B (62.5 vs 61.7), but it is 4–5
times bigger and several times slower here. If the 27B, sitting entirely on the graphics card, does nearly as well,
the RAM buys little. The test answers that directly by running both as executors.
- Flash-Next stays usable at 4-bit (small measured loss). GLM and MiniMax lose noticeably more below 4-bit.
- **Known snags:**
  - Some Flash-Next tool calls came back as plain text in an older build; this needs a retest on the current one.
  - Hybrid models re-read the whole prompt when early history changes. At ~1,000 tokens a second, a 60k-token
    re-read costs about a minute.
  - On Windows, a pinned-memory limit costs about 40% of writing speed for offloaded models (llama.cpp PR #30449,
    open 14 Oct). WSL2 avoids it.

### How the pieces connect

- Agents, task copies and tests all run **on the Mac**, exactly as for the cloud arms, so every arm runs tests in the
  same environment.
- Only model inference runs on the Windows PC. Claude Code on the Mac points at the PC's model server over the
  private Tailscale network.
  - The server listens on the Tailscale address only, with an access key.
  - Setup confirms which server speaks Claude Code's message format: LM Studio does, according to the article.
    Plain llama-server may need a small translator such as LiteLLM.
- The Claude login is never sent anywhere except Anthropic. Local arms run with a separate Claude Code config folder
  and no Anthropic credentials.

---

## Test design

### Arms

Every arm uses the same coding tool (Claude Code CLI) where possible, so the only thing that changes is the model.

| Arm | Planner | Coder | Why it is here |
|---|---|---|---|
| A | none | Claude Opus 5.5 | Today's way of working. The baseline. |
| B | none | Qwen3.6-35B-A3B on the 5090 | The article's setup, as written. |
| C1 | Opus 5.5 (frozen plan) | Qwen3.8-27B, all on the 5090 | James's idea with the best model that fits the graphics card. |
| C2 | Opus 5.5 (same frozen plan) | Qwen3.8-Flash-Next, 5090 + 192 GB RAM | James's idea with the biggest practical model. Does the RAM earn its keep? |
| D | Opus 5.5 (same frozen plan) | Claude Sonnet 5.5 | Can the saving be had without leaving Claude? |
| E *(optional, decision 4)* | Opus 5.5 (same frozen plan) | GLM-5.3, hosted | Big open model, cheap plan. Tests the hosted middle ground. |
| G *(optional, decision 5)* | none | Codex (current default model) | Is Codex worth keeping, on the same tasks? |
| F *(phase 3 only)* | Opus 5.5 | Best of C1/C2, then Opus takes over after 2 failed test runs or 15 turns with no progress | The article's actual rule. Measures how often a takeover is needed and what it saves. |

The planner runs once per task, read-only (`claude -p` with editing tools disallowed). It writes a plan file: steps,
files to touch, how to test, done-when. Arms C1, C2, D, E and F all get the identical plan file. Arm D isolates the
effect of the coder from the effect of the plan.

Only one local model is loaded at a time. Local arms run back to back: all B runs, then C1, then C2.

### Tasks

- **30 tasks** for the full run, **10** for the pilot. Mix: one-third small (one file), one-third medium (2–5 files),
  one-third larger (crosses modules).
- **Mined from real history.** Pick recent commits in the chosen repos that added or changed tests alongside a fix or
  feature. For each, confirm the commit's tests **fail** on the parent commit and **pass** on the commit itself.
- **Task text** is written by an agent from the commit message and linked issue, then checked so it describes the
  outcome without giving away the solution. James can skim the list (about 10 minutes).
- **No leakage.** Each run starts from a fresh copy of the parent commit with git history removed (`git init` on a
  plain file export). Otherwise an agent could find the answer in `git log`. The commit's tests are kept back for
  scoring.

### Scoring (most to least trusted)

1. **Hidden tests pass:** the held-back tests from the real commit, run after the agent finishes. Pass or fail.
2. **No damage:** typecheck, lint and the existing tests near the touched files still pass.
3. **Two blind judges.** Claude Opus 5.5 and Codex each compare an arm's diff with arm A's diff for the same task.
   - Labels are removed and model-identifying text (co-author lines, comments) is stripped.
   - Each pair is judged in **both orders**. It only counts as a win if it wins both ways; otherwise it is a tie.
     Large language model judges favour whichever answer they see first, and Claude may favour Claude-style code.
   - Rubric: correct beyond the tests, fits the codebase's style, no unrequested changes, would you merge as-is
     (yes/no).
   - We report how often the judges agree with each other and with the hidden tests. Judges do not override tests.
4. **Your spot check (optional, ~20 minutes):** blind review of ~6 pairs where the judges disagreed.

**Also recorded per run:** wall-clock time, Claude tokens (planner + coder + takeover), local tokens, prompt-read and
write speeds, number of turns, tool-call errors, whether it hit the turn cap or looped, whether it gave up.

### Fairness controls

- Same limits for every arm: 60-minute wall clock (raised from 45 for the slower offloaded model, applied to all), same
  turn cap, no human help.
- Local arms run one at a time with nothing else on the GPUs. Cloud arms run up to 4 at once.
- Context of at least 64k for every local model. `CLAUDE_CODE_ATTRIBUTION_HEADER=0` is set for local arms, so the
  prompt cache is not thrown away every turn (a known Claude Code + llama.cpp issue). Both are checked by a smoke test.
- Same model files, server build and settings throughout. If anything updates mid-test, restart that arm.
- Pilot: 1 run per task per arm. Full: 3 runs per task for cloud arms, 2 for local arms (time budget), compared task
  by task.

### Honest limits

- 30 tasks can only show **large** differences, roughly 15–20 points. Small differences will look like noise, and the
  report will say so rather than pick a winner.
- The tasks come from your repos, so the result is about your work, not coding in general. That is the point.
- The open models change monthly. The result is a snapshot of October 2026.

### Decision rules (agreed before seeing results)

- **Speed gate (setup):** if Flash-Next cannot read a real 30k-token agent prompt at 300+ tokens a second and write at
  15+ tokens a second after tuning, drop C2. Every turn would take minutes, and nobody would use it day to day.
- **Pilot stop rule:** if the better of C1/C2 solves more than 25 points fewer tasks than arm A on the hidden tests,
  stop. The answer is "no, not for this work", and the full run is not worth the spend.
- **C1 vs C2:** if C2 does not beat C1 by a clear margin in the pilot, the bigger model is not worth its slowness.
  The full run keeps C1 only.
- After the full run:
  - **Best local arm within ~5 points of A, and Claude tokens down ≥ 60%:** worth building "plan with Claude, code
    locally" into Harness for small and medium tasks. Consider a cheaper Claude tier.
  - **D close to A but local arms well behind:** the saving is real but sits inside Claude (Sonnet as the coder). No
    local setup needed.
  - **E close to A but local arms well behind:** cheap hosted open models are the executor to use (OpenCode Go ✔ is
    $10–40 a month). Consider moving some Codex or OpenCode spend there.
  - **Every cheaper arm well behind A:** keep the subscriptions. Local models stay on the helper tasks they already do.
  - **G vs A** answers the Codex question on its own terms.

---

## Steps and current disposition

These are the original fourteen required items. Historical execution does not substitute for
current scoring controls, complete coverage or the live acceptance recorded above.

### Phase 0: setup

1. [x] Download 27B at six-bit and Flash-Next at four-bit to the Windows PC. Current read-only
   inventory confirms the 27B file at 25,299,061,664 bytes and all three Flash-Next shards at
   93,682,584,224 bytes total. Successful 65,536-context loading remains historical (20 October).
   No new download, cryptographic comparison or load is claimed.
2. [x] Choose and freeze the server and settings, prove Tailscale-only binding and key enforcement,
   and verify Claude Code's message format through the translator. Native llama-server 2.60.0 is
   the settled route; DLL directories must include its CUDA vendor package. Historical secured-route
   receipts exist. The 2 November resume now proves private-key 401/401/200 and Tailscale-only
   binding for the 35B native 2.60.0 server, followed by verified helper/routing restoration.
   The fourth continuation now has live translator/message-format proof. 27 Nov (round 8): a complete current
   frozen/authenticated window for the 35B passed through the helper and a real CLI smoke (27B and Flash-Next
   repeat this when loaded). Optional
   WSL2/MTP/batch/thread comparisons were waived for this bounded pilot, with no optimum claim. **A2**.
3. [x] Measure every local model on a real 30k-token agent prompt, observe PCIe under load and apply
   the 300/15 C2 speed gate. Done 28 Nov (round 9): 30,462 to 30,508-token real prompt, all three models, Flash-Next
   gate PASS (warm), PCIe gen 5 x16 under load; details in the round9 report. The old aggregate-only C2 proof stays inadmissible and
   the fourth-round constructed-context diagnostics stay narrower diagnostics. **A3**.
4. [x] Each local model completes Read → Edit → test with zero tool-call errors and second-turn
   prompt-cache survival. Historical 27B/Flash/35B tool smokes exist; the repaired translator has
   demonstrated second-turn cached reads and shorter client first-response latency. Native
   second-request timing for the real CLI smoke was shown in rounds 8 and 9.
   New synthetic native second-request timing and all-model third-request suffix timing are
   narrower diagnostics, not this acceptance. Round 9 (28 Nov): 35B and Flash-Next passed the real CLI smoke
   (Read, Edit, test; zero tool errors; cache serving follow-ups from native logs). The 27B passed but used Write
   instead of Edit; repeated 30 Nov (round 10) with an Edit instruction: Read, Edit, Bash, zero tool errors, cache serving the
   follow-ups. **A4**.
5. [ ] Only if James approves hosted sharing, give arm E a separate config holding that host's key
   only and prove no Anthropic token is sent. E is excluded until then. **B1**.
6. [ ] Build and verify the self-contained TypeScript runner. Its implemented scope includes export,
   arm launch/model ownership, limits, hidden scoring, tokens/speeds, blind judges and reporting.
   It must never silently replace Codex judging with Claude, stash user work, leak held-out tests,
   or reuse present-day dependencies for historical tasks. Temporary plain exports have one disposable
   baseline, no project branch/worktree, and owned frozen installs. Results and receipts remain in
   `_scratch/plan-execute-ab/` until sealed. Helper reload must be verified on exit/Stop.
   Implementation is restored with current focused/static checks; whole-experiment acceptance and remaining clean controls stay open.
7. [ ] One known-easy task through every included arm and a deliberately broken patch that scoring
   catches. The nine-check offline fixture self-test passes historically; it is not the missing live
   B/C2 proof or a substitute for sound real-task controls. Run the first B/C2 cells before their
   remaining nine and retain their pipeline evidence. **A5/A7**.

### Phase 1: task bank

8. [x] Mine commits with paired tests; prove tests fail on parent and pass on fixed revision. Ten
   tasks exist (AIO-01..06, 12ST-01..04), size mix 4 small / 4 medium / 2 large. The original
   Python/PHP preference could not be met from available paired-test history; 12steps is the second
   repository. Round 6 (26 Nov) proved fail-on-parent / pass-on-fixed for all ten tasks and
   scored all 27 eligible strict A/D/G inputs; evidence in the round6 report. Three D candidates
   remain ineligible; the seven prompt-name cells were amended and re-run in round 7.
9. [x] Technical prompt review passed on 2 November: all ten outcome-only prompts read,
   bank validation and real planner/coder templates checked for revision/test/source-path/arm
   metadata leakage, size mix 4 small / 4 medium / 2 large confirmed. Evidence:
   [archived task-bank-review.json](../../.worktrees/queue/2026-10-14-local-model-plan-ex-7dbbde/benchmarks/plan-execute-ab/evidence/README.md).
   James's optional ten-minute skim remains unperformed; **B2** is optional, not a technical gate.

### Phase 2: pilot

10. [ ] Ten tasks × A/B/C1/C2/D/G × one run (E excluded). Retained A/D/G are descriptive until
    clean rescores. All ten fresh C1 cells and the B/C2 ten-task matrices remain open. Quarantine
    infrastructure failures without relabeling them model failures; preserve old sessions. Round 9: C2 ten of ten
    (3 solved), C1 nine of ten (2 solved), B not run (PC offline). Round 10 (30 Nov): B ten of ten (1 solved), C1 ten of ten
    (2 solved); judges and the A/D/G time/cost columns still missing. **A5–A7**.
11. [ ] Deliver the pilot report: solved rates, uncertainty, tokens/time, costs, judge availability
    and agreement, failure modes, C1 vs C2 and the pre-agreed stop rule, in plain English. The
    retained interim report exists; final pilot comparisons and conclusions remain open. **A8**.

### Phase 3: full run, only after a sound pilot and separate spend approval

12. [ ] Thirty distinct tasks, three runs per cloud arm (A/D/G, E if separately approved), two per
    local arm (B and kept C1/C2) plus F. Mine/verify twenty more tasks before the run. The runner's
    task/repeat checks are implemented; the run is neither performed nor authorized. **B3**.
13. [ ] Full report with per-arm uncertainty, metered cost per solved task, the matched decision
    rules and a recommendation for each subscription using James's actual prices. Reporting
    tooling exists; data and subscription conclusions remain absent. **B3**.

### Finishing

14. [ ] Record the actual decision/as-built evidence; only the owning coordinator may close and
    rename documents after the independent gate and all required work (or legitimate exact live
    deferrals) are satisfied. The experiment remains active. No commit unless James asks. **C1 finishing**.

---

## Cost and time

**Claude metered spend (estimate).** A medium task for Opus 5.5 is roughly 2–3 M cached re-reads, ~150k fresh
context and ~30k output. At $4 in / $20 out per million tokens (Anthropic ✔, 22 Sep 2026), with cached reads at about
a tenth of input price, that is ≈ $1.50–4 per run. Plans are ≈ $0.50–1 each, made once per task. Judging is ≈
$0.30–1 per pair per order.
- Pilot (10 tasks; arms A and D, plus 10 plans and judging): ≈ $40–80.
- Full run (30 tasks × 3 runs on A and D, plus F takeovers, plans and judging): ≈ $300–600.
- Codex runs and judging draw on the ChatGPT plan's limits instead.
- The hosted GLM arm costs a few dollars on pay-as-you-go, or one month of a $10–40 plan.
- Electricity for the PC overnight is small next to these figures.

**Time.** Local runs are the bottleneck, one at a time.
- Rough per-run times: B and C1 ~5–20 minutes; C2 ~15–60 minutes.
- Pilot: 30 local runs, about one night.
- Full run: about 120 local runs plus arm F, about 2–3 nights, mostly unattended.
- Cloud arms finish alongside.

**Not needed:** no browser work. The Mac runs no local model.

> Plan Queue parked work: `queue/2026-10-14-local-model-plan-ex-bc95d7` — 5 commit(s), reason: verifier-unreliable.
> Closure history: `2026-10-14-local-model-plan-execute-ab_plan_history_de5d1d6690beb221c4db1771b4176a5b90f058f897e0512b3969da87c72d0cfa_completed.md`.
