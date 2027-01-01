// Run with Electron as Node and the freshly compiled test modules directory.
// Refreshes a project's code index in rlm.db while a second connection holds the write lock. That connection lives in
// this same thread and only a timer lets it go, so a refresh that waited inside SQLite could never get the lock.
const fs = require('node:fs');
const path = require('node:path');
const compiled = path.resolve(process.argv[2]);
const { defaultDriverFactory } = require(path.join(compiled, 'db/better-sqlite3-driver'));
const { openRlmSchema } = require(path.join(compiled, 'persistence/rlm/rlm-schema'));
const { ProjectCodeIndexBridge } = require(path.join(compiled, 'memory/project-code-index-bridge'));

(async () => {
  const directory = fs.mkdtempSync(path.join(compiled, 'refresh-'));
  const project = path.join(directory, 'project');
  fs.mkdirSync(project);
  const file = path.join(directory, 'rlm.db');
  const db = defaultDriverFactory(file);
  db.pragma('journal_mode = WAL');
  openRlmSchema(db);
  db.pragma('busy_timeout = 1000');
  const other = defaultDriverFactory(file);

  let releases = 0;
  const holdLock = () => {
    other.exec('BEGIN IMMEDIATE');
    setTimeout(() => { other.exec('COMMIT'); releases += 1; }, 100);
  };
  let manifest = ['a.ts', 'b.ts'];
  const root = { projectKey: project, normalizedPath: project, rootPath: project };
  const bridge = new ProjectCodeIndexBridge({
    db,
    registry: { getRoot: () => root },
    source: {
      isEnabled: () => true,
      isIndexingEnabled: () => true,
      // Locked again here, so the steps that copy files have to wait too, not only the first status write.
      ensureWorkspace: async () => { holdLock(); return { workspaceHash: 'w', lastIndexedAt: 1 }; },
      listManifestEntries: () => manifest.map((pathFromRoot) => ({ pathFromRoot })),
      countWorkspaceSymbols: () => manifest.length,
      readFile: (workspaceHash, pathFromRoot) => ({
        entry: { pathFromRoot, contentHash: pathFromRoot, merkleLeafHash: pathFromRoot, mtime: 1 },
        symbols: [{ workspaceHash, symbolId: pathFromRoot, pathFromRoot, name: 'x', kind: 'function', startLine: 1, startCharacter: 1 }],
      }),
    },
  });

  const results = [];
  for (const files of [['a.ts', 'b.ts'], ['a.ts']]) {
    manifest = files;
    holdLock();
    const { status, error } = await bridge.refreshProject(project);
    results.push({ status, error, symbols: db.prepare('SELECT count(*) AS n FROM project_code_symbols').get().n });
  }
  other.close();
  db.close();
  fs.rmSync(directory, { recursive: true, force: true });
  console.log(JSON.stringify({ results, releases }));
})().catch((error) => { console.error(error); process.exit(1); });
