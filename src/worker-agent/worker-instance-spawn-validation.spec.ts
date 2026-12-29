import { describe, expect, it } from 'vitest';
import type { SpawnParams } from './local-instance-manager';
import { validateWorkerSpawnDirectories } from './worker-instance-spawn-validation';

const params = (workingDirectory: string) => ({ workingDirectory }) as SpawnParams;

describe('validateWorkerSpawnDirectories', () => {
  it('says no working folders are set, and how to add one, when the list is empty', () => {
    expect(() => validateWorkerSpawnDirectories(params('/Users/me/work'), []))
      .toThrow(/no working folders set.*install-agent --workdir <folder>/);
  });

  it('still names the allowed folders when the folder is outside them', () => {
    expect(() => validateWorkerSpawnDirectories(params('/'), ['/Users/me/work']))
      .toThrow('Working directory "/" is not in allowed working directories: /Users/me/work');
  });

  it('accepts a folder inside an allowed one', () => {
    expect(() => validateWorkerSpawnDirectories(params('/Users/me/work/app'), ['/Users/me/work'])).not.toThrow();
  });

  it('accepts a folder inside a shared folder that ends with a slash, such as a whole drive', () => {
    expect(() => validateWorkerSpawnDirectories(params('/work/app'), ['/'])).not.toThrow();
  });
});
