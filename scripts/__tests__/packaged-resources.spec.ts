/**
 * A packaged Harness reads these files from `process.resourcesPath`, and electron-builder.json is
 * what puts them there. A missing entry works in every development copy and only fails once
 * installed: the loop recipes were never packaged, so gated goals and loops could not start (LT-1546).
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

type Platform = 'mac' | 'linux' | 'win';
interface ExtraResource { from: string; to: string; filter?: string[] }
type BuilderConfig = { extraResources: ExtraResource[] } & Record<Platform, { extraResources: ExtraResource[] }>;

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
// The packager's own matcher, so a filter here means exactly what it means in a build.
const { FileMatcher } = require('app-builder-lib/out/fileMatcher') as {
  FileMatcher: new (from: string, to: string, expand: (text: string) => string, filter?: string[]) => {
    from: string; to: string; createFilter(): (file: string, stat: { isDirectory(): boolean }) => boolean;
  };
};
const config = JSON.parse(readFileSync(join(root, 'electron-builder.json'), 'utf8')) as BuilderConfig;

const PLATFORMS: Platform[] = ['mac', 'linux', 'win'];
const NODE_PLATFORM: Record<Platform, string> = { mac: 'darwin', linux: 'linux', win: 'win32' };
const RECIPES = ['coding', 'investigation', 'doc-work'];
const RECIPE_FILES = ['recipe.json', 'stages/plan.md', 'stages/implement.md', 'stages/review.md'];

/** The project file a build copies to `<resources>/<target>`, or null when it copies none. */
function packagedFrom(platform: Platform, target: string): string | null {
  const expand = (text: string): string => text.replaceAll('${arch}', 'x64');
  for (const entry of [...config.extraResources, ...config[platform].extraResources]) {
    const matcher = new FileMatcher(join(root, entry.from), entry.to, expand, entry.filter);
    const to = matcher.to.replaceAll('\\', '/');
    if (to === target) return matcher.from;
    if (!target.startsWith(`${to}/`)) continue;
    const source = join(matcher.from, target.slice(to.length + 1));
    if (matcher.createFilter()(source, { isDirectory: () => false })) return source;
  }
  return null;
}

/** What each file in src/main reads from `process.resourcesPath`. */
const READS: Record<string, (platform: Platform) => string[]> = {
  'cli/hooks/hook-path-resolver.ts': () =>
    ['hooks/defer-permission-hook.mjs', 'hooks/rtk-defer-hook.mjs', 'hooks/precompact-role-hook.mjs'],
  'cli/rtk/rtk-runtime.ts': (platform) => [`rtk/${NODE_PLATFORM[platform]}-x64/${exe(platform, 'rtk')}`],
  'desktop-gateway/platform/darwin-helper-client.ts': (platform) =>
    platform === 'mac' ? ['desktop-helper/desktop-helper'] : [],
  'instance/lifecycle/spawn-config-builder.ts': () => ['config/mcp-servers.json'],
  'ipc/handlers/app-handlers.ts': () =>
    ['BROWSER_AUTOMATION_SETUP.md', 'runbooks/doctor-updates-and-artifacts.md', 'runbooks/command-help-and-palette.md']
      .map((file) => `docs/${file}`),
  'mcp/provider-mcp-config-discovery.ts': () => ['config/mcp-servers.json'],
  'orchestration/loop-control-cli-path.ts': (platform) => [`loop-control-cli/${exe(platform, 'aio-loop-control')}`],
  'orchestration/loop-recipes.ts': () =>
    RECIPES.flatMap((recipe) => RECIPE_FILES.map((file) => `loop-recipes/${recipe}/${file}`)),
  'plan-queue/plan-queue-gate-receipts.ts': () => ['scripts/remote-checks/checks.js', 'scripts/run-tests-quiet.js', 'scripts/remote-checks/redact-output.js'],
  'plan-queue/remote/queue-live.ts': () => ['scripts/remote-checks/queue-live.js'],
  // The worker program looks for these folders beside itself (src/worker-agent/service/support-files.ts).
  'remote-node/worker-mode-runtime-service.ts': (platform) => [
    exe(platform, 'aio-worker'), 'worker-tools/axe-audit.mjs', 'hooks/rtk-defer-hook.mjs',
    `rtk/${NODE_PLATFORM[platform]}-x64/${exe(platform, 'rtk')}`,
  ].map((file) => `worker-agent-cli/${file}`),
  'sandbox/seatbelt.ts': () => ['sandbox/aio-seatbelt-base.sbpl'],
  'util/aio-mcp-cli-path.ts': (platform) => [`aio-mcp-cli/${exe(platform, 'aio-mcp')}`],
  'window-manager.ts': (platform) => ({ mac: [], linux: ['icon.png'], win: ['icon.ico'] })[platform],
};

function exe(platform: Platform, name: string): string {
  return platform === 'win' ? `${name}.exe` : name;
}

/** Built or downloaded before packaging, so a fresh checkout does not have them. */
const MADE_BY_THE_BUILD = /^(dist|resources\/(rtk|embedding-model))\//;

describe('files a packaged Harness reads from its resources folder', () => {
  it('lists every src/main file that uses process.resourcesPath', () => {
    const main = join(root, 'src/main');
    const users = (readdirSync(main, { recursive: true }) as string[])
      .map((file) => file.replaceAll('\\', '/'))
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
      .filter((file) => readFileSync(join(main, file), 'utf8').includes('process.resourcesPath'));
    expect(users.sort()).toEqual(Object.keys(READS).sort());
  });

  describe.each(PLATFORMS)('on %s', (platform) => {
    it.each(Object.keys(READS))('packages what %s reads', (reader) => {
      for (const target of READS[reader]!(platform)) expectPackaged(platform, target);
    });

    it('packages the search model, which is found by walking up from the app', () => {
      expectPackaged(platform, 'embedding-model/bge-small-en-v1.5-int8/model.onnx');
    });
  });
});

function expectPackaged(platform: Platform, target: string): void {
  const source = packagedFrom(platform, target);
  expect(source, `electron-builder.json does not package ${target}`).not.toBeNull();
  const local = relative(root, source!).replaceAll('\\', '/');
  if (!MADE_BY_THE_BUILD.test(local)) expect(existsSync(source!), `${local} does not exist`).toBe(true);
}
