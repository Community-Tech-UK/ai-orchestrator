/** The Set aside follow-up as the coordinator holds it: the project agents, what follows their jobs, and the limits on both. */
import { basename } from 'node:path';
import { describePersonTurnRefusal, type PersonTurnCheck } from '../instance/input-turn-registry';
import { getLogger } from '../logging/logger';
import { authoriseSetAsideRepairs, releaseHeldRepair, withdrawSetAsideRepairAuthority } from './plan-queue-capability-control';
import { capabilityLinks } from './plan-queue-capability-links';
import type { PlanQueueFlowHost, PlanQueueInstancePort, PlanQueueInterruptPort } from './plan-queue-host';
import { recordJamesAnswer } from './plan-queue-james-answer';
import { PlanQueueSetAsideAgents, type PlanQueueSetAsideDeps } from './plan-queue-set-aside';
import { PlanQueueSetAsideFollowUp, type SetAsideFollowUpDeps } from './plan-queue-set-aside-follow-up';
import { recordSetAsideReport, type SetAsideReportResult } from './plan-queue-set-aside-report';
import { PlanQueueSetAsideScope } from './plan-queue-set-aside-scope';
import { normalizeChecklistFolder, type PlanQueueSetAsideAnswerArgs, type PlanQueueSetAsideReportArgs } from '@contracts/schemas/plan-queue';
import { planQueueIsDiscarded } from '../../shared/utils/plan-queue-discarded';
import { pluralise } from '../../shared/utils/plan-queue-item-display';

const logger = getLogger('PlanQueueSetAsideService');
const PAGE_HINT = 'James can press Sort out on the Set aside tab of the Plan Queue page instead.';

export interface SetAsideServiceDeps extends Pick<PlanQueueSetAsideDeps, 'discard' | 'harnessSource' | 'lastCheckOfUnfinishedRepair' | 'defaultProvider' | 'quietly' | 'now'>,
  Pick<SetAsideFollowUpDeps, 'findRestoredSession' | 'hasBackgroundWork' | 'mayDispatch' | 'wake' | 'resumeRepair'> {
  host: PlanQueueFlowHost;
  instances: PlanQueueInstancePort & PlanQueueInterruptPort;
  checkPersonTurn(instanceId: string): PersonTurnCheck;
  isQueueInstance(instanceId: string): boolean;
  announceRun(runId: string): void;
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
      folderFor: (caller) => this.scope.folderFor(caller), followed: (caller) => this.scope.followed(caller),
      sortsOut: (caller, item) => this.scope.sortsOut(caller, item),
      noteRead: (caller, jobs) => { this.scope.noteRead(caller, jobs); },
      assertActive: (caller, since) => { this.scope.assertActive(caller, since); },
      stoppedByJames: (caller, item) => this.scope.stoppedByJames(caller, item),
      noteCleared: (caller, itemId, held) => { this.scope.noteCleared(caller, itemId, held); },
    });
    this.followUp = new PlanQueueSetAsideFollowUp({
      ...deps, store, instances, agents: this.agents, requestPump: () => host.requestPump(),
      authoriseRepairs: (itemIds, agentId) => authoriseSetAsideRepairs(host, itemIds, (runId) => deps.adopt(runId, agentId)),
      withdrawRepairAuthority: (itemIds) => { withdrawSetAsideRepairAuthority(host, itemIds); },
      releaseRepair: (repair) => { releaseHeldRepair(host, repair, 'What the repair still needed has landed. Rechecking the original acceptance criteria.'); },
    });
    this.scope = new PlanQueueSetAsideScope({ store, followUp: this.followUp, folderOf: (id) => this.agents.folderOf(id), checkPersonTurn: deps.checkPersonTurn, now: deps.now });
  }

  /**
   * James told this session, in a message he typed, to sort out a project's Set aside list. The list, its follow-up
   * messages and the right to act on its jobs move here at once, before anything is awaited.
   */
  async takeOver(caller: string, workspace?: string) {
    if (this.deps.isQueueInstance(caller)) throw new Error(`Plan Queue workers, checkers and live-test children can't take over sorting. ${PAGE_HINT}`);
    const person = this.deps.checkPersonTurn(caller);
    if (!person.ok) logger.info('Refused to let a session take over sorting', { caller, reason: person.reason });
    if (!person.ok) throw new Error(`Taking over sorting works only in a reply to a message James typed. ${describePersonTurnRefusal(person.reason, PAGE_HINT)}`);
    const { store } = this.deps.host, marked = this.agents.folderOf(caller);
    const wanted = workspace ?? marked ?? this.deps.instances.getInstance(caller)?.workingDirectory;
    if (!wanted) throw new Error('Harness does not know which project this session is in. Pass the project folder as workspace');
    const same = (folder: string): boolean => normalizeChecklistFolder(folder) === normalizeChecklistFolder(wanted);
    const folder = store.listWorkspaceRoots().find(same);
    if (!folder) throw new Error('The Plan Queue has never run in that folder. Pass the project folder as workspace');
    if (marked !== undefined && !same(marked)) throw new Error(`This session was started to sort out ${basename(marked)}, so it can't take over another project's list. ${PAGE_HINT}`);
    const other = store.setAside.listOpen().find((open) => !same(open.folder) && this.followUp.ownerOf(open) === caller);
    if (other) throw new Error(`This session is already sorting out ${basename(other.folder)}, and one session sorts out one project at a time. Ask James to send this to another session`);
    const latest = store.setAside.latest(folder), open = latest?.state === 'open' ? latest : null;
    if (latest?.state === 'stopped' && (latest.endedAt ?? 0) >= person.typedAt) throw new Error('James pressed Stop for this project after he typed the message this reply answers. Ask him to send a new message if he still wants it sorted out');
    if (open?.record.takenOver !== undefined && open.record.takenOver >= person.typedAt && this.followUp.ownerOf(open) !== caller) {
      throw new Error('James gave this list to another session after he typed the message this reply answers. Ask him to send a new message here if he wants it back');
    }
    const parked = store.listParkedInFolder(folder).map(({ item }) => item).filter((item) => !planQueueIsDiscarded(item));
    const jobs = open ? store.getItems(store.setAside.members(open.id).map(({ itemId }) => itemId)) : parked;
    if (!this.agents.mayHandle(caller, jobs.filter((job) => job.state !== 'landed' && job.state !== 'skipped' && !planQueueIsDiscarded(job)))) {
      throw new Error(`This list holds jobs made from Linear tickets, and this session has Linear's tools, so it can't take them over. ${PAGE_HINT}`);
    }
    const { request, previous, told, ready } = this.followUp.takeOver(folder, caller);
    await ready;
    const { facts } = this.scope.sorting(caller), listed = new Set(facts.map(({ member }) => member.itemId));
    const waiting = facts.filter(({ item }) => item?.state === 'parked' && !item.discardedAt).length, notListed = parked.filter(({ id }) => !listed.has(id)).length;
    return {
      folder: request.folder, jobs: waiting, notOnTheList: notListed, previousSessionStopped: previous !== null,
      message: `This session now sorts out ${basename(request.folder)}. ${pluralise(waiting, 'set-aside job')} on the list. Harness messages this session when one needs it again.`
        + (previous ? ` The session that had the list ${told ? 'is being told it has stopped' : 'isn\'t running, so it hasn\'t been told'}, and it can change nothing more on it.` : '')
        + (notListed ? ` ${pluralise(notListed, 'more job')} set aside since the list was made ${notListed === 1 ? 'is' : 'are'} not on it. In this reply you may act on ${notListed === 1 ? 'it' : 'them'} too; James can press Sort out to have Harness follow ${notListed === 1 ? 'it' : 'them'}.` : '')
        + ' Next: call plan_queue_set_aside for the jobs, act on each with plan_queue_control, and use plan_queue_set_aside_report for any that has to wait.',
    };
  }

  answer(caller: string, args: PlanQueueSetAsideAnswerArgs) {
    const { deps } = this, { host } = deps;
    return recordJamesAnswer({
      store: host.store, instances: deps.instances, isQueueInstance: deps.isQueueInstance, checkPersonTurn: deps.checkPersonTurn, now: deps.now,
      assertItem: (id, item) => { this.scope.assertItem(id, item); }, mayHandle: (id, items) => this.agents.mayHandle(id, items),
      answered: (items) => {
        // Also tells the list's follow-up, which then has its agent carry on with the job.
        for (const runId of new Set(items.map((item) => item.runId))) deps.announceRun(runId);
        host.requestPump();
      },
    }, caller, args);
  }

  report(caller: string, args: PlanQueueSetAsideReportArgs): Promise<SetAsideReportResult> {
    return recordSetAsideReport({ store: this.deps.host.store, scope: this.scope, followUp: this.followUp, now: this.deps.now }, caller, args);
  }
}
