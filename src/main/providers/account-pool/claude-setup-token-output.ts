/**
 * Reads what `claude setup-token` prints, in memory, and reports only the three things Harness needs: the approval page
 * address, that the command is waiting for the code the approval page shows, and the token itself. Everything else is
 * dropped without being kept, logged or repeated, so an unexpected message from the tool can never reach a log.
 *
 * The command writes through a terminal, so the text carries colour and cursor codes; those are removed first. Each
 * event is reported once. The window of text kept between chunks is small and is cleared the moment a token is found.
 */

import { allowedClaudeAuthorizeUrl } from '../../remote-node/claude-token-rpc';
import { findClaudeOneYearToken } from './claude-one-year-token';

export type ClaudeSetupTokenEvent =
  | { kind: 'url'; url: string }
  | { kind: 'awaiting_code' }
  | { kind: 'token'; token: string }
  | { kind: 'output_limit' };

/** More than this much output means it is not the command we expect. */
export const CLAUDE_SETUP_TOKEN_OUTPUT_LIMIT = 256 * 1024;
const WINDOW = 16 * 1024;
// eslint-disable-next-line no-control-regex
const TERMINAL_CODES = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[()][0-9A-Za-z]|\u001b[=>]/g;
// eslint-disable-next-line no-control-regex -- A partial terminal escape must end the URL even across chunks.
const ADDRESS = /https:\/\/[^\s"'<>\u001b]+/g;
const PASTE_PROMPT = /paste\s+code\s+here/i;

export class ClaudeSetupTokenParser {
  private window = '';
  private total = 0;
  private sawUrl = false;
  private sawPrompt = false;
  private sawToken = false;
  private limited = false;

  feed(chunk: string): ClaudeSetupTokenEvent[] {
    if (this.sawToken || this.limited) return [];
    this.total += chunk.length;
    if (this.total > CLAUDE_SETUP_TOKEN_OUTPUT_LIMIT) {
      this.limited = true;
      this.window = '';
      return [{ kind: 'output_limit' }];
    }
    this.window = (this.window + chunk.replace(TERMINAL_CODES, '').replace(/\r/g, '')).slice(-WINDOW);
    const events: ClaudeSetupTokenEvent[] = [];
    if (!this.sawUrl) {
      for (const match of this.window.matchAll(ADDRESS)) {
        const url = allowedClaudeAuthorizeUrl(match[0]);
        if (url) { this.sawUrl = true; events.push({ kind: 'url', url }); break; }
      }
    }
    if (this.sawUrl && !this.sawPrompt && PASTE_PROMPT.test(this.window)) {
      this.sawPrompt = true;
      events.push({ kind: 'awaiting_code' });
    }
    const token = findClaudeOneYearToken(this.window);
    if (token) {
      this.sawToken = true;
      this.window = '';
      events.push({ kind: 'token', token });
    }
    return events;
  }

  /** True once a token was found or the output went over its limit: the command's output needs no more reading. */
  get finished(): boolean {
    return this.sawToken || this.limited;
  }

  clear(): void {
    this.window = '';
  }
}
