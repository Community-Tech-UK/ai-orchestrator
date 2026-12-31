import { request } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const liveTest = vi.hoisted(() => ({ on: false }));
vi.mock('../../app/live-test-context', () => ({
  isHarnessLiveTest: () => liveTest.on,
  harnessLiveTestDataPath: () => null,
}));

import {
  _resetLiveTestCodexStandInFoldersForTesting,
  claimLiveTestCodexStandInFolder,
  isLiveTestCodexStandInFolder,
  LiveTestCodexStandInServer,
  LIVE_TEST_CODEX_STAND_IN_REFUSAL,
  liveTestCodexStandInSendStatus,
  liveTestCodexStandInSpawn,
  MAX_LIVE_TEST_CODEX_STAND_INS,
  noteLiveTestCodexStandInSend,
  releaseLiveTestCodexStandInFolder,
} from './live-test-codex-stand-in';

interface Outcome { status: number; body: string; ended: boolean }

/** One POST; `ended` is false when the connection was cut before the response finished. */
function post(port: number, path = '/v1/responses', method = 'POST'): Promise<Outcome> {
  return new Promise((resolve) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: { 'content-type': 'application/json' } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, ended: res.complete }));
      res.on('error', () => resolve({ status: res.statusCode ?? 0, body, ended: false }));
      res.on('close', () => resolve({ status: res.statusCode ?? 0, body, ended: res.complete }));
    });
    req.on('error', () => resolve({ status: 0, body: '', ended: false }));
    req.end('{"input":"secret prompt text"}');
  });
}

describe('LiveTestCodexStandInServer', () => {
  const servers: LiveTestCodexStandInServer[] = [];
  const start = async (drops: number, todoList?: boolean) => {
    const server = await LiveTestCodexStandInServer.start(drops, todoList);
    servers.push(server);
    return server;
  };
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
  });

  it('cuts the first requests after the opening event, then streams a completed reply', async () => {
    const server = await start(2);
    const first = await post(server.port);
    const second = await post(server.port);
    const third = await post(server.port);

    for (const cut of [first, second]) {
      expect(cut.ended).toBe(false);
      expect(cut.body).toContain('response.created');
      expect(cut.body).not.toContain('response.completed');
    }
    expect(third.ended).toBe(true);
    expect(third.body).toContain('response.output_item.done');
    expect(third.body).toContain('response.completed');
    expect(server.status()).toEqual({ port: server.port, requests: 3, dropped: 2, completed: 1 });
  });

  it('answers at once when asked to drop nothing', async () => {
    const server = await start(0);
    expect((await post(server.port)).body).toContain('response.completed');
    expect(server.status()).toMatchObject({ requests: 1, dropped: 0, completed: 1 });
  });

  it('asks for the fixed to-do list once, after any cut stream, then replies as usual', async () => {
    const server = await start(1, true);
    const cut = await post(server.port);
    const call = await post(server.port);
    const reply = await post(server.port);

    expect(cut.body).not.toContain('update_plan');
    const done = call.body.split('\n').find((line) => line.startsWith('data: ') && line.includes('response.output_item.done'))!;
    const { item } = JSON.parse(done.slice('data: '.length)) as { item: { type: string; name: string; arguments: string } };
    expect(item).toMatchObject({ type: 'function_call', name: 'update_plan' });
    expect((JSON.parse(item.arguments) as { plan: { status: string }[] }).plan.map((step) => step.status))
      .toEqual(['completed', 'in_progress', 'pending']);
    expect(reply.body).not.toContain('update_plan');
    expect(reply.body).toContain('Stand-in reply');
    expect(server.status()).toEqual({ port: server.port, requests: 3, dropped: 1, completed: 2 });
  });

  it('serves only POST /v1/responses and keeps nothing from the request', async () => {
    const server = await start(0);
    expect((await post(server.port, '/v1/models', 'GET')).status).toBe(404);
    expect((await post(server.port, '/v1/responses', 'GET')).status).toBe(404);
    expect((await post(server.port, '/elsewhere')).status).toBe(404);
    expect(server.status().requests).toBe(0);
    const reply = await post(server.port);
    expect(reply.body).not.toContain('secret prompt text');
    expect(JSON.stringify(server.status())).not.toContain('secret');
  });

  it('listens on the loopback address only', async () => {
    const server = await start(0);
    const address = (server as unknown as { server: { address(): { address: string } } }).server.address();
    expect(address.address).toBe('127.0.0.1');
  });

  it('closes its listener and is safe to close twice', async () => {
    const server = await start(0);
    const { port } = server;
    await server.close();
    await server.close();
    expect((await post(port)).status).toBe(0);
  });

  it('cuts an open stream when closed', async () => {
    const server = await start(1);
    const pending = post(server.port);
    await server.close();
    expect((await pending).ended).toBe(false);
  });
});

describe('Codex stand-in folders and spawn settings', () => {
  beforeEach(() => {
    _resetLiveTestCodexStandInFoldersForTesting();
    liveTest.on = true;
  });
  afterEach(() => {
    liveTest.on = false;
    _resetLiveTestCodexStandInFoldersForTesting();
  });

  it('gives a claimed folder a loopback provider, no sign-in source and stripped ambient keys', () => {
    claimLiveTestCodexStandInFolder('/tmp/aio-lt-x/codex-stand-in-a', 45123);
    const spawn = liveTestCodexStandInSpawn('/tmp/aio-lt-x/codex-stand-in-a');

    expect(spawn).not.toBeNull();
    expect(spawn!.authSourceDir).toBe('/tmp/aio-lt-x/codex-stand-in-a/.no-sign-in');
    expect(spawn!.envRemove).toContain('OPENAI_API_KEY');
    const text = spawn!.configOverrides.join('\n');
    expect(text).toContain('base_url="http://127.0.0.1:45123/v1"');
    expect(text).toContain('requires_openai_auth=false');
    expect(text).toContain('request_max_retries=0');
    expect(text).not.toMatch(/env_key|api_key|token/i);
  });

  it('switches Codex\'s to-do tool on only for a session that asked for a list', () => {
    claimLiveTestCodexStandInFolder('/tmp/aio-lt-x/listed', 1, { todoList: true });
    claimLiveTestCodexStandInFolder('/tmp/aio-lt-x/plain', 2);

    expect(liveTestCodexStandInSpawn('/tmp/aio-lt-x/listed')!.configOverrides).toContain('tools.update_plan={enabled=true}');
    expect(liveTestCodexStandInSpawn('/tmp/aio-lt-x/plain')!.configOverrides.join('\n')).not.toContain('update_plan');
    releaseLiveTestCodexStandInFolder('/tmp/aio-lt-x/listed');
    expect(liveTestCodexStandInSpawn('/tmp/aio-lt-x/listed')).toBeNull();
  });

  it('is null for an unclaimed or released folder', () => {
    expect(liveTestCodexStandInSpawn('/tmp/aio-lt-x/other')).toBeNull();
    expect(liveTestCodexStandInSpawn(undefined)).toBeNull();
    claimLiveTestCodexStandInFolder('/tmp/aio-lt-x/a', 1);
    releaseLiveTestCodexStandInFolder('/tmp/aio-lt-x/a');
    expect(isLiveTestCodexStandInFolder('/tmp/aio-lt-x/a')).toBe(false);
  });

  it('is null in an app that is not a live-test copy, even for a claimed folder', () => {
    claimLiveTestCodexStandInFolder('/tmp/aio-lt-x/a', 1);
    liveTest.on = false;
    expect(isLiveTestCodexStandInFolder('/tmp/aio-lt-x/a')).toBe(false);
    expect(liveTestCodexStandInSpawn('/tmp/aio-lt-x/a')).toBeNull();
  });

  it('arms a refusal only on request, spends it once, and forgets it with the folder', () => {
    claimLiveTestCodexStandInFolder('/tmp/aio-lt-x/armed', 1, { refuseFirstSend: true });
    claimLiveTestCodexStandInFolder('/tmp/aio-lt-x/plain', 2);
    expect(liveTestCodexStandInSendStatus('/tmp/aio-lt-x/armed')).toEqual({ refusalArmed: true, sendAttempts: 0, refused: 0 });
    expect(liveTestCodexStandInSendStatus('/tmp/aio-lt-x/plain')).toEqual({ refusalArmed: false, sendAttempts: 0, refused: 0 });

    expect(() => noteLiveTestCodexStandInSend('/tmp/aio-lt-x/armed', undefined)).toThrow(LIVE_TEST_CODEX_STAND_IN_REFUSAL);
    expect(() => noteLiveTestCodexStandInSend('/tmp/aio-lt-x/armed', undefined)).not.toThrow();
    expect(liveTestCodexStandInSendStatus('/tmp/aio-lt-x/armed')).toEqual({ refusalArmed: false, sendAttempts: 2, refused: 1 });

    releaseLiveTestCodexStandInFolder('/tmp/aio-lt-x/armed');
    expect(liveTestCodexStandInSendStatus('/tmp/aio-lt-x/armed')).toBeNull();
    expect(() => noteLiveTestCodexStandInSend('/tmp/aio-lt-x/armed', undefined)).not.toThrow();
  });

  it('refuses a claim past the limit, but accepts a repeat of a claimed folder', () => {
    for (let i = 0; i < MAX_LIVE_TEST_CODEX_STAND_INS; i++) expect(claimLiveTestCodexStandInFolder(`/tmp/aio-lt-x/f${i}`, 1)).toBe(true);
    expect(claimLiveTestCodexStandInFolder('/tmp/aio-lt-x/over', 1)).toBe(false);
    expect(claimLiveTestCodexStandInFolder('/tmp/aio-lt-x/f0', 1)).toBe(true);
  });
});
