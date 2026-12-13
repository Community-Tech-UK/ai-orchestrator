# Agents sign AIO connectors in again, and add new ones

Brief: [agent-connector-sign-in-and-add_prompt.md](/Users/suas/work/orchestrat0r/ai-orchestrator/prompts/agent-connector-sign-in-and-add_prompt.md)

## Status

- **Done:** every checklist item is built and verified. Five fresh-eyes reviews: the first four failed and every
  finding was fixed (callback code kept out of audit rows; consent enforced, decision 9; one shared service; approvals
  redeemed with their own grant; `connector_call` gets the session and automation checks; failed sign-ins and adds
  audited; the consent hold covers the session's other tabs on the sign-in websites). The fifth returned PASS; a
  follow-up for its one security note (inspect failure on a managed page) also passed review.
- **Gates:** typecheck, typecheck:spec, lint, check:ui-hints, build:main, build:renderer pass. check:ts-max-loc fails
  only on two files another session is editing. Full suite on the test Mac: 57,938 tests, 4 failed; one was this
  work's (the Linear reachability guard's allow-list, now updated and passing), three are in files this work does not
  touch (two remote-check script specs, one Codex Linear-servers spec).
- **Deferred:** the live checks in the `_livetest.md` beside this plan (rebuilt installed Harness, browser computers).
- **Open:** whether Chrome reports a failed `127.0.0.1` load's address through the extension on both browser computers
  is only confirmed by live-test step 2.

## Decisions

1. **OAuth callback: the gateway picks up the redirect.** The sign-in tab is opened on a browser computer through the
   Browser Gateway. Harness polls that tab's address from the extension's own record of it (`BrowserExtensionTabStore`,
   the same route the Claude one-year-token approver reads its code from). When the address is the waiting loopback
   callback (same origin and path), Harness replays it to the loopback listener on this Mac with a local HTTP GET. The
   loopback's own checks therefore decide everything, unchanged: a wrong or replayed `state` gets a 400, does not
   consume the waiting flow, and Harness keeps watching. Rejected: a callback address the browser computers can reach
   (providers register a fixed redirect; exposing a listener on the remote-node channel widens what is reachable for no
   gain), and device-code sign-in (MCP authorization servers do not offer it).
2. **The agent drives the tab.** `connector_sign_in` opens the tab and returns where it is; the agent completes login
   with the gateway's existing tools (`fill_credential` for saved logins, approvals for consent and two-factor). No
   provider-specific button heuristics in Harness.
3. **Never this Mac.** The computer is chosen by the gateway's own balancer (`routeBrowserGatewayRequest`), so a session
   keeps to one browser computer and a computer already showing the provider's site is preferred. Any answer that is
   not a connected remote computer is refused as "needs James: no browser computer is available". James's own sign-in
   from the Connectors page still opens his Mac browser.
4. **The code never reaches the agent.** The tab is closed as soon as the callback is delivered, and every Browser
   Gateway result has the query of a loopback `/callback` address replaced before it is returned to a session.
5. **One path.** Agent sign-in calls `ConnectorAuthService.signIn` with a different browser opener; adding calls the
   same `orchestratorUpsert` the page uses and broadcasts the same state event.
6. **Adding needs James's own message**, through the same `InputTurnRegistry.checkPersonTurn` check as Land anyway, with
   the refusal wording shared. Plan Queue sessions are refused first.
7. **API keys come from the vault by reference.** `savedLogin` names a Bitwarden item that James has approved for the
   connector's website (`browser.request_credential_access`); Harness reads its password with the vault's jailed,
   origin-bound read and stores it straight into the connector's encrypted sign-in. The key is never in tool input,
   output or logs.
8. **Use without a restart.** A re-signed connector works on the next call (the forwarder asks for the token on every
   request). A connector added in the session, or one that was signed out when the session started (so its own tools
   never loaded), is used through `connector_call`, which calls one of its tools from Harness with the same checks as
   the session's own connector process (`ConnectorCallGuard`: session still current, automation change mark first).
9. **Consent needs James, enforced.** While Harness holds a sign-in (`BrowserSignInTabs`), every guarded action on the
   sign-in tab (click, key press, typing, form fill, evaluate), and every guarded action by the session that started it
   on any website that tab has shown, in any tab, is classed as a credential hard stop with its own reason, whatever
   grants the session holds. No standing or forever grant covers it, auto-approval never applies to the credential
   class, and a standing credential grant is not reused because the reason differs. James approves each action and
   the agent retries it with the approval's request id, once, using that approval's own grant. Secure credential fill keeps its own authorization.
   Unattended runs are told to cancel with `needsJames` rather than wait; any approval they raised simply expires.
10. **Saved keys use the vault's own check only.** `getSecretForFill` enforces the AIO-Agent folder and the website
   binding, which only James's approval creates; the separate standing-authorization store that `fill_credential`
   also checks is not consulted, because the key goes to the same website the binding names, never into a page.

## Tools (orchestrator server)

`connector_status`, `connector_sign_in`, `connector_sign_in_status`, `connector_sign_in_cancel`, `connector_add`,
`connector_call`.

## Checklist

- [x] Shared person-turn refusal wording; Land anyway uses it.
- [x] `ConnectorAuthService.signIn` takes an opener, signal and time limit; distinct timed-out / cancelled outcomes;
      sign-in-required error names `connector_sign_in`; notice resolved on sign-in.
- [x] Gateway: fresh-tab open for internal callers; loopback callback query scrubbed from all gateway results and audit
      rows; every action on a sign-in tab needs a fresh approval.
- [x] Remote browser opener (computer choice, tab open, callback watch and delivery, tab close).
- [x] Sign-in operations (states, owner, one at a time, time limit, cancel, audit, needs-James reasons).
- [x] Tools, forwarder, RPC cases, grants (`ConnectorAccessRegistry.add/list`), Linear-run exclusion.
- [x] Budgets: tool schema bytes and prompt surface.
- [x] Unit and integration tests; live-test doc.
- [x] Canonical gates; fresh-eyes gate.
