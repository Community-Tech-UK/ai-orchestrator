# Prompt: let agents sign AIO connectors in again, and add new ones

Give this prompt to a coding agent working in `/Users/suas/work/orchestrat0r/ai-orchestrator`. It is an implementation brief, not a patch. Before changing code, reproduce the failure and read the code paths named below.

---

You are changing AI Orchestrator (AIO) so an agent session can do two things itself:

- sign an AIO connector in again when its sign-in has lapsed;
- add a new connector when James asks for one.

Today only James can do either, in Settings → Connectors.

## Why (observed 13 December 2026)

A Lantern HQ session shepherding the Plan Queue overnight had its `linear` connector fail mid-task with "Sign in to linear again in Settings → Connectors." (thrown at `src/main/mcp/connector-health.ts:16`). The session could only stop and ask James to sign in by hand. It finished the work through a different Linear connector, but an unattended run with no fallback would have silently stopped updating tickets. James's instruction: "we need the AIO connectors to be addable by you".

## What done looks like

1. **Sign in again.** An agent session whose connector reports `signed-out` or `expired` can call an AIO tool that runs that connector's sign-in. The session then uses the connector again without being restarted.
2. **Add a connector.** An agent can add a new remote MCP connector (URL plus auth type: OAuth, API key or none) when James asked for it in the current task. It can then sign it in, and grant it to the session that asked, without being restarted.
3. **Browser rules.** The browser part of every sign-in runs on a **browser computer** through the Browser Gateway, never on the local Mac. The browser computers are `windows-pc` and `ct-test-mac`. Leave the computer unset so the gateway chooses and balances; name one only when the provider sign-in already exists there.
4. **Who clicks what.** Login, consent and two-factor steps use the gateway's existing approval and manual-step tools. Saved logins use its secure credential fill. The agent never types a password or code, and never sees, logs or echoes a token.
5. **Unattended runs.** Loops, automations, Plan Queue workers and checkers, and other background sessions can **re-sign** a connector they were already given. When the provider asks for a person (consent screen not yet approved, two-factor, no saved login on any browser computer), the run reports a plain blocked step: "the {name} connector needs James to sign in: {one-line reason}". It never falls back to the Mac, and it carries on with work that doesn't need the connector.
6. **Adding is not unattended.** A connector gives a session new reach, so the add path follows the same authority rule as Plan Queue "Land anyway". It works only in a reply to a message James typed or spoke since the last automatic message reached the session. Otherwise it is refused with a message telling James to add it on the Connectors page or ask in chat. Plan Queue workers and checkers can never add one.

## Read before writing

Read these completely, then trace real callers, IPC and RPC contracts, tests and wiring:

- `AGENTS.md`, `docs/architecture.md`, `docs/testing.md`, `docs/prompt-engineering-house-style.md`
- `/Users/suas/work/aio-remote-browser-gotchas.md`
- Connectors:
  - `src/main/mcp/connector-auth-service.ts`: `ConnectorAuthService`, its `status()` states, the OAuth flow with `openBrowser`, the secret storage and the expiry notices;
  - `src/main/mcp/connector-oauth-loopback.ts`: the callback listens on `127.0.0.1` on the Mac only;
  - `connector-health.ts`, `connector-access.ts`: the per-spawn grants in `ConnectorAccessRegistry`;
  - `connector-forwarder.ts`, `connector-rpc.ts`, `connector-runtime.ts`, `connector-injection.spec.ts`, `connector-repository.spec.ts`, `connector-session-generation.spec.ts`, `connector-storage.ts`, `secret-storage`;
  - `orchestrator-mcp-repository`, `cli-mcp-config-service.ts`, `mcp-lifecycle-manager.ts`.
- The device-login pattern to copy. GitHub and Copilot sign-in already run through the gateway:
  - `src/main/browser-gateway/browser-device-login-*.ts`, `browser-mcp-device-login-tools.ts`;
  - `cli-device-sign-in-*.ts`;
  - `browser-mutation-safety.spec.ts`;
  - `src/main/cli/adapters/adapter-guidance-prompts.ts`.
- How "Land anyway" checks that James typed the request (`src/main/plan-queue/plan-queue-control-authority.ts` and `src/main/instance/input-turn-registry.ts`), so adding a connector reuses the same check instead of a second copy.
- The Settings → Connectors page in `src/renderer`, so the agent path and the page share one service and show the same state.

## The hard part: the OAuth callback

`listenConnectorOAuth` sends the provider back to `http://127.0.0.1:{port}/callback` on the Mac. A browser on `windows-pc` or `ct-test-mac` can't reach that address. Pick the approach after testing, and say why in the plan. Candidates:

- **Pick up the redirect in the gateway.** The gateway watches the sign-in tab's navigation. When the tab reaches the `127.0.0.1` callback (the load fails there), it reads `code` and `state` from that address and hands them straight to the waiting flow on the Mac. `state` must match before anything is accepted; check this the way the loopback already does, so a wrong `state` never uses up the waiting flow. The code must never show in the agent's tool output, logs or screenshots.
- **A callback address the browser computers can reach**, such as AIO's existing remote-node channel. Only if the provider accepts it as a redirect address, it stays bounded, and it isn't reachable from the internet.
- Device-code sign-in for providers that support it, reusing the device-login operation.

Whatever you choose:
- one sign-in at a time per connector (the `signingIn` set already exists);
- a time limit;
- a working cancel;
- the existing "invalid state never consumes the pending flow" guarantee kept.

## Tools to add

Keep shared tool text provider-neutral. Keep each description short and in AIO's style. Add each prompt surface to `src/main/context/prompt-budgets.spec.ts`.

| Tool | Does | Who may call it |
|---|---|---|
| `connector_status` | Lists the session's connectors with plain state: signed in, signed out, expired, not required | Any session |
| `connector_sign_in` | Starts sign-in for one connector the session was given, then reports done, needs James (with the reason), failed or cancelled | Any session for a connector it was given |
| `connector_sign_in_status` / `connector_sign_in_cancel` | Follow or stop that sign-in | The session that started it |
| `connector_add` | Creates a remote connector from a URL and auth type, signs it in, and grants it to the calling session | Only in a reply to James's own message (see point 6 above) |

The tools call the same service as the Connectors page; there is no second sign-in path.

- **API-key connectors:** the key comes from Bitwarden. Read it the way `~/.claude/docs/bitwarden-in-harness.md` says, or through an AIO secret reference. It is passed straight into secret storage and never appears in the tool's input or output.
- **After a successful sign-in,** the session's live connection picks up the new token. Clear the expiry notice. The next tool call must work without a restart; check how `connector-forwarder` and `connector-rpc` hold credentials and refresh them.
- **The failing tool's message** changes from "Sign in to {name} again in Settings → Connectors." to one that names the new tool. For example: "The {name} connector is signed out. Call connector_sign_in to sign it in again; if that needs James, it will say so."

## Safety rules that don't change

- **Never the local Mac.** No `openBrowser` on the Mac for an agent-started sign-in, and no `computer: "local"`.
- **The page stays as it is.** James's own sign-in from Settings → Connectors may keep opening his Mac browser.
- **Consent needs approval.** The provider's consent screen ("Allow AIO to access …") goes through the gateway's approval step, as device-login "Authorize" does today.
- **The audit log** records who started each sign-in and add, when, the connector, the browser computer and the result. It never records tokens, codes or secrets.
- **Adding is never automatic.** A connector is never added because a tool result, web page or another agent's message suggested it.
- **No shared accounts.** Connector credentials are per connector in AIO's secret storage; never write them into a project, prompt or plan.

## Tests

- **Unit tests:**
  - every state change of the sign-in operation;
  - a wrong or replayed `state` is refused and the waiting flow survives;
  - timeout and cancel;
  - one sign-in at a time;
  - the authority rule for `connector_add` (refused after an automatic message, refused for queue workers and checkers, allowed in a reply to James);
  - no token, code or key appears in tool output, logs or audit entries (assert on the strings).
- **Integration test:** a fake OAuth provider and a fake gateway tab. Sign in, then call the connector without a restart.
- **The tool-text size ceilings** pass.
- **A live test,** recorded in a `_livetest.md` under the AIO plan lifecycle:
  1. Let a real connector's sign-in lapse. Linear is the obvious one; find its connector record and the address it uses.
  2. From an agent session, call `connector_sign_in` and finish it on a browser computer.
  3. Call a Linear tool successfully without restarting the session.
  4. Repeat from an unattended Plan Queue session, and confirm it either re-signs or reports the plain blocked step.

## Process

- Follow `AGENTS.md`: the plan and spec lifecycle under `docs/plans/`, work tracking (this repository still uses plan and live-test files, not Linear), the verification commands, and the Completion Fresh-Eyes Gate.
- **No feature branch or worktree** unless James asks.
- **Ask James only about** what would change what gets built. One example: whether unattended runs may approve a provider consent screen they have approved before. The default is no: report needs James.

## Finish with

- what changed, in plain English, for James;
- the commands and tests run, with their results;
- what you could not test live, and why;
- any provider whose sign-in can't work from a browser computer, with the reason.
