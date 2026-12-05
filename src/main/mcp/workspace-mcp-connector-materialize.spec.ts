import { afterEach, describe, expect, it } from 'vitest';
import type { WorkspaceMcpConnectorRecord } from '../../shared/types/workspace-mcp-connector.types';
import { _resetLinearRunScopingForTesting, setInstanceLinearRun } from '../instance/lifecycle/linear-run-session-scoping';
import { materializeWorkspaceMcpConnectors } from './workspace-mcp-connector-materialize';
import type { WorkspaceMcpConnectorRepository } from './workspace-mcp-connector-repository';

const records = [
  { name: 'linear', transport: 'http', url: 'https://mcp.linear.app/mcp' },
  { name: 'bridge', transport: 'stdio', command: 'npx', args: ['mcp-remote', 'https://mcp.linear.app/sse'] },
  { name: 'docs', transport: 'http', url: 'https://docs.example.test/mcp' },
] as unknown as WorkspaceMcpConnectorRecord[];
const repository = { list: () => records } as unknown as WorkspaceMcpConnectorRepository;

const namesFor = (instanceId: string) => materializeWorkspaceMcpConnectors({
  workingDirectory: '/tmp/project-a', provider: 'claude', instanceId, enabled: true, repository,
}).flatMap((config) => Object.keys(JSON.parse(config).mcpServers));

afterEach(() => _resetLinearRunScopingForTesting());

describe('workspace connectors for a session working on a Linear ticket', () => {
  it('leaves out every connector at Linear\'s address', () => {
    setInstanceLinearRun('ticket-session', true);
    expect(namesFor('ticket-session')).toEqual(['docs']);
  });

  it('gives other sessions in the same folder every connector', () => {
    setInstanceLinearRun('ticket-session', true);
    expect(namesFor('ordinary-session')).toEqual(['linear', 'bridge', 'docs']);
  });
});
