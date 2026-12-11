# Agent vocabulary

Generated from `src/shared/glossary/glossary.ts` by `npm run glossary:agents`. Do not edit by hand.

Say what words mean, use these names, and never the avoid words.

## Product

- **Harness** — The app that coordinates your AI sessions. Never: "AIO", "AI Orchestrator", "Orchestrator".

## Session

- **session** — One conversation with one AI agent. Never: "instance", "thread".
- **compact** — Replaces older conversation text with a summary so it fits in the model’s memory.
- **Send now** — A message sent while the agent is working, ahead of other queued messages, to change what it does next.
- **Side chat** — A separate conversation beside the main session, so you can ask something without interrupting it.
- **Helper agent** — A session another session started to do part of the work.

## Status

- **Job** — One piece of queue work: a whole plan, or one step of a big plan.
- **Asleep** — Harness paused this session to save memory. Send a message to wake it.
- **Working** — The agent is working on your request.
- **Restarting** — The session is restarting or waking up, and keeps its history.
- **Needs your OK** — The agent needs permission to take an action.
- **Needs your answer** — The agent has asked you a question.
- **Needs your sign-off** — The loop is waiting for you to accept its work.
- **Stopping** — The current work is stopping.
- **Ready** — Waiting for your next message.
- **Problem** — The session hit an error, or lost contact with its computer.
- **Stopped** — The session was stopped, replaced or closed.
- **Thinking** — The agent has been thinking for a while before its next step.

## Flagged

- **Worker** — A worker is either a computer that runs agents, or one queue agent doing one job. Flag: Two meanings share this word: a worker computer, and a worker agent on the plan queue. The surrounding words say which.

## Tools

- **Reviewer** — The agent that checks a queue job before it lands. It works on a different provider where it can.
- **Auto-approve** — The agent can run tools without asking you first. Risky outside a safe folder.
- **Output compression** — Rust Token Killer (RTK) shortens command output before the agent reads it, so fewer tokens are used.
- **Learning database** — A store of context and patterns agents can look up later, using a Recursive Language Model (RLM).
- **Code index** — Harness’s searchable index of your code helps agents find definitions and uses without reading whole files.
- **Tool servers** — Model Context Protocol (MCP) programs give agents extra abilities, such as searching a service or reading a database.
- **Connectors** — A tool server and its sign-in, saved once in Harness for your selected local AI sessions.
- **Code intelligence** — Language Server Protocol (LSP) connects a language’s helper to find definitions, references and code errors.
- **ACP** — Agent Client Protocol (ACP) is a standard way for Harness to talk to some agent tools.
- **Worktree** — A separate working copy of your project, so an agent’s changes do not touch your current working folder.
- **Storage & buffers** — Settings for stored output and buffers.
- **Discord & WhatsApp** — Settings for phone chat connections.

## Models

- **Fast mode** — Quicker replies using a provider’s faster service option. Availability and any extra cost depend on the model.
- **Helper model** — A small or local model for titles, summaries and checks.
- **Context window** — How much text the model can hold in mind at once. Older conversation text may be shortened when it fills up.
- **Ask several models** — Sends one question to several artificial intelligence models at once and shows their answers side by side.
- **Second opinion** — Another model checks a finished turn that changed files and reports concerns.

## Loop

- **Fresh start** — In a loop, starts a new conversation with a short summary when the old one gets full, where the provider supports it.
- **Same session** — The loop keeps one conversation going between rounds where the provider supports it.
- **New session each round** — Each loop round starts a new conversation and reloads its progress from files.
- **Finish by checks** — The loop checks evidence of completion, including your check command and any required plan rename.
- **Finish by reviews** — The loop finishes after clean self-reviews in a row, passing configured checks and any enabled independent review.
- **Back-and-forth review** — A second model checks each completion claim. The loop finishes when the review agrees, or stops when a safety limit is reached.
- **Independent review** — A reviewer that did not do the work checks it before the loop may finish.
- **Final tidy-up round** — A final turn to write hand-off notes after a round or time limit, when enabled and supported by the provider.
- **Retry with a new approach** — The loop saw no progress and asked the agent to change approach. The number of attempts is limited.
- **Set aside** — Work the loop could not finish is kept with a reason for setting it aside.
- **round** — One pass of a loop.

## Cost

- **Tokens** — The small pieces of text a model reads and writes. Usage limits and costs are counted in them.
- **Cache read and write** — Some providers charge less to reuse recently seen text. Adding new text to that cache can have a separate charge.
