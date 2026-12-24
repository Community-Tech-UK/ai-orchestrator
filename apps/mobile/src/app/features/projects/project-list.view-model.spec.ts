import { describe, expect, it } from 'vitest';
import type {
  MobileHistorySessionDto,
  MobileInstanceDto,
  MobileRecentDirDto,
} from '../../core/models';
import {
  buildProjectGroups,
  filterProjectGroups,
  flattenChronologicalSessions,
  initialExpandedProjectKeys,
  newSessionNavigation,
  projectComposeAriaLabel,
  projectSummary,
  projectParentLabel,
  projectSessionPreview,
  reconcileProjectGroupUpdate,
  releasePendingProjectGroups,
  sessionFamilies,
  sessionTargetRoute,
  toggleAllExpandedProjectKeys,
  toggleExpandedProjectKey,
} from './project-list.view-model';

const live: MobileInstanceDto[] = [
  {
    id: 'live-1',
    displayName: 'Polish Harness Mobile UX',
    status: 'busy',
    attentionLevel: 'working',
    provider: 'codex',
    model: 'gpt-5.6',
    workingDirectory: '/work/aio',
    projectName: 'aio',
    createdAt: 1,
    lastActivity: 20,
    pendingApprovalCount: 0,
    hasUnreadCompletion: false,
  },
];

const history: MobileHistorySessionDto[] = [
  {
    id: 'history-live-1',
    name: 'Polish Harness Mobile UX',
    provider: 'codex',
    model: 'gpt-5.6',
    workingDirectory: '/work/aio',
    projectName: 'aio',
    createdAt: 1,
    lastActiveAt: 20,
    archived: false,
    live: true,
    instanceId: 'live-1',
  },
  {
    id: 'history-2',
    name: 'Older session',
    provider: 'claude',
    model: null,
    workingDirectory: '/work/aio',
    projectName: 'aio',
    createdAt: 1,
    lastActiveAt: 10,
    archived: true,
    live: false,
  },
];

function mergeProjects(...args: Parameters<typeof buildProjectGroups>) {
  return buildProjectGroups(...args).map(group => group.project);
}

const noPins = new Set<string>();

const recent: MobileRecentDirDto[] = [
  {
    path: '/work/empty',
    displayName: 'empty',
    lastAccessed: 5,
    isPinned: false,
  },
];

describe('project list view model', () => {
  it('merges live and history sessions without double-counting live history', () => {
    const projects = mergeProjects(live, history, recent, noPins);

    expect(projects.map((project) => [project.name, project.sessionCount])).toEqual([
      ['aio', 2],
    ]);
  });

  it('builds one live and one history row with the live status presentation', () => {
    const groups = buildProjectGroups(live, history, recent, noPins);

    expect(groups[0].sessions.map((row) => row.id)).toEqual(['live-1', 'history-2']);
    expect(groups[0].sessions[0]).toMatchObject({
      title: 'Polish Harness Mobile UX',
      subtitle: 'Codex · gpt-5.6',
      statusLabel: 'Working',
      tone: 'working',
      live: true,
    });
  });

  it('filters session matches without losing project context', () => {
    const groups = buildProjectGroups(live, history, recent, noPins);

    expect(filterProjectGroups(groups, 'older')[0].sessions.map((row) => row.id)).toEqual([
      'history-2',
    ]);
    expect(filterProjectGroups(groups, 'aio')[0].sessions).toHaveLength(2);
    expect(filterProjectGroups(groups, 'missing')).toEqual([]);
  });

  it('shows only desktop-active live rows and removes projects without active sessions', () => {
    const groups = buildProjectGroups(
      [
        ...live,
        {
          ...live[0],
          id: 'idle-2',
          displayName: 'Waiting for the next prompt',
          status: 'idle',
          lastActivity: 15,
        },
        {
          ...live[0],
          id: 'hibernated-4',
          displayName: 'Hibernated session',
          status: 'hibernated',
          lastActivity: 12,
        },
        {
          ...live[0],
          id: 'failed-3',
          displayName: 'Failed terminal session',
          status: 'failed',
          workingDirectory: '/work/terminal',
          projectName: 'terminal',
          lastActivity: 30,
        },
      ],
      history,
      recent,
      noPins,
    );

    const active = filterProjectGroups(groups, '', 'active');

    expect(active.map((group) => group.project.name)).toEqual(['aio']);
    expect(active[0].sessions.map((row) => row.id)).toEqual(['live-1', 'idle-2', 'hibernated-4']);
  });

  it('applies text search without restoring rows removed by the active filter', () => {
    const groups = buildProjectGroups(live, history, recent, noPins);

    expect(filterProjectGroups(groups, 'older', 'active')).toEqual([]);
    expect(
      filterProjectGroups(groups, 'aio', 'active')[0].sessions.map((row) => row.id),
    ).toEqual(['live-1']);
  });

  it('routes live and history rows to their existing destinations', () => {
    const groups = buildProjectGroups(live, history, recent, noPins);

    expect(sessionTargetRoute('/work/aio', groups[0].sessions[0])).toEqual([
      '/projects',
      '/work/aio',
      'sessions',
      'live-1',
    ]);
    expect(sessionTargetRoute('/work/aio', groups[0].sessions[1])).toEqual([
      '/history',
      'history-2',
    ]);
    expect(newSessionNavigation('/work/aio')).toEqual({
      commands: ['/new-session'],
      queryParams: { dir: '/work/aio' },
    });
    expect(newSessionNavigation()).toEqual({ commands: ['/new-session'] });
  });

  it('prioritizes approval and loop tones over generic idle presentation', () => {
    const groups = buildProjectGroups(
      [
        { ...live[0], status: 'idle', isLooping: true },
        {
          ...live[0],
          id: 'approval',
          displayName: 'Needs approval',
          status: 'waiting_for_permission',
          pendingApprovalCount: 1,
          createdAt: 2,
        },
      ],
      [],
      [],
      noPins,
    );

    expect(groups[0].sessions.map((row) => [row.id, row.tone])).toEqual([
      ['approval', 'attention'],
      ['live-1', 'loop'],
    ]);
  });

  it('initially expands projects with sessions and toggles disclosure immutably', () => {
    const groups = buildProjectGroups(live, history, recent, noPins);
    const initial = initialExpandedProjectKeys(groups);
    const collapsed = toggleExpandedProjectKey(initial, '/work/aio');

    expect([...initial]).toEqual(['/work/aio']);
    expect([...collapsed]).toEqual([]);
    expect([...toggleExpandedProjectKey(collapsed, '/work/aio')]).toEqual(['/work/aio']);
  });

  it('holds live resorting during a press and releases the newest pending groups', () => {
    const original = buildProjectGroups(live, history, recent, noPins);
    const updated = buildProjectGroups([{ ...live[0], lastActivity: 100 }], history, recent, noPins);
    const held = reconcileProjectGroupUpdate(original, null, updated, true);

    expect(held.rendered).toBe(original);
    expect(held.pending).toBe(updated);
    expect(releasePendingProjectGroups(held.rendered, held.pending)).toBe(updated);
  });

  it('keeps every project and session in place while activity and status change', () => {
    const instance = (id: string, dir: string, createdAt: number, change: Partial<MobileInstanceDto> = {}): MobileInstanceDto =>
      ({ ...live[0], id, workingDirectory: dir, projectName: dir.split('/').at(-1)!, createdAt, ...change });
    const folder = (path: string, projectOrder: number, lastAccessed: number): MobileRecentDirDto =>
      ({ path, displayName: path.split('/').at(-1)!, lastAccessed, isPinned: false, projectOrder });
    const order = (instances: MobileInstanceDto[], folders: MobileRecentDirDto[]) => buildProjectGroups(instances, [], folders, noPins)
      .map((group) => [group.project.name, ...group.sessions.map((row) => row.id)]);
    const before = [
      instance('a1', '/work/zebra', 1), instance('a2', '/work/zebra', 2), instance('b1', '/work/apple', 3),
      instance('c1', '/work/Mango', 4), instance('d1', '/work/banana', 5), instance('none', '', 6),
    ];
    const after = [
      instance('none', '', 6, { lastActivity: 900 }), instance('b1', '/work/apple', 3, { lastActivity: 500, status: 'idle' }),
      instance('d1', '/work/banana', 5, { lastActivity: 700, pendingApprovalCount: 1 }), instance('a1', '/work/zebra', 1, { lastActivity: 800 }),
      instance('c1', '/work/Mango', 4, { lastActivity: 1 }), instance('a2', '/work/zebra', 2, { lastActivity: 2 }),
    ];
    // The desktop's order first, then by name, with sessions outside any folder last.
    const expected = [['zebra', 'a2', 'a1'], ['apple', 'b1'], ['banana', 'd1'], ['Mango', 'c1'], ['No workspace', 'none']];
    expect(order(before, [folder('/work/apple', 1, 9), folder('/work/zebra', 0, 1)])).toEqual(expected);
    expect(order(after, [folder('/work/zebra', 0, 50), folder('/work/apple', 1, 99)])).toEqual(expected);
    // A host too old to send positions: by name, whatever its folder list says.
    const byName = [['apple', 'b1'], ['banana', 'd1'], ['Mango', 'c1'], ['zebra', 'a2', 'a1'], ['No workspace', 'none']];
    expect(order(before, recent)).toEqual(byName);
    expect(order(after, recent)).toEqual(byName);
  });

  it('flattens sessions by activity and names project compose actions', () => {
    const groups = buildProjectGroups(live, history, recent, noPins);

    expect(flattenChronologicalSessions(groups).map((row) => row.id)).toEqual([
      'live-1',
      'history-2',
    ]);
    expect(projectComposeAriaLabel(groups[0].project)).toBe('New session in aio');
  });
});

describe('project attention and large-group previews', () => {
  it('rebuilds the canonical needs-attention count from instance attention levels', () => {
    const projects = mergeProjects(
      [
        { ...live[0], id: 'blocked', attentionLevel: 'blocked', status: 'waiting_for_input' },
        { ...live[0], id: 'failed', attentionLevel: 'failed', status: 'degraded' },
        { ...live[0], id: 'review', attentionLevel: 'review', status: 'idle' },
      ],
      [],
      [],
      noPins,
    );

    expect(projects[0].needsAttentionCount).toBe(2);
  });

  it('finds failed and approval work separately from the unchanged Active filter', () => {
    const groups = buildProjectGroups([
      live[0],
      { ...live[0], id: 'failed', status: 'failed' },
      { ...live[0], id: 'approval', pendingApprovalCount: 1, status: 'waiting_for_permission' },
      { ...live[0], id: 'hibernated', status: 'hibernated' },
    ], [], [], noPins);
    expect(filterProjectGroups(groups, '', 'attention')[0].sessions.map((row) => row.id)).toEqual(['failed', 'approval']);
    expect(filterProjectGroups(groups, '', 'active')[0].sessions.map((row) => row.id)).toEqual(['live-1', 'approval', 'hibernated']);
    expect(projectSummary(groups[0])).toBe('1 running · 1 needs you · 1 failed');
  });

  it('limits disclosure previews while searching every row and disambiguating duplicate folders', () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({ ...live[0], id: `row-${i}`, displayName: `Session ${i}`, status: 'idle' as const, createdAt: i }));
    const groups = buildProjectGroups([...rows, { ...live[0], id: 'other', workingDirectory: '/different/aio' }], [], [], noPins);
    const group = groups.find((value) => value.project.key === '/work/aio')!;
    expect(projectSessionPreview(group, '', false)).toHaveLength(5);
    expect(projectSessionPreview(group, '', true)).toHaveLength(12);
    const found = filterProjectGroups(groups, 'Session 0')[0];
    expect(projectSessionPreview(found, 'Session 0', false).map((row) => row.id)).toEqual(['row-0']);
    expect(projectParentLabel(group, groups)).toBe('work');
  });

  it('previews an older session that is running, needs a look or finished unseen beyond the first few', () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ ...live[0], id: `row-${i}`, status: 'idle' as const, createdAt: 10 - i }));
    const group = buildProjectGroups([
      ...rows.slice(0, 6), { ...rows[6], status: 'busy' }, { ...rows[7], status: 'waiting_for_input' }, rows[8], { ...rows[9], hasUnreadCompletion: true },
    ], [], [], noPins)[0];
    expect(projectSessionPreview(group, '', false).map((row) => row.id))
      .toEqual(['row-0', 'row-1', 'row-2', 'row-3', 'row-4', 'row-6', 'row-7', 'row-9']);
  });

  it('uses enough parent path to distinguish deeply nested duplicate folder names', () => {
    const groups = buildProjectGroups([
      { ...live[0], workingDirectory: '/one/shared/work/aio' },
      { ...live[0], id: 'other', workingDirectory: '/two/shared/work/aio' },
    ], [], [], noPins);
    expect(projectParentLabel(groups[0], groups)).toBe('one/shared/work');
    expect(projectParentLabel(groups[1], groups)).toBe('two/shared/work');
  });

  it('handles a 30-project and 200-session browse fixture without losing results', () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ ...live[0], id: `row-${i}`, displayName: `Fixture session ${i}`, workingDirectory: `/work/project-${i % 30}`, projectName: `project-${i % 30}`, lastActivity: i }));
    const started = performance.now();
    const groups = buildProjectGroups(rows, [], [], noPins);
    const found = filterProjectGroups(groups, 'Fixture session 199');
    const duration = performance.now() - started;
    expect(groups).toHaveLength(30);
    expect(groups.flatMap((group) => group.sessions)).toHaveLength(200);
    expect(found[0].sessions[0].id).toBe('row-199');
    console.warn(`30-project/200-session view model: ${duration.toFixed(2)}ms`);
  });
});


describe('canonical session words and colours on actual project rows', () => {
  it('keeps a live question distinct from the pending-permission counter', () => {
    const groups = buildProjectGroups([{ ...live[0], status: 'waiting_for_input', pendingApprovalCount: 1 }], [], [], noPins);
    expect(groups[0].sessions[0]).toMatchObject({ statusLabel: 'Needs your answer', tone: 'attention', color: '#f59e0b' });
  });

  it('marks a ready or sleeping session that asked a question, and finds it under Needs attention', () => {
    const waiting = { needsYou: true, label: 'Needs your answer', tone: 'attention', line: 'Asked you: Shall I push it?' };
    for (const status of ['idle', 'hibernated']) {
      const groups = buildProjectGroups([{ ...live[0], status, isLooping: false, pendingApprovalCount: 0, attentionLevel: 'idle', waiting }], [], [], noPins);
      expect(groups[0].sessions[0]).toMatchObject({
        statusLabel: 'Needs your answer', waitingLine: 'Asked you: Shall I push it?', tone: 'attention', color: '#f59e0b', needsAttention: true,
      });
      expect(filterProjectGroups(groups, '', 'attention')).toHaveLength(1);
      expect(projectSummary(groups[0])).toBe('1 needs you');
    }
  });

  it('lets an open approval speak for itself', () => {
    const waiting = { needsYou: true, label: 'Needs your answer', tone: 'attention', line: 'Asked you: Shall I push it?' };
    const row = buildProjectGroups([{ ...live[0], status: 'idle', pendingApprovalCount: 1, waiting }], [], [], noPins)[0].sessions[0];
    expect(row).toMatchObject({ statusLabel: 'Needs your OK', tone: 'attention' });
    expect(row.waitingLine).toBeUndefined();
  });

  it.each([
    ['Asleep', 'asleep', 'idle', false], ['Problem', 'warning', 'error', false], ['Working', 'background', 'working', true],
  ])('shows a session that waits without needing you: %s', (label, tone, rowTone, working) => {
    const waiting = { needsYou: false, label, tone, line: 'Why it waits' };
    const row = buildProjectGroups([{ ...live[0], status: 'idle', isLooping: false, pendingApprovalCount: 0, attentionLevel: 'idle', waiting }], [], [], noPins)[0].sessions[0];
    expect(row).toMatchObject({ statusLabel: label, waitingLine: 'Why it waits', tone: rowTone, working, needsAttention: false });
  });

  it('shows a lost sign-in as a problem without counting it as failed or needing you', () => {
    const waiting = { needsYou: false, label: 'Problem', tone: 'warning', line: 'Waiting for you to sign in to Codex' };
    const base = { ...live[0], isLooping: false, pendingApprovalCount: 0, attentionLevel: 'idle' as const };
    const signedOut = buildProjectGroups([{ ...base, status: 'idle', waiting }], [], [], noPins);
    expect(signedOut[0].sessions[0]).toMatchObject({ tone: 'error', statusLabel: 'Problem', waitingLine: 'Waiting for you to sign in to Codex' });
    expect(projectSummary(signedOut[0])).toBe('');
    expect(filterProjectGroups(signedOut, '', 'attention')).toEqual([]);

    const broken = buildProjectGroups([{ ...base, status: 'error' }], [], [], noPins);
    expect(projectSummary(broken[0])).toBe('1 failed');
    expect(filterProjectGroups(broken, '', 'attention')).toHaveLength(1);
  });

  it('keeps a session that is stopping out of the problems', () => {
    expect(buildProjectGroups([{ ...live[0], status: 'interrupt-escalating', isLooping: false, pendingApprovalCount: 0 }], [], [], noPins)[0].sessions[0].tone).not.toBe('error');
  });

  it('shows MiMo on identifiable models, hides backend aliases, and keeps a generic OpenCode session generic', () => {
    const groups = buildProjectGroups([
      { ...live[0], id: 'mimo', provider: 'opencode', model: 'aio-mimo-account-placeholder/mimo-v2.6-pro' },
      { ...live[0], id: 'zen', provider: 'opencode', model: 'opencode/big-pickle' },
    ], [], [], noPins);
    const rows = groups[0].sessions;
    expect(rows.find(row => row.id === 'mimo')?.subtitle).toBe('MiMo · mimo-v2.6-pro');
    expect(rows.find(row => row.id === 'zen')?.subtitle).toBe('OpenCode · opencode/big-pickle');
  });

  it.each([
    ['thinking_deeply', 'Thinking', '#4fa3a5'], ['respawning', 'Restarting', '#4fa3a5'],
    ['hibernated', 'Asleep', '#4b5563'], ['terminated', 'Stopped', '#6b7280'],
    ['interrupt-escalating', 'Stopping', '#ef4444'], ['degraded', 'Problem', '#f97316'],
  ])('renders %s truthfully', (status, label, color) => {
    const groups = buildProjectGroups([{ ...live[0], status }], [], [], noPins);
    expect(groups[0].sessions[0]).toMatchObject({ statusLabel: label, color });
  });
});

describe('projects the desktop rail keeps out', () => {
  const repo = '/work/aio';
  const queueFolder = `${repo}/.worktrees/queue/2026-10-20-oct2-phased-tokens-a4de58`;
  const pastSession = (id: string, workingDirectory: string, extra: Partial<MobileHistorySessionDto> = {}): MobileHistorySessionDto => ({
    ...history[1], id, workingDirectory, projectName: workingDirectory.split('/').at(-1)!, ...extra,
  });

  it('lists a live session in a worktree under its repository, not as a project of its own', () => {
    const groups = buildProjectGroups([
      { ...live[0], id: 'queue-worker', workingDirectory: queueFolder, projectName: '2026-10-20-oct2-phased-tokens-a4de58' },
    ], [pastSession('repo-past', repo)], [], noPins);

    expect(groups.map((group) => [group.project.key, group.project.name])).toEqual([[repo, 'aio']]);
    expect(groups[0].sessions.map((row) => row.id)).toEqual(['queue-worker', 'repo-past']);
    expect(groups[0].project.busyCount).toBe(1);
  });

  it('names a repository known only from its worktree sessions after the repository', () => {
    const groups = buildProjectGroups([
      { ...live[0], workingDirectory: queueFolder, projectName: '2026-10-20-oct2-phased-tokens-a4de58' },
    ], [], [], noPins);

    expect(groups[0].project).toEqual(expect.objectContaining({ key: repo, path: repo, name: 'aio' }));
  });

  it('leaves out past sessions the host marks hidden from projects', () => {
    const groups = buildProjectGroups([], [
      pastSession('helper', 'C:\\Users\\someone\\Documents\\Work', { hiddenFromProjects: true }),
      pastSession('finished-queue-run', queueFolder, { hiddenFromProjects: true }),
      pastSession('kept', repo),
    ], [], noPins);

    expect(groups.map((group) => group.project.key)).toEqual([repo]);
    expect(groups[0].sessions.map((row) => row.id)).toEqual(['kept']);
  });

  it('lists a project whose only sessions came from Claude Code transcripts only when it is pinned', () => {
    const imported = (id: string, workingDirectory: string) => pastSession(id, workingDirectory, { importedFromClaudeCode: true });
    const groups = buildProjectGroups([], [
      imported('terminal-only', '/tmp/scratch-test'),
      imported('mixed-imported', repo),
      pastSession('mixed-harness', repo),
      imported('host-pinned', '/work/host-pinned'),
      imported('phone-pinned', '/work/phone-pinned'),
    ], [
      { path: '/work/host-pinned', displayName: 'host-pinned', lastAccessed: 1, isPinned: true },
    ], new Set(['/work/phone-pinned']));

    expect(groups.map((group) => [group.project.key, group.sessions.length]).sort()).toEqual([
      [repo, 2],
      ['/work/host-pinned', 1],
      ['/work/phone-pinned', 1],
    ]);
  });

  it('lists a recent folder with no sessions only when it is pinned on the host or on this phone', () => {
    const pinnedLoop = `${repo}/.worktrees/loop-1`;
    const phonePinned = '/work/phone-pinned';
    const projects = mergeProjects([], [], [
      { path: queueFolder, displayName: 'queue item', lastAccessed: 4, isPinned: false },
      { path: pinnedLoop, displayName: 'loop-1', lastAccessed: 3, isPinned: true },
      { path: phonePinned, displayName: 'phone-pinned', lastAccessed: 2, isPinned: false },
      { path: '/tmp/old-test/repo', displayName: 'repo', lastAccessed: 1, isPinned: false },
    ], new Set([phonePinned]));

    expect(projects.map((project) => [project.key, project.name])).toEqual([
      [pinnedLoop, 'loop-1'],
      [phonePinned, 'phone-pinned'],
    ]);
  });
});

describe('collapse all and expand all', () => {
  it('collapses every listed project when any is open, leaving filtered-out ones alone', () => {
    expect([...toggleAllExpandedProjectKeys(new Set(['a', 'hidden']), ['a', 'b'])]).toEqual(['hidden']);
  });

  it('expands every listed project when none is open', () => {
    expect([...toggleAllExpandedProjectKeys(new Set(['hidden']), ['a', 'b'])].sort()).toEqual(['a', 'b', 'hidden']);
  });
});

describe('session families', () => {
  const parent = { ...live[0], id: 'p', displayName: 'Parent' };
  const child = { ...parent, id: 'c', parentId: 'p', displayName: 'Helper', workingDirectory: '/other', projectName: 'other',
    lastActivity: 42, status: 'waiting_for_input', pendingApprovalCount: 1 };
  const grandchild = { ...parent, id: 'g', parentId: 'c', displayName: 'Needle', lastActivity: 32 };
  const savedParent = { ...history[1], id: 'archive:p', originalInstanceId: 'p', historyThreadId: 'thread-p' };
  const savedChild = { ...history[1], id: 'archive:c', originalInstanceId: 'c', parentId: 'p' };

  it('counts a cross-folder helper once, keeps both folders and uses the helper route', () => {
    const groups = buildProjectGroups([child, grandchild, parent], [], [], noPins);
    expect(groups.map(g => [g.project.name, g.project.sessionCount, g.project.pendingApprovalCount])).toEqual([
      ['aio', 3, 1], ['other', 0, 0],
    ]);
    const helpers = groups[0].sessions[0].helpers;
    expect(helpers.map(row => [row.id, row.parentName, row.otherProject])).toEqual([
      ['c', 'Parent', 'other'], ['g', 'Helper', undefined],
    ]);
    expect(sessionTargetRoute(helpers[0].projectKey, helpers[0])).toEqual(['/projects', '/other', 'sessions', 'c']);
    expect(flattenChronologicalSessions(groups).map(r => r.id)).toEqual(['c', 'g', 'p']);
  });

  it('retains ancestors of a matching grandchild beyond the first five, but only time-sorts direct matches', () => {
    const others = Array.from({ length: 5 }, (_, i) => ({ ...parent, id: String(i), createdAt: 10 + i }));
    const groups = buildProjectGroups([...others, parent, child, grandchild], [], [], noPins);
    expect(projectSessionPreview(groups[0], '', false).at(-1)?.id).toBe('p');
    const filtered = filterProjectGroups(groups, 'needle');
    expect(filtered[0].sessions[0].helpers.map(row => row.id)).toEqual(['c', 'g']);
    expect(flattenChronologicalSessions(filtered).map(row => row.id)).toEqual(['g']);
    expect(flattenChronologicalSessions(filterProjectGroups(groups, '', 'attention')).map(row => row.id)).toEqual(['c']);
  });

  it('does not infer from a name, hidden history, missing id or ambiguous identity', () => {
    for (const records of [[], [history[1]], [{ ...savedParent, hiddenFromProjects: true }],
      [savedParent, { ...savedParent, id: 'archive:duplicate' }]]) {
      expect(sessionFamilies([child, { ...parent, id: 'other' }], records).find(r => r.id === 'c')).toBeDefined();
    }
    expect(sessionFamilies([child, parent], [])[0].helpers[0].id).toBe('c');
    expect(sessionFamilies([child], [])[0].parentName).toBeUndefined();
  });

  it('breaks cycles without dropping or repeating rows', () => {
    const roots = sessionFamilies([child, { ...parent, parentId: 'c' }, grandchild], []);
    expect(roots.flatMap(r => [r, ...r.helpers]).map(r => r.id).sort()).toEqual(['c', 'g', 'p']);
  });

  it('follows both close orders and resolves a resumed parent to a single live row', () => {
    expect(sessionFamilies([parent], [savedChild])[0].helpers[0].key).toBe('history:archive:c');
    expect(sessionFamilies([child], [savedParent])[0].helpers[0].key).toBe('live:c');
    const closed = sessionFamilies([], [savedChild, savedParent]);
    expect(closed).toHaveLength(1);
    expect(sessionTargetRoute('', closed[0].helpers[0])).toEqual(['/history', 'archive:c']);
    const restored = sessionFamilies([{ ...parent, id: 'restored', historyThreadId: 'thread-p' }], [savedParent, savedChild]);
    expect(restored.map(row => row.id)).toEqual(['restored']);
    expect(restored[0].helpers[0].parentKey).toBe('live:restored');
  });
});
