import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The real wiring reads the saved settings; a test has none, so the app has no Linear connection set up.
vi.mock('../core/config/settings-manager', () => ({ getSettingsManager: () => ({ getAll: () => ({}) }) }));
vi.mock('../orchestration/loop-store', () => ({ getLoopStoreService: () => ({ getDb: () => null }) }));

import { LINEAR_REF_PREFIX, createLinearWorkSource, linearIdOfRef, reduceTitle, type LinearWorkSourceDependencies } from './plan-queue-linear-source';
import { LANDING_COMMIT_PREFIXES } from './plan-queue-work-source';
import { allWorkSources, workSourceFor, workSourceForRun } from './plan-queue-work-sources';
import { markdownWorkSource } from './plan-queue-markdown-source';
import type { DiscoveryResult, DiscoveryRow } from './linear/linear-discovery';
import { LinearDiscoveryFailure } from './linear/linear-ticket-reader';
import { PlanQueueTicketHeld } from './plan-queue-ticket-ask';
import { _setPlanQueueDataDirForTesting } from './plan-queue-data-dir';
import type { PlanQueueLinearTicketRecord } from './plan-queue-linear-ticket-store';
import { fullTicketText, ticketItem } from './plan-queue-ticket-fixtures.test-helpers';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';

const row = (identifier: string, canTick: boolean): DiscoveryRow => ({
  id: `uuid-${identifier}`, identifier, title: `Title ${identifier}`, priority: 3, assigneeName: null, labels: [], teamId: 'team', projectId: 'project',
  ticked: canTick, canTick, waitingFor: [], reason: canTick ? null : 'Already in a run', notes: [],
});

function make(overrides: Partial<LinearWorkSourceDependencies> = {}) {
  const discover = vi.fn(async (): Promise<DiscoveryResult> => ({ rows: [row('ORC-3', true), row('ORC-4', false), row('ORC-5', true)], labelNote: null }));
  const deps: LinearWorkSourceDependencies = {
    discover,
    connectionReason: () => null,
    connectionNeedsJames: () => false,
    namesFor: (id) => (id === 'uuid-ORC-3' ? { identifier: 'ORC-3', approvedTitle: 'Fix the login page, now!' } : undefined),
    ticketRound: { record: () => undefined },
    ticketGuard: { check: async () => undefined, itemHold: () => null },
    retention: { holdForResume: () => () => undefined },
    ...overrides,
  };
  return { source: createLinearWorkSource(deps), discover };
}

const item = (sourceRef: string) => ({ sourceRef, sourceKind: 'linear' as const });
const run = { id: 'run-1', kind: 'tickets', workspaceCwd: '/work/project' } as unknown as PlanQueueRun;

describe('the Linear work source', () => {
  it('is the linear kind', () => {
    expect(make().source.kind).toBe('linear');
  });

  describe('discovery', () => {
    it('returns one candidate per row that can be ticked, in the order discovery gave, as linear:<issue id>', async () => {
      const { source, discover } = make();
      const found = await source.discover('/work/project', { kind: 'tickets' });
      expect(found).toEqual([
        { ref: 'linear:uuid-ORC-3', readiness: 'candidate', reason: null },
        { ref: 'linear:uuid-ORC-5', readiness: 'candidate', reason: null },
      ]);
      expect(discover).toHaveBeenCalledWith('/work/project');
    });

    it('gives a failure and no candidates when discovery fails', async () => {
      const { source } = make({ discover: async () => { throw new LinearDiscoveryFailure('rate-limited', 'Linear is limiting requests.'); } });
      await expect(source.discover('/work/project', { kind: 'tickets' })).rejects.toMatchObject({ code: 'rate-limited' });
    });

    it('keeps the reference as the triage agent reported it: it is not a path', () => {
      expect(make().source.resolveRef(run, 'linear:uuid-ORC-3')).toBe('linear:uuid-ORC-3');
    });
  });

  describe('holding a run', () => {
    it('returns the connection\'s sentence', () => {
      const sentence = 'Linear work is paused: no Linear connection has been chosen yet. Choose one on the Plan Queue page.';
      expect(make({ connectionReason: () => sentence }).source.reasonToHold(run)).toBe(sentence);
    });

    it('returns null when the connection is ready', () => {
      expect(make().source.reasonToHold(run)).toBeNull();
    });
  });

  describe('names, all from the ticket table', () => {
    const { source } = make();
    const known = item('linear:uuid-ORC-3');

    it('the display name and full name are the identifier and the approved title', () => {
      expect(source.displayName(known)).toBe('ORC-3 Fix the login page, now!');
      expect(source.fullName(known)).toBe('ORC-3 Fix the login page, now!');
    });

    it('the branch part reduces the title to letters, digits and hyphens', () => {
      expect(source.branchSlug(known)).toBe('ORC-3-Fix-the-login-page-now');
    });

    it('the branch part cuts the title to 40 characters', () => {
      const long = make({ namesFor: () => ({ identifier: 'ORC-3', approvedTitle: 'a'.repeat(100) }) }).source;
      expect(long.branchSlug(known)).toBe(`ORC-3-${'a'.repeat(40)}`);
    });

    it('the commit subject starts "Ticket: " and cuts the reduced title to 60 characters', () => {
      expect(source.commitSubject(known, { kind: 'tickets' })).toBe('Ticket: ORC-3 Fix-the-login-page-now');
      const long = make({ namesFor: () => ({ identifier: 'ORC-3', approvedTitle: 'word '.repeat(50) }) }).source;
      const subject = long.commitSubject(known, { kind: 'tickets' });
      expect(subject.startsWith('Ticket: ORC-3 ')).toBe(true);
      expect(subject.slice('Ticket: ORC-3 '.length).length).toBeLessThanOrEqual(60);
      expect(subject).toMatch(/^Ticket: ORC-3 [A-Za-z0-9-]+$/);
    });

    it('the commit subject starts with a prefix the interrupted-landing recogniser accepts', () => {
      const prefix = source.commitSubject(known, { kind: 'tickets' }).split(': ')[0];
      expect(LANDING_COMMIT_PREFIXES).toContain(prefix);
    });

    it('a title with characters that are unsafe in a branch or a commit line comes out with none of them', () => {
      const nasty = make({ namesFor: () => ({ identifier: 'ORC-3', approvedTitle: 'x"; rm -rf ~ $(whoami) \n..\\/' }) }).source;
      expect(nasty.branchSlug(known)).toMatch(/^[A-Za-z0-9-]+$/);
      expect(nasty.commitSubject(known, { kind: 'tickets' })).toMatch(/^Ticket: [A-Za-z0-9-]+ [A-Za-z0-9-]+$/);
    });

    it('the checkpoint trailer names the ticket', () => {
      expect(source.checkpointTrailer(known)).toBe('Ticket: ORC-3');
    });

    it('a ticket with no row yet is named by its reduced reference, not by an error', () => {
      expect(source.displayName(item('linear:abc-123'))).toBe('abc-123');
      expect(source.commitSubject(item('linear:abc-123'), { kind: 'tickets' })).toBe('Ticket: abc-123');
    });

    it('cuts a long title in a session name', () => {
      const long = make({ namesFor: () => ({ identifier: 'ORC-3', approvedTitle: 'a'.repeat(500) }) }).source;
      expect(long.displayName(known).length).toBe('ORC-3 '.length + 100);
    });
  });

  describe('the check before a session', () => {
    const ticketItem = { ...item('linear:uuid-ORC-3'), id: 'item-1' } as unknown as PlanQueueItem;

    it('asks the guard before a session, at landing and for the pump, passing the item and the run', async () => {
      const check = vi.fn(async () => undefined);
      const itemHold = vi.fn(() => ({ note: 'Waiting for ORC-1', setAside: false }));
      const { source } = make({ ticketGuard: { check, itemHold } });
      await source.assertReadyForSession(ticketItem, run);
      await source.assertUnchangedSince(ticketItem, {} as never, run);
      expect(check.mock.calls).toEqual([[ticketItem, run], [ticketItem, run]]);
      expect(source.itemHold(ticketItem, [ticketItem])).toEqual({ note: 'Waiting for ORC-1', setAside: false });
      expect(itemHold).toHaveBeenCalledWith(ticketItem, [ticketItem]);
    });

    it('lets the guard\'s refusal through, so the caller holds the job', async () => {
      const { source } = make({ ticketGuard: { check: async () => { throw new Error('held'); }, itemHold: () => null } });
      await expect(source.assertReadyForSession(ticketItem, run)).rejects.toThrow('held');
      await expect(source.assertUnchangedSince(ticketItem, {} as never, run)).rejects.toThrow('held');
    });

    it('is nothing for a markdown run: no check before a session, and no job held', async () => {
      await expect(markdownWorkSource.assertReadyForSession(ticketItem, run)).resolves.toBeUndefined();
      expect(markdownWorkSource.itemHold(ticketItem, [ticketItem])).toBeNull();
    });
  });

  describe('a Resume', () => {
    const ticketItem = { ...item('linear:uuid-ORC-3'), id: 'item-1' } as unknown as PlanQueueItem;
    const held = (askKind: 'cleared' | 'gone' | null) => new PlanQueueTicketHeld('held', 'ORC-3', askKind);
    const withText = { record: () => ({ approvedText: { description: 'x' } }) } as unknown as LinearWorkSourceDependencies['ticketRound'];
    const cleared = { record: () => ({ approvedText: null }) } as unknown as LinearWorkSourceDependencies['ticketRound'];

    it('names the job while it is resumed and reads nothing when its text is still there', async () => {
      const check = vi.fn(async () => undefined);
      const release = vi.fn();
      const holdForResume = vi.fn(() => release);
      const end = await make({ ticketRound: withText, ticketGuard: { check, itemHold: () => null }, retention: { holdForResume } }).source.beginResume(ticketItem, run);
      expect(holdForResume).toHaveBeenCalledWith('item-1');
      expect(check).not.toHaveBeenCalled();
      expect(release).not.toHaveBeenCalled();
      end();
      expect(release).toHaveBeenCalledOnce();
    });

    it.each(['cleared', 'gone'] as const)('reads a ticket whose text is gone again; a %s question that opens does not stop the Resume', async (kind) => {
      const check = vi.fn(async () => { throw held(kind); });
      const release = vi.fn();
      const end = await make({ ticketRound: cleared, ticketGuard: { check, itemHold: () => null }, retention: { holdForResume: () => release } }).source.beginResume(ticketItem, run);
      expect(check).toHaveBeenCalledWith(ticketItem, run);
      expect(release).not.toHaveBeenCalled();
      end();
      expect(release).toHaveBeenCalledOnce();
    });

    it('refuses in fixed words, and lets the job go, when the ticket cannot be read', async () => {
      const release = vi.fn();
      const { source } = make({ ticketRound: cleared, ticketGuard: { check: async () => { throw held(null); }, itemHold: () => null }, retention: { holdForResume: () => release } });
      await expect(source.beginResume(ticketItem, run)).rejects.toThrow('ORC-3 could not be read in Linear, so it was not resumed. Try Resume again soon.');
      expect(release).toHaveBeenCalledOnce();
    });

    it('lets any other failure through, and lets the job go', async () => {
      const release = vi.fn();
      const { source } = make({ ticketRound: cleared, ticketGuard: { check: async () => { throw new Error('broken'); }, itemHold: () => null }, retention: { holdForResume: () => release } });
      await expect(source.beginResume(ticketItem, run)).rejects.toThrow('broken');
      expect(release).toHaveBeenCalledOnce();
    });

    it('is nothing for a markdown run', async () => {
      const end = await markdownWorkSource.beginResume(ticketItem, run);
      expect(end()).toBeUndefined();
    });
  });

  describe('closing: a ticket has no documents', () => {
    const { source } = make();
    const ticketItem = { ...item('linear:uuid-ORC-3'), id: 'item-1' } as unknown as PlanQueueItem;
    const reviewed = {} as never;

    it('prepareClose returns the commit form with no documents, and finishClose returns nothing', async () => {
      await expect(source.prepareClose(ticketItem, '/work/project', '/work/wt', reviewed)).resolves.toEqual({ mode: 'commit', documents: [] });
      await expect(source.finishClose(ticketItem, '/work/project', 'main', reviewed)).resolves.toEqual([]);
    });

    it('nothing is checked against a document', async () => {
      await expect(source.assertUnchangedSince(ticketItem, reviewed, run)).resolves.toBeUndefined();
    });

    it('writes no parked note and has none to remove', async () => {
      await expect(source.appendParkNote(ticketItem, run, 'verification-failed' as never, {} as never)).resolves.toBeNull();
      await expect(source.removeParkNote(ticketItem, 'branch')).resolves.toBeUndefined();
    });
  });

  describe('everything about documents in the root checkout answers "none"', () => {
    const { source } = make();
    const candidate = { ref: 'linear:uuid-ORC-3', readiness: 'candidate' as const };

    it('has no step jobs, no plan to wait for, no left-out note, no remembered decision', () => {
      expect(source.awaitsPlan(candidate)).toBe(false);
      expect(source.stepJobs(candidate, run, {} as never)).toBeNull();
      expect(source.leftOutNote(candidate, run, {} as never, null, false)).toBeNull();
      expect(source.rememberedOutcome(candidate, run, undefined)).toEqual({ kind: 'none', detail: '' });
    });

    it('has no waiting items to reconcile and no missing document', async () => {
      await expect(source.reconcileWaiting({} as never, run)).resolves.toBeUndefined();
      await expect(source.missingNote(item('linear:uuid-ORC-3'), run)).resolves.toBeNull();
    });

    it('has no merge to settle, nothing in the root checkout to merge, and nothing interrupted', async () => {
      await expect(source.resolveSyncConflict('/work/wt', ['a.md'])).resolves.toBe(false);
      await expect(source.rootEditWouldMerge('/work/project', 'a', 'b', 'a.md')).resolves.toBe(false);
      await expect(source.recoverLandingMerge('/work/project', 'item-1')).resolves.toEqual({ ok: true, mergedPaths: [] });
      await expect(source.recoverInterruptedMerges({} as never)).resolves.toBeUndefined();
    });

    it('its overlap resolver allows a landing and has nothing to put back', async () => {
      const prepared = await source.overlapResolver('item-1').prepare({ repoRoot: '/work/project', baseTip: 'a', integrationTip: 'b', overlaps: [] });
      expect(prepared.ok).toBe(true);
      if (prepared.ok) {
        await expect(prepared.finish()).resolves.toEqual([]);
        await expect(prepared.undo()).resolves.toBeUndefined();
      }
    });
  });
});

describe('reducing a title', () => {
  it('keeps letters, digits and single hyphens, with none at either end', () => {
    expect(reduceTitle('  --Hello,   World!!  ', 40)).toBe('Hello-World');
    expect(reduceTitle('a-b', 40)).toBe('a-b');
  });

  it('cuts at the limit and leaves no hyphen at the cut', () => {
    expect(reduceTitle('abc def ghi', 4)).toBe('abc');
    expect(reduceTitle('abcdef', 3)).toBe('abc');
  });

  it('gives an empty string for a title with nothing safe in it', () => {
    expect(reduceTitle('日本語 !!!', 40)).toBe('');
  });
});

describe('references', () => {
  it('reads the Linear id out of a reference', () => {
    expect(LINEAR_REF_PREFIX).toBe('linear:');
    expect(linearIdOfRef('linear:abc')).toBe('abc');
    expect(linearIdOfRef('abc')).toBe('abc');
  });
});

describe('the source is registered', () => {
  it('an item of the linear kind and a tickets run use it', () => {
    expect(workSourceFor('linear').kind).toBe('linear');
    expect(workSourceForRun({ kind: 'tickets' }).kind).toBe('linear');
  });

  it('markdown behaviour is unchanged: no kind, markdown, plans and livetests all use the markdown source', () => {
    expect(workSourceFor(undefined)).toBe(markdownWorkSource);
    expect(workSourceFor('markdown')).toBe(markdownWorkSource);
    expect(workSourceForRun({ kind: 'plans' })).toBe(markdownWorkSource);
    expect(workSourceForRun({ kind: 'livetests' })).toBe(markdownWorkSource);
  });

  it('is in the list of all sources, which boot recovery walks', () => {
    expect(allWorkSources().map((source) => source.kind)).toEqual(['markdown', 'linear']);
  });
});

describe('the real wiring', () => {
  it('asks the app\'s own connection for its sentence and the ticket table for names, without throwing when neither is set up', () => {
    const source = workSourceForRun({ kind: 'tickets' });
    expect(source.reasonToHold(run)).toBe('Linear work is paused: no Linear connection has been chosen yet. Choose one on the Plan Queue page.');
    // No database is open in a test, so there is no row to name the ticket from: the reduced reference is used.
    expect(source.displayName(item('linear:abc-123'))).toBe('abc-123');
  });
});

describe('advice from earlier reviews reaches the ticket prompts', () => {
  let root: string;
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'pq-ticket-advice-')));
    _setPlanQueueDataDirForTesting(join(root, 'data'));
  });
  afterEach(() => {
    _setPlanQueueDataDirForTesting(null);
    rmSync(root, { recursive: true, force: true });
  });
  const advice = ['', '<review_advice>\nmissing test\n</review_advice>'];
  const blocks = (prompt: string) => prompt.match(/<review_advice>/g)?.length ?? 0;
  const record = {
    identifier: 'ORC-12', approvedTitle: 'Make the sign-in button work', approvedText: fullTicketText(), approvedHash: 'hash', approvedAt: 1, claimedAt: null,
  } as unknown as PlanQueueLinearTicketRecord;
  const source = () => make({ ticketRound: { record: () => record } }).source;

  it('in the first, resume and step-up worker prompts', async () => {
    const base = { item: ticketItem, kind: 'tickets' as const, repoRoot: join(root, 'repo'), worktreePath: '', lastStepOfRun: false, reviewAdvice: advice };
    const { workerPrompts } = source();
    expect(blocks(await workerPrompts.first(base))).toBe(1);
    expect(blocks(await workerPrompts.resume(base, 'James resumed it'))).toBe(1);
    expect(blocks(await workerPrompts.stepUp(base, 3, []))).toBe(1);
  });

  it('in the checker\'s prompt', async () => {
    const input = {
      run: { kind: 'tickets', workspaceCwd: join(root, 'repo'), config: { verifierGates: ['npm run lint'] } } as unknown as PlanQueueRun,
      item: ticketItem, baseBranch: 'main', receipts: [], diffStat: '', earlierRounds: undefined, pin: undefined, directChanges: [], ownsRepair: false,
    };
    expect(blocks(await source().checkerPrompt({ ...input, reviewAdvice: advice }))).toBe(1);
    expect(blocks(await source().checkerPrompt(input))).toBe(0);
  });
});
