import { describe, expect, it } from 'vitest';
import {
  PlanQueueAlertSchema, PlanQueueAnswerPayloadSchema, PlanQueueQuestionSchema, PlanQueueReportTriageArgsSchema, PlanQueueControlPayloadSchema, PlanQueueControlArgsSchema,
  PlanQueueItemDtoSchema, PlanQueueRoutingSchema, PlanQueueStartArgsSchema,
  PlanQueueReportVerdictArgsSchema, PlanQueueParkReasonSchema,
  PlanQueueFolderChecklistsSchema, normalizeChecklistFolder, isAbsoluteChecklistFolder,
  PlanQueueFoldersSchema, PlanQueueSourceKindSchema, triageRecordRef,
  PlanQueueKindSchema, PlanQueueLinearRunQuerySchema,
  DEFAULT_PLAN_QUEUE_CONFIG, PlanQueueGoalCheckSchema, PlanQueueGoalFinishTestSchema, PlanQueueRunConfigSchema, PlanQueueGateRunSchema, PlanQueueRunDtoSchema, PlanQueueStartPayloadSchema,
} from '../plan-queue.schemas';

const question = {
  question: 'Which existing verification command should the worker use?',
  options: [{ id: 'quiet', label: 'Use the documented quiet runner' }, { id: 'skip', label: 'Leave the document alone' }],
};
const technical = {
  kind: 'technical', recommendedOptionId: 'quiet', reason: 'The project requires this runner.', evidence: 'AGENTS.md documents npm run test:quiet.',
};

describe('Plan Queue keep on this Mac', () => {
  it('is optional on the run and at the tool and start boundaries, and false-or-absent for older runs', () => {
    expect(PlanQueueRunConfigSchema.parse(DEFAULT_PLAN_QUEUE_CONFIG.plans).keepOnThisMac).toBeUndefined();
    expect(PlanQueueRunConfigSchema.parse({ ...DEFAULT_PLAN_QUEUE_CONFIG.plans, keepOnThisMac: true }).keepOnThisMac).toBe(true);
    expect(PlanQueueStartPayloadSchema.parse({ parentInstanceId: 'p', kind: 'plans', workspaceCwd: '/repo', config: { keepOnThisMac: true } }).config)
      .toEqual({ keepOnThisMac: true });
    expect(PlanQueueStartArgsSchema.parse({ kind: 'plans', keep_on_this_mac: true })).toEqual({ kind: 'plans', keep_on_this_mac: true });
  });

  it('refuses anything but true or false', () => {
    expect(PlanQueueRunConfigSchema.safeParse({ ...DEFAULT_PLAN_QUEUE_CONFIG.plans, keepOnThisMac: 'yes' }).success).toBe(false);
    expect(PlanQueueStartArgsSchema.safeParse({ kind: 'plans', keep_on_this_mac: 'yes' }).success).toBe(false);
  });
});

describe('Plan Queue run window', () => {
  it('keeps the end time of a run, and an existing run has none', () => {
    expect(PlanQueueRunConfigSchema.parse({ ...DEFAULT_PLAN_QUEUE_CONFIG.livetests, scheduledWindow: { endsAt: 1_800_000_000_000 } }))
      .toMatchObject({ scheduledWindow: { endsAt: 1_800_000_000_000 } });
    expect(PlanQueueRunConfigSchema.parse(DEFAULT_PLAN_QUEUE_CONFIG.livetests).scheduledWindow).toBeUndefined();
    expect(PlanQueueRunConfigSchema.safeParse({ ...DEFAULT_PLAN_QUEUE_CONFIG.livetests, scheduledWindow: { endsAt: 'tonight' } }).success).toBe(false);
  });

  it.each(['00:00', '01:30', '19:59', '23:59'])('accepts the start argument %s', time => {
    expect(PlanQueueStartArgsSchema.parse({ kind: 'livetests', window_ends_at: time })).toEqual({ kind: 'livetests', window_ends_at: time });
  });

  it.each(['1:30', '24:00', '01:60', '0130', '01:30:00', ''])('refuses the start argument %j', time => {
    expect(PlanQueueStartArgsSchema.safeParse({ kind: 'livetests', window_ends_at: time }).success).toBe(false);
  });
});

describe('Plan Queue check batch size', () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])('preserves a batch size of %s at the run and tool boundaries', checkBatchSize => {
    expect(PlanQueueRunConfigSchema.parse({ ...DEFAULT_PLAN_QUEUE_CONFIG.plans, checkBatchSize }))
      .toMatchObject({ checkBatchSize });
    expect(PlanQueueStartArgsSchema.parse({ kind: 'plans', check_batch_size: checkBatchSize }))
      .toEqual({ kind: 'plans', check_batch_size: checkBatchSize });
  });

  it.each([0, 9, 1.5])('rejects an invalid batch size of %s at both boundaries', checkBatchSize => {
    expect(PlanQueueRunConfigSchema.safeParse({ ...DEFAULT_PLAN_QUEUE_CONFIG.plans, checkBatchSize }).success).toBe(false);
    expect(PlanQueueStartArgsSchema.safeParse({ kind: 'plans', check_batch_size: checkBatchSize }).success).toBe(false);
  });
});

describe('Plan Queue verification coverage', () => {
  it('preserves combined evidence while accepting legacy receipts and absent summaries', () => {
    const receipt = { command: 'check', exitCode: 0, head: 'member-head', testedTree: 'tested-tree',
      checkGroup: { id: 'group', baseTip: 'base', memberItemIds: ['first', 'second'] } };
    expect(PlanQueueGateRunSchema.parse(receipt)).toEqual(receipt);
    expect(PlanQueueGateRunSchema.parse({ command: 'check', exitCode: 0 })).toEqual({ command: 'check', exitCode: 0 });
    const run = { id: 'run', parentInstanceId: 'parent', kind: 'plans', workspaceCwd: '/repo', status: 'running',
      config: DEFAULT_PLAN_QUEUE_CONFIG.plans, workerProvider: null, relaxedSettings: [], startedAt: 1, endedAt: null, items: [] };
    expect(PlanQueueRunDtoSchema.parse({ ...run, checks: { runs: 3, jobs: 10 } })).toMatchObject({ checks: { runs: 3, jobs: 10 } });
    expect(PlanQueueRunDtoSchema.parse(run)).not.toHaveProperty('checks');
  });
  it('requires explicit coverage and rejects meaningless entries', () => {
    const args = { item_id: 'item', verdict: 'PASS' };
    expect(PlanQueueReportVerdictArgsSchema.safeParse(args).success).toBe(false);
    expect(PlanQueueReportVerdictArgsSchema.safeParse({ ...args, not_checked: [] }).success).toBe(true);
    for (const entry of ['TODO', 'n/a', 'not run', '   ']) {
      expect(PlanQueueReportVerdictArgsSchema.safeParse({ ...args, not_checked: [entry] }).success).toBe(false);
    }
    expect(PlanQueueReportVerdictArgsSchema.parse({ ...args, not_checked: ['Windows sign-in requires an authenticated worker.'] }).not_checked)
      .toEqual(['Windows sign-in requires an authenticated worker.']);
  });
});

describe('Plan Queue finding kinds and deferred checks', () => {
  const base = { item_id: 'item', verdict: 'FAIL', not_checked: [] };
  const finding = { severity: 'high', confidence: 90, summary: 'The gate cannot run.' };

  it('accepts a finding with no kind (stored verdicts) and each of the three kinds', () => {
    expect(PlanQueueReportVerdictArgsSchema.safeParse({ ...base, findings: [finding] }).success).toBe(true);
    expect(PlanQueueReportVerdictArgsSchema.safeParse({ ...base, findings: [{ ...finding, kind: 'code' }] }).success).toBe(true);
    for (const kind of ['environment', 'needs-human']) {
      expect(PlanQueueReportVerdictArgsSchema.safeParse({ ...base, findings: [{ ...finding, kind, missing: 'The signing certificate' }] }).success).toBe(true);
    }
    expect(PlanQueueReportVerdictArgsSchema.safeParse({ ...base, findings: [{ ...finding, kind: 'unknown' }] }).success).toBe(false);
  });

  it('accepts a finding with or without a kind of fault and a lesson, and refuses a kind of fault over 80 characters', () => {
    const labelled = { ...finding, fault: '  missing test  ', lesson: 'Add a test for every retry path.' };
    expect(PlanQueueReportVerdictArgsSchema.parse({ ...base, findings: [finding] }).findings[0]).toEqual(finding);
    expect(PlanQueueReportVerdictArgsSchema.parse({ ...base, findings: [labelled] }).findings[0])
      .toEqual({ ...labelled, fault: 'missing test' });
    expect(PlanQueueReportVerdictArgsSchema.safeParse({ ...base, findings: [{ ...finding, fault: 'x'.repeat(80) }] }).success).toBe(true);
    for (const bad of [{ fault: 'x'.repeat(81) }, { fault: 'ab' }, { lesson: 'x'.repeat(401) }, { lesson: 'Too short.' }]) {
      expect(PlanQueueReportVerdictArgsSchema.safeParse({ ...base, findings: [{ ...finding, ...bad }] }).success).toBe(false);
    }
  });

  it('has a park reason for each way a non-code stop can end', () => {
    expect(PlanQueueParkReasonSchema.safeParse('needs-setup').success).toBe(true);
    expect(PlanQueueParkReasonSchema.safeParse('needs-james').success).toBe(true);
  });
});

describe('Plan Queue checkout alerts', () => {
  it('preserves bounded invalid-checkout advice and keeps legacy alerts valid', () => {
    const alert = {
      kind: 'invalid-worktree', path: '/repo/.worktrees/queue/item', itemId: 'item',
      reason: 'Saved checkout is unusable.', suggestedAction: 'Review the item details before explicitly approving Discard.',
    };
    expect(PlanQueueAlertSchema.parse(alert)).toEqual(alert);
    expect(PlanQueueAlertSchema.parse({ kind: 'missing-worktree', itemId: 'item' })).toEqual({ kind: 'missing-worktree', itemId: 'item' });
  });

  it.each(['reason', 'suggestedAction'])('rejects oversized %s instead of exposing raw diagnostics', (field) => {
    expect(PlanQueueAlertSchema.safeParse({ kind: 'invalid-worktree', [field]: 'x'.repeat(1001) }).success).toBe(false);
  });
});

describe('Plan Queue answers', () => {
  it('takes an option, or James\'s own words trimmed', () => {
    expect(PlanQueueAnswerPayloadSchema.parse({ itemId: 'i', optionId: 'a' })).toEqual({ itemId: 'i', optionId: 'a' });
    expect(PlanQueueAnswerPayloadSchema.parse({ itemId: 'i', ownAnswer: '  Retire them  ' })).toEqual({ itemId: 'i', ownAnswer: 'Retire them' });
  });

  it.each([
    { itemId: 'i', ownAnswer: '   ' },
    { itemId: 'i', ownAnswer: 'x'.repeat(2001) },
    { itemId: 'i', optionId: 'a', ownAnswer: 'Both at once' },
    { itemId: 'i' },
  ])('rejects a blank, overlong, doubled or missing answer %#', (payload) => {
    expect(PlanQueueAnswerPayloadSchema.safeParse(payload).success).toBe(false);
  });
});

describe('Plan Queue readiness decisions', () => {
  it('preserves evidence-backed technical metadata through triage parsing', () => {
    const parsed = PlanQueueReportTriageArgsSchema.parse({
      run_id: 'run-1', records: [{ documentPath: '/repo/a_plan.md', disposition: 'needs-answer', question: { ...question, decision: technical } }],
    });
    expect(parsed.records[0]).toMatchObject({ question: { decision: technical } });
  });

  it('keeps old unclassified questions valid without inventing a decision', () => {
    expect(PlanQueueQuestionSchema.parse(question)).toEqual(question);
  });

  it.each(['human-authority', 'human-input'])('preserves a %s boundary', (kind) => {
    const decision = { kind, reason: 'Requires a fact or authority only James can provide.' };
    expect(PlanQueueQuestionSchema.parse({ ...question, decision })).toMatchObject({ decision });
  });

  it.each([
    { ...technical, recommendedOptionId: 'missing' },
    { ...technical, recommendedOptionId: 'skip' },
    { ...technical, reason: '' },
    { ...technical, evidence: '' },
    { ...technical, reason: '   ' },
    { ...technical, evidence: '   ' },
    { ...technical, recommendedOptionId: 'x'.repeat(51) },
    { ...technical, reason: 'x'.repeat(4001) },
    { ...technical, evidence: 'x'.repeat(8001) },
    { kind: 'unknown', reason: 'Unsupported classification' },
    { kind: 'human-authority', reason: 'Requires approval', recommendedOptionId: 'quiet' },
  ])('rejects invalid decision metadata %#', (decision) => {
    expect(PlanQueueQuestionSchema.safeParse({ ...question, decision }).success).toBe(false);
  });

  it('rejects duplicate option identifiers', () => {
    expect(PlanQueueQuestionSchema.safeParse({
      ...question, options: [{ id: 'quiet', label: 'First' }, { id: 'quiet', label: 'Second' }], decision: technical,
    }).success).toBe(false);
  });
});


describe('Plan Queue routing controls', () => {
  it('accepts panel-only bulk actions and a complete per-run routing change', () => {
    expect(PlanQueueControlPayloadSchema.parse({ action: 'pause-all' })).toEqual({ action: 'pause-all' });
    expect(PlanQueueControlPayloadSchema.parse({ action: 'resume-all' })).toEqual({ action: 'resume-all' });
    expect(PlanQueueControlPayloadSchema.parse({ action: 'set-routing', runId: 'run', routing: { workers: [], verifiers: [] }, moveInProgress: true })).toMatchObject({ moveInProgress: true });
    expect(PlanQueueControlPayloadSchema.parse({ action: 'set-routing', runId: 'run', routing: { workers: [{ provider: 'codex' }, { provider: 'claude' }], verifiers: [] } }))
      .toMatchObject({ routing: { workers: [{ provider: 'codex' }, { provider: 'claude' }] } });
    // The old single-worker shape is refused at the boundary; stored values are upgraded on read.
    expect(PlanQueueControlPayloadSchema.safeParse({ action: 'set-routing', runId: 'run', routing: { worker: null, verifiers: [] } }).success).toBe(false);
  });
  it('uses snake_case routing choices over MCP and refuses bulk actions', () => {
    expect(PlanQueueControlArgsSchema.parse({ action: 'set-routing', run_id: 'run', routing: { workers: [{ provider: 'codex', account_ids: ['account'] }], verifiers: [] }, move_in_progress: true })).toMatchObject({ move_in_progress: true });
    expect(PlanQueueControlArgsSchema.safeParse({ action: 'set-routing', run_id: 'run', routing: { worker: { provider: 'codex' }, verifiers: [] } }).success).toBe(false);
    expect(PlanQueueControlArgsSchema.safeParse({ action: 'pause-all' }).success).toBe(false);
    expect(PlanQueueControlArgsSchema.safeParse({ action: 'set-routing', run_id: 'run' }).success).toBe(false);
  });
  it('carries an optional step-up choice in routing, start and set-routing, and still refuses unknown fields', () => {
    const stepUp = { provider: 'claude', model: 'opus' };
    expect(PlanQueueRoutingSchema.parse({ workers: [], verifiers: [] })).toEqual({ workers: [], verifiers: [] });
    expect(PlanQueueRoutingSchema.parse({ workers: [], verifiers: [], stepUp })).toEqual({ workers: [], verifiers: [], stepUp });
    expect(PlanQueueRoutingSchema.safeParse({ workers: [], verifiers: [], stepUp, fallback: stepUp }).success).toBe(false);
    expect(PlanQueueRoutingSchema.safeParse({ workers: [], verifiers: [], stepUp: { ...stepUp, accounts: [] } }).success).toBe(false);
    expect(PlanQueueStartArgsSchema.parse({ kind: 'plans', step_up: { provider: 'claude', model: 'opus' } }))
      .toMatchObject({ step_up: { provider: 'claude', model: 'opus' } });
    expect(PlanQueueControlArgsSchema.parse({ action: 'set-routing', run_id: 'run', routing: { workers: [], verifiers: [], step_up: { provider: 'claude' } } }))
      .toMatchObject({ routing: { step_up: { provider: 'claude' } } });
    expect(PlanQueueControlArgsSchema.safeParse({ action: 'set-routing', run_id: 'run', routing: { workers: [], verifiers: [], stepUp } }).success).toBe(false);
  });
  it('accepts an item with or without a recorded handover', () => {
    const item = {
      id: 'item', runId: 'run', sourceRef: '/repo/a_plan.md', state: 'fixing', round: 0, erroredRounds: 0, branchName: null, worktreePath: null,
      baseCommit: null, checkpointCommit: null, landedCommit: null, workerInstanceId: null, verifierInstanceId: null, question: null, answer: null,
      parkReason: null, detail: null, verdict: null, createdAt: 1, updatedAt: 1,
    };
    expect(PlanQueueItemDtoSchema.safeParse(item).success).toBe(true);
    expect(PlanQueueItemDtoSchema.parse({ ...item, steppedUpAt: 5 }).steppedUpAt).toBe(5);
    expect(PlanQueueItemDtoSchema.parse({ ...item, steppedUpAt: null }).steppedUpAt).toBeNull();
  });
});

describe('Plan Queue folder checklists: one entry per folder', () => {
  const entry = (folder: string) => ({ folder, verifierGates: ['make check'], postMergeGate: [] });
  it('writes every spelling of a folder the same way', () => {
    expect(normalizeChecklistFolder('/work/shop')).toBe('/work/shop');
    expect(normalizeChecklistFolder('/work/shop/')).toBe('/work/shop');
    expect(normalizeChecklistFolder('/work//shop/./')).toBe('/work/shop');
    expect(normalizeChecklistFolder('/work/base/../shop')).toBe('/work/shop');
    expect(normalizeChecklistFolder('/../work/shop')).toBe('/work/shop');
    expect(normalizeChecklistFolder('C:\\work\\shop\\')).toBe('C:/work/shop');
    expect(normalizeChecklistFolder('C:/work/shop/sub/..')).toBe('C:/work/shop');
    expect(normalizeChecklistFolder('/work/shop-two')).not.toBe('/work/shop');
    expect(normalizeChecklistFolder('/')).toBe('/');
  });
  it('refuses two spellings of the same folder and accepts different folders', () => {
    expect(PlanQueueFolderChecklistsSchema.safeParse([entry('/work/shop'), entry('/work/base/../shop')]).success).toBe(false);
    expect(PlanQueueFolderChecklistsSchema.safeParse([entry('/work/shop'), entry('/work/shop/')]).success).toBe(false);
    expect(PlanQueueFolderChecklistsSchema.safeParse([entry('/work/shop'), entry('/work/shop-two'), entry('/work/shop/sub')]).success).toBe(true);
  });
  it('refuses a folder that is not a full path, because no run could ever start in it', () => {
    expect(isAbsoluteChecklistFolder('/work/shop')).toBe(true);
    expect(isAbsoluteChecklistFolder('C:\\work\\shop')).toBe(true);
    expect(isAbsoluteChecklistFolder('//server/share/shop')).toBe(true);
    expect(isAbsoluteChecklistFolder('\\\\server\\share\\shop')).toBe(true);
    for (const relative of ['docs', './shop', '../shop', 'work/shop', '~/shop', 'C:shop', '\\shop', '\\']) {
      expect(isAbsoluteChecklistFolder(relative)).toBe(false);
      const result = PlanQueueFolderChecklistsSchema.safeParse([entry(relative)]);
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toContain('full path');
    }
    expect(PlanQueueFolderChecklistsSchema.safeParse([entry('/work/shop'), entry('C:\\work\\shop')]).success).toBe(true);
  });
});

describe('Plan Queue folder list (step 6.4)', () => {
  it('accepts full paths and refuses a relative one in plain words', () => {
    expect(PlanQueueFoldersSchema.safeParse(['/work/shop', 'C:\\work\\blog']).success).toBe(true);
    const result = PlanQueueFoldersSchema.safeParse(['docs']);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toContain('full path');
  });

  it('lists a folder once, whatever its spelling', () => {
    expect(PlanQueueFoldersSchema.safeParse(['/work/shop', '/work/base/../shop/']).success).toBe(false);
    expect(PlanQueueFoldersSchema.safeParse(['/work/shop', '/work/shop-two']).success).toBe(true);
  });

  it('is not part of the start arguments a session sends: only the workspace to start in is', () => {
    expect(PlanQueueStartArgsSchema.parse({ kind: 'plans', workspace: '/work/shop' })).toEqual({ kind: 'plans', workspace: '/work/shop' });
    expect(PlanQueueStartArgsSchema.safeParse({ kind: 'plans', planQueueFolders: ['/work/shop'] }).success).toBe(false);
    expect(PlanQueueStartArgsSchema.safeParse({ kind: 'plans', workspace: '' }).success).toBe(false);
  });
});

describe('Plan Queue work source fields (step 6.3)', () => {
  it('knows the markdown and Linear sources and nothing else yet', () => {
    expect(PlanQueueSourceKindSchema.parse('markdown')).toBe('markdown');
    expect(PlanQueueSourceKindSchema.parse('linear')).toBe('linear');
    expect(PlanQueueSourceKindSchema.safeParse('github').success).toBe(false);
  });

  it('names an item by its source reference, with the kind optional', () => {
    const item = { id: 'i', runId: 'r', sourceRef: '/repo/a_plan.md', state: 'queued', round: 0, erroredRounds: 0, branchName: null, worktreePath: null,
      baseCommit: null, checkpointCommit: null, landedCommit: null, workerInstanceId: null, verifierInstanceId: null, question: null, answer: null,
      parkReason: null, detail: null, verdict: null, createdAt: 1, updatedAt: 1 };
    expect(PlanQueueItemDtoSchema.parse(item)).toMatchObject({ sourceRef: '/repo/a_plan.md' });
    expect(PlanQueueItemDtoSchema.parse({ ...item, sourceKind: 'markdown' })).toMatchObject({ sourceKind: 'markdown' });
    expect(PlanQueueItemDtoSchema.safeParse({ ...item, sourceRef: undefined, documentPath: '/repo/a_plan.md' }).success).toBe(false);
  });

  it('accepts a live-only triage record with a reason and refuses one without', () => {
    const base = { run_id: 'r', records: [{ documentPath: '/repo/a_plan.md', disposition: 'live-only' as const }] };
    expect(PlanQueueReportTriageArgsSchema.safeParse({ ...base, records: [{ ...base.records[0], reason: 'Only live checks are left.' }] }).success).toBe(true);
    expect(PlanQueueReportTriageArgsSchema.safeParse(base).success).toBe(false);
    expect(PlanQueueReportTriageArgsSchema.safeParse({ ...base, records: [{ ...base.records[0], reason: '' }] }).success).toBe(false);
  });

  it('lets a triage record name its work by sourceRef beside documentPath, and prefers sourceRef', () => {
    const record = { disposition: 'ready' as const };
    expect(PlanQueueReportTriageArgsSchema.safeParse({ run_id: 'r', records: [{ ...record, documentPath: '/repo/a_plan.md' }] }).success).toBe(true);
    expect(PlanQueueReportTriageArgsSchema.safeParse({ run_id: 'r', records: [{ ...record, sourceRef: '/repo/a_plan.md' }] }).success).toBe(true);
    expect(PlanQueueReportTriageArgsSchema.safeParse({ run_id: 'r', records: [record] }).success).toBe(false);
    expect(triageRecordRef({ documentPath: '/repo/old.md', sourceRef: '/repo/new.md' })).toBe('/repo/new.md');
    expect(triageRecordRef({ documentPath: '/repo/old.md' })).toBe('/repo/old.md');
    expect(() => triageRecordRef({})).toThrow(/documentPath or a sourceRef/);
  });
});

describe('Plan Queue Linear run kind and query', () => {
  const query = { projects: [{ projectId: 'proj-1', teamId: 'team-1' }], previewLoadedAt: 1_700_000_000_000,
    tickets: [{ linearId: 'lin-1', identifier: 'ORC-12', previewHash: 'b'.repeat(64) }] };

  it('adds the tickets kind and the linear source, with the plan numbers for a run of tickets', () => {
    expect(PlanQueueKindSchema.parse('tickets')).toBe('tickets');
    expect(PlanQueueSourceKindSchema.parse('linear')).toBe('linear');
    expect(PlanQueueKindSchema.safeParse('linear').success).toBe(false);
    expect(DEFAULT_PLAN_QUEUE_CONFIG.tickets).toEqual(DEFAULT_PLAN_QUEUE_CONFIG.plans);
    expect(PlanQueueRunConfigSchema.safeParse(DEFAULT_PLAN_QUEUE_CONFIG.tickets).success).toBe(true);
  });

  it('holds ids and hashes in the run config, and refuses a title or any text beside them', () => {
    expect(PlanQueueRunConfigSchema.parse({ ...DEFAULT_PLAN_QUEUE_CONFIG.tickets, linear: query }).linear).toEqual(query);
    const withTitle = { ...query, tickets: [{ ...query.tickets[0], title: 'Fix the login page' }] };
    expect(PlanQueueLinearRunQuerySchema.safeParse(withTitle).success).toBe(false);
    expect(PlanQueueLinearRunQuerySchema.safeParse({ ...query, description: 'text' }).success).toBe(false);
  });

  it('loads a run saved before spare-time runs existed, and marks a spare-time run with spareTime: true only', () => {
    // An old run has no spareTime: it parses, and nothing is added.
    const old = PlanQueueRunConfigSchema.parse({ ...DEFAULT_PLAN_QUEUE_CONFIG.tickets, linear: query });
    expect(old.linear).toEqual(query);
    expect(old.linear).not.toHaveProperty('spareTime');
    expect(PlanQueueRunConfigSchema.parse({ ...DEFAULT_PLAN_QUEUE_CONFIG.tickets, linear: { ...query, spareTime: true } }).linear?.spareTime).toBe(true);
    // Only true is a value: false or a word would leave a run that looks half spare-time.
    expect(PlanQueueLinearRunQuerySchema.safeParse({ ...query, spareTime: false }).success).toBe(false);
    expect(PlanQueueLinearRunQuerySchema.safeParse({ ...query, spareTime: 'yes' }).success).toBe(false);
  });

  it('refuses a run with no project, too many tickets, a bad address or a bad hash', () => {
    expect(PlanQueueLinearRunQuerySchema.safeParse({ ...query, projects: [] }).success).toBe(false);
    const ticket = query.tickets[0];
    expect(PlanQueueLinearRunQuerySchema.safeParse({ ...query, tickets: Array.from({ length: 200 }, () => ticket) }).success).toBe(true);
    expect(PlanQueueLinearRunQuerySchema.safeParse({ ...query, tickets: Array.from({ length: 201 }, () => ticket) }).success).toBe(false);
    expect(PlanQueueLinearRunQuerySchema.safeParse({ ...query, tickets: [{ ...ticket, identifier: 'not an address' }] }).success).toBe(false);
    expect(PlanQueueLinearRunQuerySchema.safeParse({ ...query, tickets: [{ ...ticket, previewHash: 'ABC' }] }).success).toBe(false);
    expect(PlanQueueLinearRunQuerySchema.safeParse({ ...query, tickets: [{ ...ticket, previewHash: 'B'.repeat(64) }] }).success).toBe(false);
  });
});

describe('Plan Queue goals', () => {
  const check = { command: 'npm run test:quiet -- a.spec.ts', proves: 'The export works.' };
  const commands = (count: number) => ({ kind: 'commands', checks: Array.from({ length: count }, () => check) });

  it('takes a finish test of one to eight commands, or the reason no command is possible', () => {
    expect(PlanQueueGoalFinishTestSchema.safeParse(commands(1)).success).toBe(true);
    expect(PlanQueueGoalFinishTestSchema.safeParse(commands(8)).success).toBe(true);
    expect(PlanQueueGoalFinishTestSchema.safeParse(commands(0)).success).toBe(false);
    expect(PlanQueueGoalFinishTestSchema.safeParse(commands(9)).success).toBe(false);
    expect(PlanQueueGoalFinishTestSchema.safeParse({ kind: 'reviewer', why: 'It is about how the page reads.' }).success).toBe(true);
    expect(PlanQueueGoalFinishTestSchema.safeParse({ kind: 'reviewer' }).success).toBe(false);
    expect(PlanQueueGoalFinishTestSchema.safeParse({ kind: 'reviewer', why: 'x'.repeat(301) }).success).toBe(false);
  });

  it('refuses a check with an extra field, no words or words past the limit', () => {
    expect(PlanQueueGoalCheckSchema.safeParse({ ...check, cwd: '/tmp' }).success).toBe(false);
    expect(PlanQueueGoalCheckSchema.safeParse({ ...check, command: '   ' }).success).toBe(false);
    expect(PlanQueueGoalCheckSchema.safeParse({ ...check, command: 'x'.repeat(501) }).success).toBe(false);
    expect(PlanQueueGoalCheckSchema.safeParse({ ...check, proves: 'x'.repeat(201) }).success).toBe(false);
  });

  it('checks a goal’s jobs one at a time, so the base branch is merged in before each check', () => {
    expect(DEFAULT_PLAN_QUEUE_CONFIG.goals.checkBatchSize).toBe(1);
    expect(DEFAULT_PLAN_QUEUE_CONFIG.goals).toEqual({ ...DEFAULT_PLAN_QUEUE_CONFIG.tickets, checkBatchSize: 1 });
    expect(PlanQueueRunConfigSchema.safeParse(DEFAULT_PLAN_QUEUE_CONFIG.goals).success).toBe(true);
  });
});
