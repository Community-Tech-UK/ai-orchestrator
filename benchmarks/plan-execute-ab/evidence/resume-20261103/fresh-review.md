# Independent review of the reopened continuation

VERDICT: FAIL

Task: Address the six verifier findings for the local-model plan/execute experiment, then stop without committing, changing branches or closing the plan.

Range: `dccbc6e259385cf79559257ce413508eb0470cbe..c088b465acc3c95a8b81b91d01eec0a40e9ec571`, plus current uncommitted documentation/evidence.

Review cutoff: 03 November 2026, 01:17 UTC, after archive/pre-cleanup-seal verification and before actual local runtime cleanup. Reviewed REPORT.md SHA-256 `89f745c932b9c6b9fa0bfd39d80fafcd8fd74bbaf4ea9c5e6cef49b3162ddc28`. This replaces the earlier provisional reviews. It covers the real 35B records, corrected capture helper and resolved finishing provenance. It does not certify future cleanup/final-seal/document revisions.

## Gate 0 evidence and claims versus reality

I used the task-completion-gate skill/runbook in an independent context. User/parent restrictions prohibit this reviewer from checkout/install copies, dependency mutation, full repository tests, model calls, remote operations and browser work. This is consequently **not** a clean-state full Gate 0 PASS. No current full-suite/whole-experiment success is claimed by the worker.

Commands actually executed and outputs inspected:

- `rtk proxy git merge-base origin/main HEAD`, `git log`, `git diff --stat BASE..HEAD`, `git diff --no-ext-diff` and `git status --short`: historical range has 169 paths, 17,450 additions/eight deletions. Current tracked diff changes three Markdown files only; new continuation evidence is untracked. No current source/test/configuration/manifest/lockfile change. The historical source range is **not fully audited** here.
- `rtk proxy git diff --check`: exit 0, no output.
- `rtk proxy python3 benchmarks/plan-execute-ab/evidence/verify_archive.py`, independently rerun: exit 0; 1,472 members, 12,041,744 bytes verified, zero extracted/executed members, experimentAccepted false. Archive SHA-256 `4352b800c93ba12328320fbc5f3690017efb2ec55019f7956a1c446d51d7caf4`.
- Read-only Python checks re-read all 30 current `*.receipt.json` files and corresponding raw logs. Every recorded byte count/SHA-256 matches. All eight model-summary source hashes also match their actual files.
- Actual focused JSON: 97 passed, zero failed/pending, success true. Actual corrected benchmark JSON: 320 passed, zero failed/pending, success true, 320 passed assertion records. Initial benchmark result is separately retained: 267 passed/53 failed, exit 1, ancestor-dependency failures. Initial LOC exit 1 retains the long Unix-socket-path EINVAL. Their short-TMPDIR reruns are distinct receipts; neither test/guard was weakened.
- Root/spec/benchmark typecheck, root/benchmark lint, corrected LOC, UI hints and both builds have terminal exit-zero receipts whose raw logs match. Renderer retains the 1.65 MB initial-bundle-budget warning. I inspected evidence and did not duplicate these expensive gates. The inherited full-suite run has no terminal pass receipt and is not counted as passing.
- Current Docker/contexts/guard logs now exist and match their receipts: client 29.6.2/Server:null, exit 1; two context endpoints. Independent read-only realpath checks confirm `/var/run/docker.sock` and the user socket resolve to the same path. The fresh guard probe rejects the installed worktree ancestor without creating an export/install. Earlier sandbox/chroot permission failures remain historical, bounded observations.

No mismatch found in the revised claims of **partial** 35B progress, successful focused tooling, retained failures, missing experiment acceptance or recorded budget arithmetic. Current raw-output archival and pre-cleanup seals were independently checked; actual local cleanup/final seal remain pending.

## Actual 35B runtime evidence independently checked

The complete current capture helper and its relevant raw logger, environment/invocation builder, translator and execution-scope paths were read. Current helper SHA-256 `0ece7f63c953d4a15e1c56e124d7ecaa1f1c713b36c547f4a82ba4360bc46387`.

The preflight findings are resolved in that current helper: line 273 requires zero tool errors; line 276 returns on failed smoke before replay; lines 203–208 use one overall work deadline with 30 seconds reserved for cleanup. The first live source version was not snapshotted, and the report explicitly discloses that limit rather than assigning this source identity to it.

I read the actual request/response bodies, CLI event streams, invocation/agent/smoke receipts, wrappers, original prompts, source hashes, generated module and independent test logs for both `model-setup/35b-authentic-1` and `35b-authentic-30k-2`:

- All 12 recorded request/response pairs match their hashes. Both CLI streams end in `subtype=success`, `is_error=false`, `stop_reason=end_turn`. Both agent results have exit 0, no timeout/turn cap, and no tool errors. Their tool histories contain actual Read, Edit and exactly the requested Bash test command; no failed tool-result events were found.
- Invocation prompt/wrapper/test hashes match. All eight source identities in the larger run and six in the smaller run match the current source. Removing the CLI's numbered prefixes from each returned source Read reproduces **every source line exactly**, including the final line. These are real complete source reads, not constructed repeated padding.
- Both preserved independent fixture-test logs report one pass, zero failure/cancel/skip/todo; test hashes are unchanged, intended fixture modules changed. This verifies the bounded tool protocol/test smoke, not exhaustive correctness of the disposable sample function or a scored repository task.
- The final wrappers use bare/empty external settings, no MCP servers, no session persistence and tools Read/Edit/Bash. Actual CLI initialization still lists two built-in plugins; no plugin-free claim is made. Permission mode is bypassPermissions, so the prompt is not a filesystem sandbox. Actual observed tool targets and tracked diff stayed within the stated scope.
- Smaller body `003.request.json` contains the six repository Read results. Its response message_start records input 30,579 and cache 2,304; message_delta records 240 output tokens and stop_reason tool_use. Native log `native35b/native.stderr.log:63–64`, task 2446, reports 2,248.86 ms / 30,579 prompt tokens (13,597.56/s) and 1,012.53 ms / 240 generation tokens (236.04/s). Its timing/order/token counts match the captured response.
- Next body 004 contains two additional real fixture Read results. Response usage records cache 33,122/new 208/output 1,012. Native log lines 72–73, task 2696: prompt 83.27 ms / 208; generation 4,161.89 ms / 1,012 (242.92/s). Prompt-time ratio is approximately 27.01. Actual max_tokens is 4096; no ignore_eos, n_predict override or added stop sequence is present. Natural tool-use termination is not a forced-token diagnostic.
- The larger smoke's subsequent slot-erase response is preserved HTTP 501, `not_supported_error`, requiring slot-save-path. Its enclosing command correctly exits 1, while its prior CLI smoke exits 0. There is no cold replay request after that failure. The smaller enclosing command exits 0. The API-only replay helper has inert-test evidence only.

These facts support the revised table in REPORT.md: one genuine near-30k observation **with a cached prefix**, followed by a warm request. They do not establish two fully cold probes, all-model cache/tool acceptance, C2 eligibility, a complete pilot or cost/quality comparisons.

## Critical: whole-task acceptance remains unfulfilled (Gate 0.3)

The six original findings remain open; these are existing acceptance blockers, not new regressions introduced by the evidence continuation.

| Finding | Exact evidence | Actual status |
| --- | --- | --- |
| Twelve original requirements | Active plan:7–14 and original numbered Steps; REPORT.md:13 | Only original items 1 and 9 checked; no completion rename justified |
| Accepted pilot/results/conclusions | REPORT.md:14; directly read archived `2026-11-02-scoring/REPORT.md` | Missing accepted B/C2 matrices, uniform current-format C1, matched pilot report and decisions |
| Controls/rescores/original inputs | REPORT.md:15; archived scoring report; current guard call sites | Three controls/nine historical eligible scores retained; seven/eighteen missing, three D candidates excluded |
| Captured CLI/speed/tools/cache | REPORT.md:16, :26–55; exact captured bodies/native timing rows above | Real 35B subset now proved; 27B/Flash, two fully cold probes and C2 decision absent |
| Remote temporary files/restoration | REPORT.md:17, :62–70; cleanup/stop/final-state receipts | Nine remote paths remain; original helper context/parallel **not restored** |
| Funded completion | REPORT.md:18; exact archived retained-report cost source; budget-disposition.json | Recorded ceiling preserved; sufficient funded completion unproved |

The archived scoring report SHA-256 is `e1b9b4e797b2ba27233c020f7e2c12432893162f577154969f1025eb3dd9231d`. It explicitly leaves the AIO-04 partial parent unaccepted and excludes three candidate-only D inputs. I read current scoring-setup.ts/scorer.ts/task-export.ts and inspected actual runner call sites: preparation invokes the ancestor guard at scoring-setup.ts:91 before coding; scoreRun invokes verification at scorer.ts:82, which invokes the guard at scoring-setup.ts:151. Coding isolation does not itself prevent separate serving/speed/tool setup work.

Retained cost member SHA-256 `d81cf8c2270ea471e9eff9b89432712060b23c8f9e7f16e237d6c868314403c7` was read directly. At retained nine-decimal precision, 23.042690705 + 4.979704400 + 12.406914600 + 25.848788800 = 66.278098505. Against 80, at most 13.721901495 remains. No invoice reconciliation is proved. Budget-disposition.json correctly supersedes the earlier pre-smoke zero-call cutoff with two local CLI smokes/zero scored cells or new paid planner/judge calls. The old 15–30 judging estimate exceeds the remaining allowance.

## Restoration and credential evidence limits

- `auth-preflight.json` records missing/wrong/private-key HTTP 401/401/200, expected 35B and context 65536. Native args bind the Tailscale address with api-key-file, context 65536/parallel 1. Native log shows the two unauthorized requests before the first generation. No unauthenticated model prompt is evidenced.
- `native27b/prior-stop-receipt.json:2–8` records PID 83404, zero active slots, exact executable/arguments verified and ordinary-stop-succeeded. Final-state-check confirms PID gone/1235 empty; handoff-stopped records newNativeStarted false. The helper was unexpectedly 8192/parallel 4 and was preserved. REPORT.md:67 correctly says original settings were not restored and does not assert an untested owner/cause.
- The old seven-path cleanup receipt is now supported by `remote-cleanup-primary.json`, whose retained system event includes the policy denial, with its own truncation acknowledged. The two new folders' unchanged metadata and rejection are worker-attributed in `new-remote-cleanup.json`; the later primary denial was not retained. The report preserves that distinction. I did not operate Windows or reproduce deletion.
- Raw routing restore output/readback records local-first/restartRequired false. Tailscale restore log records down exit 0 and final Stopped status. I checked these retained records, without repeating the remote/network operations.
- Credential-scan/cleanup JSON records 3,075 scanned files, zero matches, mirror absent and localPlaintextKeyAbsent true. I did not read/retrieve the private key or independently repeat its exact-byte scan. Raw CLI logging precedes its event callback, so the callback alone is not credential containment. The new scan-scope record explicitly identifies the parent-executed algorithm/scope and its non-independent status; see finishing provenance below.

## Finishing provenance resolved; local cleanup still pending

I independently opened `command-output.tar.xz` and its index, read every member as data without extraction/execution, checked every byte count/hash and compared every member to its still-present original. All **240** members match, totaling **4,700,862** raw bytes in **232,356** compressed bytes. Archive SHA-256 `6ac1c6047e43a4a6081ff2f5e6affe4ee6a23a7f72381a60a69aacea83838877`. Every source/evidence hash in PRE-CLEANUP-SEAL.json matched at verification time, including the then-current review. Updating this review intentionally changes its hash; the parent must refresh that review entry before deletion.

The three earlier finishing requests are resolved:

- `remote-task-termination.json` explicitly retains the parent's actual four terminate results. Each exact ID has an Archived instance and Unregistered instance event in archived `worker-termination-events.json`; the recorded order is consistent with the claimed bounded cleanup. I checked these records, without remote calls or an independent operating-system process check.
- `credential-scan-scope.json` now gives recursive regular-file scope, the one excluded plaintext key, exact-byte algorithm, count and pre/post-removal receipt locations. It explicitly labels this parent-executed evidence and excludes independent repetition after key deletion. No independent credential-absence or whole-repository secret-audit claim is made.
- REPORT.md explains the controller's completion-line matcher remained zero despite actual CLI/native traffic, and its worker's own-generation zero does not count coordinator calls. The unchanged raw counters remain available; matched bodies/native task logs establish the actual observations.

No unresolved new actionable defect remains in the reviewed continuation documents, current capture helper, runtime result claims or retained archive/provenance. Original six whole-experiment findings remain open, so whole-task VERDICT stays FAIL. Actual local runtime deletion and the final cleanup/final-seal receipts have not yet occurred and require a separate final check; successful future deletion is not certified here.


## Escalation and review limits

The historical merge-base range exceeds the broad-diff threshold and includes model integration/security-sensitive behavior. A complete acceptance review needs broader source review and full clean-state gates; this evidence continuation is not that audit. No current production/dependency/UI/migration/configuration surface changed, and no current test weakening/suppression was found. Production async/state/performance/security for the entire historical range remains uncertified.

No model/provider call, full suite, clean install, browser/UI check, remote execution, private-key read or runtime alteration was performed by this reviewer. Preserve dependency installs, branches and active plan filenames. Review pattern: match raw identities and actual populations; separate partial runtime proof from experiment acceptance; preserve failed commands, controller-counter limitations and differing evidence cutoffs.
