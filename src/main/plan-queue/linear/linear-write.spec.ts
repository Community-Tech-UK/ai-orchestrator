import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defaultDriverFactory } from '../../db/better-sqlite3-driver';
import type { SqliteDriver } from '../../db/sqlite-driver';
import { ConnectorAuthService } from '../../mcp/connector-auth-service';
import { OrchestratorMcpRepository } from '../../mcp/orchestrator-mcp-repository';
import { McpSecretStorage } from '../../mcp/secret-storage';
import {
  callLinearTool,
  callLinearWriteTool,
  LINEAR_TOOLS,
  LINEAR_WRITE_TOOLS,
  type LinearCallDependencies,
} from './linear-call';
import { LinearCallError } from './linear-errors';
import {
  acceptingFakeAddress,
  structured,
  toolError,
  startFakeLinearConnector,
  type FakeLinearConnector,
  type FakeToolHandler,
} from './linear-fake-connector.test-helpers';
import { listLinearComments, moveLinearTicket, postLinearComment } from './linear-write';

const TOKEN = 'PLACEHOLDER_TOKEN';
const dbs: SqliteDriver[] = [];
const fakes: FakeLinearConnector[] = [];

const ALL_TOOLS: Record<string, FakeToolHandler> = {
  save_issue: () => structured({ id: 'ORC-1' }),
  save_comment: () => structured({ id: 'comment-new' }),
  list_comments: () => structured({ comments: [], hasNextPage: false }),
  whoami: () => structured({}),
  delete_issue: () => structured({}),
};

async function setup(tools: Record<string, FakeToolHandler> = ALL_TOOLS) {
  const connector = await startFakeLinearConnector({ acceptedToken: TOKEN, tools });
  fakes.push(connector);
  const db = defaultDriverFactory(':memory:');
  dbs.push(db);
  const secrets = new McpSecretStorage({
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(s.split('').reverse().join('')),
      decryptString: (b) => b.toString().split('').reverse().join(''),
    },
  });
  const repo = new OrchestratorMcpRepository(db, secrets);
  const record = repo.upsert({ name: 'linear-test', transport: 'http', url: connector.url, authType: 'bearer', kind: 'remote' }).record;
  const auth = new ConnectorAuthService({
    db,
    secrets,
    repo,
    openBrowser: async () => {
      throw new Error('must not open a browser');
    },
    onSignInRequired: () => undefined,
  });
  auth.setBearerToken(record.id, TOKEN);
  const connection = { connectorId: record.id, userId: 'user-1', userName: 'Test User', workspaceName: 'Test Workspace', confirmedAt: 1 };
  const deps: LinearCallDependencies = {
    readConnection: () => connection,
    getConnector: (id) => repo.get(id)?.record ?? null,
    auth,
    checkRecord: acceptingFakeAddress(connector),
    timeoutMs: 3000,
  };
  return { connector, deps, repo, record };
}

afterEach(async () => {
  for (const started of fakes.splice(0)) await started.close();
  dbs.splice(0).forEach((db) => db.close());
});

describe('the Linear write list', () => {
  it('holds exactly the two writes, and the read list holds neither', () => {
    expect([...LINEAR_WRITE_TOOLS]).toEqual(['save_issue', 'save_comment']);
    for (const tool of LINEAR_WRITE_TOOLS) expect(LINEAR_TOOLS).not.toContain(tool);
  });

  it('refuses a read tool and a tool on neither list, before any request is made', async () => {
    const { connector, deps } = await setup();
    await expect(callLinearWriteTool('whoami' as never, {}, z.unknown(), deps)).rejects.toThrow('does not write');
    await expect(callLinearWriteTool('delete_issue' as never, { id: 'ORC-1' }, z.unknown(), deps)).rejects.toThrow('does not write');
    await expect(callLinearWriteTool('list_comments' as never, { issueId: 'ORC-1' }, z.unknown(), deps)).rejects.toThrow('does not write');
    expect(connector.requests).toHaveLength(0);
  });

  it('is refused by the read call, so a write cannot be sent through it', async () => {
    const { connector, deps } = await setup();
    for (const tool of LINEAR_WRITE_TOOLS)
      await expect(callLinearTool(tool as never, { id: 'ORC-1' }, z.unknown(), deps)).rejects.toThrow('does not call');
    expect(connector.requests).toHaveLength(0);
  });
});

describe('moving a ticket and posting a comment', () => {
  it('sends exactly the ticket and the status id for a move', async () => {
    const { connector, deps } = await setup();
    await moveLinearTicket('ORC-12', 'status-started', deps);
    expect(connector.calls).toEqual([{ name: 'save_issue', args: { id: 'ORC-12', state: 'status-started' } }]);
  });

  it('sends exactly the ticket and the text for a comment', async () => {
    const { connector, deps } = await setup();
    await postLinearComment('ORC-12', 'Harness has started on this.\n\nHarness ref: abcd1234', deps);
    expect(connector.calls).toEqual([
      { name: 'save_comment', args: { issueId: 'ORC-12', body: 'Harness has started on this.\n\nHarness ref: abcd1234' } },
    ]);
  });

  it('refuses an argument of the wrong shape before any request', async () => {
    const { connector, deps } = await setup();
    await expect(moveLinearTicket('not a ticket', 'status-1', deps)).rejects.toThrow('short address');
    await expect(moveLinearTicket('ORC-1', '  ', deps)).rejects.toThrow('status');
    await expect(postLinearComment('4defa253-857f-411a-a532-d0ffb5ba715c', 'text', deps)).rejects.toThrow('short address');
    await expect(postLinearComment('ORC-1', ' ', deps)).rejects.toThrow('needs text');
    await expect(postLinearComment('ORC-1', 'x'.repeat(50_001), deps)).rejects.toThrow('too long');
    expect(connector.requests).toHaveLength(0);
  });

  it('reports a failure Linear gives as a failure, never as a write that went through', async () => {
    const { deps } = await setup({ save_issue: () => toolError('Workflow state not found'), save_comment: () => toolError('Nope') });
    const failure = await moveLinearTicket('ORC-1', 'gone', deps).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(LinearCallError);
    expect(failure).toMatchObject({ code: 'unexpected-result' });
    await expect(postLinearComment('ORC-1', 'text', deps)).rejects.toMatchObject({ code: 'unexpected-result' });
  });

  it('passes the same connection checks as a read: not set up, changed address, read-only address', async () => {
    const { connector, deps, repo, record } = await setup();
    await expect(moveLinearTicket('ORC-1', 's', { ...deps, readConnection: () => null })).rejects.toMatchObject({ code: 'not-set-up' });
    expect(connector.requests).toHaveLength(0);
    repo.upsert({ ...record, url: 'https://example.test/mcp' });
    await expect(postLinearComment('ORC-1', 'text', deps)).rejects.toMatchObject({
      code: 'connector-unavailable',
      connectorProblem: 'not-linear',
    });
    expect(connector.requests).toHaveLength(0);
  });
});

describe('listing comments for the outbox', () => {
  it('reads every page and hands back the id, text and time of each', async () => {
    const entry = (id: string, body: string) => ({
      id,
      body,
      createdAt: '2026-12-05T10:00:00.000Z',
      updatedAt: '2026-12-05T10:00:00.000Z',
      author: { id: 'user-1', name: 'A Person' },
    });
    const { connector, deps } = await setup({
      list_comments: (args) =>
        args['cursor'] === 'next'
          ? structured({ comments: [entry('c2', 'Second\n\nHarness ref: abcd1234')], hasNextPage: false })
          : structured({ comments: [entry('c1', 'First')], hasNextPage: true, cursor: 'next' }),
    });
    expect(await listLinearComments('ORC-3', deps)).toEqual([
      { id: 'c1', body: 'First', createdAt: '2026-12-05T10:00:00.000Z' },
      { id: 'c2', body: 'Second\n\nHarness ref: abcd1234', createdAt: '2026-12-05T10:00:00.000Z' },
    ]);
    expect(connector.calls.map((call) => call.name)).toEqual(['list_comments', 'list_comments']);
    expect(connector.calls[0].args).toMatchObject({ issueId: 'ORC-3', orderBy: 'createdAt' });
  });
});
