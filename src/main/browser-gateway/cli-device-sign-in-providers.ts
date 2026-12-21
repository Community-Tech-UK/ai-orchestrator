/**
 * Command-line tools whose device sign-in an agent may start, one entry per tool. Everything the custody and the
 * browser fill need to know about a tool lives here, so a new tool is data, not a new code path.
 *
 * Nothing here is chosen by the agent: it names a provider, never a command, a page or an account.
 */

export type CliDeviceSignInProviderId = 'github';
/** The setting that holds the account James allowed. Empty means the power is off. */
export type CliDeviceSignInAccountSetting = 'agentDeviceSignInGithubAccount';

export interface CliDeviceSignInProvider {
  id: CliDeviceSignInProviderId;
  accountSetting: CliDeviceSignInAccountSetting;
  /** The tool's own sign-in command. It prints the one-time code, then waits for the person to enter it in a browser. */
  login: { command: string; args: readonly string[]; env: Readonly<Record<string, string>> };
  /** Finds the code in the tool's output. Group 1 is the code. */
  codePattern: RegExp;
  /** The only page that may receive the code: exact origin and exact path. */
  devicePage: { origin: string; path: string };
  /** One selector per code character, in order. The separator in the printed code is not typed. */
  codeInputs: readonly string[];
  /** Runs in the page and returns the account it is signed in as. Fixed text, never supplied by an agent. */
  pageAccountExpression: string;
  /** Prints the account the tool is now signed in as, to standard output. */
  accountCheck: { command: string; args: readonly string[] };
  /** Removes a sign-in that landed on the wrong account. The account name is added as the last argument. */
  signOut: { command: string; args: readonly string[] };
  /** Account names this tool can have, so a name read from the tool is safe to pass back as an argument. */
  accountPattern: RegExp;
}

export const CLI_DEVICE_SIGN_IN_PROVIDERS: Readonly<Record<CliDeviceSignInProviderId, CliDeviceSignInProvider>> = {
  github: {
    id: 'github',
    accountSetting: 'agentDeviceSignInGithubAccount',
    login: {
      command: 'gh',
      // `--clipboard=false` keeps the code off the machine's clipboard, where any program could read it.
      args: ['auth', 'login', '--web', '--clipboard=false', '--hostname', 'github.com', '--git-protocol', 'https', '--skip-ssh-key'],
      env: { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' },
    },
    codePattern: /\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/,
    devicePage: { origin: 'https://github.com', path: '/login/device' },
    // GitHub displays the separator in its own read-only input at index 4.
    codeInputs: [0, 1, 2, 3, 5, 6, 7, 8].map(index => `#user-code-${index}`),
    pageAccountExpression: `document.querySelector('meta[name="user-login"]')?.content ?? ''`,
    accountCheck: { command: 'gh', args: ['api', 'user', '--jq', '.login'] },
    signOut: { command: 'gh', args: ['auth', 'logout', '--hostname', 'github.com', '--user'] },
    accountPattern: /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/,
  },
};

export function getCliDeviceSignInProvider(id: string): CliDeviceSignInProvider | undefined {
  return Object.hasOwn(CLI_DEVICE_SIGN_IN_PROVIDERS, id) ? CLI_DEVICE_SIGN_IN_PROVIDERS[id as CliDeviceSignInProviderId] : undefined;
}

/** Account names compare without regard to case, as GitHub's do. */
export function sameDeviceSignInAccount(left: string, right: string): boolean {
  return left.length > 0 && left.toLowerCase() === right.toLowerCase();
}
