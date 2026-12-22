import * as http from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { OrchestratorMcpServer } from '../../../shared/types/mcp-orchestrator.types';

const liveTest = vi.hoisted(() => ({ on: true }));
vi.mock('../../app/live-test-context', () => ({ isHarnessLiveTest: () => liveTest.on }));

import { callLinearTool, callLinearWriteTool, type LinearCallDependencies } from './linear-call';
import { checkLinearConnectorRecord, LIVE_TEST_LINEAR_CONNECTOR_ID, setLiveTestLinearStandInAddress } from './linear-connector-address';
import { LIVE_TEST_LINEAR_MAX_REQUEST_BYTES, LiveTestLinearStandIn, type LiveTestLinearStandInDeps } from './linear-live-test-stand-in';
import { LinearWhoAmISchema } from './linear-result-schemas';
import { LINEAR_COMMENT_MAX_CHARS } from './linear-ticket-schemas';
import { LinearCallCounter, listLinearTicketsByTeamStatus, readLinearTicket, listLinearTicketComments } from './linear-tickets';
import { moveLinearTicket, postLinearComment } from './linear-write';
import { readTicketStatus } from './linear-ticket-status';
import { readReadySince } from './linear-ready-since';

interface Harness {
  standIn: LiveTestLinearStandIn;
  connectors: Map<string, OrchestratorMcpServer>;
  tokens: Map<string, string>;
  saved: { connection: { connectorId: string } | null };
  forgotten: number;
  clock: { at: number };
  deps: LinearCallDependencies;
}

function harness(): Harness {
  const connectors = new Map<string, OrchestratorMcpServer>();
  const tokens = new Map<string, string>();
  const state: Harness = {
    connectors, tokens, saved: { connection: null }, forgotten: 0, clock: { at: Date.parse('2026-12-19T10:00:00Z') },
    standIn: undefined as unknown as LiveTestLinearStandIn,
    deps: undefined as unknown as LinearCallDependencies,
  };
  const deps: LiveTestLinearStandInDeps = {
    isLiveTest: () => liveTest.on,
    upsertConnector: (input) => {
      const record = { scope: 'orchestrator', createdAt: 1, updatedAt: 1, ...input } as unknown as OrchestratorMcpServer;
      connectors.set(record.id, record);
      return record;
    },
    deleteConnector: (id) => { connectors.delete(id); tokens.delete(id); },
    getConnector: (id) => connectors.get(id) ?? null,
    setBearerToken: (id, token) => { tokens.set(id, token); },
    readConnection: () => state.saved.connection as ReturnType<LiveTestLinearStandInDeps['readConnection']>,
    forgetConnection: () => { state.forgotten += 1; state.saved.connection = null; },
    now: () => state.clock.at,
  };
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
  afterEach(async () => { await h.standIn.clear(); setLiveTestLinearStandInAddress(null); });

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
    expect(record).toMatchObject({ authType: 'bearer', transport: 'http', autoConnect: true, injectInto: [] });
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
});
