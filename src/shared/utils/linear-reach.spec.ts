import { describe, expect, it } from 'vitest';
import { cliServerReachesLinear, serverReachesLinear } from './linear-reach';

describe('serverReachesLinear', () => {
  it('matches any address at linear.app or a subdomain, read-only and old ones included', () => {
    for (const url of ['https://mcp.linear.app/mcp', 'https://mcp.linear.app/sse', 'https://mcp.linear.app/mcp/readonly', 'https://linear.app/x', 'http://api.linear.app']) {
      expect(serverReachesLinear({ url })).toBe(true);
    }
  });

  it('matches a local program started with a Linear address', () => {
    expect(serverReachesLinear({ command: 'npx', args: ['-y', 'mcp-remote', 'https://mcp.linear.app/sse'] })).toBe(true);
    expect(serverReachesLinear({ command: 'npx', args: ['mcp-remote', 'mcp.linear.app/mcp'] })).toBe(true);
  });

  it('does not match other addresses, look-alikes or names', () => {
    expect(serverReachesLinear({ url: 'https://notlinear.app/mcp' })).toBe(false);
    expect(serverReachesLinear({ url: 'https://linear.app.example.com/mcp' })).toBe(false);
    expect(serverReachesLinear({ url: 'not an address' })).toBe(false);
    expect(serverReachesLinear({ command: 'linear-thing', args: ['--linear'] })).toBe(false);
    expect(serverReachesLinear({ command: 'npx', args: ['https://my-linear.app.example.com'] })).toBe(false);
    expect(serverReachesLinear(undefined)).toBe(false);
    expect(serverReachesLinear('https://mcp.linear.app/mcp')).toBe(false);
  });
});

describe('cliServerReachesLinear', () => {
  it('also counts a server named for Linear, whatever its address', () => {
    expect(cliServerReachesLinear('Linear', { command: 'some-bridge' })).toBe(true);
    expect(cliServerReachesLinear('my-linear-proxy', {})).toBe(true);
    expect(cliServerReachesLinear('tracker', { url: 'https://mcp.linear.app/mcp' })).toBe(true);
    expect(cliServerReachesLinear('github', { url: 'https://api.github.com' })).toBe(false);
  });

  it('counts any mention of Linear in the entry: program, arguments, environment and headers, keys and values', () => {
    expect(cliServerReachesLinear('tickets', { command: 'npx', args: ['-y', '@tacticlaunch/mcp-linear'] })).toBe(true);
    expect(cliServerReachesLinear('tickets', { command: 'node', args: ['server.js'], env: { LINEAR_API_KEY: '${KEY}' } })).toBe(true);
    expect(cliServerReachesLinear('tickets', { url: 'https://proxy.example', headers: { Authorization: 'lin_api_placeholder' } })).toBe(true);
    expect(cliServerReachesLinear('tickets', '[mcp_servers.tickets.env]\nTOKEN = "lin_oauth_placeholder"')).toBe(true);
    expect(cliServerReachesLinear('github', { command: 'gh-mcp', env: { GITHUB_TOKEN: '${GH}' } })).toBe(false);
  });
});
