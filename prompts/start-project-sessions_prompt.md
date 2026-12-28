# Let an agent start ordinary Harness sessions in project folders

Implement and verify this feature in AI Orchestrator (Harness). James wants to say “Start sessions in those folders for me with a prompt you generate” and carry on in any of those chats later. A typical request covers four plans in three folders. When two plans change the same website, give one chat both plans in order. The agent chooses the grouping and writes each prompt. Harness starts one chat per call.

Read the project instructions, `docs/decisions/rejected/`, `docs/architecture.md` and `docs/prompt-engineering-house-style.md`. Check the current implementation and pending work first. If a suitable operation has landed, complete its wiring or discovery and prove it works. Keep the current checkout and other people's work. No commit, push, release, real customer work or real project launches during testing.

## What James should get

1. From a normal Harness conversation, the agent can discover and call a tool such as `start_project_session` with an existing local project folder, a short title, its own opening prompt and a request ID. Use the normal project defaults for provider, model and account. This example uses a fictional project.

   ```json
   {"workingDirectory":"/tmp/example/site","title":"Website offers","prompt":"Read both plans in docs. Report which files they share. Make no changes.","requestId":"site-review-1"}
   ```

2. Open a visible top-level chat under that folder. Keep focus and unsent text in James's current chat. Use the target's instructions and existing checkout. Deliver the prompt once, including line breaks, and show who supplied it. Copy no conversation, credentials, grants or files from the requesting chat. Never create a branch, worktree, scheduled job or Plan Queue run for this.
3. Return the actual session reference, title, resolved folder and startup outcome. Give the caller a way to point James straight to the chat using Harness's existing navigation. Report success once the provider accepts the opening prompt. An empty chat card is insufficient. Distinguish a pending start, a failure and a started turn. Let the caller report partial success across folders and retry only missing starts.
4. The new chat stays open after its first reply and after the requesting chat closes. James can type a follow-up, close it and recover it from normal history. Preserve ordinary session limits and controls. Starting a chat gives the requester no extra right to read, message or close it.

## Where to look

Recheck these paths against the current checkout. Line numbers refer to the 24 December 2026 version.

- `src/main/instance/instance-manager.ts:2332-2360` passes the folder to a child and sets its parent. `src/main/instance/instance-communication.ts:1616-1665` and `src/main/instance/instance-child-completion-handler.ts:363-418` handle completion and cleanup. Preserve this behaviour for `spawn_child`.
- Trace normal creation from `src/main/ipc/handlers/instance-handlers.ts:160-192` and `src/main/ipc/handlers/instance-create-with-message.ts:62-97` through `InstanceManager.createInstance` to `src/main/instance/lifecycle/initial-prompt-dispatch.ts`. Reuse the shared creation path. Check title generation, project grouping, history, restore and how first input is labelled in `src/shared/types/input-provenance.types.ts`.
- Follow a tool through `src/main/mcp/orchestrator-tools-mcp-forwarder.ts`, tool discovery, `src/main/mcp/orchestrator-tools-rpc-server.ts` and `src/main/app/orchestrator-tools-step.ts`. The remote launcher at lines 409-453 illustrates startup and capacity checks. Keep this launch local and visible with normal permissions. Update the agent-facing guidance and relevant tool reference. Avoid a second launch mechanism.

## Limits and retries

- Use the existing checks for work requested by a person, caller permissions, folder access, Pause, capacity and spending. See `src/main/instance/input-turn-registry.ts` and `src/main/mcp/connector-agent-service.ts`. A generated prompt must never count as James typing, granting access, approving work or asking for more launches. Keep restricted sessions restricted, including Linear workers, limited-tool sessions and phone members. Refuse when a restriction cannot be preserved.
- Validate the exact folder before creating or trusting it. Resolve links and relative path tricks. Reject missing, inaccessible or disallowed destinations and blank prompts. Never silently use the caller's folder. Do not log prompt bodies.
- Tie retries to the requester and a stable request ID. Review `src/main/ipc/handlers/instance-create-idempotency.ts`. Concurrent duplicates and retries after lost replies must return the same chat without resending. Reject reuse with changed inputs. Make a genuine failed start recoverable. Preserve successfully started siblings. Do not confuse an uncertain delivery with a definite failure.

## How to prove it

Add failing tests first. Cover tool discovery and dispatch, target folder and instructions, one multiline prompt, honest authorship, refusal cases, simultaneous retries, delayed acknowledgement, provider failure and recovery. Check ordinary child cleanup still works.

Run `rtk npm run checks` and `rtk npm run test:quiet`. In a disposable test app using the repository's remote dev-app procedure, create three temporary projects with distinct markers. Give one project two fictional plans and the other two one each. Have an agent in a fourth folder launch the three chats through the actual tool in response to an explicit request. Each chat should report its own marker and plan names. Repeat one request and try an invalid folder. Verify exactly three visible chats, one opening turn apiece, the original draft intact, no parent transcript and no misdirected prompt.

Close the requester and send a follow-up to a launched chat. Close that chat, reopen it from history and confirm both turns remain. Use no real sales folders and clean up only the test resources.

Obtain fresh independent review under the normal coding rules. Return a short explanation for James, one working example, evidence for the observed behaviour and any checks still outstanding. Distinguish the tested build from the installed app.
