import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { assertNoProjectLinearServers, dropLinearMcpServers, linearCodexServers } from './codex-linear-servers';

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

describe('linearCodexServers', () => {
  it('finds a Linear server by its environment or headers, in sub-tables, dotted keys and a [mcp_servers] table', () => {
    const config = [
      'mcp_servers.proxy.http_headers = { Authorization = "lin_api_placeholder" }',
      '',
      '[mcp_servers.tickets]',
      'command = "node"',
      'args = ["server.js"]',
      '',
      '[mcp_servers.tickets.env]',
      'LINEAR_API_KEY = "placeholder"',
    ].join('\n');
    expect(linearCodexServers(config).sort()).toEqual(['proxy', 'tickets']);
    const table = '[mcp_servers]\nother = { command = "gh-mcp" }\ntracker = { command = "node", env = { LINEAR_TOKEN = "x" } }\n';
    expect(linearCodexServers(table)).toEqual(['tracker']);
    expect(linearCodexServers('mcp_servers = { other = { command = "gh-mcp" }, tracker = { url = "https://mcp.linear.app/sse" } }\n'))
      .toEqual(['tracker']);
  });
});

describe('linearCodexServers with escaped text', () => {
  it('finds a Linear server spelt with escapes in its values or its name', () => {
    expect(linearCodexServers('[mcp_servers.tracker]\nargs = ["mcp-remote", "https://mcp.lin\\u0065ar.app/sse"]\n')).toEqual(['tracker']);
    expect(linearCodexServers('[mcp_servers.tracker.env]\nTOKEN = "lin_\\u0061pi_placeholder"\n')).toEqual(['tracker']);
    expect(linearCodexServers('[mcp_servers]\ntracker = { url = "https://mcp.lin\\u0065ar.app/sse" }\n')).toEqual(['tracker']);
    expect(linearCodexServers('[mcp_servers."lin\\u0065ar"]\ncommand = "npx"\n')).toEqual(['linear']);
  });
});

describe('assertNoProjectLinearServers', () => {
  let root: string;
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  const project = (config: string) => {
    root = mkdtempSync(join(tmpdir(), 'codex-project-'));
    mkdirSync(join(root, '.codex'));
    writeFileSync(join(root, '.codex', 'config.toml'), config);
    const nested = join(root, 'packages', 'app');
    mkdirSync(nested, { recursive: true });
    return nested;
  };

  it('refuses a working folder under a project configuration that names a Linear server', () => {
    const folder = project('[mcp_servers.tracker]\nurl = "https://mcp.linear.app/sse"\n');
    expect(() => assertNoProjectLinearServers(folder)).toThrow(/adds a Linear tool server or plugin Harness can't take away \(tracker\)/);
  });

  it('also walks the real folder when the working folder is a link into the project', () => {
    const folder = project('[mcp_servers.tracker]\nurl = "https://mcp.linear.app/sse"\n');
    const outside = mkdtempSync(join(tmpdir(), 'codex-link-'));
    try {
      const link = join(outside, 'app');
      symlinkSync(folder, link);
      expect(() => assertNoProjectLinearServers(link)).toThrow(/adds a Linear tool server/);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('refuses a project configuration that switches on a plugin named for Linear', () => {
    const folder = project('[plugins."lin\\u0065ar@marketplace"]\nenabled = true\n[plugins."github@marketplace"]\nenabled = true\n');
    expect(() => assertNoProjectLinearServers(folder)).toThrow(/Harness can't take away \(linear@marketplace\)/);
  });

  it('refuses a project configuration it cannot read', () => {
    const folder = project('[mcp_servers.tracker\nnot toml');
    expect(() => assertNoProjectLinearServers(folder)).toThrow(/could not read .*config\.toml/);
  });

  it('skips the home folder, whose configuration is the user\'s own and reaches the session without Linear servers', () => {
    const folder = project('[mcp_servers.tracker]\nurl = "https://mcp.linear.app/sse"\n');
    expect(() => assertNoProjectLinearServers(folder, root)).not.toThrow();
  });

  it('skips the home folder when it is reached through a link', () => {
    const folder = project('[mcp_servers.tracker]\nurl = "https://mcp.linear.app/sse"\n');
    const outside = mkdtempSync(join(tmpdir(), 'codex-home-link-'));
    try {
      const home = join(outside, 'home');
      symlinkSync(root, home);
      expect(() => assertNoProjectLinearServers(join(home, 'packages', 'app'), home)).not.toThrow();
      expect(() => assertNoProjectLinearServers(folder, home)).not.toThrow();
      expect(() => assertNoProjectLinearServers(home, home)).toThrow(/adds a Linear tool server/);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('still checks the home folder when it is the working folder or a project root', () => {
    const folder = project('[mcp_servers.tracker]\nurl = "https://mcp.linear.app/sse"\n');
    expect(() => assertNoProjectLinearServers(root, root)).toThrow(/adds a Linear tool server/);
    mkdirSync(join(root, '.git'));
    expect(() => assertNoProjectLinearServers(folder, root)).toThrow(/adds a Linear tool server/);
  });

  it('allows a project configuration with no Linear server', () => {
    const folder = project('[mcp_servers.github]\nurl = "https://api.githubcopilot.com/mcp/"\n');
    expect(() => assertNoProjectLinearServers(folder)).not.toThrow();
  });
});
