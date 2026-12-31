import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import * as http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { OrchestratorMcpServer } from '../../../shared/types/mcp-orchestrator.types';
import type { OrchestratorRuntimeInjectionProvider } from '../../../shared/types/mcp-scopes.types';

const liveTest = vi.hoisted(() => ({ on: true }));
vi.mock('../../app/live-test-context', () => ({ isHarnessLiveTest: () => liveTest.on }));

import { callLinearTool, callLinearWriteTool, type LinearCallDependencies } from './linear-call';
import { LIVE_TEST_LINEAR_CONNECTOR_ID } from '../../../shared/utils/linear-reach';
import { checkLinearConnectorRecord, setLiveTestLinearStandInAddress } from './linear-connector-address';
import { LIVE_TEST_LINEAR_MAX_REQUEST_BYTES, LiveTestLinearStandIn, type LiveTestLinearStandInDeps } from './linear-live-test-stand-in';
import { LIVE_TEST_LINEAR_STAND_IN_FILE, liveTestLinearStandInStoreIn } from './linear-live-test-stand-in-state';
import { LinearWhoAmISchema } from './linear-result-schemas';
import { LINEAR_COMMENT_MAX_CHARS, LINEAR_PAGE_MAX_ITEMS, LINEAR_STATE_HISTORY_MAX_ITEMS } from './linear-ticket-schemas';
import { LinearCallCounter, listLinearTicketsByTeamStatus, readLinearTicket, listLinearTicketComments } from './linear-tickets';
import { moveLinearTicket, postLinearComment } from './linear-write';
import { readTicketStatus } from './linear-ticket-status';
import { readReadySince } from './linear-ready-since';

interface Harness {
  standIn: LiveTestLinearStandIn;
  connectors: Map<string, OrchestratorMcpServer>;
  /** The AI tools given each connector, saved beside the record as the app's own store does. */
  access: Map<string, OrchestratorRuntimeInjectionProvider[]>;
  tokens: Map<string, string>;
  saved: { connection: { connectorId: string } | null };
  forgotten: number;
  clock: { at: number };
  deps: LinearCallDependencies;
  standInDeps: LiveTestLinearStandInDeps;
  profile: string;
  record: string;
}

const folders: string[] = [];
function profileFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), 'lt-linear-'));
  folders.push(folder);
  return folder;
}

function harness(): Harness {
  const connectors = new Map<string, OrchestratorMcpServer>();
  const access = new Map<string, OrchestratorRuntimeInjectionProvider[]>();
  const tokens = new Map<string, string>();
  const profile = profileFolder();
  const state: Harness = {
    profile, record: join(profile, LIVE_TEST_LINEAR_STAND_IN_FILE), standInDeps: undefined as unknown as LiveTestLinearStandInDeps,
    connectors, access, tokens, saved: { connection: null }, forgotten: 0, clock: { at: Date.parse('2026-12-19T10:00:00Z') },
    standIn: undefined as unknown as LiveTestLinearStandIn,
    deps: undefined as unknown as LinearCallDependencies,
  };
  const deps: LiveTestLinearStandInDeps = {
    isLiveTest: () => liveTest.on,
    upsertConnector: ({ injectInto, ...input }) => {
      const record = { scope: 'orchestrator', createdAt: 1, updatedAt: 1, ...input } as unknown as OrchestratorMcpServer;
      connectors.set(record.id, record);
      access.set(record.id, injectInto);
      return record;
    },
    deleteConnector: (id) => { connectors.delete(id); access.delete(id); tokens.delete(id); },
    getConnector: (id) => {
      const record = connectors.get(id);
      return record ? { record, injectInto: access.get(id) ?? [] } : null;
    },
    setBearerToken: (id, token) => { tokens.set(id, token); },
    readBearerToken: async (id) => tokens.get(id),
    kept: liveTestLinearStandInStoreIn(profile),
    readConnection: () => state.saved.connection as ReturnType<LiveTestLinearStandInDeps['readConnection']>,
    forgetConnection: () => { state.forgotten += 1; state.saved.connection = null; },
    now: () => state.clock.at,
  };
  state.standInDeps = deps;
  state.standIn = new LiveTestLinearStandIn(deps);
  state.deps = {
    readConnection: () => ({ connectorId: LIVE_TEST_LINEAR_CONNECTOR_ID, userId: 'u', userName: 'u', workspaceName: 'w', confirmedAt: 1 }),
    getConnector: (id) => connectors.get(id) ?? null,
    auth: {
      getAccessToken: async (id: string) => tokens.get(id),
      status: () => ({ state: 'signed-in' }),
    } as unknown as LinearCallDependencies['auth'],
    // The app's own rule, not a test double: the stand-in is accepted only through `setLiveTestLinearStandInAddress`.
    checkRecord: checkLinearConnectorRecord,
    timeoutMs: 5000,
  };
  return state;
}

/**
 * What quitting the copy does to a stand-in: its server and accepted address go with the process, and the profile, the
 * connector and its token stay. Returns the stand-in the reopened copy would make.
 */
async function quitAndReopen(h: Harness): Promise<LiveTestLinearStandIn> {
  const { listener } = h.standIn as unknown as { listener: http.Server | null };
  if (listener) {
    listener.closeAllConnections();
    await new Promise<void>((resolve) => listener.close(() => resolve()));
    // Unlike a real quit, the client lives on in this process: give it one turn of the event loop to read the closed
    // connection, or its next request goes out on the dead socket.
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  }
  setLiveTestLinearStandInAddress(null);
  h.standIn = new LiveTestLinearStandIn(h.standInDeps);
  return h.standIn;
}

/** POSTs `firstPart` of a body, never finishes it, and reports the status the server answers with. */
function statusOfUnfinishedRequest(url: string, headers: Record<string, string>, firstPart: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = http.request(url, { method: 'POST', headers });
    request.on('response', (response) => {
      resolve(response.statusCode!);
      request.destroy();
    });
    request.on('error', reject);
    request.write(firstPart);
  });
}

describe('live-test stand-in Linear', () => {
  let h: Harness;
  beforeEach(() => { liveTest.on = true; h = harness(); });
  afterEach(async () => {
    await h.standIn.clear();
    setLiveTestLinearStandInAddress(null);
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  it('refuses to start outside a live-test copy, and the address rule refuses the address there', async () => {
    liveTest.on = false;
    await expect(h.standIn.start()).rejects.toThrow('only available in a live-test copy');
    expect(() => setLiveTestLinearStandInAddress('http://127.0.0.1:5000/mcp')).toThrow('only accepted in a live-test copy');
    expect(h.connectors.size).toBe(0);
  });

  it('adds a bearer connector that only the exact stand-in address makes valid, and removes the acceptance on clear', async () => {
    const status = await h.standIn.start(2);
    const record = h.connectors.get(LIVE_TEST_LINEAR_CONNECTOR_ID)!;
    expect(status).toMatchObject({ running: true, connectorSaved: true, connectionSaved: false });
    expect(record).toMatchObject({ authType: 'bearer', transport: 'http', autoConnect: true });
    expect(h.access.get(LIVE_TEST_LINEAR_CONNECTOR_ID)).toEqual([]);
    expect(h.tokens.get(LIVE_TEST_LINEAR_CONNECTOR_ID)).toMatch(/^[0-9a-f]{48}$/);
    expect(checkLinearConnectorRecord(record)).toEqual({ ok: true });
    // Another port, https, another path, another host, and an off connector are all still refused.
    for (const url of [record.url!.replace(/:\d+/, ':1'), record.url!.replace('http:', 'https:'), `${record.url}x`, 'http://localhost:80/mcp', 'http://mcp.linear.app/mcp'])
      expect(checkLinearConnectorRecord({ ...record, url }).ok).toBe(false);
    expect(checkLinearConnectorRecord({ ...record, autoConnect: false })).toMatchObject({ ok: false, problem: 'off' });
    expect(checkLinearConnectorRecord({ ...record, authType: 'none' }).ok).toBe(false);
    await h.standIn.clear();
    expect(checkLinearConnectorRecord(record).ok).toBe(false);
    expect(h.connectors.size).toBe(0);
    expect(h.tokens.size).toBe(0);
  });

  it('accepts the stand-in address only on the record it made itself, with its bearer sign-in', async () => {
    await h.standIn.start(1);
    const record = h.connectors.get(LIVE_TEST_LINEAR_CONNECTOR_ID)!;
    for (const change of [{ authType: 'oauth' }, { id: 'another-connector' }, { kind: undefined }, { transport: 'sse' }] as const)
      expect(checkLinearConnectorRecord({ ...record, ...change }), JSON.stringify(change)).toMatchObject({ ok: false, problem: 'not-linear' });
  });

  it('lets only one of two overlapping starts run, and clear leaves nothing listening', async () => {
    const outcomes = await Promise.allSettled([h.standIn.start(), h.standIn.start()]);
    expect(outcomes.map((outcome) => outcome.status)).toEqual(['fulfilled', 'rejected']);
    expect((outcomes[1] as PromiseRejectedResult).reason).toMatchObject({ message: expect.stringContaining('already running') });
    const url = h.standIn.status().address!;
    expect((await h.standIn.clear()).running).toBe(false);
    await expect(fetch(url, { method: 'POST' })).rejects.toThrow();
  });

  it('a clear asked for while a start is still under way stops that start\'s server', async () => {
    const starting = h.standIn.start();
    const clearing = h.standIn.clear();
    const url = (await starting).address!;
    expect(await clearing).toMatchObject({ running: false, connectorSaved: false });
    expect(h.standIn.status().running).toBe(false);
    await expect(fetch(url, { method: 'POST' })).rejects.toThrow();
  });

  it('a start that fails after listening cleans up and leaves the next start free to run', async () => {
    const broken = harness();
    broken.tokens.set = () => { throw new Error('the credential store is unavailable'); };
    await expect(broken.standIn.start()).rejects.toThrow('credential store');
    expect(broken.standIn.status()).toMatchObject({ running: false, connectorSaved: false });
    await expect(broken.standIn.start()).rejects.toThrow('credential store');
  });

  it('only accepts a loopback /mcp address with a port', () => {
    for (const url of ['https://127.0.0.1:5000/mcp', 'http://127.0.0.1/mcp', 'http://127.0.0.1:5000/sse', 'http://example.test:5000/mcp', 'http://u@127.0.0.1:5000/mcp', 'http://127.0.0.1:5000/mcp?x=1'])
      expect(() => setLiveTestLinearStandInAddress(url), url).toThrow();
  });

  it('refuses a second start, and a start over a connector record already saved, without touching the first', async () => {
    await h.standIn.start();
    const first = h.standIn.status().address;
    await expect(h.standIn.start()).rejects.toThrow('already running');
    expect(h.standIn.status().address).toBe(first);
    await h.standIn.clear();
    h.connectors.set(LIVE_TEST_LINEAR_CONNECTOR_ID, { id: LIVE_TEST_LINEAR_CONNECTOR_ID } as OrchestratorMcpServer);
    await expect(h.standIn.start()).rejects.toThrow('already saved');
    expect(h.standIn.status().running).toBe(false);
    await expect(h.standIn.start(6)).rejects.toThrow('0 to 5');
  });

  it('answers Harness\'s own reads: who, tickets ready for Harness, text, history and comments', async () => {
    await h.standIn.start(2);
    const who = await callLinearTool('whoami', {}, LinearWhoAmISchema, h.deps);
    expect(who.user.email).toBe('live-test@example.invalid');
    const ready = await listLinearTicketsByTeamStatus('lt-team-orc', 'lt-status-ready', new LinearCallCounter(20), h.deps);
    expect(ready.value.map((ticket) => ticket.identifier)).toEqual(['ORC-1', 'ORC-2']);
    const detail = await readLinearTicket('ORC-1', new LinearCallCounter(20), h.deps);
    expect(detail.value.description).toContain('live-test ticket 1');
    expect(detail.value.stateHistory).toHaveLength(1);
    expect(await readTicketStatus('ORC-1', h.deps)).toEqual({ kind: 'status', statusId: 'lt-status-ready' });
    expect(await readReadySince('ORC-2', 'lt-status-ready', new LinearCallCounter(20), h.deps)).toBe(h.clock.at);
    expect((await listLinearTicketComments('ORC-1', new LinearCallCounter(20), h.deps)).value).toEqual([]);
    expect(await readTicketStatus('ORC-99', h.deps)).toEqual({ kind: 'gone' });
  });

  it('records Harness\'s writes: a move through In Progress to Ready for QA/Test and both comments', async () => {
    await h.standIn.start(1);
    h.clock.at += 1000;
    await moveLinearTicket('ORC-1', 'lt-status-progress', h.deps);
    await postLinearComment('ORC-1', 'Harness started work.', h.deps);
    h.clock.at += 60_000;
    await moveLinearTicket('ORC-1', 'lt-status-qa', h.deps);
    await postLinearComment('ORC-1', 'Harness landed the change.', h.deps);
    const [ticket] = h.standIn.status().tickets;
    expect(ticket.status).toBe('Ready for QA/Test');
    expect(ticket.history.map((stay) => stay.status)).toEqual(['Ready for Harness', 'In Progress', 'Ready for QA/Test']);
    expect(ticket.history.map((stay) => stay.endedAt === null)).toEqual([false, false, true]);
    expect(ticket.comments.map((comment) => comment.body)).toEqual(['Harness started work.', 'Harness landed the change.']);
    expect(await readTicketStatus('ORC-1', h.deps)).toEqual({ kind: 'status', statusId: 'lt-status-qa' });
    expect(h.standIn.status().calls).toMatchObject({ save_issue: 2, save_comment: 2 });
  });

  it('refuses a write to a ticket or status it does not have', async () => {
    await h.standIn.start(1);
    await expect(moveLinearTicket('ORC-7', 'lt-status-progress', h.deps)).rejects.toThrow();
    await expect(moveLinearTicket('ORC-1', 'status-from-elsewhere', h.deps)).rejects.toThrow();
    await expect(postLinearComment('ORC-7', 'hello', h.deps)).rejects.toThrow();
    expect(h.standIn.status().tickets[0]).toMatchObject({ status: 'Ready for Harness', comments: [] });
  });

  it('refuses an otherwise valid move or comment that carries an extra field, and changes nothing', async () => {
    await h.standIn.start(1);
    // `moveLinearTicket` and `postLinearComment` cannot send an extra field, so these go through the write call beneath them.
    const move = { id: 'ORC-1', state: 'lt-status-progress' };
    const comment = { issueId: 'ORC-1', body: 'hello' };
    await expect(callLinearWriteTool('save_issue', { ...move, title: 'Renamed' }, z.unknown(), h.deps))
      .rejects.toMatchObject({ code: 'unexpected-result', detail: expect.stringContaining('only moves') });
    await expect(callLinearWriteTool('save_comment', { ...comment, parentId: 'lt-comment-1-1' }, z.unknown(), h.deps))
      .rejects.toMatchObject({ code: 'unexpected-result', detail: expect.stringContaining('only adds a comment') });
    expect(h.standIn.status().tickets[0]).toMatchObject({ status: 'Ready for Harness', history: [{ endedAt: null }], comments: [] });
    // The same two writes without the extra field are accepted, so it was the field that was refused.
    await callLinearWriteTool('save_issue', move, z.unknown(), h.deps);
    await callLinearWriteTool('save_comment', comment, z.unknown(), h.deps);
    expect(h.standIn.status().tickets[0]).toMatchObject({ status: 'In Progress', comments: [{ body: 'hello' }] });
  });

  it('rejects a request without the token, and one with another token', async () => {
    await h.standIn.start(1);
    const url = h.standIn.status().address!;
    for (const headers of [{} as Record<string, string>, { authorization: 'Bearer another' }]) {
      const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: '{}' });
      expect(response.status).toBe(401);
    }
    expect(Object.keys(h.standIn.status().calls)).toEqual([]);
  });

  it('refuses a request without the token before reading its body', async () => {
    await h.standIn.start(1);
    // The body is never finished, so an answer can only come from a server that did not wait for it.
    expect(await statusOfUnfinishedRequest(h.standIn.status().address!, {}, '{')).toBe(401);
  });

  it('refuses a signed-in request whose body is over the limit, declared or not, without waiting for the rest', async () => {
    await h.standIn.start(1);
    const url = h.standIn.status().address!;
    const headers = {
      authorization: `Bearer ${h.tokens.get(LIVE_TEST_LINEAR_CONNECTOR_ID)}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    };
    const over = LIVE_TEST_LINEAR_MAX_REQUEST_BYTES + 1;
    expect(await statusOfUnfinishedRequest(url, { ...headers, 'content-length': String(over) }, '{')).toBe(413);
    expect(await statusOfUnfinishedRequest(url, headers, 'x'.repeat(over))).toBe(413);
    expect(Object.keys(h.standIn.status().calls)).toEqual([]);
  });

  it('accepts the largest comment Harness can post, even where every character has to be escaped', async () => {
    await h.standIn.start(1);
    const body = '\u0001'.repeat(LINEAR_COMMENT_MAX_CHARS);
    await postLinearComment('ORC-1', body, h.deps);
    expect(h.standIn.status().tickets[0].comments).toMatchObject([{ body }]);
  });

  it('moves a ticket on request, only among its own tickets and statuses', async () => {
    await h.standIn.start(1);
    h.clock.at += 5000;
    h.standIn.edit('ORC-1', 'Todo');
    h.standIn.edit('ORC-1', 'Ready for Harness');
    expect(h.standIn.status().tickets[0].history.map((stay) => stay.status)).toEqual(['Ready for Harness', 'Todo', 'Ready for Harness']);
    expect(() => h.standIn.edit('ORC-9', 'Todo')).toThrow('no ticket');
    expect(() => h.standIn.edit('ORC-1', 'Shipped')).toThrow('no status');
  });

  it('clear stops the server, forgets a saved connection that names it, and is safe to repeat or after a restart', async () => {
    await h.standIn.start();
    const url = h.standIn.status().address!;
    h.saved.connection = { connectorId: LIVE_TEST_LINEAR_CONNECTOR_ID };
    expect(h.standIn.status().connectionSaved).toBe(true);
    await h.standIn.clear();
    expect(h.forgotten).toBe(1);
    await expect(fetch(url, { method: 'POST' })).rejects.toThrow();
    await h.standIn.clear();
    expect(h.forgotten).toBe(1);
    // A record left in the profile by an earlier run of the copy is removed too, and a connection to another connector is left.
    h.connectors.set(LIVE_TEST_LINEAR_CONNECTOR_ID, { id: LIVE_TEST_LINEAR_CONNECTOR_ID } as OrchestratorMcpServer);
    h.saved.connection = { connectorId: 'real-linear' };
    await h.standIn.clear();
    expect(h.connectors.size).toBe(0);
    expect(h.forgotten).toBe(1);
  });

  it('clear still forgets the saved connection when the connector record was removed first', async () => {
    await h.standIn.start();
    h.saved.connection = { connectorId: LIVE_TEST_LINEAR_CONNECTOR_ID };
    h.connectors.delete(LIVE_TEST_LINEAR_CONNECTOR_ID);
    expect(h.standIn.status()).toMatchObject({ connectorSaved: false, connectionSaved: true });
    const after = await h.standIn.clear();
    expect(h.forgotten).toBe(1);
    expect(after).toMatchObject({ running: false, connectorSaved: false, connectionSaved: false });
  });

  describe('kept across a Quit and reopen', () => {
    /** One ticket in progress with a comment, and one untouched: what check 8 holds when it quits. */
    async function startedJob(): Promise<void> {
      await h.standIn.start(2, true);
      h.clock.at += 1000;
      await moveLinearTicket('ORC-1', 'lt-status-progress', h.deps);
      await postLinearComment('ORC-1', 'Harness started work.', h.deps);
    }

    it('serves the same tickets, history and comments on the same address with the same token', async () => {
      await startedJob();
      const before = h.standIn.status();
      const token = h.tokens.get(LIVE_TEST_LINEAR_CONNECTOR_ID);
      expect(before).toMatchObject({ keptAcrossRestart: true, restored: false, restoreProblem: null });

      h.clock.at += 60_000;
      const reopened = await quitAndReopen(h);
      // Until it is restored the saved connector is refused, which is what left check 8 with a changed connection.
      expect(checkLinearConnectorRecord(h.connectors.get(LIVE_TEST_LINEAR_CONNECTOR_ID)!).ok).toBe(false);
      const after = await reopened.restore();

      expect(after).toMatchObject({ running: true, restored: true, keptAcrossRestart: true, restoreProblem: null, address: before.address, calls: {} });
      expect(after.tickets).toEqual(before.tickets);
      expect(h.tokens.get(LIVE_TEST_LINEAR_CONNECTOR_ID)).toBe(token);
      expect(checkLinearConnectorRecord(h.connectors.get(LIVE_TEST_LINEAR_CONNECTOR_ID)!)).toEqual({ ok: true });
      expect(await readTicketStatus('ORC-1', h.deps)).toEqual({ kind: 'status', statusId: 'lt-status-progress' });
      expect((await listLinearTicketComments('ORC-1', new LinearCallCounter(20), h.deps)).value.map((comment) => comment.body))
        .toEqual(['Harness started work.']);
    });

    it('keeps what is written after the restore, a hand-back and a person\'s move included, through another reopen', async () => {
      await startedJob();
      await (await quitAndReopen(h)).restore();
      h.clock.at += 1000;
      await moveLinearTicket('ORC-1', 'lt-status-todo', h.deps);
      await postLinearComment('ORC-1', 'Harness handed it back.', h.deps);
      h.standIn.edit('ORC-2', 'Done');
      const before = h.standIn.status().tickets;

      const after = await (await quitAndReopen(h)).restore();

      expect(after.tickets).toEqual(before);
      expect(after.tickets[0].history.map((stay) => stay.status)).toEqual(['Ready for Harness', 'In Progress', 'Todo']);
      expect(after.tickets[0].comments.map((comment) => comment.body)).toEqual(['Harness started work.', 'Harness handed it back.']);
      expect(after.tickets[1].status).toBe('Done');
    });

    it('takes and restores the longest comment Harness reads, and does not take a longer one', async () => {
      await h.standIn.start(1, true);
      const longest = '\u0001'.repeat(LINEAR_COMMENT_MAX_CHARS);
      const add = (body: string) => callLinearWriteTool('save_comment', { issueId: 'ORC-1', body }, z.object({ id: z.string() }), h.deps);
      await add(longest);
      await expect(add(`${longest}x`)).rejects.toThrow();
      expect(h.standIn.status().tickets[0].comments).toHaveLength(1);

      expect(await (await quitAndReopen(h)).restore()).toMatchObject({ restored: true, restoreProblem: null });

      expect((await listLinearTicketComments('ORC-1', new LinearCallCounter(20), h.deps)).value.map((comment) => comment.body === longest)).toEqual([true]);
    });

    /** ORC-1's comments as the stand-in would number them, all written at one time. */
    const commentsUpTo = (count: number, createdAt: string) =>
      Array.from({ length: count }, (_, index) => ({ id: `lt-comment-1-${index + 1}`, body: `Comment ${index + 1}`, createdAt }));
    /** Gives a ticket a history of `count` stays, in turn Ready for Harness and Todo, the last one open. */
    function fillHistory(ticket: Kept['tickets'][number], count: number): void {
      const at = ticket.stays[0].startedAt;
      ticket.stays = Array.from({ length: count }, (_, index) => ({
        statusId: index % 2 === 0 ? 'lt-status-ready' : 'lt-status-todo', startedAt: at, endedAt: index === count - 1 ? null : at,
      }));
      ticket.statusId = ticket.stays[count - 1].statusId;
    }

    it('takes and restores as many comments as Harness reads, and does not take one more', async () => {
      await h.standIn.start(1, true);
      const reopened = await quitAndReopen(h);
      rewrite((kept) => { kept.tickets[0].comments = commentsUpTo(LINEAR_PAGE_MAX_ITEMS - 1, kept.tickets[0].stays[0].startedAt); });
      expect((await reopened.restore()).restored).toBe(true);
      await postLinearComment('ORC-1', 'The last one.', h.deps);
      await expect(postLinearComment('ORC-1', 'One too many.', h.deps)).rejects.toMatchObject({ detail: expect.stringContaining('takes no more') });

      expect(await (await quitAndReopen(h)).restore()).toMatchObject({ restored: true, restoreProblem: null });

      const read = (await listLinearTicketComments('ORC-1', new LinearCallCounter(20), h.deps)).value;
      expect(read).toHaveLength(LINEAR_PAGE_MAX_ITEMS);
      expect(read.at(-1)?.body).toBe('The last one.');
    });

    it('takes and restores as many history entries as Harness reads, and does not take one more', async () => {
      await h.standIn.start(1, true);
      const reopened = await quitAndReopen(h);
      rewrite((kept) => { fillHistory(kept.tickets[0], LINEAR_STATE_HISTORY_MAX_ITEMS - 2); });
      expect((await reopened.restore()).restored).toBe(true);
      h.clock.at += 1000;
      h.standIn.edit('ORC-1', 'In Progress');
      h.clock.at += 1000;
      await moveLinearTicket('ORC-1', 'lt-status-ready', h.deps);
      const readyAt = h.clock.at;
      h.clock.at += 1000;
      await expect(moveLinearTicket('ORC-1', 'lt-status-todo', h.deps)).rejects.toMatchObject({ detail: expect.stringContaining('takes no more') });
      expect(() => h.standIn.edit('ORC-1', 'Todo')).toThrow('takes no more');

      const after = await (await quitAndReopen(h)).restore();

      expect(after).toMatchObject({ restored: true, restoreProblem: null });
      expect(after.tickets[0].history).toHaveLength(LINEAR_STATE_HISTORY_MAX_ITEMS);
      expect(await readReadySince('ORC-1', 'lt-status-ready', new LinearCallCounter(20), h.deps)).toBe(readyAt);
      expect(await readTicketStatus('ORC-1', h.deps)).toEqual({ kind: 'status', statusId: 'lt-status-ready' });
    });

    it('restores when the connector store gives back an empty set of headers', async () => {
      await startedJob();
      h.connectors.get(LIVE_TEST_LINEAR_CONNECTOR_ID)!.headers = {};
      expect((await (await quitAndReopen(h)).restore()).restored).toBe(true);
    });

    it('records no token, in a file only this user can read', async () => {
      await startedJob();
      expect(readFileSync(h.record, 'utf8')).not.toContain(h.tokens.get(LIVE_TEST_LINEAR_CONNECTOR_ID));
      if (process.platform !== 'win32') expect(statSync(h.record).mode & 0o777).toBe(0o600);
    });

    it('keeps nothing unless start asked for it', async () => {
      await h.standIn.start(2);
      expect(h.standIn.status().keptAcrossRestart).toBe(false);
      await moveLinearTicket('ORC-1', 'lt-status-progress', h.deps);
      expect(existsSync(h.record)).toBe(false);

      const after = await (await quitAndReopen(h)).restore();

      expect(after).toMatchObject({ running: false, restored: false, restoreProblem: null, tickets: [], connectorSaved: true });
    });

    interface Kept {
      tickets: { number: number; title: string; description: string; priority: number; statusId: string; stays: { statusId: string; startedAt: string; endedAt: string | null }[]; comments: { id: string; body: string; createdAt: string }[] }[];
    }
    /** Edits the record on disk and leaves it in the stand-in's own field shape. */
    function rewrite(change: (kept: Kept) => void): void {
      const kept = JSON.parse(readFileSync(h.record, 'utf8')) as Kept;
      change(kept);
      writeFileSync(h.record, JSON.stringify(kept));
    }

    const spoil: [string, () => void | Promise<void>, RegExp][] = [
      ['the record names another profile', () => writeFileSync(h.record, readFileSync(h.record, 'utf8').replace(h.profile, `${h.profile}-other`)), /another profile/],
      ['the record is not the stand-in\'s own shape', () => writeFileSync(h.record, readFileSync(h.record, 'utf8').replace('"schemaVersion":1', '"schemaVersion":1,"extra":true')), /damaged/],
      ['the record is not JSON', () => writeFileSync(h.record, '{'), /damaged/],
      ['the record has a second name', () => linkSync(h.record, join(h.profile, 'second-name')), /damaged|private/],
      ['the record is a link', () => {
        const elsewhere = join(profileFolder(), 'record.json');
        writeFileSync(elsewhere, readFileSync(h.record), { mode: 0o600 });
        rmSync(h.record);
        symlinkSync(elsewhere, h.record);
      }, /damaged|private/],
      ['the connector points somewhere else', () => { h.connectors.get(LIVE_TEST_LINEAR_CONNECTOR_ID)!.url = 'http://127.0.0.1:1/mcp'; }, /not the one/],
      ['the connector is gone', () => { h.connectors.delete(LIVE_TEST_LINEAR_CONNECTOR_ID); }, /not the one/],
      ['the connector has another sign-in', () => { h.connectors.get(LIVE_TEST_LINEAR_CONNECTOR_ID)!.authType = 'oauth'; }, /not the one/],
      ['the token is gone', () => { h.tokens.clear(); }, /no token/],
      ['the token was replaced', () => { h.tokens.set(LIVE_TEST_LINEAR_CONNECTOR_ID, 'placeholder-replacement'); }, /token is not the one/],
      ['the connector is switched off', () => { h.connectors.get(LIVE_TEST_LINEAR_CONNECTOR_ID)!.autoConnect = false; }, /switched off/],
      ['the connector gained a request header', () => { h.connectors.get(LIVE_TEST_LINEAR_CONNECTOR_ID)!.headers = { Accept: 'text/plain' }; }, /request headers/],
      ['Claude sessions were given the connector', () => { h.access.set(LIVE_TEST_LINEAR_CONNECTOR_ID, ['claude']); }, /AI sessions have been given access/],
      ['a comment is one letter longer than the stand-in takes', () => rewrite((kept) => { kept.tickets[0].comments[0].body = 'x'.repeat(LINEAR_COMMENT_MAX_CHARS + 1); }), /damaged/],
      ['a ticket has one comment more than Harness reads', () => rewrite((kept) => { kept.tickets[0].comments = commentsUpTo(LINEAR_PAGE_MAX_ITEMS + 1, kept.tickets[0].comments[0].createdAt); }), /damaged/],
      ['a history has one entry more than Harness reads', () => rewrite((kept) => { fillHistory(kept.tickets[1], LINEAR_STATE_HISTORY_MAX_ITEMS + 1); }), /damaged/],
      ['two tickets have one number', () => rewrite((kept) => { kept.tickets[1].number = 1; }), /damaged/],
      ['a history time is not a time', () => rewrite((kept) => { kept.tickets[1].stays[0].startedAt = 'yesterday'; }), /damaged/],
      ['an earlier stay is still open', () => rewrite((kept) => { kept.tickets[0].stays[0].endedAt = null; }), /damaged/],
      ['the last stay is closed', () => rewrite((kept) => { kept.tickets[1].stays[0].endedAt = kept.tickets[1].stays[0].startedAt; }), /damaged/],
      ['the history has a gap', () => rewrite((kept) => { kept.tickets[0].stays[1].startedAt = '2026-12-19T11:00:00.000Z'; }), /damaged/],
      ['a status ends before it starts', () => rewrite((kept) => {
        // Every ticket starts at the later time and no comment is left, so only the backwards stay is wrong.
        for (const ticket of kept.tickets) ticket.stays[0].startedAt = '2026-12-19T11:00:00.000Z';
        kept.tickets[0].comments = [];
      }), /damaged/],
      ['the first ticket has no history', () => rewrite((kept) => { kept.tickets[0].stays = []; }), /damaged/],
      ['a later ticket has no history', () => rewrite((kept) => { kept.tickets[1].stays = []; }), /damaged/],
      ['a history does not begin in Ready for Harness', () => rewrite((kept) => {
        kept.tickets[1].statusId = 'lt-status-done';
        kept.tickets[1].stays[0].statusId = 'lt-status-done';
      }), /damaged/],
      ['one ticket began later than the first', () => rewrite((kept) => { kept.tickets[1].stays[0].startedAt = '2026-12-19T10:00:01.000Z'; }), /damaged/],
      ['a title was changed', () => rewrite((kept) => { kept.tickets[1].title = 'Another title'; }), /damaged/],
      ['a description was changed', () => rewrite((kept) => { kept.tickets[1].description = ''; }), /damaged/],
      ['a priority was changed', () => rewrite((kept) => { kept.tickets[1].priority = 1; }), /damaged/],
      ['a comment is empty', () => rewrite((kept) => { kept.tickets[0].comments[0].body = ''; }), /damaged/],
      ['a time is not written the way the stand-in writes it', () => rewrite((kept) => { for (const ticket of kept.tickets) ticket.stays[0].startedAt = '2026-12-19T10:00:00Z'; }), /damaged/],
      ['a comment is older than its ticket', () => rewrite((kept) => { kept.tickets[0].comments[0].createdAt = '2026-12-19T09:00:00.000Z'; }), /damaged/],
      ['a comment is older than the one before it', () => rewrite((kept) => {
        kept.tickets[0].comments.push({ ...kept.tickets[0].comments[0], id: 'lt-comment-1-2', createdAt: '2026-12-19T10:00:00.000Z' });
      }), /damaged/],
      ['the status is not the one the history ends on', () => rewrite((kept) => { kept.tickets[0].statusId = 'lt-status-done'; }), /damaged/],
      ['two comments have one identifier', () => rewrite((kept) => { kept.tickets[0].comments.push(kept.tickets[0].comments[0]); }), /damaged/],
      ['an empty folder is where the record was', () => { rmSync(h.record); mkdirSync(h.record); }, /private/],
      ['a folder with something in it is where the record was', () => { rmSync(h.record); mkdirSync(join(h.record, 'inside'), { recursive: true }); }, /private/],
    ];
    // Windows has no such mode bits.
    if (process.platform !== 'win32') {
      for (const mode of [0o644, 0o640, 0o620, 0o700])
        spoil.push([`the record has mode ${mode.toString(8)}`, () => chmodSync(h.record, mode), /private/]);
    }

    it.each(spoil)('serves nothing, and keeps the record, when %s', async (_name, change, reason) => {
      await startedJob();
      const reopened = await quitAndReopen(h);
      await change();

      const after = await reopened.restore();

      expect(after).toMatchObject({ running: false, restored: false, tickets: [], address: null });
      expect(after.restoreProblem).toMatch(reason);
      expect(existsSync(h.record)).toBe(true);
      const connector = h.connectors.get(LIVE_TEST_LINEAR_CONNECTOR_ID);
      if (connector) expect(checkLinearConnectorRecord(connector).ok).toBe(false);
    });

    it.each(spoil)('clear and a new start still work when %s', async (_name, change) => {
      await startedJob();
      const reopened = await quitAndReopen(h);
      await change();
      await reopened.restore();

      expect(await reopened.clear()).toMatchObject({ connectorSaved: false, restoreProblem: null });
      expect(readdirSync(h.profile).filter((name) => name.startsWith(LIVE_TEST_LINEAR_STAND_IN_FILE))).toEqual([]);

      await reopened.start(1, true);
      const after = await (await quitAndReopen(h)).restore();
      expect(after).toMatchObject({ running: true, restored: true, restoreProblem: null });
      expect(after.tickets).toHaveLength(1);
    });

    it('a new start replaces whatever is where the record goes, and a link there loses only its own name', async () => {
      const elsewhere = profileFolder();
      writeFileSync(join(elsewhere, 'someone-elses.txt'), 'kept');
      const occupants = [
        () => mkdirSync(join(h.record, 'inside'), { recursive: true }),
        () => mkdirSync(join(`${h.record}.tmp`, 'inside'), { recursive: true }),
        () => symlinkSync(elsewhere, h.record),
        () => symlinkSync(join(elsewhere, 'missing'), h.record),
      ];
      for (const occupy of occupants) {
        occupy();
        await h.standIn.start(1, true);
        expect((await (await quitAndReopen(h)).restore()).restored).toBe(true);
        await h.standIn.clear();
      }
      expect(readFileSync(join(elsewhere, 'someone-elses.txt'), 'utf8')).toBe('kept');
    });

    it('keeps the history in order, and restorable, when the computer\'s clock is put back', async () => {
      await startedJob();
      h.clock.at += 1000;
      await postLinearComment('ORC-1', 'Written after the last move.', h.deps);
      h.clock.at -= 3_600_000;
      await postLinearComment('ORC-1', 'Written after the clock went back.', h.deps);
      await moveLinearTicket('ORC-1', 'lt-status-todo', h.deps);
      h.standIn.edit('ORC-2', 'Done');
      const before = h.standIn.status().tickets;

      const after = await (await quitAndReopen(h)).restore();

      expect(after).toMatchObject({ restored: true, restoreProblem: null });
      expect(after.tickets).toEqual(before);
      expect(after.tickets[0].comments.map((comment) => comment.createdAt)).toEqual(['2026-12-19T10:00:01.000Z', '2026-12-19T10:00:02.000Z', '2026-12-19T10:00:02.000Z']);
      expect(after.tickets[0].history.at(-1)?.startedAt).toBe('2026-12-19T10:00:02.000Z');
    });

    it('says so when something else holds the port, and restores once it is free', async () => {
      await startedJob();
      const port = Number(new URL(h.standIn.status().address!).port);
      const reopened = await quitAndReopen(h);
      const other = http.createServer();
      await new Promise<void>((resolve) => other.listen(port, '127.0.0.1', resolve));
      try {
        expect((await reopened.restore()).restoreProblem).toContain('EADDRINUSE');
        expect(existsSync(h.record)).toBe(true);
      } finally {
        await new Promise<void>((resolve) => other.close(() => resolve()));
      }
      expect(await reopened.restore()).toMatchObject({ running: true, restored: true, restoreProblem: null });
    });

    it('serves nothing outside a live-test copy', async () => {
      await startedJob();
      const reopened = await quitAndReopen(h);
      liveTest.on = false;
      expect(await reopened.restore()).toMatchObject({ running: false, restoreProblem: null });
      expect(existsSync(h.record)).toBe(true);
    });

    it('clear removes the record, connector, token and connection, after a restore or a failed one', async () => {
      for (const fail of [false, true]) {
        await startedJob();
        h.saved.connection = { connectorId: LIVE_TEST_LINEAR_CONNECTOR_ID };
        const reopened = await quitAndReopen(h);
        if (fail) writeFileSync(h.record, '{');
        await reopened.restore();

        expect(await reopened.clear()).toMatchObject({
          running: false, connectorSaved: false, connectionSaved: false, keptAcrossRestart: false, restored: false, restoreProblem: null,
        });
        expect(existsSync(h.record)).toBe(false);
        expect(h.tokens.size).toBe(0);
        expect((await (await quitAndReopen(h)).restore()).running).toBe(false);
      }
    });

    it('never brings back an earlier start\'s tickets after a new start', async () => {
      await startedJob();
      await quitAndReopen(h);
      // The connector was removed by hand, so a new start is allowed, and this one keeps nothing.
      h.connectors.delete(LIVE_TEST_LINEAR_CONNECTOR_ID);
      await h.standIn.start(1);
      expect(existsSync(h.record)).toBe(false);
      expect((await (await quitAndReopen(h)).restore()).tickets).toEqual([]);
    });

    it('a clear asked for while a restore is still under way leaves nothing listening or recorded', async () => {
      await startedJob();
      const url = h.standIn.status().address!;
      const reopened = await quitAndReopen(h);
      const restoring = reopened.restore();
      const clearing = reopened.clear();
      expect((await restoring).running).toBe(true);
      expect((await clearing).running).toBe(false);
      await expect(fetch(url, { method: 'POST' })).rejects.toThrow();
      expect(existsSync(h.record)).toBe(false);
    });

    it('refuses a write it cannot record, and does not show it', async () => {
      await startedJob();
      // A folder where the record's next version would be written.
      mkdirSync(join(`${h.record}.tmp`, 'blocked'), { recursive: true });
      try {
        await expect(postLinearComment('ORC-1', 'Lost.', h.deps)).rejects.toThrow();
        await expect(moveLinearTicket('ORC-1', 'lt-status-qa', h.deps)).rejects.toThrow();
        expect(h.standIn.status().tickets[0]).toMatchObject({ status: 'In Progress', comments: [{ body: 'Harness started work.' }] });
      } finally {
        rmSync(`${h.record}.tmp`, { recursive: true, force: true });
      }
    });
  });
});
