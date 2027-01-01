# Provider and account policy

Source: October 10 and October 20 research lists (`claude_oct-todo.md`, “Previously rejected” and “Considered and rejected”; `claude_oct-2-todo.md`, AppendixC). These are recorded stances, not new measurements. Reopening needs the condition below, not another unscoped sweep.

## Shared rate-limit pacing/admission gate

- Stance: Rejected for now.
- Reason: Only six provider-limit events in 30 days were observed and no herd was measured.
- Reopen when: Repeated measured herd behavior remains after account-specific holds work.

## Strip James’s plugins and servers from machine-started Claude and Codex

- Stance: Rejected.
- Reason: Decision 2 on 10 October declined this change.
- Reopen when: James explicitly changes that decision.
- Exception (Decision 4, 8 November 2026; built 5 December 2026): a session that works on a Linear ticket (every
  session of a Plan Queue run of Linear tickets, from the page or spare time, and every session one of those starts)
  gets no Linear tools by any route. Linear signs every call in as James, and moving a ticket to a team's ready status
  approves it for Harness to build, so such a session could approve or change tickets as him. Its Claude sessions deny
  every Linear server, Claude in Chrome included; its Codex sessions run with Codex's app connectors switched off
  (switching off only the Linear app does not remove its tools) and without Linear servers; Harness's own Linear
  connectors, the Browser Gateway and desktop control are left out; it runs only on this Mac; and no other provider may
  work on a Linear ticket. It cannot hand work to a session that keeps Linear: it may not write scheduled jobs, start
  a session on another computer, or message a session that has Linear's tools. `scripts/probe-linear-tools.ts` proves
  the tool removal with the installed CLIs.
- Exception (29 December 2026): Harness denies the Linear connector attached to the Claude account on every Claude
  launch. A shared Claude login could otherwise post as another person. Ordinary sessions can use the Linear
  connector in Harness Settings. If it is missing or signed out, Claude's account connector stays blocked.
- Other sessions keep their configured Harness connectors and other plugins and servers: James's chats, automations (several use
  Linear on purpose, for example the BinsOut checks that comment on COM tickets), Plan Queue runs of plan and
  live-test files that no Linear ticket session started, loops, and their children. The exposure that leaves (an agent in one of those moving a ticket to a
  ready status) is accepted; agents are told never to do it in `~/.claude/docs/linear-ticket-writing.md`.

## Claude mcp_toggle as a session-only control

- Stance: Rejected.
- Reason: It persists per folder, so it cannot implement a this-session-only switch.
- Reopen when: A supported session-scoped API becomes available.

## Claude idle compaction inside Harness

- Stance: Rejected as currently available.
- Reason: It is terminal-only and server-gated.
- Reopen when: The installed CLI exposes a supported non-terminal contract and tests verify it.

## Codex thread/sample side questions

- Stance: Rejected for now.
- Reason: The installed CLI lacks the surface and Harness has no tool-less check-in need for it.
- Reopen when: A supported installed CLI contract and concrete tool-less check-in need exist.

## Claude’s “refuse instead of asking” setting for Plan Queue workers

- Stance: Rejected.
- Reason: Workers already run with permissions skipped (`yoloMode: true` at `src/main/plan-queue/plan-queue-item-flow.ts:331`), so nothing reaches the setting. (December 2026 list.)
- Reopen when: Plan Queue workers start with permission prompts on.

## Treating Claude’s keep-alive lines as a stall risk

- Stance: Rejected.
- Reason: Both idle timers reset on any output, before it is parsed (`src/main/cli/adapters/base-cli-adapter.ts:722-732`). (December 2026 list.)
- Reopen when: A stall is shown in which keep-alive lines were the only output.

## An automatic fallback to a reviewer from the worker’s own provider

- Stance: Rejected.
- Reason: One afternoon (12 November 2026), ten jobs, cause not found. (December 2026 list.)
- Reopen when: The problem repeats with a known cause.
