import { describe, expect, it } from 'vitest';

import { glossaryLabel, glossaryPlain } from '../../../../shared/glossary/glossary';

import {
  CONTROL_SURFACES,
  getControlSurface,
  listControlNavGroups,
  listDashboardNavGroups,
  listSettingsExternalLinks,
} from './control-surface.registry';
import type {
  ControlSurfaceGroup,
  ControlSurfaceKind,
  ControlSurfaceLayout,
} from './control-surface.types';

const EXPECTED_PATHS = [
  '/settings',
  '/chat-search',
  '/automations',
  '/campaigns',
  '/plan-queue',
  '/workflows',
  '/hooks',
  '/skills',
  '/reviews',
  '/doc-review',
  '/specialists',
  '/worktrees',
  '/supervision',
  '/rlm',
  '/memory',
  '/memory-review',
  '/memory/stats',
  '/debate',
  '/verification',
  '/verification/settings',
  '/lsp',
  '/mcp',
  '/browser',
  '/files',
  '/vcs',
  '/tasks',
  '/plan',
  '/stats',
  '/cost',
  '/snapshots',
  '/replay',
  '/remote-access',
  '/search',
  '/security',
  '/logs',
  '/observations',
  '/knowledge',
  '/plugins',
  '/models',
  '/remote-config',
  '/multi-edit',
  '/editor',
  '/archive',
  '/semantic-search',
  '/channels',
  '/remote-nodes',
  '/worker-mode',
  '/ask-council',
  '/work',
  '/compare/split',
  '/local-ai',
] as const;

const VALID_GROUPS: readonly ControlSurfaceGroup[] = [
  'settings',
  'automation',
  'agents',
  'knowledge',
  'code',
  'monitoring',
  'integrations',
  'storage',
];

const VALID_KINDS: readonly ControlSurfaceKind[] = [
  'setting',
  'tool',
  'view',
  'diagnostic',
  'integration',
  'workflow',
];

const VALID_LAYOUTS: readonly ControlSurfaceLayout[] = ['standard', 'wide', 'fullBleed'];

describe('control surface registry', () => {
  // Find Session is unfinished; Campaigns and Workflows are unused (December plan 08). All three keep their address.
  it('hides unfinished and unused pages while preserving their route metadata', () => {
    for (const id of ['chat-search', 'campaigns', 'workflows']) {
      expect(CONTROL_SURFACES.find((item) => item.id === id)?.path).toBe(`/${id}`);
      expect(listControlNavGroups().flatMap((group) => group.items).some((item) => item.id === id)).toBe(false);
      expect(listDashboardNavGroups().flatMap((group) => group.items).some((item) => item.id === id)).toBe(false);
    }
  });
  it('marks the hidden pages hidden, yet they still resolve by id and path', () => {
    for (const id of ['chat-search', 'campaigns', 'workflows'] as const) {
      const item = getControlSurface(id);
      expect(item.path).toBe(`/${id}`);
      expect(item.showInControlNav).toBe(false);
      expect(item.showInDashboardNav).toBe(false);
    }
  });

  it('lists every other surface in the Control Center nav', () => {
    const listed = listControlNavGroups(true).flatMap((group) => group.items.map((item) => item.id));

    expect(listed).toHaveLength(CONTROL_SURFACES.length - 3);
  });

  it('has unique ids and paths', () => {
    const surfaces = CONTROL_SURFACES;

    expect(new Set(surfaces.map((surface) => surface.id)).size).toBe(surfaces.length);
    expect(new Set(surfaces.map((surface) => surface.path)).size).toBe(surfaces.length);
  });

  it('contains every in-scope route path', () => {
    const paths = CONTROL_SURFACES.map((surface) => surface.path).sort();

    expect(paths).toEqual([...EXPECTED_PATHS].sort());
  });

  it('takes the name and the one-line description of three pages from the word list', () => {
    const pages = [
      ['ask-council', 'ask-several-models', 'Ask several models'],
      ['rlm', 'learning-database', 'Learning database'],
      ['mcp', 'connectors', 'Connectors'],
    ] as const;
    for (const [id, term, label] of pages) {
      const item = getControlSurface(id);
      expect(item.label).toBe(label);
      expect(item.label).toBe(glossaryLabel(term));
      expect(item.title).toBe(glossaryLabel(term));
      expect(item.subtitle).toBe(glossaryPlain(term));
    }
    expect(getControlSurface('rlm').subtitle).toContain('Recursive Language Model');
  });

  it('registers the Workboard as a full-bleed automation view visible in navigation', () => {
    const workboard = CONTROL_SURFACES.find((surface) => surface.id === 'workboard');
    expect(workboard).toBeDefined();
    expect(workboard?.path).toBe('/work');
    expect(workboard?.label).toBe('Work');
    expect(workboard?.title).toBe('Work');
    expect(workboard?.group).toBe('automation');
    expect(workboard?.kind).toBe('view');
    expect(workboard?.layout).toBe('fullBleed');
    expect(workboard?.showInDashboardNav).toBe(true);
    expect(workboard?.showInControlNav).toBe(true);
  });

  it('no longer registers the retired Fleet surface', () => {
    expect(CONTROL_SURFACES.some((surface) => surface.id === ('fleet' as string))).toBe(false);
    expect(CONTROL_SURFACES.some((surface) => surface.path === '/fleet')).toBe(false);
  });

  it('registers Local models as a dashboard-visible Monitoring diagnostic, under that one name', () => {
    const localAi = CONTROL_SURFACES.find((surface) => surface.id === 'local-ai');

    expect(localAi).toMatchObject({
      path: '/local-ai',
      label: 'Local models',
      title: 'Local models',
      group: 'monitoring',
      kind: 'diagnostic',
      layout: 'wide',
      showInDashboardNav: true,
      showInControlNav: true,
    });
    expect(localAi?.icon).toContain('<path');
  });

  it('has valid metadata for every surface', () => {
    for (const surface of CONTROL_SURFACES) {
      expect(surface.path.startsWith('/')).toBe(true);
      expect(surface.label.trim()).not.toBe('');
      expect(surface.title.trim()).not.toBe('');
      expect(surface.icon.trim()).not.toBe('');
      expect(VALID_GROUPS).toContain(surface.group);
      expect(VALID_KINDS).toContain(surface.kind);
      expect(VALID_LAYOUTS).toContain(surface.layout);
      expect(['everyday', 'more']).toContain(surface.tier);
    }
  });

  it('keeps dashboard and settings links inside the Control Center nav', () => {
    const controlIds = new Set(
      listControlNavGroups().flatMap((group) => group.items.map((item) => item.id)),
    );
    const dashboardIds = listDashboardNavGroups().flatMap((group) =>
      group.items.map((item) => item.id),
    );
    const settingsExternalIds = listSettingsExternalLinks().map((item) => item.id);

    for (const id of [...dashboardIds, ...settingsExternalIds]) {
      expect(controlIds.has(id)).toBe(true);
    }
  });
});
