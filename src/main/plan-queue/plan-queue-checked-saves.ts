/**
 * The three Plan Queue Linear settings that are saved only after a check (`planQueueLinearTeams`: each status must exist
 * in Linear; `planQueueLinearFolderLinks`: each folder must be a real Git project; `planQueueLinearConnection`: Linear is
 * asked who the connector signs in as), and the one Linear read wrapper the lists use.
 *
 * Two callers save through here: the Plan Queue page's handlers, and the privileged `aio-mcp settings set` command
 * (opened 2026-12-04; the connection 2026-12-06, when James asked for every Linear setting to be set from the command
 * line). Both go to the same services, so the command makes exactly the checks the page makes and stores nothing when one
 * fails. The command reaches this file only through a lazy import of its path, which names no Linear folder; it is
 * listed in `linear-not-agent-reachable.spec.ts` on purpose.
 */
import type { PlanQueueLinearLinkRefusal, PlanQueueLinearTeamRefusal } from '@contracts/schemas/plan-queue';
import { getLinearConnectionService } from './linear/linear-connection-singleton';
import { isLinearCallError } from './linear/linear-errors';
import { getLinearFolderLinkService } from './linear/linear-folder-links-singleton';
import { getLinearTeamRuleService } from './linear/linear-team-rules-singleton';

/** The saved list, or the plain reasons it was refused (one sentence each, with the row when there is one). */
export type CheckedSettingSaveOutcome = { saved: true } | { saved: false; reasons: string[] };

/**
 * A failed Linear read is checked again at once, as every Linear caller does, and only Harness's own words go back.
 * A Linear problem that is not one of Harness's own errors is passed on unchanged.
 */
export async function readLinearNotingFailure<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (!isLinearCallError(error)) throw error;
    if (error.code !== 'not-set-up') getLinearConnectionService().noteCallFailure();
    throw new Error(error.message);
  }
}

const reasonsOf = (refused: readonly (PlanQueueLinearTeamRefusal | PlanQueueLinearLinkRefusal)[]): string[] =>
  refused.map(({ index, reason }) => (index === null ? reason : `Row ${index + 1}: ${reason}`));

const refuse = (reason: string): CheckedSettingSaveOutcome => ({ saved: false, reasons: [reason] });

/**
 * Saves the connection the way "Yes, use it" on the page does: Linear is asked who the connector signs in as, asked
 * again, and that answer is stored, never what was sent. `null` stops using Linear, like "Stop using this connector".
 * Any other value is an object; its `connectorId` names the Harness connector, and may be left out when Harness has
 * exactly one Linear connector that can be used.
 */
async function saveConnection(value: unknown): Promise<CheckedSettingSaveOutcome> {
  const service = getLinearConnectionService();
  if (value === null) {
    service.forget();
    return { saved: true };
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    return refuse('The value must be null, or an object naming the connector, such as {"connectorId":"<id>"}.');
  }
  const named = (value as Record<string, unknown>)['connectorId'];
  if (named !== undefined && (typeof named !== 'string' || named.trim() === '')) {
    return refuse('connectorId must be the id of a Harness connector.');
  }
  const choices = service.list().connectors;
  const usable = choices.filter((choice) => choice.problem === null);
  let connectorId = typeof named === 'string' ? named.trim() : '';
  if (connectorId === '') {
    if (usable.length === 0) return refuse('Harness has no Linear connector that can be used. Add one in Settings → Connectors.');
    if (usable.length > 1) {
      return refuse(`Harness has more than one Linear connector, so name one with connectorId: ${usable.map((choice) => `${choice.name} (${choice.connectorId})`).join(', ')}.`);
    }
    connectorId = usable[0].connectorId;
  } else if (!usable.some((choice) => choice.connectorId === connectorId)) {
    const listed = choices.find((choice) => choice.connectorId === connectorId);
    return refuse(listed
      ? `The connector ${listed.name} cannot be used: ${listed.problemReason ?? 'it is not ready.'}`
      : `${connectorId} is not a Harness connector at Linear's address.`);
  }
  const shown = await service.identify(connectorId);
  await service.confirm(connectorId, shown.userId);
  return { saved: true };
}

/**
 * Saves the setting through its checked service, or stores nothing and says why. `key` is one of the three keys; any
 * other key is a bug in the caller and throws.
 */
export async function saveCheckedPlanQueueSetting(key: string, value: unknown): Promise<CheckedSettingSaveOutcome> {
  if (key === 'planQueueLinearConnection') return saveConnection(value);
  if (!Array.isArray(value)) return refuse('The value must be a list.');
  if (key === 'planQueueLinearTeams') {
    const result = await readLinearNotingFailure(() => getLinearTeamRuleService().save(value));
    return result.saved ? { saved: true } : { saved: false, reasons: reasonsOf(result.refused) };
  }
  if (key === 'planQueueLinearFolderLinks') {
    const result = await getLinearFolderLinkService().save(value);
    return result.saved ? { saved: true } : { saved: false, reasons: reasonsOf(result.refused) };
  }
  throw new Error(`${key} has no checked save.`);
}
