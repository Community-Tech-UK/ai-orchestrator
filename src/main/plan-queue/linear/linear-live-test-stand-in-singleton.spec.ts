/** The stand-in as the app wires it: the real connector list, credential store and kept record, reopened by dropping the singleton. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultDriverFactory } from '../../db/better-sqlite3-driver';
import type { SqliteDriver } from '../../db/sqlite-driver';
import { ConnectorAuthService } from '../../mcp/connector-auth-service';
import { OrchestratorMcpRepository } from '../../mcp/orchestrator-mcp-repository';
import { McpSecretStorage } from '../../mcp/secret-storage';

const app = vi.hoisted(() => ({
  profile: '',
  repo: null as unknown as import('../../mcp/orchestrator-mcp-repository').OrchestratorMcpRepository,
  auth: null as unknown as import('../../mcp/connector-auth-service').ConnectorAuthService,
}));
vi.mock('../../app/live-test-context', () => ({ isHarnessLiveTest: () => true, harnessLiveTestDataPath: () => app.profile }));
vi.mock('../../mcp/mcp-multi-provider-singletons', () => ({ getOrchestratorMcpRepository: () => app.repo }));
vi.mock('../../mcp/connector-auth-service', async (original) => ({
  ...(await original<typeof import('../../mcp/connector-auth-service')>()),
  getConnectorAuthService: () => app.auth,
}));
vi.mock('../../core/config/settings-manager', () => ({ getSettingsManager: () => ({ getAll: () => ({ planQueueLinearConnection: null }) }) }));
vi.mock('./linear-connection-singleton', () => ({ getLinearConnectionService: () => ({ forget: () => undefined }) }));

import { ORCHESTRATOR_INJECTION_PROVIDERS } from '../../../shared/types/mcp-scopes.types';
import { LIVE_TEST_LINEAR_CONNECTOR_ID } from '../../../shared/utils/linear-reach';
import { connectorAccessRegistry } from '../../mcp/connector-access';
import { dispatchConnectorRpc } from '../../mcp/connector-rpc';
import { OrchestratorInjectionReader } from '../../mcp/orchestrator-injection-reader';
import { checkLinearConnectorRecord, setLiveTestLinearStandInAddress } from './linear-connector-address';
import type { LiveTestLinearStandIn } from './linear-live-test-stand-in';
import { _resetLiveTestLinearStandInForTesting, getLiveTestLinearStandIn } from './linear-live-test-stand-in-singleton';

describe('live-test stand-in Linear, as the app wires it', () => {
  let db: SqliteDriver;
  let standIn: LiveTestLinearStandIn;

  /** What a Quit does: the port closes and everything held in memory goes, while the profile and its stores stay. */
  async function quitAndReopen(): Promise<void> {
    const { listener } = standIn as unknown as { listener: import('node:http').Server | null };
    listener?.closeAllConnections();
    if (listener) await new Promise<void>((resolve) => listener.close(() => resolve()));
    setLiveTestLinearStandInAddress(null);
    _resetLiveTestLinearStandInForTesting();
    standIn = getLiveTestLinearStandIn();
  }

  /** Access written straight into the profile's database, past the connector list that refuses it. */
  function writeAccess(providers: readonly string[]): void {
    db.prepare('UPDATE orchestrator_mcp_servers SET inject_into_json = ? WHERE id = ?').run(JSON.stringify(providers), LIVE_TEST_LINEAR_CONNECTOR_ID);
  }

  beforeEach(() => {
    _resetLiveTestLinearStandInForTesting();
    app.profile = mkdtempSync(join(tmpdir(), 'lt-linear-wired-'));
    db = defaultDriverFactory(':memory:');
    const secrets = new McpSecretStorage({
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (value) => Buffer.from(value.split('').reverse().join('')),
        decryptString: (value) => value.toString().split('').reverse().join(''),
      },
    });
    app.repo = new OrchestratorMcpRepository(db, secrets);
    app.auth = new ConnectorAuthService({ db, secrets, repo: app.repo, openBrowser: async () => { throw new Error('must not open a browser'); } });
    standIn = getLiveTestLinearStandIn();
  });

  afterEach(async () => {
    connectorAccessRegistry.clear();
    await standIn.clear();
    _resetLiveTestLinearStandInForTesting();
    db.close();
    rmSync(app.profile, { recursive: true, force: true });
  });

  it('serves the kept tickets again on the connector exactly as start saved it', async () => {
    const before = await standIn.start(2, true);
    await quitAndReopen();
    expect(await standIn.restore()).toMatchObject({ running: true, restored: true, restoreProblem: null, address: before.address, tickets: before.tickets });
  });

  it('cannot be given to AI sessions while it runs, so no session is granted it and Harness keeps using it', async () => {
    const before = await standIn.start(2);
    const refused = /AI sessions can't be given the stand-in Linear/;
    const { record } = app.repo.get(LIVE_TEST_LINEAR_CONNECTOR_ID)!;
    for (const provider of ORCHESTRATOR_INJECTION_PROVIDERS) {
      expect(() => app.repo.setInjectionTargets(record.id, [provider])).toThrow(refused);
      expect(() => app.repo.upsert({ id: record.id, name: record.name, injectInto: [provider] })).toThrow(refused);
    }
    expect(app.repo.get(record.id)).toEqual({ record, injectInto: [] });

    const reader = new OrchestratorInjectionReader(app.repo, () => ({ command: 'aio-mcp', socketPath: '/tmp/none', capabilityToken: 'placeholder' }));
    for (const provider of ORCHESTRATOR_INJECTION_PROVIDERS) {
      expect(reader.buildBundle(provider, 'session-1').inlineConfigs).toEqual([]);
      expect(connectorAccessRegistry.list('session-1')).toEqual([]);
      await expect(dispatchConnectorRpc('connectors.connection', 'session-1', { name: record.name }, { access: connectorAccessRegistry, repo: app.repo, auth: app.auth }))
        .rejects.toThrow('This connector was not given to this session.');
    }

    // Saving it without access, as the Settings form does, still works, and so does Harness's own use of it.
    app.repo.upsert({ id: record.id, name: record.name, injectInto: [] });
    app.repo.setInjectionTargets(record.id, []);
    expect(checkLinearConnectorRecord(app.repo.get(record.id)!.record)).toEqual({ ok: true });
    expect(standIn.status()).toMatchObject({ running: true, address: before.address, tickets: before.tickets });
  });

  it('serves nothing once AI sessions were given the connector, and serves again when that access is taken away', async () => {
    const before = await standIn.start(2, true);
    writeAccess(['claude']);
    await quitAndReopen();
    expect(await standIn.restore()).toMatchObject({
      running: false, restored: false, tickets: [], restoreProblem: 'AI sessions have been given access to the saved connector.',
    });
    writeAccess([]);
    await quitAndReopen();
    expect(await standIn.restore()).toMatchObject({ running: true, restored: true, tickets: before.tickets });
  });
});
