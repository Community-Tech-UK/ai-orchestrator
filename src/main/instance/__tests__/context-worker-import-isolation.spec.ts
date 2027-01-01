import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Guardrail: keep the context worker's import graph free of `electron`.
 *
 * `context-worker-main.ts` runs in a worker_thread, where Electron's `electron`
 * module is NOT resolvable. Any module reachable through its value-import graph
 * that does a top-level `import { … } from 'electron'` crashes the worker at load
 * with "Cannot find module 'electron'", which silently disables all RLM / memory
 * context for the whole session (contextWorkerDegraded=true) and reintroduces the
 * beachballs this worker exists to prevent.
 *
 * This regressed once already: `instance-context.ts` imported the `../memory`
 * barrel, whose eager re-exports dragged 14 electron-importing main-process
 * modules (CLI adapters, automations, plugins, codemem, …) into the worker.
 *
 * The test statically walks the worker's value-import closure — skipping
 * `import type` / `export type`, which tsc erases and which therefore emit no
 * runtime `require` — and fails if ANY reachable module top-level value-imports
 * 'electron'. It imports no production code; it is pure filesystem analysis.
 *
 * If this fails: something (probably a barrel re-export) pulled a main-process
 * module into the worker. Deep-import the specific symbol you need, or hide the
 * electron dependency behind a lazy guarded `require('electron')` in a try/catch.
 */

const SPEC_DIR = dirname(fileURLToPath(import.meta.url));
const WORKER_ENTRY = resolve(SPEC_DIR, '../context-worker-main.ts');

// Baseline closure size after the barrel→deep-import fix was 56 modules; the
// barrel-coupled regression was 228. Task 9's worker-safe Local AI Guard
// routing/correlation integration brings the measured closure to 121 modules.
// 2026-07-30: 124 after rlm-migrations-056-060 (governed proposals) joined the
// RLM migration graph the worker already includes — diff-verified as exactly
// one module, not a re-coupling. Ceiling leaves room for a few more migration
// batches while still catching a barrel re-coupling long before 228.
// 2026-08-12: 132 after LT-034 added `shared/utils/context-occupancy.ts`, which
// `instance-context.ts` value-imports for `isOccupancyPressureReading()`.
// Diff-verified as exactly ONE new module: the closure was walked and every
// member cross-checked against the working tree, and that file plus
// `instance-context.ts` itself were the only changed entries. It is a leaf — its
// sole dependency is `import type { ContextUsage }`, which tsc erases, so it
// deliberately does NOT drag `shared/types/instance.types.ts` (and its own large
// graph) into the worker. Confirmed absent from the closure.
// 2026-09-02: 142 after the typed RLM/unified-memory worker RPC boundary,
// paged section-filter metadata, and semantic-vector delta repair. A
// HEAD-to-working-tree closure diff confirmed exactly five additions: the two
// request handlers, the leaf RLM IPC serializer, context-section-filter-metadata,
// and semantic-vector-delta-repair. None is a barrel or imports Electron.
// 2026-09-03: 143 after `loop-activity.schemas.ts` was extracted from
// `loop.schemas.ts` so the loop activity-kind enum can live beside the other
// split loop schema leaves. Diff-verified as that one new leaf; it does not
// import Electron.
// 2026-09-08: 144 after `auxiliary-routing-diagnostics.ts` was extracted from
// `auxiliary-llm-service.ts`, which was at 696/700 lines and could not absorb
// the auxiliary routing observability fix. Diff-verified by walking the closure
// from `context-worker-main.ts` against a pristine `git archive HEAD` copy:
// HEAD 143, working tree 144, with `auxiliary-routing-diagnostics.ts` as the
// ONLY addition and no removals. It adds no new dependency edges — every module
// it imports (logger, auxiliary-api-key-resolver, auxiliary-discovery,
// auxiliary-model-client, auxiliary-remote-hooks, auxiliary-llm-utils) was
// already in the closure via `auxiliary-llm-service.ts` — and the closure still
// contains zero Electron value-importers.
// 2026-09-15: 146 after Claude/Codex account pools. `settings-defaults.ts`
// value-imports `defaultProviderAccountPools()` from
// `shared/types/provider-account.types.ts`, which value-imports
// `isAutomaticCopilotOrigin` from `shared/types/copilot-account.types.ts`.
// Diff-verified against a `git archive HEAD` copy: HEAD 144, working tree 146,
// those two shared type leaves the only additions, no removals. Neither imports
// Electron, and `copilot-account.types.ts` has no imports at all.
// 2026-09-23: 147 after `rlm-migrations-066-070.ts` (the compaction decision-log
// table) joined the RLM migration graph the worker already includes. Diff-verified
// against a `git archive HEAD` copy: HEAD 146, working tree 147, that migration
// batch the only addition, no removals, zero Electron value-importers.
// 2026-09-23: 148 after `log-paths.ts` was extracted from `logger.ts`, which
// the LT-543 forwarder-log-directory hook pushed to 702/700 lines. Diff-verified
// by import-edge diff: `logger.ts` gained exactly one value-import (`./log-paths`)
// and `log-paths.ts` is a leaf with no value imports at all — the two path
// helpers moved out of `logger.ts`, carrying the lazy guarded `require('electron')`
// try/catch this guardrail explicitly sanctions. Sole addition, no removals,
// zero Electron value-importers.
// 2026-09-30: 149 after `context-worker-main.ts` began installing
// `app/fatal-trap-signal-guard.ts` (strips when-exit's SIGTRAP listener so a
// Chromium fatal error in this utility process crashes instead of spinning at
// 100% CPU forever). The guard is a leaf with no imports at all, so it is the
// sole addition: the full suite passed at 148 immediately before, no removals,
// zero Electron value-importers.
// 2026-10-05: 150 after `rlm-migrations-071-075.ts` (saved-login permission
// scopes) joined the existing numbered RLM migration graph. A HEAD-to-working-
// tree walk with this test's parser verified HEAD 149, working tree 150: that
// SQL-only migration batch is the sole addition, no removals, and the only new
// edge is `rlm-schema.ts` -> `./rlm-migrations-071-075`. Its only import is
// `import type { Migration }`, erased at runtime. Both closures contain zero
// Electron value-importers; the no-Electron assertion below is unchanged.
// 2026-10-10: 151 after `rlm-migrations-076-080.ts` (browser audit `reason`
// column, LT-703) joined the same numbered migration graph. Diff-verified the
// same way: stashing just that change drops the measured closure below 151, it
// is the sole addition, and its only import is the type-only `Migration`, so it
// is a leaf. The browser-gateway modules from the same change are NOT in this
// closure (the gateway is not reachable from `context-worker-main.ts`).
// 2026-10-11: 155 after Phase 0's purpose-aware helper accounting and outage
// backoff. A base (4d175e55b)-to-working-tree walk using this exact parser found
// four additions only: model-call-recorder, auxiliary-slot-backoff,
// llm-service-ladder-recording, and shared/util/usage-normalization. Their
// dependencies were already reachable; none imports Electron. In particular,
// none of the new compaction handoff modules is reachable (guarded below).
// 2026-10-31: 156 after `rlm-migrations-081-085.ts` (browser audit command ID)
// joined the existing numbered migration graph. A merge-base (551bbc2a8)-to-
// working-tree walk using this exact parser found that SQL-only batch as the
// sole addition, no removals, and zero Electron value-importers in either graph.
// Its only import is `import type { Migration }`, erased at runtime; the only
// new edge is `rlm-schema.ts` -> `./rlm-migrations-081-085`.
// Keep the same one-module margin as the audited 155-module baseline.
// 2026-11-06: the graph is 160 modules after the local embedding model joined
// `rlm/embedding-service`, so the ceiling is 161 with the usual one-module margin:
// `rlm/embedding/{embedding-model,onnx-text-embedder,wordpiece-tokenizer}.ts` and
// `rlm/vector-reembedder.ts`. A walk with and without the new edges found those
// four as the sole additions, and none imports Electron. `onnxruntime-node` is a
// lazy dynamic import, so it loads only on first use and stays outside this graph.
// 2026-11-06: 161 after `shared/display-names.ts` (the one place provider and computer
// names are chosen) joined the graph. A walk of main (160) against the merged tree with
// this exact parser found it the sole addition, no removals and no Electron importers;
// it imports nothing (guarded below). Same one-module margin.
// 2026-11-06: 162 after memory/retrieval-eval/lesson-use-detector.ts joined the graph through the
// shared retrieval query helper (retrieval-query.ts). It is the sole addition to the 161-module walk
// above, and the Electron check below still finds no Electron value-importer. Same one-module margin.
// 2026-11-14: 163 after logging/prompt-injection-log.ts joined the graph through rlm/llm-service.ts. It is
// the sole addition to the 162-module walk above, imports only the logger (already in the closure), and the
// Electron check below still finds no Electron value-importer. Same one-module margin.
// 2026-11-26: 164 after October follow-ups part 7b's wake-hint showing history
// (rlm-wake-hint-history, through rlm-schema) joined the graph on merging main.
// No Electron value-importers. Same one-module margin.
// 2026-12-09: 166 after rlm-automation-quiet-backfill.ts (migration 085, through rlm-schema) joined the graph.
// It is the sole addition, imports only a type (erased), and no Electron value-importer appears. Same margin.
// 2026-12-09: 167 after rlm-automation-notes.ts (migration 086, through rlm-schema) joined the graph. It is
// the sole addition, imports only types (erased), and no Electron value-importer appears. Same margin.
// 2026-12-09: 168 after rlm-automation-failure-grace.ts (migration 087, through rlm-schema) joined the graph.
// It is the sole addition, imports only a type (erased), and no Electron value-importer appears. Same margin.
// 2026-12-10: 169 after rlm-automation-one-off-fixes.ts (migration 088, through rlm-schema) joined the graph.
// It is the sole addition, imports only a type (erased), and no Electron value-importer appears. Same margin.
// 2026-12-10: 170 after rlm-automation-model-moves.ts (migration 089, through rlm-schema) joined the graph.
// It is the sole addition, imports only a type (erased), and no Electron value-importer appears. Same margin.
// 2026-12-13: 171 after rlm-global-pause-yolo.ts (migration 090, through rlm-schema) joined the graph.
// It is the sole addition, imports only a type (erased), and no Electron value-importer appears. Same margin.
// 2026-12-13: 172 after retired-gemini-provider.ts (through reviewer-provider.types.ts) joined the graph when the
// Gemini CLI was removed. It is the sole addition, has no imports, and no Electron value-importer appears. Same margin.
// 2026-12-30: 173 after rlm-mail-watch.ts (migration 092, through rlm-schema) joined the graph. It is the sole
// addition, imports only a type (erased), and no Electron value-importer appears. Same margin.
// 2026-12-31: 174 after rlm-project-source-cascade-indexes.ts (migration 093, through rlm-schema) joined the graph.
// It is the sole addition, imports only a type (erased), and no Electron value-importer appears. Same margin.
// 2026-12-31: 175 after db/write-when-unlocked.ts (through project-root-registry.ts) joined the graph.
// It is the sole addition, imports only a type (erased), and no Electron value-importer appears. Same margin.
const CLOSURE_SIZE_CEILING = 175;

function resolveImport(spec: string, fromFile: string): string | null {
  if (!spec.startsWith('.')) return null; // bare module (electron, node:*, npm)
  const base = resolve(dirname(fromFile), spec);
  const candidates = [
    `${base}.ts`,
    `${base}.tsx`,
    join(base, 'index.ts'),
    join(base, 'index.tsx'),
    `${base}.js`,
  ];
  return candidates.find((c) => existsSync(c)) ?? null;
}

interface ParsedModule {
  deps: { spec: string; typeOnly: boolean }[];
  electronValueImport: boolean;
}

function parseModule(rawSrc: string): ParsedModule {
  // Strip comments so an `import … from 'electron'` inside a comment/example
  // can't trip the guard.
  const src = rawSrc
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\n)\s*\/\/[^\n]*/g, '$1');

  const deps: { spec: string; typeOnly: boolean }[] = [];
  let electronValueImport = false;

  // Matches `import … from 'x'` and `export … from 'x'`, including multi-line
  // named clauses. The non-greedy clause stops at the first `from`.
  const re = /(?:^|\n)\s*(?:import|export)\b([\s\S]*?)\bfrom\s*['"]([^'"]+)['"]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const clause = m[1] ?? '';
    const spec = m[2] ?? '';
    const typeOnly = /^\s*type\b/.test(clause); // `import type` / `export type`
    if (spec === 'electron') {
      if (!typeOnly) electronValueImport = true;
      continue;
    }
    deps.push({ spec, typeOnly });
  }

  return { deps, electronValueImport };
}

function walkWorkerClosure(entry: string): {
  modules: Set<string>;
  electronImporters: Map<string, string[]>;
} {
  const modules = new Set<string>();
  const electronImporters = new Map<string, string[]>();
  const stack: { file: string; chain: string[] }[] = [{ file: entry, chain: [] }];

  while (stack.length > 0) {
    const next = stack.pop();
    if (!next) break;
    const { file, chain } = next;
    if (modules.has(file)) continue;
    modules.add(file);

    let src: string;
    try {
      src = readFileSync(file, 'utf8');
    } catch {
      continue;
    }

    const { deps, electronValueImport } = parseModule(src);
    const myChain = [...chain, file];
    if (electronValueImport) electronImporters.set(file, myChain);

    for (const dep of deps) {
      if (dep.typeOnly) continue; // erased by tsc → no runtime require
      const resolved = resolveImport(dep.spec, file);
      if (resolved) stack.push({ file: resolved, chain: myChain });
    }
  }

  return { modules, electronImporters };
}

const rel = (p: string): string => {
  const idx = p.indexOf('/src/');
  return idx >= 0 ? p.slice(idx + 1) : p;
};

describe('context worker import isolation', () => {
  it('worker entry file exists', () => {
    expect(existsSync(WORKER_ENTRY)).toBe(true);
  });

  it('keeps main-process compaction and handoff modules outside the worker graph', () => {
    const { modules } = walkWorkerClosure(WORKER_ENTRY);
    const compactionModules = [...modules].map(rel).filter((file) =>
      /^src\/main\/context\/(?:compaction-|context-compaction-|context-compactor\.)/.test(file),
    );
    expect(compactionModules).toEqual([]);
  });

  it('keeps the shared display names free of runtime dependencies', () => {
    const names = resolve(SPEC_DIR, '../../../shared/display-names.ts');
    expect(parseModule(readFileSync(names, 'utf8'))).toEqual({ deps: [], electronValueImport: false });
  });

  it('no module in the worker value-import closure top-level imports electron', () => {
    const { modules, electronImporters } = walkWorkerClosure(WORKER_ENTRY);

    const offenders = [...electronImporters.entries()].map(
      ([file, chain]) => `${rel(file)}  (via ${chain.slice(-3).map(rel).join(' -> ')})`,
    );

    expect(
      offenders,
      'The context worker runs off the main thread where \'electron\' is not ' +
        'resolvable. These modules in its import closure top-level import ' +
        `electron and will crash the worker:\n${offenders
          .map((o) => `  - ${o}`)
          .join('\n')}\nDeep-import the specific symbol instead of a barrel, or ` +
        'hide the electron dependency behind a lazy guarded require().',
    ).toEqual([]);

    expect(
      modules.size,
      `Worker import closure grew to ${modules.size} modules (baseline ~56). A ` +
        'jump like this usually means the worker re-coupled to the main-process ' +
        'graph through a barrel re-export.',
    ).toBeLessThan(CLOSURE_SIZE_CEILING);
  });
});
