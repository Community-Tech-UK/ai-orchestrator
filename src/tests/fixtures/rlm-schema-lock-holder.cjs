// Run with Electron as Node: holds the write lock on a database, says so, and lets go after the given time.
const path = require('node:path');
const { defaultDriverFactory } = require(path.join(path.resolve(process.argv[2]), 'db/better-sqlite3-driver'));
const db = defaultDriverFactory(process.argv[3]);
db.exec('BEGIN IMMEDIATE');
console.log('locked');
setTimeout(() => {
  db.exec('COMMIT');
  db.close();
}, Number(process.argv[4]));
