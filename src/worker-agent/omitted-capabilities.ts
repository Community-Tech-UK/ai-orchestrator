/**
 * A disposable worker can leave some Codex policy capabilities out of what it advertises, so it looks like an older
 * worker build to the coordinator. That is the only way to see the controller's "update the worker" refusal
 * (`assertRemoteCodexWorkerSupported`) on a deployed worker without keeping a historical build around.
 *
 * Only these names can be omitted. Each is a policy fence the controller checks before a Codex spawn, so leaving one
 * out can only make the controller refuse more; nothing here widens what a worker may do.
 */
export const OMITTABLE_CAPABILITIES = [
  'codexSpawnMetadata',
  'codexHelperPolicy',
  'codexThreadCredits',
  'codexExecSkillsPolicy',
] as const;

export type OmittableCapability = (typeof OMITTABLE_CAPABILITIES)[number];

export function isOmittableCapability(value: unknown): value is OmittableCapability {
  return typeof value === 'string' && (OMITTABLE_CAPABILITIES as readonly string[]).includes(value);
}

/** The recognised, de-duplicated names of an untrusted config value; anything else is dropped. Undefined when none remain. */
export function normalizeOmittedCapabilities(raw: unknown): OmittableCapability[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const names = [...new Set(raw.filter(isOmittableCapability))];
  return names.length > 0 ? names : undefined;
}
