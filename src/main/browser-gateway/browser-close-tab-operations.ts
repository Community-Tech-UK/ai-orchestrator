import type {
  BrowserGatewayResult,
  BrowserTarget,
  BrowserTargetInspectionState,
} from '@contracts/types/browser';
import type { WorkerNodeInfo } from '../../shared/types/worker-node.types';
import type { BrowserExistingTabOperations } from './browser-existing-tab-operations';
import type {
  BrowserExistingTabAttachment,
  BrowserExtensionTabStore,
} from './browser-extension-tab-store';
import type { BrowserGatewayResultInput } from './browser-gateway-result';
import type {
  BrowserGatewayContext,
  BrowserGatewayCloseMatchingRequest,
  BrowserGatewayCloseTabRequest,
} from './browser-gateway-service-types';
import type { BrowserTargetRegistry } from './browser-target-registry';
import type { PuppeteerBrowserDriver } from './puppeteer-browser-driver';
import {
  matchesBrowserComputerTarget,
  resolveBrowserComputerTarget,
} from './browser-computer-target';
import {
  deriveBrowserTargetInspectionState,
} from './browser-target-inspection';
import { HOLD_CHECK_WAIT_MS } from './browser-cached-read-probe';
import { isNoAnswerFailure, isNotDeliveredFailure } from './browser-dialog-held-tabs';
import { isMissingExtensionTabError } from './browser-extension-command-failures';

export const CLOSE_TAB_LAST_IN_WINDOW_REASON = 'browser_close_last_tab_in_window_refused';

/**
 * A close that got no answer, followed by a read of the tab that got none either: the close may well have run.
 * Only the delivery failure's code is kept: its own advice (for example a missing receipt's "it almost
 * certainly did not run") contradicts this outcome, and the caller would act on whichever it read first.
 */
function closeOutcomeUnknown(original: string): string {
  const code = /^[\w.-]+/u.exec(original)?.[0] ?? 'no answer';
  return 'browser_close_outcome_unknown: the close got no answer and the tab could not be asked afterwards, so it is not '
    + 'known whether the close ran. The tab may be closed, or may be showing Chrome\'s "Leave site?" pop-up waiting for an '
    + 'answer. Check with browser.list_targets { refresh: true }; if the tab is still open, answer the pop-up with '
    + `browser.handle_dialog before retrying the close. The close itself failed with ${code}.`;
}

const HELD_TAB_PREFIX = 'browser_dialog_open: this tab is showing ';
const HELD_TAB_NOT_RUN = ', so the command was not run.';

/**
 * The read after a close with no answer is refused with the extension's "this tab is showing …, so the command was
 * not run" (background.js `dialogOpenError`). That clause is about the read; the close is what raised the pop-up and
 * is waiting on it, so say so, keeping the pop-up's description and the extension's advice. The last occurrence is
 * the extension's own clause: page text comes before it, the advice after it never contains it.
 */
function closeRaisedDialog(refusal: string): string {
  const end = refusal.lastIndexOf(HELD_TAB_NOT_RUN);
  if (!refusal.startsWith(HELD_TAB_PREFIX) || end < HELD_TAB_PREFIX.length) return refusal;
  const shown = refusal.slice(HELD_TAB_PREFIX.length, end);
  return `browser_dialog_open: the page opened ${shown} when the tab was asked to close, so the tab is still open.`
    + refusal.slice(end + HELD_TAB_NOT_RUN.length);
}
const CLOSE_MATCHING_MAX = 25;
const CLOSE_MATCHING_DEFAULT = 10;

export interface BrowserCloseTabResult {
  closed: boolean;
  remainingTabCount: number;
  profileId?: string;
  targetId?: string;
  inspectionState?: BrowserTargetInspectionState;
}

export interface BrowserCloseMatchItem {
  profileId: string;
  targetId: string;
  title?: string;
  url?: string;
  inspectionState: BrowserTargetInspectionState;
  reason?: string;
}

export interface BrowserCloseMatchingResult {
  closed: BrowserCloseMatchItem[];
  skipped: BrowserCloseMatchItem[];
  remainingTabCount: number;
  dryRun: boolean;
}

interface CloseCandidate {
  profileId: string;
  targetId: string;
  title?: string;
  url: string;
  origin: string;
  nodeId?: string;
  status: BrowserTarget['status'];
  inspectionState: BrowserTargetInspectionState;
  attachment?: BrowserExistingTabAttachment;
  managed: boolean;
}

interface BrowserCloseTabOperationsDeps {
  targetRegistry: Pick<BrowserTargetRegistry, 'listTargets'>;
  driver: Pick<PuppeteerBrowserDriver, 'closeTarget'>;
  extensionTabStore: Pick<BrowserExtensionTabStore, 'getTab' | 'detachTab' | 'listTabs'>;
  existingTabOperations: Pick<BrowserExistingTabOperations, 'sendCommand'>;
  getWorkerNodes: () => WorkerNodeInfo[];
  result: <T>(params: BrowserGatewayResultInput<T>) => BrowserGatewayResult<T>;
}

/**
 * Closing a tab needs no grant or approval (James, 23 November 2026). The
 * guards that remain are the ones that protect the operator rather than gate
 * the agent: the last tab in a window is kept unless asked, close_matching
 * skips opaque and secret-filled tabs unless asked, and a "Leave site?" pop-up
 * still stops the close (the extension reports browser_dialog_open).
 */
export class BrowserCloseTabOperations {
  constructor(private readonly deps: BrowserCloseTabOperationsDeps) {}

  async closeTab(
    request: BrowserGatewayCloseTabRequest,
  ): Promise<BrowserGatewayResult<BrowserCloseTabResult | null>> {
    const candidate = this.candidateForTarget(request.profileId, request.targetId);
    if (!candidate) {
      return this.denied(request, 'close_tab', 'browser.close_tab', 'target_not_found',
        'Close tab denied because the target was not found', request.profileId, request.targetId);
    }
    const outcome = await this.executeClose(candidate, request.allowCloseLastInWindow === true);
    if (!outcome.ok) {
      return this.deps.result({
        context: request,
        profileId: candidate.profileId,
        targetId: candidate.targetId,
        action: 'close_tab',
        toolName: 'browser.close_tab',
        actionClass: 'destructive',
        decision: 'allowed',
        outcome: 'failed',
        reason: outcome.reason,
        summary: `Close tab failed: ${outcome.reason}`,
        origin: candidate.origin,
        url: candidate.url,
        data: null,
      });
    }
    return this.deps.result({
      context: request,
      profileId: candidate.profileId,
      targetId: candidate.targetId,
      action: 'close_tab',
      toolName: 'browser.close_tab',
      actionClass: 'destructive',
      decision: 'allowed',
      outcome: 'succeeded',
      summary: 'Closed browser tab',
      origin: candidate.origin,
      url: candidate.url,
      data: {
        closed: true,
        remainingTabCount: this.countOpenTargets({ nodeId: candidate.nodeId }),
        profileId: candidate.profileId,
        targetId: candidate.targetId,
        inspectionState: candidate.inspectionState,
      },
    });
  }

  async closeMatching(
    request: BrowserGatewayCloseMatchingRequest,
  ): Promise<BrowserGatewayResult<BrowserCloseMatchingResult | null>> {
    if (!request.urlContains && !request.titleContains && request.status !== 'closed') {
      return this.denied(request, 'close_matching', 'browser.close_matching',
        'close_matching_filter_required',
        'Close matching denied because urlContains, titleContains, or status=closed is required');
    }
    const computerTarget = resolveBrowserComputerTarget(request, {
      connectedNodes: this.deps.getWorkerNodes(),
      descriptors: [
        ...this.deps.targetRegistry.listTargets(request.profileId),
        ...this.deps.extensionTabStore.listTabs(),
      ],
    });
    if (!computerTarget.ok) {
      return this.denied(request, 'close_matching', 'browser.close_matching',
        computerTarget.reason, `Close matching denied: ${computerTarget.reason}`);
    }

    const maxCount = Math.min(CLOSE_MATCHING_MAX, request.maxCount ?? CLOSE_MATCHING_DEFAULT);
    const remainingScope = {
      profileId: request.profileId,
      nodeId: request.nodeId ?? computerTarget.target.nodeId,
    };
    const matches: CloseCandidate[] = [];
    const skipped: BrowserCloseMatchItem[] = [];
    for (const candidate of this.listCandidates(request.profileId)) {
      if (!matchesBrowserComputerTarget(candidate, computerTarget.target)) {
        continue;
      }
      const skip = this.skipReason(candidate, request);
      if (skip) {
        if (this.filterMatches(candidate, request)) {
          skipped.push(this.toMatchItem(candidate, skip));
        }
        continue;
      }
      if (!this.filterMatches(candidate, request)) {
        continue;
      }
      matches.push(candidate);
    }

    const bounded = matches.slice(0, maxCount);
    for (const candidate of matches.slice(maxCount)) {
      skipped.push(this.toMatchItem(candidate, 'max_count_reached'));
    }
    if (bounded.length === 0) {
      return this.deps.result({
        context: request,
        action: 'close_matching',
        toolName: 'browser.close_matching',
        actionClass: 'destructive',
        decision: 'allowed',
        outcome: 'succeeded',
        summary: 'No matching browser tabs to close',
        data: {
          closed: [],
          skipped,
          remainingTabCount: this.countOpenTargets(remainingScope),
          dryRun: request.dryRun === true,
        },
      });
    }

    if (request.dryRun === true) {
      return this.deps.result({
        context: request,
        action: 'close_matching',
        toolName: 'browser.close_matching',
        actionClass: 'destructive',
        decision: 'allowed',
        outcome: 'succeeded',
        summary: `Dry-run: would close ${bounded.length} browser tab(s)`,
        data: {
          closed: bounded.map((candidate) => this.toMatchItem(candidate)),
          skipped,
          remainingTabCount: this.countOpenTargets(remainingScope),
          dryRun: true,
        },
      });
    }

    const closed: BrowserCloseMatchItem[] = [];
    let firstFailure: string | undefined;
    for (const candidate of bounded) {
      const outcome = await this.executeClose(candidate, request.allowCloseLastInWindow === true);
      if (outcome.ok) {
        closed.push(this.toMatchItem(candidate));
      } else {
        firstFailure ??= outcome.reason;
        skipped.push(this.toMatchItem(candidate, outcome.reason));
      }
    }
    return this.deps.result({
      context: request,
      action: 'close_matching',
      toolName: 'browser.close_matching',
      actionClass: 'destructive',
      decision: 'allowed',
      outcome: closed.length > 0 ? 'succeeded' : 'failed',
      ...(closed.length === 0 ? { reason: firstFailure ?? 'close_matching_failed' } : {}),
      summary: closed.length > 0
        ? `Closed ${closed.length} browser tab(s)`
        : 'Close matching failed to close any tab',
      data: {
        closed,
        skipped,
        remainingTabCount: this.countOpenTargets(remainingScope),
        dryRun: false,
      },
    });
  }

  private async executeClose(
    candidate: CloseCandidate,
    allowCloseLastInWindow: boolean,
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (candidate.status === 'closed' && !candidate.attachment) {
      return { ok: true };
    }
    if (candidate.attachment) {
      if (!allowCloseLastInWindow && this.isLastSharedTabInWindow(candidate.attachment)) {
        return { ok: false, reason: CLOSE_TAB_LAST_IN_WINDOW_REASON };
      }
      if (candidate.status !== 'closed') {
        try {
          await this.deps.existingTabOperations.sendCommand(candidate.attachment, 'close_tab', {
            allowCloseLastInWindow,
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          // A pop-up holding the close is never "already closed", whatever the
          // page's own pop-up text says.
          if (
            message.startsWith('browser_dialog_open')
            || !/not found|no tab|tabs\.remove|missing_extension_tab|Chrome tab/i.test(message)
          ) {
            // A close never picked up certainly did not run, so its own failure says all there is to say.
            const found = isNoAnswerFailure(message) && !isNotDeliveredFailure(message)
              ? await this.whatTheTabShowsAfterNoAnswer(candidate.attachment, message)
              : { reason: message };
            if ('reason' in found) return { ok: false, reason: found.reason };
          }
        }
      }
      this.deps.extensionTabStore.detachTab(candidate.profileId, candidate.targetId);
      return { ok: true };
    }
    try {
      await this.deps.driver.closeTarget(candidate.profileId, candidate.targetId);
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * A close can raise Chrome's "Leave site?" pop-up and still come back with no
   * receipt and no result (live on windows-pc, 15 December 2026, extension 0.2.68;
   * LT-1366). The tab answers a read at once while a pop-up holds it, so ask it:
   * a pop-up is reported as the close's outcome, because that is what the caller
   * must answer next; a tab that is gone means the close did run. A tab that
   * answers with nothing wrong leaves the original failure (the close did not run).
   * A tab that cannot be asked either (no answer, or the read was never picked
   * up) leaves the outcome unknown, and the caller is told so without the
   * delivery error's own advice: its "almost certainly did not run" is untrue
   * when the close did raise the pop-up. The read uses the short hold-check window: the extension refuses
   * a read on a held tab within about 1 to 3 seconds, and a run time this short
   * also keeps the read's own wait for pick-up short (longer commands wait out a
   * whole service-worker recovery before giving up).
   */
  private async whatTheTabShowsAfterNoAnswer(
    attachment: BrowserExistingTabAttachment,
    original: string,
  ): Promise<{ reason: string } | { closed: true }> {
    try {
      await this.deps.existingTabOperations.sendCommand(
        attachment, 'snapshot', undefined, HOLD_CHECK_WAIT_MS,
      );
      return { reason: original };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.startsWith('browser_dialog_open')) return { reason: closeRaisedDialog(message) };
      if (isMissingExtensionTabError(message)) return { closed: true };
      if (isNoAnswerFailure(message)) return { reason: closeOutcomeUnknown(original) };
      return { reason: original };
    }
  }

  private candidateForTarget(profileId: string, targetId: string): CloseCandidate | null {
    const attachment = this.deps.extensionTabStore.getTab(profileId, targetId);
    if (attachment) {
      return this.fromAttachment(attachment);
    }
    const target = this.deps.targetRegistry.listTargets(profileId)
      .find((candidate) => candidate.id === targetId);
    return target ? this.fromRegistryTarget(target) : null;
  }

  private listCandidates(profileId?: string): CloseCandidate[] {
    const seen = new Set<string>();
    const candidates: CloseCandidate[] = [];
    for (const attachment of this.deps.extensionTabStore.listTabs()) {
      if (profileId && attachment.profileId !== profileId) {
        continue;
      }
      seen.add(`${attachment.profileId}:${attachment.targetId}`);
      candidates.push(this.fromAttachment(attachment));
    }
    for (const target of this.deps.targetRegistry.listTargets(profileId)) {
      const key = `${target.profileId ?? ''}:${target.id}`;
      if (seen.has(key)) {
        continue;
      }
      candidates.push(this.fromRegistryTarget(target));
    }
    return candidates;
  }

  private fromAttachment(attachment: BrowserExistingTabAttachment): CloseCandidate {
    return {
      profileId: attachment.profileId,
      targetId: attachment.targetId,
      title: attachment.title,
      url: attachment.url,
      origin: attachment.origin,
      nodeId: attachment.nodeId,
      status: 'selected',
      inspectionState: deriveBrowserTargetInspectionState(attachment),
      attachment,
      managed: false,
    };
  }

  private fromRegistryTarget(target: BrowserTarget): CloseCandidate {
    const attachment = target.profileId
      ? this.deps.extensionTabStore.getTab(target.profileId, target.id)
      : null;
    return {
      profileId: target.profileId ?? '',
      targetId: target.id,
      title: target.title,
      url: target.url ?? target.origin ?? '',
      origin: target.origin ?? '',
      nodeId: target.nodeId,
      status: target.status,
      inspectionState: deriveBrowserTargetInspectionState(target),
      ...(attachment ? { attachment } : {}),
      managed: target.mode !== 'existing-tab',
    };
  }

  private filterMatches(
    candidate: CloseCandidate,
    request: BrowserGatewayCloseMatchingRequest,
  ): boolean {
    if (request.status === 'closed' && candidate.status !== 'closed') {
      return false;
    }
    const url = (candidate.url ?? '').toLowerCase();
    const title = (candidate.title ?? '').toLowerCase();
    if (request.urlContains && !url.includes(request.urlContains.toLowerCase())) {
      return false;
    }
    if (request.titleContains && !title.includes(request.titleContains.toLowerCase())) {
      return false;
    }
    return true;
  }

  private skipReason(
    candidate: CloseCandidate,
    request: BrowserGatewayCloseMatchingRequest,
  ): string | null {
    // A row Chrome already reported gone is only swept by an explicit
    // status=closed request; a url/title match must not count it as closed.
    if (candidate.status === 'closed' && request.status !== 'closed') {
      return 'already_closed';
    }
    if (
      candidate.inspectionState === 'inspection_unavailable'
      && request.includeInspectionUnavailable !== true
      && request.status !== 'closed'
    ) {
      return 'inspection_unavailable_skipped';
    }
    if (
      candidate.inspectionState === 'secret_tainted'
      && request.includeSecretTainted !== true
      && request.status !== 'closed'
    ) {
      return 'secret_tainted_skipped';
    }
    return null;
  }

  private isLastSharedTabInWindow(attachment: BrowserExistingTabAttachment): boolean {
    return this.deps.extensionTabStore.listTabs().filter((tab) => (
      tab.windowId === attachment.windowId
      && tab.nodeId === attachment.nodeId
    )).length <= 1;
  }

  private countOpenTargets(request: { profileId?: string; nodeId?: string }): number {
    return this.listCandidates(request.profileId)
      .filter((candidate) => candidate.status !== 'closed')
      .filter((candidate) => !request.nodeId || candidate.nodeId === request.nodeId)
      .length;
  }

  private toMatchItem(candidate: CloseCandidate, reason?: string): BrowserCloseMatchItem {
    return {
      profileId: candidate.profileId,
      targetId: candidate.targetId,
      title: candidate.title,
      url: candidate.url,
      inspectionState: candidate.inspectionState,
      ...(reason ? { reason } : {}),
    };
  }

  private denied(
    request: BrowserGatewayContext,
    action: string,
    toolName: string,
    reason: string,
    summary: string,
    profileId?: string,
    targetId?: string,
  ): BrowserGatewayResult<null> {
    return this.deps.result({
      context: request,
      ...(profileId ? { profileId } : {}),
      ...(targetId ? { targetId } : {}),
      action,
      toolName,
      actionClass: 'destructive',
      decision: 'denied',
      outcome: 'not_run',
      reason,
      summary,
      data: null,
    });
  }
}
