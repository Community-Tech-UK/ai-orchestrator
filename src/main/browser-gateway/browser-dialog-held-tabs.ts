import type { BrowserExistingTabAttachment } from './browser-extension-tab-store';
import { isMissingExtensionTabError } from './browser-extension-command-failures';
import { currentBrowserSessionOwner } from './browser-session-context';

/**
 * Failures where no answer came back from the tab, so a waiting pop-up may be the
 * reason: the command was never picked up (not delivered), picked up but never
 * acknowledged, or acknowledged but never answered (on a live or a dropped
 * channel). Any other failure is a real answer and is reported as it is.
 */
const NO_ANSWER_FAILURE = new RegExp('^(?:browser_extension_command_timeout|browser_extension_command_receipt_missing'
  + '|browser_extension_command_not_delivered|browser_extension_channel_down|browser_extension_unreachable)', 'u');

export function isNoAnswerFailure(message: string): boolean {
  return NO_ANSWER_FAILURE.test(message);
}

/** A command that was never picked up from the queue: it certainly did not run. */
export function isNotDeliveredFailure(message: string): boolean {
  return message.startsWith('browser_extension_command_not_delivered');
}

/**
 * Tabs a command has just found held by a Chrome pop-up (Leave site?, alert,
 * confirm). The extension's refusal can reach the gateway after a read's short
 * cached-copy window, so while a tab is known to be held a read must wait for
 * its live answer: the cached copy would hide the waiting pop-up. A live read
 * that then fails to get any answer (a timeout, a missing receipt, a command
 * never picked up) is still reported as browser_dialog_open, because the pop-up
 * is the likely cause and the caller must be told to answer it. A refusal the extension actually returned,
 * such as another session holding the tab, reaches the caller unchanged.
 *
 * What is remembered belongs to the session that saw it. The extension's refusal
 * for a tab another session holds can arrive after a read's receipt deadline, and
 * a read from a different session must then get the plain delivery error, never a
 * pop-up report that tells it what the owner's tab is showing.
 */
class BrowserDialogHeldTabs {
  // The store replaces attachment objects on refresh, suspension and restore.
  // Share one set across those versions, never across a removal and id reuse.
  private readonly owners = new WeakMap<BrowserExistingTabAttachment, Set<string>>();

  refresh(previous: BrowserExistingTabAttachment, next: BrowserExistingTabAttachment): void {
    // A command sent before the refresh may still report the first pop-up.
    const owners = this.ownersFor(previous);
    this.owners.set(next, owners);
  }

  private ownersFor(attachment: BrowserExistingTabAttachment): Set<string> {
    let owners = this.owners.get(attachment);
    if (!owners) {
      owners = new Set<string>();
      this.owners.set(attachment, owners);
    }
    return owners;
  }

  forget(attachment: BrowserExistingTabAttachment): void {
    this.owners.get(attachment)?.clear();
    this.owners.delete(attachment);
  }

  isHeld(attachment: BrowserExistingTabAttachment): boolean {
    return this.owners.get(attachment)?.has(currentBrowserSessionOwner() ?? '') ?? false;
  }

  /** Called with every failed command's message on the tab. */
  observeFailure(attachment: BrowserExistingTabAttachment, message: string): void {
    if (message.startsWith('browser_dialog_open')) {
      this.ownersFor(attachment).add(currentBrowserSessionOwner() ?? '');
    } else if (message.startsWith('browser_no_dialog_seen') || isMissingExtensionTabError(message)) {
      this.owners.get(attachment)?.delete(currentBrowserSessionOwner() ?? '');
    }
  }

  /** Called with the result of any command that succeeded on the tab: a pop-up cannot be holding it. */
  clearOnSuccess<T>(attachment: BrowserExistingTabAttachment, result: T): T {
    this.owners.get(attachment)?.delete(currentBrowserSessionOwner() ?? '');
    return result;
  }

  /** The reason to report for a failed read: browser_dialog_open when no answer came back while the pop-up is still presumed open. */
  readFailureReason(attachment: BrowserExistingTabAttachment, message: string): string {
    if (!this.isHeld(attachment) || !isNoAnswerFailure(message)) return message;
    return 'browser_dialog_open: this tab was showing a Chrome pop-up when last checked and has not been '
      + `answered since, so this read did not complete (${message}). Answer the pop-up with browser.handle_dialog `
      + '(or have the person at that computer answer it), then retry.';
  }
}

export const dialogHeldTabs = new BrowserDialogHeldTabs();
