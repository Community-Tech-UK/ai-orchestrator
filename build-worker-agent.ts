import { execFileSync } from 'node:child_process';
import * as path from 'node:path';
import * as esbuild from 'esbuild';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import { WORKER_NATIVE_MODULES } from './src/worker-agent/worker-self-update-dependencies';

const packageJson = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { version?: string };
const workerAgentVersion = packageJson.version ?? '0.1.0';
// Keep the MJS as the sole source of role guidance, including in the bundle fed to SEA.
const preCompactRoleHookBase64 = fs.readFileSync('src/main/cli/hooks/precompact-role-hook.mjs').toString('base64');
// The extension a worker node's Chrome loads lives in this same checkout. The
// relay tells the extension this version so it can reload onto matching code.
const extensionManifest = JSON.parse(
  fs.readFileSync('resources/browser-extension/manifest.json', 'utf8'),
) as { version?: string };
// The self-updater builds a candidate beside the live bundle and only swaps it
// in after it passes a self-check (src/worker-agent/worker-self-update.ts).
const workerOutfile = process.env['AIO_WORKER_BUILD_OUTFILE'] || 'dist/worker-agent/index.js';
// Unique per build. The relay and Chrome's native host are the same bundle, so
// a native host whose id differs from the relay's is running an older build.
// A caller may name the id instead (dev-app.js names one from the bundle's own
// content, so building the same checkout twice gives the same bytes).
const fixedBuildId = process.env['AIO_WORKER_FIXED_BUILD_ID'];
if (fixedBuildId !== undefined && !/^[A-Za-z0-9._-]{1,64}$/.test(fixedBuildId)) {
  throw new Error('AIO_WORKER_FIXED_BUILD_ID must be 1 to 64 letters, digits, dots, underscores or hyphens');
}
const workerBuildId = fixedBuildId ?? `${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;

async function build(): Promise<void> {
  // The same pinned, checksummed fetch used by desktop packaging.
  execFileSync(process.execPath, ['scripts/fetch-rtk-binaries.js', '--current-platform'], { stdio: 'inherit' });
  await Promise.all([
    esbuild.build({
      entryPoints: ['src/worker-agent/index.ts'],
      bundle: true,
      platform: 'node',
      target: 'node22',
      outfile: workerOutfile,
      format: 'cjs',
      // Loaded from node_modules at runtime; the self-updater checks them before an npm install.
      external: ['electron', 'original-fs', ...WORKER_NATIVE_MODULES],
      tsconfig: 'tsconfig.worker.json',
      define: {
        __AIO_WORKER_PRECOMPACT_HOOK_BASE64__: JSON.stringify(preCompactRoleHookBase64),
        'process.env.AIO_WORKER_AGENT_VERSION': JSON.stringify(workerAgentVersion),
        'process.env.AIO_WORKER_BUILD_ID': JSON.stringify(workerBuildId),
        ...(extensionManifest.version
          ? { 'process.env.AIO_WORKER_EXTENSION_VERSION': JSON.stringify(extensionManifest.version) }
          : {}),
      },
      banner: {
        js: '#!/usr/bin/env node',
      },
      logLevel: 'info',
    }),
    esbuild.build({
      entryPoints: ['scripts/worker-tools/axe-audit.mjs'],
      bundle: true,
      platform: 'node',
      target: 'node22',
      outfile: 'dist/worker-tools/axe-audit.mjs',
      format: 'esm',
      banner: {
        js: '#!/usr/bin/env node',
      },
      logLevel: 'info',
    }),
  ]);

  const assetRoot = path.dirname(workerOutfile);
  fs.mkdirSync(path.join(assetRoot, 'hooks'), { recursive: true });
  fs.copyFileSync('src/main/cli/hooks/rtk-defer-hook.mjs', path.join(assetRoot, 'hooks', 'rtk-defer-hook.mjs'));
  const rtkPlatform = `${process.platform}-${process.arch}`;
  const rtkSource = path.join('resources', 'rtk', rtkPlatform);
  if (fs.existsSync(rtkSource)) fs.cpSync(rtkSource, path.join(assetRoot, 'rtk', rtkPlatform), { recursive: true });

  console.log(`Worker agent built -> ${workerOutfile}`);
  console.log('Worker axe runner built -> dist/worker-tools/axe-audit.mjs');
}

build().catch((err) => {
  console.error('Build failed:', err);
  process.exit(1);
});
