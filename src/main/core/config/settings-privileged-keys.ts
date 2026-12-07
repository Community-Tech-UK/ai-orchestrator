import type { AppSettings } from '../../../shared/types/settings.types';
import { isInstanceLinearRun } from '../../instance/lifecycle/linear-run-session-scoping';

// 2026-12-04: the privileged `aio-mcp settings` command can write and reset every setting, so there is no set of
// operator-only keys any more. James asked for it ("All of them via the CLI") and decides each change through the
// command. The safe `set_setting` / `reset_setting` MCP tools are a separate surface: their per-key tier is in
// settings-control-policy.ts and did not change. Each privileged write logs `privileged_set` / `privileged_reset` via
// `logSettingMutation`, which is a `logger.info` line, not a tamper-evident audit trail: enough for "what changed and
// when". Keys whose value depends on a check the schema cannot make are written through that check (below).

/**
 * Settings whose value depends on a check the schema cannot make, so only the service that makes the check may write
 * them: the folder links (each folder must be a real Git project on disk), the team rules (each status must exist in
 * Linear) and the Linear connection (stored as what Linear says the connector signs in as). The renderer's general write
 * would store an unchecked entry; the privileged command writes them through the same checks
 * (`privilegedSetCheckedSetting`).
 */
const CHECKED_CHANNEL_ONLY_SETTING_KEYS: ReadonlySet<string> = new Set<keyof AppSettings>([
  'planQueueLinearConnection',
  'planQueueLinearFolderLinks',
  'planQueueLinearTeams',
]);

export const isCheckedChannelOnlySettingKey = (key: string): boolean => CHECKED_CHANNEL_ONLY_SETTING_KEYS.has(key);

/** The Plan Queue's Linear settings: the connection, the folder links and the team rules. */
const PLAN_QUEUE_LINEAR_SETTING_KEYS: ReadonlySet<string> = new Set<keyof AppSettings>([
  'planQueueLinearConnection',
  'planQueueLinearFolderLinks',
  'planQueueLinearTeams',
]);

/**
 * Refuses a change the calling session may not make through the privileged command. A session working on a Linear
 * ticket may not change the Plan Queue's Linear settings: the team rules name the status that approves a ticket for
 * Harness, so changing them would approve work, which such a session must never do (`linear-run-session.ts`).
 */
export function assertCallerMayChangeSetting(instanceId: string, key: string): void {
  if (PLAN_QUEUE_LINEAR_SETTING_KEYS.has(key) && isInstanceLinearRun(instanceId)) {
    throw new Error(`This session works on a Linear ticket, so it can't change ${key}: the Plan Queue's Linear settings decide which tickets Harness may build.`);
  }
}
