import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HostStore } from './host-store';
import type { PairedHost } from './models';

const HOSTS_KEY = 'aio.hosts';

const native = vi.hoisted(() => {
  const keychain = new Map<string, string>();
  const plain = new Map<string, string>();
  return {
    keychain,
    plain,
    secure: {
      get: vi.fn(async ({ key }: { key: string }) => ({ value: keychain.get(key) ?? null })),
      set: vi.fn(async ({ key, value }: { key: string; value: string }) => { keychain.set(key, value); }),
    },
  };
});

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'ios' },
  registerPlugin: () => native.secure,
}));

vi.mock('@capacitor/preferences', () => ({
  Preferences: {
    get: async ({ key }: { key: string }) => ({ value: native.plain.get(key) ?? null }),
    set: async ({ key, value }: { key: string; value: string }) => { native.plain.set(key, value); },
    remove: async ({ key }: { key: string }) => { native.plain.delete(key); },
  },
}));

function host(id: string, address: string): PairedHost {
  return { id, name: id, host: address, port: 4879, token: 'PLACEHOLDER_TOKEN', addedAt: 1 };
}

const saved = JSON.stringify([host('mac', '100.0.0.1'), host('mini', '100.0.0.2')]);

describe('HostStore on an iPhone', () => {
  let store: HostStore;

  beforeEach(() => {
    native.keychain.clear();
    native.plain.clear();
    vi.clearAllMocks();
    native.secure.set.mockImplementation(async ({ key, value }) => { native.keychain.set(key, value); });
    native.secure.get.mockImplementation(async ({ key }) => ({ value: native.keychain.get(key) ?? null }));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    TestBed.resetTestingModule();
    store = TestBed.inject(HostStore);
  });

  const ids = () => store.hosts().map((item) => item.id);

  it('moves computers paired by an older build into the Keychain', async () => {
    native.plain.set(HOSTS_KEY, saved);

    await store.load();

    expect(ids()).toEqual(['mac', 'mini']);
    expect(native.keychain.get(HOSTS_KEY)).toBe(saved);
    expect(native.plain.has(HOSTS_KEY)).toBe(false);
  });

  it('keeps using the old copy when it cannot be moved', async () => {
    native.plain.set(HOSTS_KEY, saved);
    native.secure.set.mockRejectedValueOnce(new Error('Keychain write failed'));

    await store.load();

    expect(ids()).toEqual(['mac', 'mini']);
    expect(store.loadFailed()).toBe(false);
    expect(native.plain.get(HOSTS_KEY)).toBe(saved);
  });

  it('says the list could not be read, and reads it on the next try', async () => {
    native.keychain.set(HOSTS_KEY, saved);
    native.secure.get.mockRejectedValueOnce(new Error('Keychain read failed'));

    await store.load();
    expect(store.loadFailed()).toBe(true);
    expect(ids()).toEqual([]);

    await store.load();
    expect(store.loadFailed()).toBe(false);
    expect(ids()).toEqual(['mac', 'mini']);
  });

  it('never saves over a list it could not read', async () => {
    native.keychain.set(HOSTS_KEY, saved);
    native.plain.set(HOSTS_KEY, saved);
    native.secure.get.mockRejectedValue(new Error('Keychain read failed'));

    await store.load();
    await expect(store.addHost(host('new', '100.0.0.3'))).rejects.toThrow('could not be read');
    await expect(store.removeHost('mac')).rejects.toThrow('could not be read');

    expect(native.keychain.get(HOSTS_KEY)).toBe(saved);
    expect(native.plain.get(HOSTS_KEY)).toBe(saved);
  });

  it('takes a change back when it could not be saved', async () => {
    native.keychain.set(HOSTS_KEY, saved);
    await store.load();
    native.secure.set.mockRejectedValue(new Error('Keychain write failed'));

    await expect(store.addHost(host('new', '100.0.0.3'))).rejects.toThrow('write failed');
    await expect(store.removeHost('mac')).rejects.toThrow('write failed');

    expect(ids()).toEqual(['mac', 'mini']);
    expect(store.activeId()).toBe('mac');
  });

  it('clears a plain copy left behind by an earlier move', async () => {
    native.keychain.set(HOSTS_KEY, saved);
    native.plain.set(HOSTS_KEY, saved);

    await store.load();

    expect(ids()).toEqual(['mac', 'mini']);
    expect(native.plain.has(HOSTS_KEY)).toBe(false);
  });

  it('adds to the saved list when pairing happens before it was read', async () => {
    native.keychain.set(HOSTS_KEY, saved);

    await store.addHost(host('new', '100.0.0.3'));

    expect(ids()).toEqual(['mac', 'mini', 'new']);
    expect(JSON.parse(native.keychain.get(HOSTS_KEY)!)).toHaveLength(3);
  });
});
