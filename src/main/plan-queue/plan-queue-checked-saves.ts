/**
 * The two Plan Queue Linear settings that are saved only after a check (`planQueueLinearTeams`: each status must exist
 * in Linear; `planQueueLinearFolderLinks`: each folder must be a real Git project), and the one Linear read wrapper
 * both callers use.
 *
 * Two callers save through here: the Plan Queue page's handlers, and the privileged `aio-mcp settings set` command
 * (opened 2026-12-04). Both go to the same services, so the command makes exactly the checks the page makes and stores
 * nothing when one fails. The command reaches this file only through a lazy import of its path, which names no Linear
 * folder; it is listed in `linear-not-agent-reachable.spec.ts` on purpose.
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

/**
 * Saves the whole list through its checked service, or stores nothing and says why. `key` is one of the two keys; any
 * other key is a bug in the caller and throws.
 */
export async function saveCheckedPlanQueueSetting(key: string, value: unknown): Promise<CheckedSettingSaveOutcome> {
  if (!Array.isArray(value)) return { saved: false, reasons: ['The value must be a list.'] };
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
