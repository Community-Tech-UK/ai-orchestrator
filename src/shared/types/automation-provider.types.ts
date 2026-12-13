import { providerToolName } from '../display-names';

/**
 * Provider ids that the app's automatic-selection machinery can choose between,
 * and their display labels (each one the tool's shared name).
 *
 * This is the vocabulary of `providersExcludedFromAutomation`: the union of every
 * provider that appears in an automatic preference list (`resolveCliType`'s
 * fallback priority, the scaffolding and magic-prompt preferences, the consensus
 * and verification fan-outs, and the ping-pong reviewer pool). It is deliberately
 * wider than `REMOTE_REVIEWER_PROVIDER_IDS`, which covers reviewers only.
 *
 * Ids are the CLI detection names, not the reviewer vocabulary.
 */
export const AUTOMATION_PROVIDER_IDS = [
  'claude', 'codex', 'antigravity', 'copilot', 'cursor', 'grok', 'opencode', 'ollama',
] as const;

export type AutomationProviderId = typeof AUTOMATION_PROVIDER_IDS[number];

export const AUTOMATION_PROVIDER_DEFINITIONS: readonly {
  id: AutomationProviderId;
  label: string;
}[] = AUTOMATION_PROVIDER_IDS.map((id) => ({ id, label: providerToolName(id) }));
