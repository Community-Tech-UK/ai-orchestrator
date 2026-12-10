import { WorkerAgent } from './worker-agent';
import {
  DEFAULT_CONFIG_PATH,
  getConfiguredCoordinatorUrl,
  loadWorkerConfig,
  resolveConfigPath,
} from './worker-config';
import { parseServiceArgs, runServiceCommand } from './cli/service-cli';
import { runPairCommand } from './cli/pair-cli';
import { runUpdateConnectionCommand } from './cli/update-connection-cli';
import {
  parseInstallAgentArgs,
  reportHostReadiness,
  runInstallAgent,
  runUninstallAgent,
} from './cli/install-agent-cli';
import { runBrowserExtensionNativeHost } from '../main/browser-gateway/browser-extension-native-host';
import { AUTOMATION_RESULT_SUBCOMMAND, runAutomationResultMcp } from './worker-automation-result';
import { installWorkerFileLogging } from './worker-file-logger';
import { previousChildPidFromEnv, runWorkerSupervisor } from './worker-supervisor';
import { acquireSingleInstanceLock } from './single-instance-lock';
import { WorkerConnectionStatusWriter } from './worker-connection-status';
import { captureRuntimeVitals, startRuntimeVitalsLogging } from './worker-runtime-vitals';
import { startHostHealthSampling } from './host-health-sampler';
import { runWorkerSelfCheck, startWorkerSelfUpdate } from './worker-self-update-wiring';
import { waitForPairing } from './wait-for-pairing';

const SUPERVISE_FLAG = '--supervise';

async function main(): Promise<void> {
  let argv = process.argv.slice(2);
  if (argv[0] === '--self-check') {
    // The self-updater runs this on a freshly built bundle before swapping it
    // in. Reaching here proves the whole module graph loads; no side effects.
    process.exit(runWorkerSelfCheck(argv));
  }
  if (argv[0] === 'native-host') {
    await runBrowserExtensionNativeHost();
    return;
  }
  if (argv[0] === AUTOMATION_RESULT_SUBCOMMAND) {
    await runAutomationResultMcp();
    return;
  }

  if (argv[0] === 'update-connection') {
    // Launchers append this flag even for commands. Never start a supervisor
    // or load/persist worker defaults during an offline connection update.
    process.exit(runUpdateConnectionCommand(argv.slice(1).filter((arg) => arg !== SUPERVISE_FLAG)));
  }

  if (argv[0] === 'install-agent') {
    process.exit(await runInstallAgent(parseInstallAgentArgs(argv.slice(1))));
  }
  if (argv[0] === 'uninstall-agent') {
    process.exit(await runUninstallAgent());
  }
  if (argv[0] === 'check-host') {
    await reportHostReadiness((line) => console.log(line));
    process.exit(0);
  }

  if (argv[0] === 'pair') {
    // The launcher scripts append --supervise to whatever the user typed, so a
    // `start-worker.sh pair "<link>"` carries it through to here. The pair
    // parser rejects unknown `--` options outright, and supervision is not a
    // pair concern anyway — it is re-added below once pairing succeeds.
    const result = await runPairCommand(argv.slice(1).filter((a) => a !== SUPERVISE_FLAG));
    if (!result.startWorker) {
      process.exit(result.exitCode);
    }
    argv = ['--config', result.configPath, SUPERVISE_FLAG];
  }

  const cmd = parseServiceArgs(argv);

  if (cmd && cmd.kind !== 'run') {
    const code = await runServiceCommand(cmd);
    process.exit(code);
  }

  const serviceMode = cmd?.kind === 'run';

  // Supervisor mode: a thin parent that keeps the real worker alive across
  // crashes. Only meaningful outside service mode — WinSW/launchd/systemd already
  // supervise. The Windows Startup launcher runs `node index.js --supervise`.
  if (!serviceMode && argv.includes(SUPERVISE_FLAG)) {
    // Own log file: the supervised child also installs file logging, and two
    // processes appending to one path keep independent size counters, so they
    // would race each other's rotation. Splitting them also makes the restart
    // history readable on its own — "did it come back?" is the first question
    // after a worker disappears.
    installWorkerFileLogging({ fileName: 'worker-supervisor.log' });
    const childArgs = argv.filter((a) => a !== SUPERVISE_FLAG);
    const code = await runWorkerSupervisor({ childArgs });
    process.exit(code);
  }

  // Always-on file logging in non-service mode. Service mode redirects stdout to
  // the WinSW/launchd logpath already, so installing here would double-log.
  if (!serviceMode) {
    installWorkerFileLogging();
  }

  const configPath = serviceMode
    ? resolveConfigPath(true)
    : argv.includes('--config')
      ? argv[argv.indexOf('--config') + 1]
      : undefined;

  const activeConfigPath = configPath ?? DEFAULT_CONFIG_PATH;
  let config = loadWorkerConfig(activeConfigPath);
  // Tells Harness's Worker Mode page how this worker is doing (connecting,
  // connected, cannot reach the main Harness, refused). Written only once this
  // process holds the lock below: otherwise the report is the live worker's.
  const connectionStatus = new WorkerConnectionStatusWriter(activeConfigPath, config.nodeId, {
    secrets: () => [config.authToken, config.nodeToken, config.recoveryToken],
    heartbeatIntervalMs: config.heartbeatIntervalMs,
  });

  // Single-instance guard: a second worker for the same node id would register
  // under the same identity and evict the primary's coordinator socket in a
  // flap storm that fails in-flight work. Detect the live primary and exit
  // cleanly instead of connecting.
  const lockKey = (): string => `${config.namespace}:${config.nodeId}`;
  let lock = acquireSingleInstanceLock({
    key: lockKey(),
    exitedHolderPid: previousChildPidFromEnv(process.env),
  });
  if (!lock) {
    console.warn(
      `[WorkerAgent] Another worker is already running for node "${config.nodeId}" — exiting`,
    );
    process.exit(0);
  }
  if (!getConfiguredCoordinatorUrl(config)) {
    // Unpaired: wait for `aio-worker pair` to write an address rather than
    // exiting into a restart loop. Pairing keeps the node id; a new namespace
    // changes the lock key, so take the lock under the new one.
    const waitingKey = lockKey();
    const waitingLock = lock;
    const stopWaiting = (): void => {
      waitingLock.release();
      process.exit(0);
    };
    process.once('SIGTERM', stopWaiting);
    process.once('SIGINT', stopWaiting);
    config = await waitForPairing({ configPath: activeConfigPath, status: connectionStatus });
    process.off('SIGTERM', stopWaiting);
    process.off('SIGINT', stopWaiting);
    if (lockKey() !== waitingKey) {
      lock.release();
      lock = acquireSingleInstanceLock({ key: lockKey() });
      if (!lock) {
        console.warn(`[WorkerAgent] Another worker is already running for node "${config.nodeId}" — exiting`);
        process.exit(0);
      }
    }
  }
  const heldLock = lock;

  console.log(`Worker node "${config.name}" (${config.nodeId})`);
  console.log(`Connecting to coordinator at ${getConfiguredCoordinatorUrl(config)}...`);

  // Exit forensics. A worker that vanishes silently is impossible to diagnose
  // after the fact: on 2026-09-03 this process stopped mid-log-line and stayed
  // dead for 23 hours with no shutdown line, no crash handler line and no
  // Windows error record. These handlers make the next occurrence self-
  // describing — if a final line IS present the exit ran JavaScript (and names
  // the cause), and if it is ABSENT the process was hard-killed from outside
  // (TerminateProcess / V8 fatal abort), which is itself the answer.
  //
  // `exit` handlers must be synchronous; the file logger uses appendFileSync,
  // so the line is on disk before the process goes.
  process.on('exit', (code) => {
    // Release FIRST. The log line below goes through the patched console, which
    // re-throws whatever the mirrored write throws (a torn-down stdout during
    // exit can raise ERR_STREAM_DESTROYED) — and a throw here would skip the
    // release the previous handler always performed.
    heldLock.release();
    try {
      console.warn(
        `[WorkerAgent] process exiting ${JSON.stringify({
          code,
          ...captureRuntimeVitals(),
        })}`,
      );
    } catch {
      // Nothing useful left to do on the way out.
    }
  });

  const agent = new WorkerAgent(config, activeConfigPath, connectionStatus, serviceMode);

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n${signal} received — shutting down...`);
    await agent.disconnect();
    heldLock.release();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  // Windows delivers SIGHUP when the owning console window is closed and
  // SIGBREAK on Ctrl+Break. The worker is a child of a long-lived `cmd /K`
  // console, so "someone closed the window" is a live failure mode — without
  // these it exits with no record at all.
  process.on('SIGHUP', () => void shutdown('SIGHUP'));
  process.on('SIGBREAK', () => void shutdown('SIGBREAK'));

  // Resource trend, so a future silent death can be attributed to (or cleared
  // of) heap exhaustion from the last line written before the gap.
  startRuntimeVitalsLogging();
  // Windows only: rolling network-port and handle usage, so the next drop can
  // be traced to the process that starved the host.
  startHostHealthSampling();

  // Survive our own bugs. A worker with no supervision that hits an
  // uncaughtException / unhandledRejection would exit and stay dead until the
  // user logs in again. Log it (the file logger captures it for a post-mortem)
  // and tear the socket down so the reconnect loop takes over, instead of dying.
  // The `--supervise` parent is the backstop if the process still exits.
  process.on('uncaughtException', (err) => {
    console.error('[WorkerAgent] uncaughtException — recovering, not exiting:', err);
    if (!shuttingDown) {
      agent.handleFatalProcessError();
    }
  });
  process.on('unhandledRejection', (reason) => {
    console.error('[WorkerAgent] unhandledRejection — recovering, not exiting:', reason);
    if (!shuttingDown) {
      agent.handleFatalProcessError();
    }
  });

  try {
    await agent.connect();
  } catch (error) {
    connectionStatus.set('failed', {
      message: 'The worker hit an internal error while connecting and stopped.',
    });
    throw error;
  }
  console.log('Worker agent started. Listening for work.');

  startWorkerSelfUpdate({
    agent,
    config,
    configPath: activeConfigPath,
    serviceMode,
    onRestart: async () => {
      shuttingDown = true;
      await agent.disconnect();
      heldLock.release();
    },
  });
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
