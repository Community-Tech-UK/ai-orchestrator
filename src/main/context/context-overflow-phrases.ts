/**
 * The one list of provider messages that mean "the conversation no longer fits".
 * Used by the overflow recovery (`ptl-retry.ts`) and the turn-ending classifier
 * (`../cli/turn-ending-classifier.ts`); keep any new phrase here and nowhere else.
 * Covers Anthropic, OpenAI, Google, and generic error formats.
 */
export const CONTEXT_OVERFLOW_PHRASES: readonly RegExp[] = [
  /prompt is too long/i,
  /request_too_large/i,
  /context.?window.?(?:exceeded|overflow|full)/i,
  /exceeds context.?window/i,
  /context.?length.?(?:exceeded|overflow|limit)/i,
  /context_length_exceeded/i,
  /maximum context length/i,
  /too many tokens/i,
  /token limit exceeded/i,
  /token.?limit/i,
  /input token count.*exceeds.*maximum/i,
  /input.*too long/i,
  /exceeds the model's maximum/i,
  /exceeds the maximum number of tokens/i,
  /max_tokens.*exceeded/i,
  /ran out of room in.*context window/i,    // Codex CLI error message
  /input exceeds the maximum length of\s*[\d,]+\s*characters/i, // Codex per-turn char cap (1 MiB)
  /autocompact is thrashing/i,              // Claude CLI: compaction cannot make room
  /context limit reached/i,                 // Claude CLI
  /context overflow/i,
  /request too large/i,
  /prompt_too_long/i,
  /prompt too long/i,
];

/** Messages that look like a size limit but are about the reply, not the conversation. */
export const NON_CONTEXT_OVERFLOW_PHRASES: readonly RegExp[] = [
  /max(?:imum)? output tokens?/i,
  /output token limit/i,
  /response was truncated/i,
  /finish_reason[^\n]*length/i,
];

/** True when the text is a context-overflow message and not an output-limit one. */
export function isContextOverflowPhrase(text: string): boolean {
  if (NON_CONTEXT_OVERFLOW_PHRASES.some(pattern => pattern.test(text))) return false;
  return CONTEXT_OVERFLOW_PHRASES.some(pattern => pattern.test(text));
}
