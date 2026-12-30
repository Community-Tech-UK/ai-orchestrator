/**
 * An update must change the copy it was started for, even when a newer nvm Node
 * (which Harness puts first on PATH) is installed beside the one that owns it.
 * Runs real scripts: `npm` starts with `#!/usr/bin/env node`, as the real one does.
 */
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CliInfo, CliType, DetectionResult } from '../cli-detection';
import { CliUpdateService } from '../cli-update-service';

describe.skipIf(process.platform === 'win32')('CliUpdateService with several nvm Node versions', () => {
  let home: string;

  const binDir = (version: string) => join(home, '.nvm/versions/node', version, 'bin');

  function writeScript(path: string, content: string): void {
    writeFileSync(path, content);
    chmodSync(path, 0o755);
  }

  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), 'cli-update-node-')));
    for (const version of ['v24.22.1', 'v24.22.2']) {
      const dir = binDir(version);
      mkdirSync(dir, { recursive: true });
      writeScript(join(dir, 'node'), `#!/bin/sh\necho "installed under ${version}"\n`);
      writeScript(join(dir, 'npm'), '#!/usr/bin/env node\n');
    }
    writeScript(join(binDir('v24.22.1'), 'codex'), '#!/bin/sh\n');
    writeScript(join(binDir('v24.22.1'), 'grok'), '#!/bin/sh\nexec npm install -g grok\n');
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  it.each<[CliType, string]>([
    ['codex', 'npm install'],
    ['grok', 'self-update that calls npm'],
  ])('updates %s under the Node that owns it (%s)', async (cli) => {
    const path = join(binDir('v24.22.1'), cli);
    const info: CliInfo = { name: cli, command: cli, displayName: cli, installed: true, version: '1.0.0', path };
    const service = new CliUpdateService({
      env: { HOME: home, PATH: '/usr/bin:/bin' },
      detection: {
        clearCache: () => undefined,
        detectAll: async (): Promise<DetectionResult> =>
          ({ detected: [info], available: [info], unavailable: [], timestamp: new Date(0) }),
        detectOne: async () => info,
        scanAllCliInstalls: async () => [{ path, version: '1.0.0' }],
      },
    });

    const result = await service.updateOne(cli);

    expect(result.status).toBe('updated');
    expect(result.stdout).toBe('installed under v24.22.1');
  });
});
