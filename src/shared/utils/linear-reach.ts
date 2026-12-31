/**
 * Whether a tool server reaches Linear, for taking Linear's tools away from a session that works on a Linear ticket
 * (`linear-run-session.ts`). Wider than `isLinearConnectorRecord`, which decides the one connector Harness itself may
 * sign in through: here any address at linear.app or one of its subdomains counts, read-only and switched-off ones
 * included, and so does a local program started with such an address (for example `mcp-remote https://mcp.linear.app/sse`).
 */
const LINEAR_HOST = /(^|\.)linear\.app$/i;
const LINEAR_ADDRESS_IN_TEXT = /(^|[^A-Za-z0-9-])([A-Za-z0-9-]+\.)*linear\.app(?![A-Za-z0-9-])/i;

function isLinearAddress(value: string): boolean {
  try {
    return LINEAR_HOST.test(new URL(value).hostname);
  } catch {
    return false;
  }
}

/** A server entry as the CLIs and Harness store it: an address, or a program with its arguments. */
export function serverReachesLinear(server: unknown): boolean {
  if (!server || typeof server !== 'object') return false;
  const { url, command, args } = server as { url?: unknown; command?: unknown; args?: unknown };
  if (typeof url === 'string' && isLinearAddress(url)) return true;
  const words = [command, ...(Array.isArray(args) ? args : [])].filter((word): word is string => typeof word === 'string');
  return words.some((word) => LINEAR_ADDRESS_IN_TEXT.test(word));
}

/** "linear" anywhere, or the start of a Linear API key or OAuth token. */
const LINEAR_MENTION = /linear|lin_api_|lin_oauth_/i;

/**
 * For servers in a CLI's own configuration, any mention of Linear in the entry counts: its name, program, arguments,
 * address, environment or headers, keys and values alike. So a local Linear server started under another name with a
 * `LINEAR_API_KEY` is found, and an unrelated server that happens to mention Linear is only left out of a Linear run
 * session. `server` is the entry as the CLI stores it (an object, or for Codex the entry's own TOML text). Harness's
 * own connectors are matched by address only (`serverReachesLinear`), as the spec asks.
 */
export function cliServerReachesLinear(name: string, server: unknown): boolean {
  return LINEAR_MENTION.test(name) || serverReachesLinear(server) || LINEAR_MENTION.test(JSON.stringify(server) ?? '');
}

/** The id of the one connector a live-test copy's stand-in Linear makes for itself. The connector list never lets AI sessions have it. */
export const LIVE_TEST_LINEAR_CONNECTOR_ID = 'live-test-linear';
