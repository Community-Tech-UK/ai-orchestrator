#!/usr/bin/env node
'use strict';
/**
 * Client for a live-test copy's native UI socket (src/main/app/live-test-native-ui-socket.ts). Run it on the copy's
 * computer, usually through `dev-app.js shell`, which sets AIO_DEV_USER_DATA_PATH:
 *
 *   node scripts/remote-checks/native-ui.js '{"action":"list"}'
 *   node scripts/remote-checks/native-ui.js '{"action":"menu-click","menu":"dock","path":["Pause for restart"]}'
 *
 * The payloads and replies are those of `electronAPI.liveTestNativeUi`; this route also works while the page is stopped.
 * Prints the reply and exits 0 on success, 1 on a refusal, 2 when the copy cannot be reached.
 */

const net = require('node:net');
const path = require('node:path');

const dataPath = process.env.AIO_DEV_USER_DATA_PATH;
const request = process.argv[2];
if (!dataPath || !request) {
  process.stderr.write('usage: AIO_DEV_USER_DATA_PATH=<copy data folder> native-ui.js \'<json payload>\'\n');
  process.exit(2);
}

const socket = net.createConnection(path.join(dataPath, 'live-test-native-ui.sock'));
let reply = '';
socket.setEncoding('utf8');
socket.setTimeout(15_000, () => { process.stderr.write('native-ui: no reply within 15 seconds\n'); process.exitCode = 2; socket.destroy(); });
socket.on('connect', () => socket.write(`${request}\n`));
socket.on('data', (chunk) => { reply += chunk; });
socket.on('error', (error) => { process.stderr.write(`native-ui: ${error.message}\n`); process.exitCode = 2; });
socket.on('end', () => {
  process.stdout.write(reply.endsWith('\n') ? reply : `${reply}\n`);
  try {
    process.exitCode = JSON.parse(reply).success ? 0 : 1;
  } catch {
    process.exitCode = 2;
  }
});
