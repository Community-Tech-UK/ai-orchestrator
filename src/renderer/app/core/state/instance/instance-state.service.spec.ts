import { beforeEach, describe, expect, it } from 'vitest';
import { InstanceStateService } from './instance-state.service';
import type { Instance } from './instance.types';

function instance(id: string, historyThreadId = `thread-${id}`): Instance {
  return {
    id,
    displayName: id,
    createdAt: 1,
    historyThreadId,
    parentId: null,
    childrenIds: [],
    agentId: 'build',
    agentMode: 'build',
    provider: 'codex',
    status: 'idle',
    contextUsage: { used: 0, total: 200000, percentage: 0 },
    lastActivity: 2,
    providerSessionId: `session-${id}`,
    sessionId: `session-${id}`,
    restartEpoch: 0,
    workingDirectory: '/tmp/project',
    yoloMode: false,
    launchMode: 'orchestrated',
    outputBuffer: [],
    hasUnreadCompletion: false,
  };
}

describe('InstanceStateService unread completion persistence', () => {
  beforeEach(() => localStorage.clear());

  it('keeps an unread completion through a snapshot refresh and a new renderer store', () => {
    const first = new InstanceStateService();
    first.addInstance(instance('unread'));
    first.updateInstance('unread', { hasUnreadCompletion: true });

    first.setInstances(new Map([['unread', instance('unread')]]));
    expect(first.getInstance('unread')?.hasUnreadCompletion).toBe(true);

    const restarted = new InstanceStateService();
    restarted.setInstances(new Map([['unread', instance('unread')]]));
    expect(restarted.getInstance('unread')?.hasUnreadCompletion).toBe(true);
  });

  it('keeps an unread completion when an instance-created event restores the row', () => {
    const first = new InstanceStateService();
    first.addInstance(instance('restored'));
    first.updateInstance('restored', { hasUnreadCompletion: true });

    const restarted = new InstanceStateService();
    restarted.addInstance(instance('restored'));
    expect(restarted.getInstance('restored')?.hasUnreadCompletion).toBe(true);
  });

  it('does not restore the dot after the session is viewed', () => {
    const first = new InstanceStateService();
    first.addInstance(instance('viewed'));
    first.updateInstance('viewed', { hasUnreadCompletion: true });

    first.updateInstance('viewed', { hasUnreadCompletion: false });

    const restarted = new InstanceStateService();
    restarted.setInstances(new Map([['viewed', instance('viewed')]]));
    expect(restarted.getInstance('viewed')?.hasUnreadCompletion).toBe(false);
  });

  it('keeps the dot when the instance is removed without being viewed', () => {
    // Shutdown runs terminateAll(), which removes every instance. Clearing the
    // marker there is what erased every dot across a restart, so removal must
    // leave it alone — the thread survives as history and keeps the marker.
    const first = new InstanceStateService();
    first.addInstance(instance('removed'));
    first.updateInstance('removed', { hasUnreadCompletion: true });

    first.removeInstance('removed');

    expect(first.isThreadUnread('thread-removed')).toBe(true);
  });

  it('remembers the conversation of a session that closed, and forgets the oldest past its limit', () => {
    const service = new InstanceStateService();
    for (let i = 0; i <= 1000; i++) {
      service.addInstance(instance(`s${i}`));
      service.removeInstance(`s${i}`);
    }
    expect(service.closedSession('s0')).toBeUndefined();
    expect(service.closedSession('s1')).toMatchObject({ threadId: 'thread-s1' });
    expect(service.closedSession('s1000')).toMatchObject({ threadId: 'thread-s1000' });
    service.addInstance({ ...instance('helper'), parentId: 'lead' });
    service.removeInstance('helper');
    expect(service.closedSession('helper')).toEqual({ threadId: 'thread-helper', parentId: 'lead' });
  });

  it('remembers a helper that leaves the list while its lead stays, and forgets the fan-out with the lead (LT-1199)', () => {
    const service = new InstanceStateService();
    service.addInstance(instance('lead'));
    service.addInstance({ ...instance('scout'), parentId: 'lead', contextUsage: { used: 1, total: 2, percentage: 50, costEstimate: 0.4 } });

    service.removeInstance('scout');
    expect(service.getInstance('scout')).toBeUndefined();
    expect(service.finishedHelpers.list()).toEqual([{ id: 'scout', parentId: 'lead', contextUsage: { costEstimate: 0.4 } }]);

    service.removeInstance('lead');
    expect(service.finishedHelpers.list()).toEqual([]);
  });

  it('does not keep a helper that leaves after its lead has already left (LT-1199)', () => {
    const service = new InstanceStateService();
    service.addInstance(instance('lead'));
    service.addInstance({ ...instance('scout'), parentId: 'lead' });

    service.removeInstance('lead');
    service.removeInstance('scout');

    expect(service.finishedHelpers.list()).toEqual([]);
  });

  it('carries the dot across a restore that mints a new instance id', () => {
    // Restore/fork/crash-recovery all mint a fresh instance id for the same
    // thread. Keying by instance id stranded the marker in that case too.
    const first = new InstanceStateService();
    first.addInstance(instance('old-id', 'thread-shared'));
    first.updateInstance('old-id', { hasUnreadCompletion: true });

    const restarted = new InstanceStateService();
    restarted.addInstance(instance('new-id', 'thread-shared'));
    expect(restarted.getInstance('new-id')?.hasUnreadCompletion).toBe(true);
  });

  it('does not leak one thread marker onto another', () => {
    const first = new InstanceStateService();
    first.addInstance(instance('a', 'thread-a'));
    first.updateInstance('a', { hasUnreadCompletion: true });

    const restarted = new InstanceStateService();
    restarted.addInstance(instance('b', 'thread-b'));
    expect(restarted.getInstance('b')?.hasUnreadCompletion).toBe(false);
    expect(first.isThreadUnread('thread-a')).toBe(true);
  });

  it('clears the thread marker by thread id so history rows can drop the dot', () => {
    const first = new InstanceStateService();
    first.addInstance(instance('live', 'thread-shared'));
    first.updateInstance('live', { hasUnreadCompletion: true });

    first.clearThreadUnread('thread-shared');

    expect(first.isThreadUnread('thread-shared')).toBe(false);
  });
});

describe('InstanceStateService parent and child links', () => {
  beforeEach(() => localStorage.clear());

  const child = (id: string, parentId: string | null): Instance => ({ ...instance(id), parentId });

  it('adds a child created after its parent was loaded to the parent child list', () => {
    const service = new InstanceStateService();
    service.addInstance(instance('parent'));

    service.addInstance(child('child-1', 'parent'));
    service.addInstance(child('child-2', 'parent'));

    expect(service.getInstance('parent')?.childrenIds).toEqual(['child-1', 'child-2']);
  });

  it('does not list a child twice when its created event is replayed', () => {
    const service = new InstanceStateService();
    service.addInstance(instance('parent'));

    service.addInstance(child('child-1', 'parent'));
    service.addInstance(child('child-1', 'parent'));

    expect(service.getInstance('parent')?.childrenIds).toEqual(['child-1']);
  });

  it('leaves a parent that already lists the child unchanged', () => {
    const service = new InstanceStateService();
    service.addInstance({ ...instance('parent'), childrenIds: ['child-1'] });

    service.addInstance(child('child-1', 'parent'));

    expect(service.getInstance('parent')?.childrenIds).toEqual(['child-1']);
  });

  it('ignores a child whose parent is not loaded and keeps root sessions untouched', () => {
    const service = new InstanceStateService();
    service.addInstance(instance('other'));

    service.addInstance(child('orphan', 'missing-parent'));
    service.addInstance(instance('root'));

    expect(service.getInstance('other')?.childrenIds).toEqual([]);
    expect(service.getInstance('orphan')?.parentId).toBe('missing-parent');
  });

  it('only changes the named parent, not a sibling parent', () => {
    const service = new InstanceStateService();
    service.addInstance(instance('parent-a'));
    service.addInstance(instance('parent-b'));

    service.addInstance(child('child-a', 'parent-a'));

    expect(service.getInstance('parent-a')?.childrenIds).toEqual(['child-a']);
    expect(service.getInstance('parent-b')?.childrenIds).toEqual([]);
  });

  it('drops a removed child from its parent child list and keeps the others', () => {
    const service = new InstanceStateService();
    service.addInstance(instance('parent'));
    service.addInstance(child('child-1', 'parent'));
    service.addInstance(child('child-2', 'parent'));

    service.removeInstance('child-1');

    expect(service.getInstance('child-1')).toBeUndefined();
    expect(service.getInstance('parent')?.childrenIds).toEqual(['child-2']);
  });

  it('removes a child whose parent is already gone without error', () => {
    const service = new InstanceStateService();
    service.addInstance(instance('parent'));
    service.addInstance(child('child-1', 'parent'));
    service.removeInstance('parent');

    expect(() => service.removeInstance('child-1')).not.toThrow();
    expect(service.getInstance('child-1')).toBeUndefined();
  });
});
