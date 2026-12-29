/**
 * UX1 — the central tooltip copy registry.
 *
 * Plain TypeScript, deliberately not an i18n framework: the point is one place
 * to read and review every hint the app shows, so the wording can be checked
 * for honesty in one sitting rather than hunted across sixty templates. It is
 * also the seed for a key-typed copy dictionary later (U14) if that ever earns
 * its place.
 *
 * House rules from the plan, applied to every entry here:
 *
 * 1. Shape is `{ label, meaning, consequence? }`. If a user needs the
 *    `consequence` to make the decision, it does NOT belong in a hover tooltip
 *    — use an inline hint instead.
 * 2. **Never hide a destructive consequence in a tooltip.** Anything that
 *    deletes, terminates, or spends money says so inline, next to the control.
 *
 *    Two things this rule does NOT mean, both learned the hard way:
 *
 *    - It does not mean "remove the hover". During UX3 it was read that way and
 *      the session-ending button (then "Terminate", now "Close session") lost
 *      its `title` for an `aria-label` alone, leaving sighted mouse users a
 *      bare `×` on an unconfirmed session-ending action while every sibling
 *      icon kept a hint. An `aria-label` is not "inline" —
 *      it is invisible to everyone not using a screen reader. Deleting a
 *      disclosure is never how you comply with a disclosure rule.
 *    - It is not satisfied by adding the hover back either. When this rule was
 *      first written, Terminate did NOT meet it: the consequence lived only in
 *      `appTooltip` + `aria-label`, both hover-only or AT-only, with no
 *      persistently visible warning and no confirmation anywhere on the path.
 *      That was recorded as an open decision rather than papered over by
 *      softening the rule, and Decision 16(b) then closed it with a real confirm
 *      dialog (`shared/terminate-confirm/`), reached by every entry point —
 *      the row button, the context menu, and the Cmd+W `close-instance` action,
 *      which was itself found terminating without a prompt. The rule stands as
 *      written; what changed is the code, which is the correct order.
 * 4. **A tooltip may elaborate; it may not be the only carrier.** If a tooltip
 *    says something the element's visible text does not — a state, not just an
 *    explanation of the state — then a mouse-only hover is the only way to learn
 *    it, and keyboard and screen-reader users never do. Either put it in the
 *    visible text or make the host focusable so the tooltip opens on focus.
 *
 *    The test is NOT "does the element have visible text" — that was tried and
 *    it missed the remote-node badge, whose text is the node name in BOTH the
 *    healthy and disconnected states, with the difference carried by an amber
 *    class and a hover string. The test is whether the visible text conveys what
 *    the tooltip conveys. `scripts/check-ui-hints.ts` pins the set of hosts
 *    exempted from this so a new one cannot be added silently.
 *
 *    Note the wider class this sits inside: **state carried by colour alone**.
 *    A tooltip is one way that happens; a CSS class driven by a data attribute
 *    with no tooltip at all is another, and no tooltip guard can see it.
 *
 * 3. Say what the control DOES, not what it is called. "Resume anyway" already
 *    tells you the name; the tooltip's job is "the loop paused for a reason —
 *    this ignores it".
 * 5. Keys are `<area>.<control>`. Add a key in the same change as its template
 *    use, so the registry cannot silently accumulate dead text.
 */

import { WORK_PAGE_NAME } from '../../../../shared/display-names';
import { RESUME_COMPOSER_COPY } from './tooltip-copy-resume-composer';
import { RESUME_SHELL_COPY } from './tooltip-copy-resume-shell';
import { RESUME_PLAN_QUEUE_COPY } from './tooltip-copy-resume-plan-queue';
import { RESUME_LOOP_COPY } from './tooltip-copy-resume-loop';
import { COST_INFO_COPY } from './tooltip-copy-cost-info';
import { SHARED_IMAGES_COPY } from './tooltip-copy-shared-images';
import { ROLLING_INSTANCE_COPY } from './tooltip-copy-rolling-instance';
import { OUTPUT_COPY } from './tooltip-copy-output';
import { CAMPAIGN_COPY } from './tooltip-copy-campaign';
import { AUTOMATIONS_COPY } from './tooltip-copy-automations';
import { VERIFICATION_CONFIG_COPY } from './tooltip-copy-verification-config';
import { CONVERSATION_TOOLS_COPY } from './tooltip-copy-conversation-tools';
import { SIDE_CHAT_COPY } from './tooltip-copy-side-chat';
import { SOURCE_CONTROL_COPY } from './tooltip-copy-source-control';
import { SETTINGS_TABS_COPY } from './tooltip-copy-settings-tabs';


export interface TooltipCopyEntry {
  /** The control's own name, for reference in reviews. */
  label: string;
  /** What the control does, in one sentence. This is the tooltip body. */
  meaning: string;
  /**
   * What happens as a result, when it is not obvious and not destructive.
   * Destructive consequences belong inline — see house rule 2.
   */
  consequence?: string;
}

/** Render an entry as the string a tooltip shows. */
export function tooltipText(entry: TooltipCopyEntry): string {
  return entry.consequence ? `${entry.meaning} ${entry.consequence}` : entry.meaning;
}

/**
 * The registry. Keys are stable ids referenced from templates, so renaming a
 * control does not silently orphan its copy.
 */
export const TOOLTIP_COPY = {
  ...RESUME_COMPOSER_COPY,
  ...RESUME_SHELL_COPY,
  ...RESUME_PLAN_QUEUE_COPY,
  ...RESUME_LOOP_COPY,
  'codebase.hyde': { label: 'HyDE', meaning: 'Hypothetical Document Embedding - generates better semantic queries' },
  ...CONVERSATION_TOOLS_COPY,
  ...VERIFICATION_CONFIG_COPY,
  ...CAMPAIGN_COPY,
  ...AUTOMATIONS_COPY,
  ...OUTPUT_COPY,
  ...ROLLING_INSTANCE_COPY,
  ...SHARED_IMAGES_COPY,
  ...COST_INFO_COPY,
  ...SIDE_CHAT_COPY,
  ...SOURCE_CONTROL_COPY,
  ...SETTINGS_TABS_COPY,
  'evidence.staging': {
    label: 'Evidence still capturing',
    meaning: 'Still capturing — not yet available for inspection.',
  },
  'evidence.failed': {
    label: 'Evidence capture failed',
    meaning: 'Capture failed — no readable content is available.',
  },
  'evidence.corrupt': {
    label: 'Evidence corrupt',
    meaning: 'Evidence is corrupt — raw bytes cannot be trusted.',
  },
  'evidence.deleted': {
    label: 'Evidence deleted',
    meaning: 'Evidence has been deleted — content is no longer available.',
  },
  'localAi.invalidSetup': {
    label: 'Endpoint setup incomplete',
    meaning: 'Check the endpoint details before testing. The message below names what to fix.',
  },
  'localAi.checkRequired': {
    label: 'Endpoint test required',
    meaning: 'Run a successful endpoint test before saving or enrolling. The message above names what to fix.',
  },
  'plugins.missingPackageSource': {
    label: 'Package source',
    meaning: 'Enter a package source first.',
  },
  'composer.steer': {
    label: 'Send now',
    meaning: 'Asks the current turn to stop and sends this message next. During provider compaction, it waits for compaction to finish.',
  },
  'composer.steerQueued': {
    label: 'Send now',
    meaning: 'Moves this message to the front of the queue and asks the current turn to stop so it can send next.',
  },
  'composer.editQueued': {
    label: 'Edit queued message',
    meaning: 'Returns this queued message to the message box so you can edit it before sending.',
  },
  'secondOpinion.checking': {
    label: 'Second opinion: checking…', meaning: 'Checking the latest completed turn.',
  },
  'secondOpinion.verified': {
    label: 'Second opinion: ✓', meaning: 'Remote reviewers found no concerns in this turn. Click to view their notes.',
  },
  'secondOpinion.concerns': {
    label: 'Second opinion: concerns', meaning: 'Remote reviewers flagged concerns in this turn. Click to view their notes.',
  },
  'secondOpinion.localOnly': {
    label: 'Second opinion: local model only', meaning: 'A local model checked this turn as advice; no remote reviewer completed. Its output is advisory.',
  },
  'secondOpinion.failed': {
    label: 'Second opinion: failed', meaning: 'The check for this turn failed. Click for details.',
  },
  'secondOpinion.skipped': {
    label: 'Second opinion: skipped', meaning: 'The check for the latest completed turn was skipped because no secondary reviewers were available.',
  },
  'secondOpinion.limitReached': {
    label: 'Second opinion: limit reached', meaning: "Today's automatic second-opinion allowance is used up. You can still ask for one from a reply's menu.",
  },
  'rail.work': {
    label: WORK_PAGE_NAME, meaning: 'Questions, approvals, failed runs and decisions agents made for you. Opens Work.',
  },
  'cost.aiCredits': {
    label: 'AI credits', meaning: "What Copilot counted for this session, read from Copilot's own records after each reply.",
  },
  'cost.subagentSize': {
    label: 'Helper agent', meaning: "How large this helper agent's last request was, how many tools it used and how long it ran. This is not its cost; the session card shows cost by model.",
  },
  'composer.quota': {
    label: 'Plan usage', meaning: 'Plan usage for the account this session uses. The usage chip in the title bar has the detail.',
  },
  'session.status': {
    label: 'Session status', meaning: 'Model, permissions, account, plan, context, use and cache for this session.',
  },
  'session.cacheWarm': {
    label: 'Cache warm', meaning: 'Claude keeps this conversation cached for about an hour after your last message on your plan. After that, the next message re-sends it at full price.',
  },
  'accounts.signIn': {
    label: 'Sign in',
    meaning: 'Opens a terminal already running the sign-in command',
  },
  'accounts.copySignIn': {
    label: 'Copy sign-in command',
    meaning: 'Copies a sign-in command to paste in your terminal',
  },
  'compaction.freshSession': {
    label: 'Continued from a summary',
    meaning: 'Restarts the agent with a summary of older turns, full recent turns, user messages, and an anchor index. The earlier conversation stays in history; the agent waits for your next message.',
  },
  'diskSpace.review': { label: 'Review and clean up', meaning: 'Shows the current list and its consequence before you decide.' },
  'diskSpace.refresh': { label: 'Refresh', meaning: 'Measures Harness’s files again.' },
  'workFolders.review': {
    label: 'Review', meaning: 'Shows what would be removed and what would stay before you decide.',
  },
  'workFolders.refresh': {
    label: 'Refresh', meaning: 'Reads the folders and their current saved changes again.',
  },
  keepAwakeChip: {
    label: 'Keeping your Mac awake',
    meaning: 'Harness is stopping your Mac from going to sleep on its own while work runs. The screen can still turn off, and closing the lid still puts the Mac to sleep. Click to change this in Settings.',
  },
  'planQueue.retryLanding': {
    label: 'Try merging again',
    meaning: 'Retries the blocked merge using the item’s passing verification result.',
  },
  'planQueue.resumeItem': {
    label: 'Resume',
    meaning: 'Puts this document back in the queue to start work on it again.',
  },
  'planQueue.landAnyway': {
    label: 'Merge without checks',
    meaning: 'Opens the confirmation to merge this branch without the final checks.',
  },
  'planQueue.discardItem': {
    label: 'Discard',
    meaning: 'Opens the confirmation to discard this item’s work.',
  },
  'composer.attachAntigravity': {
    label: 'Add files',
    meaning: 'Antigravity chats in Harness cannot take attachments yet',
  },
  'composer.attachLocalModel': {
    label: 'Add files',
    meaning: 'Local-model chats in Harness cannot take attachments yet',
  },
  newSession: { label: 'New session', meaning: 'Start a session in the current project.' },
  newSessionOptions: { label: 'New session options', meaning: 'Start a Quick chat without a project folder.' },
  mcpServerCost: { label: 'Tool cost', meaning: 'Providers that send every tool with each message add up to this many tokens. Claude normally loads tools only when needed, so it adds just the tool names,' },
  readSession: { label: 'Session reference', meaning: 'Read on request only. The agent opens it with read_session if it needs to.' },
  findSession: { label: 'Search', meaning: 'Find a session by name, prompt or folder, or paste its ID.' },
  workingQuietly: {
    label: 'Working quietly',
    meaning: 'This provider shares its thinking only when a step finishes. Harness shows how long it has been working.',
  },
  // MEM-7: project notes use plain words, with explanation on hover and focus.
  'memory.projectNotes': { label: 'Project notes', meaning: 'Short facts the AI is given at the start of every session in this project. Keep the list short: every note is read every time.' },
  'memory.priority': { label: 'Priority', meaning: 'Higher numbers are included first when there is not enough room.' },
  'memory.shown': { label: 'Shown', meaning: 'How many session starts included this note. Rebuilds and compaction recovery do not add to the count.' },
  'memory.reflection': { label: 'From a lesson', meaning: 'A lesson Harness worked out from earlier sessions. It is shown to the AI as background, never as an instruction, until you approve it.' },
  'memory.identity': { label: 'About this project', meaning: 'A short description of this project, included in starting notes.' },
  'memory.editIdentity': { label: 'Edit', meaning: 'Edit the description included in starting notes.' },
  'memory.saveIdentity': { label: 'Save description', meaning: 'Save this description for future sessions.' },
  'memory.cancel': { label: 'Cancel', meaning: 'Close this editor without saving the draft.' },
  'memory.project': { label: 'Project', meaning: 'Limit starting notes to this project. Leave blank to use the selected project.' },
  'memory.rebuild': { label: 'Rebuild starting notes', meaning: 'Preview the current starting notes without counting another session.' },
  'memory.background': { label: 'Key background', meaning: 'The background selected from saved notes for a new session.' },
  'memory.addNote': { label: 'Add note', meaning: 'Save a short fact or guideline for future sessions.' },
  'memory.content': { label: 'Note', meaning: 'Write the fact or guideline you want future sessions to know.' },
  'memory.topic': { label: 'Topic', meaning: 'Group related notes under a topic such as architecture or security.' },
  'memory.removeNote': { label: 'Remove note', meaning: 'Remove this note from the saved list.' },
  'memory.keepNote': { label: 'Cancel', meaning: 'Keep this note and close the question.' },
  'memory.confirmRemove': { label: 'Remove note', meaning: 'Remove this note now. You can undo for five seconds afterwards.' },
  'memory.notes': { label: 'Notes', meaning: 'The notes included in starting notes now: one current copy of each fact.' },
  'memory.suggestions': { label: 'Suggested for removal', meaning: 'Review notes with no showing in 60 fully tracked days, or a changed source after at least 10 showings in 30 days. Suggestions never remove notes.' },
  'memory.hidden': { label: 'Hidden', meaning: 'Notes kept out of starting notes: duplicate copies, and older notes last shown before 4 May 2026.' },
  // ---- Loop HUD controls (UX3 rollout order: loop HUD first) ----
  'loop.stop': { label: 'Stop', meaning: 'Stops the loop. Asks first.' },
  'loop.pause': {
    label: 'Pause',
    meaning: 'Stops the loop after the current iteration finishes.',
    consequence: 'Work already done is kept.',
  },
  'loop.resume': {
    label: 'Resume',
    meaning: 'Continues a paused loop from where it stopped.',
  },
  'loop.resumeAnyway': {
    label: 'Resume anyway',
    meaning: 'Continues even though the loop paused because it was not making progress.',
    consequence: 'Nothing about the situation has changed, so it may stall again.',
  },
  'loop.hint': {
    label: 'Hint',
    meaning: 'Sends a direction the agent reads at the start of its NEXT iteration.',
    consequence: 'It does not interrupt the turn that is running.',
  },
  'loop.followUp': {
    label: 'Follow-up',
    meaning: 'Queues a message the loop must handle before it is allowed to finish.',
  },
  'loop.inspect': {
    label: 'Inspect',
    meaning: 'Opens the iteration-by-iteration trace of what the loop did.',
  },
  'loop.statusPill': {
    label: 'Status',
    meaning: 'Shows the current state of this loop.',
  },
  'loop.statusPill.signOff': {
    label: 'Needs your sign-off',
    meaning: "The loop thinks it's done. Check the work, then Accept or Resume.",
  },
  'loop.statusPill.finished': {
    label: 'Needs your sign-off',
    meaning: 'The work is finished. Accept it, ask for more, or stop.',
  },
  'loop.statusPill.ended': {
    label: 'Ended, see notes',
    meaning: 'The loop ended. Read its notes: it may have finished, stalled, or stopped for a final check.',
  },
  'loop.statusPill.stepFailed': {
    label: 'Stopped: a step failed',
    meaning: 'A step failed and the loop stopped without merging. Check the files.',
  },
  'loop.statusPill.stepFailedPaused': { label: 'Paused: a step failed', meaning: 'A step failed and the loop paused. Check the files, then Resume or Stop.' },
  'loop.acceptCompletion': {
    label: 'Accept as complete',
    meaning: 'Signs off the work yourself and ends the run as complete.',
  },
  'loop.closeStored': {
    label: 'Close',
    meaning: 'Mark this run as finished. It will not be resumed.',
  },

  // ---- Loop metric strip (dense variant) ----
  'loop.iterations': {
    label: 'Iterations',
    meaning: 'Iterations run so far, against the cap for this run.',
    consequence: 'An iteration or wall-time cap can add one wrap-up turn on top; a token or cost cap stops immediately.',
  },
  'loop.tokens': {
    label: 'Tokens',
    meaning: 'Tokens this run has spent, as reported by the provider.',
    consequence: 'The current turn is not counted until it settles.',
  },
  'loop.cost': {
    label: 'Cost',
    meaning: 'Estimated spend for this run.',
    consequence: 'An estimate from token counts, not a bill.',
  },
  'loop.phase': {
    label: 'Phase',
    meaning: 'What the agent appears to be doing right now, inferred from its commands.',
    consequence: 'Advisory — nothing stops or continues because of it.',
  },

  // ---- Honesty chips ----
  'loop.chip.unstick': {
    label: 'Unstick',
    meaning: 'The loop noticed it was not progressing and nudged the agent to change approach.',
    consequence: 'After two attempts it stops nudging.',
  },
  'loop.chip.wrapUp': {
    label: 'Wrap-up',
    meaning: 'The run hit a cap and is spending one final turn writing its hand-off notes.',
  },
  'loop.chip.parked': {
    label: 'Parked',
    meaning: 'Items the loop could not finish and set aside with a reason.',
    consequence: 'The work is kept, not dropped.',
  },
  // L6 named non-convergence reasons. Each says what to DO about it, because
  // "the loop is stuck" is the part the operator can already see.
  'loop.chip.reviewNotConverging': {
    label: 'Review not converging',
    meaning: 'The reviewer keeps raising the same unresolved finding round after round.',
    consequence: 'Either the finding is wrong and should be dismissed, or it needs a decision the agent cannot make.',
  },
  'loop.chip.landableUncommitted': {
    label: 'Landable · uncommitted',
    meaning: 'Verify passes and the work is changed but not committed.',
    consequence: 'Review and commit it rather than asking for more iterations.',
  },
  'loop.chip.scopeWidened': {
    label: 'Scope widened',
    meaning: 'The change is touching more files each iteration instead of converging.',
    consequence: 'Re-state the goal narrowly, or split the remaining work.',
  },
  'loop.chip.noProgress': {
    label: 'No progress',
    meaning: 'No observable movement, and no more specific cause was found.',
  },
  'loop.chip.reviewPingPong': {
    label: 'Review ping-pong',
    meaning: 'A second model is reviewing each completion claim until it agrees.',
  },

  // ---- Loop configuration honesty (T1/T3/T11) ----
  'loop.recycleToggle': {
    label: 'Recycle context on long runs',
    meaning: 'Starts a fresh model window when measured context use reaches the threshold.',
    consequence: 'Resume-capable providers also use iteration or token limits when context use cannot be measured or a fresh window would still be full.',
  },
  'loop.verifyTimeout': {
    label: 'Check time limit',
    meaning: 'How long Harness lets the full check run. A check that runs out of time counts as failed, so the loop cannot finish on it.',
  },
  'loop.advancedToggle': {
    label: 'Advanced',
    meaning: 'Plan file, quick verify, audit, provider, context, stalls, isolation',
  },
  'loop.forgetRecent': {
    label: 'Remove from recent',
    meaning: 'Removes this prompt from the recent list.',
  },
  'loop.useDefaultPrompt': {
    label: 'Default',
    meaning: 'Fills the prompt with the canonical default directive.',
  },
  'loop.question.chip': { label: 'Questions', meaning: 'Shows the loop’s current questions and decisions.' },
  'loop.question.useSuggestion': { label: 'Use suggestion', meaning: 'Sends the suggested answer to the loop.' },
  'loop.question.sendAnswer': { label: 'Send answer', meaning: 'Sends your typed answer to the loop.' },
  'loop.question.notNeeded': { label: 'Not needed', meaning: 'Clears this question. Work that depends on it stays undone.' },
  'loop.question.looksRight': { label: 'Looks right', meaning: 'Accepts this reversible decision.' },
  'loop.question.undo': { label: 'Undo', meaning: 'Asks the loop to undo this decision.' },
  'loop.question.gotIt': { label: 'Got it', meaning: 'Dismisses this information note.' },
  'loop.outstanding.filter': {
    label: 'Open only / All',
    meaning: 'Toggles whether resolved and dismissed items are shown.',
  },
  'loop.outstanding.resolveAll': {
    label: 'Resolve all',
    meaning: 'Marks every open item resolved.',
  },
  'loop.outstanding.save': {
    label: 'Save answer',
    meaning: 'Saves your answer. The item stays open until you resolve or dismiss it.',
  },
  'loop.outstanding.resolve': {
    label: 'Resolve',
    meaning: 'Saves the answer if any, then marks the item resolved.',
  },
  'loop.outstanding.dismiss': {
    label: 'Dismiss',
    meaning: 'Sets the item aside. It is not going to be done.',
  },
  'loop.outstanding.reopen': {
    label: 'Reopen',
    meaning: 'Puts the item back on the open list.',
  },
  'loop.outstanding.suggested': {
    label: 'Suggested',
    meaning: 'The loop drafted this. Edit if needed, then Save or Resolve to record it.',
  },
  'permissions.scope': {
    label: 'Remember this decision',
    meaning: 'Once: this command once. This session: this exact command until the session closes. Always: this exact command in every session.',
  },
  'automations.checkCommand': {
    label: 'Check before starting the AI',
    meaning: 'Runs a command for up to 30 seconds before a scheduled run. If its output is unchanged, the AI is not started. Run now runs the check, then starts the AI anyway.',
  },
  'automations.scheduleCadence': {
    label: 'Estimated daily starts',
    meaning: 'Estimates the busiest day in the next week. A check may prevent some AI starts.',
  },
  'automations.checkErrorRule': {
    label: 'If the check fails',
    meaning: 'Choose whether a failed check still starts the AI or stops that scheduled run.',
  },
  'rtk.filtered': { label: 'Commands made shorter', meaning: 'Commands whose output RTK shortened before the agent read it.' },
  'rtk.ranInFull': { label: 'Ran in full', meaning: 'Commands that ran through RTK without shortening their output.' },
  'rtk.savedCapped': { label: 'Output tokens saved', meaning: 'An estimate capped at the output size the AI could have seen.' },
  'rtk.weighted': { label: 'Typical reduction', meaning: 'Output reduction weighted by command size among shortened commands.' },
  'rtk.scope': { label: 'Where it applies', meaning: 'Shows which sessions use the hook, instructions, a harm check, or no output compression.' },
  'quickAsk.button': { label: 'Quick ask', meaning: 'Ask this running Claude conversation a question without saving the answer to its transcript. It rereads the current conversation.' },
  'coldCache.compactFirst': { label: 'Compact first', meaning: 'Make a checkpoint and summarize the conversation before the next message. The summary keeps key context but can omit detail; choose full history to skip this once.' },
  // The call site appends the unrounded figure after this phrase.
  'cost.exactAmount': {
    label: 'Exact amount',
    meaning: 'Exact amount: ',
  },
  'strip.helperAgents': {
    label: 'Helper agents',
    meaning: 'Helper agents the AI started inside this session. They are not separate sessions.',
  },
} as const satisfies Record<string, TooltipCopyEntry>;

export type TooltipCopyKey = keyof typeof TOOLTIP_COPY;

/** Look up a registry entry's tooltip string. */
export function copyFor(key: TooltipCopyKey): string {
  return tooltipText(TOOLTIP_COPY[key]);
}
