import { describe, expect, it } from 'vitest';
import { dropLinearMcpServers } from './codex-linear-servers';

describe('dropLinearMcpServers', () => {
  it('leaves out servers named for Linear or at its address, in table and inline forms, and keeps the rest verbatim', () => {
    const config = [
      'model = "gpt-5.5"',
      'mcp_servers.inline_linear = { url = "https://mcp.linear.app/mcp" }',
      '',
      '[mcp_servers.linear]',
      'command = "npx"',
      'args = ["-y", "linear-mcp"]',
      '',
      '[mcp_servers.bridge]',
      'command = "npx"',
      'args = ["mcp-remote", "https://mcp.linear.app/sse"]',
      '',
      '[mcp_servers.github]',
      'url = "https://api.githubcopilot.com/mcp/"',
      '',
      '[features]',
      'apps = true',
    ].join('\n');
    const result = dropLinearMcpServers(config);
    expect(result).not.toMatch(/linear/i);
    expect(result).toContain('[mcp_servers.github]\nurl = "https://api.githubcopilot.com/mcp/"');
    expect(result).toContain('model = "gpt-5.5"');
    expect(result).toContain('[features]\napps = true');
  });

  it('returns the configuration unchanged when no server reaches Linear', () => {
    const config = '[mcp_servers.github]\nurl = "https://api.githubcopilot.com/mcp/"\n';
    expect(dropLinearMcpServers(config)).toBe(config);
    expect(dropLinearMcpServers('')).toBe('');
  });
});
