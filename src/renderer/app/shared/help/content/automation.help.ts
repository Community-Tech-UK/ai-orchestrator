/**
 * Help & tips content - Automation group surfaces.
 * Grounded in the actual controls each page exposes; keep in sync when the
 * pages gain or lose functionality.
 */

import type { HelpEntry } from '../help-content.types';

export const AUTOMATIONS_HELP: HelpEntry = {
  sections: [
    {
      kind: 'callout',
      variant: 'info',
      heading: 'What this does',
      body: 'Create and manage scheduled automations that run AI agents on a recurring or one-time basis. Build them via chat description, templates, or manual configuration, and monitor their run history and status.',
    },
    {
      kind: 'steps',
      heading: 'How to use it',
      items: [
        'Choose Create via chat or Create manually from the top-right menu.',
        'Fill in a name, working directory, and your prompt or instructions.',
        'Set a schedule (cron or one-time), then choose a provider and model.',
        'Run Preflight to validate permissions and readiness, then Save.',
        'Click an automation to view recent runs, edit, pause, or run it now.',
      ],
    },
    {
      kind: 'list',
      heading: 'Key options',
      items: [
        'Schedule: Cron (recurring) or One time (single execution).',
        'Provider: Auto lets Harness choose; or pin a specific CLI.',
        'Accounts: runs that start a new session follow the Never use and Use last account rules on the Plan Queue page. Loop runs do not, and a run that wakes one of your existing sessions keeps that session\'s account. Copilot runs follow Never use only.',
        'Missed runs: Skip or Notify (both just record it), or Run once when back, the default for new jobs. Concurrency: Skip or Queue.',
        'Auto-approve runs tools without asking; use only for trusted, sandboxed work.',
      ],
    },
    {
      kind: 'list',
      heading: 'Starting work from an email',
      items: [
        'Under Email, add a mailbox folder. Harness reads only the folders you add, and each one starts turned off.',
        'Add a rule to say which emails start a job, or are collected for its next scheduled review.',
        'Trial counts the emails that would match and changes nothing. On makes the rules work, and tells you first which jobs will stop using their schedule.',
        'Try an invented email shows what your rules would do without saving or starting anything.',
        'If Harness can\'t tell who an email is for, it waits under Emails for you to place and appears in Needs you.',
        'A job an email starts can only read files. It can\'t change anything, run commands, browse or use connectors, and it isn\'t shown the email\'s words.',
        'It uses Claude in a new session on this computer, with auto-approve off.',
      ],
    },
    {
      kind: 'callout',
      variant: 'tip',
      heading: 'Templates',
      body: 'Automation templates let you reuse common setups. Select a template in the form and click Apply to fill in suggested values.',
    },
    {
      kind: 'recommend',
      items: [
        {
          label: 'Missed runs',
          value: 'Run once when back',
          why: 'A run missed while Harness was closed or busy still happens once, as soon as it can.',
        },
        {
          label: 'Concurrency',
          value: 'Skip',
          why: 'Prevents overlapping runs of the same automation piling up.',
        },
      ],
    },
    {
      kind: 'callout',
      variant: 'warning',
      heading: 'Deletion is permanent',
      body: 'Deleted automations and their run history cannot be recovered. Pausing is safer if you only want to stop one temporarily.',
    },
  ],
};

export const CAMPAIGNS_HELP: HelpEntry = {
  sections: [
    {
      kind: 'callout',
      variant: 'info',
      heading: 'What this does',
      body: 'Build and execute graphs of AI loops, where each node is an independent agent task and edges define when tasks run based on success or failure. Supports parallel execution and approval gates.',
    },
    {
      kind: 'steps',
      heading: 'How to use it',
      items: [
        'Use Add node mode to create tasks by clicking the canvas.',
        'Switch to Connect mode to draw edges that define when each task runs.',
        'Configure node details: label, prompt, stage, provider, working directory.',
        'Set campaign policies: title, max parallel tasks, needs-review behaviour.',
        'Click Validate to check the graph, then Run to execute.',
      ],
    },
    {
      kind: 'list',
      heading: 'Key controls',
      items: [
        'Modes: Select (move/edit), Add node, Connect (click two nodes).',
        'Edge conditions: any completion, a specific status, several statuses, or the inverse.',
        'Max parallel: how many nodes run at once (1 to 16).',
        'Worktrees: isolate each node to prevent file conflicts.',
      ],
    },
    {
      kind: 'callout',
      variant: 'tip',
      heading: 'Validate before running',
      body: 'Validate catches circular references and orphaned nodes before you spend tokens. The editor reports blockers and warnings.',
    },
    {
      kind: 'recommend',
      items: [
        {
          label: 'Max parallel tasks',
          value: '2 to 4',
          why: 'Keeps CPU and provider quota manageable; raise it only on strong hardware.',
        },
        {
          label: 'Worktree isolation',
          value: 'On',
          why: 'Parallel nodes editing the same repo will conflict without it.',
        },
      ],
    },
    {
      kind: 'callout',
      variant: 'warning',
      heading: 'Reset clears everything',
      body: 'Reset wipes your campaign nodes and edges with no undo. Use it only when starting over.',
    },
  ],
};

export const PLAN_QUEUE_HELP: HelpEntry = {
  sections: [
    {
      kind: 'callout',
      variant: 'info',
      heading: 'What this does',
      body: 'Works through plan or live-check documents with one worker session per document, each in its own git worktree. A verifier on a different provider judges every round, and verified work lands on the checked-out branch as one local squash commit (never pushed). You only handle what genuinely needs a decision.',
    },
    {
      kind: 'steps',
      heading: 'How to use it',
      items: [
        'Pick a parent session — its working directory becomes the run\'s workspace.',
        'Choose the document kind: plans or live checks, and optionally narrow it with a file pattern.',
        'Click Start run. Triage assigns each document ready, needs-answer, or skip.',
        'Answer any question with the radio options offered: documents triage could not clear, and workers that stopped to ask something. While a question is open, a banner at the top of the sessions page counts them; click it to come here.',
        'Resolve set-aside work: Resume, Merge without checks, or Discard once you know why work stalled.',
      ],
    },
    {
      kind: 'list',
      heading: 'Key panels, top to bottom',
      items: [
        'The page has three tabs. Now holds your questions, the runs in progress and Start a run; finished runs fold into History. Set aside holds work that stopped, grouped by document with the newest try first. Setup holds providers, accounts and folder settings.',
        'Needs your answer: every open question across all runs, grouped by run and labelled with its document.',
        'Providers and accounts: one line showing which providers, models and accounts new runs use, including runs started from chat. Change opens it: list workers and reviewers in order of preference, and each new session starts on the first that has usage left.',
        'Account rules: set an account to Use last or Never use for queue sessions and automation runs that start a new session. A queue session already running on an account you set to Never use restarts on another.',
        "Runs: Pause saves work on each document's branch and stops its sessions now; Resume continues from there. Pause all and Resume all control every active run. Cancel ends a run. Open its document list for states, rounds and verdicts.",
        "Change beside a run's providers edits its workers, reviewers and accounts. Pause, Change, Resume switches its documents together. On a running run, tick Move documents in progress now to restart them immediately.",
        'Start a run: pick the parent session and the document kind.',
        'Live checks that need you: open checks a live-check verdict genuinely could not resolve itself.',
        'Set aside: document, branch and what changed for work stuck on a round limit, a reviewer that gave no verdict, an error or a cancelled run. Each card says what the reason means and what to do next, and shows only the buttons that apply. Resume all for one reason shows a preview first, then one confirm.',
        'Go with your recommendations, on the Set aside tab: one press covers every set-aside job in every project, and Harness keeps following each one after the agent finishes its turn, you close the tab or Harness restarts. The line under the button counts documents by status; click a status to see only those. Each project holds the sessions and reports.',
        'Stop following this project, under Each project: Harness starts nothing more for those jobs. Queued and running jobs carry on, so cancel or pause their run if you want those to stop too. Sort out again starts following from there.',
        'Only you can settle these: the decisions, approvals and sign-ins that hold a job, each with a recommendation when the agent gave one. Everything else carries on meanwhile.',
        'Check again: Harness stops trying a job after a few attempts at the same failure, or when it cannot see when something outside it changes. This has it looked at once more.',
        'Leftover work folders: appears only when a work folder or branch is no longer recognised as owned, with a link to review them.',
      ],
    },
    {
      kind: 'callout',
      variant: 'info',
      heading: 'A run whose parent session is gone',
      body: 'Normally only the session that started a run may control it from chat. If that session no longer exists, cancel the run here, or ask any other session to do it: once the parent is gone, another session may cancel the run or discard set-aside work, and the item records who did it.',
    },
    {
      kind: 'callout',
      variant: 'tip',
      heading: 'Only real live checks are listed',
      body: 'A live-check verdict classifies each open check as real, policy-gated or stale. Real checks are listed for you; policy-gated ones (blocked by a setting or approval rule) show as a count; stale ones should simply be retried.',
    },
    {
      kind: 'callout',
      variant: 'warning',
      heading: 'Merge without checks and Discard need a confirm click',
      body: 'Merging a branch that never passed its checks, or discarding set-aside work, both require an explicit confirm click. A landed branch stays landed. Harness keeps discarded work for 30 days, and an agent can bring it back.',
    },
  ],
};

export const WORKFLOWS_HELP: HelpEntry = {
  sections: [
    {
      kind: 'callout',
      variant: 'info',
      heading: 'What this does',
      body: 'Execute template-driven workflows that run multiple phases in sequence, with human approval gates between phases. Each phase can require conditions, confirmations, or data before proceeding.',
    },
    {
      kind: 'steps',
      heading: 'How to use it',
      items: [
        'Select a Session and a Template from the toolbars at the top.',
        'Click Start Workflow to begin execution.',
        'Monitor progress and respond to approval gates when they appear.',
        'Use Manual Actions to complete phases, skip phases, or cancel the workflow.',
      ],
    },
    {
      kind: 'list',
      heading: 'Side panels',
      items: [
        'Launch Preflight: permissions and tool readiness for the selected session.',
        'Manual Actions: complete/skip the current phase, refresh, cancel, or provide phase data as JSON.',
        'Prompt Addition: extra instructions added to the current phase prompt.',
      ],
    },
    {
      kind: 'callout',
      variant: 'tip',
      heading: 'Phase data',
      body: 'For phases that need input, provide a JSON object in the Manual Actions field before clicking Complete Phase.',
    },
    {
      kind: 'callout',
      variant: 'warning',
      heading: 'Approval gates are blocking',
      body: 'A workflow pauses at a gate until you approve, skip, or reject. Rejecting a confirmation cancels the entire workflow.',
    },
  ],
};

export const HOOKS_HELP: HelpEntry = {
  sections: [
    {
      kind: 'callout',
      variant: 'info',
      heading: 'What this does',
      body: 'Define rules that intercept agent events (tool use, file writes) and warn or block. Hooks support conditional logic on context such as commands, file paths, or prompts.',
    },
    {
      kind: 'steps',
      heading: 'How to use it',
      items: [
        'Create a rule: name it, pick an event type, and set conditions.',
        'Choose an action (Warn or Block) and the message to show.',
        'Click Create; the hook is active immediately if enabled.',
        'Use the Approvals panel for hooks that require explicit approval.',
        'Test rules with Evaluation Preview before relying on them.',
      ],
    },
    {
      kind: 'list',
      heading: 'Key concepts',
      items: [
        'Events: PreToolUse, PreFileWrite, and other lifecycle points.',
        'Tool matcher: optional filter such as "Bash|Git" to target specific tools.',
        'Conditions: regex, substring, exact, or prefix/suffix on fields like command or filePath.',
        'Sources: Built-in, Project (in your repo), and User (personal).',
      ],
    },
    {
      kind: 'callout',
      variant: 'tip',
      heading: 'Preview before enforcing',
      body: 'Paste a JSON hook context into Evaluation Preview to see which rules would match. Start from the default template to learn the event schema.',
    },
    {
      kind: 'recommend',
      items: [
        {
          label: 'New rule action',
          value: 'Warn first',
          why: 'Run a new rule in Warn mode to observe its impact before switching to Block.',
        },
      ],
    },
    {
      kind: 'callout',
      variant: 'warning',
      heading: 'Blocked actions are final',
      body: 'A Block action stops the tool or file operation immediately. A bad pattern can block legitimate agent work across every session.',
    },
  ],
};
