import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import type { SqliteDriver } from '../db/sqlite-driver';
import { CampaignStore } from './campaign-store';
import type { CampaignSpec } from './campaign.types';
import { runLoopMigrations } from './loop-schema';

describe('CampaignStore specs saved with the removed Gemini CLI', () => {
  it('reads a node that has yet to start as Antigravity', () => {
    const db = new Database(':memory:') as unknown as SqliteDriver;
    runLoopMigrations(db);
    const store = new CampaignStore(db);
    const spec: CampaignSpec = {
      id: 'campaign-old', title: 'Old campaign', createdAt: 1,
      nodes: [{ id: 'a', dependsOn: [], loopConfig: { initialPrompt: 'Go', workspaceCwd: '/tmp', provider: 'gemini' as never } }],
      edges: [], policy: { onNodeNeedsReview: 'continue', maxParallel: 1 },
    };
    store.upsertCampaign({ id: spec.id, spec, status: 'paused', startedAt: 1 });

    expect(store.getCampaign(spec.id)?.spec.nodes[0]?.loopConfig.provider).toBe('antigravity');
    db.close();
  });
});
