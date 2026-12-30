import { BUILTIN_AGENTS, type AgentProfile, type AgentToolPermissions, type ToolPermission } from './types/agent.types';
import type { SideChatAuthorityPolicy } from './types/side-chat.types';

export interface SessionPostureInput {
  /** An email started the session, so Harness holds it to reading whatever its mode and settings say. */
  startedByEmail?: boolean;
  yoloMode?: boolean;
  hardened?: boolean;
  /** The CLI runs with a filtered environment, so inherited secrets never reach it. */
  containedExecution?: boolean;
  browserToolsMode?: string;
  /** New-session row only: the signal fence is off, so the session can stop any program you own. */
  signalFenceOff?: boolean;
  /** New-session row only: the launch choice is a Claude terminal you drive yourself. */
  interactive?: boolean;
  permissions: AgentToolPermissions | null;
  modeName?: string;
  nodeName?: string;
  computerUseEnabled?: boolean;
  computerUseMode?: string;
}

/**
 * One vocabulary for capability states. Each phrase reads after "<Setting>: ",
 * which `capabilityLine` adds; `queued` carries its own setting name.
 */
export const CAPABILITY_WORDS = {
  checking: 'checking…',
  unavailable: (provider: string) => `not available for ${provider}`,
  queued: (setting: string, value: string) => `${setting} → ${value} after this reply`,
  'off-in-settings': 'off in Settings',
} as const;

/** "Fast: not available for Copilot": a setting name, then one of the capability phrases. */
export function capabilityLine(setting: string, phrase: string): string {
  return `${setting}: ${phrase}`;
}

/**
 * `nodeName` turns the worker's id into the name people know it by; without it
 * the sentence falls back to the id.
 */
export function postureFromInstance(instance: {
  agentId?: string; yoloMode?: boolean; hardened?: boolean; computerUseMode?: string;
  containedExecution?: boolean; browserToolsMode?: string;
  executionLocation?: { type: string; nodeId?: string };
  metadata?: Readonly<Record<string, unknown>>;
}, agents: readonly AgentProfile[] = BUILTIN_AGENTS,
nodeName: (nodeId: string) => string | undefined = () => undefined): SessionPostureInput {
  const id = instance.agentId ?? 'build';
  const agent = agents.find(candidate => candidate.id === id);
  return {
    startedByEmail: instance.metadata?.['mailTriage'] === true,
    yoloMode: instance.yoloMode, hardened: instance.hardened,
    containedExecution: instance.containedExecution, browserToolsMode: instance.browserToolsMode,
    permissions: agent?.permissions ?? null,
    modeName: agent?.name ?? id.charAt(0).toUpperCase() + id.slice(1),
    computerUseMode: instance.computerUseMode,
    nodeName: instance.executionLocation?.type === 'remote' && instance.executionLocation.nodeId
      ? nodeName(instance.executionLocation.nodeId) ?? instance.executionLocation.nodeId : undefined,
  };
}

export function describePostureSentence(input: SessionPostureInput): string {
  if (input.startedByEmail) return 'Can only read · no web · no browser tools';
  const parts = [input.yoloMode ? 'Acts without asking' : 'Asks before acting'];
  const permissions = input.permissions;
  if (!permissions) parts.push(`permissions set by the ${input.modeName ?? 'Custom'} mode`);
  else {
    parts.push(permissions.write === 'deny' ? 'read-only'
      : permissions.write === 'ask' ? 'asks before editing'
      : input.hardened ? 'edits only inside this folder' : 'can edit files');
    parts.push(permissions.web === 'allow' ? 'web allowed'
      : permissions.web === 'ask' ? 'asks before using the web' : 'no web');
  }
  if (input.containedExecution) parts.push('secrets filtered');
  if (input.browserToolsMode === 'off') parts.push('no browser tools');
  if (input.signalFenceOff) parts.push('can stop any program you own');
  if (input.interactive) parts.push('you drive it in a Claude terminal');
  if (input.nodeName) parts.push(`runs on ${input.nodeName}`);
  if (input.computerUseEnabled && input.computerUseMode) parts.push(`desktop control: ${input.computerUseMode}`);
  return parts.join(' · ');
}

const PERMISSION_WORDS: Record<ToolPermission, string> = {
  allow: 'allowed',
  ask: 'asks first',
  deny: 'blocked',
};

/**
 * Plain-language lines describing the permissions a sidechat inherits from its
 * parent session, for the "Permissions: same as parent" inspector.
 */
export function describePermissionPolicy(policy: SideChatAuthorityPolicy): string[] {
  const permissions = policy.agentToolPermissions;
  const lines = [
    `Reading files: ${PERMISSION_WORDS[permissions.read]}`,
    `Editing files: ${PERMISSION_WORDS[permissions.write]}`,
    `Shell commands: ${PERMISSION_WORDS[permissions.bash]}`,
    `Web access: ${PERMISSION_WORDS[permissions.web]}`,
    `Subagents: ${PERMISSION_WORDS[permissions.task]}`,
    policy.yoloMode ? 'Approvals: actions run without asking' : 'Approvals: asks before acting',
  ];
  if (policy.hardened) lines.push('Sandbox: runs inside the macOS sandbox');
  if (policy.containedExecution) lines.push('Environment: filtered, no inherited secrets');
  if (policy.browserToolsMode === 'off') lines.push('Browser tools: off');
  if (policy.computerUseMode) lines.push(`Computer Use: ${policy.computerUseMode}`);
  if (policy.workspaceNode) lines.push(`Runs on worker: ${policy.workspaceNode}`);
  return lines;
}
