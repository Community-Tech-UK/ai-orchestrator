import { glossaryLabel, glossaryPlain, type GlossaryTermId } from '../../../../shared/glossary/glossary';
import { OTHER_COMPUTERS_TITLE, SINCE_LAST_LOOKED_PAGE_NAME, WORK_PAGE_NAME } from '../../../../shared/display-names';
import { EVERYDAY_SURFACE_IDS } from './control-surface-tiers';
import { controlSurfaceIcon } from './control-surface-icons';
import type {
  ControlSurfaceId,
  ControlSurfaceItem,
  ControlSurfaceKind,
  ControlSurfaceLayout,
} from './control-surface.types';

interface SurfaceDefinition {
  readonly id: ControlSurfaceId;
  readonly path: string;
  readonly title?: string;
  readonly kind: ControlSurfaceKind;
  readonly layout?: ControlSurfaceLayout;
  readonly dashboard?: boolean;
  readonly hidden?: boolean;
  readonly settings?: boolean;
  readonly backRoute?: string;
}

/** A page is named either by a word list entry (`term`) or by its own label and subtitle, never both. */
type SurfaceNaming =
  | { readonly term: GlossaryTermId; readonly label?: never; readonly subtitle?: never }
  | { readonly term?: never; readonly label: string; readonly subtitle: string };

function surface(definition: SurfaceDefinition & SurfaceNaming): ControlSurfaceItem {
  const label = definition.term ? glossaryLabel(definition.term) : definition.label;
  return {
    id: definition.id,
    tier: EVERYDAY_SURFACE_IDS.has(definition.id) ? 'everyday' : 'more',
    path: definition.path,
    label,
    title: definition.title ?? label,
    subtitle: definition.term ? glossaryPlain(definition.term) : definition.subtitle,
    icon: controlSurfaceIcon(definition.id),
    kind: definition.kind,
    layout: definition.layout ?? 'standard',
    showInDashboardNav: !definition.hidden && (definition.dashboard ?? false),
    showInControlNav: !definition.hidden,
    showInSettingsNav: definition.settings ?? false,
    backRoute: definition.backRoute,
  };
}

export const CONTROL_SURFACES: readonly ControlSurfaceItem[] = [
  surface({ id: 'settings', path: '/settings', label: 'Settings', subtitle: 'Configure app behavior, providers, and diagnostics.', kind: 'setting' }),
  surface({ id: 'chat-search', hidden: true, path: '/chat-search', label: 'Find Session', subtitle: 'Find prior conversations and reusable context.', kind: 'tool' }),
  surface({ id: 'automations', path: '/automations', label: 'Automations', subtitle: 'Schedule and monitor recurring agent work.', kind: 'workflow', dashboard: true }),
  surface({ id: 'campaigns', hidden: true, path: '/campaigns', label: 'Campaigns', subtitle: 'Coordinate multi-loop campaign runs.', kind: 'workflow', layout: 'wide', dashboard: true }),
  surface({ id: 'plan-queue', path: '/plan-queue', label: 'Plan Queue', subtitle: 'Work through plans, live checks and Linear tickets, each checked before it is merged.', kind: 'workflow', layout: 'wide', dashboard: true }),
  surface({ id: 'workflows', hidden: true, path: '/workflows', label: 'Workflows', subtitle: 'Compose reusable automation flows.', kind: 'workflow', dashboard: true }),
  surface({ id: 'hooks', path: '/hooks', label: 'Hooks', subtitle: 'Run commands on agent lifecycle events.', kind: 'workflow', dashboard: true, settings: true }),
  surface({ id: 'skills', path: '/skills', label: 'Skills', subtitle: 'Browse available agent skills.', kind: 'tool', dashboard: true }),
  surface({ id: 'reviews', path: '/reviews', label: 'Code Reviews', subtitle: 'Inspect review output and follow-up work.', kind: 'workflow', dashboard: true }),
  surface({ id: 'doc-review', path: '/doc-review', label: 'Doc Reviews', subtitle: 'Approve plans, specs, and reports agents send for review.', kind: 'workflow', dashboard: true }),
  surface({ id: 'specialists', path: '/specialists', label: 'Agent Roles', subtitle: 'Choose specialist personas and responsibilities.', kind: 'tool', dashboard: true }),
  surface({ id: 'worktrees', path: '/worktrees', label: 'Worktrees', subtitle: 'Manage git worktrees for parallel agent work.', kind: 'tool', dashboard: true, settings: true }),
  surface({ id: 'supervision', path: '/supervision', label: 'Supervisor', subtitle: 'Observe active agent trees and state.', kind: 'diagnostic', layout: 'wide', dashboard: true }),
  surface({ id: 'rlm', path: '/rlm', term: 'learning-database', kind: 'view', dashboard: true }),
  surface({ id: 'memory', path: '/memory', label: 'Memory Browser', subtitle: 'Browse remembered project and session context.', kind: 'view', dashboard: true }),
  surface({ id: 'memory-stats', path: '/memory/stats', label: 'Memory Stats', subtitle: 'Inspect memory usage and storage health.', kind: 'diagnostic' }),
  surface({ id: 'debate', path: '/debate', label: 'Debate Arena', subtitle: 'Run and inspect multi-agent debates.', kind: 'workflow', dashboard: true }),
  surface({ id: 'verification', path: '/verification', label: 'Verification', subtitle: 'Run cross-model verification workflows.', kind: 'workflow', layout: 'wide', dashboard: true }),
  surface({ id: 'verification-settings', path: '/verification/settings', label: 'Verification Settings', subtitle: 'Configure verification CLI behavior.', kind: 'setting' }),
  surface({ id: 'lsp', path: '/lsp', label: 'Language Server', subtitle: 'Inspect language-server integration state.', kind: 'tool', dashboard: true }),
  surface({ id: 'mcp', path: '/mcp', term: 'connectors', kind: 'integration', dashboard: true, settings: true }),
  surface({ id: 'browser', path: '/browser', label: 'Browser Gateway', subtitle: 'Control managed browser automation.', kind: 'tool', layout: 'wide', dashboard: true }),
  surface({ id: 'files', path: '/files', label: 'Files', subtitle: 'Move files between this computer and your other computers.', kind: 'tool', layout: 'wide', dashboard: true }),
  surface({ id: 'vcs', path: '/vcs', label: 'Git', subtitle: 'Review source-control state and changes.', kind: 'tool', dashboard: true }),
  surface({ id: 'tasks', path: '/tasks', label: 'Background Jobs', subtitle: 'Monitor local background repo jobs.', kind: 'diagnostic', dashboard: true }),
  surface({ id: 'plan', path: '/plan', label: 'Plan Mode', subtitle: 'Draft and review structured implementation plans.', kind: 'tool', dashboard: true }),
  surface({ id: 'stats', path: '/stats', label: 'Statistics', subtitle: 'Inspect app metrics and throughput.', kind: 'diagnostic', dashboard: true }),
  surface({ id: 'cost', path: '/cost', label: 'Costs & Usage', subtitle: 'Track provider spend and usage.', kind: 'diagnostic', dashboard: true }),
  surface({ id: 'local-ai', path: '/local-ai', label: 'Local models', title: 'Local models', subtitle: 'Check that your local models work, control what they are used for, and get them running again.', kind: 'diagnostic', layout: 'wide', dashboard: true }),
  surface({ id: 'snapshots', path: '/snapshots', label: 'Snapshots', subtitle: 'Capture and restore workspace checkpoints.', kind: 'tool', dashboard: true, settings: true }),
  surface({ id: 'replay', path: '/replay', label: 'Replay', subtitle: 'Replay sessions and observation streams.', kind: 'view', layout: 'wide', dashboard: true }),
  surface({ id: 'remote-access', path: '/remote-access', label: 'Remote Access', subtitle: 'Control remote access and pairing surfaces.', kind: 'integration', dashboard: true }),
  surface({ id: 'search', path: '/search', label: 'Search Code', subtitle: 'Search indexed codebase content.', kind: 'tool', dashboard: true }),
  surface({ id: 'security', path: '/security', label: 'Security', subtitle: 'Review security and audit findings.', kind: 'diagnostic', dashboard: true }),
  surface({ id: 'logs', path: '/logs', label: 'Logs', subtitle: 'Inspect app logs and debug output.', kind: 'diagnostic', dashboard: true }),
  surface({ id: 'observations', path: '/observations', label: 'Observations', subtitle: 'Review observations and reflections.', kind: 'diagnostic', dashboard: true }),
  surface({ id: 'knowledge', path: '/knowledge', label: 'Knowledge Graph', subtitle: 'Explore structured project knowledge.', kind: 'view', layout: 'wide', dashboard: true }),
  surface({ id: 'memory-review', path: '/memory-review', label: 'Memory review', subtitle: 'Approve, edit, or reject lessons the agent captured on its own.', kind: 'workflow', dashboard: true }),
  surface({ id: 'plugins', path: '/plugins', label: 'Plugins', subtitle: 'Manage runtime plugin integrations.', kind: 'integration', dashboard: true }),
  surface({ id: 'models', path: '/models', label: 'Models', subtitle: 'Choose provider models and overrides.', kind: 'setting', dashboard: true, settings: true }),
  surface({ id: 'remote-config', path: '/remote-config', label: 'Remote Config', subtitle: 'Sync settings from remote configuration sources.', kind: 'integration', dashboard: true, settings: true }),
  surface({ id: 'multi-edit', path: '/multi-edit', label: 'Multi-File Edit', subtitle: 'Review and apply coordinated edits.', kind: 'tool', layout: 'wide', dashboard: true }),
  surface({ id: 'editor', path: '/editor', label: 'Editor Integration', subtitle: 'Connect an editor to your workspace.', kind: 'tool', layout: 'fullBleed', dashboard: true }),
  surface({ id: 'archive', path: '/archive', label: 'Archive', subtitle: 'Browse, tag and delete archived sessions.', kind: 'view', dashboard: true, settings: true }),
  surface({ id: 'semantic-search', path: '/semantic-search', label: 'Semantic Search', subtitle: 'Search code and memory semantically.', kind: 'tool', dashboard: true }),
  surface({ id: 'channels', path: '/channels', label: 'Discord & WhatsApp', title: 'Discord & WhatsApp', subtitle: 'Connect external messaging channels.', kind: 'integration', dashboard: true }),
  surface({ id: 'remote-nodes', path: '/remote-nodes', label: OTHER_COMPUTERS_TITLE, subtitle: 'Pair and monitor your other computers.', kind: 'integration', dashboard: true }),
  surface({ id: 'worker-mode', path: '/worker-mode', label: 'Help another Harness', subtitle: 'Let another Harness use this computer for work, while you keep using it here.', kind: 'integration', dashboard: true }),
  surface({ id: 'ask-council', path: '/ask-council', term: 'ask-several-models', kind: 'workflow', layout: 'wide' }),
  surface({ id: 'workboard', path: '/work', label: WORK_PAGE_NAME, subtitle: 'See what needs you across sessions, loops, automations, and jobs.', kind: 'view', layout: 'fullBleed', dashboard: true }),
  surface({ id: 'since-last-looked', path: '/since-last-looked', label: SINCE_LAST_LOOKED_PAGE_NAME, subtitle: 'What finished and what needs you since you were last here.', kind: 'view', dashboard: true }),
  surface({ id: 'compare-split', path: '/compare/split', label: 'Split Compare', subtitle: 'Compare two sessions side by side.', kind: 'tool', layout: 'fullBleed' }),
];

const CONTROL_SURFACE_BY_ID = new Map<ControlSurfaceId, ControlSurfaceItem>(
  CONTROL_SURFACES.map((item) => [item.id, item]),
);

export function tryGetControlSurface(id: string): ControlSurfaceItem | undefined {
  return CONTROL_SURFACE_BY_ID.get(id as ControlSurfaceId);
}

export function getControlSurface(id: ControlSurfaceId): ControlSurfaceItem {
  const item = CONTROL_SURFACE_BY_ID.get(id);
  if (!item) {
    throw new Error(`Unknown control surface: ${id}`);
  }
  return item;
}

/** The pages shown in the menu and its search; Observations only when its memory is switched on. */
export function listControlNavItems(observationMemoryEnabled = false): readonly ControlSurfaceItem[] {
  return CONTROL_SURFACES.filter((item) => item.showInControlNav && (item.id !== 'observations' || observationMemoryEnabled));
}
