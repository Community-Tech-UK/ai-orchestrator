/**
 * The three Plan Queue Linear settings that are saved only after a check (`planQueueLinearTeams`: each status must exist
 * in Linear; `planQueueLinearFolderLinks`: each folder must be a real Git project and, from the command, each project one
 * Linear lists; `planQueueLinearConnection`: Linear is asked who the connector signs in as), and the one Linear read
 * wrapper the lists use.
 *
 * The one caller is the privileged `aio-mcp settings set` command (opened 2026-12-04; the connection 2026-12-06, when
 * James asked for every Linear setting to be set from the command line). It saves through the same services the Plan
 * Queue page's handlers call directly, so it makes every check the page makes and stores nothing when one fails. It also
 * checks each linked project against Linear's own list, which the page needs no check for because it offers only
 * projects from that list (2026-12-07, after a link saved with a short name like `P-ORC-25` left no tickets to start).
 * The command reaches this file only through a lazy import of its path, which names no Linear folder; it is listed in
 * `linear-not-agent-reachable.spec.ts` on purpose.
 */
import { PlanQueueLinearFolderLinkSchema, type PlanQueueLinearLinkRefusal, type PlanQueueLinearTeamRefusal } from '@contracts/schemas/plan-queue';
import { getLinearConnectionService } from './linear/linear-connection-singleton';
import { isLinearCallError } from './linear/linear-errors';
import { getLinearFolderLinkService } from './linear/linear-folder-links-singleton';
import { listLinearProjectChoices } from './linear/linear-project-list';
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

/** At most this many of a team's projects are named in a refusal. */
const PROJECTS_NAMED = 20;

/**
 * The page offers only the projects Linear lists, so a link it saves names each by Linear's own id and team. The command
 * is given them as typed, so each is checked against Linear's list first: a link saved with a project's short name
 * (P-ORC-25) matched none of that project's tickets (7 December 2026). A row the schema refuses is left to the service.
 */
async function unknownProjects(rows: readonly unknown[]): Promise<string[]> {
  const links = rows.flatMap((row, index) => {
    const parsed = PlanQueueLinearFolderLinkSchema.safeParse(row);
    return parsed.success ? [{ index, link: parsed.data }] : [];
  });
  if (links.length === 0) return [];
  const { teams } = await readLinearNotingFailure(() => listLinearProjectChoices());
  return links.flatMap(({ index, link }) => [...(link.privateProject ? [link.privateProject] : []), ...link.clientProjects].flatMap((project) => {
    const team = teams.find((candidate) => candidate.teamId === project.teamId);
    if (!team) return [`Row ${index + 1}: Linear lists no project in a team with the id ${project.teamId}.`];
    if (!team.projects.some((listed) => listed.id === project.id)) {
      const named = team.projects.slice(0, PROJECTS_NAMED).map((listed) => `${listed.name} (${listed.id})`).join(', ');
      return [`Row ${index + 1}: ${project.id} is not the id of a Linear project in ${team.teamKey}. Use one of: ${named}.`];
    }
    return team.teamKey === project.teamKey ? [] : [`Row ${index + 1}: that team is ${team.teamKey} in Linear, not ${project.teamKey}.`];
  }));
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
    const unknown = await unknownProjects(value);
    if (unknown.length > 0) return { saved: false, reasons: unknown };
    const result = await getLinearFolderLinkService().save(value);
    return result.saved ? { saved: true } : { saved: false, reasons: reasonsOf(result.refused) };
  }
  throw new Error(`${key} has no checked save.`);
}
