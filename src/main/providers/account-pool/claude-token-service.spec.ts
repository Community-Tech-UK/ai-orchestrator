import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProviderAccountProfile } from '../../../shared/types/provider-account.types';
import { CLAUDE_TOKEN_REMINT_LEAD_MS } from './claude-one-year-token';
import { CLAUDE_TOKEN_RETRY_BACKOFF_MS, ClaudeTokenService, describeClaudeMintFailure, type ClaudeTokenServiceDependencies } from './claude-token-service';
import type { ClaudeMintResult } from './claude-token-mint';

const DAY = 86_400_000;
const NOW = 1_800_000_000_000;

function profile(over: Partial<ProviderAccountProfile> = {}): ProviderAccountProfile {
  return {
    id: 'max-a-1a2b', provider: 'claude', label: 'Max A', expectedIdentity: 'a@example.test', expectedAccountKey: null, planLabel: 'max',
    priority: 1, enabled: true, automationPolicy: 'allow-routed', isLegacy: false, signInApprovedAt: 5, createdAt: 1, updatedAt: 1, ...over,
  };
}

function setup(profiles: ProviderAccountProfile[], mint: ClaudeTokenServiceDependencies['mint'] = async () => ({ outcome: 'minted', mintedAt: NOW, expiresAt: NOW + 365 * DAY }), nodes = [
  { id: 'pc', name: 'Windows PC', capabilities: { claudeToken: 1 as const, hasBrowserRuntime: true } },
]) {
  let now = NOW;
  const audit = { record: vi.fn() };
  const notify = vi.fn(() => true);
  const resolveNotice = vi.fn();
  const mintSpy = vi.fn(mint);
  const service = new ClaudeTokenService({
    listProfiles: () => profiles, getProfile: (id) => profiles.find((entry) => entry.id === id) ?? null,
    listNodes: () => nodes as never, mint: mintSpy, audit, notify, resolveNotice, now: () => now,
  });
  return { service, audit, notify, resolveNotice, mint: mintSpy, advance: (ms: number) => { now += ms; } };
}

const due = () => ({ mintedAt: NOW - 340 * DAY, expiresAt: NOW + CLAUDE_TOKEN_REMINT_LEAD_MS - DAY, switchedOver: true });
const fresh = (switchedOver: boolean) => ({ mintedAt: NOW - DAY, expiresAt: NOW + 364 * DAY, switchedOver });
const target = { tool: 'claude' as const, profileId: 'max-a-1a2b', nodeId: 'pc', computerName: 'Windows PC', route: 'A' as const, attemptId: 'repair-1' };

describe('ClaudeTokenService renewal', () => {
  it('mints a replacement for a token inside its 30-day window and records it in the audit log', async () => {
    const { service, mint, audit } = setup([profile({ claudeToken: due() })]);
    await service.renewDue();
    expect(mint).toHaveBeenCalledExactlyOnceWith({ profileId: 'max-a-1a2b', account: 'Max A', expectedIdentity: 'a@example.test', nodeId: 'pc', computerName: 'Windows PC' });
    expect(audit.record.mock.calls.map(([use]) => use.outcome)).toEqual(['approved', 'succeeded']);
    expect(audit.record.mock.calls[0]![0]).toMatchObject({ tool: 'claude', route: 'A', computer: 'Windows PC' });
  });

  it('leaves a token that is not due, and an account with no token, alone', async () => {
    const { service, mint } = setup([profile({ claudeToken: fresh(true) }), profile({ id: 'max-b-1a2b', priority: 2 })]);
    await service.renewDue();
    expect(mint).not.toHaveBeenCalled();
  });

  it('never mints for a live-test stand-in account, which has no real sign-in', async () => {
    const { service, mint } = setup([profile({ id: 'livetest-stand-in--a1' })]);
    expect(await service.mintFor('livetest-stand-in--a1', 'pc', { kind: 'repair', id: 'repair-1' }))
      .toEqual({ outcome: 'failed', reason: 'not_approved' });
    expect(mint).not.toHaveBeenCalled();
  });

  it('never mints for an account that borrows a sign-in of this computer in a live-test copy', async () => {
    const { service, mint } = setup([profile({ id: 'ltshared--work-1a2b', claudeToken: due() })]);
    expect(await service.mintFor('ltshared--work-1a2b', 'pc', { kind: 'repair', id: 'repair-1' }))
      .toEqual({ outcome: 'failed', reason: 'not_approved' });
    await service.renewDue();
    expect(mint).not.toHaveBeenCalled();
  });

  it('does not renew for an account without the standing approval', async () => {
    const { service, mint } = setup([profile({ claudeToken: due(), signInApprovedAt: undefined })]);
    await service.renewDue();
    expect(mint).not.toHaveBeenCalled();
  });

  it('tells James once, with the reason and the end date, when a replacement fails, and not again', async () => {
    const { service, notify, advance, mint } = setup([profile({ claudeToken: due() })], async () => ({ outcome: 'failed', reason: 'vault_locked' }));
    await service.renewDue();
    expect(notify).toHaveBeenCalledOnce();
    const body = (notify.mock.calls[0] as unknown as [{ body: string }])[0].body;
    expect(body).toContain('Max A');
    expect(body).toContain('could not replace it: the password vault is locked');
    expect(body).toMatch(/ends on \d+ \w+ 20\d\d/);
    advance(CLAUDE_TOKEN_RETRY_BACKOFF_MS[0]! + 1);
    await service.renewDue();
    expect(mint).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenCalledOnce();
  });

  it('backs off after a failure so a login is never repeated in a loop', async () => {
    const { service, mint, advance } = setup([profile({ claudeToken: due() })], async () => ({ outcome: 'failed', reason: 'mint_timed_out' }));
    await service.renewDue();
    await service.renewDue();
    expect(mint).toHaveBeenCalledOnce();
    advance(CLAUDE_TOKEN_RETRY_BACKOFF_MS[0]! - 1);
    await service.renewDue();
    expect(mint).toHaveBeenCalledOnce();
    advance(2);
    await service.renewDue();
    expect(mint).toHaveBeenCalledTimes(2);
  });

  it('raises the needs-you message of the step that stopped it, and clears it once a mint succeeds', async () => {
    let result: ClaudeMintResult = { outcome: 'needs-you', cause: 'claude-browser-signed-out', message: 'The browser on Windows PC is signed out of Claude.' };
    const { service, notify, resolveNotice, advance } = setup([profile({ claudeToken: due() })], async () => result);
    await service.renewDue();
    expect(notify).toHaveBeenCalledOnce();
    result = { outcome: 'minted', mintedAt: NOW, expiresAt: NOW + 365 * DAY };
    advance(CLAUDE_TOKEN_RETRY_BACKOFF_MS[0]! + 1);
    await service.renewDue();
    expect(resolveNotice).toHaveBeenCalledWith('sign-in-needs-you:claude:max-a-1a2b:claude-browser-signed-out');
  });

  it('never puts a token-shaped string in a message', async () => {
    const { service, notify } = setup([profile({ claudeToken: due() })], async () => ({ outcome: 'needs-you', cause: 'x', message: 'oops sk-ant-oat01-placeholderplaceholderplaceholder' }));
    await service.renewDue();
    expect(JSON.stringify(notify.mock.calls)).not.toContain('sk-ant-oat01');
  });
});

describe('ClaudeTokenService schedule', () => {
  afterEach(() => vi.useRealTimers());

  it('checks a minute after start and then every hour, and stops cleanly', async () => {
    vi.useFakeTimers();
    const { service, mint } = setup([profile({ claudeToken: due() })], async () => ({ outcome: 'failed', reason: 'mint_timed_out' }));
    service.start();
    await vi.advanceTimersByTimeAsync(59_000);
    expect(mint).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(mint).toHaveBeenCalledOnce();
    service.stop();
    await vi.advanceTimersByTimeAsync(3 * 3_600_000);
    expect(mint).toHaveBeenCalledOnce();
  });
});

describe('ClaudeTokenService mint rules', () => {
  it.each<[string, Partial<ProviderAccountProfile>]>([
    ['not enabled', { enabled: false }],
    ['never-use', { automationPolicy: 'disabled' }],
    ['manual-only', { automationPolicy: 'manual-only' }],
    ['the default sign-in', { isLegacy: true, id: 'legacy' }],
    ['no standing approval', { signInApprovedAt: undefined }],
  ])('refuses an account that is %s, and writes nothing to the audit log', async (_name, over) => {
    const { service, mint, audit } = setup([profile(over)]);
    expect(await service.mintFor(over.id ?? 'max-a-1a2b', undefined, { kind: 'repair', id: 'r' })).toEqual({ outcome: 'failed', reason: 'not_approved' });
    expect(mint).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('refuses when no connected computer has the policy and a browser, and prefers the computer it was asked about', async () => {
    const none = setup([profile()], undefined, [{ id: 'mac', name: 'Test Mac', capabilities: { hasBrowserRuntime: true } as never }]);
    expect(await none.service.mintFor('max-a-1a2b', undefined, { kind: 'repair', id: 'r' })).toEqual({ outcome: 'failed', reason: 'no_browser_computer' });

    const two = setup([profile()], undefined, [
      { id: 'pc', name: 'Windows PC', capabilities: { claudeToken: 1, hasBrowserRuntime: true } as never },
      { id: 'mac', name: 'Test Mac', capabilities: { claudeToken: 1, hasBrowserRuntime: true } as never },
    ]);
    await two.service.mintFor('max-a-1a2b', 'mac', { kind: 'repair', id: 'r' });
    expect(two.mint).toHaveBeenCalledWith(expect.objectContaining({ nodeId: 'mac' }));
  });

  it('runs one mint per account at a time', async () => {
    let release: (result: ClaudeMintResult) => void = () => undefined;
    const { service, mint } = setup([profile()], () => new Promise((resolve) => { release = resolve; }));
    const first = service.mintFor('max-a-1a2b', undefined, { kind: 'repair', id: 'a' });
    expect(await service.mintFor('max-a-1a2b', undefined, { kind: 'repair', id: 'b' })).toEqual({ outcome: 'failed', reason: 'already_running' });
    release({ outcome: 'minted', mintedAt: NOW, expiresAt: NOW + 365 * DAY });
    await first;
    expect(mint).toHaveBeenCalledOnce();
  });

  it('does not mint when the audit record cannot be written', async () => {
    const { service, mint, audit } = setup([profile()]);
    audit.record.mockImplementation(() => { throw new Error('disk full'); });
    await expect(service.mintFor('max-a-1a2b', undefined, { kind: 'repair', id: 'a' })).rejects.toThrow('disk full');
    expect(mint).not.toHaveBeenCalled();
  });
});

describe('ClaudeTokenService repair loop executor', () => {
  it('mints for an account that has no token yet', async () => {
    const { service, mint } = setup([profile()]);
    expect(await service.executor.run(target)).toEqual({ outcome: 'succeeded' });
    expect(mint).toHaveBeenCalledOnce();
  });

  it('asks James to switch a ready token on, and does not mint another', async () => {
    const { service, mint } = setup([profile({ claudeToken: fresh(false) })]);
    expect(await service.executor.run(target)).toMatchObject({ outcome: 'needs-you', cause: 'token-not-switched-on' });
    expect(mint).not.toHaveBeenCalled();
  });

  it('says which computer lacks the worker policy when a switched-on token is not reaching it', async () => {
    const { service } = setup([profile({ claudeToken: fresh(true) })]);
    expect(await service.executor.run(target)).toMatchObject({ outcome: 'needs-you', cause: 'worker-not-set-up' });
  });

  it('turns a failed mint into a failed repair with its reason', async () => {
    const { service } = setup([profile()], async () => ({ outcome: 'failed', reason: 'mint_timed_out' }));
    expect(await service.executor.run(target)).toEqual({ outcome: 'failed', reason: 'mint_timed_out' });
  });

  it('is for Claude only', async () => {
    const { service, mint } = setup([profile()]);
    expect(await service.executor.run({ ...target, tool: 'cursor' })).toEqual({ outcome: 'failed', reason: 'no_route_for_tool' });
    expect(mint).not.toHaveBeenCalled();
  });
});

describe('describeClaudeMintFailure', () => {
  it('has plain words for every reason the vault and worker can give, and a safe default', () => {
    for (const reason of ['vault_locked', 'mint_timed_out', 'worker_executable_unavailable', 'browser_unavailable', 'code_not_shown']) {
      expect(describeClaudeMintFailure(reason)).not.toMatch(/_/);
    }
    expect(describeClaudeMintFailure('something_new')).toBe('it stopped for a reason Harness could not name');
  });
});
