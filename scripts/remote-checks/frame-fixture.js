#!/usr/bin/env node
'use strict';
/**
 * A two-origin sign-in fixture for one live-test copy, on the copy's own computer: an outer page on one loopback port
 * that embeds a sign-in form served from a second loopback port. The two ports are two origins, so the form's frame is
 * cross-origin to the page that holds the tab, which is the shape of a site that embeds its login from another host.
 * It exists for checks about what Harness does when a password box sits in such a frame (the stand-in fill writes to the
 * frame's own origin, the protected-sites card lists both sites).
 *
 *   node scripts/remote-checks/dev-app.js shell --port <p> 'node scripts/remote-checks/frame-fixture.js <action>'
 *
 *   start    Starts both servers in the background and prints a receipt: `outerUrl` (open this in the test browser),
 *            `frameUrl` and the ports. The framed form's password box is `#password` (site: the frame's origin) and the
 *            outer page has its own `#outer-password` (site: the outer page's origin), so a check can protect both
 *            sites in one tab. Neither form posts anywhere: submitting only stops the page from navigating. Refused
 *            while an earlier one still runs or is starting.
 *   status   Prints the receipt of the running fixture. Exit 1 when none runs.
 *   stop     Ends the fixture and waits for it to go; a start already under way never serves afterwards. Exit 0 also
 *            when none runs.
 *
 * Everything is refused unless AIO_DEV_USER_DATA_PATH (set by `dev-app.js shell`) is a live-test copy's profile: an owned
 * profile folder, named by its real path with no link anywhere in it, holding the marker dev-app writes. Both servers listen on 127.0.0.1 only, serve two fixed static pages,
 * hold no credential and send nothing anywhere. The fixture ends by itself within a second of being stopped or of its
 * files going, and after one hour whatever happens. Its only files are the run records and server logs in the
 * `frame-fixture` folder of the copy's own data folder. That folder must be a real folder of this user's, and no file in it
 * is read or written through a link, so nothing outside it is touched. No process is ever signalled.
 *
 * Every start and every stop takes the next run number: `run-<n>.claim` (the process that took it and a random token, its
 * file time refreshed while that start or stop is at work), and for a start `run-<n>.<token>.server.json` (the background
 * process and its ports, its file time refreshed while it lives). A file not refreshed for ten seconds belongs to no live
 * process, even when its pid has since been given to another program.
 * A server answers only while its run is the highest claimed and the claim still holds its token, checked on every request,
 * so at most one fixture answers at any moment and taking a number is all it takes to retire every earlier one. The token
 * covers numbers starting again after the folder was removed: a process from before then answers nothing and has no file in
 * common with the new runs. A start or stop writes its claim in the folder before it looks at earlier runs, so what it saw
 * in a folder since removed can never take a number in the replacement. Claims are only ever added: there is no lock to break.
 */

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { PROFILE_MARKER, canonical, isOwnProfileMarker, isOwnedProfilePath } = require('./live-test-copy');

const FIXTURE_DIR = 'frame-fixture';
const LIFETIME_MS = 60 * 60 * 1000;
const START_TIMEOUT_MS = 15_000;
const STOP_TIMEOUT_MS = 15_000;
const HEARTBEAT_MS = 500;
/** A claim or record not refreshed for this long belongs to no running process, even if its pid is now another program's. */
const STALE_MS = 10_000;
/** A run's token, exactly as `randomUUID()` writes it: nothing in it can lead a file name out of the fixture folder. */
const TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function outerPage(frameUrl) {
  return `<!doctype html><html><head><title>Frame fixture: outer page</title></head><body>
<h1>Outer page</h1>
<form id="outer-login" onsubmit="return false">
<label>Outer password <input id="outer-password" name="outer-password" type="password" autocomplete="off"></label>
</form>
<iframe id="login-frame" title="Sign in" src="${frameUrl}/login" width="420" height="260"></iframe>
</body></html>`;
}

function framePage() {
  return `<!doctype html><html><head><title>Frame fixture: sign-in form</title></head><body>
<form id="login" onsubmit="return false">
<label>Username <input id="username" name="username" type="text" autocomplete="off"></label>
<label>Password <input id="password" name="password" type="password" autocomplete="off"></label>
<button type="submit">Sign in</button>
</form>
</body></html>`;
}

function serve(body, wanted) {
  return http.createServer((request, response) => {
    if (!wanted()) {
      request.socket.destroy();
      return;
    }
    if (request.method !== 'GET' || !/^\/(?:login)?(?:\?.*)?$/.test(request.url ?? '')) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    response.end(typeof body === 'function' ? body() : body);
  });
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

/** Both servers on free loopback ports, answering only while `wanted()`. `close()` ends both. */
async function startServers(wanted = () => true) {
  let outerPort = 0;
  const frameServer = serve(framePage(), wanted);
  const framePort = await listen(frameServer);
  const outerServer = serve(() => outerPage(`http://127.0.0.1:${framePort}`), wanted);
  try {
    outerPort = await listen(outerServer);
  } catch (error) {
    frameServer.close();
    throw error;
  }
  return {
    outerPort,
    framePort,
    close: () => { outerServer.close(); frameServer.close(); outerServer.closeAllConnections(); frameServer.closeAllConnections(); },
  };
}

/** The copy's data folder, refused unless it is an owned live-test profile. */
function ownedDataFolder(data = process.env.AIO_DEV_USER_DATA_PATH) {
  if (!data || !isOwnedProfilePath(data)) throw new Error('frame-fixture only runs inside a live-test copy (AIO_DEV_USER_DATA_PATH is not an owned profile)');
  // A link anywhere in the path (the folder itself or a parent) could lead to another copy's folder and pass that copy's
  // marker, so the whole path must already be the real one, as dev-app.js asks when it makes a copy.
  let real;
  try {
    real = canonical(data);
  } catch {
    real = undefined;
  }
  if (!real || !fs.statSync(real).isDirectory()) throw new Error(`frame-fixture: ${data} is not a plain folder, so nothing in it was touched`);
  let marker;
  try {
    marker = JSON.parse(fs.readFileSync(path.join(real, PROFILE_MARKER), 'utf8'));
  } catch {
    throw new Error('frame-fixture: the data folder has no live-test profile marker');
  }
  if (!isOwnProfileMarker(marker, real)) throw new Error('frame-fixture: the profile marker does not belong to this data folder');
  return real;
}

/** The copy's fixture folder, present or not yet. Anything else there (a link, a file, another user's) is refused. */
function fixtureFolder({ create = false } = {}) {
  const dir = path.join(ownedDataFolder(), FIXTURE_DIR);
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (stat && (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid()))) {
    throw new Error(`frame-fixture: ${dir} is not a plain folder of this user's, so nothing in it was touched`);
  }
  if (create) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function receiptOf(server) {
  return { outerUrl: `http://127.0.0.1:${server.outerPort}/`, frameUrl: `http://127.0.0.1:${server.framePort}/login`, outerPort: server.outerPort, framePort: server.framePort, pid: server.pid };
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, timeoutMs) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) return undefined;
    await sleep(100);
  }
}

const claimFile = (dir, run) => path.join(dir, `run-${run}.claim`);
const recordFile = (dir, run, token) => path.join(dir, `run-${run}.${token}.server.json`);

/** The highest claimed run, or 0 when there is none (or the folder has gone). */
function latestRun(dir) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (error) {
    if (error.code === 'ENOENT') return 0;
    throw error;
  }
  return Math.max(0, ...names.map((name) => Number(/^run-(\d+)\.claim$/.exec(name)?.[1] ?? 0)));
}

/** The text and file time of one of this script's files; undefined when it is missing or is anything but a plain file. */
function readOwnFile(file) {
  try {
    const stat = fs.lstatSync(file);
    return stat.isFile() ? { text: fs.readFileSync(file, 'utf8'), seenAt: stat.mtimeMs } : undefined;
  } catch {
    return undefined;
  }
}

/** The process that took a run number, the run's token, and when that process last refreshed the claim. */
function readClaim(dir, run) {
  const file = readOwnFile(claimFile(dir, run));
  const found = /^(\d+) (\S+)$/.exec(file?.text ?? '');
  return found && TOKEN.test(found[2]) ? { pid: Number(found[1]), token: found[2], seenAt: file.seenAt } : undefined;
}

/** Whether run `run` of the token's holder is still the one that may answer. */
const isCurrent = (dir, run, token) => latestRun(dir) === run && readClaim(dir, run)?.token === token;

/** What the background process of a run has put on record, with when it last refreshed it. */
function readServer(dir, run, token = readClaim(dir, run)?.token) {
  const found = token && readOwnFile(recordFile(dir, run, token));
  if (!found) return undefined;
  const server = { ...JSON.parse(found.text), seenAt: found.seenAt };
  return Number.isInteger(server.pid) ? server : undefined;
}

/** Whether a claim or record's process still runs and has refreshed the file lately. */
const isLive = (owner) => Boolean(owner) && Date.now() - owner.seenAt < STALE_MS && alive(owner.pid);

/** Whether a run still has a live background process, or the start (or stop) that took it is still at work. */
function isInUse(dir, run) {
  const taken = readClaim(dir, run);
  if (!taken) return false;
  // The taker is looked at first: a start leaves only once its process is on record or its run is retired, so one seen
  // to have gone has nothing still to come that the record read after it would miss.
  const taker = isLive(taken);
  const server = readServer(dir, run, taken.token);
  return server ? isLive(server) : taker;
}

/**
 * Takes the run number after the highest, unless `free(highest)` says no: returns the run, its token and `release()`, or
 * undefined when it was refused, another took the number, or the folder was removed meanwhile. The claim is linked into
 * place complete, never over one, from a file written before `free` looks: removing the folder removes that file too.
 * Until `release()` the claim's file time is refreshed, through the handle it was written with, so the claim counts as
 * at work only while this process is.
 */
function claimNext(dir, free) {
  const token = randomUUID();
  const pending = path.join(dir, `${token}.pending`);
  let handle;
  try {
    // Exclusive creation: a link planted at this name is refused, never written through.
    handle = fs.openSync(pending, 'wx', 0o600);
    fs.writeFileSync(handle, `${process.pid} ${token}`);
    const latest = latestRun(dir);
    if (!free(latest)) return undefined;
    fs.linkSync(pending, claimFile(dir, latest + 1));
    const held = handle;
    handle = undefined;
    const timer = setInterval(() => fs.futimesSync(held, new Date(), new Date()), HEARTBEAT_MS);
    return { run: latest + 1, token, release: () => { clearInterval(timer); fs.closeSync(held); } };
  } catch (error) {
    if (error.code === 'EEXIST' || error.code === 'ENOENT') return undefined;
    throw error;
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
    fs.rmSync(pending, { force: true });
  }
}

/**
 * The background process of one run: serve until it is no longer current, or the lifetime ends. Its run and token come
 * from the command line, so both are checked before they name any file, and a run that is not current (retired already,
 * or never claimed with this token) leaves without writing anything.
 */
async function runServer(dir, run, token) {
  if (!Number.isSafeInteger(run) || run < 1 || !TOKEN.test(token ?? '')) throw new Error('frame-fixture: serve needs a run number and its token');
  const wanted = () => isCurrent(dir, run, token);
  if (!wanted()) return;
  const record = recordFile(dir, run, token);
  const servers = await startServers(wanted);
  const written = JSON.stringify({ pid: process.pid, outerPort: servers.outerPort, framePort: servers.framePort });
  let handle;
  try {
    // Exclusive creation: a link planted at this name is refused, never written through.
    handle = fs.openSync(`${record}.starting`, 'wx', 0o600);
    fs.writeFileSync(handle, written);
    fs.renameSync(`${record}.starting`, record);
  } catch (error) {
    // Never keep running without a record: `stop` could not wait for this process.
    servers.close();
    throw error;
  }
  const onRecord = () => readOwnFile(record)?.text === written;
  const deadline = Date.now() + LIFETIME_MS;
  let timer;
  const tick = () => {
    if (wanted() && onRecord() && Date.now() <= deadline) {
      // Through the handle it was written with: the name may by now be a link to a file outside the folder.
      fs.futimesSync(handle, new Date(), new Date());
      return;
    }
    clearInterval(timer);
    servers.close();
    fs.closeSync(handle);
    if (onRecord()) fs.rmSync(record, { force: true });
  };
  timer = setInterval(tick, HEARTBEAT_MS);
  tick();
}

async function start() {
  const dir = fixtureFolder({ create: true });
  const taken = claimNext(dir, (latest) => !latest || !isInUse(dir, latest));
  if (!taken) throw new Error('frame-fixture is already running or starting; stop it first');
  const { run, token } = taken;
  try {
    // Exclusive creation: a link planted at this name is refused, never written through.
    const log = fs.openSync(path.join(dir, `run-${run}.log`), 'wx', 0o600);
    const child = spawn(process.execPath, [__filename, 'serve', String(run), token], {
      detached: true, stdio: ['ignore', log, log], windowsHide: true, env: { ...process.env, AIO_DEV_USER_DATA_PATH: path.dirname(dir) },
    });
    child.unref();
    fs.closeSync(log);
    const server = await waitFor(() => (isCurrent(dir, run, token) ? readServer(dir, run, token) : {}), START_TIMEOUT_MS);
    if (!server?.outerPort || !isCurrent(dir, run, token)) {
      // However late its process comes up, this run must never serve now: retire it, unless something else already has.
      claimNext(dir, () => isCurrent(dir, run, token))?.release();
      throw new Error(`frame-fixture did not start, or was stopped while starting (see frame-fixture/run-${run}.log in the copy's data folder)`);
    }
    process.stdout.write(`${JSON.stringify(receiptOf(server))}\n`);
  } finally {
    taken.release();
  }
}

function status() {
  const dir = fixtureFolder();
  const run = latestRun(dir);
  const server = run ? readServer(dir, run) : undefined;
  if (!isLive(server)) {
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`${JSON.stringify(receiptOf(server))}\n`);
}

async function stop() {
  let stopped = false;
  // Stopping is taking the next number: from then on no earlier run answers, a start that had judged an earlier one
  // finds its number taken, and one that looks while this process lives is refused. Again if anything took that number,
  // or a later one, or removed the folder, meanwhile.
  for (;;) {
    const dir = fixtureFolder({ create: true });
    const mine = claimNext(dir, (latest) => {
      stopped ||= latest > 0 && isInUse(dir, latest);
      return true;
    });
    if (!mine) continue;
    try {
      for (let run = 1; run < mine.run; run += 1) {
        // A live fixture can belong to a run before the latest: an earlier stop may have died while waiting for it.
        stopped ||= isLive(readServer(dir, run));
        if (!(await waitFor(() => !isLive(readServer(dir, run)), STOP_TIMEOUT_MS))) throw new Error('frame-fixture did not stop in time');
      }
      if (latestRun(dir) === mine.run) break;
    } finally {
      mine.release();
    }
  }
  process.stdout.write(`${JSON.stringify({ stopped })}\n`);
}

if (require.main === module) {
  const action = process.argv[2];
  const run = action === 'serve' ? () => runServer(fixtureFolder(), Number(process.argv[3]), process.argv[4])
    : action === 'start' ? start : action === 'status' ? status : action === 'stop' ? stop : undefined;
  if (!run) {
    process.stderr.write('usage: frame-fixture.js <start|status|stop>\n');
    process.exitCode = 2;
  } else {
    Promise.resolve().then(run).catch((error) => {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
    });
  }
}

module.exports = { framePage, outerPage, startServers, ownedDataFolder };
