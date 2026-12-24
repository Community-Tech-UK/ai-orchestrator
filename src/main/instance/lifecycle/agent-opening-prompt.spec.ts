import { afterEach, describe, expect, it, vi } from 'vitest';
import { Writable } from 'node:stream';
import type { InstanceCreateConfig } from '../../../shared/types/instance.types';
import { getDefaultAgent } from '../../../shared/types/agent.types';
import { ClaudeCliAdapter } from '../../cli/adapters/claude-cli-adapter';
import { createInitializedAgentHarness, TestAcpCliAdapter } from '../../cli/adapters/acp-cli-adapter.test-helpers';
import { InputFormatter } from '../../cli/input-formatter';
import { GlobalPauseService } from '../../global-pause/global-pause-service';
import { continuityEntryToOutputMessage, outputMessageToContinuityEntry } from '../../session/continuity-message-projection';
import { sanitizeCreateConfig } from '../instance-manager-logging';
import { parseInternalInputEnvelope } from '../internal-input-provenance';
import { getInstanceProviderLimitHandler } from '../instance-provider-limit-handler';
import { buildInstanceRecord } from './instance-create-builder';
import { createInitialUserMessage } from './initial-user-message';
import { hasConfiguredInitialPrompt, recordInitialPromptIntent } from './initial-prompt-dispatch';
import { deliverInitialPromptAfterSpawn, sendInitialPromptWithAttachmentFallback } from './initial-prompt-recovery';

const getActive = vi.hoisted(() => vi.fn());
vi.mock('../../core/system/provider-limit-ledger', async importOriginal => ({
  ...await importOriginal<typeof import('../../core/system/provider-limit-ledger')>(),
  getProviderLimitLedgerPort: () => ({ getActive }),
}));
const text = 'Read plan one.\n\nThen read plan two.';

function setup() {
  getActive.mockReset().mockReturnValue(null);
  const onDelivery = vi.fn();
  const beforeDispatch = vi.fn();
  const config: InstanceCreateConfig = {
    workingDirectory: '/tmp/fictional', displayName: 'My project', isRenamed: true,
    agentOpeningPrompt: { text, onDelivery, beforeDispatch },
  };
  const instance = buildInstanceRecord(config, getDefaultAgent(), { defaultYoloMode: false, getParent: () => undefined });
  instance.provider = 'claude';
  recordInitialPromptIntent(instance, config);
  const adapter = new ClaudeCliAdapter({});
  const send = vi.spyOn(adapter, 'sendInput');
  const hold = vi.spyOn(getInstanceProviderLimitHandler(), 'holdAutomatedTurn');
  const deps = {
    providerLimitGate: { holdBeforeSend: vi.fn(() => false), handleSendError: vi.fn(() => false) },
    queuePausedPrompt: vi.fn(), emitAttachmentDropWarnings: vi.fn(),
  };
  const deliver = () => sendInitialPromptWithAttachmentFallback({
    instance, adapter, resolvedCliType: 'claude', message: text, contextBlock: 'Target context',
  }, deps);
  return { instance, config, onDelivery, beforeDispatch, deliver, adapter, send, hold, deps };
}

afterEach(() => vi.restoreAllMocks());

describe('opening a project session from another agent', () => {
  it('retains authorship and title without a parent, a person origin or a plugin copy', () => {
    const { instance, config } = setup();
    expect(instance).toMatchObject({ displayName: 'My project', isRenamed: true, parentId: null, depth: 0 });
    expect(hasConfiguredInitialPrompt(instance)).toBe(true);
    expect(sanitizeCreateConfig(config)).not.toHaveProperty('agentOpeningPrompt');
    const message = createInitialUserMessage(config)!;
    expect(message).toMatchObject({ type: 'system', content: text, metadata: { internalInput: { source: 'project-session-agent' } } });
    expect(message.metadata?.inputOrigin).toBeUndefined();
    expect(continuityEntryToOutputMessage(outputMessageToContinuityEntry(message))).toMatchObject(message);
  });

  it('reports native acceptance once before a long turn finishes, preserving context and line breaks', async () => {
    const { send, onDelivery, deliver } = setup();
    let accept!: () => void;
    let finish!: () => void;
    send.mockImplementation(async (_message, _files, options) => {
      options?.dispatch?.beforeProviderDispatch?.();
      accept = () => options?.dispatch?.inputAccepted?.();
      await new Promise<void>(resolve => { finish = resolve; });
    });
    const running = deliver();
    expect(onDelivery).not.toHaveBeenCalled();
    accept();
    expect(onDelivery).toHaveBeenCalledWith('accepted');
    finish();
    await running;
    expect(onDelivery).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
    const sent = send.mock.calls[0][0];
    expect(sent).toContain('Target context');
    expect(parseInternalInputEnvelope(sent)?.text).toContain(text);
    expect(sent).toContain('another agent');
  });

  it('checks the folder immediately before dispatch and refuses a changed target', async () => {
    const { send, beforeDispatch, onDelivery, deliver } = setup();
    beforeDispatch.mockImplementation(() => { throw new Error('Folder changed'); });
    send.mockImplementation(async (_message, _files, options) => options?.dispatch?.beforeProviderDispatch?.());
    await expect(deliver()).rejects.toThrow('Folder changed');
    expect(onDelivery).toHaveBeenCalledWith('failed');
  });

  it.each(['turn', 'exit'])('requires a Claude turn acknowledgement after the write (%s)', async outcome => {
    const { adapter, onDelivery, deliver } = setup();
    let finish!: () => void;
    const sink = new Writable({ write(_data, _encoding, callback) { finish = callback; } });
    Object.assign(adapter, { formatter: new InputFormatter(sink) });
    const pending = deliver();
    expect(onDelivery).not.toHaveBeenCalled();
    finish();
    await new Promise<void>(resolve => setImmediate(resolve));
    adapter.emit('turn_started', { source: 'provider' });
    expect(onDelivery).not.toHaveBeenCalled();
    if (outcome === 'turn') adapter.emit('turn_started', { source: 'harness-send' });
    else adapter.emit('exit', 1, null);
    await pending;
    expect(onDelivery.mock.calls).toEqual([[outcome === 'turn' ? 'accepted' : 'uncertain']]);
    expect(adapter.listenerCount('turn_started')).toBe(0);
    expect(adapter.listenerCount('exit')).toBe(0);
  });

  it.each(['reply', 'exit', 'rejection'])('requires a provider receipt after an ACP write (%s)', async outcome => {
    const { instance, onDelivery, deps } = setup();
    const proc = createInitializedAgentHarness();
    const adapter = new TestAcpCliAdapter(proc, { command: process.execPath, workingDirectory: '/tmp' });
    adapter.on('error', vi.fn());
    await adapter.spawn();
    const pending = sendInitialPromptWithAttachmentFallback({
      instance, adapter, resolvedCliType: 'acp', message: text,
    }, deps);
    const request = await proc.waitForMessage(m => 'method' in m && m.method === 'session/prompt');
    if (!('id' in request) || request.id == null) throw new Error('Missing ACP request ID');
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(onDelivery).not.toHaveBeenCalled();
    if (outcome === 'exit') proc.exit();
    else if (outcome === 'rejection') proc.respondError(request.id, -32000, 'Provider refused');
    else proc.respond(request.id, { stopReason: 'end_turn' });
    await pending;
    expect(onDelivery.mock.calls).toEqual([[outcome === 'reply' ? 'accepted' : 'uncertain']]);
    expect(adapter.listenerCount('complete')).toBe(0);
    if (!proc.killed) proc.exit();
  });

  it('keeps a native acknowledgement even if the provider later drops the turn', async () => {
    const { send, onDelivery, deliver } = setup();
    send.mockImplementation(async (_message, _files, options) => {
      options?.dispatch?.beforeProviderDispatch?.();
      options?.dispatch?.inputAccepted?.();
      throw new Error('Turn stopped');
    });
    await expect(deliver()).rejects.toThrow('Turn stopped');
    expect(onDelivery.mock.calls).toEqual([['accepted']]);
  });

  it('refuses during Pause without looking for a user message to queue', async () => {
    const { instance, onDelivery, send, deliver } = setup();
    vi.spyOn(GlobalPauseService, 'peek').mockReturnValue({ holdsAutomaticInput: () => true } as unknown as GlobalPauseService);
    await deliverInitialPromptAfterSpawn(instance, new AbortController().signal, deliver, {
      addToOutputBuffer: vi.fn(), queueUpdate: vi.fn(), transitionState: vi.fn(), emitOutput: vi.fn(),
    });
    expect(onDelivery).toHaveBeenCalledWith('failed');
    expect(send).not.toHaveBeenCalled();
  });

  it.each([false, true])('distinguishes a failed preparation from a lost reply (dispatched %s)', async dispatched => {
    const { send, onDelivery, deliver, deps } = setup();
    send.mockImplementation(async (_message, _files, options) => {
      if (dispatched) options?.dispatch?.beforeProviderDispatch?.();
      throw new Error('Connection interrupted');
    });
    await expect(deliver()).rejects.toThrow('Connection interrupted');
    expect(onDelivery).toHaveBeenCalledWith(dispatched ? 'uncertain' : 'failed');
    expect(deps.providerLimitGate.handleSendError).not.toHaveBeenCalled();
  });

  it('refuses a held prompt without scheduling a second sender', async () => {
    const { send, onDelivery, deliver, hold, deps } = setup();
    getActive.mockReturnValue({ resumeAt: Date.now() + 1000 });
    send.mockResolvedValue(undefined);
    await deliver();
    expect(send).not.toHaveBeenCalled();
    expect(hold).not.toHaveBeenCalled();
    expect(getActive).toHaveBeenCalledWith(expect.objectContaining({ provider: 'claude', accountProfileId: 'legacy' }));
    expect(onDelivery).toHaveBeenCalledWith('failed');
    expect(deps.queuePausedPrompt).not.toHaveBeenCalled();
    expect(deps.providerLimitGate.holdBeforeSend).not.toHaveBeenCalled();
  });
});
