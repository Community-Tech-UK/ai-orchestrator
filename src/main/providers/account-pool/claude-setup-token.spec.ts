import { describe, expect, it, vi } from 'vitest';
import { ClaudeSetupTokenService, CLAUDE_SETUP_TOKEN_LIFETIME_MS, type SetupTokenProcess } from './claude-setup-token';

const TOKEN = 'sk-ant-oat01-placeholderplaceholderplaceholder';
const URL_TEXT = 'https://claude.ai/oauth/authorize?code=true&client_id=placeholder&state=placeholder';
const MINT = '11111111-1111-4111-8111-111111111111';
const MINT_2 = '22222222-2222-4222-8222-222222222222';

function fakeProcess() {
  let data: (text: string) => void = () => undefined;
  let exit: () => void = () => undefined;
  const child: SetupTokenProcess & { written: string[]; killed: number; print(text: string): void; end(): void } = {
    written: [], killed: 0,
    onData: (listener) => { data = listener; },
    onExit: (listener) => { exit = listener; },
    write(text) { this.written.push(text); },
    kill() { this.killed += 1; },
    print(text) { data(text); },
    end() { exit(); },
  };
  return child;
}

function setup(over: { deliver?: (mintId: string, token: string, signal: AbortSignal) => Promise<void>; spawn?: () => SetupTokenProcess } = {}) {
  const child = fakeProcess();
  let fire: () => void = () => undefined;
  const timerCleared = vi.fn();
  const deliver = vi.fn(over.deliver ?? (async () => undefined));
  const service = new ClaudeSetupTokenService({
    spawn: over.spawn ?? (() => child),
    deliver,
    setTimer: (callback) => { fire = callback; return { clear: timerCleared }; },
  });
  return { service, child, deliver, fire: () => fire(), timerCleared };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('ClaudeSetupTokenService', () => {
  it('reports the approval page address, then delivers the token once and stops the command', async () => {
    const { service, child, deliver } = setup();
    expect(service.start(MINT, 'max-a-1a2b')).toEqual({ mintId: MINT, state: 'starting' });
    child.print(`Open this link:\n${URL_TEXT}\n`);
    expect(service.read(MINT)).toEqual({ mintId: MINT, state: 'awaiting_approval', authorizeUrl: URL_TEXT });
    child.print(`Your OAuth token (valid for 1 year):\n${TOKEN}\n`);
    await flush();
    expect(deliver).toHaveBeenCalledExactlyOnceWith(MINT, TOKEN, expect.any(AbortSignal));
    expect(service.read(MINT)).toEqual({ mintId: MINT, state: 'done' });
    expect(child.killed).toBe(1);
    expect(JSON.stringify(service.read(MINT))).not.toContain(TOKEN);
  });

  it('types the browser code into the waiting command once, and only while it is waiting', () => {
    const { service, child } = setup();
    service.start(MINT, 'max-a-1a2b');
    expect(() => service.code(MINT, 'abcdefgh1234')).toThrow('claude_token_mint_refused');
    child.print(`${URL_TEXT}\nPaste code here if prompted > `);
    expect(service.read(MINT).state).toBe('awaiting_code');
    service.code(MINT, 'abcdefgh1234');
    expect(child.written).toEqual(['abcdefgh1234\r']);
    expect(() => service.code(MINT, 'abcdefgh1234')).toThrow('claude_token_mint_refused');
    expect(child.written).toHaveLength(1);
  });

  it('fails without the token reaching the view when delivery is refused', async () => {
    const { service, child } = setup({ deliver: async () => { throw new Error('refused'); } });
    service.start(MINT, 'max-a-1a2b');
    child.print(`${URL_TEXT}\n${TOKEN}\n`);
    await flush();
    expect(service.read(MINT)).toEqual({ mintId: MINT, state: 'failed', error: 'delivery_failed' });
    expect(child.killed).toBe(1);
  });

  it('fails when the command ends before printing a token', () => {
    const { service, child } = setup();
    service.start(MINT, 'max-a-1a2b');
    child.print(`${URL_TEXT}\n`);
    child.end();
    expect(service.read(MINT)).toEqual({ mintId: MINT, state: 'failed', error: 'process_failed' });
  });

  it('reports a missing claude program plainly', () => {
    const { service } = setup({ spawn: () => { throw new Error('executable_unavailable'); } });
    expect(service.start(MINT, 'max-a-1a2b')).toEqual({ mintId: MINT, state: 'failed', error: 'executable_unavailable' });
  });

  it('expires after the lifetime and stops the command', () => {
    const { service, child, fire, timerCleared } = setup();
    expect(CLAUDE_SETUP_TOKEN_LIFETIME_MS).toBe(300_000);
    service.start(MINT, 'max-a-1a2b');
    fire();
    expect(service.read(MINT)).toEqual({ mintId: MINT, state: 'expired', error: 'operation_expired' });
    expect(child.killed).toBe(1);
    expect(timerCleared).toHaveBeenCalled();
  });

  it('cancels, and a later read or cancel changes nothing', () => {
    const { service, child } = setup();
    service.start(MINT, 'max-a-1a2b');
    service.cancel(MINT);
    service.cancel(MINT);
    expect(service.read(MINT).state).toBe('cancelled');
    expect(child.killed).toBe(1);
  });

  it('runs one mint per account at a time and refuses an unknown or reused id', () => {
    const { service } = setup();
    service.start(MINT, 'max-a-1a2b');
    expect(() => service.start(MINT_2, 'max-a-1a2b')).toThrow('claude_token_mint_refused');
    expect(() => service.start(MINT, 'max-b-1a2b')).toThrow('claude_token_mint_refused');
    expect(() => service.read(MINT_2)).toThrow('claude_token_mint_refused');
  });

  it('stops every command on shutdown', () => {
    const { service, child } = setup();
    service.start(MINT, 'max-a-1a2b');
    expect(service.activeCount()).toBe(1);
    service.shutdown();
    expect(child.killed).toBe(1);
    expect(service.activeCount()).toBe(0);
    expect(() => service.start(MINT_2, 'max-b-1a2b')).toThrow('claude_token_mint_refused');
  });

  it('gives up on output far larger than the command prints', () => {
    const { service, child } = setup();
    service.start(MINT, 'max-a-1a2b');
    child.print('x'.repeat(300 * 1024));
    expect(service.read(MINT)).toEqual({ mintId: MINT, state: 'failed', error: 'output_limit' });
  });
});
