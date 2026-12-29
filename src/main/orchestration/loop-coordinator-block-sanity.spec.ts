import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LoopCoordinator, type LoopChildResult } from './loop-coordinator';
import { runLoopControlCli } from './loop-control-cli';
import { CompletedFileWatcher } from './loop-completion-detector';
import * as blockUtils from './loop-coordinator-block-utils';
import { defaultLoopConfig } from '../../shared/types/loop.types';

let workspace: string;
let coordinator: LoopCoordinator;

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), 'loop-block-sanity-'));
  writeFileSync(join(workspace, 'STAGE.md'), 'IMPLEMENT\n');
  writeFileSync(join(workspace, 'package.json'), '{"name":"loop-block-sanity"}\n');
  vi.spyOn(CompletedFileWatcher.prototype, 'start').mockImplementation(() => undefined);
  vi.spyOn(CompletedFileWatcher.prototype, 'stop').mockResolvedValue();
  vi.spyOn(CompletedFileWatcher.prototype, 'scanOnce').mockReturnValue(null);
  coordinator = new LoopCoordinator();
});

afterEach(() => {
  vi.restoreAllMocks();
  try { rmSync(workspace, { recursive: true, force: true }); } catch { /* noop */ }
});

describe('LoopCoordinator block sanity gate', () => {
  it('rejects a toolchain-class block when liveness probe is alive and continues looping', async () => {
    const probeSpy = vi
      .spyOn(blockUtils, 'runWorkspaceLivenessProbe')
      .mockResolvedValue({ alive: true, detail: 'exec-ok; fs-ok' });

    const pausedSignals: unknown[] = [];
    coordinator.on('loop:paused-no-progress', (payload) => pausedSignals.push(payload));

    let invokeCount = 0;
    let secondPrompt = '';
    coordinator.on('loop:invoke-iteration', async (payload: unknown) => {
      const p = payload as {
        loopControlEnv: NodeJS.ProcessEnv;
        prompt: string;
        callback: (result: LoopChildResult | { error: string }) => void;
      };
      invokeCount += 1;
      if (invokeCount === 1) {
        const code = await runLoopControlCli(
          [
            'node',
            'aio-loop-control',
            'block',
            '--summary',
            'Toolchain degraded: tools returning empty output and reads look synthetic',
          ],
          p.loopControlEnv,
          silentIo(),
        );
        expect(code).toBe(0);
      } else if (invokeCount === 2) {
        secondPrompt = p.prompt;
      }
      p.callback(iterationResult(`iteration-${invokeCount}`));
    });

    const state = await coordinator.startLoop('chat-block-sanity-alive', {
      initialPrompt: 'keep going',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 3 },
      completion: {
        ...defaultLoopConfig(workspace, 'x').completion,
        verifyCommand: 'false',
        runVerifyTwice: false,
        requireCompletedFileRename: false,
        crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
      },
    });

    try {
      await waitForCondition(() => invokeCount >= 2);
      const live = coordinator.getLoop(state.id);
      expect(live?.status).not.toBe('paused');
      expect(live?.terminalIntentHistory).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: 'block',
            status: 'rejected',
            statusReason: expect.stringContaining('liveness probe passed'),
          }),
        ]),
      );
      expect(secondPrompt).toContain('Your block intent was NOT honored.');
      expect(pausedSignals).toHaveLength(0);
      expect(probeSpy).toHaveBeenCalledTimes(1);
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it('honors a toolchain-class block when liveness probe is dead', async () => {
    vi
      .spyOn(blockUtils, 'runWorkspaceLivenessProbe')
      .mockResolvedValue({ alive: false, detail: 'exec-failed; fs-read-failed' });

    const paused = waitForEvent<{ signal: { message: string; detail?: Record<string, unknown> } }>(
      coordinator,
      'loop:paused-no-progress',
      15_000,
    );

    coordinator.on('loop:invoke-iteration', async (payload: unknown) => {
      const p = payload as {
        loopControlEnv: NodeJS.ProcessEnv;
        callback: (result: LoopChildResult | { error: string }) => void;
      };
      const code = await runLoopControlCli(
        [
          'node',
          'aio-loop-control',
          'block',
          '--summary',
          'tools are non-responsive and returning empty output',
        ],
        p.loopControlEnv,
        silentIo(),
      );
      expect(code).toBe(0);
      p.callback(iterationResult('blocked'));
    });

    const state = await coordinator.startLoop('chat-block-sanity-dead', {
      initialPrompt: 'keep going',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 1 },
      completion: {
        ...defaultLoopConfig(workspace, 'x').completion,
        verifyCommand: 'false',
        runVerifyTwice: false,
        requireCompletedFileRename: false,
        crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
      },
    });

    try {
      const pausedEvent = await paused;
      expect(coordinator.getLoop(state.id)?.status).toBe('paused');
      expect(pausedEvent.signal.message).toContain('liveness probe failed');
      expect(pausedEvent.signal.detail).toMatchObject({
        probeDetail: expect.stringContaining('exec-failed; fs-read-failed'),
      });
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it('honors a non-toolchain block with evidence without running the probe', async () => {
    const probeSpy = vi.spyOn(blockUtils, 'runWorkspaceLivenessProbe');
    const paused = waitForEvent(coordinator, 'loop:paused-no-progress', 15_000);

    coordinator.on('loop:invoke-iteration', async (payload: unknown) => {
      const p = payload as {
        loopControlEnv: NodeJS.ProcessEnv;
        callback: (result: LoopChildResult | { error: string }) => void;
      };
      const code = await runLoopControlCli(
        [
          'node',
          'aio-loop-control',
          'block',
          '--summary',
          'Missing OPENAI_API_KEY, cannot proceed safely',
          '--evidence',
          'command:printenv=OPENAI_API_KEY=<missing>',
        ],
        p.loopControlEnv,
        silentIo(),
      );
      expect(code).toBe(0);
      p.callback(iterationResult('blocked'));
    });

    const state = await coordinator.startLoop('chat-block-sanity-non-toolchain', {
      initialPrompt: 'keep going',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 1 },
    });

    try {
      await paused;
      expect(coordinator.getLoop(state.id)?.status).toBe('paused');
      expect(probeSpy).not.toHaveBeenCalled();
      expect(coordinator.getLoop(state.id)?.terminalIntentHistory).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: 'block', status: 'accepted' }),
        ]),
      );
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it.each([
    'Bash read/write commands keep returning empty output',
    'Toolchain degraded: tools returning empty output and reads look synthetic',
    'tools are non-responsive',
    'The harness is degraded and I cannot trust any read.',
    'Empty output from every tool call.',
    'I cannot run any commands.',
    "Can't read files at all.",
    'I cannot continue.\n\n- All tools are\n  returning empty output',
    'Every command returns empty output.',
    'The Read tool returns empty for every file',
    'All my tools stopped working',
    'The tools have stopped responding.',
    "Bash isn't working",
    'Command execution is broken in this environment.',
    'I cannot run commands because every tool call returns nothing.',
    'I need a restart: all my tools return nothing.',
    '**Blocked** because the shell is dead.',
    'All bash and read tool calls come back with no output.',
  ])('treats a claim that the tools are broken as one to check: %s', (message) => {
    expect(blockUtils.isToolchainClassBlock(message)).toBe(true);
  });

  it.each([
    'Is photo.raw still wanted?',
    'Everything is blocked',
    'Missing OPENAI_API_KEY, cannot proceed',
    '# Blocked: access-list.txt does not exist\n\nI cannot read access-list.txt because it is not in this folder.',
    'I cannot access the staging database without a password.',
    'Should the Harness settings page keep its old name?',
    'The Java toolchain is not installed.',
    'The tools folder is empty, so there is nothing to convert.',
    'I read the brief and there is nothing in it about prices.',
    'I cannot run commands on the staging server without a login.',
    'I cannot read file photo.raw. It is missing.',
    'cannot write file /etc/hosts: permission denied. Needs an administrator.',
    'I cannot write files because the disk is full.',
    'Unable to read files under /srv/data - permission denied',
    'I cannot read files outside the workspace, so please copy /Users/x/spec.md into it.',
    'I cannot run commands requiring sudo. Please run the installer yourself.',
    'Verification commands are not working because Docker is not running on this machine. Please start Docker Desktop.',
    'The GitHub CLI tools are not working: gh says "not logged in". Please sign in.',
    'The deploy commands return nothing because the API token is missing. I need the token.',
    'Docker commands are not responding because the Docker daemon is down. Please start Docker Desktop.',
    'The npm commands are broken: the registry is unreachable from this machine.',
    'gh commands are not working: the GitHub account has expired. Please renew it.',
    'The browser tools are not responding. Both browser computers are switched off; I need one switched on.',
    'The build tools are broken: /opt/sdk does not exist.',
    'I need access to the staging server; ssh commands are not responding.',
    'Please choose: keep the two dead commands in the CLI or delete them.',
    'The migration tools are broken; I need the source CSV from the client.',
    'The Linear tools are not working because the connector was switched off. Please turn it back on.',
    'I cannot run commands. The approval prompt was rejected, please allow Bash.',
    'Please decide: keep the two dead commands in the CLI or delete them.',
    'The test harness is broken. Should I repair it or leave it?',
  ])('takes a question or a missing thing at its word: %s', (message) => {
    expect(blockUtils.isToolchainClassBlock(message)).toBe(false);
  });

  const quietLoop = () => ({
    initialPrompt: 'keep going',
    workspaceCwd: workspace,
    caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 6 },
  });

  it('pauses on the first round that asks a question in BLOCKED.md, and shows the question', async () => {
    const paused = waitForEvent<{ signal: { message: string } }>(coordinator, 'loop:paused-no-progress', 15_000);
    let rounds = 0;
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      rounds += 1;
      writeFileSync(join(workspace, 'BLOCKED.md'), 'Is photo.raw still wanted?');
      (payload as { callback: (result: LoopChildResult) => void }).callback(iterationResult(`iteration-${rounds}`));
    });

    const state = await coordinator.startLoop('chat-blocked-md-question', quietLoop());
    try {
      expect((await paused).signal.message).toContain('Is photo.raw still wanted?');
      expect(coordinator.getLoop(state.id)?.status).toBe('paused');
      expect(rounds).toBe(1);
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it('starts the next round with the answer when a BLOCKED.md pause is answered and resumed', async () => {
    const paused = waitForEvent(coordinator, 'loop:paused-no-progress', 15_000);
    const prompts: string[] = [];
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as { prompt: string; callback: (result: LoopChildResult) => void };
      prompts.push(p.prompt);
      if (prompts.length === 1) writeFileSync(join(workspace, 'BLOCKED.md'), 'Is photo.raw still wanted?');
      p.callback(iterationResult(`iteration-${prompts.length}`));
    });

    const state = await coordinator.startLoop('chat-blocked-md-answer', quietLoop());
    try {
      await paused;
      expect(existsSync(join(workspace, 'BLOCKED.md'))).toBe(false);
      coordinator.intervene(state.id, 'No, delete photo.raw');
      expect(coordinator.resumeLoop(state.id)).toBe(true);
      await waitForCondition(() => prompts.length >= 2);
      expect(prompts[1]).toContain('No, delete photo.raw');
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  }, 20_000);

  it('pauses on a loop-control block that gives no evidence', async () => {
    const paused = waitForEvent(coordinator, 'loop:paused-no-progress', 15_000);
    let rounds = 0;
    coordinator.on('loop:invoke-iteration', async (payload: unknown) => {
      const p = payload as { loopControlEnv: NodeJS.ProcessEnv; callback: (result: LoopChildResult) => void };
      rounds += 1;
      await runLoopControlCli(['node', 'aio-loop-control', 'block', '--summary', 'Is photo.raw still wanted?'], p.loopControlEnv, silentIo());
      p.callback(iterationResult(`iteration-${rounds}`));
    });

    const state = await coordinator.startLoop('chat-block-question', quietLoop());
    try {
      await paused;
      expect(coordinator.getLoop(state.id)?.status).toBe('paused');
      expect(rounds).toBe(1);
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it.each(['file', 'command', 'both'] as const)('overrules a broken-tools claim once, then pauses when the next round repeats it (%s)', async (route) => {
    const claim = 'tools are non-responsive and returning empty output';
    const paused = waitForEvent<{ signal: { message: string } }>(coordinator, 'loop:paused-no-progress', 15_000);
    let rounds = 0;
    let secondPrompt = '';
    coordinator.on('loop:invoke-iteration', async (payload: unknown) => {
      const p = payload as { prompt: string; loopControlEnv: NodeJS.ProcessEnv; callback: (result: LoopChildResult) => void };
      rounds += 1;
      if (rounds === 2) secondPrompt = p.prompt;
      if (route !== 'command') writeFileSync(join(workspace, 'BLOCKED.md'), claim);
      if (route !== 'file') await runLoopControlCli(['node', 'aio-loop-control', 'block', '--summary', claim], p.loopControlEnv, silentIo());
      p.callback(iterationResult(`iteration-${rounds}`));
    });

    const state = await coordinator.startLoop(`chat-block-repeat-${route}`, quietLoop());
    try {
      expect((await paused).signal.message).toContain(claim);
      expect(rounds).toBe(2);
      expect(coordinator.getLoop(state.id)?.status).toBe('paused');
      expect(secondPrompt).toContain('Your block intent was NOT honored.');
      expect(secondPrompt).toContain('block again');
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  }, 20_000);

  it('does not pause on BLOCKED.md when probe proves liveness and moves file aside', async () => {
    vi
      .spyOn(blockUtils, 'runWorkspaceLivenessProbe')
      .mockResolvedValue({ alive: true, detail: 'exec-ok; fs-ok' });

    let invokeCount = 0;
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as { callback: (result: LoopChildResult) => void };
      invokeCount += 1;
      if (invokeCount === 1) {
        writeFileSync(join(workspace, 'BLOCKED.md'), 'toolchain unresponsive: read returns empty output');
      }
      p.callback(iterationResult(`iteration-${invokeCount}`));
    });

    const state = await coordinator.startLoop('chat-blocked-md-override', {
      initialPrompt: 'keep going',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 3 },
      completion: {
        ...defaultLoopConfig(workspace, 'x').completion,
        verifyCommand: 'false',
        runVerifyTwice: false,
        requireCompletedFileRename: false,
        crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
      },
    });

    try {
      await waitForCondition(() => invokeCount >= 2);
      expect(coordinator.getLoop(state.id)?.status).not.toBe('paused');
      expect(existsSync(join(workspace, 'BLOCKED.md'))).toBe(false);
      const workspaceFiles = readdirSync(workspace);
      const controlDir = coordinator.getLoop(state.id)?.loopControl?.controlDir;
      const controlDirFiles = controlDir ? readdirSync(controlDir) : [];
      expect(
        workspaceFiles.some((name) => name === 'BLOCKED.overridden.md') ||
        controlDirFiles.some((name) => /^blocked-overridden-\d+\.md$/.test(name)),
      ).toBe(true);
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });
});

function waitForEvent<T = unknown>(
  currentCoordinator: LoopCoordinator,
  eventName: string,
  timeoutMs?: number,
): Promise<T> {
  return new Promise((resolve, reject) => {
    let timeout: NodeJS.Timeout | undefined;
    const onEvent = (payload: unknown) => {
      if (timeout) clearTimeout(timeout);
      resolve(payload as T);
    };
    if (timeoutMs !== undefined) {
      timeout = setTimeout(() => {
        currentCoordinator.off(eventName, onEvent);
        reject(new Error(`Timed out waiting for ${eventName}`));
      }, timeoutMs);
    }
    currentCoordinator.once(eventName, onEvent);
  });
}

/** Waits as long as a slow test computer may need: a shorter wait would fail a healthy test before its own limit does. */
async function waitForCondition(predicate: () => boolean, timeoutMs = 15_000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('condition was not met before timeout');
}

function silentIo() {
  return {
    stdout: { write: () => true },
    stderr: { write: () => true },
  };
}

function iterationResult(output: string): LoopChildResult {
  return {
    childInstanceId: null,
    output,
    tokens: 1,
    filesChanged: [],
    toolCalls: [],
    errors: [],
    testPassCount: null,
    testFailCount: null,
    exitedCleanly: true,
  };
}
