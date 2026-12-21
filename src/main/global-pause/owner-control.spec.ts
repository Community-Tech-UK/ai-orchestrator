import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GlobalPauseEntry, GlobalPauseState } from '@contracts/schemas/global-pause';
import {
  createOwnerControlHandler,
  ownerControlSocketPath,
  requestOwnerControl,
  startOwnerControlServer,
  type OwnerControlDeps,
  type OwnerControlReply,
  type OwnerControlServer,
} from './owner-control';

function state(overrides: Partial<GlobalPauseState> = {}): GlobalPauseState {
  return {
    phase: 'none', since: null, reason: null, batchId: null, entries: [], heldInstanceIds: [], totalNotes: 0,
    completedNotes: 0, resumeInterrupted: false, stale: false, summary: null, ...overrides,
  };
}

const heldSession = {
  id: 'entry-1', kind: 'session', targetId: 'session-secret-id', displayName: 'Secret project', wasBusy: true,
  noteText: 'Private continuation note', noteKind: 'agent', state: 'ready', voidReason: null, createdAt: 1, updatedAt: 1,
} as GlobalPauseEntry;

describe('owner control handler', () => {
  let current: GlobalPauseState;
  let agentSwitch: boolean;
  let deps: OwnerControlDeps & {
    pause: { getState: ReturnType<typeof vi.fn>; pauseForRestart: ReturnType<typeof vi.fn>; resume: ReturnType<typeof vi.fn> };
    restart: { request: ReturnType<typeof vi.fn> };
    reloadWindow: ReturnType<typeof vi.fn>;
    confirmOnMac: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    current = state();
    agentSwitch = false;
    deps = {
      pause: { getState: vi.fn(() => current), pauseForRestart: vi.fn(async () => undefined), resume: vi.fn(async () => undefined) },
      restart: { request: vi.fn(() => ({ accepted: true as const, message: 'Restart started.' })) },
      reloadWindow: vi.fn(async () => undefined),
      agentRestartAllowed: () => agentSwitch,
      confirmOnMac: vi.fn(async () => false),
      log: vi.fn(),
    };
  });

  it('reports status without notes or session identities', async () => {
    current = state({ phase: 'ready', since: 5, entries: [heldSession], heldInstanceIds: ['session-secret-id'], summary: 'Private summary' });
    const reply = await createOwnerControlHandler(deps)('status');
    expect(reply).toEqual({ phase: 'ready', since: 5, reason: null, message: 'Paused and safe to restart.' });
    expect(JSON.stringify(reply)).not.toMatch(/Secret|Private|session-secret-id/);
  });

  it('pauses for restart through GlobalPauseService without asking', async () => {
    await createOwnerControlHandler(deps)('pause-for-restart');
    expect(deps.pause.pauseForRestart).toHaveBeenCalledWith({ withNotes: true });
    expect(deps.confirmOnMac).not.toHaveBeenCalled();
  });

  it('refuses to pause again while a pause is under way or ready', async () => {
    current = state({ phase: 'ready' });
    await expect(createOwnerControlHandler(deps)('pause-for-restart')).rejects.toThrow('already paused (ready)');
    expect(deps.pause.pauseForRestart).not.toHaveBeenCalled();
  });

  it('tries a pause again after it stopped partway, and can resume it instead', async () => {
    current = state({ phase: 'collecting', collectionFailed: true });
    expect((await createOwnerControlHandler(deps)('status')).message).toContain('stopped partway');
    await createOwnerControlHandler(deps)('pause-for-restart');
    expect(deps.pause.pauseForRestart).toHaveBeenCalledWith({ withNotes: true });
    agentSwitch = true;
    await createOwnerControlHandler(deps)('resume');
    expect(deps.pause.resume).toHaveBeenCalledTimes(1);
    current = state({ phase: 'collecting' });
    await expect(createOwnerControlHandler(deps)('pause-for-restart')).rejects.toThrow('already paused (collecting)');
  });

  it('reloads the window without asking', async () => {
    await createOwnerControlHandler(deps)('reload-window');
    expect(deps.reloadWindow).toHaveBeenCalledWith('owner-cli:reload-window');
  });

  it('does not restart or resume when the switch is off and nobody clicks Allow', async () => {
    await expect(createOwnerControlHandler(deps)('restart')).rejects.toThrow('Not allowed');
    expect(deps.confirmOnMac).toHaveBeenCalledWith('restart', current);
    expect(deps.restart.request).not.toHaveBeenCalled();

    current = state({ phase: 'ready', entries: [heldSession] });
    await expect(createOwnerControlHandler(deps)('resume')).rejects.toThrow('Not allowed');
    expect(deps.pause.resume).not.toHaveBeenCalled();
  });

  it('restarts through SafeRestartService as the owner once James clicks Allow', async () => {
    deps.confirmOnMac.mockResolvedValueOnce(true);
    const reply = await createOwnerControlHandler(deps)('restart');
    expect(deps.restart.request).toHaveBeenCalledWith({ kind: 'owner', via: 'cli' }, expect.any(Function));
    expect(reply.message).toBe('Restart started.');
  });

  it('restarts and resumes without asking when the agent switch is on', async () => {
    agentSwitch = true;
    await createOwnerControlHandler(deps)('restart');
    expect(deps.restart.request).toHaveBeenCalledTimes(1);
    current = state({ phase: 'resuming', resumeInterrupted: true });
    await createOwnerControlHandler(deps)('resume');
    expect(deps.pause.resume).toHaveBeenCalledTimes(1);
    expect(deps.confirmOnMac).not.toHaveBeenCalled();
  });

  it('keeps only one Allow question on the Mac at a time', async () => {
    let answer: (allowed: boolean) => void = () => undefined;
    deps.confirmOnMac.mockImplementationOnce(() => new Promise<boolean>((resolve) => { answer = resolve; }));
    const handle = createOwnerControlHandler(deps);
    const first = handle('restart');
    await vi.waitFor(() => expect(deps.confirmOnMac).toHaveBeenCalledTimes(1));
    await expect(handle('restart')).rejects.toThrow('A question is already waiting on the Mac');
    expect(deps.confirmOnMac).toHaveBeenCalledTimes(1);

    answer(true);
    await expect(first).resolves.toMatchObject({ message: 'Restart started.' });
    deps.confirmOnMac.mockResolvedValueOnce(false);
    await expect(handle('restart')).rejects.toThrow('Not allowed');
    expect(deps.confirmOnMac).toHaveBeenCalledTimes(2);
  });

  it('does not resume if the pause ended while James was being asked', async () => {
    current = state({ phase: 'ready', entries: [heldSession] });
    deps.confirmOnMac.mockImplementationOnce(async () => { current = state(); return true; });
    await expect(createOwnerControlHandler(deps)('resume')).rejects.toThrow('Nothing is waiting to be resumed any more');
    expect(deps.pause.resume).not.toHaveBeenCalled();
  });

  it('refuses before asking when the request cannot apply', async () => {
    current = state({ phase: 'holding' });
    await expect(createOwnerControlHandler(deps)('restart')).rejects.toThrow('already paused (holding)');
    await expect(createOwnerControlHandler(deps)('resume')).rejects.toThrow('Nothing is waiting to be resumed');
    expect(deps.confirmOnMac).not.toHaveBeenCalled();
  });
});

describe('owner control socket path', () => {
  it('is refused on Windows, like the home base channel', () => {
    expect(ownerControlSocketPath('C:\\Users\\james\\AppData\\harness', 'win32')).toBeNull();
  });
  it('is refused when the path is too long for a Unix socket', () => {
    expect(ownerControlSocketPath(`/tmp/${'x'.repeat(120)}`, 'darwin')).toBeNull();
  });
});

// Unix sockets have a short path limit, so the data folder sits directly under /tmp.
describe.skipIf(process.platform === 'win32')('owner control socket', () => {
  const reply: OwnerControlReply = { phase: 'none', since: null, reason: null, message: 'Nothing is paused.' };
  let dataDir: string;
  let server: OwnerControlServer | null;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.platform() === 'darwin' ? '/tmp' : os.tmpdir(), 'oc-'));
    server = null;
  });
  afterEach(async () => {
    await server?.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const rawRequest = (line: string): Promise<string> => new Promise((resolve) => {
    const socket = net.connect(ownerControlSocketPath(dataDir)!);
    let text = '';
    socket.on('data', (chunk) => { text += chunk.toString(); });
    socket.on('close', () => resolve(text));
    socket.on('error', () => resolve(text));
    socket.once('connect', () => socket.write(line));
  });

  it('answers over a file only the owner can open', async () => {
    const handle = vi.fn(async () => reply);
    server = await startOwnerControlServer({ dataDir, handle });
    expect(fs.statSync(ownerControlSocketPath(dataDir)!).mode & 0o777).toBe(0o600);
    await expect(requestOwnerControl(dataDir, 'status')).resolves.toEqual(reply);
    expect(handle).toHaveBeenCalledWith('status');
  });

  it('passes on a plain refusal', async () => {
    server = await startOwnerControlServer({ dataDir, handle: async () => { throw new Error('Not allowed: nobody clicked Allow.'); } });
    await expect(requestOwnerControl(dataDir, 'restart')).rejects.toThrow('Not allowed: nobody clicked Allow.');
  });

  it('rejects unknown methods and extra fields without running anything', async () => {
    const handle = vi.fn(async () => reply);
    server = await startOwnerControlServer({ dataDir, handle });
    for (const line of [{ method: 'discard' }, { method: 'status', instanceId: 'x' }, { method: 'restart', force: true }]) {
      expect(JSON.parse(await rawRequest(`${JSON.stringify(line)}\n`))).toEqual({ ok: false, error: 'That request was not understood.' });
    }
    expect(JSON.parse(await rawRequest('not json\n'))).toEqual({ ok: false, error: 'That request was not understood.' });
    expect(handle).not.toHaveBeenCalled();
  });

  it('never sends a reply carrying more than phase, time, reason and message', async () => {
    const leaky = { ...reply, entries: [heldSession] } as unknown as OwnerControlReply;
    server = await startOwnerControlServer({ dataDir, handle: async () => leaky });
    const text = await rawRequest(`${JSON.stringify({ method: 'status' })}\n`);
    expect(text).not.toContain('Private continuation note');
    expect(JSON.parse(text).ok).toBe(false);
  });

  it('drops a connection that never sends a request', async () => {
    server = await startOwnerControlServer({ dataDir, handle: async () => reply, idleTimeoutMs: 50 });
    await expect(rawRequest('{"method":"status"')).resolves.toBe('');
  });

  it('says Harness is not running when nothing is listening', async () => {
    await expect(requestOwnerControl(dataDir, 'status')).rejects.toThrow(/not running/);
  });
});
