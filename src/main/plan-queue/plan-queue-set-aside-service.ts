/** The Set aside follow-up as the coordinator holds it: the project agents, what follows their jobs, and the limits on both. */
import type { PersonTurnCheck } from '../instance/input-turn-registry';
import { authoriseSetAsideRepairs, releaseHeldRepair, withdrawSetAsideRepairAuthority } from './plan-queue-capability-control';
import { capabilityLinks } from './plan-queue-capability-links';
import type { PlanQueueFlowHost, PlanQueueInstancePort, PlanQueueInterruptPort } from './plan-queue-host';
import { PlanQueueSetAsideAgents, type PlanQueueSetAsideDeps } from './plan-queue-set-aside';
import { PlanQueueSetAsideFollowUp, type SetAsideFollowUpDeps } from './plan-queue-set-aside-follow-up';
import { recordSetAsideReport, type SetAsideReportResult } from './plan-queue-set-aside-report';
import { PlanQueueSetAsideScope } from './plan-queue-set-aside-scope';
import type { PlanQueueSetAsideReportArgs } from '@contracts/schemas/plan-queue';

export interface SetAsideServiceDeps extends Pick<PlanQueueSetAsideDeps, 'discard' | 'harnessSource' | 'lastCheckOfUnfinishedRepair' | 'defaultProvider' | 'quietly' | 'now'>,
  Pick<SetAsideFollowUpDeps, 'findRestoredSession' | 'hasBackgroundWork' | 'mayDispatch' | 'wake' | 'resumeRepair'> {
  host: PlanQueueFlowHost;
  instances: PlanQueueInstancePort & PlanQueueInterruptPort;
  checkPersonTurn(instanceId: string): PersonTurnCheck;
  adopt(runId: string, agentId: string): Promise<void>;
}

export class PlanQueueSetAsideService {
  readonly agents: PlanQueueSetAsideAgents;
  readonly followUp: PlanQueueSetAsideFollowUp;
  readonly scope: PlanQueueSetAsideScope;

  constructor(private readonly deps: SetAsideServiceDeps) {
    const { host, instances } = deps, { store } = host;
    this.agents = new PlanQueueSetAsideAgents({
      ...deps, instances, getRun: (id) => host.getRun(id), getItem: (id) => host.getItem(id),
      store: { listParkedInFolder: (folder) => store.listParkedInFolder(folder), documentInPlay: (item) => store.documentInPlay(item), capabilities: store.capabilities,
        linksOf: (itemId) => capabilityLinks(store, [itemId]).get(itemId) ?? [] },
      followed: (caller) => this.scope.followed(caller),
      noteRead: (caller, jobs) => { this.scope.noteRead(caller, jobs); },
      assertActive: (caller) => { this.scope.requestOf(caller); },
      stoppedByJames: (caller, item) => this.scope.stoppedByJames(caller, item),
      noteCleared: (caller, itemId, held) => { this.scope.noteCleared(caller, itemId, held); },
    });
    this.followUp = new PlanQueueSetAsideFollowUp({
      ...deps, store, instances, agents: this.agents, requestPump: () => host.requestPump(),
      authoriseRepairs: (itemIds, agentId) => authoriseSetAsideRepairs(host, itemIds, (runId) => deps.adopt(runId, agentId)),
      withdrawRepairAuthority: (itemIds) => { withdrawSetAsideRepairAuthority(host, itemIds); },
      releaseRepair: (repair) => { releaseHeldRepair(host, repair, 'What the repair still needed has landed. Rechecking the original acceptance criteria.'); },
    });
    this.scope = new PlanQueueSetAsideScope({ store, followUp: this.followUp, folderOf: (id) => this.agents.folderOf(id), checkPersonTurn: deps.checkPersonTurn });
  }

  report(caller: string, args: PlanQueueSetAsideReportArgs): Promise<SetAsideReportResult> {
    return recordSetAsideReport({ store: this.deps.host.store, scope: this.scope, followUp: this.followUp, now: this.deps.now }, caller, args);
  }
}
