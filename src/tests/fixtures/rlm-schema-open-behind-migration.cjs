// Run with Electron as Node and the freshly compiled test modules directory.
// Another process holds the write lock for longer than this connection's normal wait, as one applying a slow migration does.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const compiled = path.resolve(process.argv[2]);
const { defaultDriverFactory } = require(path.join(compiled, 'db/better-sqlite3-driver'));
const { getAppliedMigrations, MIGRATIONS, openRlmSchema } = require(path.join(compiled, 'persistence/rlm/rlm-schema'));

const directory = fs.mkdtempSync(path.join(compiled, 'behind-'));
const file = path.join(directory, 'rlm.db');
const db = defaultDriverFactory(file);
db.pragma('journal_mode = WAL');
openRlmSchema(db);
// One migration left to do, so every step of opening runs.
const last = MIGRATIONS.at(-1);
db.exec(last.down);
db.prepare('DELETE FROM _migrations WHERE name = ?').run(last.name);
db.pragma('busy_timeout = 100');

const holder = spawn(process.execPath, [path.join(__dirname, 'rlm-schema-lock-holder.cjs'), compiled, file, '1000'],
  { stdio: ['ignore', 'pipe', 'inherit'] });
holder.stdout.once('data', () => {
  let error = null;
  try {
    openRlmSchema(db);
  } catch (caught) {
    error = String(caught);
  }
  const result = {
    error,
    migrated: getAppliedMigrations(db).length === MIGRATIONS.length,
    normalWaitRestored: db.pragma('busy_timeout', { simple: true }),
  };
  holder.once('close', () => {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
    console.log(JSON.stringify(result));
  });
});
