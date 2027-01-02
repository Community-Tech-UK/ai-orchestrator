import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createNodeConnectionToolDefinitions, createNodeConnectionForwarderTools } from '../mcp/orchestrator-node-connection-tools';
import { relayWindowsJob } from '../../worker-agent/windows-job-relay';
import { dispatchWindowsJob } from './dispatch-windows-job';
import { WindowsJobArgs } from './windows-job';
import type { WorkerNodeInfo } from '../../shared/types/worker-node.types';

const node = randomUUID();
const session = randomUUID();
const id = randomUUID();
const worker = { id: node, capabilities: { platform: 'win32' } } as WorkerNodeInfo;
const target = { node, environment: 'trial' as const };
const proposal = {
  memoryMiB: 4096, diskGiB: 64, expiresUtc: '2030-01-01T00:00:00Z',
  mediaSha256: 'a'.repeat(64), packageSha256: 'b'.repeat(64),
};
const request = { ...target, operation: 'propose' as const, id, proposal };
const options = { enabled: true, trial: true, thread: () => session, resolve: () => worker, send: vi.fn() };

describe('windows_job', () => {
  it('binds the authenticated caller across discovery, worker dispatch and the loopback relay', async () => {
    const answer = { id, status: 'pending', progress: 'Awaiting the paired Mac.' };
    const http = vi.fn(async () => Response.json(answer));
    const send = vi.fn(async (_node, _method, params) => relayWindowsJob(params, node, 'win32', http));
    const tools = createNodeConnectionToolDefinitions({
      instanceId: session, windowsJob: p => dispatchWindowsJob(p, { ...options, send }),
    });
    const call = vi.fn(async (_name, args) => tools.find(t => t.name === 'windows_job')!.handler(args));
    const forward = createNodeConnectionForwarderTools({ call }).find(t => t.name === 'windows_job')!;
    await expect(forward.handler(request)).resolves.toEqual(answer);
    expect(call).toHaveBeenCalledWith('orchestrator_tools.windows_job', request);
    expect(send).toHaveBeenCalledWith(node, 'windows.job', { session, request }, 15000);
    expect(http).toHaveBeenCalledWith('http://127.0.0.1:49632/job', expect.objectContaining({
      body: JSON.stringify({ session, request: WindowsJobArgs.parse(request) }), redirect: 'error',
    }));
  });

  it('keeps restored sessions on their original thread and separates other callers', async () => {
    const other = randomUUID();
    const deps = {
      ...options, thread: (instance: string) => instance === 'unrelated' ? other : session,
      send: vi.fn(async (_node, _method, data) => ({
        id, status: data.session === session ? 'paused' : 'refused', progress: '',
      })),
    };
    const resume = (instance: string) => dispatchWindowsJob({
      session: instance, request: { ...target, id, operation: 'resume' },
    }, deps);
    expect((await resume('initial')).status).toBe('paused');
    expect((await resume('restored')).status).toBe('paused');
    expect((await resume('unrelated')).status).toBe('refused');
    expect(deps.send.mock.calls.map(call => call[2].session)).toEqual([session, session, other]);
  });

  it('matches Windows receipts when the caller supplies an uppercase job id', async () => {
    const upper = { ...request, id: id.toUpperCase() };
    const answer = { id, status: 'checking', progress: 'Checking resources.' };
    const send = vi.fn(async () => answer);
    await expect(dispatchWindowsJob({ session, request: upper }, { ...options, send })).resolves.toEqual(answer);
    expect(send).toHaveBeenCalledWith(node, 'windows.job', { session, request }, 15000);
  });

  it.each([{ operation: 'approve' }, { approved: true }, { signature: 'invalid' }, { session },
    { proposal: { ...proposal, memoryMiB: 16384 } }, { proposal: { ...proposal, path: 'file' } },
    { proposal: { ...proposal, licenceAccepted: true } }, { proposal: { ...proposal, names: ['existing'] } },
  ])('rejects a caller override %j', override => {
    expect(WindowsJobArgs.safeParse({ ...request, ...override }).success).toBe(false);
  });

  it('refuses wrong workers, aliases, trial crossover and disabled actions before contacting Windows', async () => {
    const payload = { session, request };
    await expect(relayWindowsJob(payload, randomUUID())).rejects.toThrow('another worker');
    for (const change of [{ enabled: false }, { trial: false }, { resolve: () => ({ ...worker, id: 'another' }) }]) {
      await expect(dispatchWindowsJob(payload, { ...options, ...change })).rejects.toThrow();
    }
    expect(options.send).not.toHaveBeenCalled();
  });

  it.each([400, 403, 404, 503])('distinguishes HTTP %i from a missing job record', async code => {
    const payload = { session, request: { ...target, operation: 'status' as const, id } };
    const send = async () => relayWindowsJob(payload, node, 'win32', async () => new Response('private', { status: code }));
    const result = await dispatchWindowsJob(payload, { ...options, send });
    expect(result).toMatchObject(code === 400 || code === 403 ? { id, status: 'refused' } : { status: 'unavailable' });
    expect(result.progress).not.toContain('private');
  });

  it('requires an explicit missing record for the exact job and never retries automatically', async () => {
    const payload = { session, request: { ...target, operation: 'status' as const, id } };
    const answer = { id, status: 'notFound', progress: 'No record of this job.' };
    const http = vi.fn(async () => Response.json(answer));
    const send = async () => relayWindowsJob(payload, node, 'win32', http);
    await expect(dispatchWindowsJob(payload, { ...options, send })).resolves.toEqual(answer);
    expect(http).toHaveBeenCalledTimes(1);
    http.mockResolvedValueOnce(Response.json({ ...answer, id: randomUUID() }));
    await expect(dispatchWindowsJob(payload, { ...options, send })).resolves.toMatchObject({ status: 'unavailable' });
  });

  it('reports older workers, denied inventory, missing service and unrelated replies distinctly', async () => {
    const payload = { session, request };
    const old = async () => { throw new Error('Unknown method: windows.job'); };
    await expect(dispatchWindowsJob(payload, { ...options, send: old })).resolves.toMatchObject({ status: 'unsupported' });
    const denied = { id, status: 'failed', progress: 'Windows denied access. Inventory is unknown.' };
    await expect(relayWindowsJob(payload, node, 'win32', async () => Response.json(denied))).resolves.toEqual(denied);
    await expect(relayWindowsJob(payload, node, 'win32', old)).resolves.toMatchObject({ status: 'unavailable' });
    const other = async () => ({ ...denied, id: randomUUID() });
    await expect(dispatchWindowsJob(payload, { ...options, send: other })).rejects.toThrow('receipt');
  });
});
