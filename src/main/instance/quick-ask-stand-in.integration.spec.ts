/**
 * Quick ask against the live-test stand-in `claude` (scripts/remote-checks/claude-limit-stand-in.js): the real stand-in
 * process, the real input formatter and control channel the Claude adapter uses, and the real `askQuick`. Only the
 * session manager and the model-call recorder are replaced. It shows that the stand-in's two scripted side-question
 * replies reach Harness's own handling and come out as the live check expects.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Instance } from '../../shared/types/instance.types';
import type { InstanceManager } from './instance-manager';

vi.mock('./lifecycle/adapter-loan-registry', () => ({
  isAdapterOnLoan: () => false,
  isRuntimeChangeInFlight: () => false,
}));
vi.mock('../core/system/model-call-recorder', () => ({ recordModelCall: vi.fn() }));

import { askQuick } from './quick-ask-service';
import { ClaudeControlChannel } from '../cli/adapters/claude-control-channel';
import { InputFormatter } from '../cli/input-formatter';

const STAND_IN = resolve(__dirname, '../../../scripts/remote-checks/claude-limit-stand-in.js');

interface Session { child: ChildProcessWithoutNullStreams; manager: InstanceManager; settingsFile: string; sawAssistant: Promise<void> }

const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

/** A resident stand-in session that has produced one assistant reply, wired the way ClaudeCliAdapter wires a real one. */
async function startSession(settings: Record<string, unknown>): Promise<Session> {
  const dir = mkdtempSync(join(tmpdir(), 'quick-ask-stand-in-'));
  const script = join(dir, 'claude');
  const settingsFile = join(dir, 'claude-stand-in.json');
  copyFileSync(STAND_IN, script);
  writeFileSync(settingsFile, JSON.stringify({ mode: 'work', workSeconds: 0, ...settings }));
  const child = spawn(process.execPath, [script, '-p'], { stdio: 'pipe' });
  cleanups.push(() => { child.kill(); rmSync(dir, { recursive: true, force: true }); });

  const channel = new ClaudeControlChannel();
  const formatter = new InputFormatter(child.stdin);
  let heardAssistant: () => void = () => undefined;
  const sawAssistant = new Promise<void>((resolveAssistant) => { heardAssistant = resolveAssistant; });
  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line) as Record<string, unknown>;
    if (message['type'] === 'control_response') channel.handleResponse(message);
    if (message['type'] === 'assistant') heardAssistant();
  });
  await formatter.sendMessage('first turn');
  await sawAssistant;

  const instance = {
    id: 'one', provider: 'claude', currentModel: 'claude-sonnet',
    outputBuffer: [{ id: 'm', type: 'assistant', content: 'Stand-in worked and changed nothing.', timestamp: 1 }],
  } as unknown as Instance;
  const adapter = {
    requestControl: (subtype: string, fields: Record<string, unknown>, timeoutMs: number) =>
      channel.request(formatter, subtype, fields, { timeoutMs }),
    getAdapterCapabilities: () => ({ residentSession: true }),
  };
  const manager = { getInstance: () => instance, getAdapter: () => adapter } as unknown as InstanceManager;
  return { child, manager, settingsFile, sawAssistant };
}

describe('Quick ask through the stand-in claude', () => {
  it('shows the empty-answer message for a synthetic reply', async () => {
    const { manager } = await startSession({ sideQuestion: 'synthetic' });
    expect(await askQuick(manager, 'one', 'What did we decide?')).toEqual({
      ok: false, code: 'no-answer', message: 'No answer came back from this session.',
    });
  });

  it('names both models for a refusal fallback', async () => {
    const { manager } = await startSession({ sideQuestion: 'refusal-fallback' });
    expect(await askQuick(manager, 'one', 'What did we decide?')).toMatchObject({
      ok: true,
      answer: 'Stand-in answer from the fallback model.',
      notice: 'This answer came from live-test-fallback-model because live-test-original-model declined the question.',
    });
  });

  it('answers plainly with no notice, and can show each shape in turn on one session', async () => {
    const { manager, settingsFile } = await startSession({ sideQuestion: 'answer' });
    const plain = await askQuick(manager, 'one', 'First?');
    expect(plain).toMatchObject({ ok: true, answer: 'Stand-in answer.' });
    expect(plain).not.toHaveProperty('notice');

    writeFileSync(settingsFile, JSON.stringify({ mode: 'work', workSeconds: 0, sideQuestion: 'synthetic' }));
    expect(await askQuick(manager, 'one', 'Second?')).toMatchObject({ ok: false, code: 'no-answer' });
  });
});
