# Independent post-cleanup verification

VERDICT: FAIL

Task: The whole local-model experiment still has all six known verifier findings open. This final check covers the continuation's actual local cleanup and retained evidence only. No new actionable finishing defect was found.

Range: `dccbc6e259385cf79559257ce413508eb0470cbe..c088b465acc3c95a8b81b91d01eec0a40e9ec571`, plus the uncommitted documentation/evidence continuation.

Cutoff: 03 November 2026, 01:20 UTC. I read the actual cleanup command as inert text, cleanup.json and FINAL-SEAL.json, and independently checked the filesystem, preserved archive and hashes. I did not execute the cleanup command again.

## Checks and current results

- A read-only `rtk proxy python3` check confirms all **30** paths enumerated in cleanup.json are absent, using `os.path.lexists` so a dangling link would also be detected. Recorded removed byte totals sum to **138,260,138**. That byte total is the retained pre-deletion accounting; I independently establish current absence, not a new measurement of already-deleted contents.
- Root and benchmark dependency directories both remain present and are regular directories, not root symlinks. The removed paths contain only the listed owned output/scratch/cache/temp material; no dependency-install removal is reported or observed.
- The task's local plaintext credential and vault-mirror paths are absent with their owning scratch tree. This does not independently repeat the earlier exact-key scan or inspect any remote credential.
- Current HEAD equals `c088b465acc3c95a8b81b91d01eec0a40e9ec571`. All eight source/document hashes in both seals match the current files. All 42 pre-cleanup evidence hashes and 44 final evidence hashes match. FINAL-SEAL correctly binds PRE-CLEANUP-SEAL SHA-256 `9d94c484b3e026e8f148e5653a9f301457ddc542dc3b6f35d5b7f08cc5e115b3`.
- All **240** archive members are unique regular files. Every member matches the preserved index's byte length and SHA-256, totaling **4,700,862** raw bytes and **232,356** compressed bytes. Archive SHA-256 remains `6ac1c6047e43a4a6081ff2f5e6affe4ee6a23a7f72381a60a69aacea83838877`. I read members as data without extracting or executing helper scripts.
- All **30** current command receipts' log paths are preserved archive members and their bytes/hashes still match the receipts after deletion of the original scratch files. The real CLI captures/native logs, failed invocations, original test-result JSON, credential scan/cleanup records and owned-worker records remain available in that archive.
- `rtk proxy git status --short` still shows only the expected three modified Markdown files and untracked continuation evidence; no source/test/configuration/dependency manifest change. `rtk proxy git diff --check` exits 0 with no output.

The pre-cleanup report's three provenance requests were already resolved and independently checked in fresh-review.md. That review is left unchanged. The final report continues to disclose nine unresolved remote paths, the un-restored original helper context/parallel, missing all-model/cold-probe acceptance, missing matrices/control/rescore work and the budget limit. Local cleanup does not resolve any of those findings.

## Seal lifecycle and limits

The final seal checked before creating this note had SHA-256 `c5d47ecf81505ba5eaa2a624f451be00352be7af62135ebd7f68e48df67cea3f`. This new review note intentionally did not exist in that seal. The parent must add this note's hash to FINAL-SEAL and perform a read-only hash verification afterwards, without changing this note or other sealed evidence. That mechanical final binding is the only remaining retention step at this cutoff.

No model call, remote command, browser/UI action, source extraction, test/build/install run, branch change or runtime mutation was performed in this final check. No current full repository suite, whole historical-source/security audit, invoice reconciliation, remote deletion or restored-original-helper success is certified. Whole-experiment acceptance remains FAIL; the bounded continuation's local cleanup and evidence retention checks above pass.
