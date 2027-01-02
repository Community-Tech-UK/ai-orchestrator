// Build as a normal user. Never run the supplied Windows executable on the build host.
const { readFileSync, writeFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { zipSync } = require('fflate');

const app = `'use strict';
const { createServer } = require('node:http');
const { health } = require('./dependency.js');
createServer((request, response) => {
  const result = request.method === 'GET' && health(request.url);
  const body = result || 'missing';
  response.writeHead(result ? 200 : 404, { 'Content-Length': Buffer.byteLength(body) });
  response.end(body);
}).listen(4320, '127.0.0.1');
`;

const dependency = `'use strict';
exports.health = path => /^\\/health\\/[0-9a-f]{32}$/.test(path) && 'ok:' + path.slice(8);
`;

function build(runtime) {
  return zipSync({
    'app.js': Buffer.from(app),
    'dependency.js': Buffer.from(dependency),
    'node.exe': runtime,
  }, { level: 0, mtime: new Date(2025, 0, 1) });
}

if (require.main === module) {
  const [, , input, expected, output] = process.argv;
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  if (!input || !/^[a-f0-9]{64}$/.test(expected) || !output) {
    throw new Error('Supply a Windows Node 24 x64 executable, its trusted SHA-256 and a new output path.');
  }
  const runtime = readFileSync(input);
  if (runtime.length > 150 * 1024 ** 2 || hash(runtime) !== expected || runtime.toString('ascii', 0, 2) !== 'MZ') {
    throw new Error('Unexpected runtime.');
  }
  const bytes = build(runtime);
  writeFileSync(output, bytes, { flag: 'wx', mode: 0o600 });
  console.log(hash(bytes));
}
module.exports = { build };
