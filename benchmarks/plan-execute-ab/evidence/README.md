# Historical benchmark evidence

All pre-round-two evidence is preserved byte-for-byte in
[`historical-evidence.tar.xz`](historical-evidence.tar.xz). Its compressed member
manifest records each original repository-relative path, size, mode and SHA-256;
the small [`historical-evidence.index.json`](historical-evidence.index.json)
binds both compressed files and their source revision.

The archive contains 1,472 historical files totalling 12,041,744 bytes, including
all earlier reports, seals, command receipts, raw results, recovered patches,
diagnostic scripts and stopped attempts. Every archived member was read back and
checked before its loose copy was removed. Archived scripts are historical data,
not active source, and are not part of TypeScript compilation. No compiler rule,
test expectation, scoring contract or historical receipt was changed.

Run the read-only integrity check from the repository root:

```bash
rtk proxy python3 benchmarks/plan-execute-ab/evidence/verify_archive.py
```

Read a retained report without extracting a source tree:

```bash
rtk proxy tar -xOf benchmarks/plan-execute-ab/evidence/historical-evidence.tar.xz benchmarks/plan-execute-ab/evidence/2026-11-02-queue/REPORT.md
rtk proxy tar -xOf benchmarks/plan-execute-ab/evidence/historical-evidence.tar.xz benchmarks/plan-execute-ab/evidence/2026-11-02-scoring/REPORT.md
```

Other members retain the same repository-relative paths shown in the compressed
manifest and earlier handovers. Use `tar -xOf` for individual reads; do not run
the archived drivers or extract their `.mts` files into the compiled tree.
Their absolute paths and earlier instruction claims are historical, not current
authority. In particular, archived successful gates predate the complete loose
historical scripts and do not prove the current branch passes.

Round-two reports and command receipts are in [`round2/`](round2/). That paused
checkpoint did not contain its promised final seal, cleanup record or raw logs;
its output hashes alone do not reconstruct the missing files.
The earlier resume verification, full command output, source/document sealing and
cleanup records are indexed in [`resume-20261102/REPORT.md`](resume-20261102/REPORT.md).
Verifier round-three remediation, current verification and unresolved findings are
indexed in [`round3/REPORT.md`](round3/REPORT.md). It supersedes the earlier resume
for the current gate results and cleanup attempt; it does not close the experiment.
The canonical plan and live checklist remain in the root checkout, not here.
Round four recompressed the historical archive with xz: the complete decompressed
tar stream, all member bytes, names and modes, and the original manifest are
unchanged. The index records both old/new compressed identities. Old sealed
reports naming the gzip file remain historical receipts, not current locators.
New native timing/translator diagnostics and current command evidence are in
[`round4/REPORT.md`](round4/REPORT.md). Their constructed repository context is
not a captured CLI request, a scored task or an accepted C2 speed decision.
The experiment remains incomplete; preserving evidence grants no completion,
model-call, spending, external-sharing or document-closure authority.

The reopened round-four continuation is indexed in
[`resume-20261103/REPORT.md`](resume-20261103/REPORT.md). It records the six
reported findings, current focused verification and another normal Windows
cleanup rejection. It does not close the experiment or authorize missing runs.

Round 6 (26 November 2026) is indexed in [`round6/REPORT.md`](round6/REPORT.md). It ran the
seven missing task controls and the eighteen missing strict rescores in system-temporary
exports, as the plan's 8 November decision allows. The experiment remains incomplete.
