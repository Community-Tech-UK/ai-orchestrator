#!/usr/bin/env node
'use strict';

/**
 * A stand-in for the Bitwarden CLI (`bw`) for live tests of the credential vault's screens, so a disposable Harness copy
 * can show the "Enrol an existing login" form against an UNLOCKED vault without touching a real one. It holds one
 * throwaway fixture login and the folders made for it, in a JSON file beside this script. It contacts nothing, reads no
 * real vault, `bw` data folder or master password, and every name, user and password in it is a visible placeholder.
 *
 * Harness only runs it when it sits at `<live-test profile>/live-test-overrides/bw` (see `resolveLiveTestBwStandIn`);
 * any other app runs the real `bw`. Install, inspect and restore it from the copy's own computer with
 * `dev-app.js shell --port <p> '<command>'`, where `$AIO_DEV_USER_DATA_PATH` is the copy's profile:
 *
 *   node scripts/remote-checks/bw-stand-in.js __stand_in__ install "$AIO_DEV_USER_DATA_PATH/live-test-overrides"
 *   node "$AIO_DEV_USER_DATA_PATH/live-test-overrides/bw" __stand_in__ inspect
 *   node "$AIO_DEV_USER_DATA_PATH/live-test-overrides/bw" __stand_in__ restore
 *
 * `install` also writes a placeholder master-password file; point the copy's `browserVaultMasterPasswordFile` setting at
 * the path it prints, then unlock from the Browser page. `inspect` prints the fixture item's id, name and folder name
 * (never a username or password). `restore` puts the fixture back as installed. Do this before the copy is stopped.
 *
 * Commands it answers (the ones the vault's unlock and enrol paths use): `unlock --passwordenv <NAME> --raw`, `sync`,
 * `list folders [--search s]`, `create folder <base64 json>`, `get item <id or name>`, `list items [--search s]` and
 * `edit item <id>` (base64 json on stdin). Everything else exits 1 with "unsupported". A command that needs the vault
 * fails with "Vault is locked." unless BW_SESSION is the token the latest `unlock` issued, as the real CLI does when a
 * session is stale, so an unlock after another one makes the earlier session stale.
 */

const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, randomUUID } = require('node:crypto');

const STATE_FILE = 'bw-stand-in-vault.json';
const PASSWORD_FILE = 'bw-stand-in-master-password';
const ADMIN = '__stand_in__';
/** Plain placeholders: nothing here is, or looks like, a real credential. */
const PLACEHOLDER_MASTER_PASSWORD = 'stand-in-master-password-placeholder';
const FIXTURE_ITEM_NAME = 'Live-test stand-in login (placeholder)';

function freshState() {
  return {
    session: null,
    folders: [],
    items: [{
      id: randomUUID(),
      organizationId: null,
      folderId: null,
      type: 1,
      name: FIXTURE_ITEM_NAME,
      notes: null,
      login: {
        username: 'stand-in-user',
        password: 'stand-in-password-placeholder',
        uris: [{ uri: 'https://aio-livetest.invalid', match: null }],
      },
    }],
  };
}

function readState(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, STATE_FILE), 'utf8'));
}

function writeState(dir, state) {
  const file = path.join(dir, STATE_FILE);
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}

const result = (code, stdout = '', stderr = '') => ({ code, stdout, stderr });
const json = value => result(0, `${JSON.stringify(value)}\n`);
const failure = message => result(1, '', `${message}\n`);

/** Flags the vault adds or that change nothing here; a flag's value is read by `flagValue`, never as a command word. */
function positional(args) {
  const words = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--search' || args[i] === '--passwordenv') i += 1;
    else if (!args[i].startsWith('--')) words.push(args[i]);
  }
  return words;
}

const flagValue = (args, name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };

function decodeBody(input) {
  try { return JSON.parse(Buffer.from(String(input ?? '').trim(), 'base64').toString('utf8')); } catch { return null; }
}

/**
 * Runs one `bw` command against the state in `dir`. `env` carries BW_SESSION and the password variable, `input` is
 * stdin. Returns `{code, stdout, stderr}`; it never throws for a bad command.
 */
function runBw(args, { dir, env = {}, input = '' }) {
  const [verb, noun, third] = positional(args);
  if (verb === 'unlock') {
    const password = env[flagValue(args, '--passwordenv') ?? 'BW_PASSWORD'];
    if (!password) return failure('Master password is required.');
    const state = readState(dir);
    state.session = `stand-in-session-${randomBytes(12).toString('hex')}`;
    writeState(dir, state);
    return result(0, state.session);
  }

  const state = readState(dir);
  if (!state.session || env.BW_SESSION !== state.session) return failure('Vault is locked.');

  if (verb === 'sync') return result(0, 'Syncing complete.');
  if (verb === 'list' && noun === 'folders') {
    const search = (flagValue(args, '--search') ?? '').toLowerCase();
    return json(state.folders.filter(folder => folder.name.toLowerCase().includes(search)));
  }
  if (verb === 'create' && noun === 'folder') {
    const body = decodeBody(third);
    if (!body || typeof body.name !== 'string' || body.name === '') return failure('Invalid folder.');
    const folder = { id: randomUUID(), name: body.name };
    state.folders.push(folder);
    writeState(dir, state);
    return json(folder);
  }
  if (verb === 'get' && noun === 'item') {
    // Like the real CLI: an id, else a search of the names that must find exactly one.
    const byId = state.items.find(candidate => candidate.id === third);
    if (byId) return json(byId);
    const found = state.items.filter(candidate => candidate.name.toLowerCase().includes(String(third ?? '').toLowerCase()));
    if (found.length > 1) return failure('More than one result was found.');
    return found.length === 1 && third ? json(found[0]) : failure('Not found.');
  }
  if (verb === 'list' && noun === 'items') {
    const search = (flagValue(args, '--search') ?? '').toLowerCase();
    return json(state.items.filter(item => search === '' || item.name.toLowerCase().includes(search)));
  }
  if (verb === 'edit' && noun === 'item') {
    const index = state.items.findIndex(candidate => candidate.id === third);
    const body = decodeBody(input);
    if (index < 0) return failure('Not found.');
    if (!body || body.id !== third) return failure('Invalid item.');
    state.items[index] = body;
    writeState(dir, state);
    return json(body);
  }
  return failure(`stand-in: unsupported command: ${verb ?? ''} ${noun ?? ''}`.trimEnd());
}

/** Owner-only folder, so the app's ownership check (a private file in the copy's profile) holds for the copy made here. */
function install(target) {
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  fs.chmodSync(target, 0o700);
  const script = path.join(target, 'bw');
  fs.copyFileSync(__filename, script);
  fs.chmodSync(script, 0o700);
  writeState(target, freshState());
  const passwordFile = path.join(target, PASSWORD_FILE);
  fs.writeFileSync(passwordFile, `${PLACEHOLDER_MASTER_PASSWORD}\n`, { mode: 0o600 });
  return { script, passwordFile };
}

/** Non-secret facts only: ids and names, never a username or password. */
function inspect(dir) {
  const state = readState(dir);
  return {
    locked: state.session === null,
    folders: state.folders.map(folder => folder.name),
    items: state.items.map(item => ({
      id: item.id,
      name: item.name,
      folderName: state.folders.find(folder => folder.id === item.folderId)?.name ?? null,
    })),
  };
}

/** Back to the installed fixture: the item has no folder again, the folders this test made are gone, the vault is locked. */
function restore(dir) {
  const state = readState(dir);
  state.session = null;
  state.folders = [];
  for (const item of state.items) item.folderId = null;
  writeState(dir, state);
  return inspect(dir);
}

function main(argv) {
  const dir = fs.realpathSync(path.dirname(fs.realpathSync(argv[1])));
  const args = argv.slice(2);
  if (args[0] === ADMIN) {
    if (args[1] === 'install' && args[2]) {
      const { script, passwordFile } = install(path.resolve(args[2]));
      process.stdout.write(`${JSON.stringify({ script, masterPasswordFile: passwordFile })}\n`);
      return 0;
    }
    if (args[1] === 'inspect') { process.stdout.write(`${JSON.stringify(inspect(dir))}\n`); return 0; }
    if (args[1] === 'restore') { process.stdout.write(`${JSON.stringify(restore(dir))}\n`); return 0; }
    process.stderr.write(`usage: ${ADMIN} install <live-test-overrides folder> | inspect | restore\n`);
    return 2;
  }
  const chunks = [];
  if (!process.stdin.isTTY) {
    try { chunks.push(fs.readFileSync(0)); } catch { /* no stdin */ }
  }
  const outcome = runBw(args, { dir, env: process.env, input: Buffer.concat(chunks).toString('utf8') });
  process.stdout.write(outcome.stdout);
  process.stderr.write(outcome.stderr);
  return outcome.code;
}

if (require.main === module) {
  let code;
  try { code = main(process.argv); } catch (error) {
    process.stderr.write(`stand-in: ${error.message}\n`);
    code = 1;
  }
  process.exitCode = code;
}

module.exports = { FIXTURE_ITEM_NAME, PASSWORD_FILE, STATE_FILE, inspect, install, restore, runBw };
