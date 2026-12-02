/**
 * What differs between tools in a native device login: where the person approves it, and how the tool's own printed
 * prompt is read. Everything else (ownership, expiry, delivery, identity check, cleanup) is the one shared service.
 *
 * A parser returns `null` while the prompt is still arriving, and a prompt only once the whole of it has been read. A
 * prompt that names any address other than the flow's own is refused by the service, never passed on.
 */

export interface NativeLoginPrompt {
  /** The address the tool printed. The service refuses anything but the flow's `deviceUrl`. */
  url: string;
  code: string;
  /** How long the tool says the code lasts. */
  minutes: number;
}

export type NativeLoginProvider = 'codex' | 'copilot';

export interface NativeLoginFlow {
  provider: NativeLoginProvider;
  /** The one page the code may be entered on. */
  deviceUrl: string;
  /** The address to open in the browser so that page shows its code boxes without an account picker in the way. */
  browserUrl: string;
  /** Reads the tool's printed output with terminal control characters already removed. */
  parsePrompt(plainOutput: string): NativeLoginPrompt | null;
}

/** Pinned source: openai/codex rust-v0.169.0 login/src/device_code_auth.rs:136-163. Display spelling is preserved. */
export const CODEX_LOGIN_FLOW: NativeLoginFlow = {
  provider: 'codex',
  deviceUrl: 'https://auth.openai.com/codex/device',
  browserUrl: 'https://auth.openai.com/codex/device',
  parsePrompt(plain) {
    const match = /1\. Open this link in your browser and sign in to your account\n[ \t]+(\S+)\n\s*2\. Enter this one-time code \(expires in (\d+) minutes\)\n[ \t]+([^\n]+)\n/.exec(plain);
    return match ? { url: match[1], code: match[3].trim(), minutes: Number(match[2]) } : null;
  },
};

/**
 * GitHub Copilot CLI's device flow (`copilot login --device-code`). Wording checked against a real run of copilot
 * 1.0.118 on 2 December ("To authenticate, visit https://github.com/login/device and enter code 7635-0972", on stdout
 * with no terminal). The tool prints no lifetime, so GitHub's device-code lifetime of 15 minutes is used.
 */
export const COPILOT_LOGIN_FLOW: NativeLoginFlow = {
  provider: 'copilot',
  deviceUrl: 'https://github.com/login/device',
  // GitHub's own account picker links here once an account is chosen: the page then shows "Signed in as" and the boxes.
  browserUrl: 'https://github.com/login/device?skip_account_picker=true',
  parsePrompt(plain) {
    const match = /To authenticate, visit (\S+) and enter code (\S+)[ \t]*\n/.exec(plain);
    return match ? { url: match[1], code: match[2].replace(/[.,]$/, ''), minutes: 15 } : null;
  },
};

export const NATIVE_LOGIN_FLOWS: Readonly<Record<NativeLoginProvider, NativeLoginFlow>> = {
  codex: CODEX_LOGIN_FLOW,
  copilot: COPILOT_LOGIN_FLOW,
};

/** The one website a provider's code may be entered on, as a browser origin. */
export function nativeLoginOrigin(provider: NativeLoginProvider): string {
  return new URL(NATIVE_LOGIN_FLOWS[provider].deviceUrl).origin;
}

export function isNativeLoginOrigin(origin: string): boolean {
  return (Object.keys(NATIVE_LOGIN_FLOWS) as NativeLoginProvider[]).some(provider => nativeLoginOrigin(provider) === origin);
}
