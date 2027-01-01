// Run with Electron as Node and the freshly compiled test modules directory.
// While a refresh waits for rlm.db's write lock, the code indexer (a second connection to Codemem's own database)
// publishes a new version of one file and drops another. Prints what the refresh stored. With a symbol limit as the second
// argument, the new version also brings the project one symbol over that limit.
const fs = require('node:fs');
const path = require('node:path');
const compiled = path.resolve(process.argv[2]);
const maxSymbols = process.argv[3] ? Number(process.argv[3]) : undefined;
const { defaultDriverFactory } = require(path.join(compiled, 'db/better-sqlite3-driver'));
const { openRlmSchema } = require(path.join(compiled, 'persistence/rlm/rlm-schema'));
const { ProjectCodeIndexBridge } = require(path.join(compiled, 'memory/project-code-index-bridge'));
const { migrate } = require(path.join(compiled, 'codemem/cas-schema'));
const { CasStore } = require(path.join(compiled, 'codemem/cas-store'));

(async () => {
  const directory = fs.mkdtempSync(path.join(compiled, 'refresh-while-indexing-'));
  const project = path.join(directory, 'project');
  fs.mkdirSync(project);
  const db = defaultDriverFactory(path.join(directory, 'rlm.db'));
  db.pragma('journal_mode = WAL');
  openRlmSchema(db);
  const lockHolder = defaultDriverFactory(path.join(directory, 'rlm.db'));
  const readerDb = defaultDriverFactory(path.join(directory, 'codemem.sqlite'));
  migrate(readerDb);
  const indexerDb = defaultDriverFactory(path.join(directory, 'codemem.sqlite'));
  const reader = new CasStore(readerDb);
  const indexer = new CasStore(indexerDb);

  const publish = (pathFromRoot, version, names = [version]) => indexer.replaceFile(
    { workspaceHash: 'w', pathFromRoot, contentHash: version, merkleLeafHash: version, mtime: 1 },
    names.map((name) => ({ workspaceHash: 'w', symbolId: `${pathFromRoot}-${name}`, pathFromRoot, name, kind: 'function', containerName: null, startLine: 1, startCharacter: 0, endLine: 1, endCharacter: 1, signature: null, docComment: null })),
    [],
  );
  for (const file of ['changed.ts', 'dropped.ts', 'same.ts']) publish(file, 'old');

  const root = { projectKey: project, normalizedPath: project, rootPath: project };
  const bridge = new ProjectCodeIndexBridge({
    db,
    limits: maxSymbols === undefined ? {} : { maxSymbols },
    registry: { getRoot: () => root },
    source: {
      isEnabled: () => true,
      isIndexingEnabled: () => true,
      ensureWorkspace: async () => {
        lockHolder.exec('BEGIN IMMEDIATE');
        setTimeout(() => {
          const names = maxSymbols === undefined ? ['new'] : Array.from({ length: maxSymbols }, (_, i) => `new-${i}`);
          publish('changed.ts', 'new', names);
          indexer.removeFile('w', 'dropped.ts');
          lockHolder.exec('COMMIT');
        }, 75);
        return { workspaceHash: 'w', lastIndexedAt: 1 };
      },
      listManifestEntries: (hash) => reader.listManifestEntries(hash),
      countWorkspaceSymbols: (hash) => reader.countWorkspaceSymbols(hash),
      readFile: (hash, pathFromRoot) => reader.readFile(hash, pathFromRoot),
    },
  });

  const { status, error, fileCount, symbolCount, metadata } = await bridge.refreshProject(project);
  const files = db.prepare(`
    SELECT source_title AS file, content_fingerprint AS fingerprint, name AS symbol
    FROM project_knowledge_sources AS source LEFT JOIN project_code_symbols ON source_id = source.id
    ORDER BY source_title
  `).all();
  for (const connection of [db, lockHolder, readerDb, indexerDb]) connection.close();
  fs.rmSync(directory, { recursive: true, force: true });
  console.log(JSON.stringify({ status, error, fileCount, symbolCount, limit: metadata.limit, files }));
})().catch((error) => { console.error(error); process.exit(1); });
