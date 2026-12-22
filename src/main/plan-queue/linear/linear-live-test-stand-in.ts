/**
 * Live-test copies only: a stand-in Linear, so a check that needs "a Linear connector, a private team and tickets ready for
 * Harness" can run in a copy that holds no Linear sign-in (and must not be given one).
 *
 * It is a real MCP server on 127.0.0.1 holding a small invented workspace in memory (one private team, the statuses Harness
 * looks for, one project, a few tickets with invented text). It answers only the tools Harness calls (`LINEAR_TOOLS` and
 * `LINEAR_WRITE_TOOLS`), in the shapes Harness's own schemas read, so the copy's ordinary Linear code (connection panel,
 * discovery, spare-time pick-up, status moves and comments) runs unchanged against it. Nothing here reads a real ticket,
 * a real sign-in or a production setting. The connector record it adds carries a random token made for this start,
 * which only the copy's own credential store and this server know, and is injected into no AI tool.
 *
 * The address rule accepts the server's exact address while it runs (`setLiveTestLinearStandInAddress`) and nothing else.
 * One stand-in at a time; it ends with `stop` or with the copy.
 */
import { randomBytes } from 'node:crypto';
import * as http from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { PlanQueueLinearConnection } from '@contracts/schemas/plan-queue';
import type { OrchestratorMcpServer } from '../../../shared/types/mcp-orchestrator.types';
import { getLogger } from '../../logging/logger';
import { LINEAR_TOOLS, LINEAR_WRITE_TOOLS } from './linear-call';
import { LIVE_TEST_LINEAR_CONNECTOR_ID, setLiveTestLinearStandInAddress } from './linear-connector-address';

const logger = getLogger('LiveTestLinearStandIn');

export const LIVE_TEST_LINEAR_CONNECTOR_NAME = 'linear-live-test';
export const LIVE_TEST_LINEAR_MAX_TICKETS = 5;
/** The most one request may carry. Harness's largest is a comment of `LINEAR_COMMENT_MAX_CHARS`, about 300 KB fully escaped. */
export const LIVE_TEST_LINEAR_MAX_REQUEST_BYTES = 512 * 1024;
const DEFAULT_TICKETS = 2;

const USER = { id: 'lt-user-1', name: 'Live Test User', email: 'live-test@example.invalid' };
const WORKSPACE = { id: 'lt-workspace-1', name: 'Live-test scratch workspace' };
const TEAM = { id: 'lt-team-orc', key: 'ORC', name: 'Harness scratch', visibility: 'private' };
const PROJECT = { uuid: 'lt-project-1', name: 'Scratch project', teams: [{ id: TEAM.id, key: TEAM.key, name: TEAM.name }] };

interface Status { id: string; name: string; type: string }
const STATUSES: readonly Status[] = [
  { id: 'lt-status-backlog', name: 'Backlog', type: 'backlog' },
  { id: 'lt-status-todo', name: 'Todo', type: 'unstarted' },
  { id: 'lt-status-ready', name: 'Ready for Harness', type: 'unstarted' },
  { id: 'lt-status-progress', name: 'In Progress', type: 'started' },
  { id: 'lt-status-qa', name: 'Ready for QA/Test', type: 'started' },
  { id: 'lt-status-done', name: 'Done', type: 'completed' },
];
const READY = 'lt-status-ready';

interface Stay { statusId: string; startedAt: string; endedAt: string | null }
interface Comment { id: string; body: string; createdAt: string }
interface Ticket { number: number; title: string; description: string; priority: number; statusId: string; stays: Stay[]; comments: Comment[] }

const identifierOf = (ticket: Ticket): string => `${TEAM.key}-${ticket.number}`;
const uuidOf = (ticket: Ticket): string => `lt-issue-${ticket.number}`;
const statusOf = (id: string): Status => STATUSES.find((status) => status.id === id)!;

export interface LiveTestLinearTicketStatus {
  identifier: string;
  status: string;
  /** Each stay, oldest first, with the times Linear would report. */
  history: { status: string; startedAt: string; endedAt: string | null }[];
  comments: { body: string; createdAt: string }[];
}
export interface LiveTestLinearStatus {
  running: boolean;
  connectorId: string | null;
  /** Whether the connector record is still in the copy, and the saved Linear connection names it. */
  connectorSaved: boolean;
  connectionSaved: boolean;
  tickets: LiveTestLinearTicketStatus[];
  /** Tool names in the order they were called (counts only, never arguments). */
  calls: Record<string, number>;
  address: string | null;
}

/** What the stand-in needs from the copy; real in the app, scripted in tests. */
export interface LiveTestLinearStandInDeps {
  isLiveTest(): boolean;
  upsertConnector(record: Partial<OrchestratorMcpServer> & { name: string; injectInto: [] }): OrchestratorMcpServer;
  deleteConnector(id: string): void;
  getConnector(id: string): OrchestratorMcpServer | null;
  setBearerToken(id: string, token: string): void;
  readConnection(): PlanQueueLinearConnection;
  forgetConnection(): void;
  now(): number;
}

const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
const structured = (value: Record<string, unknown>) => ({ ...text(value), structuredContent: value });
const failed = (message: string) => ({ content: [{ type: 'text' as const, text: message }], isError: true });

export class LiveTestLinearStandIn {
  private listener: http.Server | null = null;
  private tickets: Ticket[] = [];
  private token = '';
  private url: string | null = null;
  private calls: Record<string, number> = {};
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: LiveTestLinearStandInDeps) {}

  /** Start and clear take turns, so neither acts on a server the other is half way through starting or stopping. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work);
    this.tail = run.catch(() => undefined);
    return run;
  }

  /** Starts the server, adds the connector and accepts its address. Refused outside a live-test copy and while one is running. */
  start(ticketCount: number = DEFAULT_TICKETS): Promise<LiveTestLinearStatus> {
    return this.serial(() => this.startServer(ticketCount));
  }

  private async startServer(ticketCount: number): Promise<LiveTestLinearStatus> {
    if (!this.deps.isLiveTest()) throw new Error('The stand-in Linear is only available in a live-test copy of Harness.');
    if (this.listener) throw new Error('A stand-in Linear is already running in this copy. Clear it first.');
    if (!Number.isInteger(ticketCount) || ticketCount < 0 || ticketCount > LIVE_TEST_LINEAR_MAX_TICKETS)
      throw new Error(`The stand-in Linear holds 0 to ${LIVE_TEST_LINEAR_MAX_TICKETS} tickets.`);
    if (this.deps.getConnector(LIVE_TEST_LINEAR_CONNECTOR_ID)) throw new Error('A stand-in Linear connector is already saved in this copy. Clear it first.');
    const startedAt = new Date(this.deps.now()).toISOString();
    this.tickets = Array.from({ length: ticketCount }, (_, index) => ({
      number: index + 1,
      title: `Invented scratch ticket ${index + 1}`,
      description: `Add a line saying "live-test ticket ${index + 1}" to the scratch repository's notes file.`,
      priority: 3,
      statusId: READY,
      stays: [{ statusId: READY, startedAt, endedAt: null }],
      comments: [],
    }));
    this.calls = {};
    this.token = randomBytes(24).toString('hex');
    const listener = http.createServer((req, res) => void this.serve(req, res));
    await new Promise<void>((resolve, reject) => {
      listener.once('error', reject);
      listener.listen(0, '127.0.0.1', resolve);
    });
    const address = listener.address();
    if (!address || typeof address === 'string') {
      listener.close();
      throw new Error('The stand-in Linear did not start.');
    }
    this.listener = listener;
    this.url = `http://127.0.0.1:${address.port}/mcp`;
    try {
      setLiveTestLinearStandInAddress(this.url);
      this.deps.upsertConnector({
        id: LIVE_TEST_LINEAR_CONNECTOR_ID,
        name: LIVE_TEST_LINEAR_CONNECTOR_NAME,
        description: 'Live-test stand-in for Linear. Holds invented tickets only.',
        kind: 'remote',
        transport: 'http',
        url: this.url,
        authType: 'bearer',
        autoConnect: true,
        injectInto: [],
      });
      this.deps.setBearerToken(LIVE_TEST_LINEAR_CONNECTOR_ID, this.token);
    } catch (error) {
      await this.removeServer();
      throw error;
    }
    logger.info('Live-test Linear stand-in started', { tickets: ticketCount });
    return this.status();
  }

  status(): LiveTestLinearStatus {
    const connection = this.deps.readConnection();
    return {
      running: this.listener !== null,
      connectorId: this.listener ? LIVE_TEST_LINEAR_CONNECTOR_ID : null,
      connectorSaved: this.deps.getConnector(LIVE_TEST_LINEAR_CONNECTOR_ID) !== null,
      connectionSaved: connection?.connectorId === LIVE_TEST_LINEAR_CONNECTOR_ID,
      tickets: this.tickets.map((ticket) => ({
        identifier: identifierOf(ticket),
        status: statusOf(ticket.statusId).name,
        history: ticket.stays.map((stay) => ({ status: statusOf(stay.statusId).name, startedAt: stay.startedAt, endedAt: stay.endedAt })),
        comments: ticket.comments.map((comment) => ({ body: comment.body, createdAt: comment.createdAt })),
      })),
      calls: { ...this.calls },
      address: this.url,
    };
  }

  /** Moves a ticket the way a person would (for example back into "Ready for Harness"). Only this workspace's own tickets and statuses. */
  edit(identifier: string, statusName: string): LiveTestLinearStatus {
    if (!this.listener) throw new Error('No stand-in Linear is running in this copy.');
    const ticket = this.tickets.find((candidate) => identifierOf(candidate) === identifier);
    if (!ticket) throw new Error(`The stand-in Linear has no ticket ${identifier}.`);
    const status = STATUSES.find((candidate) => candidate.name === statusName);
    if (!status) throw new Error(`The stand-in Linear has no status "${statusName}".`);
    this.moveTicket(ticket, status.id);
    return this.status();
  }

  /** Stops the server and removes everything `start` made. Safe when nothing is running. */
  clear(): Promise<LiveTestLinearStatus> {
    return this.serial(() => this.removeServer());
  }

  private async removeServer(): Promise<LiveTestLinearStatus> {
    setLiveTestLinearStandInAddress(null);
    const listener = this.listener;
    this.listener = null;
    if (listener) {
      listener.closeAllConnections();
      await new Promise<void>((resolve) => listener.close(() => resolve()));
    }
    // The saved connection and the record are each found by this control's own fixed id and removed on their own, so Clear
    // also works when the copy was restarted since `start` (the record is saved in the profile; the server and the accepted
    // address are not) and when the record was removed first (the saved connection must still go).
    if (this.deps.readConnection()?.connectorId === LIVE_TEST_LINEAR_CONNECTOR_ID) this.deps.forgetConnection();
    if (this.deps.getConnector(LIVE_TEST_LINEAR_CONNECTOR_ID)) this.deps.deleteConnector(LIVE_TEST_LINEAR_CONNECTOR_ID);
    this.token = '';
    this.url = null;
    this.tickets = [];
    logger.info('Live-test Linear stand-in cleared');
    return this.status();
  }

  private moveTicket(ticket: Ticket, statusId: string): void {
    const at = new Date(this.deps.now()).toISOString();
    const open = ticket.stays.find((stay) => stay.endedAt === null);
    if (open) open.endedAt = at;
    ticket.stays.push({ statusId, startedAt: at, endedAt: null });
    ticket.statusId = statusId;
  }

  private async serve(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      // Both refusals come before any of the body is read. The transport below reads it, and stops at the limit.
      if (req.headers.authorization !== `Bearer ${this.token}`) {
        res.writeHead(401);
        res.end();
        return;
      }
      if (req.method !== 'POST') {
        res.writeHead(405);
        res.end();
        return;
      }
      const server = new Server({ name: 'live-test-linear', version: '1' }, { capabilities: { tools: {} } });
      server.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: [...LINEAR_TOOLS, ...LINEAR_WRITE_TOOLS].map((name) => ({ name, inputSchema: { type: 'object' as const } })),
      }));
      server.setRequestHandler(CallToolRequestSchema, async (call) => this.callTool(call.params.name, (call.params.arguments ?? {}) as Record<string, unknown>));
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, maxRequestBodySize: LIVE_TEST_LINEAR_MAX_REQUEST_BYTES });
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (error) {
      logger.warn('Live-test Linear stand-in request failed', { error: error instanceof Error ? error.message : String(error) });
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  }

  private callTool(name: string, args: Record<string, unknown>) {
    this.calls[name] = (this.calls[name] ?? 0) + 1;
    switch (name) {
      case 'whoami':
        return structured({ user: USER, workspace: WORKSPACE });
      case 'list_teams':
        return structured({ teams: [TEAM], hasNextPage: false });
      case 'list_issue_statuses':
        return text(STATUSES);
      case 'list_issue_labels':
        return structured({ labels: [], hasNextPage: false });
      case 'list_projects':
        return structured({ projects: [PROJECT], hasNextPage: false });
      case 'list_users':
        return structured({ users: [{ id: USER.id, name: USER.name }], hasNextPage: false });
      case 'list_issues':
        return structured({ issues: this.listIssues(args).map((ticket) => this.ticketFields(ticket)), hasNextPage: false });
      case 'get_issue':
        return this.getIssue(args);
      case 'list_comments':
        return this.listComments(args);
      case 'save_issue':
        return this.saveIssue(args);
      case 'save_comment':
        return this.saveComment(args);
      default:
        return failed(`The stand-in Linear has no tool "${name}".`);
    }
  }

  private ticketFields(ticket: Ticket): Record<string, unknown> {
    const status = statusOf(ticket.statusId);
    return {
      id: identifierOf(ticket),
      uuid: uuidOf(ticket),
      title: ticket.title,
      url: `https://linear.invalid/live-test/issue/${identifierOf(ticket)}`,
      priority: { value: ticket.priority, name: 'Medium' },
      status: status.name,
      statusType: status.type,
      labels: [],
      assignee: null,
      assigneeId: null,
      project: PROJECT.name,
      projectId: PROJECT.uuid,
      team: TEAM.name,
      teamId: TEAM.id,
      parentId: null,
    };
  }

  /** `state` is a status id, or a status kind word; `project` and `team` are Linear's own ids. A label matches nothing (the workspace has none). */
  private listIssues(args: Record<string, unknown>): Ticket[] {
    const state = typeof args['state'] === 'string' ? args['state'] : null;
    return this.tickets.filter((ticket) => {
      if (typeof args['project'] === 'string' && args['project'] !== PROJECT.uuid) return false;
      if (typeof args['team'] === 'string' && args['team'] !== TEAM.id) return false;
      if (typeof args['label'] === 'string') return false;
      return state === null || state === ticket.statusId || state === statusOf(ticket.statusId).type;
    });
  }

  private ticketNamed(id: unknown): Ticket | undefined {
    return typeof id === 'string' ? this.tickets.find((ticket) => identifierOf(ticket) === id) : undefined;
  }

  private getIssue(args: Record<string, unknown>) {
    const ticket = this.ticketNamed(args['id']);
    if (!ticket) return failed(`No such ticket: ${String(args['id'])}.`);
    return structured({
      ...this.ticketFields(ticket),
      description: ticket.description,
      relations: { blocks: [], blockedBy: [], relatedTo: [], duplicateOf: null },
      attachments: [],
      stateHistory: ticket.stays.map((stay) => ({ state: statusOf(stay.statusId), startedAt: stay.startedAt, endedAt: stay.endedAt })),
    });
  }

  private listComments(args: Record<string, unknown>) {
    const ticket = this.ticketNamed(args['issueId']);
    if (!ticket) return failed(`No such ticket: ${String(args['issueId'])}.`);
    return structured({
      comments: ticket.comments.map((comment) => ({
        id: comment.id, body: comment.body, author: { id: USER.id, name: USER.name }, onBehalfOf: null, parentId: null,
        createdAt: comment.createdAt, updatedAt: comment.createdAt,
      })),
      hasNextPage: false,
    });
  }

  /** Only a status move: `id` and `state` (a status id of this workspace), nothing else. */
  private saveIssue(args: Record<string, unknown>) {
    const extra = Object.keys(args).filter((key) => key !== 'id' && key !== 'state');
    const ticket = this.ticketNamed(args['id']);
    const status = STATUSES.find((candidate) => candidate.id === args['state']);
    if (extra.length > 0 || !ticket || !status) return failed('The stand-in Linear only moves one of its own tickets to one of its own statuses.');
    this.moveTicket(ticket, status.id);
    return structured(this.ticketFields(ticket));
  }

  private saveComment(args: Record<string, unknown>) {
    const extra = Object.keys(args).filter((key) => key !== 'issueId' && key !== 'body');
    const ticket = this.ticketNamed(args['issueId']);
    if (extra.length > 0 || !ticket || typeof args['body'] !== 'string' || args['body'] === '')
      return failed('The stand-in Linear only adds a comment to one of its own tickets.');
    const comment = { id: `lt-comment-${ticket.number}-${ticket.comments.length + 1}`, body: args['body'], createdAt: new Date(this.deps.now()).toISOString() };
    ticket.comments.push(comment);
    return structured({ id: comment.id });
  }
}
