import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }),
}));

import { initializeHarnessLiveTest, LIVE_TEST_OVERRIDES_DIR } from '../../app/live-test-context';
import type { Instance } from '../../../shared/types/instance.types';
import { tryLiveClaudeSwitch } from '../../instance/lifecycle/runtime-live-switch';
import { ClaudeCliAdapter } from './claude-cli-adapter';

const STAND_IN = resolve(__dirname, '../../../../scripts/remote-checks/claude-limit-stand-in.js');
const dirs: string[] = [];
afterEach(() => {
  initializeHarnessLiveTest({ env: {}, appDataPath: '/unused', isPackaged: false, execPath: process.execPath });
  dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true }));
});

/** A real owned live-test profile (dev mode) with the shipped stand-in installed in it. */
function ownedProfile() {
  const root = realpathSync(mkdtempSync('/tmp/aio-lt-standin-'));
  dirs.push(root);
  const data = join(root, 'profile');
  mkdirSync(join(data, LIVE_TEST_OVERRIDES_DIR), { recursive: true, mode: 0o700 });
  chmodSync(data, 0o700);
  const executablePath = realpathSync(process.execPath);
  const ownerFile = join(root, 'livetest-owner.json');
  writeFileSync(ownerFile, JSON.stringify({ schemaVersion: 1, mode: 'dev', tree: 'a'.repeat(40), dataPath: data, executablePath, port: 9877 }), { mode: 0o600 });
  writeFileSync(join(data, '.aio-livetest-profile.json'), JSON.stringify({ schemaVersion: 1, mode: 'dev', dataPath: data }), { mode: 0o600 });
  const installed = join(data, LIVE_TEST_OVERRIDES_DIR, 'claude');
  copyFileSync(STAND_IN, installed);
  chmodSync(installed, 0o700);
  initializeHarnessLiveTest({
    appDataPath: join(root, 'normal'), isPackaged: false, execPath: executablePath,
    env: { AIO_LIVETEST: '1', AIO_LIVETEST_USER_DATA_PATH: data, AIO_LIVETEST_OWNER_FILE: ownerFile },
  });
  return { root, installed };
}

describe('Claude limit stand-in', () => {
  it('answers the version probe without contacting a provider', () => {
    const result = spawnSync(process.execPath, [STAND_IN, '--version'], { encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Claude Code');
  });

  it('is what a new Claude adapter spawns in an owned live-test profile, and its limit reaches the adapter', async () => {
    const { root, installed } = ownedProfile();
    const log = join(root, 'stand-in.log');
    const adapter = new ClaudeCliAdapter({ residentClaude: true, workingDirectory: root, env: { AIO_STAND_IN_LOG: log, AIO_STAND_IN_RESET_MINUTES: '4' } });
    expect(adapter.getConfig().command).toBe(installed);

    const telemetry: Array<{ status?: string; resetsAt?: number }> = [];
    adapter.on('rate-limit-telemetry', info => telemetry.push(info));
    const before = Math.floor(Date.now() / 1000);
    try {
      await adapter.spawn();
      await adapter.sendInput('hello');
      await vi.waitFor(() => expect(telemetry).toHaveLength(1), { timeout: 15_000 });
    } finally {
      await adapter.terminate(true).catch(() => undefined);
    }

    expect(telemetry[0]?.status).toBe('rejected');
    expect(telemetry[0]!.resetsAt!).toBeGreaterThanOrEqual(before + 4 * 60);
    expect(telemetry[0]!.resetsAt!).toBeLessThanOrEqual(before + 4 * 60 + 30);
    const events = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line).event);
    expect(events).toEqual(expect.arrayContaining(['start', 'limit-reported']));
  }, 30_000);

  describe('effort-mismatch mode', () => {
    const readLog = (file: string) => readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));

    /** A resident adapter on the owned stand-in whose effort switch is acknowledged and never applied. */
    async function mismatchedAdapter() {
      const { root, installed } = ownedProfile();
      writeFileSync(join(dirname(installed), 'claude-stand-in.json'), '{"mode":"effort-mismatch"}');
      const log = join(root, 'stand-in.log');
      const adapter = new ClaudeCliAdapter({ residentClaude: true, workingDirectory: root, reasoningEffort: 'high', env: { AIO_STAND_IN_LOG: log } });
      await adapter.spawn();
      await adapter.sendInput('hello');
      await vi.waitFor(() => expect(readLog(log).map(event => event.event)).toContain('answered'), { timeout: 15_000 });
      return { adapter, log, root };
    }

    it('makes the real adapter refuse an effort switch it can see did not apply, and keep its own effort', async () => {
      const { adapter, log } = await mismatchedAdapter();
      try {
        expect(adapter.getAdapterCapabilities().residentSession).toBe(true);
        const pidBefore = adapter.getPid();
        const result = await adapter.applyLiveRuntime({ effort: 'low' });
        expect(result).toEqual({ ok: false, reason: 'the CLI reports effort high after switching to low' });
        // Nothing was committed: a later respawn keeps asking for the effort the session really has.
        expect((adapter as unknown as { spawnOptions: { reasoningEffort?: string } }).spawnOptions.reasoningEffort).toBe('high');
        expect(adapter.getPid()).toBe(pidBefore);

        const events = readLog(log);
        expect(events.map(event => event.event)).toEqual(['start', 'answered', 'effort-requested', 'settings-read']);
        expect(events[0]).toMatchObject({ pid: pidBefore, startedEffort: 'high' });
        expect(events[2]).toMatchObject({ requested: 'low', applied: 'high' });
      } finally {
        await adapter.terminate(true).catch(() => undefined);
      }
    }, 30_000);

    it('sends the reconciler to the restart-with-summary path: no in-place notice and the instance is untouched', async () => {
      const { adapter } = await mismatchedAdapter();
      const instance = { id: 'inst-1', provider: 'claude', currentModel: 'claude-sonnet-4-6', reasoningEffort: 'high', executionLocation: { type: 'local' },
        contextUsage: { used: 50_000, total: 200_000, percentage: 25, occupancyReported: true, occupancyIsAggregate: false } } as unknown as Instance;
      const owner = { assertCurrent: vi.fn(), emitSystemNotice: vi.fn(), queueUpdate: vi.fn(), emitRuntimeChanged: vi.fn() };
      try {
        const switched = await tryLiveClaudeSwitch({
          diff: { providerChanged: false, modelChanged: false, reasoningChanged: true, runtimeTargetChanged: false, yoloModeChanged: false,
            copilotAccountChanged: false, accountProfileChanged: false, hasChanges: true },
          desired: { provider: 'claude', reasoningEffort: 'low' },
          instance, adapter, oldModel: 'claude-sonnet-4-6', oldReasoningEffort: 'high', ...owner,
        });
        expect(switched).toBe(false);
        expect(instance.reasoningEffort).toBe('high');
        expect(owner.emitSystemNotice).not.toHaveBeenCalled();
        expect(owner.queueUpdate).not.toHaveBeenCalled();
        expect(owner.emitRuntimeChanged).not.toHaveBeenCalled();
      } finally {
        await adapter.terminate(true).catch(() => undefined);
      }
    }, 30_000);
  });

  it('does not replace the real command outside a live test', () => {
    expect(new ClaudeCliAdapter().getConfig().command).toBe('claude');
  });
});
