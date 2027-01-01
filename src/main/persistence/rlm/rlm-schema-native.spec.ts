// @vitest-environment node
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Compile current production source, so this probe never tests stale dist code.
describe('compiled RLM migrations with two native database owners', () => {
  let directory: string;
  beforeAll(async () => {
    await mkdir('_scratch', { recursive: true });
    directory = await mkdtemp(path.resolve('_scratch/lt710-compiled-'));
    await build({
      entryPoints: [
        'src/main/db/better-sqlite3-driver.ts',
        'src/main/persistence/rlm/rlm-schema.ts',
        'src/main/memory/project-code-index-bridge.ts',
        'src/main/codemem/cas-schema.ts',
        'src/main/codemem/cas-store.ts',
      ],
      outbase: 'src/main', outdir: directory, bundle: true,
      platform: 'node', format: 'cjs', logLevel: 'silent', external: ['better-sqlite3', 'electron'],
    });
  }, 30_000);

  afterAll(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it('serializes discovery and allows a current database to open behind a writer', async () => {
    const electron = createRequire(import.meta.url)('electron') as string;
    const { stdout } = await promisify(execFile)(electron, [
      path.resolve('src/tests/fixtures/rlm-migration-concurrency.cjs'),
      directory,
    ], { cwd: process.cwd(), timeout: 30_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
    expect(JSON.parse(stdout.trim())).toEqual({
      twoConnections: true, staleDiscovery: 'safe',
      writeLockBeforeRead: true, currentDatabaseWithoutWriteLock: true,
    });
  }, 35_000);

  it('waits past its normal limit while another process holds the lock for a slow migration (LT-1415)', async () => {
    const electron = createRequire(import.meta.url)('electron') as string;
    const { stdout } = await promisify(execFile)(electron, [
      path.resolve('src/tests/fixtures/rlm-schema-open-behind-migration.cjs'),
      directory,
    ], { cwd: process.cwd(), timeout: 30_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
    expect(JSON.parse(stdout.trim())).toEqual({ error: null, migrated: true, normalWaitRestored: 100 });
  }, 35_000);

  it('refreshes a project\'s code index without freezing while another connection is writing (LT-1415)', async () => {
    const electron = createRequire(import.meta.url)('electron') as string;
    const { stdout } = await promisify(execFile)(electron, [
      path.resolve('src/tests/fixtures/code-index-refresh-behind-writer.cjs'),
      directory,
    ], { cwd: process.cwd(), timeout: 30_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
    expect(JSON.parse(stdout.trim().split('\n').at(-1)!)).toEqual({
      results: [{ status: 'ready', symbols: 2 }, { status: 'ready', symbols: 1 }],
      releases: 4,
    });
  }, 35_000);

  it('stores one version of each file when the indexer publishes a new one during a refresh (LT-1415)', async () => {
    const electron = createRequire(import.meta.url)('electron') as string;
    const { stdout } = await promisify(execFile)(electron, [
      path.resolve('src/tests/fixtures/code-index-refresh-while-indexing.cjs'),
      directory,
    ], { cwd: process.cwd(), timeout: 30_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
    expect(JSON.parse(stdout.trim().split('\n').at(-1)!)).toEqual({
      status: 'ready', fileCount: 2, symbolCount: 2,
      files: [
        { file: 'changed.ts', fingerprint: 'new', symbol: 'new' },
        { file: 'same.ts', fingerprint: 'old', symbol: 'old' },
      ],
    });
  }, 35_000);

  it('fails a refresh when a file the indexer publishes meanwhile takes the project over its symbol limit (LT-1415)', async () => {
    const electron = createRequire(import.meta.url)('electron') as string;
    const { stdout } = await promisify(execFile)(electron, [
      path.resolve('src/tests/fixtures/code-index-refresh-while-indexing.cjs'),
      directory,
      '3',
    ], { cwd: process.cwd(), timeout: 30_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
    expect(JSON.parse(stdout.trim().split('\n').at(-1)!)).toMatchObject({ status: 'failed', limit: 'symbols' });
  }, 35_000);
});
