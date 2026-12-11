/**
 * WS13 hardened mode: configure the Seatbelt jail on a freshly built adapter.
 *
 * Split out of `adapter-factory.ts`. The per-instance hardened flag and the
 * provider allow-list are checked there; this module decides the writable
 * roots the jail grants.
 */

import { mkdirSync } from 'node:fs';
import { isLegacyAccountProfileId } from '../../../shared/types/provider-account.types';
import { getLogger } from '../../logging/logger';
import { getInstanceExtraWritableRoots, isInstanceHardened } from '../../instance/lifecycle/hardened-mode-scoping';
import { defaultHardenedWritableRoots, providerHardenedWritableRoots } from '../../sandbox/seatbelt';
import type { CliAdapter, UnifiedSpawnOptions } from './adapter-factory.types';
import { BaseCliAdapter } from './base-cli-adapter';
import { ClaudeCliAdapter } from './claude-cli-adapter';

/**
 * Codex's own sandbox mode. A hardened session already runs inside Harness's Seatbelt jail, and
 * macOS refuses a sandbox inside a sandbox, so Codex's `read-only` wrapper made every command
 * exit 71 (LT-1200). The jail is the only sandbox there; a non-YOLO one stays read-only because
 * `configureHardenedAdapter` leaves the working directory out of the jail's writable roots.
 */
export function codexSandboxMode(options: UnifiedSpawnOptions): 'danger-full-access' | 'read-only' {
  return options.yoloMode || isInstanceHardened(options.instanceId) ? 'danger-full-access' : 'read-only';
}

export function configureHardenedAdapter(
  adapter: CliAdapter,
  cliType: string,
  options: UnifiedSpawnOptions,
): void {
  if (!(adapter instanceof BaseCliAdapter)) {
    // Remote adapters spawn on a worker node, outside the local Seatbelt choke point. FAIL CLOSED.
    throw new Error(
      'Hardened mode is not supported for remote instances (Phase A is local macOS only).',
    );
  }
  // Account-pool homes live under Electron userData, outside the legacy
  // default roots. Only a resolved derived Claude route may add its exact
  // home; an arbitrary ambient or caller-supplied CLAUDE_CONFIG_DIR cannot.
  const derivedClaudeRoute = adapter instanceof ClaudeCliAdapter
    && options.accountRoute
    && !isLegacyAccountProfileId(options.accountRoute.profileId);
  const derivedClaudeHome = derivedClaudeRoute
    ? adapter.getConfig().env?.['CLAUDE_CONFIG_DIR']
    : undefined;
  if (derivedClaudeRoute && !derivedClaudeHome) {
    throw new Error('Hardened Claude account profile has no resolved config home; refusing to spawn.');
  }
  // A routed Copilot adapter pins COPILOT_HOME to its validated per-account
  // home (resolveCopilotProfileHome). An unrouted one uses ~/.copilot, which
  // is already a default root.
  const copilotHome = cliType === 'copilot' ? adapter.getConfig().env?.['COPILOT_HOME'] : undefined;
  const browserLogDirectory = options.browserGatewayMcp?.logDirectory;
  if (browserLogDirectory) {
    try {
      // Create ancestors in the parent before the jail is applied: a subpath
      // grant alone cannot create the browser-forwarders parent on first use.
      mkdirSync(browserLogDirectory, { recursive: true, mode: 0o700 });
    } catch {
      getLogger('HardenedAdapterConfig').warn('Could not prepare the browser forwarder log directory');
    }
  }
  adapter.configureHardenedMode({
    writableRoots: [
      // A non-YOLO Codex session is read-only. The jail is its only sandbox (see `createCodexAdapter`),
      // so the working directory gets no write grant; the check is the jail, not Codex's own wrapper.
      ...defaultHardenedWritableRoots(cliType === 'codex' && !options.yoloMode ? undefined : options.workingDirectory),
      ...providerHardenedWritableRoots(cliType),
      ...(derivedClaudeHome ? [derivedClaudeHome] : []),
      ...(copilotHome ? [copilotHome] : []),
      // The bridge inherits the CLI jail. Its persistent log sink lives under
      // userData, outside the default roots; grant only this session's folder.
      ...(browserLogDirectory ? [browserLogDirectory] : []),
      // Session-scoped allow-and-retry grants (WS13 slice 3).
      ...getInstanceExtraWritableRoots(options.instanceId),
    ],
  });
}
