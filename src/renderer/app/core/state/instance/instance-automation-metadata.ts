import type { StateUpdate } from '../../services/update-batcher.service';

/** A review can be marked hidden after creation. A takeover always keeps it visible. */
export function withAutomationVisibility(
  metadata: Record<string, unknown> | undefined,
  update: Pick<StateUpdate, 'automationHidden' | 'automationRevealed'>,
): Record<string, unknown> | undefined {
  const hide = update.automationHidden === true && metadata?.['automationHidden'] !== true;
  const reveal = update.automationRevealed === true && metadata?.['automationRevealed'] !== true;
  if (!hide && !reveal) return metadata;
  return {
    ...metadata,
    ...(hide ? { automationHidden: true } : {}),
    ...(reveal ? { automationRevealed: true } : {}),
  };
}
