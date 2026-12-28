import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import type { SqliteDriver } from '../db/sqlite-driver';
import { runLoopMigrations, runLoopMigrationsUpTo } from '../orchestration/loop-schema';
import { PlanQueueStore } from './plan-queue-store';
import { SetAsideWorld } from './plan-queue-set-aside.test-helpers';

describe('what a press covered', () => {
  it('is added to an older database without touching its jobs or inventing a press', () => {
    const db = new Database(':memory:') as unknown as SqliteDriver;
    runLoopMigrationsUpTo(db, 70);
    db.exec(`INSERT INTO plan_queue_runs (id, parent_instance_id, kind, workspace_cwd, status, config_json, started_at, updated_at, tokens)
      VALUES ('old-run', 'parent', 'plans', '/old', 'completed', '{}', 1, 1, 0);
      INSERT INTO plan_queue_items (id, run_id, document_path, state, created_at, updated_at, tokens) VALUES ('old-job', 'old-run', '/old/a_plan.md', 'parked', 1, 1, 0);`);
    const before = db.prepare('SELECT * FROM plan_queue_items').all();
    runLoopMigrations(db);
    const store = new PlanQueueStore(db);
    expect(db.prepare('SELECT * FROM plan_queue_items').all()).toEqual(before);
    expect(store.setAside.listLatest()).toEqual([]);
    const world = new SetAsideWorld(db);
    expect(world.followUp.begin(['/old'], 5)).toMatchObject([{ folder: '/old', jobs: 1, added: 1, fresh: true, error: null }]);
    db.close();
  });

  it('is read back whole by a new store over the same database, and the migration runs only once', () => {
    const first = new SetAsideWorld();
    first.job('a', first.run('run', '/p')); first.job('b', 'run');
    first.followUp.begin(['/p'], first.now);
    first.store.setAside.setOwner(first.store.setAside.latest('/p')!.id, 'agent', 'thread', false, 1);

    const again = new SetAsideWorld(first.db);
    const request = again.store.setAside.latest('/p')!;
    expect(request).toMatchObject({ state: 'open', generation: 1, ownerInstanceId: 'agent', ownerThreadId: 'thread' });
    expect(again.store.setAside.members(request.id).map(({ itemId, position, role }) => [itemId, position, role])).toEqual([['b', 0, 'original'], ['a', 1, 'original']]);
  });

  it('covers a job once however often the button is pressed, and adds one set aside later at the end', () => {
    const world = new SetAsideWorld();
    world.job('a', world.run('run', '/p'));
    world.followUp.begin(['/p'], world.now);
    expect(world.followUp.begin(['/p'], world.now)[0]).toMatchObject({ jobs: 1, added: 0, fresh: false });
    world.job('later', 'run');
    // Set aside after the press and not linked to anything: only another press takes it on.
    const request = world.store.setAside.latest('/p')!;
    expect(world.store.setAside.members(request.id).map((member) => member.itemId)).toEqual(['a']);
    expect(world.followUp.begin(['/p'], world.now)[0]).toMatchObject({ jobs: 2, added: 1, fresh: false });
    expect(world.store.setAside.members(request.id).map((member) => [member.itemId, member.position])).toEqual([['a', 0], ['later', 1]]);
    expect(world.store.setAside.listLatest()).toHaveLength(1);
  });

  it('treats two spellings of one folder as the same project', () => {
    const world = new SetAsideWorld();
    world.job('a', world.run('run', '/Work/Project'));
    expect(world.followUp.begin(['/Work/Project/', '/Work/Project'], world.now)).toMatchObject([{ folder: '/Work/Project', added: 1 }]);
    expect(world.followUp.begin(['/Work/Project/'], world.now)).toMatchObject([{ folder: '/Work/Project', added: 0 }]);
  });

  it('leaves out discarded jobs and says so when nothing is left', async () => {
    const world = new SetAsideWorld();
    world.job('a', world.run('run', '/p'));
    world.discard('a');
    expect(world.followUp.begin(['/p'], world.now)).toMatchObject([{ request: null, jobs: 0, added: 0 }]);
    expect(await world.followUp.press('/p')).toMatchObject([{ outcome: 'empty', instanceId: null }]);
    expect(await world.followUp.press('/never-used')).toMatchObject([{ outcome: 'failed', message: 'The Plan Queue has never run in that folder.' }]);
    expect(world.launched).toEqual([]);
  });

  it('records nothing for a project whose save fails, and still covers the others', async () => {
    const world = new SetAsideWorld();
    world.job('a', world.run('one', '/one')); world.job('b', world.run('two', '/two'));
    const add = world.store.setAside.addMembers.bind(world.store.setAside);
    vi.spyOn(world.store.setAside, 'addMembers').mockImplementation((...args) => { if (args[3].some((item) => item.id === 'a')) throw new Error('disk full'); return add(...args); });
    const results = await world.followUp.press();
    expect(results).toMatchObject([{ workspaceCwd: '/one', outcome: 'failed', message: 'The jobs could not be recorded: disk full' }, { workspaceCwd: '/two', outcome: 'started', added: 1 }]);
    // The request row went with the failed transaction, so no empty follow-up is left behind.
    expect(world.store.setAside.latest('/one')).toBeNull();
    expect(world.launched.map(({ folder }) => folder)).toEqual(['/two']);
  });

  it('keeps the last report when a new press starts, and lets older ones go', () => {
    const world = new SetAsideWorld();
    world.job('a', world.run('run', '/p'));
    const ids = [1, 2, 3].map(() => {
      const { request } = world.followUp.begin(['/p'], world.now)[0];
      world.store.setAside.end(request!.id, 'stopped', world.now);
      return request!.id;
    });
    expect(ids.map((id) => world.store.setAside.get(id)?.generation)).toEqual([undefined, 2, 3]);
    expect(world.store.setAside.members(ids[0])).toEqual([]);
    expect(world.store.setAside.latest('/p')!.revision).toBeGreaterThan(world.store.setAside.get(ids[1])!.revision);
  });

  it('raises the revision only when what the page shows has changed', () => {
    const world = new SetAsideWorld();
    world.job('a', world.run('run', '/p'));
    const { id } = world.followUp.begin(['/p'], world.now)[0].request!;
    const first = world.store.setAside.noteDigest(id, 'x');
    expect(first.changed).toBe(true);
    expect(world.store.setAside.noteDigest(id, 'x')).toEqual({ changed: false, revision: first.revision });
    expect(world.store.setAside.noteDigest(id, 'y')).toEqual({ changed: true, revision: first.revision + 1 });
  });

  it('shows a job whose record has gone as unresolved, never as finished', () => {
    const world = new SetAsideWorld();
    world.job('a', world.run('run', '/p')); world.job('b', 'run');
    world.followUp.begin(['/p'], world.now);
    world.db.exec('PRAGMA foreign_keys = OFF');
    world.db.prepare('DELETE FROM plan_queue_items WHERE id = ?').run('a');
    expect(world.row('/p', 'a')).toMatchObject({ status: 'unknown', reason: 'The queue no longer has a record of this job.', onList: false });
    expect(world.progress('/p').counts).toEqual({ unknown: 1, 'not-attempted': 1 });
  });
});
