import type {
  MobileHistorySessionDto,
  MobileInstanceDto,
  MobileProjectDto,
  MobileRecentDirDto,
} from '../../core/models';
import {
  awaitsYou,
  displayStatusLabel,
  displayStatusColor,
  displayStatusTone,
  isActiveSessionStatus,
  isWorkingOrLooping,
  needsAttention,
  statusLabel,
} from '../../core/status';
import { providerDisplayName } from '../new-session/new-session.presentation';
import { isMiMoModel } from '../../../../../../src/shared/display-names';
import { NO_WORKSPACE_KEY, projectKeyFor } from '../../core/project-key';
import type { MobileSessionRowView } from '../../shared/mobile-session-row.component';

export type SessionStateFilter = 'all' | 'active' | 'attention';
export type OrganizeMode = 'project' | 'chronological';

export function projectsEmptyStateTitle(
  stateFilter: SessionStateFilter,
  query: string,
  mode: OrganizeMode = 'project',
): string {
  if (stateFilter === 'attention') return 'Nothing needs attention';
  if (stateFilter === 'active') return 'No active sessions';
  if (query.trim()) return 'No matching sessions';
  return mode === 'project' ? 'No projects yet' : 'No sessions yet';
}

export interface ProjectSessionRow extends MobileSessionRowView {
  active: boolean;
  key: string;
  projectKey: string;
  projectName: string;
  parentKey?: string;
  helpers: ProjectSessionRow[];
  contextOnly?: boolean;
  working: boolean;
  pending: number;
  needsAttention: boolean;
  /** The session itself broke. A lost sign-in shows as a problem too, but nothing failed. */
  failed: boolean;
}

export interface ProjectListGroup {
  project: MobileProjectDto;
  sessions: ProjectSessionRow[];
}

export interface NavigationTarget {
  commands: string[];
  queryParams?: { dir: string };
}

export interface ProjectGroupRenderState {
  rendered: ProjectListGroup[];
  pending: ProjectListGroup[] | null;
}

interface ProjectAccumulator {
  project: MobileProjectDto;
  /** Every session so far was imported from a Claude Code transcript. */
  onlyImported: boolean;
}

/**
 * The projects the list shows, built the way the desktop project rail builds
 * them: sessions in a `.worktrees/` checkout count toward their repository,
 * past sessions the host marks hidden from projects are left out, and a recent
 * folder with no sessions, or a project whose only sessions were imported from
 * Claude Code transcripts, is listed only when it is pinned, on the host or on
 * this phone (`phonePins`, project keys).
 *
 * The order is the desktop rail's, then by name for a project the host gives no
 * position. Activity never moves a project, so rows stay put while sessions run.
 */
function projectFolders(
  liveInstances: MobileInstanceDto[],
  history: MobileHistorySessionDto[],
  recentDirs: MobileRecentDirDto[],
  phonePins: ReadonlySet<string>,
): MobileProjectDto[] {
  const liveIds = new Set(liveInstances.map((instance) => instance.id));
  const byKey = new Map<string, ProjectAccumulator>();

  for (const instance of liveInstances) {
    const key = projectKeyFor(instance.workingDirectory);
    const entry = ensureProject(byKey, key, instance.workingDirectory, instance.projectName, instance.lastActivity);
    entry.onlyImported = false;
  }

  for (const session of projectHistory(history, liveIds)) {
    const key = projectKeyFor(session.workingDirectory);
    const entry = ensureProject(byKey, key, session.workingDirectory, session.projectName, session.lastActiveAt);
    if (session.importedFromClaudeCode !== true) entry.onlyImported = false;
  }

  const hostPins = new Set(recentDirs.filter((directory) => directory.isPinned).map((directory) => directory.path));
  const pinned = (key: string) => hostPins.has(key) || phonePins.has(key);
  for (const directory of recentDirs) {
    if (!pinned(directory.path)) continue;
    ensureProject(byKey, directory.path, directory.path, directory.displayName, directory.lastAccessed);
  }

  const projects = [...byKey.values()]
    .filter(({ project, onlyImported }) => !onlyImported || pinned(project.key))
    .map(entry => entry.project);

  const hostOrder = new Map(recentDirs.map((directory) => [directory.path, directory.projectOrder]));
  return projects.sort((left, right) => {
    if ((left.key === NO_WORKSPACE_KEY) !== (right.key === NO_WORKSPACE_KEY)) return left.key === NO_WORKSPACE_KEY ? 1 : -1;
    const leftOrder = hostOrder.get(left.key) ?? Number.MAX_SAFE_INTEGER;
    const rightOrder = hostOrder.get(right.key) ?? Number.MAX_SAFE_INTEGER;
    return leftOrder - rightOrder
      || left.name.localeCompare(right.name, undefined, { sensitivity: 'base' })
      || left.key.localeCompare(right.key);
  });
}

export function buildProjectGroups(
  liveInstances: MobileInstanceDto[],
  history: MobileHistorySessionDto[],
  recentDirs: MobileRecentDirDto[],
  phonePins: ReadonlySet<string>,
): ProjectListGroup[] {
  const groups = projectFolders(liveInstances, history, recentDirs, phonePins).map(project => ({
    project,
    sessions: new Array<ProjectSessionRow>(),
  }));
  const byProject = new Map(groups.map(group => [group.project.key, group]));
  const rows = sessionFamilies(liveInstances, history, new Set(byProject.keys()));
  for (const root of rows) {
    const group = byProject.get(root.projectKey)!;
    if (!group.sessions.length) group.project.lastActivity = 0;
    group.sessions.push(root);
    for (const row of [root, ...root.helpers]) {
      group.project.sessionCount++;
      group.project.lastActivity = Math.max(group.project.lastActivity, row.lastActivity);
      group.project.busyCount += Number(row.working);
      group.project.pendingApprovalCount += row.pending;
      group.project.needsAttentionCount += Number(row.needsAttention);
    }
  }
  return groups;
}

/** Resolve only identities present on this computer. Ambiguous references stay separate. */
export function sessionFamilies(live: MobileInstanceDto[], history: MobileHistorySessionDto[], folders?: ReadonlySet<string>) {
  const allowed = (item: { workingDirectory: string }) => !folders || folders.has(projectKeyFor(item.workingDirectory));
  const visible = live.filter(allowed).sort((a, b) => b.createdAt - a.createdAt);
  const saved = projectHistory(history, new Set(visible.map(row => row.id)))
    .filter(allowed).sort((a, b) => b.lastActiveAt - a.lastActiveAt);
  const rows = [...visible.map(liveSessionRow), ...saved.map(historySessionRow)];
  const byId = new Map<string, ProjectSessionRow | null>();
  const byThread = new Map<string, ProjectSessionRow | null>();
  const parents = new Map<ProjectSessionRow, string>();
  function register(map: typeof byId, id: string | undefined, row: ProjectSessionRow) {
    if (id) map.set(id, map.has(id) && map.get(id) !== row ? null : row);
  }
  visible.forEach((item, i) => {
    register(byId, item.id, rows[i]);
    register(byThread, item.historyThreadId, rows[i]);
    if (item.parentId) parents.set(rows[i], item.parentId);
  });
  const resumedCopies = new Set<ProjectSessionRow>();
  saved.forEach((item, i) => {
    const row = rows[visible.length + i];
    const resumed = item.historyThreadId && byThread.get(item.historyThreadId);
    register(byId, item.originalInstanceId, resumed || row);
    if (resumed) {
      resumedCopies.add(row);
      // A restored child can have a new live id and no live parent reference.
      if (item.parentId && !parents.has(resumed)) parents.set(resumed, item.parentId);
    } else if (item.parentId) parents.set(row, item.parentId);
  });
  const children = new Map<ProjectSessionRow, ProjectSessionRow[]>();
  const roots: ProjectSessionRow[] = [];
  const distinct = rows.filter(row => !resumedCopies.has(row));
  for (const row of distinct) {
    const parent = byId.get(parents.get(row) ?? '');
    if (!parent || parent === row) { roots.push(row); continue; }
    const siblings = children.get(parent) ?? [];
    siblings.push(row);
    children.set(parent, siblings);
  }
  const seen = new Set<ProjectSessionRow>();
  const result: ProjectSessionRow[] = [];
  // Visit real roots first. Break a malformed cycle at its first unvisited member.
  for (const root of [...roots, ...distinct]) {
    if (seen.has(root)) continue;
    result.push(root);
    const stack: { row: ProjectSessionRow; parent?: ProjectSessionRow }[] = [{ row: root }];
    while (stack.length) {
      const { row, parent } = stack.pop()!;
      if (seen.has(row)) continue;
      seen.add(row);
      if (parent) {
        row.parentName = parent.title;
        row.parentKey = parent.key;
        if (row.projectKey !== root.projectKey) row.otherProject = row.projectName;
        root.helpers.push(row);
      }
      const next = children.get(row) ?? [];
      for (let i = next.length - 1; i >= 0; i--) stack.push({ row: next[i], parent: row });
    }
  }
  return result;
}

export function filterProjectGroups(
  groups: ProjectListGroup[], query: string, stateFilter: SessionStateFilter = 'all',
): ProjectListGroup[] {
  const text = query.trim().toLocaleLowerCase();
  if (!text && stateFilter === 'all') return groups;
  const matches = (value: string) => value.toLocaleLowerCase().includes(text);
  const filtered: ProjectListGroup[] = [];
  for (const group of groups) {
    const whole = matches(group.project.name) || matches(group.project.path);
    const sessions: ProjectSessionRow[] = [];
    for (const root of group.sessions) {
      const keep = new Set<string>();
      const direct = new Set<string>();
      const rows = [root, ...root.helpers];
      for (let i = rows.length - 1; i >= 0; i--) {
        const row = rows[i];
        const state = stateFilter === 'all' || (stateFilter === 'active' ? row.active : requiresAction(row));
        if (state && (whole || [row.title, row.subtitle ?? '', row.statusLabel, row.projectName, row.projectKey].some(matches))) {
          direct.add(row.key);
          keep.add(row.key);
        }
        if (keep.has(row.key) && row.parentKey) keep.add(row.parentKey);
      }
      if (!keep.has(root.key)) continue;
      const helpers = root.helpers.filter(row => keep.has(row.key)).map(row => ({ ...row, contextOnly: !direct.has(row.key) }));
      sessions.push({ ...root, helpers, contextOnly: !direct.has(root.key) });
    }
    if (sessions.length || (whole && stateFilter === 'all')) filtered.push({ ...group, sessions });
  }
  return filtered;
}

export function requiresAction(row: ProjectSessionRow) {
  return row.tone === 'attention' || row.failed;
}

export function sessionTargetRoute(
  project: string,
  session: MobileSessionRowView,
): string[] {
  return session.live
    ? ['/projects', project, 'sessions', session.id]
    : ['/history', session.id];
}

export function newSessionNavigation(directory?: string): NavigationTarget {
  return directory
    ? { commands: ['/new-session'], queryParams: { dir: directory } }
    : { commands: ['/new-session'] };
}

export function initialExpandedProjectKeys(groups: ProjectListGroup[]): Set<string> {
  return new Set(groups.filter((group) => group.sessions.length > 0).map((group) => group.project.key));
}

export function toggleExpandedProjectKey(current: Set<string>, key: string): Set<string> {
  const next = new Set(current);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

export function anyExpandedProjectKey(expanded: ReadonlySet<string>, keys: readonly string[]): boolean {
  return keys.some((key) => expanded.has(key));
}

/**
 * Collapse all when any of `keys` is open, otherwise expand them all. Keys not
 * listed (projects hidden by a filter) keep their state.
 */
export function toggleAllExpandedProjectKeys(expanded: ReadonlySet<string>, keys: readonly string[]): Set<string> {
  const next = new Set(expanded);
  const collapse = anyExpandedProjectKey(expanded, keys);
  for (const key of keys) {
    if (collapse) next.delete(key);
    else next.add(key);
  }
  return next;
}

export function reconcileProjectGroupUpdate(
  rendered: ProjectListGroup[],
  pending: ProjectListGroup[] | null,
  incoming: ProjectListGroup[],
  interactionLocked: boolean,
): ProjectGroupRenderState {
  return interactionLocked
    ? { rendered, pending: incoming }
    : { rendered: incoming, pending: null };
}

export function releasePendingProjectGroups(
  rendered: ProjectListGroup[],
  pending: ProjectListGroup[] | null,
): ProjectListGroup[] {
  return pending ?? rendered;
}

export function flattenChronologicalSessions(groups: ProjectListGroup[]): ProjectSessionRow[] {
  return groups
    .flatMap(group => group.sessions.flatMap(root => [root, ...root.helpers]))
    .filter(row => !row.contextOnly)
    .sort((left, right) => right.lastActivity - left.lastActivity);
}

export function projectComposeAriaLabel(project: MobileProjectDto): string {
  return `New session in ${project.name}`;
}

/** Past sessions the Projects list shows: not hidden by the host, and not the history row of a live session. */
function projectHistory(history: MobileHistorySessionDto[], liveIds: Set<string>): MobileHistorySessionDto[] {
  return history.filter((session) => session.hiddenFromProjects !== true
    && !(session.live && session.instanceId && liveIds.has(session.instanceId)));
}

/** `folderName` names the session's own folder, so it only fits when that folder is the project. */
function ensureProject(
  projects: Map<string, ProjectAccumulator>,
  key: string,
  folder: string,
  folderName: string,
  lastActivity: number,
): ProjectAccumulator {
  const existing = projects.get(key);
  if (existing) return existing;

  const path = key === NO_WORKSPACE_KEY ? '' : key;
  const project = {
    key,
    path,
    name: (folder === path ? folderName : '') || projectName(path),
    sessionCount: 0,
    busyCount: 0,
    pendingApprovalCount: 0,
    needsAttentionCount: 0,
    lastActivity,
  };
  const created = { project, onlyImported: true };
  projects.set(key, created);
  return created;
}

function liveSessionRow(instance: MobileInstanceDto): ProjectSessionRow {
  const approvalOnly = instance.pendingApprovalCount > 0 && !needsAttention(instance.status);
  return {
    id: instance.id, key: 'live:' + instance.id, helpers: [],
    projectKey: projectKeyFor(instance.workingDirectory), projectName: instance.projectName,
    working: isWorkingOrLooping(instance) || inBackground(instance), pending: instance.pendingApprovalCount,
    needsAttention: instance.attentionLevel === 'blocked' || instance.attentionLevel === 'failed' || awaitsYou(instance),
    title: instance.displayName,
    subtitle: sessionSubtitle(instance.provider, instance.model),
    statusLabel: approvalOnly ? statusLabel('waiting_for_permission') : displayStatusLabel(instance),
    waitingLine: approvalOnly || needsAttention(instance.status) ? undefined : instance.waiting?.line,
    color: displayStatusColor(approvalOnly ? { status: 'waiting_for_permission' } : instance),
    tone: sessionTone(instance),
    failed: hasFailed(instance) && sessionTone(instance) === 'error',
    unread: instance.hasUnreadCompletion,
    live: true,
    lastActivity: instance.lastActivity,
    active: isActiveSessionStatus(instance.status),
  };
}

function historySessionRow(session: MobileHistorySessionDto): ProjectSessionRow {
  return {
    id: session.id, key: 'history:' + session.id, helpers: [],
    projectKey: projectKeyFor(session.workingDirectory), projectName: session.projectName,
    working: false, pending: 0, needsAttention: false,
    title: session.name,
    subtitle: sessionSubtitle(session.provider ?? 'session', session.model ?? undefined),
    statusLabel: session.archived ? 'archived' : 'past',
    tone: 'history',
    failed: false,
    unread: false,
    live: false,
    lastActivity: session.lastActiveAt,
    active: false,
  };
}

function sessionTone(instance: MobileInstanceDto): MobileSessionRowView['tone'] {
  if (instance.pendingApprovalCount > 0 || awaitsYou(instance)) return 'attention';
  if (hasFailed(instance) || displayStatusTone(instance) === 'warning') return 'error';
  if (instance.isLooping === true) return 'loop';
  if (isWorkingOrLooping(instance) || inBackground(instance)) return 'working';
  return 'idle';
}

function hasFailed(instance: MobileInstanceDto): boolean {
  return ['error', 'failed', 'degraded'].includes(instance.status);
}

/** Between turns while the agent's own background work is still running; the desktop draws the same ring. */
function inBackground(instance: MobileInstanceDto): boolean {
  return displayStatusTone(instance) === 'background';
}

function sessionSubtitle(provider: string, model?: string): string {
  const label = providerDisplayName(provider, model);
  const modelLabel = isMiMoModel(model) ? model?.split('/').at(-1) : model;
  return modelLabel ? `${label} · ${modelLabel}` : label;
}

function projectName(path: string): string {
  if (!path) return 'No workspace';
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

export const PROJECT_SESSION_PREVIEW = 5;

/** The first few sessions, plus any later live one that is running, needs a look or finished unseen. */
export function projectSessionPreview(group: ProjectListGroup, query: string, showAll: boolean): ProjectSessionRow[] {
  return query.trim() || showAll ? group.sessions
    : group.sessions.filter((row, index) => index < PROJECT_SESSION_PREVIEW || [row, ...row.helpers].some(item => item.live && (item.tone !== 'idle' || item.unread)));
}

export function projectSummary(group: ProjectListGroup): string {
  const members = group.sessions.flatMap(row => [row, ...row.helpers]);
  const running = members.filter(row => row.working).length;
  const attention = members.filter((row) => row.tone === 'attention').length;
  const failed = members.filter((row) => row.failed).length;
  return [running ? `${running} running` : '', attention ? `${attention} needs you` : '', failed ? `${failed} failed` : ''].filter(Boolean).join(' · ');
}

export function projectParentLabel(group: ProjectListGroup, groups: ProjectListGroup[]): string {
  const siblings = groups.filter((item) => item.project.name === group.project.name);
  if (siblings.length < 2) return '';
  const parentParts = (item: ProjectListGroup) => item.project.path.split(/[\\/]/).filter(Boolean).slice(0, -1);
  const parts = parentParts(group);
  for (let count = 1; count <= parts.length; count++) {
    const label = parts.slice(-count).join('/');
    if (siblings.every((item) => item.project.key === group.project.key || parentParts(item).slice(-count).join('/') !== label)) return label;
  }
  return parts.join('/') || group.project.path;
}

export function orderPinnedGroups(groups: ProjectListGroup[], pinnedKeys: readonly string[]): ProjectListGroup[] {
  const pinned = new Set(pinnedKeys);
  return [
    ...groups.filter((group) => pinned.has(group.project.key)),
    ...groups.filter((group) => !pinned.has(group.project.key)),
  ];
}
