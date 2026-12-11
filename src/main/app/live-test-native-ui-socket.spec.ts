import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ dataPath: null as string | null, cleanups: [] as (() => Promise<void> | void)[] }));
vi.mock('./live-test-context', () => ({ harnessLiveTestDataPath: () => state.dataPath }));
vi.mock('../util/cleanup-registry', () => ({ registerCleanup: (fn: () => Promise<void>) => { state.cleanups.push(fn); return () => undefined; } }));
vi.mock('../logging/logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }) }));

import { LIVE_TEST_NATIVE_UI_SOCKET, startLiveTestNativeUiSocket } from './live-test-native-ui-socket';

function ask(socketPath: string, line: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const client = createConnection(socketPath);
    let reply = '';
    client.setEncoding('utf8');
    client.on('connect', () => client.write(line));
    client.on('data', (chunk: string) => { reply += chunk; });
    client.on('end', () => resolve(JSON.parse(reply)));
    client.on('error', reject);
  });
}

async function listening(socketPath: string): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      if ((statSync(socketPath).mode & 0o777) === 0o600) return;
    } catch { /* not yet */ }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('socket never listened');
}

describe.skipIf(process.platform === 'win32')('live-test native UI socket', () => {
  let dir: string;
  const run = vi.fn((payload: unknown) => ({ success: true, data: { echoed: payload } }));

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'aio-native-ui-'));
    state.dataPath = dir;
    state.cleanups = [];
    run.mockClear();
  });

  afterEach(async () => {
    for (const cleanup of state.cleanups) await cleanup();
    rmSync(dir, { recursive: true, force: true });
  });

  it('answers one validated JSON line on an owner-only socket in the copy\'s profile', async () => {
    startLiveTestNativeUiSocket(run);
    const socketPath = join(dir, LIVE_TEST_NATIVE_UI_SOCKET);
    await listening(socketPath);
    expect(statSync(socketPath).mode & 0o777).toBe(0o600);

    const reply = await ask(socketPath, '{"action":"menu-click","menu":"dock","path":["Pause for restart"]}\n');
    expect(run).toHaveBeenCalledWith({ action: 'menu-click', menu: 'dock', path: ['Pause for restart'] });
    expect(reply).toMatchObject({ success: true, data: { echoed: { action: 'menu-click' } } });
  });

  it('refuses bad JSON and payloads the schema rejects without running anything', async () => {
    startLiveTestNativeUiSocket(run);
    const socketPath = join(dir, LIVE_TEST_NATIVE_UI_SOCKET);
    await listening(socketPath);

    expect(await ask(socketPath, 'not json\n')).toMatchObject({ success: false, error: { code: 'VALIDATION_FAILED' } });
    expect(await ask(socketPath, '{"action":"quit-everything"}\n')).toMatchObject({ success: false, error: { code: 'VALIDATION_FAILED' } });
    expect(run).not.toHaveBeenCalled();
  });

  it('answers a failure, not a crash, when the action throws, and refuses an oversized request', async () => {
    run.mockImplementationOnce(() => { throw new Error('menu handler broke'); });
    startLiveTestNativeUiSocket(run);
    const socketPath = join(dir, LIVE_TEST_NATIVE_UI_SOCKET);
    await listening(socketPath);

    expect(await ask(socketPath, '{"action":"list"}\n')).toMatchObject({
      success: false, error: { code: 'LIVE_TEST_NATIVE_UI_FAILED', message: 'menu handler broke' },
    });
    expect(await ask(socketPath, 'x'.repeat(20 * 1024))).toMatchObject({ success: false, error: { message: 'Request too large.' } });
    expect(await ask(socketPath, '{"action":"list"}\n')).toMatchObject({ success: true });
  });

  it('does nothing outside a live-test copy', () => {
    state.dataPath = null;
    startLiveTestNativeUiSocket(run);
    expect(state.cleanups).toHaveLength(0);
  });
});
