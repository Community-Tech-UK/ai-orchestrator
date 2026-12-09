## Snapshot of capability-f5914758-e65a-46fc-a113-28de6bcb73af_history.md

# History: capability repair f5914758 (plan-execute-ab dependency isolation)

Round 1 (2026-12-09), worker.

## Reproduction
- `assertNoAncestorDependencies` on `<worktree>/_scratch/iso-repro/ws` threw "export has ancestor node_modules: <worktree>/node_modules". Every in-worktree workRoot is rejected, as the evidence said.
- Node 24.22.1 permission model: plain `node` stat of ancestor node_modules = readable, `require.resolve('typescript')` resolves the root checkout copy. With `NODE_OPTIONS="--permission --allow-fs-read=<ws> --allow-fs-write=<ws>"` every ancestor stat and the resolve returned `ERR_ACCESS_DENIED`. Nested child Node processes inherited it (needs `--allow-child-process`).
- Limit found: a child started with `env: {}` is unrestricted (probe printed `RESOLVED typescript`). Recorded in every proof as `limits`.

## Compatibility findings (scratch workspace with real vitest 5.1.2)
1. Native binding load needs `--allow-addons`; vitest workers need `--allow-worker`.
2. Vite `searchForWorkspaceRoot` runs `existsSync` on `pnpm-workspace.yaml`/`lerna.json` in every ancestor; a denied stat throws. Granting only those two names per ancestor fixes it.
3. Granting ancestor `package.json` was worse: Vite found the worktree's `workspaces` package.json, took it as workspace root and put its cache in the ancestor `node_modules/.vitest-cache`. Not granted.
4. Vitest API token at `~/Library/Application Support/vitest` fails to write; hidden tests get HOME inside the workspace. The agent keeps HOME (its login lives there).
5. After 1-4 `npx vitest run` passed 2/2 under isolation, including a test that reading `../..` is denied.
6. `claude --version` (native binary) runs under the flags. `codex --version` fails: its Node launcher stats `<nvm>/versions/node/node_modules/.modules.yaml`; solved by config `readPaths`, not built in.

## Checks
- `npx vitest run --config benchmarks/plan-execute-ab/vitest.config.ts benchmarks/plan-execute-ab` (from repo root; specs use cwd as repo root): 25 files, 337 tests passed (was 84 passed in the 5 related files before; 16 new: isolation.spec.ts 14, runner.spec.ts 2).
- `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer): exit 0, ran on the Windows PC.
- Not tested here: a full Claude or Codex agent turn under isolation (needs a signed-in provider and spend), the sixteen cells, the Windows PC / test Mac runtime probe (independent checker).
- Cleanup: removed `_scratch/iso-repro` (installed vitest), `/tmp` helper files and scratch logs. Test fixtures remove themselves.

## Verifier round 1 fix
- Finding: `installedPackageName` skipped every `@scope` entry, so an ancestor holding only scoped packages got no resolution probe and the proof passed without testing resolution.
- Fix (`benchmarks/plan-execute-ab/isolation.ts`): descend into scope directories and probe `@scope/name`. New test (`isolation.spec.ts`) builds a temp ancestor with only `@scope/only-package`: proof records `{package:'@scope/only-package', code:'ERR_ACCESS_DENIED'}`; exposing that ancestor via `readPaths` fails the proof naming the package.
- Checks: benchmark vitest run 25 files, 338 tests passed; `npm run checks` exit 0 (all 7).
