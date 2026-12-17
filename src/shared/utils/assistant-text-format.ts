/**
 * Normalize assistant text for readable display.
 *
 * Cursor and other agent CLIs often stream planning monologue as one long line
 * with missing spaces around inline code and punctuation (e.g. "types:Now add").
 * These helpers insert paragraph breaks and spacing before markdown rendering.
 */

/**
 * Sentence end that runs straight into planning narration, e.g. "…read the
 * types.Now let me wire it up".
 *
 * Two guards keep this off legitimate markdown structure, because the trigger
 * words are ordinary English and this rule also runs over every provider's
 * final answer:
 *
 * - The lookbehind rejects an ordered-list marker. `5. Once Worker …` is list
 *   item 5, not a sentence followed by narration; rewriting it to `5.\n\nOnce`
 *   closes the list at an empty item and drops the following markers to
 *   literal text.
 * - Only spaces and tabs are consumed, never a newline, so the rule can never
 *   inject a blank line into a list, a lazy continuation, or a table. The
 *   monologue this exists for arrives as one long line, so same-line breaking
 *   is all it ever needed.
 */
const NARRATION_BREAK_AFTER = /(?<!^[ \t]{0,8}\d{1,9})([.!?])[ \t]*(?=(?:Now(?:\s+(?:let me|I'll|the|add|clear|wire|let me run|let me read))?|Let me|I'll|I will|First|Next|Then|Also|After that|Before that|Once|Looking at|Reading|Checking|Implementing|Wiring|Running|Adding|Updating|Fixing|The plan|This plan|Following|Exploring|Tracing|Searching)\b)/gim;

const NARRATION_MARKER_PATTERN =
  /\b(?:now let me|let me|i'll|i will|first,? i|next,? i|now i|now the|now add|now clear|now wire|i need to|i should|i'll start|let me explore|let me read|let me check|let me run|let me look|let me search|let me implement|let me wire)\b/gi;

/** User-facing response openers (stricter than planning narration). */
const USER_RESPONSE_START =
  /^(?:Answer:|Response:|Here's|Here is|Here are|Hi!|Hello|Hey!|Hey,|Sure,|Yes[,.]|No[,.]|Okay[,.]|OK[,.]|Based on|In summary|To summarize|In conclusion|##\s+(?!Crafting|Handling|Analyzing|Planning|Processing|Thinking|Reasoning|Implementing|Exploring|Reading|Checking|Wiring|Running|Adding|Updating|Fixing)\S)/i;

/** A fenced block, with backticks or tildes (open-ended when unclosed, as while streaming), or an inline code span. */
const CODE_SEGMENT = /(`{3,}|~{3,})[\s\S]*?(?:\1|$)|`[^`\n]+`/g;

/** Text outside any code: break glued narration, split a glued colon, drop extra blank lines. */
function formatProse(text: string): string {
  return text
    .replace(NARRATION_BREAK_AFTER, '$1\n\n')
    // Word-ending colon glued to the next sentence (e.g. "types:Now"), not ::: markers.
    .replace(/([a-z0-9]):([A-Z])/g, '$1: $2')
    .replace(/\n{3,}/g, '\n\n');
}

/** Space after an inline code span that runs straight into the next word or ":Word". */
function separateFromInlineCode(prose: string): string {
  return prose.replace(/^(?::(?=[A-Z])|(?=[A-Za-z(]))/, (lead) => (lead ? ': ' : ' '));
}

function isJsonDocument(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    return false;
  }
  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return false;
  }
}

/**
 * Insert paragraph breaks and fix glued tokens in streamed assistant text.
 *
 * Display only: never store or parse the result. Fenced blocks, inline code
 * spans and text that is itself a JSON document come back exactly as written,
 * because a space or blank line inside them changes their meaning.
 */
export function formatAssistantTextForDisplay(text: string): string {
  if (!text) {
    return text;
  }

  const normalized = text.replace(/\r\n/g, '\n');
  if (isJsonDocument(normalized)) {
    return normalized;
  }

  let formatted = '';
  let last = 0;
  let afterInlineCode = false;
  const addProse = (raw: string): void => {
    const prose = formatProse(raw);
    formatted += afterInlineCode ? separateFromInlineCode(prose) : prose;
  };
  for (const match of normalized.matchAll(CODE_SEGMENT)) {
    addProse(normalized.slice(last, match.index));
    formatted += match[0];
    afterInlineCode = match[1] === undefined;
    last = match.index + match[0].length;
  }
  addProse(normalized.slice(last));

  return formatted;
}

/**
 * Count planning/narration phrase markers in text.
 */
export function countNarrationMarkers(text: string): number {
  return (text.match(NARRATION_MARKER_PATTERN) ?? []).length;
}

/**
 * True when text is predominantly agent planning monologue.
 *
 * "Predominantly" is load-bearing: this verdict is used to swallow an entire
 * message into a thinking accordion with an empty user-facing response. A
 * substantive answer that merely contains one reflective phrase — e.g. "It also
 * means I should narrow my conclusion" — is NOT planning monologue, and treating
 * it as such silently deletes the whole reply (and, mid-stream, freezes the
 * visible bubble at the prefix before the phrase). So require the markers to be
 * both plural and dense relative to length: a single "I should" can never carry
 * a long answer over the line on its own.
 */
export function isNarrationHeavy(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) {
    return false;
  }

  const markers = countNarrationMarkers(trimmed);
  if (markers < 2) {
    return false;
  }

  // Roughly one narration marker per ~150 characters of prose. A ~180-char
  // planning monologue with 5 markers passes comfortably; a 2700-char analytical
  // answer with a single "I should" does not.
  const denseEnough = markers * 150 >= trimmed.length;
  if (!denseEnough) {
    return false;
  }

  const hasStrongMarker =
    /\b(?:i need to|i should|i'll start|let me explore|respond to the user|no tools? (?:are|is) needed)\b/i.test(
      trimmed,
    );

  return hasStrongMarker || markers >= 3;
}

/**
 * The answer part of `content` exactly as the provider wrote it. The split is found on the display-formatted text, but the
 * answer is stored and parsed by the app, so it must not carry the formatter's added blank lines. A response opener never
 * sits where the formatter adds a break (those come before narration words such as "Now" or "Once"), so the answer begins
 * at the first paragraph of the original text that opens like one.
 */
function responseAsWritten(content: string): string | null {
  const original = content.replace(/\r\n/g, '\n').trim();
  for (const paragraph of original.matchAll(/(?:^|\n{2,})[ \t]*(?=\S)/g)) {
    const start = paragraph.index + paragraph[0].length;
    if (USER_RESPONSE_START.test(original.slice(start))) {
      return original.slice(start);
    }
  }
  return null;
}

/**
 * Split planning narration from a user-facing response section.
 */
export function splitNarrationFromResponse(content: string): { thinking: string; response: string } | null {
  const formatted = formatAssistantTextForDisplay(content.trim());
  if (!formatted) {
    return null;
  }

  const paragraphs = formatted
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);

  if (paragraphs.length === 0) {
    return null;
  }

  let splitIndex = -1;
  for (let index = 0; index < paragraphs.length; index += 1) {
    const paragraph = paragraphs[index];
    if (USER_RESPONSE_START.test(paragraph)) {
      splitIndex = index;
      break;
    }
  }

  if (splitIndex > 0) {
    return {
      thinking: paragraphs.slice(0, splitIndex).join('\n\n'),
      response: responseAsWritten(content) ?? paragraphs.slice(splitIndex).join('\n\n'),
    };
  }

  if (splitIndex === 0) {
    return null;
  }

  if (!isNarrationHeavy(formatted)) {
    return null;
  }

  return { thinking: formatted, response: '' };
}
