   No fabricated reset success or change to the lost-baseline protection was introduced.
6. **Split ownership: explicit harvest manifest.** The owner and active follow-up stay in the
   root checkout as required by the queue instructions; tracked source, register and receipts
   stay in the queue checkout. Evidence paths are repository-relative. The manifest at
   `docs/plans/2026-10-27-browser-input-controls_evidence/round2/integration-manifest.json`
   lists the exact root-owned files and queue-owned files that must land together. The worker
   has no authority to merge them or edit the root's tracked register. Until the coordinator
   harvests both, the root register does not contain these defect entries. Integration is
   therefore still pending, not represented as completed.

