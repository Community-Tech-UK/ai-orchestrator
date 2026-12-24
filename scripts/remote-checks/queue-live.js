'use strict';

// One bounded operation. The AI session receives only the count. Neither a shell command,
// an expression, a data path nor a browser address comes from a document or the agent.
const { main } = require('./dev-app');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { readConfig, remoteChecksDir } = require('./route');
const { sendScript, sshCommand } = require('./run-remote');

function state(port, env) {
  const file = path.join(remoteChecksDir(env), 'dev-apps', port + '.json');
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

async function observe(record, env) {
  const machines = readConfig(env)?.machines.filter(m => m.nodeName === record.computer);
  const machine = machines?.[0];
  if (machines?.length !== 1 || machine.paused || !machine.testRuns ||
      ['host', 'ssh', 'sshConfig', 'platform'].some(key => machine[key] !== record[key])) throw new Error('route');
  const { script, sent } = await sendScript(machine, null);
  if (sent.code !== 0 || sent.timedOut) throw new Error('link');
  // On both systems this runs beside the app, including in the PC's Linux environment.
  const ran = await sshCommand(machine, `bash ${script} devapp-shell ${record.port}`, {
    timeoutMs: 25_000,
    input: `node <<'QUEUE_OBSERVATION'
const fs = require('node:fs');
const copy = require('./scripts/remote-checks/live-test-copy.js').readRuntime('..');
if (copy.application !== 'Harness' || copy.mode !== 'dev' || copy.port !== ${record.port} ||
    copy.tree !== '${record.tree}' || copy.dataPath !== fs.realpathSync(process.env.AIO_DEV_USER_DATA_PATH) ||
    fs.readFileSync('../queue-owner', 'utf8').trim() !== '${record.owner}') process.exit(1);
process.kill(copy.pid, 0);
require('./scripts/remote-checks/dev-app.js').cdpEvaluate(copy.port,
  '(async () => { const r = await window.electronAPI.planQueueLiveTestFixtureList(); return r.success && Array.isArray(r.data.fixtures) ? r.data.fixtures.length : null; })()'
).then(count => {
  if (!Number.isSafeInteger(count) || count < 0) process.exit(1);
  console.log('QUEUE_OBSERVED ' + count);
});
QUEUE_OBSERVATION
`,
  });
  const count = /^QUEUE_OBSERVED (\d+)$/m.exec(ran.stdout)?.[1];
  if (ran.code !== 0 || ran.timedOut || !count || state(record.port, env)?.owner !== record.owner) throw new Error('observation');
  return Number(count);
}

async function check({ computer, port, queueRun, tree }, { env = process.env, launch = main, inspect = observe, signal, confirm,
  commonDir = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' }).trim() } = {}) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/.test(computer) || !Number.isInteger(port) || port < 1024 || port > 65535
      || !/^[a-f0-9]{64}$/.test(queueRun) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(tree)) throw new Error('arguments');
  const flags = ['--queue-computer', computer, '--queue-run', queueRun, '--port', String(port)];
  const invoke = (action, ...extra) => launch([action, ...flags, ...extra], { commonDir, env, write: () => undefined });
  const stop = async () => {
    if (await invoke('stop') !== 0 || state(port, env)) throw new Error('cleanup');
  };
  const previous = state(port, env);
  if (previous) {
    if (previous.queueRun !== queueRun || previous.computer !== computer) throw new Error('occupied');
    await stop();
  }
  let started = false;
  let stopping;
  const cancel = () => {
    if (!stopping && state(port, env)?.queueRun === queueRun) stopping = stop().then(() => true, () => false);
  };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    if (signal?.aborted) throw new Error('cancelled');
    if (await invoke('start', '--remote-only', '--checked-tree', tree) !== 0) throw new Error('launch');
    started = true;
    if (signal?.aborted) throw new Error('cancelled');
    const record = state(port, env);
    if (record?.queueRun !== queueRun || record.computer !== computer || record.port !== port || record.tree !== tree ||
        !/^[a-f0-9-]{36}$/.test(record.owner) || record.data !== `/tmp/aio-lt-queue-${record.owner}-${port}`) throw new Error('copy');
    const count = await inspect(record, env);
    if (signal?.aborted) throw new Error('cancelled');
    const operation = await confirm({ queueRun, computer, port, tree, count });
    if (signal?.aborted || operation !== 'planQueueLiveTestFixtureList' || state(port, env)?.owner !== record.owner)
      throw new Error('confirmation');
    // The worker can request this one read against this same live copy. Never evaluate its reply.
    if (count !== await inspect(record, env) || signal?.aborted) throw new Error('changed');
    return { queueRun, computer, port, tree, count };
  } finally {
    signal?.removeEventListener('abort', cancel);
    if (stopping) {
      if (!await stopping) throw new Error('cleanup');
    } else if (started || state(port, env)?.queueRun === queueRun) await stop();
  }
}

function requestConfirmation(observation, signal) {
  return new Promise((resolve, reject) => {
    const stop = () => finish(null);
    const finish = operation => {
      clearTimeout(timer);
      process.off('message', finish);
      signal.removeEventListener('abort', stop);
      if (operation) resolve(operation);
      else reject(new Error('cancelled'));
    };
    const timer = setTimeout(stop, 6 * 60_000);
    signal.addEventListener('abort', stop, { once: true });
    process.once('message', finish);
    if (process.connected) process.send(observation, error => { if (error) stop(); });
    else stop();
  });
}

if (require.main === module) {
  const [computer, port, queueRun, tree] = process.argv.slice(2);
  const cancel = new AbortController();
  process.on('SIGTERM', () => cancel.abort());
  process.on('SIGHUP', () => cancel.abort());
  process.on('disconnect', () => cancel.abort());
  if (!process.connected) process.exitCode = 1;
  else check({ computer, port: Number(port), queueRun, tree }, {
    signal: cancel.signal, confirm: observation => requestConfirmation(observation, cancel.signal),
  }).catch(error => { process.exitCode = error.message === 'cleanup' ? 4 : 1; })
    .finally(() => { if (process.connected) process.disconnect(); });
}
module.exports = { check };
