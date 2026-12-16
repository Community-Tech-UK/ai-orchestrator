# Browser sign in recovery without extension setup

## Status

Requested by James on 17 November 2026 after an approved Royal Irish Academy tender submission stopped at Browser Gateway secret-observation protection. Implemented as Stage 1 of [2026-11-17-browser-secret-protection-recovery_plan_completed.md](../plans/2026-11-17-browser-secret-protection-recovery_plan_completed.md) and passed its independent completion gate on 18 November 2026. Live checks on `windows-pc` and `ct-test-mac` (section 9 items 1 and 8) are deferred to [2026-11-17-browser-secret-protection-recovery_livetest.md](../plans/2026-11-17-browser-secret-protection-recovery_livetest.md). Harness finishing the sign-in inside the transaction (section 6 steps 5 and 6) was not built: a saved recipe's submit selector is agent-written and would bypass the action guard (plan decision 3); the agent finishes sign-in itself after access is restored. Automatic release from the saved-login plan is kept alongside (section 4 decision). Known limit for James: one protected site per tab (plan section 13 item 3). No live reset has run and the bid has not been submitted.

## 1. Outcome and authority

James asked: “I dont know how to do this, cant you do it yourself, if not create a spec so you CAN do it yourself”. The previous instruction required operating a Chrome extension popup on another computer, turning sharing off, reviewing protection, resetting it, turning sharing back on and signing in again. That is an unsuitable routine recovery flow for an agent-operated product.

An agent must be able to initiate and execute the supported technical recovery through Browser Gateway, verify the result, and continue its already-authorised task. James must not need to find an extension setting, clear browser storage, restart a relay, or repeat a task instruction. Where releasing confirmed secret protection requires security consent, the existing Harness approval interface must ask for that exact release. One approval must authorise a real, narrowly scoped recovery operation, rather than a read permission that cannot resolve the block.

This request authorises writing this specification. It does not authorise implementing a hidden reset, disabling protection now, accessing the local Mac browser, or submitting the tender without a verified portal workflow. The earlier instruction to submit that specific bid remains separate authority for the business action once access is restored.

## 2. Observed failure and present implementation

The live incident is an expired Irish eTenders session on `windows-pc`. Secure saved-login fill succeeded, returning only a filled-field count. A subsequent control query and later snapshots failed with `browser_secret_observation_blocked_for_tainted_origin`. A generic manual-review request was approved, but a fresh original-tab snapshot remained blocked. Browser health reported a working channel. There is no evidence that the buyer service or the computer was down, and there is no evidence that a password reached model output.

The code explains this behaviour:

- `resources/browser-extension/background.js:5293`: the secure typing path marks the receiving origin before injecting a secret and marks it again afterwards. The guard is intentional, not proof of a bad password or a source outage.
- `resources/browser-extension/background.js:1710`: protection includes same-origin tabs and potentially receiving frames. The lineage survives navigation; opening another tab is not a recovery.
- `resources/browser-extension/background.js:1893` and `:2557`: `executeBrowserCommand` invokes the observation guard before command dispatch. Snapshot, accessibility, query, evaluate, screenshot, download, console, network, wait and control-read operations are protected.
- `resources/browser-extension/background.js:1741`: `handleSecretProtectionMessage` accepts the existing reset only from the extension's own popup, requires an idle disabled gateway and a current one-use review token, persists before clearing memory, and leaves sharing off.
- `resources/browser-extension/popup.js:26`: the UI additionally requires trusted user events. An agent must not impersonate those events or invoke this private message directly.
- `src/main/browser-gateway/browser-manual-handoff-operations.ts:80`: a manual handoff proposes only an exact read grant. `src/main/browser-gateway/browser-gateway-approval-operations.ts:491` normalises it back to read-only. Neither executes the popup reset.
- `src/main/browser-gateway/browser-gateway-service.ts:1543`: `pauseForManualStep` uses that handoff path. Approval is permission, not evidence that the requested manual work happened.

The available tool search exposes extension-transport recovery and manual handoffs, but no supported secret-protection recovery operation. `browser.recover_extension` repairs diagnosed relay incidents; it is not a protection reset. Main-process tool/RPC registries also have no such recovery command. The existing popup-only restriction therefore cannot be resolved by another ordinary approval or by an agent choosing a different computer.

Engineering evidence is retained privately in the Radar session's 17 November submission result and live Work Finder card. This spec deliberately contains no credentials, account references, secret-like fixtures, bid contents or private browser state.

## 3. Recommended approach and alternatives

Use the existing approval authority, paired worker connection, extension command boundary and credential broker. Add one typed recovery operation that converts explicit, target-bound security consent into a transactional worker action with a verifiable receipt. The agent owns dispatch, verification and continuation. This is the recommended design, not a claim that James separately selected every implementation detail.

Alternatives considered:

1. **Keep giving popup instructions.** Preserves current implementation but fails the requested outcome and does not explain why generic approval was ineffective.
2. **Expose a general reset, switch protection off, or treat navigation/login success as clearance.** Rejected. Those options bypass the current protection authority and ignore secret copies in other tabs, frames or site storage. An empty password field or a success marker does not prove that the page is safe to observe.
3. **Add a scoped, approval-backed recovery transaction and protected login continuation.** Recommended. The agent can do the technical work, confirmed protection still requires explicit consent, and completion is measured in the extension rather than inferred from an approved prompt.

Do not create a second policy engine or parallel approval queue. Existing rejected-idea guidance explicitly requires one authority. Existing ordinary browser grants, saved-login authorisations and business-action approvals remain separate.

## 4. Security boundary

Recovery must never make the agent its own security approver. The agent may request and execute recovery, but cannot grant it. A confirmed protection mark is never cleared by an ordinary read grant, a generic manual-handoff approval, permissive tool mode, restart, successful login, changed URL, alternate computer or a page-provided instruction.

Decision, 18 November 2026: the extension's automatic release from [2026-11-17-saved-login-sign-in-fixes_plan.md](../plans/2026-11-17-saved-login-sign-in-fixes_plan.md) (item B2) is kept alongside this recovery. It lifts a site's protection only when none of the values written there can be found in any input, page text, tab address or site storage on the readable tabs carrying that site (since 0.2.56 a tab now on another site that cannot be read keeps its own lock instead of holding the whole site); it is not triggered by a login-success marker or a URL change alone. On a released site, script, console, network and download reads are checked for the written values while they are known and refused once they are not (after a worker restart). James committed both together on 18 November 2026. The approval-backed recovery here covers every case automatic release does not, including that remaining deep-read refusal.

The dedicated approval must explain that a secret was entered on the named website and that recovery will allow this task to resume inspection of that website and the affected browser state. A post-login probe is not proof that the website has retained no copy of a secret. Consent must be explicit about the residual exposure risk; do not describe this as an automatic safety certificate.

Use these restrictions:

- Bind consent to the calling task/session, paired computer, Chrome profile/extension generation, target, exact reviewed origin set, current protection-state generation, operation ID and expiry. A simple site has one origin; cross-origin login uses only the explicitly reviewed trusted route described below. Target URLs and review text must remain redacted where the current guard requires it.
- During recovery diagnostics, protected probes and credential operations, no raw secret, reversible encoding, hash of a secret, review token or page-controlled string may reach model output, logs, telemetry, audit text or fixtures. Expose fixed status codes and bounded non-secret counts only. After a verified consented release, ordinary permitted page inspection may return normal page content under the existing observation/redaction contracts. Do not apply the diagnostics-only ban to every subsequent snapshot.
- Leave `browserSecretObservationProtectionEnabled` unchanged. Retain all unrelated protection marks and the operator's existing sharing setting.
- A receiving frame and all tracked descendants of the approved origin form part of the reviewed scope. If isolation from another protected origin cannot be established, refuse the narrower operation; obtain a new accurately scoped review instead of silently clearing broader state.
- Revalidate credential authorisation separately before any login fill. Recovery approval is neither saved-login access nor approval to submit, pay, declare or send.
- Keep the current popup-only reset protected and available as a legacy operator path. Never expose its sender identity or review token as an agent shortcut.

The chosen post-consent model is the existing explicit operator-release model, implemented through a supported transaction rather than popup choreography. The operator permits ordinary inspection despite the possibility of retained website copies. Existing credential-value redaction and origin permissions remain enforced, but neither DOM cleanup nor a success marker proves that every arbitrary transformation of a website-retained secret can be detected. This spec does not promise that impossible universal sanitisation guarantee. If the operator does not accept that accurately described residual risk, keep the site protected. Explicit consent must never be manufactured by the agent or retroactively inferred from generic manual approval.

For cross-origin login, the reviewed route must enumerate exact permitted origins, the credential-receiving origin/frame, expected same-tab document transitions and the return origin, obtained from an existing validated recipe/credential binding. Agent or page-supplied redirects cannot extend it. Show all reviewed origins in the approval. Planned document navigation on the same physical tab is allowed within that route and operation; an unexpected origin, new tab/target, account, extension generation or unplanned document transition invalidates it and needs a fresh review. Scope any protection release to that reviewed set and its approved lineage. Credential authorisation must independently cover each secret receiver. When no trusted route exists, this is a specific review dependency, not permission to guess a redirect chain.

## 5. Agent-facing contract

Proposed public tool: `browser.recover_secret_observation`. The planner may align the name with established conventions, but the semantics are required.

Inputs: `profileId`, `targetId`, a concise non-secret `reason`, optional `requestId` when executing an existing dedicated approval, and a stable operation ID for retries. An existing saved-login recipe may be referenced by an opaque identifier when finishing sign-in is part of the requested recovery. Do not accept arbitrary script, arbitrary browser-storage deletion, a boolean “trusted” argument, an agent-supplied approval capability, or a general reset-all option.

Fixed outcomes distinguish:

| State | Meaning |
| --- | --- |
| `approval_pending` | Exact recovery consent is outstanding. Nothing reset. |
| `approved` | Consent exists; technical recovery has not yet been verified. |
| `running` | The worker is executing this particular recovery. |
| `recovered` | Scoped durable state and a fresh permitted inspection have both been verified. |
| `stale_review` | Target, profile, protection state or consent changed. New review required. |
| `manual_security_review_required` | The broker cannot safely carry out the requested scope. Explain the specific remaining human decision in Harness. |
| `failed` / `indeterminate` | Exact bounded failure or uncertain dispatch; never claim reset or blindly repeat it. |

Report `loginVerified` separately from protection recovery. Recovery of an observation permission does not prove authentication. Return an opaque recovery receipt and next supported action, not DOM contents collected while the guard is still active.

Search/describe, MCP schemas, RPC routing, direct tools, deferred tool execution and CLI-facing documentation must agree. Ordinary grants cannot invoke or manufacture the internal reset command.

## 6. Transaction and protected login continuation

1. Read only trusted extension/coordinator diagnostics to classify the hold. A healthy relay with protection active is not a transport incident. Never offer extension restart as a substitute.
2. Reuse an outstanding identical request, or request a fresh dedicated security approval bound to the actual protection state. An earlier manual handoff cannot be upgraded retrospectively.
3. After consent, the coordinator issues a one-use, expiring, authenticated capability through the existing paired transport. The extension verifies it independently. A replayed command or forged content-script/native payload must fail.
4. Serialise recovery with observation, inventory, secret fills and protection propagation for that extension profile. Quiesce only the necessary scope; avoid toggling all sharing off or disrupting other sessions. New conflicting work invalidates the reviewed state or waits behind the transaction.
5. If the tab is still at login, complete the explicitly included saved-login transaction inside the existing secure broker. Capture permitted form/submit identifiers before secret entry, or use a previously validated recipe. Use bounded internal probes and fixed outcomes; do not return secret-bearing DOM or permit arbitrary evaluation while protected. A legacy ambiguous login state requires a specific Harness-hosted review, not guessing a submit button. Unexpected challenges, origins or account changes stop this operation.
6. Expected secret writes within this approved transaction must be explicitly bound to it and remain quarantined. Any additional fill by another task invalidates the review. Do not clear protection, refill a password through an unrelated call, then claim the first recovery authorises reading the newly protected page.
7. Persist the narrowly approved protection-state transition before clearing in-memory state. Retain unrelated origin/descendant marks. Storage failure, disconnect, expired consent, mismatched extension generation or an unplanned target/document change must fail closed; planned same-tab transitions within the reviewed login route are not mistaken for those changes.
8. Verify durable state acknowledgement, the permitted observation boundary and, separately, the configured authenticated-session fingerprint. If any verification fails, keep the task held with the actual reason. Do not manufacture login success from a redirect, a stale tab title or a filled-field count.
9. Persist a sanitised operation receipt and resume the original agent at its blocked verification/read. Multiple late messages or retries reuse that receipt. An approved request alone must never emit a recovered notification.

A coordinator/extension restart must reconcile the pending operation using durable IDs and receipts before retrying any reset or credential write. If persistence or worker identity cannot establish what happened, return `indeterminate` and seek a fresh review. Denial, revocation, Stop and task cancellation prevent dispatch and subsequent task continuation.

## 7. What James sees

Use the existing Harness approval surface, with a specific action rather than a generic “manual review complete” control:

> Resume browser access for Irish eTenders on the Windows PC
>
> A saved password was entered and this browser profile is protected. Allow Harness to finish the approved sign-in and restore this task's access to this site and its affected tabs?
>
> Recover access / Keep protected

Show the affected scope and risk accurately before approval, without showing secrets or requesting that James inspect hidden browser storage. The exact wording and scope are derived from trusted state, never from the website. If the risk cannot be explained and consented to accurately in this surface, return a specific security-review dependency rather than promising full automatic recovery.

After approval, Harness performs the work. Show “Recovering access”, then either verified recovery or the actual failed step. No extension-popup hunt, gateway toggle, password copying or repeated generic approval is part of the normal supported flow. Login challenges such as a genuine CAPTCHA or identity-only step remain explicit exceptions.

## 8. Required implementation surfaces

The planner should trace and update the existing owners, not create a parallel subsystem:

- Tool/RPC/schema contracts: `browser-mcp-tools.ts`, `browser-gateway-rpc-server.ts`, `browser-rpc-server-support.ts`, shared browser contracts and their tests.
- Main-process operation and typed approval handling: current gateway service, approval store/operations and secure credential/session broker.
- Extension: `resources/browser-extension/background.js`, protection persistence/lineage handling and command routing; retain `popup.js` legacy operator validation.
- Remote worker forwarding, capability/version negotiation and installed extension packaging. Old extensions must return a specific unsupported-capability result, without attempting a reset.
- Health/target-inspection reporting, existing approval UI and its accessibility, task continuation and audited receipts.
- Relevant runbooks, tool descriptions and built-in prompts. Replace advice to repeat a generic approval when no reset can run.

## 9. Acceptance and verification

The build is not accepted until all these cases are verified:

1. **Incident replay:** start with an expired test portal session; secure-fill succeeds; observation is blocked; generic manual approval remains insufficient. Request the new specific recovery, approve once in Harness, and verify the agent finishes login, regains permitted inspection and resumes the authorised workflow without extension setup.
2. **Existing pending incident:** persisted origin/tab protection from an older extension is diagnosed accurately. Recovery either migrates it under the exact new review or gives a specific version/security dependency. No silent global clearing.
3. **Consent isolation:** no consent, generic read approval, generic manual handoff, permissive mode, another task, wrong computer/profile/origin, forged sender, stale token, replay, expired consent, new frame/descendant or extra credential fill cannot recover access.
4. **Leak prevention:** hostile test pages that copy or reflect a synthetic test-only marker through controls, text, title, URL, frame, opener, console, network, download or storage never disclose it through a pre-consent observation. A login-success marker must not clear protection automatically (automatic release, decision in section 4, checks for the written values themselves). Keep existing adversarial guard tests intact.
5. **Atomicity:** concurrent inventory, navigation, fills and recovery; disconnect before/after storage commit; lost response; crash/restart; failed storage; cancellation and revocation preserve protection or reconcile exactly one confirmed result. No repeated credential write after uncertain dispatch.
6. **Scope:** two independent protected origins/profiles retain their separate marks and sharing preferences. One recovered task does not grant read access to another session or to the local Mac.
7. **Truthful continuation:** approved-but-not-executed, reset-but-not-observable, readable-but-not-authenticated and unsupported-extension states remain distinct. Duplicate approval/continuation notices cannot trigger duplicate business actions.
8. **Remote end to end:** exercise the packaged extension through Browser Gateway on both `windows-pc` and `ct-test-mac` using a controlled fixture and synthetic data. Include cross-origin login and a challenge/refusal. Do not submit a live bid as a test fixture.
9. **Project gates:** normal focused security/approval/session tests, `npm run checks`, `npm run test:quiet`, packaged main/renderer/extension verification and a genuinely fresh `task-completion-gate` PASS. Preserve existing protections and tests; no weakening them to make recovery pass.

For the real RIA task, recovery success is only the beginning of submission verification: re-read live submitted status and current buyer material, confirm exact files and applicable file formats, submit once under the existing instruction, retain the actual receipt and read back the live card. Do not mark `verified_submitted` from this spec or from recovery alone.

## 10. Delivery and remaining work

This specification is the deliverable requested in this turn. The implementation plan, code, tests, packaging and live recovery remain future work. No branch/worktree, deployment, setting change or live security reset is included. Create a linked implementation plan later under the repository's lifecycle; only then rename this to `_spec_planned.md`.

Keep the canonical Markdown here. The self-contained HTML review render lives under `.aio-review/`; it is disposable and must not be committed. Use the repository-local `.claude/skills/doc-review-artifact` skill and its unchanged template runtime. Presenting that review must not require a new approval merely to deliver the requested spec.
