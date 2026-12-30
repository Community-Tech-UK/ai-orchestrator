'use strict';

const net = require('node:net');
const { createHash } = require('node:crypto');
const LATE_MS = 30 * 60_000;
const RUN_STATUSES = new Set(['pending', 'running', 'succeeded', 'failed', 'skipped', 'cancelled', 'needs-attention']);
const RESULTS = new Set(['no_change', 'done', 'needs_attention']);
const SIGN_IN_KEY = /^sign-in:(.+):(\d+)$/;
const MAIL_KEY = 'mail-watch:';
const DAY_MS = 24 * 60 * 60_000;
const SIGN_IN_MEMORY_MS = 30 * DAY_MS;
const RENEW_COMMAND = "ssh -t ct-test-mac 'python3 ~/work/harness-home-base/scripts/home-base/renew-claude-sign-ins.py'";
const oneLine = value => value.replace(/\s+/g, ' ');
const shortText = value => typeof value === 'string' && value.length > 0 && value.length <= 500;
const timestamp = value => Number.isSafeInteger(value) && value >= 0;
const nullableTimestamp = value => value === null || timestamp(value);
const limit = value => Number.isSafeInteger(value) && value > 0;

function initialMonitorState() {
  return { version: 1, downSince: null, outageNotified: false, enabledById: {}, activeAlerts: [], outbox: [] };
}

function validateGatewayUrl(value) {
  if (typeof value !== 'string') throw new Error('A literal Tailscale gateway URL is required');
  const url = new URL(value);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const ip = net.isIP(host);
  const octets = host.split('.').map(Number);
  const tailnet = ip === 4 ? octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127
    : ip === 6 && host.startsWith('fd7a:115c:a1e0:');
  if (!tailnet || !['http:', 'https:'].includes(url.protocol) || url.username || url.password
    || url.pathname !== '/' || url.search || url.hash || !url.port) {
    throw new Error('Use a literal Tailscale address with a port and no credentials or extra URL parts');
  }
  return url;
}

/** Refuse an incomplete list rather than make a misleading healthy claim. */
function validateJobs(value) {
  if (!Array.isArray(value) || value.length >= 100) throw new Error('The authenticated automation list is invalid or may be truncated');
  const ids = new Set();
  for (const item of value) {
    if (!item || typeof item.id !== 'string' || !item.id || item.id.length > 100 || ids.has(item.id)
      || typeof item.name !== 'string' || !item.name || item.name.length > 200 || typeof item.enabled !== 'boolean'
      || !nullableTimestamp(item.nextRunAt) || !limit(item.maxRunMinutes)) {
      throw new Error('The authenticated automation list is invalid or from an older build');
    }
    ids.add(item.id);
    const run = item.lastRun;
    if (run === null) continue;
    if (!run || !RUN_STATUSES.has(run.status) || !timestamp(run.at) || typeof run.paused !== 'boolean'
      || !(run.maxRunMinutes === null || limit(run.maxRunMinutes)) || !nullableTimestamp(run.deadlineAt)
      || !(run.failureReason === undefined || run.failureReason === null || shortText(run.failureReason))
      || !(run.result === null || (run.result && RESULTS.has(run.result.outcome) && typeof run.result.notify === 'boolean'))) {
      throw new Error('The authenticated last-run projection is invalid or from an older build');
    }
  }
  return value;
}

/** The Claude sign-ins about to run out. A home base built before this list existed answers with an error instead. */
function validateSignIns(value) {
  if (!Array.isArray(value) || value.length >= 100 || value.some(item => !item || !shortText(item.id)
    || !shortText(item.label) || !timestamp(item.endsAt) || !shortText(item.ends))) {
    throw new Error('The authenticated sign-in list is invalid');
  }
  return value;
}

/** What is wrong with email watching. A home base without email watching answers with an error instead. */
function validateMailHealth(value) {
  if (!value || !Array.isArray(value.problems) || value.problems.length >= 100 || value.problems.some(item => !item
    || !shortText(item.id) || !shortText(item.message) || !timestamp(item.since))) {
    throw new Error('The authenticated email-watching report is invalid');
  }
  return value.problems;
}

function validateMonitorState(state) {
  if (!state || state.version !== 1 || !nullableTimestamp(state.downSince) || typeof state.outageNotified !== 'boolean'
    || !state.enabledById || typeof state.enabledById !== 'object' || Array.isArray(state.enabledById)
    || Object.values(state.enabledById).some(value => typeof value !== 'boolean')
    || !Array.isArray(state.activeAlerts) || state.activeAlerts.some(value => typeof value !== 'string')
    || !Array.isArray(state.outbox) || state.outbox.length > 1000
    || state.outbox.some(alert => !alert || typeof alert.id !== 'string' || typeof alert.subject !== 'string' || typeof alert.text !== 'string')) {
    throw new Error('The saved monitor state is invalid; inspect it before continuing');
  }
  return state;
}

function appendAlert(state, key, subject, text, now) {
  if (state.outbox.length >= 1000) throw new Error('The monitor outbox is full; repair its mail route');
  const id = createHash('sha256').update(`${key}:${now}`).digest('hex').slice(0, 24);
  if (!state.outbox.some(alert => alert.id === id)) state.outbox.push({ id, subject, text });
}

function jobProblems(item, previous, now) {
  const problems = [];
  const add = (key, text) => problems.push({ key: `${item.id}:${key}`, text: `${oneLine(item.name)}: ${text}` });
  const disabledKey = `${item.id}:disabled`;
  if (!item.enabled && (previous.enabledById[item.id] === true || previous.activeAlerts.includes(disabledKey))) {
    add('disabled', 'was switched off.');
  }
  if (item.enabled && item.nextRunAt !== null && now - item.nextRunAt >= LATE_MS) {
    add(`late:${item.nextRunAt}`, 'its next scheduled run is at least 30 minutes late.');
  }
  const run = item.lastRun;
  if (!run) return problems;
  if (run.status === 'failed' || (run.status === 'skipped' && run.nothingToDo !== true)) {
    add(`${run.status}:${run.at}`, `its last run ${run.status}. ${run.failureReason ? oneLine(run.failureReason)
      : 'Harness has no plain reason for it; open the job on the home base to see the error.'}`);
  }
  if (run.status === 'needs-attention') add(`needs-you:${run.at}`, 'its last run is paused and needs you.');
  if (run.result?.outcome === 'needs_attention') add(`attention:${run.at}`, 'its last run reported that it needs attention.');
  if (run.status === 'running') {
    if (run.paused) add(`paused:${run.at}`, 'its run is paused.');
    else if (run.deadlineAt !== null && now >= run.deadlineAt) add(`timeout:${run.at}`, 'its run is past its saved run limit.');
    else if (run.maxRunMinutes === null) add(`timing:${run.at}`, 'its running limit is unavailable; check the home base.');
  }
  return problems;
}

/** Claude reports one sign-in's end date up to a second differently after each renewal of its access. */
function isSameSignIn(key, item) {
  const [, id, endsAt] = SIGN_IN_KEY.exec(key) ?? [];
  return id === item.id && Math.abs(Number(endsAt) - item.endsAt) < DAY_MS;
}

/**
 * One warning per sign-in end date. A warning is remembered while the home base still lists it, and for a month after
 * that date, so a missing answer or a restarted home base cannot repeat it; signing in again gives the account a new date and so a new warning later.
 */
function addSignInWarnings(state, previous, signIns, now) {
  const remembered = previous.activeAlerts.filter(key => Number(SIGN_IN_KEY.exec(key)?.[2]) > now - SIGN_IN_MEMORY_MS
    || signIns.some(item => isSameSignIn(key, item)));
  const added = signIns.filter(item => !remembered.some(key => isSameSignIn(key, item)))
    .map(item => ({ key: `sign-in:${item.id}:${item.endsAt}`, item }));
  state.activeAlerts.push(...remembered, ...added.map(({ key }) => key));
  if (!added.length) return;
  appendAlert(state, `sign-ins:${added.map(({ key }) => key).sort().join('|')}`, 'Claude needs signing in again on the home base',
    `These Claude sign-ins run out soon. Scheduled jobs stop working when none are left:\n${
      added.map(({ item }) => `${oneLine(item.label)}: ${oneLine(item.ends)}.`).join('\n')
    }\n\nTo renew them, run this in Terminal on the MacBook and follow the steps:\n${RENEW_COMMAND}`, now);
}

/** One warning per problem until it clears. No answer changes nothing: an outage has its own warning. */
function addMailWarnings(state, previous, problems, now) {
  const remembered = previous.activeAlerts.filter(key => key.startsWith(MAIL_KEY));
  if (problems === undefined) { state.activeAlerts.push(...remembered); return; }
  state.activeAlerts.push(...problems.map(item => `${MAIL_KEY}${item.id}`));
  const added = problems.filter(item => !remembered.includes(`${MAIL_KEY}${item.id}`));
  if (!added.length) return;
  appendAlert(state, `mail:${added.map(item => item.id).sort().join('|')}`, 'Email watching on the home base needs attention',
    `${added.map(item => oneLine(item.message)).join('\n')}\n\nOpen Automations in Harness on the home base to see the details.`, now);
}

function evaluateMonitorCheck(previous, observation, now) {
  const state = { ...previous, outbox: [...previous.outbox] };
  const peer = observation.peerReachable ? 'The other computer answered the independent probe.'
    : 'The PC could not reach either the home base or the other computer; this may be a connection problem on the PC.';
  if (observation.jobs === undefined) {
    state.downSince ??= now;
    if (!state.outageNotified && now - state.downSince >= LATE_MS) {
      appendAlert(state, `outage:${state.downSince}`, 'The PC cannot reach the home base',
        `The PC could not reach the home base with its saved device token for at least 30 minutes. ${peer}`, now);
      state.outageNotified = true;
    }
    return state;
  }
  if (state.outageNotified) {
    appendAlert(state, `recovery:${state.downSince}`, 'The home base is reachable again',
      'The PC can read the home base automation list with its saved device token again.', now);
  }
  state.downSince = null;
  state.outageNotified = false;
  const problems = observation.jobs.flatMap(item => jobProblems(item, previous, now));
  const added = problems.filter(problem => !previous.activeAlerts.includes(problem.key));
  state.activeAlerts = problems.map(problem => problem.key);
  state.enabledById = Object.fromEntries(observation.jobs.map(item => [item.id, item.enabled]));
  if (added.length) {
    appendAlert(state, `jobs:${added.map(problem => problem.key).sort().join('|')}`, 'Home-base jobs need attention',
      `${added.map(problem => problem.text).join('\n')}${observation.peerReachable ? '' : '\n\nThe other computer did not answer the independent probe; the home base did answer.'}`, now);
  }
  addSignInWarnings(state, previous, observation.signIns ?? [], now);
  addMailWarnings(state, previous, observation.mailProblems, now);
  return state;
}

function acknowledgeAlert(state, id) {
  return { ...state, outbox: state.outbox.filter(alert => alert.id !== id) };
}

module.exports = {
  initialMonitorState,
  evaluateMonitorCheck,
  validateGatewayUrl,
  validateJobs,
  validateSignIns,
  validateMailHealth,
  validateMonitorState,
  acknowledgeAlert,
};
