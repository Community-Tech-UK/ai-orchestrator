## Snapshot of 2026-12-16-browser-timeout-burst-and-closed-popups_history.md

# Browser timeouts and pop-ups

## Queue worker, 19 December 2026

At resume the worktree was clean and main...HEAD had no diff. The root plan was active with no linked spec. The baseline six focused suites passed (184 tests). No browser session or live extension was used.

### Reproductions and changes

- BrowserExtensionCommandStore.sendCommand through pollCommand and resolveCommand, with a simulated clock. The five initial cases in browser-timeout-and-dialog.spec.ts all failed on the old implementation (test-run.pid-57023.log). Three Windows commands lost their replies after 64 more timeouts on the Mac or a second profile. One profile alone counted three misses at 670 ms. The register now records both forms under LT-1360. browser-extension-command-store.ts:274,547,614 feed the tracker. browser-extension-delivery-health.ts:95-153 keeps each timeout until reply or grace expiry. One timer drains expired entries even on idle channels. The five settled outcomes per profile retain send order and allow the existing two-minute correction. The queue is checked before consuming a reply. Health and contact use the verdict in browser-health-service.ts:652 and browser-extension-node-contact.ts:120.
- After the new cases passed, two prior tests still counted provisional misses (test-run.pid-80905.log). Updated them to verify the original three misses remain during a new burst, the window fills to five afterwards, and a continuous stream first reaches three at 15.3 s, remaining unhealthy through 60 s.
- Real gateway inventory removed one of two held tabs. Reusing its ids previously restored a stale dialog. browser-extension-tab-store.ts:227 now forgets all owners on each of the six removal paths. browser-dialog-held-tabs.ts:43 shares a session set across live refresh, suspension and restoration. An additional test failed when refresh preceded the first refusal (test-run.pid-10668.log). Sharing the set even before the first refusal fixed it. The test helper returns the same attachment for successive reads as the store does and allows injecting the real store.
- LT-1366 in the register records a real dispatch, missed receipt and refusal of snapshot with browser_session_claims_unavailable. browser-close-tab-operations.ts:341-355 retains the original error only on a successful read. A missing tab and confirmed dialog still have dedicated results. Other failures now give the unknown outcome and refresh advice without the misleading suggestion that the close did not run.

### Verification

- The three generators in scripts/generated-artifacts.json exited 0 with no generated diffs. git diff --check passed.
- npm run test:quiet with the command, tab, close, dialog, contact, reconnect, health and shared gateway helper suites passed on the Windows PC (34 files, 854 tests, test-run.pid-55793.log).
- npm run checks passed on the Windows PC (checks.pid-46040.log). Both type checks, lint, TypeScript size, UI hints and both builds exited 0. The remote build used the committed Codex protocol. A separate local comparison found CLI 0.179.0 versus committed 0.177.4. The root has its own uncommitted 0.178.0 snapshot. Left the unrelated snapshot out of this browser change.
- Full suite and independent review belong to the verifier. Windows pop-ups requiring James remain in the existing live check. No additional deferred checks or live claims.
