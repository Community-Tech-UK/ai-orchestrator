import type { AppSettings } from '../../../shared/types/settings.types';

// 2026-12-04: the privileged `aio-mcp settings` command can write and reset every setting, so there is no set of
// operator-only keys any more. James asked for it ("All of them via the CLI") and decides each change through the
// command. The safe `set_setting` / `reset_setting` MCP tools are a separate surface: their per-key tier is in
// settings-control-policy.ts and did not change. Each privileged write logs `privileged_set` / `privileged_reset` via
// `logSettingMutation`, which is a `logger.info` line, not a tamper-evident audit trail: enough for "what changed and
// when". Keys whose value depends on a check the schema cannot make are written through that check (below).

/**
 * Settings whose value depends on a check the schema cannot make, so only the service that makes the check may write
 * them: the folder links (each folder must be a real Git project on disk) and the team rules (each status must exist in
 * Linear). The renderer's general write would store an unchecked entry; the privileged command writes them through the
 * same checks (`privilegedSetCheckedSetting`).
 */
const CHECKED_CHANNEL_ONLY_SETTING_KEYS: ReadonlySet<string> = new Set<keyof AppSettings>(['planQueueLinearFolderLinks', 'planQueueLinearTeams']);

export const isCheckedChannelOnlySettingKey = (key: string): boolean => CHECKED_CHANNEL_ONLY_SETTING_KEYS.has(key);
