import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
interface Job {
  id: string; name: string; enabled: boolean; nextRunAt: number | null; maxRunMinutes: number;
  lastRun: { status: string; at: number; result: { outcome: string; notify: boolean } | null;
    maxRunMinutes: number | null; paused: boolean; deadlineAt: number | null; failureReason?: string | null; nothingToDo?: true } | null;
}
interface SignIn { id: string; label: string; endsAt: number; ends: string }
interface MailProblem { id: string; message: string; since: number }
interface Alert { id: string; subject: string; text: string }
interface State {
  version: 1; downSince: number | null; outageNotified: boolean;
  enabledById: Record<string, boolean>; activeAlerts: string[]; outbox: Alert[];
}
const { initialMonitorState, evaluateMonitorCheck, validateGatewayUrl, validateJobs, validateSignIns, validateMailHealth, acknowledgeAlert } = require('./monitor-core.js') as {
  initialMonitorState(): State;
  evaluateMonitorCheck(state: State, observation: { jobs?: Job[]; signIns?: SignIn[]; mailProblems?: MailProblem[]; peerReachable: boolean }, now: number): State;
  validateGatewayUrl(value: string): URL;
  validateJobs(value: unknown): Job[];
  validateSignIns(value: unknown): SignIn[];
  validateMailHealth(value: unknown): MailProblem[];
  acknowledgeAlert(state: State, id: string): State;
};
const MINUTE = 60_000;
const job = (patch: Partial<Job> = {}): Job => ({ id: 'daily', name: 'Daily report', enabled: true,
  nextRunAt: 1_000_000_000, maxRunMinutes: 90, lastRun: null, ...patch });
const lastRun = (patch: Partial<NonNullable<Job['lastRun']>> = {}): NonNullable<Job['lastRun']> => ({
  status: 'succeeded', at: 1000, result: null, maxRunMinutes: 90, paused: false, deadlineAt: null, ...patch,
});

describe('home-base monitor', () => {
  it('waits thirty minutes, reports which connections failed, deduplicates the outage and reports recovery', () => {
    let state = evaluateMonitorCheck(initialMonitorState(), { peerReachable: false }, 1000);
    expect(state.outbox).toEqual([]);
    state = evaluateMonitorCheck(state, { peerReachable: true }, 1000 + 29 * MINUTE);
    expect(state.outbox).toEqual([]);
    state = evaluateMonitorCheck(state, { peerReachable: false }, 1000 + 30 * MINUTE);
    expect(state.outbox).toHaveLength(1);
    expect(state.outbox[0].text).toContain('could not reach either');
    const outage = state.outbox[0];
    state = acknowledgeAlert(state, outage.id);
    state = evaluateMonitorCheck(state, { peerReachable: true }, 1000 + 45 * MINUTE);
    expect(state.outbox).toEqual([]);
    state = evaluateMonitorCheck(state, { jobs: [job()], peerReachable: true }, 1000 + 60 * MINUTE);
    expect(state.outbox).toHaveLength(1);
    expect(state.outbox[0].subject).toContain('reachable again');
    expect(state.downSince).toBeNull();
  });

  it('attributes a home-base-only connection failure without declaring the home base itself down', () => {
    let state = evaluateMonitorCheck(initialMonitorState(), { peerReachable: true }, 1000);
    state = evaluateMonitorCheck(state, { peerReachable: true }, 1000 + 30 * MINUTE);
    expect(state.outbox[0].text).toContain('other computer answered');
    expect(state.outbox[0].text).toContain('PC could not reach the home base');
  });

  it('does not email recovery after a brief connection failure or alert for an initially disabled job', () => {
    const down = evaluateMonitorCheck(initialMonitorState(), { peerReachable: true }, 1000);
    const recovered = evaluateMonitorCheck(down, { jobs: [job({ enabled: false })], peerReachable: true }, 1000 + MINUTE);
    expect(recovered.outbox).toEqual([]);
  });

  it.each([
    ['failed', job({ lastRun: lastRun({ status: 'failed' }) })],
    ['skipped', job({ lastRun: lastRun({ status: 'skipped' }) })],
    ['paused and waiting for James', job({ lastRun: lastRun({ status: 'needs-attention' }) })],
    ['paused', job({ lastRun: lastRun({ status: 'running', paused: true }) })],
    ['needs attention', job({ lastRun: lastRun({ result: { outcome: 'needs_attention', notify: false } }) })],
    ['run limit', job({ lastRun: lastRun({ status: 'running', deadlineAt: 500 }) })],
    ['late', job({ nextRunAt: 1000 })],
  ])('reports and deduplicates a %s job, including when the job itself asked for no notification', (_reason, item) => {
    let state = evaluateMonitorCheck(initialMonitorState(), { jobs: [item], peerReachable: true }, 31 * MINUTE);
    expect(state.outbox).toHaveLength(1);
    const alert = state.outbox[0];
    expect(alert.text).toContain('Daily report');
    state = acknowledgeAlert(state, alert.id);
    state = evaluateMonitorCheck(state, { jobs: [item], peerReachable: true }, 46 * MINUTE);
    expect(state.outbox).toEqual([]);
  });

  it('notices when a job becomes disabled and when a later run fails again', () => {
    let state = evaluateMonitorCheck(initialMonitorState(), { jobs: [job()], peerReachable: true }, 1000);
    state = evaluateMonitorCheck(state, { jobs: [job({ enabled: false })], peerReachable: true }, 2000);
    expect(state.outbox[0].text).toContain('switched off');
    state = acknowledgeAlert(state, state.outbox[0].id);
    state = evaluateMonitorCheck(state, { jobs: [job({ lastRun: lastRun({ status: 'failed', at: 3000 }) })], peerReachable: true }, 4000);
    expect(state.outbox).toHaveLength(1);
    state = acknowledgeAlert(state, state.outbox[0].id);
    state = evaluateMonitorCheck(state, { jobs: [job({ lastRun: lastRun({ status: 'failed', at: 5000 }) })], peerReachable: true }, 6000);
    expect(state.outbox).toHaveLength(1);
  });

  it('retains undelivered alerts in the outbox across checks without adding duplicates', () => {
    const item = job({ lastRun: lastRun({ status: 'failed' }) });
    const first = evaluateMonitorCheck(initialMonitorState(), { jobs: [item], peerReachable: true }, 1000);
    const reloaded = JSON.parse(JSON.stringify(first)) as State;
    expect(evaluateMonitorCheck(reloaded, { jobs: [item], peerReachable: true }, 2000).outbox).toEqual(first.outbox);
  });

  it.each(['http://example.com:4889', 'http://127.0.0.1:4889', 'http://192.168.1.1:4889',
    'http://100.64.0.1:4889/other', 'http://name:EXAMPLE_PASSWORD@100.64.0.1:4889'])('refuses a non-tailnet or ambiguous gateway URL: %s', value => {
    expect(() => validateGatewayUrl(value)).toThrow();
  });
  it.each(['http://100.64.0.1:4889', 'http://[fd7a:115c:a1e0::1]:4889'])('accepts a private tailnet address: %s', value => {
    expect(validateGatewayUrl(value).port).toBe('4889');
  });

  it.each([{}, { error: 'refused' }, [{ id: 'old-host-job', enabled: true }],
    [job(), job()], [job({ lastRun: lastRun({ status: 'unexpected' }) })]].map(payload => ({ payload })))('rejects a wrong, old or incomplete authenticated response', ({ payload }) => {
    expect(() => validateJobs(payload)).toThrow();
  });
  it('says why a run failed, and says so when the home base gave no reason', () => {
    const text = (failureReason?: string | null) => evaluateMonitorCheck(initialMonitorState(),
      { jobs: validateJobs([job({ lastRun: lastRun({ status: 'failed', failureReason }) })]), peerReachable: true }, 2000).outbox[0].text;
    expect(text('The AI account reached\nits usage limit.')).toBe('Daily report: its last run failed. The AI account reached its usage limit.');
    expect(text(null)).toContain('Harness has no plain reason');
    expect(text()).toContain('Harness has no plain reason');
  });

  it('accepts a job that is paused for James instead of refusing the whole list', () => {
    expect(validateJobs([job({ lastRun: lastRun({ status: 'needs-attention' }) })])).toHaveLength(1);
  });

  it('stays quiet about a run that was skipped because there was nothing to do', () => {
    const quiet = job({ lastRun: lastRun({ status: 'skipped', nothingToDo: true, failureReason: 'Checked at 09:00: no new email, so the AI was not started.' }) });
    expect(evaluateMonitorCheck(initialMonitorState(), { jobs: validateJobs([quiet]), peerReachable: true }, 31 * MINUTE).outbox).toEqual([]);
  });

  it('warns when email checking has stopped while the home base still answers, once, and again only after it recovers', () => {
    const stopped: MailProblem = { id: 'reader-stopped', message: 'Harness has stopped checking email.', since: 500 };
    const check = (state: State, mailProblems: MailProblem[] | undefined, now: number) =>
      evaluateMonitorCheck(state, { jobs: [job({ nextRunAt: null })], mailProblems, peerReachable: true }, now);
    let state = check(initialMonitorState(), [], 1000);
    expect(state.outbox).toEqual([]);
    state = check(state, [stopped], 2000);
    expect(state.outbox).toHaveLength(1);
    expect(state.outbox[0]).toMatchObject({ subject: 'Email watching on the home base needs attention', text: expect.stringContaining('has stopped checking email') as string });
    state = acknowledgeAlert(state, state.outbox[0].id);
    for (const answer of [[stopped], undefined, [stopped]]) {
      state = check(state, answer, 3000);
      expect(state.outbox).toEqual([]);
    }
    state = check(check(state, [], 4000), [stopped], 5000);
    expect(state.outbox).toHaveLength(1);
  });

  it.each([null, {}, { problems: 'none' }, { problems: [{ id: 'x', message: '', since: 1 }] }, { problems: [{ id: 'x', message: 'y' }] }])('refuses an unreadable email-watching report: %j', (value) => {
    expect(() => validateMailHealth(value)).toThrow();
  });

  it('warns once per sign-in end date, through missing answers and restarts, and again for the next date', () => {
    const DAY = 24 * 60 * MINUTE;
    const signIn = (patch: Partial<SignIn> = {}): SignIn => ({ id: 'it', label: 'ClaudeAdapt-IT', endsAt: 10 * DAY,
      ends: 'ends between 14 and 17 January', ...patch });
    const check = (state: State, signIns: SignIn[] | undefined, now: number) =>
      evaluateMonitorCheck(state, { jobs: [job({ nextRunAt: null })], signIns, peerReachable: true }, now);
    let state = check(initialMonitorState(), [signIn(), signIn({ id: 'two', label: 'ClaudeAdapt' })], DAY);
    expect(state.outbox).toHaveLength(1);
    expect(state.outbox[0].text).toContain('ClaudeAdapt-IT: ends between 14 and 17 January.\nClaudeAdapt: ends');
    expect(state.outbox[0].text).toContain('renew-claude-sign-ins.py');
    state = acknowledgeAlert(state, state.outbox[0].id);
    for (const [answer, day] of [[undefined, 2], [[], 3], [[signIn({ endsAt: 10 * DAY + 879 })], 4], [[signIn({ endsAt: 10 * DAY - 310 })], 5], [[signIn()], 11], [[], 12], [[signIn()], 13],
      [[signIn()], 39], [[signIn()], 41], [[signIn()], 42], [[signIn()], 43]] as const) {
      state = check(state, answer as SignIn[] | undefined, day * DAY);
      expect(state.outbox).toEqual([]);
    }
    state = check(state, [signIn({ endsAt: 60 * DAY })], 50 * DAY);
    expect(state.outbox).toHaveLength(1);
    state = check(acknowledgeAlert(state, state.outbox[0].id), [], 95 * DAY);
    expect(state.activeAlerts).toEqual([]);
  });

  it.each([{}, { error: 'Not found' }, [{ id: 'it' }], [{ id: 'it', label: 'x', endsAt: 'soon', ends: 'y' }]]
    .map(payload => ({ payload })))('rejects a wrong sign-in list', ({ payload }) => {
    expect(() => validateSignIns(payload)).toThrow();
  });

  it('accepts empty lists and a complete safe projection from the intended build', () => {
    expect(validateJobs([])).toEqual([]);
    expect(validateJobs([job()])).toEqual([job()]);
  });
});
