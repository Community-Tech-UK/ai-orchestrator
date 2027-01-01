/**
 * Plan 18a: the RTK status handler returns the real "Where it applies" rows for
 * the stored scope, not just "some array". Suffix R6N6.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IpcResponse } from '../../validated-handler';

type IpcHandler = (event: unknown, payload?: unknown) => Promise<IpcResponse>;

const electronMocks = vi.hoisted(() => ({ handlers: new Map<string, IpcHandler>() }));
vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: IpcHandler) => {
      electronMocks.handlers.set(channel, handler);
    }),
  },
}));

const runtimeState = vi.hoisted(() => ({ version: '0.51.0' as string | null }));
vi.mock('../../../cli/rtk/rtk-runtime', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../cli/rtk/rtk-runtime')>(),
  getRtkRuntime: () => ({
    isAvailable: () => true,
    binarySource: () => 'bundled',
    version: () => runtimeState.version,
  }),
}));

vi.mock('../../../cli/rtk/rtk-tracking-reader', () => ({
  RtkTrackingReader: class {},
  getRtkTrackingReader: () => ({
    getDbPath: () => '/tmp/tracking.db',
    isAvailable: () => true,
    getSummary: vi.fn(),
    getRecentHistory: vi.fn(),
  }),
}));

const settingsValues = vi.hoisted(() => new Map<string, unknown>());
vi.mock('../../../core/config/settings-manager', () => ({
  getSettingsManager: () => ({ get: (key: string) => settingsValues.get(key) }),
}));

vi.mock('../../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import { registerRtkHandlers } from '../rtk-handlers';
import { _resetRtkRolloutForTesting } from '../../../cli/rtk/rtk-rollout';

interface StatusData {
  coverage: { surface: string; mode: string; note: string }[];
}

async function status(): Promise<StatusData> {
  const handler = electronMocks.handlers.get('rtk:get-status');
  if (!handler) throw new Error('rtk:get-status was not registered');
  const result = await handler({});
  if (!result.success) throw new Error(`status failed: ${JSON.stringify(result.error)}`);
  return result.data as StatusData;
}

function setSettings(enabled: boolean, scope: string): void {
  settingsValues.set('rtkEnabled', enabled);
  settingsValues.set('rtkBundledOnly', false);
  settingsValues.set('rtkAutoApproveScope', scope);
}

describe('rtk:get-status coverage (R6N6)', () => {
  beforeEach(() => {
    electronMocks.handlers.clear();
    _resetRtkRolloutForTesting();
    runtimeState.version = '0.51.0';
    registerRtkHandlers();
  });

  it('with the scope off, reports the real rows: approval hook, nothing for auto-approve or loops', async () => {
    setSettings(true, 'off');
    const { coverage } = await status();
    expect(coverage.map(({ surface, mode }) => [surface, mode])).toEqual([
      ['Claude asking for approval', 'Hook'],
      ['Claude auto-approve', 'Off'],
      ['Loops', 'Off'],
      ['Codex', 'Instructions only'],
      ['Copilot, Cursor, OpenCode, Grok', 'Instructions only'],
      ['Antigravity and Gemini', 'Instructions only'],
      ['Remote machines', 'Off'],
    ]);
    expect(coverage[0]).toEqual({
      surface: 'Claude asking for approval',
      mode: 'Hook',
      note: 'The approval hook also shortens command output.',
    });
  });

  it('with RTK switched off, the first row reports Off and says why', async () => {
    setSettings(false, 'off');
    const { coverage } = await status();
    expect(coverage[0]).toEqual({
      surface: 'Claude asking for approval',
      mode: 'Off',
      note: 'No hook: no usable RTK (Rust Token Killer) copy or the feature is off.',
    });
    expect(coverage.slice(1, 3).map(row => row.mode)).toEqual(['Off', 'Off']);
    expect(coverage.slice(3, 6).map(row => row.mode)).toEqual(['Off', 'Off', 'Off']);
  });

  it('passes the stored scope through to the session and loop rows', async () => {
    setSettings(true, 'sessions-only');
    const { coverage } = await status();
    expect(coverage[1]).toMatchObject({ surface: 'Claude auto-approve', mode: 'Hook' });
    expect(coverage[2]).toMatchObject({ surface: 'Loops', mode: 'Off' });
  });
});
