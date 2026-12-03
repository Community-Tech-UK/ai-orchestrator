import { describe, expect, it } from 'vitest';
import { isUnattendedSession, MACHINE_METADATA_KEYS, type UnattendedSessionLookup } from './unattended-session';

type Session = NonNullable<ReturnType<UnattendedSessionLookup['getInstance']>>;

function lookup(sessions: Record<string, Partial<Session>>, machine: string[] = []): UnattendedSessionLookup {
  return {
    getInstance: (id) => (sessions[id] ? ({ accountRouteOrigin: undefined, metadata: {}, parentId: null, ...sessions[id] } as Session) : undefined),
    isMachineSession: (id) => machine.includes(id),
  };
}

describe('isUnattendedSession', () => {
  it('treats a plain session as attended', () => {
    expect(isUnattendedSession('a', {}, lookup({ a: {} }))).toBe(false);
    expect(isUnattendedSession(undefined, {}, lookup({}))).toBe(false);
    expect(isUnattendedSession('gone', {}, lookup({}))).toBe(false);
  });

  it.each(MACHINE_METADATA_KEYS)('treats the %s key on the event as unattended', (key) => {
    expect(isUnattendedSession('a', { [key]: 'x' }, lookup({ a: {} }))).toBe(true);
  });

  it.each(MACHINE_METADATA_KEYS)('treats the %s key on the session as unattended', (key) => {
    expect(isUnattendedSession('a', {}, lookup({ a: { metadata: { [key]: 'x' } } }))).toBe(true);
  });

  it('treats an account route origin other than interactive as unattended', () => {
    expect(isUnattendedSession('a', {}, lookup({ a: { accountRouteOrigin: 'automation' } }))).toBe(true);
    expect(isUnattendedSession('a', {}, lookup({ a: { accountRouteOrigin: 'interactive' } }))).toBe(false);
  });

  it('counts a helper of an unattended session, however deep, and a machine session by the caller\'s check', () => {
    const sessions = { child: { parentId: 'mid' }, mid: { parentId: 'root' }, root: { metadata: { loopId: 'l-1' } } };
    expect(isUnattendedSession('child', {}, lookup(sessions))).toBe(true);
    expect(isUnattendedSession('a', {}, lookup({ a: {} }, ['a']))).toBe(true);
    expect(isUnattendedSession('child', {}, lookup({ child: { parentId: 'p' }, p: {} }, ['p']))).toBe(true);
  });

  it('stops on a parent loop instead of hanging', () => {
    expect(isUnattendedSession('a', {}, lookup({ a: { parentId: 'b' }, b: { parentId: 'a' } }))).toBe(false);
  });
});
