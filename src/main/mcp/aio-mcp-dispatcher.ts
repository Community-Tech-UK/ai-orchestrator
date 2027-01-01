/**
 * `aio-mcp` SEA Dispatcher — entrypoint baked into the Node SEA binary.
 *
 * The single binary `aio-mcp` shipped via `extraResources` replaces all four
 * spawn sites that used to launch the Harness Electron binary with
 * `ELECTRON_RUN_AS_NODE=1`:
 *
 *   `aio-mcp orchestrator-tools`   thin stdio forwarder → OrchestratorToolsRpcServer
 *   `aio-mcp codemem`              thin stdio forwarder → CodememRpcServer
 *   `aio-mcp browser-gateway`      thin stdio forwarder → BrowserGatewayRpcServer
 *   `aio-mcp computer-use`         thin stdio forwarder → DesktopGatewayRpcServer
 *   `aio-mcp native-host`          Chrome native-messaging host → BrowserGatewayRpcServer
 *
 * None of these forwarders import `better-sqlite3` (or any other native
 * module). The whole point of the dispatcher is to keep the SEA blob pure
 * JS so it loads cleanly under vanilla Node — which in turn lets us re-set
 * the `RunAsNode` Electron fuse to `false` in scripts/set-electron-fuses.js
 * without breaking any of the integrations.
 */

import { runOrchestratorToolsForwarder } from './orchestrator-tools-mcp-forwarder-runtime';
import { runCodememForwarder } from '../codemem/codemem-mcp-forwarder';
import { runBrowserMcpForwarder } from '../browser-gateway/browser-mcp-stdio-server';
import { runDesktopMcpForwarder } from '../desktop-gateway/desktop-mcp-stdio-server';
import { runBrowserExtensionNativeHost } from '../browser-gateway/browser-extension-native-host';
import { runRemoteNodesCli } from './remote-nodes-cli';
import { runReleaseReadinessCli } from './release-readiness-cli';
import { runSettingsCli } from './settings-cli';
import { runLocalAiCli } from './local-ai-cli';
import { runBrowserCredentialsCli } from './browser-credentials-cli';
import { runCopilotAccountCli } from './copilot-account-cli';
import { runLoopCli } from './loop-cli';
import { runPlanQueueCli } from './plan-queue-cli';
import { runConnectorForwarder } from './connector-forwarder';
import { runPauseCli } from './pause-cli';
import { runAboutCli, runCostHistoryCli } from './app-maintenance-cli';
import { runMicrosoft365Cli } from './microsoft365-cli';
import { runAdminActionCli } from './admin-action-cli';
import { runHomeBaseCli } from './home-base-cli';
import { runEmailWatchCli } from './email-watch-cli';
import { runSessionCli } from './session-cli';

type AioMcpRunner = (argv: readonly string[]) => Promise<void>;

const SUBCOMMANDS = {
  'orchestrator-tools': (() => runOrchestratorToolsForwarder()) as AioMcpRunner,
  codemem: (() => runCodememForwarder()) as AioMcpRunner,
  'browser-gateway': (() => runBrowserMcpForwarder()) as AioMcpRunner,
  'computer-use': (() => runDesktopMcpForwarder()) as AioMcpRunner,
  'native-host': (() => runBrowserExtensionNativeHost()) as AioMcpRunner,
  'remote-nodes': runRemoteNodesCli,
  'release-readiness': runReleaseReadinessCli,
  settings: runSettingsCli,
  'local-ai': runLocalAiCli,
  'browser-credentials': runBrowserCredentialsCli,
  'copilot-account': runCopilotAccountCli,
  loop: runLoopCli,
  'plan-queue': runPlanQueueCli,
  pause: runPauseCli,
  about: runAboutCli,
  'cost-history': runCostHistoryCli,
  connector: runConnectorForwarder,
  microsoft365: runMicrosoft365Cli,
  'admin-action': runAdminActionCli,
  'home-base': runHomeBaseCli,
  'email-watch': runEmailWatchCli,
  session: runSessionCli,
} as const;

export type AioMcpSubcommand = keyof typeof SUBCOMMANDS;

export function isAioMcpSubcommand(value: unknown): value is AioMcpSubcommand {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(SUBCOMMANDS, value);
}

export async function runAioMcpDispatcher(argv: readonly string[]): Promise<number> {
  const subcommand = argv[2];
  if (!subcommand || subcommand === '--help' || subcommand === '-h') {
    process.stderr.write(formatHelp());
    return subcommand ? 0 : 1;
  }
  if (!isAioMcpSubcommand(subcommand)) {
    process.stderr.write(
      `aio-mcp: unknown subcommand "${subcommand}"\n${formatHelp()}`,
    );
    return 2;
  }
  try {
    await SUBCOMMANDS[subcommand](argv.slice(3));
    return 0;
  } catch (error) {
    process.stderr.write(
      `aio-mcp ${subcommand} failed: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 1;
  }
}

function formatHelp(): string {
  return [
    'Usage: aio-mcp <subcommand>',
    '',
    'Subcommands:',
    '  orchestrator-tools  Stdio MCP forwarder for orchestrator-tools (git_batch_pull)',
    '  codemem             Stdio MCP forwarder for codemem (LSP/symbol search)',
    '  browser-gateway     Stdio MCP forwarder for browser-gateway',
    '  computer-use        Stdio MCP forwarder for desktop Computer Use',
    '  native-host         Chrome native-messaging host for the browser extension',
    '  remote-nodes        Print the safe remote worker roster, or pair a new worker (pair)',
    '  release-readiness   Build release readiness report from evidence JSON',
    '  settings            Inspect and repair app settings through the parent app',
    '  local-ai            Discover, enrol, inspect, check, rename and retire Local AI targets',
    '  browser-credentials Request approval to use a saved login; manage fill grants',
    '  copilot-account     Inspect Copilot profiles and workspace routing',
    '  loop                List parked loops, resume one or close one',
    '  plan-queue          List, resume or move runs, resume or discard set-aside jobs, read Queue health',
    '  pause               Check, hold or release new work; outside a session, pause, restart or resume Harness',
    '  about               Print the running build and database migration levels (Settings > Health > About)',
    '  cost-history        Check, run or undo the Claude cost history restoration (the Costs page card)',
    '  session             Switch provider, model or account, send a follow-up, set Auto-approve or manage temporary checks',
    '  connector           Connect a session to an assigned connector',
    '  microsoft365        Ask James to approve adding a Microsoft 365 account connector, or renaming one',
    '  admin-action        Ask James to approve one allow-listed administrator action on his test Mac or Windows PC',
    '  home-base           Pair with another Harness, start and check sessions there, or print a one-time pairing code on a home base',
    '  email-watch         On the computer that reads the mail: list, add and try out email folders and rules',
    '',
  ].join('\n');
}

// `process.argv` from Node: [nodeBinary, scriptPath, ...args]. Inside the SEA
// the script path is replaced with the SEA binary path — same shape either way,
// so argv[2] is consistently the subcommand.
if (require.main === module) {
  void runAioMcpDispatcher(process.argv).then((code) => {
    // Let pending stdout/stderr writes drain, including pipes under backpressure,
    // then exit so a handle a subcommand left open cannot hang the CLI.
    process.exitCode = code;
    process.stdout.write('', () => process.stderr.write('', () => process.exit(code)));
  });
}
