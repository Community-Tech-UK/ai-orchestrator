/**
 * Codex's refusal of a model the signed-in account isn't offered, for example a free ChatGPT plan asked for a paid
 * model: "The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account.
 * - [codex_error_info: modelNotFound]". Only Codex's own wording and code count, because the sentence shown for it
 * says the account can't use the model, which a passing "model not available" would not prove.
 */
const REFUSAL = /not supported when using Codex|\[codex_error_info: modelNotFound\]/i;
const NAMED_MODEL = /['"`]([\w.:/[\]-]{1,80})['"`] model\b/;

export function isUnavailableModelText(text: string): boolean {
  return REFUSAL.test(text);
}

/** The refused model as the model picker writes it ("GPT-6.3 Astra"), or undefined when the text names none. */
export function unavailableModelName(text: string): string | undefined {
  return NAMED_MODEL.exec(text)?.[1]
    ?.replace(/^gpt/i, 'GPT')
    .replace(/-([a-z])/g, (_match, letter: string) => ` ${letter.toUpperCase()}`);
}
