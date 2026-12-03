# Verifier findings: fourth continuation, 2 November 2026

**INCOMPLETE: 2 of the original 14 plan items are closed. Not ready for whole-experiment acceptance.**
The canonical plan and live checklist remain in the root checkout, at their active names.
No commit, staging, stash, branch/worktree operation or completion rename occurred.

| Finding | Actual result |
| --- | --- |
| 1. Missing experiment and conclusions | **OPEN.** No new scored cells, pilot comparison, stop-rule verdict, full run or subscription recommendation. Conditional hosted sharing and full-run spending remain unauthorized. |
| 2. Missing controls and strict inputs | **OPEN LOCAL WORK.** Seven controls and eighteen eligible rescores remain. The current copy restriction prevents the only proved clean export location; a bounded exception was requested, not granted. A fresh independent check found Docker's bundled CLI, but no answering engine. Sandbox/chroot probes fail. The guard is unchanged. Three incomplete D inputs remain excluded. |
| 3. Missing Windows checks | **PARTIAL PROGRESS.** New raw native timings, tokenizer evidence, PCIe observations and a live translator message-format proof exist. They are constructed-context diagnostics, not captured CLI prompts, actual Read/Edit/test smokes, scored matrices, or an accepted C2 gate. |
| 4. Evidence-only work and temporary files | **PARTIAL PROGRESS.** Actual bounded inference ran. All owned model/translator processes stopped, helpers and routing were restored. The archive reader now reads xz. Final temporary-file cleanup disposition is recorded separately after sealing; earlier policy-rejected paths are not silently treated as removed. |
| 5. Large retained evidence | **REPAIRED WITHOUT DISCARDING HISTORY.** Historical compressed size fell from 2,065,608 to 794,416 bytes. The entire decompressed tar stream is identical, including all 1,472 member bytes/names/modes. New Windows evidence preserves all 202 files in 128,196 bytes. Original sealed reports stay unchanged. |

## Native diagnostics and limits

The supported transfer delivered a bundle of the unchanged translator and one constructed
coding context: AIO-06's outcome prompt plus six exact parent-revision source files.
The source/prompt hashes and cut offsets are recorded. There is no synthetic repetition,
but this is **not a captured Claude Code request**. Each speed request used the native
`/completion` endpoint, with `ignore_eos=true` to fill its output allowance. Do not present
these measurements as real agent throughput or a passed C2 acceptance gate.

| Model | First cold prompt tokens / input tok/s | Second cold prompt tokens / input tok/s | Second output tok/s |
| --- | --- | --- | --- |
| 35B | 31,050 / 13,744.6 | 31,045 / 13,659.8 | 241.8 |
| 27B | 31,048 / 3,428.8 | 31,052 / 3,500.9 | 52.9 |
| Flash-Next | 31,050 / 201.9 | 31,053 / 784.2 | 18.3 |

Both cold requests per model have native `cache_n=0`. Preserve the slower first Flash
reading; the second reading alone is not a pilot or C2 verdict. A **separate third**
completion request reused over 31,000 tokens and evaluated 22 new tokens per model.
Its prompt-evaluation times were 78.745 / 160.479 / 653.296 ms, respectively. Those are
native timings, but not the required second-turn Read/Edit/test timing. A separate
synthetic 35B two-request diagnostic also survives intact in the archive.

Native 2.60.0 used context 65,536, parallel 1, batch/ubatch 4096, twelve threads,
Tailscale-only binding and the private key-file route. Flash used `--n-cpu-moe 999`.
Under-load PCIe observations include Gen5 x16. The initial 128-token translator response
spent its budget reasoning and produced no text; that failed attempt remains. The retry
used the same translator module, 512 output tokens, and returned HTTP 200 with exactly
`TRANSLATOR_NATIVE_OK`, with a lifted trailing system message confirmed in the forwarded
body. This is a message-format smoke, not a CLI tool smoke or renewed full auth campaign.

Final readback records all eight owned native/translator PIDs gone, ports 1235/8900 empty,
and the original 35B helper restored to backend 2.64.0, context 229376, parallel 2, idle,
queue zero. The current session's settings CLI restored and read back `local-first`,
with no restart required. The longer spawn timed out; its exact task was recovered from
current lifecycle logs and its output, then terminated after finishing. Other sessions
were not swept or killed. All known diagnostic/packaging tasks were terminated.

## Verification and provenance

All eleven checks passed under the pinned Node 24.22.1: root/spec and benchmark typechecks,
root/benchmark lint, benchmark tests, archive integrity, LOC/UI checks and both builds.
The benchmark result is 320 passed, zero failed/pending/todo. The earlier ambient-Node-26
batch is explicitly retained separately. Renderer build retains its initial-bundle-budget
warning. The worker did not run the full repository suite; the verifier owns that gate.

Archive recompression first reproduced the reader's explicit gzip-only failure. The only
runnable source edit changes that reader to xz. The unchanged integrity checks then passed
for every historical member. No compiler exclusions, test expectations, score contracts,
dependency manifests or runtime benchmark sources changed.

`native-output.index.json.gz` binds all 202 exact native archive members and the original
downloaded ZIP identity. Read an individual raw receipt without extracting scripts:

```bash
rtk proxy tar -xOf benchmarks/plan-execute-ab/evidence/round4/native-output.tar.xz plan-ex-ab-native-20261102-r4/real-context-2256/summary.json
rtk proxy python3 benchmarks/plan-execute-ab/evidence/verify_archive.py
```

Command receipts, full output and document/source seals accompany this report. Cleanup
must follow the pre-cleanup seal; its actual outcome and the final independent review
remain separately recorded. Dependencies stay in this worktree for the verifier.

## Original checklist disposition

1. **Closed:** retained model downloads.
2. **Open:** full frozen/authenticated serving acceptance; new translator-format subset only.
3. **Open:** captured-agent-prompt speed gate; constructed-context measurements only.
4. **Open:** actual CLI Read/Edit/test and its native second-request cache timing.
5. **Open/conditional:** hosted arm excluded pending explicit sharing approval.
6. **Open:** runner exists and focused gates pass; clean controls/whole acceptance missing.
7. **Open:** real first B/C2 pipeline cells.
8. **Open local work:** seven controls, eighteen eligible rescores, three strict-input gaps.
9. **Closed:** retained technical prompt review.
10. **Open:** complete, uniformly scored pilot matrices.
11. **Open:** pilot comparison/report and the agreed decisions.
12. **Open/unauthorized:** thirty-task full run and its separate spending approval.
13. **Open:** full report and subscription recommendation, including actual prices.
14. **Open:** overall closure; the owning coordinator controls verification and renaming.

Repair acceptance item 6 remains open. The pending copy exception is not a live-test
deferral, and silence is not approval. No unfinished checkbox was changed to pass.
