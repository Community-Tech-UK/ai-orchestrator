/**
 * The Gemini CLI provider (id `gemini`) was removed on 13 December 2026: Google retired its personal sign-in and
 * Antigravity (`agy`) runs the same Gemini models. Anything saved before then can still say `gemini`.
 *
 * - A saved *choice* of provider for future work is read as `antigravity` (or dropped from a list that already has it).
 * - A saved *record* of past work keeps saying `gemini` and is shown as Gemini; it cannot be resumed.
 *
 * Model names such as `gemini-3-flash-preview` are the Gemini model family, which Antigravity still runs. Only the
 * bare id `gemini` as a CLI/provider choice is migrated here.
 */

/** The removed provider id. Only migration code and the readers of saved records may spell it out. */
export const RETIRED_GEMINI_PROVIDER_ID = 'gemini';

export type RetiredGeminiProviderId = typeof RETIRED_GEMINI_PROVIDER_ID;

const SUCCESSOR_PROVIDER_ID = 'antigravity';

/** Shown where someone meets a saved Gemini CLI conversation. */
export const RETIRED_GEMINI_CONVERSATION_NOTICE =
  'This conversation was with the Gemini CLI, which Harness no longer supports. You can still read it, but not '
  + 'continue it. Start a new Antigravity session instead.';

/** True when a saved provider value is the removed Gemini CLI's id (`gemini` or the older `gemini-cli`). */
export function isRetiredGeminiProviderId(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const id = value.trim().toLowerCase();
  return id === RETIRED_GEMINI_PROVIDER_ID || id === 'gemini-cli';
}

/** A saved provider choice for future work: the removed Gemini CLI becomes Antigravity, anything else is unchanged. */
export function migrateRetiredProviderChoice<T>(value: T): T | typeof SUCCESSOR_PROVIDER_ID {
  return isRetiredGeminiProviderId(value) ? SUCCESSOR_PROVIDER_ID : value;
}

/**
 * A saved list of provider choices: `gemini` becomes `antigravity`, and a duplicate that creates is dropped, so
 * a list that already names Antigravity keeps one entry. Order is kept. Non-string entries are left alone.
 */
export function migrateRetiredProviderList<T>(values: readonly T[]): (T | typeof SUCCESSOR_PROVIDER_ID)[] {
  const out: (T | typeof SUCCESSOR_PROVIDER_ID)[] = [];
  for (const value of values) {
    const next = migrateRetiredProviderChoice(value);
    if (!out.includes(next)) out.push(next);
  }
  return out;
}

/** A saved list of providers that are excluded from something: the removed one is dropped, not carried to Antigravity. */
export function dropRetiredProviderFromList<T>(values: readonly T[]): T[] {
  return values.filter((value) => !isRetiredGeminiProviderId(value));
}

/**
 * A saved record keyed by provider (a default model, a limit): the removed provider's entry is dropped. Its values
 * (a Gemini CLI model id, a Gemini CLI limit) do not describe Antigravity, so they are not copied across.
 */
export function dropRetiredProviderKey<V>(record: Readonly<Record<string, V>>): Record<string, V> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => !isRetiredGeminiProviderId(key)));
}

/** Whether a record has an entry under the removed provider's key. */
export function hasRetiredProviderKey(record: Readonly<Record<string, unknown>>): boolean {
  return Object.keys(record).some((key) => isRetiredGeminiProviderId(key));
}

/** Saved `provider:model` favourites: the removed provider's entries named Gemini CLI model ids, so they are dropped. */
export function dropRetiredProviderFavorites(keys: readonly string[]): string[] {
  return keys.filter((key) => !isRetiredGeminiProviderId(key.split(':', 1)[0]));
}

/** A Gemini CLI model id (`gemini-3-flash-preview`). Antigravity's model ids are labels such as `Gemini 3.8 Flash (High)`. */
function isGeminiCliModelId(value: unknown): boolean {
  return typeof value === 'string' && value.trim().toLowerCase().startsWith('gemini-');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A saved object that picks a provider and perhaps a model (an automation action, a Plan Queue route): the removed
 * provider becomes Antigravity, without the Gemini CLI model id. The same object comes back when nothing changes.
 */
export function migrateRetiredProviderSelection<T extends object>(selection: T): T {
  const { provider, model } = selection as { provider?: unknown; model?: unknown };
  if (!isRetiredGeminiProviderId(provider)) return selection;
  const next: Record<string, unknown> = { ...selection, provider: SUCCESSOR_PROVIDER_ID };
  if (isGeminiCliModelId(model)) delete next['model'];
  return next as T;
}

/**
 * A saved ranked list of route choices: a `gemini` choice becomes Antigravity, or is dropped when the list already
 * has an Antigravity choice.
 */
export function migrateRetiredProviderRoutes<T extends object>(routes: readonly T[]): T[] {
  const providerOf = (route: T) => (route as { provider?: unknown }).provider;
  let hasSuccessor = routes.some((route) => providerOf(route) === SUCCESSOR_PROVIDER_ID);
  const out: T[] = [];
  for (const route of routes) {
    if (!isRetiredGeminiProviderId(providerOf(route))) {
      out.push(route);
    } else if (!hasSuccessor) {
      hasSuccessor = true;
      out.push(migrateRetiredProviderSelection(route));
    }
  }
  return out;
}

/**
 * A saved loop config (a paused run, a campaign node, a run started again from an old one): its builder, failover
 * providers, reviewers and ping-pong reviewer move to Antigravity. The same value comes back when nothing changes.
 */
export function migrateRetiredLoopConfig<T>(config: T): T {
  if (!isObject(config)) return config;
  let next: Record<string, unknown> = migrateRetiredProviderSelection(config as Record<string, unknown>);

  const failover = next['failover'];
  if (isObject(failover) && Array.isArray(failover['providers']) && failover['providers'].some(isRetiredGeminiProviderId)) {
    next = { ...next, failover: { ...failover, providers: migrateRetiredProviderList(failover['providers']) } };
  }

  const completion = next['completion'];
  const review = isObject(completion) ? completion['crossModelReview'] : undefined;
  if (isObject(completion) && isObject(review)) {
    let nextReview = review;
    if (Array.isArray(review['reviewers']) && review['reviewers'].some(isRetiredGeminiProviderId)) {
      nextReview = { ...nextReview, reviewers: migrateRetiredProviderList(review['reviewers']) };
    }
    const pingPong = review['pingPong'];
    if (isObject(pingPong) && isRetiredGeminiProviderId(pingPong['reviewerProvider'])) {
      nextReview = { ...nextReview, pingPong: { ...pingPong, reviewerProvider: SUCCESSOR_PROVIDER_ID } };
    }
    if (nextReview !== review) next = { ...next, completion: { ...completion, crossModelReview: nextReview } };
  }

  return next as T;
}
