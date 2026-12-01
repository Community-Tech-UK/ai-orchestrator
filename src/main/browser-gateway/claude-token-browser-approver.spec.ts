import { describe, expect, it, vi } from 'vitest';
import type { BrowserElementCandidate } from '@contracts/types/browser';
import { claudeCodeFromCallbackAddress, createClaudeTokenBrowserApprover, type ClaudeApproverGateway } from './claude-token-browser-approver';

const allowed = <T>(data: T) => ({ decision: 'allowed' as const, outcome: 'succeeded' as const, data });
const candidate = (over: Partial<BrowserElementCandidate>): BrowserElementCandidate => ({ selector: '#x', tagName: 'div', ...over });
const AUTHORIZE = candidate({ selector: '#authorize', tagName: 'button', role: 'button', accessibleName: 'Authorize' });
const EMAIL = candidate({ selector: '#who', text: 'Signed in as A@Example.test' });

function setup(pages: Record<string, BrowserElementCandidate[]>, over: Partial<ClaudeApproverGateway> = {}, address: () => string | null = () => null) {
  let t = 0;
  const gateway: ClaudeApproverGateway = {
    findOrOpen: vi.fn(async () => allowed({ profileId: 'existing-tab:pc', targetId: 'tab-1' })),
    queryElements: vi.fn(async (request) => allowed(pages[request.query] ?? [])),
    click: vi.fn(async () => allowed(null)),
    closeTab: vi.fn(async () => allowed(null)),
    readTabUrl: vi.fn(address),
    ...over,
  };
  const approver = createClaudeTokenBrowserApprover({ gateway, waitMs: 3, pollMs: 1, now: () => t, sleep: async () => { t += 1; } });
  const input = { url: 'https://claude.ai/oauth/authorize?x=1', nodeId: 'pc', computerName: 'Windows PC', expectedIdentity: 'a@example.test', signal: new AbortController().signal };
  return { gateway, approver, input };
}

describe('Claude token browser approver', () => {
  it('approves once the page shows the exact account and an Authorize button, and keeps the tab until released', async () => {
    const { gateway, approver, input } = setup({ Authorize: [AUTHORIZE], 'a@example.test': [EMAIL] });
    expect(await approver.approve(input)).toEqual({ outcome: 'approved' });
    expect(gateway.findOrOpen).toHaveBeenCalledExactlyOnceWith({ url: input.url, nodeId: 'pc' });
    expect(gateway.click).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ selector: '#authorize' }));
    expect(gateway.closeTab).not.toHaveBeenCalled();
    await approver.release('pc');
    await approver.release('pc');
    expect(gateway.closeTab).toHaveBeenCalledExactlyOnceWith({ profileId: 'existing-tab:pc', targetId: 'tab-1' });
  });

  it('does not click when the page does not show the expected account', async () => {
    const { gateway, approver, input } = setup({ Authorize: [AUTHORIZE], 'a@example.test': [] });
    expect(await approver.approve(input)).toMatchObject({ outcome: 'needs-you', cause: 'claude-account-not-confirmed' });
    expect(gateway.click).not.toHaveBeenCalled();
    expect(gateway.closeTab).toHaveBeenCalledOnce();
  });

  it('does not click a disabled button or something that is not an Authorize button', async () => {
    const { gateway, approver, input } = setup({ Authorize: [{ ...AUTHORIZE, disabled: true }, candidate({ tagName: 'p', text: 'Authorize later' })], 'a@example.test': [EMAIL] });
    expect(await approver.approve(input)).toEqual({ outcome: 'failed', reason: 'approve_button_not_found' });
    expect(gateway.click).not.toHaveBeenCalled();
  });

  it('says the browser is signed out when it shows a sign-in page instead', async () => {
    const { approver, input } = setup({ 'Log in': [candidate({ tagName: 'button', text: 'Log in' })] });
    expect(await approver.approve(input)).toMatchObject({ outcome: 'needs-you', cause: 'claude-browser-signed-out' });
  });

  it('asks James when the gateway needs a decision for opening or clicking', async () => {
    const open = setup({}, { findOrOpen: async () => ({ decision: 'requires_user', outcome: 'not_run', data: null }) });
    expect(await open.approver.approve(open.input)).toMatchObject({ outcome: 'needs-you', cause: 'claude-browser-approval' });
    const click = setup({ Authorize: [AUTHORIZE], 'a@example.test': [EMAIL] }, { click: async () => ({ decision: 'requires_user', outcome: 'not_run', data: null }) });
    expect(await click.approver.approve(click.input)).toMatchObject({ outcome: 'needs-you', cause: 'claude-browser-approval' });
  });

  it('fails plainly when the browser cannot be reached', async () => {
    const { approver, input } = setup({}, { findOrOpen: async () => ({ decision: 'denied', outcome: 'not_run', data: null }) });
    expect(await approver.approve(input)).toEqual({ outcome: 'failed', reason: 'browser_unavailable' });
  });

  it('reads the code the approval page shows from the tab\'s own address, privately', async () => {
    const CALLBACK = 'https://platform.claude.com/oauth/code/callback?code=abcdefgh1234&state=statevalue5678';
    let current: string | null = 'https://claude.ai/oauth/authorize?x=1';
    const { approver, input } = setup({ Authorize: [AUTHORIZE], 'a@example.test': [EMAIL] }, {}, () => current);
    await approver.approve(input);
    const reading = approver.readCode({ nodeId: 'pc', signal: new AbortController().signal });
    current = CALLBACK;
    expect(await reading).toEqual({ outcome: 'code', code: 'abcdefgh1234#statevalue5678' });
  });

  it('gives up when the page never shows a code, and cannot read one before an approval', async () => {
    const { approver, input } = setup({ Authorize: [AUTHORIZE], 'a@example.test': [EMAIL] }, {}, () => 'https://claude.ai/oauth/authorize?x=1');
    expect(await approver.readCode({ nodeId: 'pc', signal: new AbortController().signal })).toEqual({ outcome: 'failed', reason: 'browser_unavailable' });
    await approver.approve(input);
    expect(await approver.readCode({ nodeId: 'pc', signal: new AbortController().signal })).toEqual({ outcome: 'failed', reason: 'code_not_shown' });
  });
});

describe('claudeCodeFromCallbackAddress', () => {
  it('takes the code and state from the callback page of a Claude site only', () => {
    expect(claudeCodeFromCallbackAddress('https://platform.claude.com/oauth/code/callback?code=abcdefgh1234&state=s1234567')).toBe('abcdefgh1234#s1234567');
    expect(claudeCodeFromCallbackAddress('https://claude.ai/oauth/code/callback?code=abcdefgh1234')).toBe('abcdefgh1234');
  });

  it.each([
    'https://evil.example/oauth/code/callback?code=abcdefgh1234',
    'http://claude.ai/oauth/code/callback?code=abcdefgh1234',
    'https://claude.ai.evil.example/oauth/code/callback?code=abcdefgh1234',
    'https://claude.ai/other/page?code=abcdefgh1234',
    'https://claude.ai/oauth/code/callback',
    'https://claude.ai/oauth/code/callback?code=short',
    'https://claude.ai/oauth/code/callback?code=abc%20def%20ghi%20jkl',
    'not an address',
    null,
  ])('ignores %s', (address) => {
    expect(claudeCodeFromCallbackAddress(address)).toBeNull();
  });
});
