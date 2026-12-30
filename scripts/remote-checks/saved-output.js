'use strict';
/**
 * What the runners print of a failure when Harness saves the whole output (AIO_TEST_ALL_FAILURES=1). The Plan Queue keeps
 * the last 1,300,000 characters of what a run prints (MAX_CHECK_LOG_CHARS in plan-queue-check-log.ts), so the failures
 * share what fits there, and one is cut only when they don't all fit.
 */

const { stripVTControlCharacters } = require('util');
const { redactOutput } = require('./redact-output');

const SAVED_OUTPUT_CHARS = 1_300_000;
/** For the failures together, and so all that is kept of one check. */
const SAVED_FAILURES_CHARS = 1_000_000;
/** For the failures and the test log. The rest is for the lines printed around them. */
const SAVED_REPORT_CHARS = 1_250_000;
const CUT_NOTE = '[Part of this was too long to keep.]';

/** Whether Harness is saving all that this run prints. */
function savesWholeOutput(env) {
  return env.AIO_TEST_ALL_FAILURES === '1';
}

/** The most each text may take for all to fit in `room`: the short ones whole, the long ones an equal part of the rest. */
function fairShare(lengths, room) {
  const ascending = [...lengths].sort((a, b) => a - b);
  let left = Math.max(0, room);
  for (const [at, length] of ascending.entries()) {
    const share = Math.floor(left / (ascending.length - at));
    if (length > share) return share;
    left -= length;
  }
  return Infinity;
}

/**
 * A text without credentials. One already cut, by checks.js or remote-run.sh, starts with the note and then what is left of
 * a line, which can be a credential whose name is gone, so that line goes too when there are more.
 */
function withoutCredentials(text) {
  const rest = text.startsWith(CUT_NOTE) ? text.indexOf('\n', CUT_NOTE.length + 1) : -1;
  return redactOutput(rest > 0 && rest < text.length - 1 ? `${CUT_NOTE}${text.slice(rest)}` : text);
}

/**
 * The texts without colour codes or credentials, cut only as far as they must be to fit in `room`. `keep` is the end that stays. A long
 * one comes back empty when its part is too small even for the note. The note shares a line with what is left of a cut one,
 * which could otherwise read as a line of the runner's own. Credentials go first: a cut can take the name and leave the value.
 */
function fitTogether(texts, room, keep) {
  const plain = texts.map(text => withoutCredentials(stripVTControlCharacters(text)).trimEnd());
  const share = fairShare(plain.map(text => text.length), room);
  return plain.map((text) => {
    if (text.length <= share) return text;
    const kept = share - CUT_NOTE.length - 1;
    if (kept <= 0) return '';
    return keep === 'start' ? `${text.slice(0, kept)}\n${CUT_NOTE}` : `${CUT_NOTE} ${text.slice(text.length - kept)}`;
  });
}

module.exports = { CUT_NOTE, SAVED_FAILURES_CHARS, SAVED_OUTPUT_CHARS, SAVED_REPORT_CHARS, fitTogether, savesWholeOutput };
