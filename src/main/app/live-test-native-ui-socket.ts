/**
 * Live-test copies only: the native UI control (live-test-native-ui-handlers.ts) on a socket in the copy's own profile,
 * so a check can use the menus, message boxes and window while the page is stopped or gone (the CDP route goes through
 * the page). One line of JSON in, one line out, the same payloads and replies as `electronAPI.liveTestNativeUi`. The
 * socket is owner-only (0600) inside the owned live-test profile; `scripts/remote-checks/native-ui.js` is its client,
 * run with `dev-app.js shell` on the copy's computer. Not on Windows copies (no Unix socket there).
 */

import { chmodSync, rmSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { LiveTestNativeUiPayloadSchema, type LiveTestNativeUiPayload } from '@contracts/schemas/instance';
import type { IpcResponse } from '../../shared/types/ipc.types';
import { getLogger } from '../logging/logger';
import { registerCleanup } from '../util/cleanup-registry';
import { harnessLiveTestDataPath } from './live-test-context';

const logger = getLogger('LiveTestNativeUi');
export const LIVE_TEST_NATIVE_UI_SOCKET = 'live-test-native-ui.sock';
const MAX_REQUEST_BYTES = 16 * 1024;
const REQUEST_TIMEOUT_MS = 15_000;

export function startLiveTestNativeUiSocket(run: (payload: LiveTestNativeUiPayload) => IpcResponse): void {
  const dataPath = harnessLiveTestDataPath();
  if (!dataPath || process.platform === 'win32') return;
  const socketPath = join(dataPath, LIVE_TEST_NATIVE_UI_SOCKET);
  rmSync(socketPath, { force: true });

  const server = createServer((socket: Socket) => {
    let buffered = '';
    let answered = false;
    const reply = (response: IpcResponse): void => {
      if (answered) return;
      answered = true;
      socket.end(`${JSON.stringify(response)}\n`);
    };
    const fail = (code: string, message: string): void => reply({ success: false, error: { code, message, timestamp: Date.now() } });
    socket.setEncoding('utf8');
    socket.setTimeout(REQUEST_TIMEOUT_MS, () => socket.destroy());
    socket.on('data', (chunk: string) => {
      if (answered) return;
      buffered += chunk;
      const newline = buffered.indexOf('\n');
      if (newline < 0) {
        if (buffered.length > MAX_REQUEST_BYTES) fail('VALIDATION_FAILED', 'Request too large.');
        return;
      }
      let request: unknown;
      try {
        request = JSON.parse(buffered.slice(0, newline));
      } catch {
        return fail('VALIDATION_FAILED', 'Not JSON.');
      }
      const parsed = LiveTestNativeUiPayloadSchema.safeParse(request);
      if (!parsed.success) return fail('VALIDATION_FAILED', parsed.error.message);
      try {
        reply(run(parsed.data));
      } catch (error) {
        // A menu item's own handler can throw; on this route nothing else would catch it in the main process.
        logger.warn('Live-test native UI request failed', { action: parsed.data.action, error: String(error) });
        fail('LIVE_TEST_NATIVE_UI_FAILED', error instanceof Error ? error.message : String(error));
      }
    });
    socket.on('error', () => socket.destroy());
  });
  server.on('error', (error) => logger.warn('Live-test native UI socket stopped', { error: String(error) }));
  server.listen(socketPath, () => {
    chmodSync(socketPath, 0o600);
    logger.info('Live-test native UI socket listening', { socket: LIVE_TEST_NATIVE_UI_SOCKET });
  });
  registerCleanup(() => new Promise<void>((resolve) => server.close(() => resolve())));
}
