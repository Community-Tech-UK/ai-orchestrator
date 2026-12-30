import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { MobileDeviceRegistry, type MobileDevicePersistence } from '../mobile-gateway/mobile-device-registry';
import { HomeBaseService } from './home-base-service';
import { fileHomeBasePersistence, HomeBaseStore, type HomeBaseTokenCipher } from './home-base-store';

const BASE = 'https://home.tail1234.ts.net:4879';

function memoryDevicePersistence(): MobileDevicePersistence {
  let devices: string | undefined;
  let profiles: string | undefined;
  return { load: () => devices, save: (json) => { devices = json; }, loadProfiles: () => profiles, saveProfiles: (json) => { profiles = json; } };
}

/** Stands in for the home base's phone connection, using its real device registry for pairing and sign-in. */
function fakeHomeBase(registry: MobileDeviceRegistry) {
  const sessions: { id: string; displayName: string; status: string; workingDirectory: string; lastActivity: number }[] = [];
  const calls: string[] = [];
  const handler = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${url.pathname}`);
    const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status });
    if (url.origin !== BASE) throw new Error('unreachable');
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {};
    if (url.pathname === '/pair' && method === 'POST') {
      const result = registry.pair({ pairingToken: String(body['pairingToken'] ?? ''), label: String(body['label'] ?? '') });
      return result.status === 'rejected'
        ? json(403, { error: result.reason })
        : json(200, { deviceId: result.device.deviceId, token: result.device.token, expiresAt: result.device.expiresAt });
    }
    const bearer = new Headers(init?.headers).get('authorization')?.replace(/^Bearer /, '');
    const device = registry.validateToken(bearer);
    if (!device) return json(401, { error: 'Unauthorized' });
    if (url.pathname === '/api/instances' && method === 'POST') {
      const session = { id: `session-${sessions.length + 1}`, displayName: 'Setup', status: 'busy', workingDirectory: String(body['workingDirectory']), lastActivity: sessions.length + 1 };
      sessions.push(session);
      return json(200, session);
    }
    if (url.pathname === '/api/instances' && method === 'GET') return json(200, sessions);
    if (url.pathname === '/api/devices/me' && method === 'DELETE') return json(200, { revoked: registry.revokeDevice(device.deviceId) });
    if (url.pathname === '/api/pairing-codes' && method === 'POST') {
      const credential = registry.issuePairing();
      return json(200, { pairingToken: credential.pairingToken, expiresAt: credential.expiresAt });
    }
    return json(404, { error: 'Not found' });
  }) as typeof fetch;
  return { fetch: handler, calls, sessions };
}

// A reversible stand-in for secure storage, so the test can see that the saved text is not the token itself.
const cipher: HomeBaseTokenCipher = {
  encrypt: (plain) => Buffer.from(plain.split('').reverse().join('')).toString('base64'),
  decrypt: (stored) => Buffer.from(stored, 'base64').toString().split('').reverse().join(''),
};

describe('HomeBaseService', () => {
  let homeRegistry: MobileDeviceRegistry;
  let home: ReturnType<typeof fakeHomeBase>;
  let saved: string | undefined;
  let enabled: boolean;
  let logLines: string[];
  let service: HomeBaseService;

  const newCode = (): string => homeRegistry.issuePairing({ role: 'operator' }).pairingToken;
  const pairAsMain = (code = newCode()) => service.pair({ name: 'test-mac', baseUrl: BASE, code, actor: 'session:main-1' });

  beforeEach(() => {
    homeRegistry = new MobileDeviceRegistry(memoryDevicePersistence());
    home = fakeHomeBase(homeRegistry);
    saved = undefined;
    enabled = true;
    logLines = [];
    service = new HomeBaseService({
      store: new HomeBaseStore({ load: () => saved, save: (json) => { saved = json; } }, cipher),
      fetch: home.fetch,
      enabled: () => enabled,
      logger: {
        info: (message, data) => { logLines.push(JSON.stringify({ message, data })); },
        warn: (message, data) => { logLines.push(JSON.stringify({ message, data })); },
      },
    });
  });

  describe('pairing', () => {
    it('is refused without a code, with a wrong code, and with a code that was already used', async () => {
      await expect(service.pair({ name: 'test-mac', baseUrl: BASE, code: '  ', actor: 'a' })).rejects.toThrow(/one-time code/);
      await expect(service.pair({ name: 'test-mac', baseUrl: BASE, code: 'wrong-code', actor: 'a' })).rejects.toThrow(/refused the code/);
      const code = newCode();
      await pairAsMain(code);
      await service.revoke('test-mac', 'a');
      await expect(pairAsMain(code)).rejects.toThrow(/refused the code/);
      expect(service.list()).toEqual([]);
    });

    it('is refused while the setting is off, before anything is sent', async () => {
      enabled = false;
      await expect(pairAsMain()).rejects.toThrow(/off/);
      expect(home.calls).toEqual([]);
    });

    it('keeps the home base token encrypted and out of every result and log line', async () => {
      const code = newCode();
      const summary = await pairAsMain(code);
      const token = homeRegistry.listDevices().length === 1
        ? [...(homeRegistry as unknown as { devicesByToken: Map<string, unknown> }).devicesByToken.keys()][0]
        : '';
      expect(token).toMatch(/^[0-9a-f]{64}$/);
      expect(saved).toBeDefined();
      expect(saved).not.toContain(token);
      expect(JSON.stringify(summary)).not.toContain(token);
      expect(JSON.stringify(service.list())).not.toContain(token);
      expect(logLines.join('\n')).not.toContain(token);
      expect(logLines.join('\n')).not.toContain(code);
      expect(logLines.join('\n')).toContain('session:main-1');
    });

    it('rejects an address that is not a plain web address', async () => {
      await expect(service.pair({ name: 'x', baseUrl: 'file:///etc/passwd', code: 'c', actor: 'a' })).rejects.toThrow(/address/);
      await expect(service.pair({ name: 'x', baseUrl: 'https://user:pw@home.tail1234.ts.net:4879', code: 'c', actor: 'a' })).rejects.toThrow(/address/);
    });

    it.each([
      'https://evil.example.com:4879',
      'http://8.8.8.8:4879',
      'http://172.32.0.1:4879',
      'http://100.128.0.1:4879',
      'http://[2606:4700::1]:4879',
    ])('refuses a public address (%s) so a pairing cannot point at the internet', async (baseUrl) => {
      await expect(service.pair({ name: 'x', baseUrl, code: 'c', actor: 'a' })).rejects.toThrow(/own network or Tailscale/);
      expect(service.list()).toEqual([]);
    });

    it.each([
      'http://100.64.0.9:4879',
      'http://192.168.1.20:4879',
      'http://10.1.2.3:4879',
      'http://172.16.5.5:4879',
      'http://test-mac.local:4879',
      'http://localhost:4879',
      'http://[fd7a:115c:a1e0::1]:4879',
    ])('accepts a private or Tailscale address (%s) as far as the address check goes', async (baseUrl) => {
      // Past the address check the fake home base is unreachable, which is a different refusal.
      await expect(service.pair({ name: 'x', baseUrl, code: 'c', actor: 'a' })).rejects.not.toThrow(/own network or Tailscale/);
    });
  });

  describe('using a paired home base', () => {
    beforeEach(async () => { await pairAsMain(); });

    it('starts a session and reads its status', async () => {
      const started = await service.startSession('test-mac', { workingDirectory: '/Users/x/work', initialPrompt: 'go' }, 'session:main-1');
      expect(started).toMatchObject({ instanceId: 'session-1', status: 'busy', workingDirectory: '/Users/x/work' });
      const status = await service.status('test-mac', 'session-1');
      expect(status.sessions).toEqual([expect.objectContaining({ instanceId: 'session-1', status: 'busy' })]);
      expect((await service.status('test-mac')).sessions).toHaveLength(1);
      await expect(service.status('test-mac', 'nope')).rejects.toThrow(/no session/);
      expect(logLines.join('\n')).toContain('Started a session on a home base');
    });

    it('refuses to start or read while the setting is off', async () => {
      enabled = false;
      await expect(service.startSession('test-mac', { workingDirectory: '/x' }, 'a')).rejects.toThrow(/off/);
      await expect(service.status('test-mac')).rejects.toThrow(/off/);
    });

    it('names an unknown home base plainly', async () => {
      await expect(service.status('other')).rejects.toThrow(/No home base called other/);
    });
  });

  describe('revoking', () => {
    it('works from the main Harness, and stops the token working on the home base', async () => {
      await pairAsMain();
      const result = await service.revoke('test-mac', 'session:main-1');
      expect(result).toEqual({ homeBase: 'test-mac', revokedOnHomeBase: true });
      expect(service.list()).toEqual([]);
      expect(homeRegistry.listDevices()).toEqual([]);
    });

    it('still works with the setting off', async () => {
      await pairAsMain();
      enabled = false;
      await expect(service.revoke('test-mac', 'a')).resolves.toMatchObject({ revokedOnHomeBase: true });
    });

    it('forgets the pairing here and says so when the home base cannot be reached', async () => {
      await pairAsMain();
      const offline = new HomeBaseService({
        store: new HomeBaseStore({ load: () => saved, save: (json) => { saved = json; } }, cipher),
        fetch: (() => Promise.reject(new Error('down'))) as typeof fetch,
        enabled: () => true,
        logger: { info: () => undefined, warn: () => undefined },
      });
      await expect(offline.revoke('test-mac', 'a')).resolves.toEqual({ homeBase: 'test-mac', revokedOnHomeBase: false });
      expect(offline.list()).toEqual([]);
    });

    it('works from the home base: its own device revoke ends the pairing, and the main Harness finds out', async () => {
      const summary = await pairAsMain();
      expect(homeRegistry.revokeDevice(summary.deviceId)).toBe(true);
      await expect(service.startSession('test-mac', { workingDirectory: '/x' }, 'a')).rejects.toThrow(/removed this pairing/);
      expect(service.list()).toEqual([]);
    });
  });

  describe('asking about email waits', () => {
    const pairedAt = async (baseUrl: string, reply = new Response('{"v":1}')) => {
      const asked: { url: string; init: RequestInit }[] = [];
      const name = 'test-mac';
      const asking = new HomeBaseService({
        store: new HomeBaseStore({ load: () => JSON.stringify([{ name, baseUrl, deviceId: 'd', pairedAt: 1, encryptedToken: cipher.encrypt('placeholder') }]), save: () => undefined }, cipher),
        fetch: (async (url: string | URL | Request, init?: RequestInit) => { asked.push({ url: String(url), init: init! }); return reply; }) as typeof fetch,
        enabled: () => enabled, logger: { info: () => undefined, warn: () => undefined },
      });
      return { asked, ask: () => asking.mailWatch(name, 'pull', { v: 1 }, new AbortController().signal), asking };
    };

    it.each(['http://192.168.1.20:4879', 'http://10.1.2.3:4879', 'http://test-mac.local:4879', 'http://[fd00::1]:4879', 'http://169.254.1.1:4879'])(
      'refuses %s, which others on the network could read, before sending anything', async (baseUrl) => {
        const { asked, ask, asking } = await pairedAt(baseUrl);
        expect(asking.mailWatchHomeBases()).toEqual({ names: [], fault: null, note: expect.stringMatching(/test-mac can't read email.*Tailscale or https/) as string });
        await expect(ask()).rejects.toThrow(/protected connection/);
        expect(asked).toEqual([]);
      });

    it.each(['https://192.168.1.20:4879', 'https://home.tail1234.ts.net:4879', 'http://home.tail1234.ts.net:4879', 'http://100.64.0.9:4879', 'http://[fd7a:115c:a1e0::1]:4879', 'http://127.0.0.1:4879', 'http://[::1]:4879', 'http://localhost:4879'])(
      'uses %s, and never follows it elsewhere', async (baseUrl) => {
        const { asked, ask } = await pairedAt(baseUrl);
        await expect(ask()).resolves.toEqual({ v: 1 });
        expect(asked).toMatchObject([{ url: `${baseUrl}/api/mail-watch/pull`, init: { method: 'POST', redirect: 'error' } }]);
      });

    it('tells a refusal from a failure, and offers no home base while the setting is off', async () => {
      const { ask, asking } = await pairedAt('https://home.tail1234.ts.net:4879', new Response('{"error":"no"}', { status: 404 }));
      await expect(ask()).rejects.toMatchObject({ status: 404 });
      expect(asking.mailWatchHomeBases()).toEqual({ names: ['test-mac'], fault: null, note: null });
      enabled = false;
      expect(asking.mailWatchHomeBases()).toEqual({ names: [], fault: null, note: null });
      await expect(ask()).rejects.toThrow(/off/);
    });
  });

  it('asks the named home base, and only it, for a phone pairing code', async () => {
    await pairAsMain();
    const code = await service.requestPhonePairingCode('test-mac', 'invitation 1');
    expect(code).toMatchObject({ homeBase: 'test-mac', baseUrl: BASE });
    expect(homeRegistry.pair({ pairingToken: code.pairingToken }).status).toBe('paired');
    await expect(service.requestPhonePairingCode('other', 'invitation 2')).rejects.toThrow(/No home base called other/);
  });

  it('lists, removes and pairs again a home base whose saved sign-in can no longer be read', async () => {
    await pairAsMain();
    const [entry] = JSON.parse(saved!) as object[];
    saved = JSON.stringify([{ ...entry, name: 'studio' }, { ...entry, encryptedToken: 'x' }]);
    const service = new HomeBaseService({
      store: new HomeBaseStore({ load: () => saved, save: (json) => { saved = json; } }, { ...cipher, decrypt: (stored) => { if (stored === 'x') throw new Error('locked'); return cipher.decrypt(stored); } }),
      fetch: home.fetch, enabled: () => true, logger: { info: () => undefined, warn: () => undefined },
    });
    expect(service.mailWatchHomeBases()).toEqual({ names: ['studio', 'test-mac'], fault: expect.stringMatching(/can't read its saved sign-in for test-mac.*pair it again/) as string, note: null });
    await expect(service.status('studio')).resolves.toMatchObject({ homeBase: 'studio' });
    await expect(service.status('test-mac')).rejects.toThrow(/saved sign-in for test-mac/);
    expect(await service.revoke('test-mac', 'a')).toEqual({ homeBase: 'test-mac', revokedOnHomeBase: false });
    await service.pair({ name: 'test-mac', baseUrl: BASE, code: newCode(), actor: 'a' });
    expect(service.mailWatchHomeBases()).toMatchObject({ names: ['studio', 'test-mac'], fault: null });
  });

  it('says what to do when the saved list is damaged, instead of failing or reporting that nothing is paired', () => {
    saved = '[{"name":"test-';
    expect(service.mailWatchHomeBases()).toEqual({ names: null, fault: expect.stringMatching(/saved list of home bases.*home-bases.json/) as string, note: null });
    expect(() => service.list()).toThrow(/saved list of home bases/);
  });

  it('saves the list for its owner only, replacing it in one step', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'home-base-store-')), 'home-bases.json');
    const persistence = fileHomeBasePersistence(file);
    expect(persistence.load()).toBeUndefined();
    persistence.save('one');
    persistence.save('two');
    expect(persistence.load()).toBe('two');
    expect(readdirSync(dirname(file))).toEqual(['home-bases.json']);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    rmSync(dirname(file), { recursive: true });
  });
});
