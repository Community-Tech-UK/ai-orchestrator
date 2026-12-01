import { describe, expect, it } from 'vitest';
import { ClaudeSetupTokenParser, CLAUDE_SETUP_TOKEN_OUTPUT_LIMIT } from './claude-setup-token-output';

const TOKEN = 'sk-ant-oat01-placeholderplaceholderplaceholder';
const URL_TEXT = 'https://claude.ai/oauth/authorize?code=true&client_id=placeholder&state=placeholder';

describe('ClaudeSetupTokenParser', () => {
  it('reports the approval page address once, with terminal codes removed', () => {
    const parser = new ClaudeSetupTokenParser();
    expect(parser.feed(`\u001b[2K\u001b[1mOpening browser…\u001b[0m\r\nIf it does not open, visit:\n\u001b[36m${URL_TEXT}\u001b[39m\n`))
      .toEqual([{ kind: 'url', url: URL_TEXT }]);
    expect(parser.feed(`${URL_TEXT}\n`)).toEqual([]);
  });

  it('ignores an address on any other site', () => {
    const parser = new ClaudeSetupTokenParser();
    expect(parser.feed('Docs: https://example.test/oauth/authorize?x=1 and https://claude.ai.evil.test/oauth/authorize\n')).toEqual([]);
  });

  it('reports the wait for the browser code only after the address', () => {
    const parser = new ClaudeSetupTokenParser();
    expect(parser.feed('Paste code here if prompted > ')).toEqual([]);
    expect(parser.feed(`${URL_TEXT}\n`)).toEqual([{ kind: 'url', url: URL_TEXT }, { kind: 'awaiting_code' }]);
  });

  it('finds the token across chunk boundaries and then reads nothing more', () => {
    const parser = new ClaudeSetupTokenParser();
    expect(parser.feed(`Your OAuth token (valid for 1 year):\n\n${TOKEN.slice(0, 20)}`)).toEqual([]);
    expect(parser.feed(`${TOKEN.slice(20)}\n\nStore this token securely.\n`)).toEqual([{ kind: 'token', token: TOKEN }]);
    expect(parser.finished).toBe(true);
    expect(parser.feed(TOKEN)).toEqual([]);
  });

  it('gives up on output that is far larger than the command prints, without repeating any of it', () => {
    const parser = new ClaudeSetupTokenParser();
    const events = parser.feed('x'.repeat(CLAUDE_SETUP_TOKEN_OUTPUT_LIMIT + 1));
    expect(events).toEqual([{ kind: 'output_limit' }]);
    expect(parser.feed(TOKEN)).toEqual([]);
  });

  it('reports nothing for unrelated text', () => {
    expect(new ClaudeSetupTokenParser().feed('Error: something unexpected sk-ant-api03-notatoken\n')).toEqual([]);
  });
});
