/**
 * What a Linear run's start is made from, wired to the app's real services: the Start preview, James's saved team rules,
 * the team readiness check and the connection's reason. Two callers share it, so both starts make the same checks: the
 * Plan Queue page's handlers and the `aio-mcp plan-queue start-tickets` command (`plan-queue-ticket-command-start.ts`).
 *
 * `readPreviewNotingFailure` wraps a preview read the way every Linear read is wrapped: a failed read makes the connection check
 * itself again at once, unless the failure was Harness's own refusal.
 */
import { getSettingsManager } from '../../core/config/settings-manager';
import { getLinearConnectionService } from './linear-connection-singleton';
import { isLinearCallError } from './linear-errors';
import { getLinearPreviewService } from './linear-preview-singleton';
import { isLinearDiscoveryFailure } from './linear-ticket-reader';
import { getLinearTeamRuleService } from './linear-team-rules-singleton';

const HARNESS_OWN_REFUSALS = new Set(['not-set-up', 'not-linked', 'broken-link', 'connection-paused', 'call-limit']);

export function linearStartSources() {
  const connection = getLinearConnectionService();
  const teams = getLinearTeamRuleService();
  return {
    preview: getLinearPreviewService(),
    readTeams: () => getSettingsManager().getAll().planQueueLinearTeams ?? [],
    isTeamReady: (teamId: string) => teams.isTeamReady(teamId),
    connectionReason: () => connection.reasonToHold(),
  };
}

export async function readPreviewNotingFailure<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    // A text read fails with the call's own error; a list read, with the discovery's, which wraps it.
    if (isLinearCallError(error) && error.code !== 'not-set-up') getLinearConnectionService().noteCallFailure();
    if (isLinearDiscoveryFailure(error) && !HARNESS_OWN_REFUSALS.has(error.code)) getLinearConnectionService().noteCallFailure();
    throw error;
  }
}
