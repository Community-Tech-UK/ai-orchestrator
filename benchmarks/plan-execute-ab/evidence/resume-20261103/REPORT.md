# Reopened verifier round four, 3 November 2026

**INCOMPLETE. Zero of the six reported whole-experiment findings is closed.
Two of the fourteen original plan items remain checked.**

This continuation updates only documentation and evidence in the assigned
worktree. No production source, test, configuration, dependency manifest,
scoring safeguard, branch or ROOT-checkout document was changed. No commit,
staging or completed-document rename occurred.

| Reported finding | Actual disposition |
| --- | --- |
| 1. Twelve unchecked requirements | **OPEN.** The checkboxes reflect missing work. No completion claim or rename is justified. The conditional hosted arm and full-run spending remain separately gated. |
| 2. Missing accepted pilot/results/conclusions | **OPEN.** B/C2 have no accepted matrix; all ten C1 cells need the uniform current translator setup. No new scored cell, matched pilot report, stop-rule verdict, C1/C2 choice or subscription recommendation was generated. |
| 3. Seven controls/eighteen rescores and three incomplete D inputs | **OPEN LOCAL WORK.** Fresh independent investigation traces the unchanged ancestor-dependency check through preparation, controls, coding and scoring. Both worktree and ROOT ancestors have installed dependencies. Docker's bundled CLI exists but the checked endpoint returns client 29.6.2, Server:null, exit 1; its contexts address one socket. Existing sandbox/chroot probes record permission failures. No usable isolation route was demonstrated within the copy restriction. No historical checkout/install was copied outside it. Three candidate-only D inputs remain excluded; their absence is not a model failure. |
| 4. Real captured-CLI speed/tool/cache acceptance | **PARTIAL PROGRESS; OPEN.** Two actual 35B Read/Edit/test smokes passed with zero tool errors. One genuine near-30k request and its next cached request are correlated to native timings below. The 27B/Flash checks, two fully cold probes and C2 decision remain absent. |
| 5. Seven Windows temporary artifacts | **BLOCKED BY AUTOMATIC APPROVAL REVIEW.** Windows is connected. One ordinary bounded removal invocation was rejected with `rejected: blocked by policy`; its primary system event is in `remote-cleanup-primary.json`. Readback confirms all seven remain. Two new diagnostic folders also remain: their worker reports the same rejection, with unchanged metadata; the bounded retained response lacks that later primary denial event. No alternate route followed. All returned/recovered owned remote workers were terminated. Nine remote paths remain. |
| 6. Remaining pilot budget | **OPEN FOR FUNDED COMPLETION; BOUNDARY PRESERVED.** Retained components sum to $66.278098505, leaving at most $13.721901495 under $80. This is recorded CLI billing arithmetic, not invoice reconciliation; missing events could understate spend. Two local CLI tool smokes ran, with no new scored cell, paid planner/judge call, overrun or full run. The earlier $15–30 judging estimate exceeds the allowance. `budget-disposition.json` supersedes the earlier arithmetic receipt's pre-smoke call-count cutoff. |

The plan now leads with this six-finding disposition. README wording that claimed
Docker was absent is corrected to the actual bounded endpoint result. The old
key-transfer rejection is dated as history; the later private-key authentication
subset and unresolved temporary-file cleanup are acknowledged. These documentation
corrections do not resolve missing experiment results.

## Actual 35B CLI evidence and stopped handoff

`model-setup-summary.json` binds the captured structured bodies, response usage,
native task timings and smoke results. The CLI used a fresh empty config, explicit
local model, stripped credential/cloud-routing environment and Read/Edit/Bash
tools. A separate recorder retained bodies without headers; the unchanged
translator forwarded them. The initial eight-file run captured about 48k input
tokens and passed the fixture. A six-file rerun narrowed the workload:

| Actual request | New / cached input tokens | Native prompt time | Natural generation |
| --- | --- | --- | --- |
| Six repository Reads returned, native task 2446 | 30,579 / 2,304 (32,883 total) | 2,248.86 ms, 13,597.56 tokens/s | 240 tokens, 236.04 tokens/s |
| Next request after two real fixture Reads, task 2696 | 208 / 33,122 | 83.27 ms | 1,012 tokens, 242.92 tokens/s |

Source files and fixture tests stayed unchanged; only the intended fixture module
changed. Both independent tests passed; both CLI calls exited 0 without caps,
timeouts or tool errors. Actual request max_tokens is 4096 with normal EOS. The
larger run's enclosing command exits 1 because its subsequent slot erase returned
501 (slot-save-path is not enabled), not because its recorded smoke failed. No
cold replay followed. The smaller command exits 0. A separate API replay helper
was only inert-tested; it generated no live requests.

This is one near-30k observation with a cached prefix, not two fully cold probes
or all-model acceptance. The warm request follows the large Read context; it is
not literally the first and second small CLI startup requests. Prior constructed,
forced-output diagnostics remain historical. The first helper version was not
snapshotted before its source-file list changed; its actual prompt, invocation,
CLI wrapper, source hashes, bodies and results remain, without a claim that the
final helper source is byte-identical to that first version.

The launch tool timed out after 300 seconds. Current app lifecycle logs identified
the exact task; its output marker and files confirmed ownership before inference.
The Mac's Tailscale was initially stopped. Its CLI brought it up while preserving
accept-routes; missing/wrong/private-key model requests then returned 401/401/200
with the expected 35B/context 65536. No prompt preceded this proof. Final readback
returns Tailscale to its original stopped state.

The handoff worker verified owned PID 83404 idle, then stopped it normally (the
archived `native27b/prior-stop-receipt.json`). The original controller entered
finally, but an unexpected helper was present at context 8192 / parallel 4.
Restoration refused to overwrite it. Original context 229376 / parallel 2 was
**not restored**. Its owner/cause is unconfirmed. The 27B worker stopped before
unload/startup; Flash was not started. Both workers were terminated, the owned
native PID is gone and port 1235 is empty. Auxiliary routing was restored/read
back as local-first, restartRequired=false.

The controller's completedMessagesPosts counter remained zero because its HTTP
log-line matcher did not observe completion lines. It is not a traffic count:
the actual CLI bodies and native task logs prove the requests. The worker's own
generation-request count of zero describes that worker, not coordinator traffic.

The existing Bitwarden item was retrieved using the documented temporary vault
mirror, without printing secrets. The vault was locked and mirror removed. A
parent-executed exact-byte scan of all 3,075 generated files at that cutoff found zero private-key
matches outside its excluded plaintext transfer file; that local file was then
removed. Raw CLI logging precedes its event callback, so the callback alone does
not guarantee credential containment. The scan covers the raw logs and results;
`credential-scan-scope.json` records its scope and lack of independent repetition
after key deletion. `remote-task-termination.json` retains the parent-recorded
four termination results, corroborated by current app archive/unregister events.

## Verification

Current exact commands, real terminal exits, environments, durations and raw-output
identities are retained in adjacent `*.receipt.json` files. Under Node 24.22.1:

- Focused dependency/model/pricing repairs: 97 passed, exit 0.
- Benchmark suite with the corrected temporary path: 320 passed, no failed or
  pending tests, `success=true`, exit 0.
- Root/spec and benchmark typechecks, root/benchmark lint, LOC/UI checks and both
  builds: exit 0 on their final invocations. Renderer build retains its existing
  initial-bundle-budget warning.
- Historical archive: all 1,472 members and 12,041,744 source bytes verified,
  zero extracted/executed members, exit 0.
- Budget reconciliation: source-member digest and nine-decimal component arithmetic
  recorded, exit 0. No invoice verification is claimed.
- `git diff --check`: exit 0.

Two failed initial invocations remain visible. Setting TMPDIR to this long nested
worktree made tsx's Unix socket exceed macOS's path limit, and made synthetic test
fixtures inherit this worktree's dependencies. LOC and benchmark tests exited 1.
Using one short, task-owned temporary cache directory fixed those environmental
conditions; neither source, tests nor dependency guards changed. The successful
reruns have separate receipts and JSON output. The small test fixtures are generated
by existing tests; no project checkout or historical dependency install was copied
there. All task-owned temporary material is subject to post-seal cleanup.

The inherited round-three full-suite run has no terminal receipt. Its recorded PID
1376 is now absent (`os.kill(pid, 0)` returned ProcessLookupError); no signal was
sent. Its partial output is not a passing full-suite result. No current full suite,
clean install, fresh historical control/rescore, or all-model acceptance is claimed
by the focused checks. Production source remains unchanged; full-suite verification
stays with the queue verifier under the inherited worker rules.

## Evidence and finishing

The historical scoring report was re-read directly from the verified archive:
`2026-11-02-scoring/REPORT.md` records the retained three controls/nine scores,
seven/eighteen remainder, original-input limits and strict exclusion requirements.
Its archived scripts were not executed. The retained cost report was read as data
only; no historical script, control/rescore or source export ran. The two live
35B CLI smokes above are the only new model executions.

Independent review, compressed raw command output, source/document hashes and
cleanup receipts accompany this report. A whole-experiment PASS is not implied
by successful tooling checks or evidence preservation. No database cluster,
browser binary, copied project tree or historical dependency install was created.
Owned local capture/translator servers and the bounded Windows 35B runtime exited.
Worktree dependency installs
stay available for the verifier. Owned build/test/compile/temp runtime is removed
only after the report, command receipts and pre-cleanup seal exist; actual deletion
results are recorded in `cleanup.json`. Windows cleanup remains separately blocked.
