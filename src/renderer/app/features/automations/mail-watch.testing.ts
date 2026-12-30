import type { Automation } from '../../../../shared/types/automation.types';
import type { MailFolderView, MailRuleView, MailWatchOverview } from '../../../../shared/types/mail-watch.types';

/** Invented folders, rules and jobs for the email specs, and a stand-in for the calls to the main process. */
export function mailFolder(change: Partial<MailFolderView> = {}): MailFolderView {
  return {
    scopeRef: 'folder-1', label: 'Work mail: Inbox', provider: 'imap', mode: 'live', paused: false, health: 'ok', healthReason: null,
    coveredThrough: Date.now(), lastAttemptAt: Date.now(), activeWatches: 1, observedMatches: 0, readBy: null, waiting: 0, oldestWaitingAt: null,
    lastMatch: null, lastRecoveryMs: null, ...change,
  };
}

export function mailRule(change: Partial<MailRuleView> = {}): MailRuleView {
  return {
    watchId: 'rule-1', jobId: 'job-1', jobName: 'Fix the build', route: 'project', scopeRef: 'folder-1', purpose: 'other', mode: 'live',
    paused: false, expiresAt: null, waiting: 0, oldestWaitingAt: null, observedMatches: 0, ...change,
  };
}

export function mailOverview(change: Partial<MailWatchOverview> = {}): MailWatchOverview {
  return {
    folders: [mailFolder()], connections: [{ connectorId: 'work', name: 'Work mail' }, { connectorId: 'shop', name: 'Shop mail' }], homeBases: [], homeBaseNote: null,
    rules: [], waits: [], reviews: [], faults: [], devices: [],
    totals: { handedOver: 0, typicalHandOverMs: null, slowestHandOverMs: null, duplicatesPrevented: 0, emptyReviewsSkipped: 0 }, ...change,
  };
}

export function mailJob(id: string, name: string, trigger: Automation['trigger'] = { kind: 'schedule' }): Automation {
  return { id, name, trigger, enabled: true, active: true, action: { prompt: 'Do it', workingDirectory: '/repo' } } as Automation;
}

/** Stands in for the calls to the main process. An answer is a response, or a function of the payload that returns one. */
export class FakeMailIpc {
  readonly calls: { channel: string; payload: unknown }[] = [];
  private readonly listeners = new Set<() => void>();

  constructor(readonly answers: Record<string, unknown>) {}

  invoke = async (channel: string, payload?: unknown): Promise<unknown> => {
    this.calls.push({ channel, payload });
    const answer = this.answers[channel] ?? { success: true };
    return typeof answer === 'function' ? answer(payload) : answer;
  };

  on = (_channel: string, listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get listening(): number { return this.listeners.size; }
  changed(): void { for (const listener of this.listeners) listener(); }
  actions(): unknown[] { return this.calls.filter((call) => call.channel === 'mail-watch:act').map((call) => call.payload); }
}

export const mailAnswer = (data?: unknown) => ({ success: true, data });
export const mailRefusal = (message: string, code = 'MAIL_WATCH_REFUSED') => ({ success: false, error: { code, message, timestamp: 0 } });
