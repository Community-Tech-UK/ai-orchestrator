import { execFile, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createBwRunner } from '../../src/main/browser-gateway/browser-bw-runner';
import { unlockCredentialVault } from '../../src/main/browser-gateway/browser-credential-unlock';
import {
  CredentialVault, CredentialVaultError, type VaultOriginBinding,
} from '../../src/main/browser-gateway/browser-credential-vault';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const standIn = require('./bw-stand-in.js') as {
  FIXTURE_ITEM_NAME: string; PASSWORD_FILE: string; STATE_FILE: string;
  inspect(dir: string): { locked: boolean; folders: string[]; items: { id: string; name: string; folderName: string | null }[] };
  install(target: string): { script: string; passwordFile: string };
  restore(dir: string): { locked: boolean; folders: string[]; items: { id: string; name: string; folderName: string | null }[] };
  runBw(args: string[], options: { dir: string; env?: Record<string, string>; input?: string }): { code: number; stdout: string; stderr: string };
};
const SCRIPT = resolve(__dirname, 'bw-stand-in.js');
const ORIGIN = 'https://aio-livetest.invalid';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function installed() {
  const dir = mkdtempSync(join(tmpdir(), 'bw-stand-in-'));
  dirs.push(dir);
  const target = join(dir, 'live-test-overrides');
  return { target, ...standIn.install(target) };
}

/** The real runner, pointed at the installed copy; node runs it so the test does not depend on a shebang or PATH. */
function runnerFor(script: string) {
  return createBwRunner({
    binary: script,
    baseEnv: { PATH: process.env['PATH'] },
    execFileFn: ((file: string, args: string[], options: object, callback: Parameters<typeof execFile>[3]) =>
      execFile(process.execPath, [file, ...args], options, callback)) as never,
  });
}

/** Unlock and enrol through the app's own code: the vault, its unlock routine and the real runner. */
function appVault(script: string, passwordFile: string) {
  let token: string | undefined;
  const bindings = new Map<string, VaultOriginBinding>();
  const runner = runnerFor(script);
  const vault = new CredentialVault({
    runner, getSession: () => token,
    bindings: { get: ref => bindings.get(ref), put: binding => { bindings.set(binding.vaultItemRef, binding); } },
  });
  return {
    vault, bindings, runner,
    unlock: () => unlockCredentialVault({
      runner, session: { unlock: next => { token = next; } },
      getMasterPassword: async () => readFileSync(passwordFile, 'utf8').trim(),
    }),
    lock: () => { token = undefined; },
  };
}

describe('the Bitwarden stand-in', () => {
  it('installs a private copy, a fresh fixture and a placeholder master-password file', () => {
    const { target, script, passwordFile } = installed();
    expect(statSync(target).mode & 0o077).toBe(0);
    expect(statSync(script).mode & 0o777).toBe(0o700);
    expect(statSync(passwordFile).mode & 0o077).toBe(0);
    expect(standIn.inspect(target)).toEqual({
      locked: true, folders: [], items: [{ id: expect.any(String), name: standIn.FIXTURE_ITEM_NAME, folderName: null }],
    });
  });

  it('can be installed and inspected by running the script itself, as dev-app.js shell does', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bw-stand-in-cli-'));
    dirs.push(dir);
    const target = join(dir, 'live-test-overrides');
    const made = spawnSync(process.execPath, [SCRIPT, '__stand_in__', 'install', target], { encoding: 'utf8' });
    expect(made.status).toBe(0);
    const paths = JSON.parse(made.stdout) as { script: string; masterPasswordFile: string };
    expect(paths.script).toBe(join(target, 'bw'));
    const seen = spawnSync(process.execPath, [paths.script, '__stand_in__', 'inspect'], { encoding: 'utf8' });
    expect(JSON.parse(seen.stdout).items).toHaveLength(1);
    // Neither admin answer carries the fixture's username or password.
    expect(`${made.stdout}${seen.stdout}`).not.toMatch(/stand-in-user|password-placeholder/);
    expect(spawnSync(process.execPath, [paths.script, '__stand_in__', 'nonsense'], { encoding: 'utf8' }).status).toBe(2);
  });

  it('refuses every vault command until an unlock, and without a master password', () => {
    const { target } = installed();
    expect(standIn.runBw(['list', 'folders'], { dir: target })).toMatchObject({ code: 1, stderr: expect.stringContaining('Vault is locked') });
    expect(standIn.runBw(['unlock', '--passwordenv', 'BW_PASSWORD', '--raw'], { dir: target, env: {} }).code).toBe(1);
    expect(standIn.runBw(['unlock', '--passwordenv', 'BW_PASSWORD', '--raw'], { dir: target, env: { BW_PASSWORD: '' } }).code).toBe(1);
    expect(standIn.inspect(target).locked).toBe(true);
  });

  it('makes an earlier session stale when a later unlock rotates it, and ignores an invented one', () => {
    const { target } = installed();
    const unlock = () => standIn.runBw(['unlock', '--passwordenv', 'BW_PASSWORD', '--raw'], { dir: target, env: { BW_PASSWORD: 'x' } }).stdout;
    const first = unlock();
    const second = unlock();
    expect(first).not.toBe(second);
    expect(standIn.runBw(['sync'], { dir: target, env: { BW_SESSION: first } }).code).toBe(1);
    expect(standIn.runBw(['sync'], { dir: target, env: { BW_SESSION: 'made-up' } }).code).toBe(1);
    expect(standIn.runBw(['sync'], { dir: target, env: { BW_SESSION: second } }).code).toBe(0);
  });

  it('answers only the commands the enrol path uses', () => {
    const { target } = installed();
    const session = standIn.runBw(['unlock', '--passwordenv', 'BW_PASSWORD', '--raw'], { dir: target, env: { BW_PASSWORD: 'x' } }).stdout;
    const env = { BW_SESSION: session };
    for (const args of [['get', 'totp', 'x'], ['delete', 'item', 'x'], ['create', 'item', 'e30='], ['export']]) {
      expect(standIn.runBw(args, { dir: target, env })).toMatchObject({ code: 1, stderr: expect.stringContaining('unsupported') });
    }
    expect(standIn.runBw(['get', 'item', 'no-such-item'], { dir: target, env })).toMatchObject({ code: 1, stderr: 'Not found.\n' });
    expect(standIn.runBw(['edit', 'item', 'no-such-item'], { dir: target, env, input: Buffer.from('{"id":"no-such-item"}').toString('base64') }).code).toBe(1);
  });
});

describe('the rendered form\'s backend, run against the stand-in through the app\'s own vault code', () => {
  it('unlocks, refuses an item outside the folder, then moves it in, binds the origin and is restored', async () => {
    const { target, script, passwordFile } = installed();
    const app = appVault(script, passwordFile);
    expect(await app.unlock()).toEqual({ unlocked: true });
    const itemId = standIn.inspect(target).items[0]!.id;

    // The jail refusal the form shows, with nothing moved or bound.
    await expect(app.vault.enrolExistingCredential({ item: itemId, origin: ORIGIN })).rejects.toMatchObject({
      name: 'CredentialVaultError', code: 'item_outside_agent_folder',
    });
    expect(standIn.inspect(target).items[0]!.folderName).toBeNull();
    expect(app.bindings.size).toBe(0);

    // An item can also be named exactly, as the form allows.
    const result = await app.vault.enrolExistingCredential({ item: standIn.FIXTURE_ITEM_NAME, origin: ORIGIN, moveIntoFolder: true });
    expect(result).toEqual({ vaultItemRef: itemId, username: 'stand-in-user', movedIntoFolder: true });
    expect(standIn.inspect(target).items[0]!.folderName).toBe('AIO-Agent');
    expect(app.bindings.get(itemId)).toMatchObject({ origin: ORIGIN, username: 'stand-in-user', vaultItemRef: itemId });
    // No password in the binding row, and the fill's two locks still hold on the stand-in.
    expect(Object.keys(app.bindings.get(itemId)!).sort()).toEqual(['createdAt', 'origin', 'username', 'vaultItemRef']);
    await expect(app.vault.getSecretForFill({ vaultItemRef: itemId, origin: ORIGIN, kind: 'password' })).resolves.not.toBe('');
    await expect(app.vault.getSecretForFill({ vaultItemRef: itemId, origin: 'https://other.invalid', kind: 'password' }))
      .rejects.toMatchObject({ code: 'origin_mismatch' });

    // Restoration: item out of the folder, folder gone, vault locked, and the item body otherwise unchanged.
    const before = readFileSync(join(target, standIn.STATE_FILE), 'utf8');
    expect(standIn.restore(target)).toEqual({
      locked: true, folders: [], items: [{ id: itemId, name: standIn.FIXTURE_ITEM_NAME, folderName: null }],
    });
    const after = JSON.parse(readFileSync(join(target, standIn.STATE_FILE), 'utf8')) as { items: { login: unknown }[] };
    expect(after.items[0]!.login).toEqual((JSON.parse(before) as typeof after).items[0]!.login);
  });

  it('refuses a locked vault, and a wrong item reference, without changing anything', async () => {
    const { target, script, passwordFile } = installed();
    const app = appVault(script, passwordFile);
    await expect(app.vault.enrolExistingCredential({ item: 'x', origin: ORIGIN })).rejects.toMatchObject({ code: 'vault_locked' });
    await app.unlock();
    const error = await app.vault.enrolExistingCredential({ item: 'not-an-item', origin: ORIGIN, moveIntoFolder: true }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CredentialVaultError);
    expect(standIn.inspect(target).items[0]!.folderName).toBeNull();
    expect(app.bindings.size).toBe(0);
  });

  it('treats a session as stale once another unlock has rotated it, and recovers on a fresh unlock', async () => {
    const { target, script, passwordFile } = installed();
    const app = appVault(script, passwordFile);
    await app.unlock();
    const itemId = standIn.inspect(target).items[0]!.id;
    // Someone else unlocks: the app's held token is now stale, which the vault reports as a bw failure.
    standIn.runBw(['unlock', '--passwordenv', 'BW_PASSWORD', '--raw'], { dir: target, env: { BW_PASSWORD: 'x' } });
    await expect(app.vault.enrolExistingCredential({ item: itemId, origin: ORIGIN })).rejects.toMatchObject({ code: 'bw_command_failed' });
    await app.unlock();
    await expect(app.vault.enrolExistingCredential({ item: itemId, origin: ORIGIN })).rejects.toMatchObject({ code: 'item_outside_agent_folder' });
  });

  it('keeps a corrupt or hand-edited state file from being treated as a vault', () => {
    const { target } = installed();
    writeFileSync(join(target, standIn.STATE_FILE), 'not json');
    expect(() => standIn.runBw(['sync'], { dir: target })).toThrow();
  });
});
