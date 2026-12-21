import { z } from 'zod';

/**
 * The only administrator actions an agent can ask for. Everything here is a closed list: an action name picks
 * a fixed command, and the one value an agent supplies (a folder for Spotlight) is checked character by
 * character before it can reach any command. Nothing outside this file builds an administrator command.
 */

export const ADMIN_ACTION_NODES = ['ct-test-mac', 'windows-pc'] as const;
export type AdminActionNode = (typeof ADMIN_ACTION_NODES)[number];

export const ADMIN_ACTIONS = [
  'macos-auto-updates-off',
  'macos-auto-updates-on',
  'macos-spotlight-exclude-path',
  'macos-restart-log',
  'macos-authrestart',
  'windows-create-harnessmonitor',
  'windows-remove-harnessmonitor',
] as const;
export type AdminAction = (typeof ADMIN_ACTIONS)[number];

const NODE_BY_ACTION: Record<AdminAction, AdminActionNode> = {
  'macos-auto-updates-off': 'ct-test-mac',
  'macos-auto-updates-on': 'ct-test-mac',
  'macos-spotlight-exclude-path': 'ct-test-mac',
  'macos-restart-log': 'ct-test-mac',
  'macos-authrestart': 'ct-test-mac',
  'windows-create-harnessmonitor': 'windows-pc',
  'windows-remove-harnessmonitor': 'windows-pc',
};

/** A login on the test Mac whose password Harness reads from Bitwarden: the user it must be, and the item. */
export interface TestMacLogin { user: string; vaultItem: string }

/** The login on the test Mac that may change system settings. */
export const TEST_MAC_ADMIN: TestMacLogin = { user: 'ctadmin', vaultItem: 'CT testing Mac (cts-macbook-pro)' };

/**
 * The login Harness, Tailscale and Chrome run under on the test Mac. An authenticated restart unlocks the disk for
 * the user whose login it is given and signs that user in, so the restart uses this one (21 Dec 2026: with the
 * administrator's, the Mac came back without these running).
 */
export const TEST_MAC_USER: TestMacLogin = { user: 'suas', vaultItem: 'CT testing Mac - suas login and keychain (cts-macbook-pro)' };

/**
 * Folders on the test Mac Spotlight may be told to skip: the test-run copies, the iPhone-build copies and the
 * projects folder, which are what made the indexer busy on 20 Nov 2026. A folder inside one of these is also fine.
 */
export const SPOTLIGHT_EXCLUDE_ROOTS = [
  '/Users/suas/remote-checks',
  '/Users/suas/remote-ios',
  '/Users/suas/work',
] as const;

const SAFE_PATH = /^\/[A-Za-z0-9._/-]+$/;
const MAX_PATH_LENGTH = 200;

/**
 * Returns the folder in its plain form, or throws a plain message. Letters, numbers, dot, dash, underscore and
 * slash only, so no space, quote, `$`, backtick, `;`, `&`, `|`, glob or newline can ever reach a command line.
 */
export function validateSpotlightPath(value: string): string {
  if (value.length > MAX_PATH_LENGTH) throw new Error('That folder path is too long.');
  if (!SAFE_PATH.test(value)) {
    throw new Error('Give a full folder path that starts with / and uses only letters, numbers, dots, dashes, underscores and slashes.');
  }
  const path = value.length > 1 && value.endsWith('/') ? value.slice(0, -1) : value;
  if (path.includes('//') || path.split('/').some(part => part === '.' || part === '..')) {
    throw new Error('That folder path has an empty, "." or ".." part.');
  }
  if (!SPOTLIGHT_EXCLUDE_ROOTS.some(root => path === root || path.startsWith(`${root}/`))) {
    throw new Error(`Spotlight may only be told to skip folders inside ${SPOTLIGHT_EXCLUDE_ROOTS.join(', ')}.`);
  }
  return path;
}

export const ADMIN_ACTION_NAMES_MESSAGE = `Use one of the allowed administrator actions: ${ADMIN_ACTIONS.join(', ')}.`;

export const AdminActionRequestSchema = z.object({
  node: z.enum(ADMIN_ACTION_NODES, { error: `Use one of the allowed computers: ${ADMIN_ACTION_NODES.join(', ')}.` }),
  action: z.enum(ADMIN_ACTIONS, { error: ADMIN_ACTION_NAMES_MESSAGE }),
  path: z.string().optional(),
}).strict().superRefine((value, context) => {
  if (NODE_BY_ACTION[value.action] !== value.node) {
    context.addIssue({ code: 'custom', path: ['node'], message: `${value.action} runs on ${NODE_BY_ACTION[value.action]}, not on ${value.node}.` });
    return;
  }
  const needsPath = value.action === 'macos-spotlight-exclude-path';
  if (needsPath && value.path === undefined) {
    context.addIssue({ code: 'custom', path: ['path'], message: 'Give the folder Spotlight should skip.' });
  } else if (!needsPath && value.path !== undefined) {
    context.addIssue({ code: 'custom', path: ['path'], message: `${value.action} takes no folder.` });
  } else if (needsPath && value.path !== undefined) {
    try {
      validateSpotlightPath(value.path);
    } catch (error) {
      context.addIssue({ code: 'custom', path: ['path'], message: error instanceof Error ? error.message : 'Invalid folder path.' });
    }
  }
});

export type AdminActionRequest = z.infer<typeof AdminActionRequestSchema>;

export const AdminActionResultSchema = z.object({
  node: z.enum(ADMIN_ACTION_NODES),
  action: z.enum(ADMIN_ACTIONS),
  summary: z.string(),
  /** What a read-only action found, already size-limited. Absent for actions that change something. */
  output: z.string().optional(),
}).strict();
export type AdminActionResult = z.infer<typeof AdminActionResultSchema>;

/** The request when it is on the allow-list, with its folder normalised; otherwise throws the first plain reason it is not. */
export function parseAdminActionRequest(input: unknown): AdminActionRequest {
  const parsed = AdminActionRequestSchema.safeParse(input);
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? ADMIN_ACTION_NAMES_MESSAGE);
  return parsed.data.path === undefined ? parsed.data : { ...parsed.data, path: validateSpotlightPath(parsed.data.path) };
}

/** What James sees on the approval card, and what the agent is told afterwards. */
export function describeAdminAction(request: AdminActionRequest): { ask: string; done: string } {
  switch (request.action) {
    case 'macos-auto-updates-off':
      return {
        ask: 'Turn off automatic macOS update installation on the test Mac? Harness uses the test Mac\'s administrator login from Bitwarden; the agent never sees it.',
        done: 'Automatic macOS update installation is now off on the test Mac.',
      };
    case 'macos-auto-updates-on':
      return {
        ask: 'Turn automatic macOS update installation back on for the test Mac? Harness uses the test Mac\'s administrator login from Bitwarden; the agent never sees it.',
        done: 'Automatic macOS update installation is now on for the test Mac.',
      };
    case 'macos-spotlight-exclude-path':
      return {
        ask: `Tell Spotlight on the test Mac to skip ${request.path}? Harness uses the test Mac's administrator login from Bitwarden; the agent never sees it.`,
        done: `Spotlight on the test Mac now skips ${request.path}.`,
      };
    case 'macos-restart-log':
      return {
        ask: 'Read the test Mac\'s recent restart and FileVault log (the last few days, only lines about restarts, fdesetup and the FileVault unlock screen)? It changes nothing. Harness uses the test Mac\'s administrator login from Bitwarden; the agent never sees it.',
        done: 'Read the recent restart and FileVault log from the test Mac; nothing was changed.',
      };
    case 'macos-authrestart':
      return {
        ask: 'Restart the test Mac now with a FileVault authenticated restart, so it comes back signed in without anyone typing the FileVault password? Anything running on it stops. Harness checks first that the Mac supports it and that the administrator login is a FileVault user, and does not restart if not. It uses the test Mac\'s administrator login from Bitwarden; the agent never sees it.',
        done: 'An authenticated restart was requested on the test Mac. It should come back signed in; check that it is reachable again in a few minutes.',
      };
    case 'windows-create-harnessmonitor':
      return {
        ask: 'Create the standard (non-administrator) Windows account HarnessMonitor on the Windows PC? It runs a task you approved once on that PC.',
        done: 'The standard Windows account HarnessMonitor exists on the Windows PC.',
      };
    case 'windows-remove-harnessmonitor':
      return {
        ask: 'Remove the Windows account HarnessMonitor from the Windows PC? It runs a task you approved once on that PC.',
        done: 'The Windows account HarnessMonitor is gone from the Windows PC.',
      };
  }
}
