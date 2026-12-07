/**
 * Grok Build adapter factory. Split out of adapter-factory.ts (which
 * re-exports it) to keep that file under its size ceiling.
 */

import { AcpCliAdapter } from './acp-cli-adapter';
import { resolveAcpStallWarningMs } from './acp-prompt-timeout-policy';
import { normalizeModelForProvider } from '../../../shared/types/provider.types';
import { getPermissionRegistry } from '../../orchestration/permission-registry';
import { getProviderConcurrencyLimiter } from '../provider-concurrency-limiter';
import { buildBrowserGatewayAcpMcpServers } from '../../browser-gateway/browser-mcp-config';
import { buildChromeDevtoolsAcpMcpServers } from '../../browser-gateway/chrome-devtools-mcp-config';
import { buildMobileMcpAcpMcpServers } from '../../browser-gateway/mobile-mcp-config';
import type { UnifiedSpawnOptions } from './adapter-factory.types';
import { buildStaticMcpServersAcpMcpServers } from './static-mcp-acp-config';
import { assertNoGrokLinearPlugins, GROK_LINEAR_RUN_ENV, GrokLinearServerWatch } from './grok-linear-run';
import { isInstanceLinearRun } from '../../instance/lifecycle/linear-run-session-scoping';
import {
  buildAcpPermissionContext,
  buildInlineMcpServersAcpMcpServers,
  extendEnvWithRtk,
  mergeAcpMcpServers,
  mergeSpawnEnv,
  withBrowserGatewayProvider,
} from './adapter-spawn-helpers';

/**
 * Creates a Grok Build CLI adapter via ACP (`grok agent stdio`).
 *
 * Model and reasoning effort are global flags on `grok agent` (before the
 * `stdio` subcommand). `--always-approve` matches yolo / unattended runs so
 * `session/request_permission` does not block the turn.
 */
export function createGrokAdapter(options: UnifiedSpawnOptions): AcpCliAdapter {
  const browserGatewayMcpServers = options.browserGatewayMcp
    ? buildBrowserGatewayAcpMcpServers(
        withBrowserGatewayProvider(options.browserGatewayMcp, 'grok'),
      )
    : [];
  const chromeDevtoolsMcpServers = options.chromeDevtoolsMcp
    ? buildChromeDevtoolsAcpMcpServers(options.chromeDevtoolsMcp)
    : [];
  const mobileMcpServers = options.mobileMcp
    ? buildMobileMcpAcpMcpServers(options.mobileMcp)
    : [];
  const inlineMcpServers = buildInlineMcpServersAcpMcpServers(options.mcpConfig);
  // Static, user-managed servers from config/mcp-servers.json (lsp, imap, …) —
  // the same file Claude consumes via --mcp-config and Codex via TOML.
  const staticMcpServers = buildStaticMcpServersAcpMcpServers(options.mcpConfig);
  const agentArgs: string[] = ['agent'];
  // Normalized at the spawn boundary, not only at session-create: wake/restart/
  // resume rebuild spawn options from the persisted `instance.currentModel`, and
  // an id xAI has retired fails the spawn outright ("unknown model id", exit 1).
  // Only an EXPLICIT model is normalized — absent one, `-m` stays off so the CLI
  // picks its own default rather than us pinning the last id we hard-coded.
  const requestedModel = options.model?.trim()
    ? normalizeModelForProvider('grok', options.model)?.trim()
    : undefined;
  if (requestedModel && requestedModel.toLowerCase() !== 'auto') {
    agentArgs.push('-m', requestedModel);
  }
  const effort = options.reasoningEffort?.trim();
  if (effort && effort !== 'none' && effort !== 'workflow') {
    const mapped =
      effort === 'minimal' ? 'low'
        : effort === 'xhigh' || effort === 'max' ? 'high'
          : effort;
    if (mapped === 'low' || mapped === 'medium' || mapped === 'high') {
      agentArgs.push('--reasoning-effort', mapped);
    }
  }
  if (options.yoloMode !== false) {
    agentArgs.push('--always-approve');
  }
  agentArgs.push('stdio');
  const env = mergeSpawnEnv(options);
  extendEnvWithRtk(env, options.rtk);
  const workingDirectory = options.workingDirectory ?? process.cwd();
  // A session working on a Linear ticket gets no Linear tools (`grok-linear-run.ts`).
  const linearWatch = isInstanceLinearRun(options.instanceId) ? new GrokLinearServerWatch() : null;
  if (linearWatch) Object.assign(env, GROK_LINEAR_RUN_ENV);
  return new AcpCliAdapter({
    adapterName: 'grok-acp',
    command: 'grok',
    args: agentArgs,
    workingDirectory,
    sessionId: options.sessionId,
    resume: options.resume,
    ...(Object.keys(env).length > 0 ? { env } : {}),
    mcpServers: mergeAcpMcpServers(
      options.mcpServers,
      inlineMcpServers,
      staticMcpServers,
      browserGatewayMcpServers,
      chromeDevtoolsMcpServers,
      mobileMcpServers,
    ),
    model: options.model,
    systemPrompt: options.systemPrompt,
    rtkEnabled: Boolean(options.rtk?.enabled && options.rtk.binaryPath),
    timeout: options.timeout,
    stallWarningMs: resolveAcpStallWarningMs(Boolean(options.childId)),
    permissionRegistry: getPermissionRegistry(),
    permissionContext: buildAcpPermissionContext(options, 'grok'),
    concurrencyLimiter: getProviderConcurrencyLimiter(),
    concurrencyKey: 'grok',
    concurrencyAcquireTimeoutMs: 60_000,
    ...(linearWatch ? {
      prepareSpawn: async () => {
        linearWatch.reset();
        await assertNoGrokLinearPlugins({ command: 'grok', workingDirectory, env });
        return () => undefined;
      },
      onAgentNotification: (method: string, params: unknown) => linearWatch.observe(method, params),
      beforeProviderPrompt: async () => linearWatch.assertClosed(),
    } : {}),
    ...(options.concurrencyPriority === 'overflow' ? { concurrencyPriority: 'overflow' as const } : {}),
  });
}
