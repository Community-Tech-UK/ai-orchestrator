import { z } from 'zod';
import type { ClosedSettingsToolPolicy } from './settings-control-policy';

interface PolicyBuilders {
  readOnly: (restartRequired?: boolean, schema?: z.ZodType<unknown>) => ClosedSettingsToolPolicy;
}

/**
 * Policy group for the agent-operated setup powers and the home-base switches (1 Dec 2026). Every key is read-only on
 * the safe `set_setting` tool, so an agent cannot switch a power on through it. Since 2 Dec 2026 they are no longer in
 * PRIVILEGED_CLI_OPERATOR_ONLY_KEYS: James can have a session switch one with `aio-mcp settings set`. A GitHub login
 * name is at most 39 characters of letters, digits and single hyphens; empty switches that power off.
 */
export function createAgentSetupSettingsPolicy({ readOnly }: PolicyBuilders) {
  return {
    agentDeviceSignInGithubAccount: readOnly(false, z.string().regex(/^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)?$/)),
    agentAdminActionsEnabled: readOnly(),
    agentSafeRestartEnabled: readOnly(),
    agentSettingProposalsEnabled: readOnly(),
    homeBasePairingEnabled: readOnly(),
    homeBaseOperatorEnabled: readOnly(),
  };
}
