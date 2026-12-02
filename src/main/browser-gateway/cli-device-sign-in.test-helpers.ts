import { vi } from 'vitest';
import type { BrowserAuditEntryInput } from './browser-audit-store';
import { CliDeviceSignInCustody, type DeviceSignInOwner } from './cli-device-sign-in-custody';
import type { CliDeviceSignInRunner, CliSignInProcess } from './cli-device-sign-in-runner';

/** An obvious placeholder, never a real code. */
export const PLACEHOLDER_CODE = 'AAAA-0000';
export const EXPECTED_ACCOUNT = 'expected-user';
export const OWNER: DeviceSignInOwner = { sessionId: 'session-1', generation: 'generation-1' };
export const GITHUB_PAGE = { origin: 'https://github.com', path: '/login/device', account: EXPECTED_ACCOUNT };

export class FakeSignInProcess implements CliSignInProcess {
  killed = false;
  private readonly outputs: ((text: string) => void)[] = [];
  private readonly exits: ((code: number | null) => void)[] = [];
  onOutput(listener: (text: string) => void): void { this.outputs.push(listener); }
  onExit(listener: (code: number | null) => void): void { this.exits.push(listener); }
  kill(): void { this.killed = true; }
  print(text: string): void { for (const listener of this.outputs) listener(text); }
  exit(code: number | null): void { for (const listener of this.exits) listener(code); }
}

export interface CustodyFixture {
  custody: CliDeviceSignInCustody;
  process: FakeSignInProcess;
  runner: { start: ReturnType<typeof vi.fn>; run: ReturnType<typeof vi.fn> };
  audit: BrowserAuditEntryInput[];
  setting: { account: string };
  ownerCurrent: { value: boolean };
  clock: { now: number };
}

/** Real custody over a fake command runner, so nothing starts a real tool. */
export function createCustodyFixture(accountCheck: () => Promise<string> = async () => `${EXPECTED_ACCOUNT}\n`): CustodyFixture {
  const process = new FakeSignInProcess();
  const audit: BrowserAuditEntryInput[] = [];
  const setting = { account: EXPECTED_ACCOUNT };
  const ownerCurrent = { value: true };
  const clock = { now: 1_000_000 };
  const run = vi.fn(async (_command: string, args: readonly string[]) => (args[0] === 'auth' ? '' : accountCheck()));
  const runner = { start: vi.fn(() => process), run };
  const custody = new CliDeviceSignInCustody({
    runner: runner as unknown as CliDeviceSignInRunner,
    isOwnerCurrent: () => ownerCurrent.value,
    expectedAccount: () => setting.account,
    audit: { record: (entry) => { audit.push(entry); return {} as never; } },
    now: () => clock.now,
  });
  return { custody, process, runner, audit, setting, ownerCurrent, clock };
}

/** Starts a sign-in and has the fake tool print its code in two pieces, as a real stream might. */
export async function startWithCode(fixture: CustodyFixture, code = PLACEHOLDER_CODE) {
  const started = fixture.custody.start('github', OWNER);
  fixture.process.print(`\n! First copy your one-time code: ${code.slice(0, 3)}`);
  fixture.process.print(`${code.slice(3)}\nOpen this URL to continue in your web browser: https://github.com/login/device\n`);
  return started;
}
