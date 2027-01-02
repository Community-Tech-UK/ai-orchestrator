import { describe, expect, it } from 'vitest';
import { PlanQueueControlPayloadSchema } from '@contracts/schemas/plan-queue';
import { SPARE_TIME_APPROVE_AGAIN } from '../../shared/utils/spare-time-run';
import { HARNESS_RUN_PARENT_ID } from '../../shared/utils/harness-started-run';
import { authorizePlanQueueControl, authorizeSpareTimeStop, SPARE_TIME_NO_REROUTE, SPARE_TIME_NO_SESSION_CONTROL } from './plan-queue-control-authority';
import type { PlanQueueRun } from './plan-queue.types';
const run = { id: 'run', parentInstanceId: 'parent', workspaceCwd: '/repo' } as PlanQueueRun;
describe('routing authority', () => {
  it('allows only the parent or panel, even when the run is stranded', () => {
    const lookup = { instanceExists: (id: string) => id === 'rescuer', isQueueInstance: () => false, sortsSetAside: () => false };
    expect(authorizePlanQueueControl(run, 'set-routing', undefined, lookup)).toBe('James');
    expect(authorizePlanQueueControl(run, 'set-routing', 'parent', lookup)).toBe('James');
    expect(() => authorizePlanQueueControl(run, 'set-routing', 'rescuer', lookup)).toThrow('Only the session that started');
    expect(authorizePlanQueueControl(run, 'adopt', 'rescuer', lookup)).toContain('session rescuer');
  });
});

describe('a run Harness owns', () => {
  const harnessRun = { ...run, parentInstanceId: HARNESS_RUN_PARENT_ID };
  const lookup = { instanceExists: (id: string) => id === 'chat', isQueueInstance: () => false, sortsSetAside: () => false };

  it('says Harness started it, not that a session is gone, to a session that may not control it', () => {
    expect(() => authorizePlanQueueControl(harnessRun, 'set-routing', 'chat', lookup)).toThrow(
      'Only the session that started this Plan Queue run may do that. Harness started this run. Use action "adopt"');
    expect(() => authorizePlanQueueControl(harnessRun, 'set-routing', 'chat', lookup)).not.toThrow(/no longer exists/);
  });

  it('may be adopted or cancelled by a session, named in the audit trail, and is James\'s from the page', () => {
    for (const action of ['adopt', 'cancel'] as const) {
      expect(authorizePlanQueueControl(harnessRun, action, 'chat', lookup)).toBe('session chat, because Harness started this run');
    }
    expect(authorizePlanQueueControl(harnessRun, 'cancel', undefined, lookup)).toBe('James');
  });

  it('may be resumed by a session that has not adopted it, like any other run', () => {
    expect(authorizePlanQueueControl({ ...harnessRun, status: 'paused' }, 'resume', 'chat', lookup)).toBe('session chat');
    expect(authorizePlanQueueControl(harnessRun, 'resume-item', 'chat', lookup)).toBe('session chat');
  });
});

describe('resume authority', () => {
  it('lets another session resume a pause without granting other owner controls', () => {
    const lookup = { instanceExists: () => true, isQueueInstance: () => false, sortsSetAside: () => false };
    const paused = { ...run, status: 'paused' as const };
    expect(authorizePlanQueueControl(paused, 'resume', 'other', lookup)).toBe('session other');
    expect(authorizePlanQueueControl(paused, 'resume-item', 'other', lookup)).toBe('session other');
    for (const action of ['authorize-repairs', 'pause', 'cancel', 'handover', 'set-routing', 'retry-landing', 'land-anyway', 'skip-item', 'recheck-readiness'] as const) {
      expect(() => authorizePlanQueueControl(paused, action, 'other', lookup), action).toThrow('Only the session');
    }
    const held = { ...run, status: 'running' as const, holdReason: 'Repeated failures' };
    expect(() => authorizePlanQueueControl(held, 'resume', 'other', lookup)).toThrow('clear a hold');
  });

  it.each(['resume', 'resume-item'] as const)('requires a real, non-queue caller for %s, even for the named parent', action => {
    const lookup = { instanceExists: (id: string) => id !== 'missing', isQueueInstance: (id: string) => id === 'parent', sortsSetAside: () => false };
    expect(authorizePlanQueueControl(run, action, 'other', lookup)).toBe('session other');
    expect(authorizePlanQueueControl({ ...run, parentInstanceId: 'missing' }, action, 'other', lookup)).toBe('session other');
    for (const caller of ['parent', 'missing', '']) expect(() => authorizePlanQueueControl(run, action, caller, lookup)).toThrow('live Harness session');
  });
});

describe('discard authority', () => {
  const lookup = {
    instanceExists: () => true,
    isQueueInstance: (id: string) => id === 'worker',
    sortsSetAside: () => false,
  };

  it('lets any session the queue did not spawn discard or restore a job while the owner is alive, and names it', () => {
    expect(authorizePlanQueueControl(run, 'discard-item', 'other', lookup)).toBe('session other');
    expect(authorizePlanQueueControl(run, 'restore-discarded', 'other', lookup)).toBe('session other');
  });

  it('refuses a session the queue spawned', () => {
    expect(() => authorizePlanQueueControl(run, 'discard-item', 'worker', lookup)).toThrow('Only the session that started');
  });

  it('opens nothing else to that session', () => {
    expect(() => authorizePlanQueueControl(run, 'land-anyway', 'other', lookup)).toThrow('Only the session that started');
    expect(() => authorizePlanQueueControl(run, 'cancel', 'other', lookup)).toThrow('Only the session that started');
  });
});

describe('Set aside agent authority', () => {
  const lookup = {
    instanceExists: (id: string) => id === 'agent',
    isQueueInstance: () => false,
    sortsSetAside: (id: string) => id === 'agent',
  };

  it('may skip, retry a merge, merge without checks, or resume, discard or restore a job in any folder, named in the audit trail', () => {
    for (const workspaceCwd of ['/repo', '/other']) {
      for (const action of ['skip-item', 'retry-landing', 'land-anyway', 'resume-item', 'discard-item', 'restore-discarded'] as const) {
        expect(authorizePlanQueueControl({ ...run, workspaceCwd }, action, 'agent', lookup)).toBe('the Set aside agent (session agent)');
      }
    }
  });

  it('is otherwise an ordinary session: it may ask for a handover or adopt a stranded run, but not reroute another owner\'s run', () => {
    expect(authorizePlanQueueControl(run, 'request-handover', 'agent', lookup)).toBe('session agent');
    expect(authorizePlanQueueControl(run, 'adopt', 'agent', lookup)).toContain('session agent');
    expect(authorizePlanQueueControl(run, 'cancel', 'agent', lookup)).toContain('no longer exists');
    const ownerAlive = { ...lookup, instanceExists: () => true };
    expect(() => authorizePlanQueueControl(run, 'adopt', 'agent', ownerAlive)).toThrow('still has a live parent');
    for (const action of ['cancel', 'set-routing', 'handover'] as const) {
      expect(() => authorizePlanQueueControl(run, action, 'agent', ownerAlive)).toThrow('Only the session that started');
    }
  });

  it('controls a run it owns as its owner, and is still named for its own job actions there', () => {
    const owned = { ...run, parentInstanceId: 'agent' };
    expect(authorizePlanQueueControl(owned, 'resume', 'agent', lookup)).toBe('session agent');
    for (const action of ['set-routing', 'cancel'] as const) expect(authorizePlanQueueControl(owned, action, 'agent', lookup)).toBe('James');
    for (const action of ['skip-item', 'discard-item', 'land-anyway'] as const) {
      expect(authorizePlanQueueControl(owned, action, 'agent', lookup)).toBe('the Set aside agent (session agent)');
    }
  });
});

describe('a spare-time run has no owner', () => {
  const spare = { id: 'spare-run', parentInstanceId: 'spare-time', workspaceCwd: '/repo', config: { linear: { projects: [], previewLoadedAt: 1, tickets: [], spareTime: true } } } as unknown as PlanQueueRun;
  const pageRun = { ...spare, id: 'page-run', parentInstanceId: 'parent', config: { linear: { projects: [], previewLoadedAt: 1, tickets: [] } } } as unknown as PlanQueueRun;
  const oldRun = { ...spare, id: 'old-run', parentInstanceId: 'parent', config: {} } as unknown as PlanQueueRun;
  /** Every action a run or a job can be controlled with; the two that name no run are decided before authority is asked. */
  const actions = PlanQueueControlPayloadSchema.options.map((option) => option.shape.action.value).filter((action) => action !== 'pause-all' && action !== 'resume-all');
  // The callers an agent could be: a live session, a queue session, the Set aside agent, and a session named like the run's own owner id.
  const lookup = {
    instanceExists: () => true,
    isQueueInstance: (id: string) => id === 'queue-worker',
    sortsSetAside: (id: string) => id === 'set-aside-agent',
  };
  const gone = { ...lookup, instanceExists: () => false };

  it('lists every control action, so a new one is covered here too', () => {
    expect(actions).toEqual(expect.arrayContaining(['adopt', 'cancel', 'skip-item', 'resume', 'land-anyway', 'set-routing', 'handover', 'request-handover', 'discard-item']));
  });

  it('refuses every action that carries a caller session id, whoever the caller is and whether or not any session is alive', () => {
    for (const host of [lookup, gone]) {
      for (const caller of ['agent', 'rescuer', 'queue-worker', 'set-aside-agent', 'spare-time']) {
        for (const action of actions) {
          expect(() => authorizePlanQueueControl(spare, action, caller, host), `${action} by ${caller}`).toThrow(SPARE_TIME_NO_SESSION_CONTROL);
        }
      }
    }
  });

  it('lets the panel, which has no caller, pause, resume, cancel, skip and discard', () => {
    for (const action of ['pause', 'resume', 'cancel', 'skip-item', 'discard-item', 'restore-discarded', 'recheck-readiness'] as const) {
      expect(authorizePlanQueueControl(spare, action, undefined, lookup), action).toBe('James');
    }
  });

  it('refuses the panel too when it would restart or land the job, and says to approve it again in Linear', () => {
    for (const action of ['resume-item', 'retry-landing', 'land-anyway'] as const) {
      expect(() => authorizePlanQueueControl(spare, action, undefined, lookup), action).toThrow(SPARE_TIME_APPROVE_AGAIN);
    }
    expect(SPARE_TIME_APPROVE_AGAIN).toBe('Approve it again in Linear: move the ticket to Ready for Harness.');
  });

  it('refuses set-routing for the panel too, because the run is pinned to one account', () => {
    expect(() => authorizePlanQueueControl(spare, 'set-routing', undefined, lookup)).toThrow(SPARE_TIME_NO_REROUTE);
  });

  it('never lets the panel adopt it: adopting needs a session', () => {
    expect(() => authorizePlanQueueControl(spare, 'adopt', undefined, gone)).toThrow('Adopt requires a live session');
  });

  it('changes nothing for a page run or a run saved before spare time existed', () => {
    for (const other of [pageRun, oldRun]) {
      expect(authorizePlanQueueControl(other, 'set-routing', undefined, lookup)).toBe('James');
      for (const action of ['resume-item', 'retry-landing', 'land-anyway'] as const) expect(authorizePlanQueueControl(other, action, undefined, lookup)).toBe('James');
      expect(authorizePlanQueueControl(other, 'cancel', 'parent', lookup)).toBe('James');
      expect(authorizePlanQueueControl(other, 'adopt', 'rescuer', { ...gone, instanceExists: (id: string) => id === 'rescuer' })).toContain('session rescuer');
      expect(() => authorizePlanQueueControl(other, 'cancel', 'agent', lookup)).toThrow('Only the session that started');
    }
  });

  it('names the spare-time service for its own stop, and refuses it for any other run or action', () => {
    expect(authorizeSpareTimeStop(spare, 'cancel')).toBe('spare-time');
    expect(() => authorizeSpareTimeStop(pageRun, 'cancel')).toThrow('only stop a spare-time run');
    expect(() => authorizeSpareTimeStop(oldRun, 'cancel')).toThrow('only stop a spare-time run');
    expect(() => authorizeSpareTimeStop(spare, 'skip-item')).toThrow('only stop a spare-time run');
  });
});
