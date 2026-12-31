import { randomUUID } from 'node:crypto';
import type { MailPreviewMessage, MailRuleDraft, MailWatchAction } from '@contracts/schemas/mail-watch';
import { MailWatchRequestSchema } from '@contracts/schemas/mail-watch';
import type { MailAttention, MailCaller, MailEnvelope, MailFault, MailFaultKind, MailPreviewResult, MailProvider, MailWaitView, MailWatchOverview } from '../../shared/types/mail-watch.types';
import type { SqliteDriver } from '../db/sqlite-driver';
import type { MailHomeBases } from '../home-base/home-base-service';
import type { MailDevice, MailDeviceAccess } from './mail-device-access';
import { nextOpenTime, type MailRule } from './mail-matcher';
import { MailRefusal } from './mail-refusal';
import type { MailWatchHost } from './mail-watch-host';
import { mailFolderLabel } from './mail-watch-store';
import { KEPT_BACK, type MailRuleSecret, type MailWatchRow } from './mail-watch-rows';
import { MailWatchViews, type MailFolderEmails, type MailHealthReport, type MailJobSummary, type StuckSession } from './mail-watch-views';

const OPERATOR: MailCaller = { kind: 'operator', ownerKey: 'operator' };

/** What Automations supplies. The two writes run inside the rule's own transaction, so a job and its rule always agree. */
export interface MailControlJobs {
  list(): Promise<MailJobSummary[]>;
  startFromEmail(jobId: string, watchId: string): void;
  /** Leaves the job switched off, with its earlier schedule. */
  stopStartingFromEmail(jobId: string): void;
  changed(jobId: string): Promise<void>;
}

/** Jobs that are switched off and never run, for rules that only count. */
export interface MailCountingJobs { add(name: string): Promise<{ id: string; added: boolean }> }

export interface MailConnection { connectorId: string; name: string; provider: MailProvider }

export interface MailConnections {
  list(): Promise<MailConnection[]>;
  /** Finds the mailbox and folder behind a connection. Reads no mail. */
  resolve(connection: MailConnection, folder: string): Promise<{ accountKey: string; mailboxAddress: string; folderId: string }>;
}

/** The checker refuses a report of 100 or more, which it would take for no answer at all. */
const MAX_REPORTED_PROBLEMS = 99;
const LONGEST_REPORTED_MESSAGE = 500;

export interface MailWatchControlDeps {
  db: SqliteDriver;
  host: MailWatchHost;
  jobs: MailControlJobs;
  countingJobs: MailCountingJobs;
  connections: MailConnections;
  access: Pick<MailDeviceAccess, 'listDevices' | 'grant' | 'revoke'>;
  homeBases(): MailHomeBases;
  isPaused(): boolean;
  session: {
    idOfThread(threadId: string): string | null;
    threadOf(instanceId: string): string | null;
    /** The open conversation, when its last turn failed in a way only a person can put right. */
    stuck(threadId: string): StuckSession | null;
  };
  now?: () => number;
}

export type MailStanding = Pick<MailWatchOverview, 'folders' | 'rules' | 'waits' | 'faults'>;

/** Who is asking. The command line may not change a folder that is On, except to turn it off. */
export type MailActor = 'window' | 'command-line';

/**
 * James's own controls. The app's window reaches all of this. `runMailCommand` reaches it for this computer's own command
 * line, within limits. Phones and paired computers never do.
 */
export class MailWatchControl {
  private readonly views: MailWatchViews;
  /** When each fault that has no time of its own was first noticed. */
  private readonly noticed = new Map<MailFaultKind, number>();

  constructor(private readonly deps: MailWatchControlDeps) {
    this.views = new MailWatchViews(deps.db, deps.host.store);
  }

  async overview(): Promise<MailWatchOverview> {
    const jobs = await this.deps.jobs.list();
    const devices = this.deps.access.listDevices();
    const homeBases = this.deps.homeBases();
    return {
      ...this.standingOf(jobs, devices),
      connections: (await this.deps.connections.list()).map(({ connectorId, name }) => ({ connectorId, name })),
      homeBases: homeBases.names ?? [],
      homeBaseNote: homeBases.note,
      reviews: this.views.reviews((watchId) => this.labelOf(watchId, jobs)),
      devices: devices.map(({ deviceId, label, folders }) => ({ deviceId, label, folders })),
      totals: this.views.totals(this.now()),
    };
  }

  /** The part of `overview` that asks no mail server anything, so a stuck one can't hold it up. */
  async standing(): Promise<MailStanding> { return this.standingOf(await this.deps.jobs.list(), this.deps.access.listDevices()); }

  private standingOf(jobs: MailJobSummary[], devices: MailDevice[]): MailStanding {
    return { folders: this.views.folders(jobs), rules: this.views.rules(jobs), waits: this.waitViews(devices), faults: this.faultsOf(jobs) };
  }

  async faults(): Promise<MailFault[]> { return this.faultsOf(await this.deps.jobs.list()); }

  /** For the "Needs you" list: faults, and how many emails are waiting for a decision. */
  async attention(): Promise<MailAttention> {
    const reviews = this.deps.host.store.reviews();
    return { faults: await this.faults(), reviews: reviews.length, reviewsSince: reviews.length > 0 ? this.views.oldestReviewAt() : null };
  }

  /** For the checker on the Windows PC, which warns James when nothing here can. */
  async health(): Promise<MailHealthReport> {
    // A usage limit lifts by itself, so it is no reason to email him.
    return { problems: (await this.faults()).filter(({ kind }) => kind !== 'session-limited').slice(0, MAX_REPORTED_PROBLEMS).map(({ id, message, since }) => ({ id, message: message.slice(0, LONGEST_REPORTED_MESSAGE), since })) };
  }

  /** Waits to show in one conversation. */
  sessionWaits(instanceId: string): MailWaitView[] {
    const thread = this.deps.session.threadOf(instanceId);
    return thread === null ? [] : this.waitViews([], thread);
  }

  /** One rule with its filters, for the form. */
  rule(watchId: string): MailRuleDraft {
    const row = this.requireRule(watchId);
    const secret = this.deps.host.store.openRule(watchId)!;
    return {
      watchId, jobId: row.job_id!, route: row.route as MailRuleDraft['route'], scopeRef: row.source_id, purpose: row.purpose, ...secret,
      ...(row.expires_at === null ? {} : { expiresAt: row.expires_at }), ...(row.route === 'digest' ? { skipWhenEmpty: row.skip_when_empty === 1 } : {}),
    };
  }

  async preview(message: MailPreviewMessage): Promise<MailPreviewResult> {
    this.requireHere(message.scopeRef);
    const { routing, rules } = this.deps.host.store.preview(message.scopeRef, inventedEnvelope(message, this.now()));
    const jobs = await this.deps.jobs.list();
    const labelled = (rule: MailRule) => this.labelOf(rule.watchId, jobs) ?? 'A deleted rule';
    const acting = routing.review?.rules ?? (routing.winner ? [routing.winner] : []);
    const { keptBack } = routing;
    const matched = [...acting, ...routing.digests, ...keptBack?.rules ?? []].map((rule) => ({ watchId: rule.watchId, label: labelled(rule), because: matchedParts(rule.filters), acts: rule === routing.winner }));
    const told = keptBack ? ` ${keptBack.rules.map(labelled).join(' and ')} would only be told that it came, because ${keptBack.reason === 'headers-unclear' ? KEPT_BACK[keptBack.reason] : 'it looks like a sign-in or password email'}.` : '';
    const collected = (routing.digests.length > 0 ? ` It would also be collected for ${routing.digests.map(labelled).join(' and ')}.` : '') + told;
    if (routing.review) {
      const why = routing.review.reason === 'two-rules-match' ? `${routing.review.rules.length} rules match equally well, so Harness would ask you which one should have it.`
        : routing.review.reason === 'possible-sign-in-code' ? 'It looks like a sign-in or password email, so no job or session would get it.'
          : 'Its sender or subject can\'t be read clearly, so Harness would ask you.';
      return { outcome: 'review', summary: why + collected, matched };
    }
    if (routing.winner) {
      const { winner } = routing;
      const switchedOff = winner.jobId !== null && jobs.find((job) => job.id === winner.jobId)?.enabled === false;
      const { store } = this.deps.host;
      const once = store.getWatch(winner.watchId)!.paused ? ' once you resume the rule' : store.getSource(message.scopeRef)!.paused ? ' once you resume the folder'
        : nextOpenTime(store.openRule(winner.watchId)?.hours, this.now()) > this.now() ? ' once its hours open' : '';
      const does = winner.route === 'wait' ? `It would wake the session that is waiting${once}.`
        : switchedOff ? `It would be kept for ${labelled(winner)}, which is switched off.` : `It would start ${labelled(winner)}${once}.`;
      return { outcome: 'one', summary: does + collected, matched };
    }
    if (keptBack && routing.digests.length === 0) return { outcome: 'one', summary: told.trim(), matched };
    if (matched.length > 0) return { outcome: 'one', summary: `It would be collected for ${routing.digests.map(labelled).join(' and ')}, and start nothing now.${told}`, matched };
    return { outcome: 'nothing', summary: rules.length === 0 ? 'This folder has no rules yet, so nothing would happen.' : 'No rule matches, so nothing would happen.', matched };
  }

  addCountingJob(name: string): Promise<{ id: string; added: boolean }> { return this.deps.countingJobs.add(name); }

  async act(input: MailWatchAction, actor: MailActor = 'window'): Promise<void> {
    const { host } = this.deps;
    const now = this.now();
    switch (input.action) {
      case 'add-folder': await this.addFolder(input.connectorId, input.folder); break;
      case 'set-folder-mode': await this.setFolderMode(input.scopeRef, input.mode, actor); break;
      case 'pause-folder': this.requireHere(input.scopeRef); host.store.setSourcePaused(input.scopeRef, input.paused, now); host.runtime.interrupt(input.scopeRef); break;
      case 'folder-looked-through': host.store.clearGap(input.scopeRef); break;
      case 'remove-folder': await this.removeFolder(input.scopeRef); break;
      case 'save-rule': await this.saveRule(input.rule, actor); break;
      case 'pause-rule': this.requireRule(input.watchId); host.store.setWatchPaused(input.watchId, input.paused, now); break;
      case 'cancel': await this.cancel(input.watchId, actor); break;
      case 'settle-message': host.deliveries.resolveReview(input.matchId, input.decision, now); break;
      case 'device-access':
        if (input.allowed) this.deps.access.grant(input.deviceId, input.scopeRef);
        else this.deps.access.revoke(input.deviceId, input.scopeRef);
        break;
    }
    host.runtime.wake();
  }

  /** It starts off. A folder that is already listed is left as it is. */
  async addFolder(connectorId: string, folder = 'Inbox'): Promise<{ scopeRef: string; label: string; added: boolean }> {
    const { names, fault } = this.deps.homeBases();
    if (!names) throw new MailRefusal(fault!);
    const [homeBase] = names;
    if (homeBase) throw new MailRefusal(`${homeBase} reads email for this computer, so add the folder in Harness there. That keeps each folder read once.`);
    const connection = (await this.deps.connections.list()).find((entry) => entry.connectorId === connectorId);
    if (!connection) throw new MailRefusal('That mail connection is no longer available. Check it in Settings.');
    const found = await this.deps.connections.resolve(connection, folder);
    const { store } = this.deps.host;
    const listed = store.listSources().map((source) => source.scopeRef);
    const scopeRef = store.addSource({ provider: connection.provider, connectorId, ...found, label: mailFolderLabel(connection.name, folder) }, this.now());
    this.deps.host.runtime.wake();
    return { scopeRef, label: store.getSource(scopeRef)!.label, added: !listed.includes(scopeRef) };
  }

  /** Going live is when a rule being tried out takes over how its job starts. */
  private async setFolderMode(scopeRef: string, mode: 'off' | 'trial' | 'live', actor: MailActor): Promise<void> {
    const { host, jobs, db } = this.deps;
    this.requireHere(scopeRef);
    if (mode !== 'off') this.requireMayChange(scopeRef, actor);
    const all = mode === 'live' ? await jobs.list() : [];
    const starting = mode === 'live' ? this.projectRules().filter((rule) => rule.source_id === scopeRef && all.find((job) => job.id === rule.job_id)?.watchId !== rule.id) : [];
    for (const rule of starting) this.requireStartable(all, rule.job_id!, rule.id);
    db.transaction(() => {
      host.store.setMode(scopeRef, mode, this.now());
      for (const rule of starting) jobs.startFromEmail(rule.job_id!, rule.id);
    })();
    host.runtime.interrupt(scopeRef);
    for (const rule of starting) await jobs.changed(rule.job_id!);
  }

  private async removeFolder(scopeRef: string): Promise<void> {
    const { host, jobs, db } = this.deps;
    this.requireHere(scopeRef);
    if (host.store.getSource(scopeRef)!.mode !== 'off') throw new MailRefusal('Turn this folder off first, so any session waiting on it is told.');
    const owners = db.prepare(`SELECT DISTINCT w.owner_key FROM mail_deliveries d JOIN mail_watches w ON w.id = d.watch_id
      WHERE w.source_id = ? AND w.owner_kind = 'session' AND d.purpose = 'timeout' AND d.state IN ('pending', 'claimed')`).all<{ owner_key: string }>(scopeRef);
    if (owners.some((owner) => this.deps.session.idOfThread(owner.owner_key) !== null)) {
      throw new MailRefusal('A session is still being told that its wait has ended. Try again in a minute.');
    }
    // Whatever state the rule is in: one past its last day still has a job to give back, and removing the folder deletes it.
    const started = (await jobs.list()).filter((job) => job.watchId !== null && host.store.getWatch(job.watchId)?.source_id === scopeRef).map((job) => job.id);
    db.transaction(() => {
      for (const jobId of started) jobs.stopStartingFromEmail(jobId);
      host.store.removeSource(scopeRef);
    })();
    for (const jobId of started) await jobs.changed(jobId);
  }

  private async saveRule(draft: MailRuleDraft, actor: MailActor): Promise<void> {
    const { host, jobs, db } = this.deps;
    const all = await jobs.list();
    if (draft.route === 'project') this.requireStartable(all, draft.jobId, draft.watchId);
    else this.requireCollecting(all, draft.jobId, draft.watchId);
    this.requireHere(draft.scopeRef);
    const before = draft.watchId === undefined ? null : this.requireRule(draft.watchId);
    // Nothing below waits, so the folders can't be turned on between these checks and the change.
    for (const scopeRef of [draft.scopeRef, ...(before ? [before.source_id] : [])]) this.requireMayChange(scopeRef, actor);
    if (actor === 'command-line' && draft.route === 'digest') this.requireSwitchedOff(all, draft.jobId);
    const { watchId: _watchId, hours, groupingSeconds, expiresAt, skipWhenEmpty, ...rest } = draft;
    const request = MailWatchRequestSchema.safeParse({
      ...rest, requestKey: randomUUID(), ...(hours ? { hours } : {}), ...(expiresAt === undefined ? {} : { expiresAt }),
      ...(draft.route === 'project' && groupingSeconds !== undefined ? { groupingSeconds } : {}), ...(draft.route === 'digest' && skipWhenEmpty ? { skipWhenEmpty } : {}),
    });
    if (!request.success) throw new MailRefusal(request.error.issues[0]?.message ?? 'This rule is not complete.');
    if (expiresAt !== undefined && expiresAt <= this.now()) throw new MailRefusal('The end date has already passed.');
    const live = host.store.getSource(draft.scopeRef)!.mode === 'live';

    // Same job, folder and kind: the rule carries on with what it already holds. Anything else is a different rule.
    if (before && before.job_id === draft.jobId && before.source_id === draft.scopeRef && before.route === draft.route) {
      const secret: MailRuleSecret = {
        filters: request.data.filters, ...(hours ? { hours } : {}), ...(request.data.groupingSeconds === undefined ? {} : { groupingSeconds: request.data.groupingSeconds }),
      };
      host.store.updateRule(before.id, { secret, purpose: draft.purpose, expiresAt: expiresAt ?? null, skipWhenEmpty: request.data.skipWhenEmpty === true }, this.now());
      return;
    }
    if (before) this.requireNothingWaiting(before.id, actor);
    const released = before && before.job_id !== draft.jobId ? all.filter((job) => job.watchId === before.id).map((job) => job.id) : [];
    db.transaction(() => {
      if (before) host.store.cancelWatch(before.id, this.now());
      for (const jobId of released) jobs.stopStartingFromEmail(jobId);
      const { watchId } = host.service.register(OPERATOR, request.data);
      if (before?.paused) host.store.setWatchPaused(watchId, true, this.now());
      if (draft.route === 'project' && live) jobs.startFromEmail(draft.jobId, watchId);
      else if (before && before.job_id === draft.jobId && all.find((job) => job.id === draft.jobId)?.watchId === before.id) jobs.stopStartingFromEmail(draft.jobId);
    })();
    for (const jobId of new Set([...released, draft.jobId])) await jobs.changed(jobId);
  }

  private async cancel(watchId: string, actor: MailActor): Promise<void> {
    const { host, jobs, db } = this.deps;
    // A session's own wait is ended in its conversation or in the window.
    if (actor === 'command-line') this.requireRule(watchId);
    const row = host.store.getWatch(watchId);
    if (!row || !['pending', 'watching', 'matched'].includes(row.state)) throw new MailRefusal('This has already ended.');
    const started = await this.jobsStartedBy([watchId]);
    this.requireMayChange(row.source_id, actor);
    this.requireNothingWaiting(watchId, actor);
    db.transaction(() => {
      host.service.cancel(OPERATOR, watchId);
      for (const jobId of started) jobs.stopStartingFromEmail(jobId);
    })();
    for (const jobId of started) await jobs.changed(jobId);
  }

  private requireStartable(jobs: MailJobSummary[], jobId: string, watchId?: string): void {
    const job = jobs.find((entry) => entry.id === jobId);
    if (!job) throw new MailRefusal('That job no longer exists.');
    if (job.problem) throw new MailRefusal(`"${job.name}" can't start from an email. ${job.problem}`);
    if (this.projectRules().some((rule) => rule.job_id === jobId && rule.id !== watchId)) {
      throw new MailRefusal(`"${job.name}" already has an email rule that starts it. Edit that rule instead.`);
    }
    if (this.rulesOf('digest').some((rule) => rule.job_id === jobId && rule.id !== watchId)) {
      throw new MailRefusal(`"${job.name}" has a rule that collects emails for its scheduled review, and it would have no scheduled run once an email starts it. Delete that rule first.`);
    }
  }

  private requireCollecting(jobs: MailJobSummary[], jobId: string, watchId?: string): void {
    const job = jobs.find((entry) => entry.id === jobId);
    if (!job) throw new MailRefusal('That job no longer exists.');
    // Changing the rule that starts the job into one that collects gives the job its schedule back.
    if (job.reviewProblem && !(job.watchId !== null && job.watchId === watchId)) throw new MailRefusal(`"${job.name}" can't collect emails. ${job.reviewProblem}`);
  }

  async jobsStartedBy(watchIds: string[]): Promise<string[]> {
    return (await this.deps.jobs.list()).filter((job) => job.watchId !== null && watchIds.includes(job.watchId)).map((job) => job.id);
  }

  private requireMayChange(scopeRef: string, actor: MailActor): void {
    const source = this.deps.host.store.getSource(scopeRef);
    if (actor === 'command-line' && source?.mode === 'live') {
      throw new MailRefusal(`${source.label} is On, so from the command line it can only be turned off. To change it or its rules, use Harness's own window on this computer: Automations, then Email.`);
    }
  }

  emailsIn(scopeRef: string): MailFolderEmails[] { return this.views.emailsIn(scopeRef); }

  isPaused(): boolean { return this.deps.isPaused(); }

  /** Ending a rule throws away its emails, even one being worked on if that run fails. Settling those is James's to do. */
  private requireNothingWaiting(watchId: string, actor: MailActor): void {
    const waiting = this.views.unfinished(watchId);
    if (actor === 'command-line' && waiting > 0) {
      throw new MailRefusal(`${waiting} ${waiting === 1 ? 'email is' : 'emails are'} still waiting for this rule or being worked on, and ending or replacing it could lose ${waiting === 1 ? 'it' : 'them'}. Do that in Harness's own window on this computer: Automations, then Email.`);
    }
  }

  /** A rule that collects adds to what its job is told at each run, even while the folder is off. */
  private requireSwitchedOff(jobs: MailJobSummary[], jobId: string): void {
    const job = jobs.find((entry) => entry.id === jobId)!;
    if (job.enabled) throw new MailRefusal(`"${job.name}" is switched on, and collecting emails would change its runs. Count for a job that is switched off, or set this up in Harness's own window: Automations, then Email.`);
  }

  private projectRules(): MailWatchRow[] { return this.rulesOf('project'); }

  private rulesOf(route: 'project' | 'digest'): MailWatchRow[] {
    return this.deps.db.prepare(`SELECT * FROM mail_watches WHERE route = ? AND state IN ('pending', 'watching')`).all<MailWatchRow>(route);
  }

  private requireRule(watchId: string): MailWatchRow {
    const row = this.deps.host.store.getWatch(watchId);
    if (!row || row.route === 'wait' || !['pending', 'watching'].includes(row.state)) throw new MailRefusal('This email rule has ended.');
    return row;
  }

  private requireHere(scopeRef: string): void {
    const source = this.deps.host.store.getSource(scopeRef);
    if (!source) throw new MailRefusal('That folder is no longer listed.');
    if (source.remote_ref !== null) throw new MailRefusal('Another computer reads this folder, so do this in Harness there.');
  }

  private labelOf(watchId: string, jobs: MailJobSummary[]): string | null {
    const row = this.deps.host.store.getWatch(watchId);
    if (!row) return null;
    if (row.route === 'wait') return row.owner_kind === 'device' ? 'A session on a paired computer' : 'A waiting session';
    return `"${jobs.find((job) => job.id === row.job_id)?.name ?? 'A deleted job'}"`;
  }

  private waitViews(devices: MailDevice[], ownerKey?: string): MailWaitView[] {
    return this.views.waits({
      find: this.deps.session.idOfThread, deviceName: (key) => devices.find((device) => `device:${device.deviceId}` === key)?.label ?? null,
    }, ownerKey);
  }

  private faultsOf(jobs: MailJobSummary[]): MailFault[] {
    const { host } = this.deps;
    const now = this.now();
    const flooded = host.jobs.dueJobs(now).filter((job) => job.flooded).map((job) => job.jobId);
    const reader = { paused: this.deps.isPaused(), lastTurnAt: host.runtime.lastTurnAt(), ableSince: host.runtime.ableSince(), now, linkBroken: false };
    if (reader.paused) return [];
    const link = this.deps.homeBases().fault;
    reader.linkBroken = link !== null;
    const saved = host.store.savedProblem();
    return [
      ...this.noticedFault('home-base-link', link && `Email read by your home base can't reach this computer. ${link}`),
      ...this.noticedFault('cannot-read-saved', saved),
      // Everything else would only be a result of that, and some of it can't be worked out.
      ...(saved === null ? this.views.faults(jobs, flooded, reader, this.deps.session.stuck) : []),
    ];
  }

  private noticedFault(kind: MailFaultKind, message: string | null): MailFault[] {
    if (message === null) {
      this.noticed.delete(kind);
      return [];
    }
    const since = this.noticed.get(kind) ?? this.now();
    this.noticed.set(kind, since);
    return [{ id: kind, kind, message, since }];
  }

  private now(): number { return this.deps.now?.() ?? Date.now(); }
}

function inventedEnvelope({ from, to, subject }: MailPreviewMessage, now: number): MailEnvelope {
  return {
    key: 'preview', change: 'arrival', receivedAt: now, from, recipients: to ? [to] : [], subject, internetMessageId: null, conversationId: null, isDraft: false,
  };
}

const REASONS: Record<keyof Omit<MailRuleSecret['filters'], 'includeAutomated'>, string> = {
  senders: 'the sender\'s address', senderDomains: 'the sender\'s domain', recipients: 'the address it was sent to', subjectPhrase: 'words in the subject', reference: 'the reference in the subject',
};
/** Every part of a rule has to match, so the parts it has are the reasons. */
export function matchedParts(filters: MailRuleSecret['filters']): string[] {
  return (Object.keys(REASONS) as (keyof typeof REASONS)[]).filter((part) => filters[part] !== undefined).map((part) => REASONS[part]);
}

let active: MailWatchControl | null = null;
let startFailedAt: number | null = null;

export function setActiveMailWatchControl(control: MailWatchControl | null): void { active = control; startFailedAt = null; }

export function noteMailWatchStartFailed(at: number): void { startFailedAt = at; }

const NOT_STARTED = 'Harness could not start email watching, so no email is being checked. Restart Harness to try again.';

/** What the checker on another computer is told. Null until email watching has started, or has failed to. */
export function mailWatchHealth(): Promise<MailHealthReport> | null {
  if (active) return active.health();
  return startFailedAt === null ? null : Promise.resolve({ problems: [{ id: 'not-started', message: NOT_STARTED, since: startFailedAt }] });
}

/** What the "Needs you" list shows about email, including that watching never started. */
export async function mailWatchAttention(): Promise<MailAttention> {
  if (active) return active.attention();
  const faults: MailFault[] = startFailedAt === null ? [] : [{ id: 'not-started', kind: 'not-started', message: NOT_STARTED, since: startFailedAt }];
  return { faults, reviews: 0, reviewsSince: null };
}

export function requireMailWatchControl(): MailWatchControl {
  if (!active) throw new MailRefusal(startFailedAt === null ? 'Email watching has not started yet. Try again in a moment.' : NOT_STARTED);
  return active;
}

export function getActiveMailWatchControl(): MailWatchControl | null { return active; }
