import { describe, expect, it } from 'vitest';
import { NOTHING_TO_DO_SENTINEL, QUIET_RUN_SENTINEL, runReplyEnding, stripRunReplySentinel, wasTaughtReplyEnding } from './run-reply-ending';

describe('runReplyEnding', () => {
  it.each([
    [`Nothing new.\n${QUIET_RUN_SENTINEL}`, 'quiet'],
    [`Two councils changed.\n${NOTHING_TO_DO_SENTINEL}\n\n`, 'nothingToDo'],
    [`  ${NOTHING_TO_DO_SENTINEL}  `, 'nothingToDo'],
    [`I will not end with ${QUIET_RUN_SENTINEL}.`, null],
    [`${QUIET_RUN_SENTINEL}\nActually, one lead needs a reply today.`, null],
    ['', null],
    [undefined, null],
  ])('%j ends %s', (text, expected) => {
    expect(runReplyEnding(text)).toBe(expected);
  });
});

describe('stripRunReplySentinel', () => {
  it('removes only a closing line at the end', () => {
    expect(stripRunReplySentinel(`Two councils changed.\n${NOTHING_TO_DO_SENTINEL}\n`)).toBe('Two councils changed.');
    expect(stripRunReplySentinel(`${QUIET_RUN_SENTINEL}\nStill here.`)).toBe(`${QUIET_RUN_SENTINEL}\nStill here.`);
  });
});

describe('wasTaughtReplyEnding', () => {
  const snapshot = { destination: { kind: 'newInstance' }, action: { prompt: 'p', workingDirectory: '/repo' } };
  it.each([
    ['scheduled', snapshot, true],
    ['catchUp', snapshot, true],
    ['manual', snapshot, false],
    ['webhook', snapshot, false],
    ['scheduled', { ...snapshot, destination: { kind: 'thread', instanceId: 'i', reviveIfArchived: false } }, false],
    ['scheduled', { ...snapshot, action: { ...snapshot.action, loop: { verifyCommand: '' } } }, false],
    ['scheduled', null, false],
  ])('a %s run with %j: %s', (trigger, configSnapshot, expected) => {
    expect(wasTaughtReplyEnding({ trigger, configSnapshot } as Parameters<typeof wasTaughtReplyEnding>[0])).toBe(expected);
  });
});
