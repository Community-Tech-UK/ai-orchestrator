import { beforeEach, describe, expect, it, vi } from 'vitest';

const linearRun = vi.hoisted(() => new Set<string>());
const coordinator = vi.hoisted(() => ({ sessionFolder: vi.fn(), startLinearRun: vi.fn() }));
const preview = vi.hoisted(() => ({ load: vi.fn(), loadText: vi.fn() }));
const noteFailure = vi.hoisted(() => vi.fn());

vi.mock('../instance/lifecycle/linear-run-session-scoping', () => ({ isInstanceLinearRun: (id: string) => linearRun.has(id) }));
vi.mock('./plan-queue-coordinator', () => ({ getPlanQueueCoordinator: () => coordinator }));
vi.mock('./linear/linear-start-sources', () => ({
  linearStartSources: () => ({ preview, readTeams: () => [], isTeamReady: async () => ({ ready: true }), connectionReason: () => null }),
  readPreviewNotingFailure: async <T>(read: () => Promise<T>) => {
    try { return await read(); } catch (error) { noteFailure(); throw error; }
  },
}));

import { startTicketsFromCommand, ticketCommandBriefCut, TICKET_COMMAND_LINEAR_SESSION, TICKET_COMMAND_NO_FOLDER } from './plan-queue-ticket-command-start';

const row = (id: string, identifier: string, reason: string | null = null) => ({ id, identifier, canTick: reason === null, reason });

describe('startTicketsFromCommand', () => {
  beforeEach(() => {
    linearRun.clear();
    vi.clearAllMocks();
    coordinator.sessionFolder.mockReturnValue('/repo');
    preview.load.mockResolvedValue({ previewId: 'preview-1', rows: [row('l-2', 'ORC-2'), row('l-3', 'ORC-3'), row('l-4', 'ORC-4')] });
    preview.loadText.mockResolvedValue({ overLimit: false });
    coordinator.startLinearRun.mockResolvedValue({ run: { id: 'run-1' }, excluded: [], accountNotes: ['a note'] });
  });

  it('loads the caller\'s folder\'s list, reads each named ticket, and starts the run with the caller as owner', async () => {
    const result = await startTicketsFromCommand('caller-1', ['orc-4', 'ORC-2', 'ORC-2']);
    expect(coordinator.sessionFolder).toHaveBeenCalledWith('caller-1');
    expect(preview.load).toHaveBeenCalledWith('/repo');
    expect(preview.loadText.mock.calls).toEqual([['preview-1', 'l-4'], ['preview-1', 'l-2']]);
    expect(coordinator.startLinearRun).toHaveBeenCalledWith(
      { parentInstanceId: 'caller-1', previewId: 'preview-1', linearIds: ['l-4', 'l-2'] },
      expect.objectContaining({ preview }),
    );
    expect(result).toEqual({ runId: 'run-1', started: ['ORC-4', 'ORC-2'], alreadyInARun: [], notes: ['a note'] });
  });

  it('passes back the page\'s warning for a ticket whose brief will be cut, before the account notes', async () => {
    preview.loadText.mockImplementation(async (_previewId: string, linearId: string) => ({ overLimit: linearId === 'l-3' }));
    const result = await startTicketsFromCommand('caller-1', ['ORC-2', 'ORC-3']);
    expect(result.notes).toEqual([ticketCommandBriefCut('ORC-3'), 'a note']);
  });

  it('names the tickets another run already holds instead of counting them as started', async () => {
    coordinator.startLinearRun.mockResolvedValue({ run: { id: 'run-1' }, excluded: ['ORC-3'], accountNotes: [] });
    await expect(startTicketsFromCommand('caller-1', ['ORC-2', 'ORC-3'])).resolves.toEqual({ runId: 'run-1', started: ['ORC-2'], alreadyInARun: ['ORC-3'], notes: [] });
  });

  it('refuses a session working on a Linear ticket before reading anything', async () => {
    linearRun.add('caller-1');
    await expect(startTicketsFromCommand('caller-1', ['ORC-2'])).rejects.toThrow(TICKET_COMMAND_LINEAR_SESSION);
    expect(preview.load).not.toHaveBeenCalled();
    expect(coordinator.startLinearRun).not.toHaveBeenCalled();
  });

  it('refuses a session with no folder', async () => {
    coordinator.sessionFolder.mockReturnValue(null);
    await expect(startTicketsFromCommand('caller-1', ['ORC-2'])).rejects.toThrow(TICKET_COMMAND_NO_FOLDER);
    expect(preview.load).not.toHaveBeenCalled();
  });

  it('refuses a ticket that is not waiting in the folder\'s list, naming the ones that can start, and reads no text', async () => {
    preview.load.mockResolvedValue({ previewId: 'preview-1', rows: [row('l-2', 'ORC-2'), row('l-3', 'ORC-3', 'Waiting for ORC-1'), row('l-4', 'ORC-4')] });
    await expect(startTicketsFromCommand('caller-1', ['ORC-2', 'ORC-9'])).rejects.toThrow('ORC-9 is not waiting to start in this session\'s folder. Waiting: ORC-2, ORC-4.');
    preview.load.mockResolvedValue({ previewId: 'preview-2', rows: [] });
    await expect(startTicketsFromCommand('caller-1', ['ORC-2'])).rejects.toThrow('ORC-2 is not waiting to start in this session\'s folder. No tickets are waiting.');
    expect(preview.loadText).not.toHaveBeenCalled();
    expect(coordinator.startLinearRun).not.toHaveBeenCalled();
  });

  it('refuses a listed ticket that cannot start, in the page\'s words, before reading any text', async () => {
    preview.load.mockResolvedValue({ previewId: 'preview-1', rows: [row('l-2', 'ORC-2'), row('l-3', 'ORC-3', 'Waiting for ORC-1')] });
    await expect(startTicketsFromCommand('caller-1', ['ORC-2', 'ORC-3'])).rejects.toThrow('ORC-3 cannot be started: Waiting for ORC-1');
    expect(preview.loadText).not.toHaveBeenCalled();
    expect(coordinator.startLinearRun).not.toHaveBeenCalled();
  });

  it('passes a failed read on, noted like every preview read, and starts nothing', async () => {
    preview.loadText.mockRejectedValue(new Error('read failed'));
    await expect(startTicketsFromCommand('caller-1', ['ORC-2'])).rejects.toThrow('read failed');
    expect(noteFailure).toHaveBeenCalledTimes(1);
    expect(coordinator.startLinearRun).not.toHaveBeenCalled();
  });
});
