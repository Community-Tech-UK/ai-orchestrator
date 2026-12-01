import { describe, expect, it, vi } from 'vitest';
import { ClaudeTokenMintRegistry } from '../../remote-node/claude-token-mint-registry';
import type { ClaudeTokenMintView } from '../../remote-node/claude-token-rpc';
import { COORDINATOR_TO_NODE } from '../../remote-node/worker-node-rpc';
import { mintClaudeToken, type ClaudeMintDependencies, type ClaudeTokenBrowserApprover } from './claude-token-mint';

const T0 = Date.now();
const TOKEN = 'sk-ant-oat01-placeholderplaceholderplaceholder';
const MINT = '11111111-1111-4111-8111-111111111111';
const URL_TEXT = 'https://claude.ai/oauth/authorize?code=true&state=placeholder';
const INPUT = { profileId: 'max-a-1a2b', account: 'Max A', expectedIdentity: 'a@example.test', nodeId: 'pc', computerName: 'Windows PC' };

function view(state: ClaudeTokenMintView['state'], extra: Partial<ClaudeTokenMintView> = {}): ClaudeTokenMintView {
  return { mintId: MINT, state, ...extra };
}

function setup(over: {
  script?: (method: string, params: unknown, registry: ClaudeTokenMintRegistry) => ClaudeTokenMintView;
  approver?: Partial<ClaudeTokenBrowserApprover>;
  encrypted?: boolean;
  saveFails?: boolean;
} = {}) {
  const registry = new ClaudeTokenMintRegistry();
  const rpcs: { method: string; params: unknown }[] = [];
  let reads = 0;
  const lease = () => true;
  const approver: ClaudeTokenBrowserApprover = {
    approve: vi.fn(async () => ({ outcome: 'approved' as const })),
    readCode: vi.fn(async () => ({ outcome: 'code' as const, code: 'abcdefgh1234' })),
    release: vi.fn(async () => undefined),
    ...over.approver,
  };
  const script = over.script ?? ((method, _params, reg) => {
    if (method === COORDINATOR_TO_NODE.CLAUDE_TOKEN_MINT_START) return view('starting');
    if (method === COORDINATOR_TO_NODE.CLAUDE_TOKEN_MINT_READ) {
      reads += 1;
      if (reads === 1) return view('awaiting_approval', { authorizeUrl: URL_TEXT });
      // After the approval the worker's command prints the token and delivers it on its own request.
      reg.receive('pc', { mintId: MINT, token: TOKEN }, lease);
      return view('delivering');
    }
    return view('done');
  });
  const store = { read: vi.fn(async () => { if (over.saveFails) throw Object.assign(new Error('Credential vault is locked'), { code: 'vault_locked' }); return null; }), save: vi.fn(async (input: { token: string; mintedAt: number }) => {
    if (over.saveFails) throw Object.assign(new Error('Credential vault is locked'), { code: 'vault_locked' });
    return { mintedAt: input.mintedAt, expiresAt: input.mintedAt + 365 * 86_400_000 };
  }) };
  const recordToken = vi.fn();
  const deps: ClaudeMintDependencies = {
    node: {
      captureConfidentialConnection: () => (over.encrypted === false ? null : lease),
      sendRpc: async (_nodeId, method, params) => { rpcs.push({ method, params }); return script(method, params, registry); },
    },
    mints: registry, approver, store, recordToken,
    now: () => T0, newMintId: () => MINT, pollMs: 1, sleep: async () => undefined,
  };
  return { deps, registry, rpcs, approver, store, recordToken };
}

describe('mintClaudeToken', () => {
  it('starts the command, approves in the browser, stores the token and records only its dates', async () => {
    const { deps, rpcs, approver, store, recordToken } = setup();
    const result = await mintClaudeToken(deps, INPUT);
    expect(result).toEqual({ outcome: 'minted', mintedAt: T0, expiresAt: T0 + 365 * 86_400_000 });
    expect(approver.approve).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ url: URL_TEXT, nodeId: 'pc', expectedIdentity: 'a@example.test' }));
    expect(store.save).toHaveBeenCalledExactlyOnceWith({ profileId: 'max-a-1a2b', account: 'Max A (a@example.test)', token: TOKEN, mintedAt: T0 });
    expect(recordToken).toHaveBeenCalledExactlyOnceWith('max-a-1a2b', { mintedAt: T0, expiresAt: expect.any(Number) });
    expect(JSON.stringify([rpcs, recordToken.mock.calls])).not.toContain(TOKEN);
    expect(rpcs[0]).toEqual({ method: COORDINATOR_TO_NODE.CLAUDE_TOKEN_MINT_START, params: { mintId: MINT, profileId: 'max-a-1a2b' } });
    expect(rpcs.at(-1)!.method).toBe(COORDINATOR_TO_NODE.CLAUDE_TOKEN_MINT_CANCEL);
    expect(approver.release).toHaveBeenCalledExactlyOnceWith('pc');
  });

  it('refuses without an encrypted connection and sends nothing to the worker', async () => {
    const { deps, rpcs } = setup({ encrypted: false });
    expect(await mintClaudeToken(deps, INPUT)).toMatchObject({ outcome: 'needs-you', cause: 'encrypted-connection' });
    expect(rpcs).toHaveLength(0);
  });

  it('refuses an account whose email is not known, so a token cannot be tied to the wrong person', async () => {
    const { deps, rpcs } = setup();
    expect(await mintClaudeToken(deps, { ...INPUT, expectedIdentity: null })).toMatchObject({ outcome: 'needs-you', cause: 'account-identity-unknown' });
    expect(rpcs).toHaveLength(0);
  });

  it('passes the browser approver\'s needs-you straight through and cancels the command', async () => {
    const { deps, rpcs } = setup({ approver: { approve: async () => ({ outcome: 'needs-you', cause: 'claude-browser-signed-out', message: 'The browser is signed out.' }) } });
    expect(await mintClaudeToken(deps, INPUT)).toEqual({ outcome: 'needs-you', cause: 'claude-browser-signed-out', message: 'The browser is signed out.' });
    expect(rpcs.at(-1)!.method).toBe(COORDINATOR_TO_NODE.CLAUDE_TOKEN_MINT_CANCEL);
  });

  it('types a code the approval page shows into the waiting command (browser to command)', async () => {
    let step = 0;
    const { deps, rpcs, approver } = setup({
      script: (method, _params, reg) => {
        if (method === COORDINATOR_TO_NODE.CLAUDE_TOKEN_MINT_START) return view('starting');
        if (method === COORDINATOR_TO_NODE.CLAUDE_TOKEN_MINT_CODE) { reg.receive('pc', { mintId: MINT, token: TOKEN }, () => true); return view('delivering'); }
        if (method === COORDINATOR_TO_NODE.CLAUDE_TOKEN_MINT_READ) { step += 1; return step === 1 ? view('awaiting_approval', { authorizeUrl: URL_TEXT }) : view('awaiting_code'); }
        return view('done');
      },
    });
    expect((await mintClaudeToken(deps, INPUT)).outcome).toBe('minted');
    expect(approver.readCode).toHaveBeenCalledOnce();
    expect(rpcs.find((rpc) => rpc.method === COORDINATOR_TO_NODE.CLAUDE_TOKEN_MINT_CODE)!.params).toEqual({ mintId: MINT, code: 'abcdefgh1234' });
  });

  it('fails plainly when the page asks for a code that cannot be found', async () => {
    let step = 0;
    const { deps, approver } = setup({
      script: (method) => method === COORDINATOR_TO_NODE.CLAUDE_TOKEN_MINT_READ
        ? (++step === 1 ? view('awaiting_approval', { authorizeUrl: URL_TEXT }) : view('awaiting_code')) : view('starting'),
      approver: { readCode: async () => ({ outcome: 'failed', reason: 'code_not_shown' }) },
    });
    expect(await mintClaudeToken(deps, INPUT)).toEqual({ outcome: 'failed', reason: 'code_not_shown' });
    expect(approver.release).toHaveBeenCalledOnce();
  });

  it('reports the worker\'s own failure as a fixed reason', async () => {
    const { deps } = setup({ script: (method) => method === COORDINATOR_TO_NODE.CLAUDE_TOKEN_MINT_START ? view('starting') : view('failed', { error: 'process_failed' }) });
    expect(await mintClaudeToken(deps, INPUT)).toEqual({ outcome: 'failed', reason: 'worker_process_failed' });
  });

  it('checks the vault before starting, so a token is never printed with nowhere to keep it', async () => {
    const { deps, rpcs, store } = setup({ saveFails: true });
    expect(await mintClaudeToken(deps, INPUT)).toEqual({ outcome: 'failed', reason: 'vault_locked' });
    expect(rpcs).toHaveLength(0);
    expect(store.save).not.toHaveBeenCalled();
  });

  it('reports a vault failure while saving by its fixed code, never as text', async () => {
    const { deps, store } = setup();
    store.save.mockRejectedValueOnce(Object.assign(new Error('Credential vault is locked (no BW_SESSION)'), { code: 'vault_locked' }));
    expect(await mintClaudeToken(deps, INPUT)).toEqual({ outcome: 'failed', reason: 'vault_locked' });
  });

  it('stops waiting at the deadline', async () => {
    let now = T0;
    const { deps } = setup({ script: (method) => method === COORDINATOR_TO_NODE.CLAUDE_TOKEN_MINT_START ? view('starting') : view('awaiting_approval') });
    deps.now = () => now;
    deps.sleep = async () => { now += 120_000; };
    expect(await mintClaudeToken(deps, INPUT)).toEqual({ outcome: 'failed', reason: 'mint_timed_out' });
  });
});
