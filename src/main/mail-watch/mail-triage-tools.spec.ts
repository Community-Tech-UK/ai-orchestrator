import { describe, expect, it } from 'vitest';
import { mcpServersSkippedForRole } from '../instance/lifecycle/mcp-role-policy';
import { isMailTriageSession } from './mail-triage-tools';

describe('what a session an email started is kept away from', () => {
  it('gets no browser, desktop, mailbox or code index server', () => {
    expect([...mcpServersSkippedForRole({ metadata: { mailTriage: true } })].sort()).toEqual(['browser', 'codemem', 'desktop', 'imap']);
    expect(mcpServersSkippedForRole({ metadata: {} }).size).toBe(0);
    expect(isMailTriageSession({ mailTriage: 'true' })).toBe(false);
  });
});
