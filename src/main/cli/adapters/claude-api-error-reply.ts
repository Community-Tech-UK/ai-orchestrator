/**
 * A reply Claude Code wrote itself to report an API call that failed, as opposed to one the model wrote.
 *
 * Claude Code marks such a reply three ways: the API-error flag, `error: "server_error"` and the model `<synthetic>`.
 * Its live stream spells the flag `is_api_error_message`; its saved transcript spells it `isApiErrorMessage`. All 17
 * connection failures in this project's transcripts of 13 to 17 December 2026 carry all three, and so did the stream of a
 * run whose API port refused connections (17 December). Nothing a model writes does, whatever its text says, which is
 * why the Plan Queue reads this label and not the wording to tell a lost connection from a worker writing about one.
 */

import { isTransportFailureOnlyOutput } from '../transport-failure';
import type { RawCliPayload } from './claude-cli-adapter.types';

/** Output metadata key: true on the text of a reply Claude Code wrote itself to report a failed API call. */
export const CLAUDE_API_ERROR_REPLY = 'claudeApiErrorReply';

/**
 * Claude Code's own wording when a response stream drops part way, `API Error: Connection lost mid-response.` It is kept
 * here, not in the shared transport wordings, because those are read without any label: there `connection lost` would
 * also match another tool's ordinary sentence and count it as an outage.
 */
const CLAUDE_CONNECTION_LOST = /^API Error: Connection lost\b/;

export function isClaudeApiErrorReply(raw: RawCliPayload): boolean {
  return (raw.is_api_error_message === true || raw.isApiErrorMessage === true)
    && raw.error === 'server_error'
    && raw.message?.model === '<synthetic>';
}

/**
 * Whether the text of a reply already labelled `CLAUDE_API_ERROR_REPLY` reports a lost connection, rather than another API
 * error (an overload or a refused request, say). Never call it on unlabelled text: the label is what makes the wording safe.
 */
export function isClaudeConnectionFailureReply(text: string): boolean {
  return isTransportFailureOnlyOutput(text) || CLAUDE_CONNECTION_LOST.test(text.trim());
}
