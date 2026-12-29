import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RemoteNodeRosterEntry, WorkerNodeCapabilities } from '../../shared/types/worker-node.types';
import { QueueJobComputers } from '../computers/queue-job-computers';
import { readTestMachines } from '../computers/test-machine-file';
import { setClaudeTokenCoverage } from '../remote-node/node-eligibility';
import { listRemoteNodesForTool } from './remote-node-tool-list';

const REPORTED: Partial<WorkerNodeCapabilities> = {
  queueJobs: 1,
  signIns: [
    { provider: 'claude', profileId: 'legacy', state: 'signed-in', identity: 'someone@example.invalid', expiresAt: 5 },
    { provider: 'claude', profileId: 'pool-a', state: 'signed-out' },
  ],
};

function node(id: string, capabilities: Partial<WorkerNodeCapabilities> = REPORTED, connected = true): RemoteNodeRosterEntry {
  return {
    id, name: id, address: '', connected, status: connected ? 'connected' : 'disconnected', activeInstances: 0, registeredAt: 1,
    capabilities: {
      platform: 'win32', arch: 'x64', cpuCores: 8, totalMemoryMB: 1, availableMemoryMB: 1, supportedClis: ['claude'],
      hasBrowserRuntime: false, hasBrowserMcp: false, hasAndroidMcp: false, hasDocker: false, maxConcurrentInstances: 4,
      workingDirectories: [], browsableRoots: [], discoveredProjects: [], ...capabilities,
    },
    supportedClis: ['claude'], hasBrowserRuntime: false, hasBrowserMcp: false, hasAndroidMcp: false, hasDocker: false,
    maxConcurrentInstances: 4, workingDirectories: [],
  };
}

describe('listRemoteNodesForTool: Plan Queue jobs', () => {
  let folder: string;
  let file: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'remote-node-tool-list-'));
    file = join(folder, 'queue-job-computers.json');
  });

  afterEach(() => {
    setClaudeTokenCoverage(null);
    rmSync(folder, { recursive: true, force: true });
  });

  const saved = (nodes: RemoteNodeRosterEntry[], paused: string[] = []) => new QueueJobComputers({
    file, roster: () => nodes, testMachines: () => [],
    choices: () => paused.map(id => ({ id, paused: true, sessions: true })),
  });
  const list = (nodes: RemoteNodeRosterEntry[], computers = saved(nodes)) => listRemoteNodesForTool(nodes, () => computers.list());

  it('reports the saved switch, limit, pause and project checks beside what the computer reported', () => {
    const nodes = [node('pc')];
    const computers = saved(nodes, ['pc']);
    computers.setTakesJobs('pc', true);
    computers.setJobsAtOnce('pc', 6);
    computers.recordProjectCheck('pc', 'app-1', {
      ok: true, checkedAt: 10, problem: null, summary: 'Checks took 2 s.', revision: 'a'.repeat(40),
    });
    computers.recordProjectCheck('pc', 'other-2', {
      ok: false, checkedAt: 11, problem: 'A step failed.', summary: 'A step failed.', failure: 'failed',
    });

    expect(list(nodes, computers).nodes[0]?.planQueueJobs).toEqual({
      label: 'pc', takesJobs: true, paused: true, jobsAtOnce: 6, queueJobs: 1,
      signIns: [
        { provider: 'claude', profileId: 'legacy', state: 'signed-in' },
        { provider: 'claude', profileId: 'pool-a', state: 'signed-out' },
      ],
      projectChecks: [
        { project: 'app-1', ok: true, checkedAt: 10, summary: 'Checks took 2 s.', revision: 'a'.repeat(40) },
        { project: 'other-2', ok: false, checkedAt: 11, summary: 'A step failed.', failure: 'failed' },
      ],
    });
  });

  it('never passes on a sign-in address or expiry', () => {
    expect(JSON.stringify(list([node('pc')]).nodes[0]?.planQueueJobs)).not.toMatch(/example\.invalid|expiresAt|identity/);
  });

  it('shows an account on its one-year token as placement reads it', () => {
    setClaudeTokenCoverage(profileId => profileId === 'pool-a');

    expect(list([node('pc', { ...REPORTED, claudeToken: 1 })]).nodes[0]?.planQueueJobs).toMatchObject({
      claudeToken: 1,
      signIns: [{ profileId: 'legacy', state: 'signed-in' }, { profileId: 'pool-a', state: 'signed-in' }],
    });
    expect(list([node('pc')]).nodes[0]?.planQueueJobs?.signIns?.[1]).toMatchObject({ state: 'signed-out' });
  });

  it('reports no ability or sign-ins for a disconnected computer, only what is saved here', () => {
    const nodes = [node('pc', { ...REPORTED, claudeToken: 1 }, false)];
    const computers = saved(nodes);
    computers.setTakesJobs('pc', true);

    expect(list(nodes, computers).nodes[0]?.planQueueJobs).toEqual({
      label: 'pc', takesJobs: true, paused: false, jobsAtOnce: 2, projectChecks: [],
    });
  });

  it('omits ability and sign-ins an older worker does not report, and values it does not recognise', () => {
    const older = list([node('old', {})]).nodes[0]?.planQueueJobs;
    expect(older).not.toHaveProperty('queueJobs');
    expect(older).not.toHaveProperty('signIns');

    const odd = { queueJobs: 2, claudeToken: true } as unknown as Partial<WorkerNodeCapabilities>;
    const unrecognised = list([node('odd', odd)]).nodes[0]?.planQueueJobs;
    expect(unrecognised).not.toHaveProperty('queueJobs');
    expect(unrecognised).not.toHaveProperty('claudeToken');
  });

  it('drops a malformed sign-in list one computer sent and still lists every computer', () => {
    // node.register checks a parsed copy, which drops these, then keeps the original capabilities.
    const malformed = [
      'not-a-list',
      [{ provider: 'claude', profileId: 'Bad Profile!', state: 'signed-in' }],
      [{ provider: 'claude', profileId: 'pool-a', state: 'maybe' }],
    ];
    for (const signIns of malformed) {
      const nodes = [node('odd', { queueJobs: 1, signIns } as unknown as Partial<WorkerNodeCapabilities>), node('pc')];

      const result = list(nodes);

      expect(result.nodes.map(entry => entry.id)).toEqual(['odd', 'pc']);
      expect(result.nodes[0]?.planQueueJobs).toMatchObject({ queueJobs: 1 });
      expect(result.nodes[0]?.planQueueJobs).not.toHaveProperty('signIns');
      expect(result.nodes[1]?.planQueueJobs?.signIns).toHaveLength(2);
    }
  });

  it('adds nothing for a computer the queue does not know, and writes nothing', () => {
    const nodes = [node('pc'), node('stranger')];
    const computers = saved([nodes[0]!]);

    const result = list(nodes, computers);

    expect(result.nodes[1]).not.toHaveProperty('planQueueJobs');
    expect(result.nodes[0]?.planQueueJobs).toMatchObject({ takesJobs: false });
    expect(result).not.toHaveProperty('planQueueJobsError');
    expect(existsSync(file)).toBe(false);
  });

  it('adds nothing for a computer whose pairing was just removed while its connection is still open', () => {
    // As in production, the tool and the queue read the same roster, which keeps a revoked worker until it disconnects.
    const revoked = { ...node('pc'), registeredAt: undefined };
    const nodes = [node('laptop'), revoked];
    saved([node('pc'), node('laptop')]).setTakesJobs('pc', true);

    const result = list(nodes);

    expect(result.nodes.map(entry => entry.id)).toEqual(['laptop', 'pc']);
    expect(result.nodes[1]).not.toHaveProperty('planQueueJobs');
    expect(result.nodes[0]?.planQueueJobs).toMatchObject({ takesJobs: false });
  });

  it('names the saved choices file when it cannot be opened at all', () => {
    mkdirSync(file);

    const result = list([node('pc')]);

    expect(result.nodes.map(entry => entry.id)).toEqual(['pc']);
    expect(result.planQueueJobsError).toBe(`The Plan Queue computers file ${file} can't be read: it could not be opened (EISDIR).`);
  });

  it('still lists the computers and names the reason when the saved choices cannot be read', () => {
    writeFileSync(file, '{"version":9}');

    const result = list([node('pc')]);

    expect(result).toMatchObject({ connectedCount: 1, totalCount: 1, nodes: [{ id: 'pc' }] });
    expect(result.planQueueJobsError).toBe(`The Plan Queue computers file ${file} can't be read: Invalid input: expected 1.`);
    expect(result.nodes[0]).not.toHaveProperty('planQueueJobs');
    expect(readFileSync(file, 'utf8')).toBe('{"version":9}');
  });

  it('names the settings file that is not valid JSON without repeating what is in it', () => {
    const broken = '{"computers": SYNTHETIC-FIXTURE-TEXT';
    writeFileSync(file, broken);

    const result = list([node('pc')]);

    expect(result.nodes.map(entry => entry.id)).toEqual(['pc']);
    expect(result.planQueueJobsError).toBe(`The Plan Queue computers file ${file} can't be read: it is not valid JSON.`);
    expect(result.planQueueJobsError).not.toContain('SYNTHETIC');
    expect(readFileSync(file, 'utf8')).toBe(broken);
  });

  it('names the test machine settings file that is not valid JSON without repeating what is in it', () => {
    const machinesFile = join(folder, 'config.json');
    const broken = '{"host": SYNTHETIC-FIXTURE-TEXT';
    writeFileSync(machinesFile, broken);
    const nodes = [node('pc')];
    const computers = new QueueJobComputers({
      file, roster: () => nodes, choices: () => [], testMachines: () => readTestMachines(folder),
    });

    const result = list(nodes, computers);

    expect(result.nodes.map(entry => entry.id)).toEqual(['pc']);
    expect(result.planQueueJobsError).toBe(`The test machine settings file ${machinesFile} can't be read: it is not valid JSON.`);
    expect(result.planQueueJobsError).not.toContain('SYNTHETIC');
    expect(readFileSync(machinesFile, 'utf8')).toBe(broken);
  });
});
