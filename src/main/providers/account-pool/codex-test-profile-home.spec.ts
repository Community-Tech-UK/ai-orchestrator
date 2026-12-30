import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { codexTestProfileHasSignIn, existingCodexTestProfileHome } from './codex-test-profile-home';

/** Makes `lstat` fail with a code a test cannot stage with real folders on every platform. */
const lstatFailure = vi.hoisted(() => ({ code: null as string | null }));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    lstatSync: (target: string) => {
      if (lstatFailure.code) throw Object.assign(new Error(lstatFailure.code), { code: lstatFailure.code });
      return actual.lstatSync(target);
    },
  };
});

let tempRoot: string;
let profilesRoot: string;

beforeEach(() => {
  tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-test-profile-home-')));
  profilesRoot = path.join(tempRoot, 'codex-cli-profiles');
  fs.mkdirSync(profilesRoot);
});

afterEach(() => {
  lstatFailure.code = null;
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe('existingCodexTestProfileHome', () => {
  it('answers with a plain folder directly under the profiles root', () => {
    fs.mkdirSync(path.join(profilesRoot, 'lt-codex-abc'));
    expect(existingCodexTestProfileHome('lt-codex-abc', profilesRoot)).toBe(path.join(profilesRoot, 'lt-codex-abc'));
  });

  it('answers null for a missing folder and creates nothing', () => {
    expect(existingCodexTestProfileHome('lt-codex-abc', profilesRoot)).toBeNull();
    expect(fs.readdirSync(profilesRoot)).toEqual([]);
  });

  it('fails when it cannot look, so nobody takes the folder for gone', () => {
    fs.mkdirSync(path.join(profilesRoot, 'lt-codex-abc'));
    lstatFailure.code = 'EACCES';
    expect(() => existingCodexTestProfileHome('lt-codex-abc', profilesRoot)).toThrow('EACCES');
  });

  it('answers null for a file in the folder\'s place', () => {
    fs.writeFileSync(path.join(profilesRoot, 'lt-codex-abc'), 'x');
    expect(existingCodexTestProfileHome('lt-codex-abc', profilesRoot)).toBeNull();
  });

  it('refuses a link to a folder, so a deletion can never follow it', () => {
    const elsewhere = path.join(tempRoot, 'real-sign-in');
    fs.mkdirSync(elsewhere);
    fs.writeFileSync(path.join(elsewhere, 'auth.json'), '{}');
    fs.symlinkSync(elsewhere, path.join(profilesRoot, 'lt-codex-abc'), 'dir');
    expect(existingCodexTestProfileHome('lt-codex-abc', profilesRoot)).toBeNull();
    expect(fs.existsSync(path.join(elsewhere, 'auth.json'))).toBe(true);
  });

  it('answers null for the existing sign-in and for ids that are not safe names', () => {
    fs.mkdirSync(path.join(profilesRoot, 'legacy'));
    expect(existingCodexTestProfileHome('legacy', profilesRoot)).toBeNull();
    expect(existingCodexTestProfileHome('../outside', profilesRoot)).toBeNull();
    expect(existingCodexTestProfileHome('a/b', profilesRoot)).toBeNull();
    expect(existingCodexTestProfileHome('', profilesRoot)).toBeNull();
  });
});

describe('codexTestProfileHasSignIn', () => {
  it('answers whether the folder holds a sign-in file', () => {
    expect(codexTestProfileHasSignIn('lt-codex-abc', profilesRoot)).toBe(false);
    fs.mkdirSync(path.join(profilesRoot, 'lt-codex-abc'));
    expect(codexTestProfileHasSignIn('lt-codex-abc', profilesRoot)).toBe(false);
    fs.writeFileSync(path.join(profilesRoot, 'lt-codex-abc', 'auth.json'), '');
    expect(codexTestProfileHasSignIn('lt-codex-abc', profilesRoot)).toBe(true);
  });

  it('does not count a link in the sign-in file\'s place', () => {
    const elsewhere = path.join(tempRoot, 'auth.json');
    fs.writeFileSync(elsewhere, '');
    fs.mkdirSync(path.join(profilesRoot, 'lt-codex-abc'));
    fs.symlinkSync(elsewhere, path.join(profilesRoot, 'lt-codex-abc', 'auth.json'));
    expect(codexTestProfileHasSignIn('lt-codex-abc', profilesRoot)).toBe(false);
  });

  // A real folder this user cannot search: the folder itself can be looked at, the file inside cannot.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('fails rather than answering signed out when the folder cannot be searched', () => {
    const home = path.join(profilesRoot, 'lt-codex-abc');
    fs.mkdirSync(home);
    fs.writeFileSync(path.join(home, 'auth.json'), '');
    fs.chmodSync(home, 0o000);
    try {
      expect(() => codexTestProfileHasSignIn('lt-codex-abc', profilesRoot)).toThrow(/EACCES/);
    } finally {
      fs.chmodSync(home, 0o700);
    }
  });
});
