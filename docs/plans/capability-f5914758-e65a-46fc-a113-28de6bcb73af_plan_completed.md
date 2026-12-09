# Capability repair f5914758-e65a-46fc-a113-28de6bcb73af

## Status

On main: yes (this landing commit)
Implemented and checked in the worktree; waiting for the independent checker's runtime probe (last item). Opt-in `isolation` block in the runner config; default guard unchanged. Done: reproduction, design, code, 17 new tests, 338 benchmark tests, `npm run checks` all green. Decisions: only `pnpm-workspace.yaml`/`lerna.json` are readable in ancestors (allowing ancestor `package.json` made Vite pick the ancestor as workspace root); hidden tests get a workspace-owned HOME, the agent keeps its own. Verifier round 1 fixed: the resolution probe now descends into `@scope` directories, so an ancestor with only scoped packages is probed too. Open: a full agent turn under isolation is deferred to the livetest file; Codex arms need `readPaths` (README). Evidence: round file `capability-f5914758-e65a-46fc-a113-28de6bcb73af_plan_history_2f2943a24bd4e691ce9a51357e083efc4b54234d3f83d51a170c5a621de69011_completed.md`. The sixteen cells are rerun by the coordinator, not here.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "plan-ex-ab-worktree-dependency-isolation",
  "check": "Re-run the sixteen cut-off cells with a workRoot inside the worktree and proved dependency isolation",
  "requiredAction": "Provide a way to run agent cells and hidden tests inside the worktree while proving ancestor node_modules cannot resolve, or have James restore the OS-temporary-export allowance for night runs",
  "platform": "macos",
  "provider": "plan-execute-ab",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Read scoring-setup.ts guard and prior probes",
      "observedAt": 1796628533000,
      "result": "Guard rejects any export with an installed ancestor node_modules; every path inside the worktree has the worktree and root node_modules as ancestors, so an in-worktree workRoot can never pass."
    },
    {
      "operation": "Read-only probe in a throwaway _scratch folder: plain node vs node --permission --allow-fs-read=\u003cfolder> resolving typescript",
      "observedAt": 1796628533000,
      "result": "Plain node resolved the root checkout's typescript; the permission run returned ERR_ACCESS_DENIED. Folder removed afterwards."
    }
  ],
  "alternative": "James restores the older OS-temporary-export allowance for night runs of these cells; rounds 12 and 13 used it but stay diagnostic only because it is superseded.",
  "expectedResult": "A proof recorded with each run that ancestor dependencies are unreadable from the workspace, and sixteen qualifying cell rows in an in-worktree workRoot.",
  "implementation": "Add an optional isolation mode to the plan-execute-ab runner/scorer that launches hidden-test and agent child processes with Node's --permission model (--allow-fs-read/--allow-fs-write limited to the cell workspace and the required tool paths, --allow-child-process as needed), records a resolution probe (ancestor package lookup must fail with ERR_ACCESS_DENIED) in each run row, and accepts that proof in place of the ancestor node_modules rejection only when the probe passes. Keep the existing guard unchanged for the default route. Test with scorer/scoring-setup specs plus one fixture workspace under _scratch. Needs the agent CLI and vitest to be verified under the permission model before relying on it."
}
</capability_evidence>

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

### Concrete design (refined from the proposal)

- `benchmarks/plan-execute-ab/isolation.ts` (new): `parseIsolationSettings`, `isolationFlags`, `isolatedEnvironment`, `proveIsolation`, `proofCovers`. `NODE_OPTIONS` carries `--permission`, read/write limited to the cell workspace (+ Node prefix, + configured paths), `--allow-child-process/addons/worker`.
- `scoring-setup.ts`: `assertNoAncestorDependencies(dir, proof?)` accepts only a passed proof for that exact workspace and Node version; `scoringEnvironment(..., proof?, redirectHome)`; `DependencyReceipt.isolation` (in-memory proof is the only authority, never the file receipt). `scorer.ts` builds the hidden-test environment from the receipt's proof.
- `runner.ts`/`config.ts`/`types.ts`: optional `isolation` config; proof taken per cell before the agent starts, written to `scoring/<cell>/isolation.json` and `RunRecord.isolation`; a failed proof stops the cell.
- Acceptance: probe shows `ERR_ACCESS_DENIED` for every ancestor `node_modules` and an ancestor package; failed proof, other workspace, other Node and a planted file receipt are refused; sibling cell read/write denied; default guard unchanged.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Re-run the sixteen cut-off cells with a workRoot inside the worktree and proved dependency isolation",
  "expectedResult": "A proof recorded with each run that ancestor dependencies are unreadable from the workspace, and sixteen qualifying cell rows in an in-worktree workRoot."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
