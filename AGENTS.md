# AI Orchestrator Agent Instructions

AI Orchestrator is an Electron 42 + Angular 22 desktop app that coordinates Claude, Antigravity, Codex, and Copilot CLIs. The main process is TypeScript/Node, the renderer is zoneless Angular with signals, persistence uses better-sqlite3, IPC payloads use Zod 4, and tests use Vitest.

## Critical Rules

- Read the entire file and its relevant callers, types, and tests before editing it. Trace the real call path; do not guess.
- Reproduce bugs before fixing them. Verify the real behavior before changing tests.
- Never commit or push unless the user explicitly asks.
- Never modify code on a server. Make changes locally and use the normal deployment pipeline.
- Never put secrets, credentials, tokens, OAuth values, private keys, passwords, or realistic secret-like values in repo files, tests, fixtures, screenshots, logs, or examples. Use environment variables, ignored local files, OS keychain storage, runtime discovery, or obvious placeholders.
- Do not commit unfinished plans or specs, including specs marked `_planned`. After full implementation and verification, rename them with `_completed` before committing. Checks that genuinely need a rebuilt or restarted app, a human, or an external service may be deferred into a `_livetest.md` doc first — see Live-Test Deferral below.
- Never use the Community Tech OpenAI (Codex) account, for tests or any other work here: it has no allowance and James switched it
  off. Never add it back to Harness, switch it on or sign it in anywhere (James, 29 December 2026).
- Preserve unrelated work in a dirty tree. Do not discard, reset, or overwrite user changes.
- A commit on `main` without the "Landed by Plan Queue" line that is newer than a plan is usually a direct decision. If
  the plan text contradicts it, treat the plan text as stale: keep the change, and ask James before undoing it to match
  a plan.

## Plan and Spec Filename States

- Keep one `## Status` block at the top of each active plan, at most about 1,500 characters: done, next, decisions, open issues and pointers to sections; rewrite it in place.
- Never append dated status or as-built sections. Put round evidence in `<stem>_history.md` beside the plan.
- Do not read history unless the Status block points there; other history lives in commit messages and verdicts.
- `*_history.md` is active and must remain uncommitted; `*_history_completed.md` is closed.
- Queue workers write history in the root checkout at the prompt's absolute path, never inside the managed worktree.
- `*_spec.md` means the spec does not yet have an implementation plan.
- When a plan is created from a spec, link the spec to the plan, rename the spec to `*_spec_planned.md`, and verify that both files remain untracked. `_planned` records only that the plan exists; it is not a completion or commit-ready state.
- `*_plan.md` means implementation work is active. Keep it and its linked `*_spec_planned.md` file uncommitted while work continues.
- After every required item is implemented and verified, rewrite the Status block in both documents in place, update the spec's link to the plan's completed filename, rename the plan to `*_plan_completed.md`, and rename the spec from `*_spec_planned.md` to `*_spec_completed.md`.
- Only `_completed` documents may be staged and committed with the completed work, subject to the Live-Test Deferral rules below.
- After closing a plan or live test, run `npm run check:docs-retire`; report a `due` result so James can approve the next archive batch.

## Before Writing Code

Before proposing a feature or starting a research sweep, read docs/decisions/rejected/.

1. Read the relevant implementation, callers, types, adjacent tests, and architecture notes.
2. State what will change, why, what could break, and which checks cover it.
3. For a bug, reproduce it and form a root-cause hypothesis.
4. Implement the smallest complete change and confirm it is wired into the runtime, not merely present on disk.

For architecture and subsystem ownership, read `docs/architecture.md`. Key directories are `src/main/` (Electron), `src/renderer/` (Angular), `src/shared/` (shared types), and `src/preload/` (IPC bridge).

## Canonical Verification Checklist

After code changes, run all applicable targeted tests, then these project gates:

```bash
npm run tighten:records
npm run checks
npm run test:quiet
```

- `npm run tighten:records` is optional: the Plan Queue runs it when a job lands. Run it yourself, in your job's own
  checkout, to see the new counts: it lowers the recorded counts of raw error messages and hover findings when your
  change fixed some, and never raises one. It changes nothing in the shared main folder.
- `npm run checks` runs `npm run typecheck`, `typecheck:spec`, `lint`, `check:ts-max-loc`, `check:ui-hints`,
  `build:main` and `build:renderer` from one snapshot, on the test machine when one is set up and on this Mac
  otherwise, and says where. Every check runs whatever fails, and each still works on its own. Name checks to run only
  those, for example `npm run checks -- "npm run lint"`.
- `npm run typecheck` and `npm run typecheck:spec` use TypeScript 7, installed beside TypeScript 6 as `typescript7`.
  It's about half the processor time and several times quicker. Angular's build and `build:main` stay on TypeScript 6.
  Both packages install a `tsc` command, so a bare `tsc` or `npx tsc` can be either: `npm ci` leaves it as 6, and
  `npm install` can leave it as 7. `npx tsc --noEmit` is right with either. Anything that needs one in particular
  names it by path, as the npm scripts do. `tsconfig.electron.json` still needs node10 resolution, which TypeScript 7
  has removed, so its type check uses `tsconfig.electron.check.json`.
- `npm run build:renderer` is a required gate for the same reason `build:main` is,
  and was added after a broken production build shipped invisibly past all the
  other checks. Neither `tsc --noEmit` invocation compiles Angular templates, so
  a template type error, a bad binding, or an AOT failure is green everywhere
  else and only fails when someone actually builds the UI. This is the LT-012
  class of gap on the renderer side.
- `npm run build:main` is a required gate, not an optional extra. Neither `tsc --noEmit`
  invocation reads `tsconfig.electron.json`, so both can be green while the app cannot be
  rebuilt at all — that is exactly how LT-012 shipped three days of stale `dist/main` code.
  It is also the only gate that runs `scripts/sync-dist.js`, which asserts non-code assets
  (built-in skills, doc-review runtime) actually reach the compiled tree.
- During investigation, prefer `npm run test:quiet -- path/to/file.spec.ts`.
- Reserve the full suite for the final gate. Slow tests use `npm run test:slow`.
- After multi-file changes, the full suite and lint are required; verify imports and exports resolve.
- Never claim completion without current command output or an appropriate real UI/runtime check.
- Report every requested item and its actual status. If incomplete, state what remains.

The quiet test runner, cache, sharding, and slow-tier details live in `docs/testing.md`.

## Development Commands

```bash
npm run dev
npm run build
```

To run the dev app for a live test or any other check, start it with `dev-app.js`, not by hand on this Mac:
`node "$(git rev-parse --path-format=absolute --git-common-dir)/../scripts/remote-checks/dev-app.js" start --port <p> --data /tmp/aio-lt-<name>`,
then drive it at `http://127.0.0.1:<p>` and `stop --port <p>` when done. It picks the first computer that isn't busy
(the test Mac, then the Windows PC, then this Mac, which is exit 75) and keeps waiting while all are, so never judge
load yourself or stop because a computer is busy. A check that needs Codex, Copilot or another AI tool adds
`--needs codex,copilot`: only a computer with each installed takes the copy, and exit 3 means none has them (report that
as a setup gap; it is not exit 75 and not a reason to use this Mac). It proves installation, not sign-in. This overrides
any older instruction to build and launch the dev app from your worktree. Start it here yourself only when `start`
exits 75 or a check needs something only this Mac has, and say why. Details: `docs/plans/livetest-campaign-runbook.md` section 3.
Driving that copy over its debugging port (CDP, puppeteer-core, chrome-devtools) is testing the app, not browser work:
the browser-computer rule does not stop it, on the test Mac or the PC (James, 20 November 2026).

## Documentation Formats

Split docs by audience: **Markdown for machines, HTML for humans.**

- Markdown is canonical for anything an agent reads or that lives in the repo long-term (conventions, runbooks, agent instructions, specs, plans). It is the source of truth. HTML is a disposable render target only.
- Any doc that requires James's review or approval (plans, decision docs, audits, reports) should be presented as a self-contained interactive **review artifact** per the artifact contract, generated into `.aio-review/` (never committed). The `doc-review-artifact` skill produces these.
- Never commit rendered HTML, and never treat an HTML artifact as the source of truth. Apply agreed changes to the Markdown source, then re-render.
- Plain-language decision docs keep the numbered-items convention (it matches how James answers — by number).
- `_completed` conventions and the loop evidence ladder are unchanged by this policy.

## Live-Test Deferral (`_livetest.md`)

A plan may be renamed `_completed` while some checks still await live validation, provided every remaining item genuinely requires a rebuilt or restarted app, human interaction, or an external service. A tool, account or test computer that the plan cannot supply is a reason to defer a check, if everything else in the plan has passed. All code, tests, lint, and other agent-runnable gates must already pass. Anything verifiable with unit or integration tests, the dev app (including renderer store seeding), or the CLI must be verified in-loop, never deferred.

Before renaming the plan:

1. Create `<plan-stem>_livetest.md` beside the plan. For each deferred check record the exact steps (commands or UI actions), the expected observable result, required flags or settings, and why it cannot run now. Add a header noting prerequisites (rebuild, restart, which instance) and a link back to the plan.
2. Move the deferred sections out of the plan, leaving a one-line pointer to the livetest doc. Never add content to the plan after it is `_completed`.
3. Rename the plan `_completed` last — the rename is the loop-completion trigger.
4. In the completion summary, describe the items as deferred live checks recorded in the livetest doc. Do not claim they are verified.

The livetest doc is itself a plan: run it against the rebuilt app (through the Plan Queue, which runs live-check files; start a run on the Plan Queue page) and rename it `_livetest_completed.md` only when every check passes with evidence. Searching for `*_livetest.md` lists all pending live testing.

Every `*_livetest.md` carries a header block pointing at the remediation flow — include it when you create a new one. A **reproduced** defect goes into `docs/plans/livetest-remediation-register.md` as a new `LT-NNN` item (index row plus observed behaviour, root cause, required behaviour, acceptance). Run `node scripts/next-lt-id.mjs --reserve` before filing a new defect. It reserves one durable identifier against the common root register and shared Git ledger, including uncommitted root rows; use that identifier once and never delete reservation files. The old invocation without `--reserve` is read-only inspection, not allocation. Remote independent clones must obtain their reservation from the coordinator checkout, never from a local ledger. See `docs/defect-id-reservations.md`. The register's index row is the defect's status; implementation notes go in the plan or livetest document that fixes it. Closed entries move to the archive with npm run register:archive -- --apply, which live-test jobs run when they finish. Per-check evidence stays in the owning livetest doc. Before running a campaign, read `docs/plans/livetest-campaign-runbook.md`. Agents do not read `livetest-remediation-register-archive-2026.md` unless an index row points there. Never add new work to a closed plan: `docs/plans/2026-07-19-livetest-failure-remediation_plan_completed.md` is history only.

## TypeScript and Angular Conventions

- Prefer `const` when a binding is not reassigned.
- Put generic arguments on constructors: `new Map<string, Entry>()`.
- Omit type annotations that TypeScript can infer from literals.
- Remove unused imports.
- Angular components are standalone and `OnPush`; use `inject()` and signals.

The complete repo-local Angular conventions are in `docs/angular-conventions.md`. Prompt changes must follow `docs/prompt-engineering-house-style.md`. Before changing anything under `src/renderer/` or any text a user can see, read `docs/screen-and-wording-guide.md`; when reviewing a renderer change, apply its section 6.

@docs/angular-conventions.md

## Architecture Patterns

- Main-process singletons: lazy `getInstance()`, a `getXxx()` helper, and `_resetForTesting()`.
- Logging: `const logger = getLogger('MyService');` and `logger.info/warn/error`.
- Main-process dependencies: singleton helpers or constructor injection from the parent.
- Angular dependencies: `inject()`; shared state uses injectable signal stores.
- IPC: handlers in `src/main/ipc/`, preload exposure in `src/preload/preload.ts`, and Zod schemas in `src/shared/validation/ipc-schemas.ts`.
- Singleton tests call `_resetForTesting()` in `beforeEach`.

When adding an `@contracts/schemas/...` or `@contracts/types/...` subpath, update `tsconfig.json`, `tsconfig.electron.json`, `src/main/register-aliases.ts`, and `vitest.config.ts` when tests import it. TypeScript aliases do not rewrite emitted Node imports.

## Integration Checks

Generated files are never merged by hand: run `npm run generate:ipc` (`src/preload/generated/channels.ts`), `npm run generate:aliases` and `npm run generate:architecture` (`docs/generated/architecture-inventory.json`).

For big-change documents:

1. Read the whole plan and check for existing partial implementation.
2. Implement incrementally and run targeted checks after each phase.
3. Confirm imports, exports, singleton initialization in `src/main/index.ts`, event listeners, preload exposure, and IPC registration.
4. Run the canonical verification checklist before marking the document complete.

For the bundled `aio-mcp` CLI, read `docs/AIO_MCP_CLI.md`. Local agents repairing Harness settings must read `docs/llm/AIO_MCP_CLI_REFERENCE.md` and use `$AIO_MCP settings ...`; never print the injected socket, instance ID, or secret/redacted values.

Native dependency and Electron packaging procedures are in `docs/packaging-native-modules.md`. Follow that runbook whenever Electron or a compiled dependency changes.

## Scratch and Archive Directories

- `_scratch/` is disposable investigation output.
- `_archive/` keeps stale reference material.
- Retired docs live in `docs/_archive/`; `docs/_archive/INDEX.md` lists moves. Default text search skips that folder.
- Code comments name plans by date and topic, not `docs/...` paths that completion renames or retirement can break.
- Do not place active source code in either directory; Codemem skips them as children of a workspace.
- The ignore list is `DEFAULT_CODE_INDEX_IGNORES` in `src/main/codemem/code-index-ignores.ts`.
