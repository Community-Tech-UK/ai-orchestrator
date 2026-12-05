import { afterEach, describe, expect, it } from 'vitest';
import { defaultDriverFactory } from '../db/better-sqlite3-driver';
import type { SqliteDriver } from '../db/sqlite-driver';
import { McpSecretStorage } from './secret-storage';
import { OrchestratorMcpRepository } from './orchestrator-mcp-repository';
import { OrchestratorInjectionReader } from './orchestrator-injection-reader';
import { connectorAccessRegistry } from './connector-access';
import { _resetLinearRunScopingForTesting, setInstanceLinearRun } from '../instance/lifecycle/linear-run-session-scoping';
const dbs: SqliteDriver[] = [];
afterEach(() => {
  dbs.splice(0).forEach((db) => db.close());
  connectorAccessRegistry.clear();
  _resetLinearRunScopingForTesting();
});
function repository(): OrchestratorMcpRepository {
  const db = defaultDriverFactory(':memory:');
  dbs.push(db);
  return new OrchestratorMcpRepository(
    db,
    new McpSecretStorage({ safeStorage: { isEncryptionAvailable: () => false } }),
  );
}
const bridge = () => ({
  command: 'aio-mcp',
  socketPath: 'PLACEHOLDER_SOCKET',
  capabilityToken: 'PLACEHOLDER_CAPABILITY',
});
describe('connector spawn materialization', () => {
  it('gives all supported providers a credential-free stdio forwarder', () => {
    const db = defaultDriverFactory(':memory:');
    dbs.push(db);
    const repo = new OrchestratorMcpRepository(
      db,
      new McpSecretStorage({ safeStorage: { isEncryptionAvailable: () => false } }),
    );
    const saved = repo.upsert({
      name: 'remote-example',
      transport: 'http',
      url: 'https://example.test/mcp',
      authType: 'oauth',
    });
    repo.upsert({ name: 'disabled', transport: 'stdio', command: 'node', autoConnect: false });
    const reader = new OrchestratorInjectionReader(repo, () => ({
      command: 'aio-mcp',
      socketPath: 'PLACEHOLDER_SOCKET',
      capabilityToken: 'PLACEHOLDER_CAPABILITY',
    }));
    for (const provider of [
      'claude',
      'codex',
      'gemini',
      'copilot',
      'cursor',
      'grok',
      'opencode',
    ] as const) {
      const result = reader.buildBundle(provider, provider);
      expect(result.inlineConfigs).toHaveLength(1);
      const content = result.inlineConfigs[0];
      expect(content).not.toContain('https://example.test');
      expect(JSON.parse(content).mcpServers['remote-example']).toMatchObject({
        command: 'aio-mcp',
        args: ['connector', 'remote-example'],
      });
      expect(() => connectorAccessRegistry.assert(provider, saved.record.id)).not.toThrow();
    }
    expect(() => connectorAccessRegistry.assert('unrelated', saved.record.id)).toThrow('not given');
  });

  it('leaves every connector at Linear\'s address out of a session working on a Linear ticket, bundle and grant alike', () => {
    const repo = repository();
    const linear = repo.upsert({ name: 'linear', transport: 'http', url: 'https://mcp.linear.app/mcp', authType: 'oauth' });
    // Matched by address, not name: a renamed Linear connector and a local bridge to Linear are both left out.
    const renamed = repo.upsert({ name: 'tickets', transport: 'http', url: 'https://mcp.linear.app/sse', authType: 'bearer' });
    repo.upsert({ name: 'linear-bridge', transport: 'stdio', command: 'npx', args: ['mcp-remote', 'https://mcp.linear.app/sse'] });
    const other = repo.upsert({ name: 'linear-named-but-not', transport: 'http', url: 'https://example.test/mcp', authType: 'oauth' });
    const reader = new OrchestratorInjectionReader(repo, bridge);
    setInstanceLinearRun('ticket-session', true);
    for (const provider of ['claude', 'codex'] as const) {
      const result = reader.buildBundle(provider, 'ticket-session');
      const names = result.inlineConfigs.flatMap((config) => Object.keys(JSON.parse(config).mcpServers));
      expect(names).toEqual(['linear-named-but-not']);
      expect(() => connectorAccessRegistry.assert('ticket-session', linear.record.id)).toThrow('not given');
      expect(() => connectorAccessRegistry.assert('ticket-session', renamed.record.id)).toThrow('not given');
      expect(() => connectorAccessRegistry.assert('ticket-session', other.record.id)).not.toThrow();
    }
    const ordinary = reader.buildBundle('claude', 'ordinary-session');
    expect(ordinary.inlineConfigs).toHaveLength(4);
    expect(() => connectorAccessRegistry.assert('ordinary-session', linear.record.id)).not.toThrow();
  });
});
