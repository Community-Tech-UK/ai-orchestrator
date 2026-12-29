import type { ContinuityAutomationProvenance } from './session-continuity.types';

/**
 * Save the origin and visibility of automated work. Keep a takeover explicit
 * so the autosave can replace a previously hidden state.
 */
export function automationProvenanceFromMetadata(
  metadata: Record<string, unknown> | undefined,
): ContinuityAutomationProvenance | undefined {
  const automationId = metadata?.['automationId'];
  if (automationId === undefined && metadata?.['automationHidden'] === true) {
    return { throwaway: true, ...(metadata['automationRevealed'] === true ? { revealed: true } : {}) };
  }
  if (typeof automationId !== 'string' || !automationId.trim()) return undefined;
  const automationRunId = metadata?.['automationRunId'];
  const automationSourceRunId = metadata?.['automationSourceRunId'];
  return {
    automationId,
    ...(typeof automationRunId === 'string' && automationRunId ? { automationRunId } : {}),
    ...(typeof automationSourceRunId === 'string' && automationSourceRunId ? { automationSourceRunId } : {}),
    ...(metadata?.['automationHidden'] === true ? { hidden: true } : {}),
    ...(metadata?.['automationRunSucceeded'] === true ? { runSucceeded: true } : {}),
    ...(metadata?.['automationRevealed'] === true ? { revealed: true } : {}),
  };
}

/**
 * The inverse, so History applies its own automation rules (`isAutomation`,
 * `isHiddenAutomation`) to a session rebuilt from its autosave.
 */
export function automationMetadataFromProvenance(
  provenance: ContinuityAutomationProvenance | undefined,
): Record<string, unknown> {
  if (!provenance) return {};
  if ('throwaway' in provenance) {
    return { automationHidden: true, ...(provenance.revealed === true ? { automationRevealed: true } : {}) };
  }
  if (!provenance.automationId) return {};
  return {
    automationId: provenance.automationId,
    ...(provenance.automationRunId ? { automationRunId: provenance.automationRunId } : {}),
    ...(provenance.automationSourceRunId ? { automationSourceRunId: provenance.automationSourceRunId } : {}),
    ...(provenance.hidden === true ? { automationHidden: true } : {}),
    ...(provenance.runSucceeded === true ? { automationRunSucceeded: true } : {}),
    ...(provenance.revealed === true ? { automationRevealed: true } : {}),
  };
}
