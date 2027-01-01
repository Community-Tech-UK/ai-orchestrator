/**
 * Help & tips content - core Settings tabs (everyday preferences and agent
 * behaviour). Grounded in the actual controls each tab exposes; keep in sync
 * when tabs gain or lose settings.
 */

import type { HelpEntry } from '../../../shared/help/help-content.types';
import { LOOP_MODE_HELP } from '../../../shared/help/content/loop.help';

export const GENERAL_TAB_HELP: HelpEntry = {
  sections: [
    {
      kind: 'callout',
      variant: 'info',
      heading: 'What this does',
      body: 'Sets your default AI CLI, model, working folder, and whether new agents skip approval prompts. These become the baseline for every fresh session you spawn.',
    },
    {
      kind: 'callout',
      variant: 'tip',
      heading: 'Use fast mode wisely',
      body: 'Fast mode trades some accuracy for speed. Keep it for routine tasks rather than complex work.',
    },
    {
      kind: 'callout',
      variant: 'warning',
      heading: 'Auto-approve is risky',
      body: 'With auto-approve on, agents act without asking. Enable it only for sandboxed work where mistakes cannot cause harm.',
    },
    {
      kind: 'recommend',
      items: [
        {
          label: 'Default AI CLI',
          value: 'Auto-detect',
          why: 'Picks the first installed CLI automatically; switch manually when needed.',
        },
        {
          label: 'Auto-approve actions',
          value: 'Off',
          why: 'Approval prompts let you catch mistakes before an agent acts.',
        },
      ],
    },
  ],
};

export const DISPLAY_TAB_HELP: HelpEntry = {
  sections: [
    {
      kind: 'callout',
      variant: 'info',
      heading: 'What this does',
      body: 'Tunes the app theme, workspace density, sidebar layout, output font size, and transcript detail.',
    },
    {
      kind: 'callout',
      variant: 'tip',
      heading: 'Preview before applying',
      body: 'Theme, density, sidebar, and output font changes preview immediately. Apply them to persist across restarts.',
    },
    {
      kind: 'callout',
      variant: 'tip',
      heading: 'Transcript noise',
      body: 'Hide tool activity and reasoning panels for calmer runs, then turn them back on while debugging.',
    },
    {
      kind: 'callout',
      variant: 'tip',
      heading: 'Broken layout?',
      body: 'Reset workspace layout (under Layout tools) restores sidebar and file explorer widths to their defaults without touching other settings.',
    },
    {
      kind: 'recommend',
      items: [
        {
          label: 'Font size',
          value: '14 to 15px',
          why: 'Readable without cramping; adjust for your monitor and eyesight.',
        },
        {
          label: 'Context-full warning',
          value: '80%',
          why: 'Leaves headroom to wrap up a session before the model starts forgetting.',
        },
        {
          label: 'Show cost estimates',
          value: 'On',
          why: 'Keeps running spend visible per session so surprises surface early.',
        },
      ],
    },
  ],
};

export const KEYBOARD_TAB_HELP: HelpEntry = {
  sections: [
    {
      kind: 'callout',
      variant: 'info',
      heading: 'What this does',
      body: 'Shows all keyboard shortcuts grouped by category and checks for conflicts. Export bindings to JSON and import them on another machine.',
    },
    {
      kind: 'steps',
      heading: 'How to use it',
      items: [
        'Browse shortcuts by category.',
        'Click Export to copy your bindings as JSON.',
        'Paste exported JSON on another machine and click Import.',
      ],
    },
    {
      kind: 'callout',
      variant: 'warning',
      heading: 'Imports can conflict',
      body: 'If an imported shortcut clashes with an existing one, the import is blocked until you resolve the conflict.',
    },
  ],
};

export const ORCHESTRATION_TAB_HELP: HelpEntry = {
  sections: [
    {
      kind: 'callout',
      variant: 'info',
      heading: 'What this does',
      body: 'Controls how many agents run at once, how deep they can delegate to each other, and how idle agents are cleaned up. These settings govern resource use and agent spawning.',
    },
    ...LOOP_MODE_HELP.sections,
    {
      kind: 'callout',
      variant: 'tip',
      heading: 'Match limits to your machine',
      body: 'Higher limits burn more CPU, memory, and API quota. Tune to your hardware and what else runs alongside.',
    },
    {
      kind: 'callout',
      variant: 'warning',
      heading: 'Nested agents escalate quickly',
      body: 'High delegation depth lets one agent spawn a deep tree of children. Keep depth low (2 to 3) unless you know you need more.',
    },
    {
      kind: 'recommend',
      items: [
        {
          label: 'Max sub-agents per agent',
          value: '10',
          why: 'Meaningful parallelism without overwhelming the system.',
        },
        {
          label: 'Max agents running at once',
          value: '20',
          why: 'A sensible cap for most machines; adjust to your hardware.',
        },
        {
          label: 'Close idle agents after',
          value: '30 minutes',
          why: 'Frees resources after a natural break in work.',
        },
      ],
    },
  ],
};

export const CROSS_SESSION_MESSAGING_TAB_HELP: HelpEntry = {
  sections: [
    {
      kind: 'callout',
      variant: 'info',
      heading: 'What this does',
      body: 'Lets one live session deliver a text message directly into another live session\'s conversation, wrapped with provenance so the receiving agent knows it came from another session. Off by default.',
    },
    {
      kind: 'steps',
      heading: 'How it works',
      items: [
        'Turn on cross-session messaging below.',
        'Sessions in the same project folder can then message each other. Typing in a session lets it send again after an exchange.',
        'Use "Message this session…" from a session\'s context menu to send free text without going through an agent or MCP tool call.',
        'Agents can also relay messages via MCP tools, gated by the same settings.',
      ],
    },
    {
      kind: 'callout',
      variant: 'warning',
      heading: 'Cross-project and relay hops',
      body: 'Cross-project delivery and relay hops beyond the first are off/limited by default to reduce the blast radius of a misbehaving agent forwarding messages indefinitely.',
    },
    {
      kind: 'recommend',
      items: [
        {
          label: 'Max relay hops',
          value: '1',
          why: 'Allows a single forward without enabling message chains.',
        },
        {
          label: 'Rate limit',
          value: '5/minute',
          why: 'Enough for normal coordination, low enough to catch runaway loops quickly.',
        },
      ],
    },
  ],
};

export const AUXILIARY_MODELS_TAB_HELP: HelpEntry = {
  sections: [
    {
      kind: 'callout',
      variant: 'info',
      heading: 'What this does',
      body: 'Routes lightweight helper tasks (compression, titles, scoring) to fast local or cheap cloud models instead of expensive frontier models, saving cost and latency.',
    },
    {
      kind: 'steps',
      heading: 'How to use it',
      items: [
        'Overview: enable helper models, set a routing mode and optional daily spend cap, and check endpoint health.',
        'Models: pick a quick (small/fast) and a quality (larger) default model.',
        'Slots: override the tier or model for one slot, or test it to see which endpoint it routes through.',
        'Advanced: see full discovered-endpoint detail and probe a custom OpenAI-compatible or Ollama endpoint.',
      ],
    },
    {
      kind: 'callout',
      variant: 'tip',
      heading: 'Tiers do the routing for you',
      body: 'Pick a small fast model for the quick tier and a larger one for quality. Most slots then route correctly without per-slot tweaks.',
    },
    {
      kind: 'recommend',
      items: [
        {
          label: 'Enable helper models',
          value: 'On',
          why: 'Local models are faster and cheaper; slots fall back safely when unavailable.',
        },
        {
          label: 'Routing mode',
          value: 'Local first',
          why: 'Prefers your own Ollama for speed and zero cost before any cloud call.',
        },
      ],
    },
  ],
};

export const REVIEW_TAB_HELP: HelpEntry = {
  sections: [
    {
      kind: 'callout',
      variant: 'info',
      heading: 'What this does',
      body: 'Enables an automatic second opinion so another AI double-checks code, plans, and architecture decisions. You choose which CLIs review, in what order, and with which models.',
    },
    {
      kind: 'steps',
      heading: 'How to use it',
      items: [
        'Turn on Automatic second opinions.',
        'Choose review depth (Structured for a standard pass, Tiered to escalate complex work).',
        'Set how many reviewers run per check.',
        'Add reviewer CLIs in priority order, or leave empty to auto-pick.',
        'Leave "Send concerns to the agent automatically" on to have each session fix what a second opinion finds without you opening it.',
      ],
    },
    {
      kind: 'callout',
      variant: 'warning',
      heading: 'Reviews cost time and quota',
      body: 'Each review is a separate model call. Start with one reviewer and expand only if it earns its keep. Sending concerns automatically adds an agent turn and another second opinion each round, and keeps going until a second opinion finds nothing or the agent changes no files.',
    },
    {
      kind: 'recommend',
      items: [
        {
          label: 'Review depth',
          value: 'Structured',
          why: 'Standard thoroughness; Tiered only pays off for routinely complex output.',
        },
        {
          label: 'Reviewers per check',
          value: '2',
          why: 'More robust than one; beyond two adds cost with diminishing returns.',
        },
      ],
    },
  ],
};

export const MEMORY_TAB_HELP: HelpEntry = {
  sections: [
    {
      kind: 'callout',
      variant: 'info',
      heading: 'What this does',
      body: 'Controls how conversation history is stored: how much stays in RAM, what archives to disk, and how the app reacts to memory pressure.',
    },
    {
      kind: 'callout',
      variant: 'tip',
      heading: 'Token compaction',
      body: 'Enable the token-spend threshold to compress long sessions once they pass a cost cap, keeping bills predictable.',
    },
    {
      kind: 'callout',
      variant: 'warning',
      heading: 'Disk trades speed for space',
      body: 'Archived messages resume and query more slowly than in-RAM history. Cap the disk size so the archive cannot fill your drive.',
    },
    {
      kind: 'recommend',
      items: [
        {
          label: 'Output buffer size',
          value: '500',
          why: 'Keeps recent history responsive without excessive RAM use.',
        },
        {
          label: 'Disk storage',
          value: 'On',
          why: 'Frees memory for active sessions and prevents unbounded growth.',
        },
        {
          label: 'Memory warning threshold',
          value: '1024 MB',
          why: 'Alerts you before performance degrades noticeably.',
        },
      ],
    },
  ],
};

export const PERMISSIONS_TAB_HELP: HelpEntry = {
  sections: [
    {
      kind: 'callout',
      variant: 'info',
      heading: 'What this does',
      body: 'Sets the default answer for filesystem, network, and browser actions an agent takes that no rule or earlier decision already covers. The page splits into four views: Requests (waiting for your approval), Rules (default action, suggested rules, rule analysis), Audit (decision and denial history), and Insights (activity summary).',
    },
    {
      kind: 'callout',
      variant: 'warning',
      heading: '"Allow" is broad',
      body: 'The Allow preset lets agents act with no confirmation. "Ask" is the safe default; switch to Allow only for trusted, sandboxed workspaces.',
    },
    {
      kind: 'list',
      heading: 'Decision scopes',
      items: [
        'This time only: applies to a single action.',
        'This session: until the app restarts.',
        'Always: saved as a persistent rule.',
      ],
    },
    {
      kind: 'callout',
      variant: 'tip',
      heading: 'Learned patterns',
      body: 'Approving a learned pattern turns a repeated decision into a standing rule, cutting future prompts. Insights shows rule counts, remembered decisions, and accuracy so you can judge how well automation is working.',
    },
    {
      kind: 'steps',
      heading: 'Browser automation — before you approve',
      items: [
        'Use a separate browser profile so an agent’s sessions stay apart from your personal passwords and cookies.',
        'Approve session-level access first; make it permanent only once you’re happy it’s working as expected.',
        'Only approve browser tools you recognise — they can navigate, click, and read page content.',
      ],
    },
    {
      kind: 'recommend',
      items: [
        {
          label: 'Default for filesystem, network, and bash',
          value: 'Ask',
          why: 'Gives you a chance to review powerful operations before they run.',
        },
      ],
    },
  ],
};

export const ECOSYSTEM_TAB_HELP: HelpEntry = {
  sections: [
    {
      kind: 'callout',
      variant: 'info',
      heading: 'What this does',
      body: 'Browse, create, and edit custom commands, agents, tools, plugins, and output styles for a workspace. Everything is saved as files on disk so it travels with the project.',
    },
    {
      kind: 'list',
      heading: 'Ecosystem types',
      items: [
        'Commands: slash commands agents can invoke.',
        'Agents: custom profiles with their own prompts and permissions.',
        'Tools: JavaScript functions agents can call.',
        'Plugins: hooks that trigger on app events.',
      ],
    },
    {
      kind: 'callout',
      variant: 'tip',
      heading: 'Output styles set the tone',
      body: 'Choose a built-in style or write your own markdown file to shape how new agent sessions communicate.',
    },
    {
      kind: 'callout',
      variant: 'tip',
      heading: 'Instruction Inspector',
      body: 'The Resolved Instruction Stack shows which instruction files feed an agent session in this directory, and can generate and save a draft instructions file for you.',
    },
    {
      kind: 'callout',
      variant: 'warning',
      heading: 'Large files may truncate',
      body: 'Very large files can be trimmed in the built-in editor for performance. Use Open File to edit them externally.',
    },
  ],
};

export const ADVANCED_TAB_HELP: HelpEntry = {
  sections: [
    {
      kind: 'callout',
      variant: 'info',
      heading: 'What this does',
      body: 'Three sections: Runtime tunes performance and indexing, Security covers MCP safety, hook approvals, and credential handling, and Data covers backup, restore, and reset. Most people should leave these at their defaults.',
    },
    {
      kind: 'list',
      heading: 'Runtime',
      items: [
        'Runtime controls, Browser DevTools attach, and code-memory/legacy search indexing.',
        'Codex costs: helper agents and long-chat limits.',
        'Quota pacing warnings and Knowledge Graph auto-build.',
        'Session failover and handoff, deferred tool loading, and the optional remote model catalog.',
      ],
    },
    {
      kind: 'list',
      heading: 'Security',
      items: [
        'MCP safety guards and hook approvals.',
        'Instruction/memory trust gates and the Claude subprocess environment scrub.',
        'The paid backup for local models: what happens, how much it may cost, and when Harness asks first.',
        'Credentials & secrets, set apart at the bottom: the browser credential vault, workspace secrets, and shared-tab credential fill.',
      ],
    },
    {
      kind: 'list',
      heading: 'Data',
      items: [
        'Export or import portable settings.',
        'Reset all settings to defaults, set apart at the bottom and confirmation-gated.',
      ],
    },
    {
      kind: 'callout',
      variant: 'warning',
      heading: 'Defaults are production-tuned',
      body: 'Change values here only when you understand the trade-off or are investigating a specific problem.',
    },
    {
      kind: 'callout',
      variant: 'tip',
      heading: 'Browser DevTools attach setup',
      body: 'Use Refresh profiles and the managed-profile dropdown to pick which Chrome profile agents drive, then use "Open the browser automation setup guide" in that same card for the full walkthrough end to end.',
    },
    {
      kind: 'callout',
      variant: 'tip',
      heading: 'Export before reinstalling',
      body: 'Export portable settings before moving machines; credentials, pairings, local paths, and machine identities stay on the original machine.',
    },
  ],
};
