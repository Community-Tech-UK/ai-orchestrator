import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createInstanceWithMessage, logCreateWithMessageReceived } from './instance-create-with-message';
import type { SubsystemLogger } from '../../logging/logger';
import { InstanceCreateWithMessagePayloadSchema } from '@contracts/schemas/instance';

// The real command manager decides what counts as a command; only its saved custom commands are replaced.
vi.mock('electron-store', () => ({
  default: vi.fn().mockImplementation(function () {
    return { store: { customCommands: [] }, get: vi.fn(() => []), set: vi.fn() };
  }),
}));

function makeLogger() {
  const info = vi.fn();
  return { logger: { info } as unknown as SubsystemLogger, info };
}

describe('logCreateWithMessageReceived', () => {
  it('records the submission before validation can reject it', () => {
    // The 28 July loss could not be diagnosed because this channel logged
    // nothing on entry and swallowed Zod failures, so "never sent" and
    // "sent and rejected" looked identical in app.log.
    const { logger, info } = makeLogger();

    logCreateWithMessageReceived(logger, {
      workingDirectory: '/Users/suas/work/communitytech',
      message: 'x'.repeat(4321),
      idempotencyKey: 'sub-1',
      attachments: [
        { name: 'pasted-image-1.png', type: 'image/png', size: 1, data: 'a' },
        { name: 'pasted-image-2.png', type: 'image/png', size: 1, data: 'b' },
      ],
    });

    expect(info).toHaveBeenCalledWith('IPC INSTANCE_CREATE_WITH_MESSAGE received', {
      submissionId: 'sub-1',
      workingDirectory: '/Users/suas/work/communitytech',
      messageLength: 4321,
      attachmentsCount: 2,
      attachmentNames: ['pasted-image-1.png', 'pasted-image-2.png'],
    });
  });

  it('logs an over-cap attachment batch that Zod is about to reject', () => {
    const { logger, info } = makeLogger();

    logCreateWithMessageReceived(logger, {
      workingDirectory: '/repo',
      message: 'hi',
      attachments: Array.from({ length: 14 }, (_, i) => ({ name: `tile-${i}.webp` })),
    });

    expect(info.mock.calls[0][1]).toMatchObject({ attachmentsCount: 14 });
  });

  it('survives a malformed payload — it runs on unvalidated input', () => {
    const { logger, info } = makeLogger();

    expect(() => logCreateWithMessageReceived(logger, null)).not.toThrow();
    expect(() => logCreateWithMessageReceived(logger, 'nonsense')).not.toThrow();
    expect(() =>
      logCreateWithMessageReceived(logger, { attachments: [null, 7, { name: 'ok.png' }] }),
    ).not.toThrow();

    expect(info.mock.calls[0][1]).toMatchObject({
      submissionId: null,
      workingDirectory: null,
      messageLength: 0,
      attachmentsCount: 0,
    });
    expect(info.mock.calls[2][1]).toMatchObject({
      attachmentsCount: 3,
      attachmentNames: ['ok.png'],
    });
  });
});

describe('createInstanceWithMessage', () => {
  const attachments = [
    { name: 'pasted-image-1.png', type: 'image/png', size: 10, data: 'a' },
    { name: 'pasted-image-2.png', type: 'image/png', size: 10, data: 'b' },
  ];

  function makeManager(instance: unknown = { id: 'inst-1' }) {
    const createInstance = vi.fn().mockResolvedValue(instance);
    return { createInstance } as unknown as Parameters<typeof createInstanceWithMessage>[0] & {
      createInstance: ReturnType<typeof vi.fn>;
    };
  }

  it('forwards the message and attachments and seeds the initial output buffer', async () => {
    const manager = makeManager();

    const response = await createInstanceWithMessage(
      manager,
      { message: 'the long prompt', provider: 'claude', yoloMode: true },
      '/Users/suas/work/communitytech',
      attachments,
    );

    expect(response.success).toBe(true);
    const args = (manager as unknown as { createInstance: ReturnType<typeof vi.fn> })
      .createInstance.mock.calls[0][0];
    expect(args.workingDirectory).toBe('/Users/suas/work/communitytech');
    expect(args.initialPrompt).toBe('the long prompt');
    expect(args.initialUserMessageSource).toBe('current-submission');
    expect(args.attachments).toBe(attachments);
    expect(args.provider).toBe('claude');
    expect(args.yoloMode).toBe(true);
    expect(args).not.toHaveProperty('signalFence', false);
    // The first user turn must carry the images, or the transcript shows a
    // prompt with no screenshots attached.
    expect(args.initialOutputBuffer).toHaveLength(1);
    expect(args.initialOutputBuffer[0].attachments).toEqual(attachments);
  });

  it('marks the first message as typed by a person only when the composer says so', async () => {
    const manager = makeManager();
    const typedAt = Date.now() - 1_000;

    await createInstanceWithMessage(manager, { message: 'typed [session: Other · other]', origin: { kind: 'person', typedAt } }, '/repo', undefined);
    await createInstanceWithMessage(manager, { message: 'not typed [session: Other · other]' }, '/repo', undefined);

    const calls = (manager as unknown as { createInstance: ReturnType<typeof vi.fn> }).createInstance.mock.calls;
    expect(calls[0][0].initialOutputBuffer[0].metadata).toEqual({ inputOrigin: { kind: 'person', typedAt } });
    expect(calls[1][0].initialOutputBuffer[0].metadata).toBeUndefined();
  });

  it('accepts only a well-formed typed marker at the boundary', () => {
    const base = { workingDirectory: '/repo', message: 'hi' };
    expect(InstanceCreateWithMessagePayloadSchema.safeParse({ ...base, origin: { kind: 'person', typedAt: 5 } }).success).toBe(true);
    expect(InstanceCreateWithMessagePayloadSchema.safeParse({ ...base, origin: { kind: 'harness', typedAt: 5 } }).success).toBe(false);
    expect(InstanceCreateWithMessagePayloadSchema.safeParse({ ...base, origin: { kind: 'person', typedAt: 5, extra: true } }).success).toBe(false);
  });

  it('forwards a per-session fence-off choice', async () => {
    const manager = makeManager();

    await createInstanceWithMessage(
      manager,
      { message: 'clean up', provider: 'claude', signalFence: false },
      '/Users/suas/work/communitytech',
      attachments,
    );

    const args = (manager as unknown as { createInstance: ReturnType<typeof vi.fn> })
      .createInstance.mock.calls[0][0];
    expect(args.signalFence).toBe(false);
  });

  describe('when the first message is a command', () => {
    const origin = { kind: 'person' as const, typedAt: 5 };

    function makeCommandManager() {
      return {
        createInstance: vi.fn().mockResolvedValue({ id: 'inst-1', outputBuffer: [] }),
        sendInput: vi.fn().mockResolvedValue(undefined),
        emitSystemMessage: vi.fn(),
        emitOutputMessage: vi.fn(),
      };
    }
    type Manager = Parameters<typeof createInstanceWithMessage>[0];

    it.each(['/goal Find out how long it takes', '/review the last change'])('starts an empty session and runs %s in it', async (message) => {
      const manager = makeCommandManager();
      await createInstanceWithMessage(manager as unknown as Manager, { message, origin }, '/repo', attachments);

      const args = manager.createInstance.mock.calls[0][0];
      expect(args).not.toHaveProperty('initialPrompt');
      expect(args).not.toHaveProperty('initialOutputBuffer');
      expect(args).not.toHaveProperty('attachments');
      expect(manager.sendInput).toHaveBeenCalledExactlyOnceWith('inst-1', message, attachments, { origin });
    });

    it.each([
      ['a path', '/Users/me/notes.md please read this', origin],
      ["the provider's own command", '/some-provider-command', origin],
      ['text an agent wrote', '/goal Find out how long it takes', undefined],
    ])('sends %s to the provider unchanged', async (_name, message, from) => {
      const manager = makeCommandManager();
      await createInstanceWithMessage(manager as unknown as Manager, { message, origin: from }, '/repo', undefined);

      expect(manager.createInstance.mock.calls[0][0].initialPrompt).toBe(message);
      expect(manager.sendInput).not.toHaveBeenCalled();
    });

    /** A session whose transcript the test can read, as the real manager keeps it. */
    function makeSession(sendInput: (transcript: { type: string }[]) => Promise<void>) {
      const outputBuffer: { type: string; content?: string; attachments?: unknown; metadata?: unknown }[] = [];
      const manager = makeCommandManager();
      manager.createInstance.mockResolvedValue({ id: 'inst-1', provider: 'claude', outputBuffer });
      manager.sendInput.mockImplementation(() => sendInput(outputBuffer));
      manager.emitOutputMessage.mockImplementation((_id: string, message: { type: string }) => outputBuffer.push(message));
      manager.emitSystemMessage.mockImplementation((_id: string, content: string, metadata: unknown) => outputBuffer.push({ type: 'system', content, metadata }));
      return { manager: manager as unknown as Manager, outputBuffer };
    }

    it('keeps the text and files in the session when the command did not run', async () => {
      const { manager, outputBuffer } = makeSession(() => Promise.reject(new Error('Instance initialization failed')));
      const response = await createInstanceWithMessage(manager, { message: '/goal Tidy up', origin }, '/repo', attachments);

      expect(response.success).toBe(true);
      await vi.waitFor(() => expect(outputBuffer).toHaveLength(2));
      expect(outputBuffer[0]).toMatchObject({ type: 'user', content: '/goal Tidy up', attachments });
      expect(outputBuffer[1].content).toContain('This command did not run. Send it again to retry.');
      expect(outputBuffer[1].metadata).toMatchObject({ errorPresentation: { rawDetail: 'Instance initialization failed' } });
    });

    it('keeps the text and files of a goal that was refused without an error', async () => {
      const { manager, outputBuffer } = makeSession(async (transcript) => { transcript.push({ type: 'system' }); });
      await createInstanceWithMessage(manager, { message: '/goal Tidy up', origin }, '/repo', attachments);

      await vi.waitFor(() => expect(outputBuffer).toHaveLength(2));
      expect(outputBuffer[1]).toMatchObject({ type: 'user', content: '/goal Tidy up', attachments });
    });

    it('does not say a command never ran when it failed after starting', async () => {
      const { manager, outputBuffer } = makeSession((transcript) => {
        transcript.push({ type: 'user' });
        return Promise.reject(new Error('stream closed'));
      });
      await createInstanceWithMessage(manager, { message: '/review the last change', origin }, '/repo', undefined);

      await vi.waitFor(() => expect(outputBuffer).toHaveLength(2));
      expect(outputBuffer[1].content).toContain('could not confirm that this command finished');
      expect(outputBuffer[1].content).not.toContain('did not run');
    });

    it('recognises its own message after a long turn has trimmed the transcript', async () => {
      const { manager, outputBuffer } = makeSession(async () => undefined);
      vi.mocked(manager.createInstance).mockResolvedValue({ id: 'inst-1', outputBuffer, retainedPrompts: [{ type: 'user' }] } as never);
      await createInstanceWithMessage(manager, { message: '/review the last change', origin }, '/repo', undefined);
      await new Promise((resolve) => setImmediate(resolve));

      expect(manager.sendInput).toHaveBeenCalledOnce();
      expect(outputBuffer).toEqual([]);
    });

    it('adds no second notice for an error the session already shows', async () => {
      const { manager, outputBuffer } = makeSession(() => Promise.reject(Object.assign(new Error('Signed out'), { surfacedToUser: true })));
      await createInstanceWithMessage(manager, { message: '/review', origin }, '/repo', undefined);

      await vi.waitFor(() => expect(outputBuffer).toHaveLength(1));
      await new Promise((resolve) => setImmediate(resolve));
      expect(outputBuffer.map((message) => message.type)).toEqual(['user']);
    });

    it.each([['Tidy up', false], ['Tidy $1', false], ['Tidy $ARGUMENTS', true]])('with a folder attached to a command reading "%s", starts a session: %s', async (template, starts) => {
      const folder = mkdtempSync(join(tmpdir(), 'first-command-'));
      try {
        mkdirSync(join(folder, '.claude', 'commands'), { recursive: true });
        writeFileSync(join(folder, '.claude', 'commands', 'tidynotes.md'), template);
        const { manager } = makeSession(async () => undefined);
        const sending = createInstanceWithMessage(manager, { message: '/tidynotes\n\n[Folder: /plans]', origin }, folder, undefined);
        if (starts) await sending;
        else await expect(sending).rejects.toThrow('would miss the attached folder');
        expect(manager.createInstance).toHaveBeenCalledTimes(starts ? 1 : 0);
      } finally { rmSync(folder, { recursive: true, force: true }); }
    });

    it('refuses a command that needs a Git repository before starting a session, but not on another computer', async () => {
      const folder = mkdtempSync(join(tmpdir(), 'first-command-'));
      try {
        const { manager } = makeSession(async () => undefined);
        await expect(createInstanceWithMessage(manager, { message: '/commit', origin }, folder, attachments)).rejects.toThrow('needs a Git repository');
        expect(manager.createInstance).not.toHaveBeenCalled();

        await createInstanceWithMessage(manager, { message: '/commit', origin, forceNodeId: 'pc' }, folder, undefined);
        expect(manager.createInstance).toHaveBeenCalledOnce();
      } finally { rmSync(folder, { recursive: true, force: true }); }
    });
  });

  it('propagates a creation failure rather than reporting success', async () => {
    const manager = makeManager();
    (manager as unknown as { createInstance: ReturnType<typeof vi.fn> }).createInstance
      .mockRejectedValue(new Error('spawn failed'));

    await expect(
      createInstanceWithMessage(manager, { message: 'hi' }, '/repo', undefined),
    ).rejects.toThrow('spawn failed');
  });
});
