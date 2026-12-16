# MiMo stale-session warning: round history

> **Superseded 30 Nov 2026:** James decided to stop using MiMo, so this document is closed without running its remaining work or checks. Nothing in it was verified by this closure; the code already on `main` is unchanged.

## 2026-11-10 (resume of paused queue item)

- Worktree was clean; the fix is already in the branch base (`retainLastKnownQuotaWindows` resolves `incoming.needsReauth ?? previous.needsReauth ?? false`, preserving the previous instruction when no new verdict arrives).
- `npm run test:quiet` on provider-quota-service.reauth-retention / .spec / .account-source: 3 files, 77 tests passed, exit 0.
- `npm run typecheck`: exit 0. `npm run lint`: exit 0.
- LT-782 register entry present in `docs/plans/livetest-remediation-register.md`.
- No code change was needed this round. Full suite, build gates and live SSO checks left to the verifier and the linked livetest.

## 2026-11-14 (livetest resume)

- Ran both livetest checks against the real MiMo service with the real saved login, using a second copy of the installed signed Harness on a throwaway home folder plus a cookie-editing forwarding proxy. Installed Harness was not restarted (live queue workers; fix already present in its app.asar). Both checks passed; evidence in the livetest doc and receipts/2026-11-14. No product code changed, no defect filed.
