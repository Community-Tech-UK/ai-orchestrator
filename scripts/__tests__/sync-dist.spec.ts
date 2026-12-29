import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, cpSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

const specDirectory = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(specDirectory, '../..');
const scriptPath = resolve(repoRoot, 'scripts/sync-dist.js');

describe('sync-dist script', () => {
  it('copies worker-agent runtime dependencies to the top-level dist layout', () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'sync-dist-'));
    const tempScriptDir = join(tempRoot, 'scripts');
    mkdirSync(tempScriptDir, { recursive: true });
    cpSync(scriptPath, join(tempScriptDir, 'sync-dist.js'));

    const distRoot = join(tempRoot, 'dist');
    writeFileSync(joinInDist(distRoot, 'src/main/index.js'), 'main');
    writeFileSync(joinInDist(distRoot, 'src/preload/preload.js'), 'preload');
    writeFileSync(joinInDist(distRoot, 'src/shared/types.js'), 'shared');
    writeFileSync(joinInDist(distRoot, 'src/worker-agent/worker-config.js'), 'worker config');
    writeFileSync(joinInDist(distRoot, 'src/worker-agent/cli/pairing-config.js'), 'pairing config');
    writeFileSync(joinInDist(distRoot, 'worker-agent/index.js'), 'bundled worker');

    execFileSync(process.execPath, [join(tempScriptDir, 'sync-dist.js')], {
      cwd: tempRoot,
      stdio: 'pipe',
    });

    expect(readFileSync(join(distRoot, 'main/index.js'), 'utf8')).toBe('main');
    expect(readFileSync(join(distRoot, 'worker-agent/worker-config.js'), 'utf8')).toBe('worker config');
    expect(readFileSync(join(distRoot, 'worker-agent/cli/pairing-config.js'), 'utf8')).toBe('pairing config');
    expect(readFileSync(join(distRoot, 'worker-agent/index.js'), 'utf8')).toBe('bundled worker');
    expect(existsSync(join(distRoot, 'src/worker-agent/worker-config.js'))).toBe(true);
  });

  describe('builds that overlap or stop early', () => {
    /** A small compiled tree with its own copy of the script. */
    const makeProject = () => {
      const root = mkdtempSync(join(tmpdir(), 'sync-dist-overlap-'));
      mkdirSync(join(root, 'scripts'));
      cpSync(scriptPath, join(root, 'scripts/sync-dist.js'));
      writeFileSync(joinInDist(join(root, 'dist'), 'src/main/index.js'), 'main');
      return root;
    };
    /** Runs the script with `code` run straight after its first copy. */
    const layOut = (root: string, code: string) => {
      const hook = join(root, 'hook.cjs');
      writeFileSync(hook, `
        const fs = require('node:fs');
        const copy = fs.cpSync;
        fs.cpSync = (...args) => { copy(...args); fs.cpSync = copy; ${code} };
      `);
      return spawnSync(process.execPath, ['--require', hook, 'scripts/sync-dist.js'], { cwd: root, encoding: 'utf8' });
    };

    it('keeps a second build out until the first has finished', async () => {
      const root = makeProject();
      // The second build notes when it starts, and what it finds once it is let in to make its mark.
      writeFileSync(join(root, 'second.cjs'), `
        const fs = require('node:fs');
        const write = fs.writeFileSync;
        write('second-started', '');
        fs.writeFileSync = (...args) => {
          fs.writeFileSync = write;
          write('second-found', fs.existsSync('dist/sync-unfinished') ? 'the first still copying' : 'the first finished');
          write(...args);
        };
      `);
      const first = layOut(root, `
        const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
        require('node:child_process').spawn(process.execPath, ['--require', './second.cjs', 'scripts/sync-dist.js'], { stdio: 'ignore' }).unref();
        while (!fs.existsSync('second-started')) sleep(10);
        sleep(500);
        console.log('second let in early: ' + fs.existsSync('second-found'));
      `);
      expect(first.stderr).not.toContain('Error');
      expect(first.status).toBe(0);
      expect(first.stdout).toContain('second let in early: false');
      await vi.waitFor(() => {
        expect(readFileSync(join(root, 'second-found'), 'utf8')).toBe('the first finished');
        expect(existsSync(join(root, 'dist/sync-unfinished'))).toBe(false);
      }, { timeout: 10_000 });
    });

    it('leaves its mark when it is killed part way, and the next build clears it', () => {
      const root = makeProject();
      expect(layOut(root, "process.kill(process.pid, 'SIGKILL');").status).not.toBe(0);
      expect(existsSync(join(root, 'dist/main'))).toBe(true);
      expect(existsSync(join(root, 'dist/sync-unfinished'))).toBe(true);
      expect(layOut(root, '').status).toBe(0);
      expect(existsSync(join(root, 'dist/sync-unfinished'))).toBe(false);
    });
  });
});

function joinInDist(distRoot: string, relativePath: string): string {
  const target = join(distRoot, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  return target;
}
