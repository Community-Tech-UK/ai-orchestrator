import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }),
}));

const pool = vi.hoisted(() => ({ peek: vi.fn(), request: undefined as unknown }));
vi.mock('../../../providers/account-pool/provider-account-routing-service', () => ({
  getProviderAccountRoutingService: () => ({
    peekNewSessionProfileId: (request: unknown) => { pool.request = request; return pool.peek(request); },
  }),
}));

// What the Mac would run for a session that names no tool: the saved default when it is installed here, else what "auto" picks.
const autoTool = vi.hoisted(() => ({ pick: vi.fn(), notInstalled: new Set<string>() }));
vi.mock('../../../cli/peek-auto-cli-type', () => ({
  peekDefaultCliType: (defaultType?: string) =>
    defaultType && defaultType !== 'auto' && !autoTool.notInstalled.has(defaultType) ? defaultType : autoTool.pick(),
}));

import { WorkerNodeRegistry } from '../../../remote-node/worker-node-registry';
import { setSignInRepairRequester } from '../../../providers/account-pool/provider-sign-in-repair-hook';
import type { SignInRepairRequest } from '../../../providers/account-pool/provider-sign-in-repair';
import { ComputerBusyError, refuseToRunHereWhileWaiting, resolveNewSessionPlacement, stayedHereMessage } from '../default-computer-placement';
import type { InstanceCreateConfig } from '../../../../shared/types/instance.types';
import type { WorkerNodeCapabilities, WorkerNodeInfo } from '../../../../shared/types/worker-node.types';

const PC_FOLDER = 'C:\\Users\\shutu\\Documents\\Work';

function node(id: string, caps: Partial<WorkerNodeCapabilities> = {}, info: Partial<WorkerNodeInfo> = {}): WorkerNodeInfo {
  return {
    id, name: id, address: '10.0.0.1', status: 'connected', activeInstances: 0, latencyMs: 20,
    capabilities: {
      platform: 'win32', arch: 'x64', cpuCores: 8, totalMemoryMB: 16384, availableMemoryMB: 8192,
      supportedClis: ['claude', 'codex'], hasBrowserRuntime: false, hasBrowserMcp: false, hasAndroidMcp: false,
      hasDocker: false, maxConcurrentInstances: 4, workingDirectories: [PC_FOLDER], browsableRoots: [], discoveredProjects: [],
      signIns: [{ provider: 'claude', profileId: 'legacy', state: 'signed-in' }, { provider: 'codex', profileId: 'legacy', state: 'signed-out' }],
      ...caps,
    },
    ...info,
  };
}

function config(overrides: Partial<InstanceCreateConfig> = {}): InstanceCreateConfig {
  return { workingDirectory: `${PC_FOLDER}\\project`, provider: 'claude', preferOtherComputer: true, ...overrides };
}

describe('resolveNewSessionPlacement', () => {
  let registry: WorkerNodeRegistry;
  beforeEach(() => {
    WorkerNodeRegistry._resetForTesting();
    registry = WorkerNodeRegistry.getInstance();
    pool.peek.mockReset().mockReturnValue('legacy');
    autoTool.pick.mockReset().mockReturnValue('claude');
    autoTool.notInstalled.clear();
  });

  it('places a session that asks for another computer on one that can run it', () => {
    registry.registerNode(node('pc'));
    expect(resolveNewSessionPlacement(config(), 'claude', undefined, registry))
      .toEqual({ location: { type: 'remote', nodeId: 'pc' }, tool: 'claude', accountProfileId: 'legacy' });
  });

  it('stays here but asks for the account to be signed in on each computer that has the tool', () => {
    const request = vi.fn((_request: SignInRepairRequest) => 'started' as const); setSignInRepairRequester(request);
    registry.registerNode(node('pc'));
    registry.registerNode(node('mac', { signIns: [{ provider: 'codex', profileId: 'legacy', state: 'expired' }] }));
    registry.registerNode(node('away', { supportedClis: ['claude'] }));
    pool.peek.mockReturnValue('legacy');
    const placement = resolveNewSessionPlacement(config({ provider: 'codex', sessionId: 'session-9' }), 'codex', undefined, registry);
    expect(placement.location).toEqual({ type: 'local' });
    expect(placement.stayedHereBecause).toMatch(/isn't signed in/);
    expect(request.mock.calls.map(([call]) => call.node.id).sort()).toEqual(['mac', 'pc']);
    expect(request.mock.calls[0]![0]).toMatchObject({ tool: 'codex', profileId: 'legacy', startedBy: { kind: 'session', id: 'session-9' } });
    setSignInRepairRequester(null);
  });

  it('leaves a session that did not ask where it was, and says nothing', () => {
    registry.registerNode(node('pc'));
    expect(resolveNewSessionPlacement(config({ preferOtherComputer: undefined }), 'claude', undefined, registry)).toEqual({ location: { type: 'local' } });
  });

  it('uses the settings default tool when the session leaves the tool open', () => {
    registry.registerNode(node('pc'));
    expect(resolveNewSessionPlacement(config({ provider: 'auto' }), 'claude', undefined, registry).location).toEqual({ type: 'remote', nodeId: 'pc' });
    expect(resolveNewSessionPlacement(config({ provider: undefined }), 'antigravity', undefined, registry).stayedHereBecause).toMatch(/only Claude and Codex/);
  });

  it('places a session that leaves the tool on auto, when auto would pick Claude here', () => {
    registry.registerNode(node('pc'));
    for (const provider of [undefined, 'auto'] as const) {
      expect(resolveNewSessionPlacement(config({ provider }), 'auto', undefined, registry))
        .toEqual({ location: { type: 'remote', nodeId: 'pc' }, tool: 'claude', accountProfileId: 'legacy' });
    }
    expect(pool.request).toMatchObject({ provider: 'claude' });
  });

  it('settles to the tool this Mac would fall back to when the saved default tool is not installed here', () => {
    autoTool.notInstalled.add('codex');
    autoTool.pick.mockReturnValue('claude');
    registry.registerNode(node('pc'));
    for (const provider of [undefined, 'auto'] as const) {
      expect(resolveNewSessionPlacement(config({ provider }), 'codex', undefined, registry))
        .toEqual({ location: { type: 'remote', nodeId: 'pc' }, tool: 'claude', accountProfileId: 'legacy' });
    }
    expect(pool.request).toMatchObject({ provider: 'claude' });
    // A tool the session names still stands, whatever this Mac has installed.
    expect(resolveNewSessionPlacement(config({ provider: 'codex' }), 'claude', undefined, registry).stayedHereBecause).toMatch(/Codex isn't signed in/);
  });

  it('asks the pool and the computer about the tool auto picks, so a Codex pick needs Codex signed in there', () => {
    autoTool.pick.mockReturnValue('codex');
    registry.registerNode(node('pc'));
    const placement = resolveNewSessionPlacement(config({ provider: undefined }), 'auto', undefined, registry);
    expect(placement.location).toEqual({ type: 'local' });
    expect(placement.stayedHereBecause).toMatch(/Codex isn't signed in/);
    expect(pool.request).toMatchObject({ provider: 'codex' });
  });

  it('names the tool when auto would pick one that cannot start on another computer', () => {
    autoTool.pick.mockReturnValue('antigravity');
    registry.registerNode(node('pc'));
    const placement = resolveNewSessionPlacement(config({ provider: undefined }), 'auto', undefined, registry);
    expect(placement.location).toEqual({ type: 'local' });
    expect(placement.stayedHereBecause).toBe('this session would use Antigravity, and only Claude and Codex sessions can start on another computer by themselves');
    autoTool.pick.mockReturnValue(null);
    expect(resolveNewSessionPlacement(config({ provider: undefined }), 'auto', undefined, registry).stayedHereBecause).toMatch(/only Claude and Codex/);
  });

  it('still obeys a named computer or a placement, which the default never overrides', () => {
    registry.registerNode(node('pc'));
    registry.registerNode(node('mac'));
    expect(resolveNewSessionPlacement(config({ forceNodeId: 'mac' }), 'claude', undefined, registry))
      .toEqual({ location: { type: 'remote', nodeId: 'mac' } });
    expect(resolveNewSessionPlacement(config({ nodePlacement: { preferNodeId: 'mac' } }), 'claude', undefined, registry).stayedHereBecause).toBeUndefined();
  });

  it.each([
    ['no other computer is connected', () => undefined, 'no other computer is connected'],
    ['every computer is paused', () => registry.setComputerChoices([{ id: 'pc', paused: true, sessions: true }]), 'no other computer is set to take agent sessions'],
    ['the sessions switch is off', () => registry.setComputerChoices([{ id: 'pc', paused: false, sessions: false }]), 'no other computer is set to take agent sessions'],
  ])('stays here and says why: %s', (_name, arrange, reason) => {
    if (_name !== 'no other computer is connected') registry.registerNode(node('pc'));
    arrange();
    expect(resolveNewSessionPlacement(config(), 'claude', undefined, registry)).toMatchObject({ location: { type: 'local' }, stayedHereBecause: reason });
  });

  it('stays here when every computer that takes sessions is full', () => {
    registry.registerNode(node('pc', {}, { activeInstances: 4 }));
    expect(resolveNewSessionPlacement(config(), 'claude', undefined, registry).stayedHereBecause).toBe('every other computer that takes sessions is full');
  });

  it('stays here when the tool is not installed there', () => {
    registry.registerNode(node('pc', { supportedClis: ['codex'] }));
    expect(resolveNewSessionPlacement(config(), 'claude', undefined, registry).stayedHereBecause).toBe("Claude isn't installed on any other computer that has room");
  });

  it('stays here when the account is signed out there, naming the tool', () => {
    registry.registerNode(node('pc'));
    expect(resolveNewSessionPlacement(config({ provider: 'codex' }), 'claude', undefined, registry).stayedHereBecause)
      .toBe("Codex isn't signed in on any other computer that has room");
  });

  it('needs the sign-in for the account the session would use, not just any account', () => {
    registry.registerNode(node('pc'));
    expect(resolveNewSessionPlacement(config({ accountProfileId: 'work' }), 'claude', undefined, registry).stayedHereBecause)
      .toBe("Claude isn't signed in on any other computer that has room");
  });

  it("asks the pool about the model the session was given", () => {
    registry.registerNode(node('pc'));
    resolveNewSessionPlacement(config({ modelOverride: 'claude-opus-4' }), 'claude', undefined, registry);
    expect(pool.request).toMatchObject({ model: 'claude-opus-4' });
  });

  it("asks the pool about the model the session's agent pins, and lets the session's own model win", () => {
    registry.registerNode(node('pc'));
    resolveNewSessionPlacement(config(), 'claude', 'claude-sonnet-4', registry);
    expect(pool.request).toMatchObject({ model: 'claude-sonnet-4' });
    resolveNewSessionPlacement(config({ modelOverride: 'claude-opus-4' }), 'claude', 'claude-sonnet-4', registry);
    expect(pool.request).toMatchObject({ model: 'claude-opus-4' });
    resolveNewSessionPlacement(config(), 'claude', undefined, registry);
    expect(pool.request).toMatchObject({ model: null });
  });

  it('needs the sign-in for the pooled account the session would actually run on, not the legacy one', () => {
    registry.registerNode(node('pc'));
    pool.peek.mockReturnValue('work');
    expect(resolveNewSessionPlacement(config({ accountRouteOrigin: 'automation', accountPreferences: { avoid: ['a'], last: ['b'] } }), 'claude', undefined, registry).stayedHereBecause)
      .toBe("Claude isn't signed in on any other computer that has room");
    expect(pool.request).toMatchObject({ provider: 'claude', origin: 'automation', avoid: ['a'], useLast: ['b'] });
    registry.deregisterNode('pc');
    registry.registerNode(node('pc', { signIns: [{ provider: 'claude', profileId: 'work', state: 'signed-in' }] }));
    // The account the computer was checked for is handed back so the session is started on that account.
    expect(resolveNewSessionPlacement(config(), 'claude', undefined, registry))
      .toEqual({ location: { type: 'remote', nodeId: 'pc' }, tool: 'claude', accountProfileId: 'work' });
  });

  it('stays here when no account can run the session', () => {
    registry.registerNode(node('pc'));
    pool.peek.mockReturnValue(null);
    expect(resolveNewSessionPlacement(config(), 'claude', undefined, registry).stayedHereBecause).toBe('no Claude account can run it');
  });

  it('does not treat a computer that has not reported sign-ins, or could not read them, as signed in', () => {
    registry.registerNode(node('old', { signIns: undefined }));
    expect(resolveNewSessionPlacement(config(), 'claude', undefined, registry).stayedHereBecause)
      .toBe("Harness can't tell yet whether Claude is signed in on the other computers");
    registry.deregisterNode('old');
    registry.registerNode(node('flaky', { signIns: [{ provider: 'claude', profileId: 'legacy', state: 'unknown' }] }));
    expect(resolveNewSessionPlacement(config(), 'claude', undefined, registry).location).toEqual({ type: 'local' });
  });

  it("stays here when the computer doesn't have the folder, whatever its slashes", () => {
    registry.registerNode(node('pc'));
    expect(resolveNewSessionPlacement(config({ workingDirectory: '/Users/suas/work/app' }), 'claude', undefined, registry).stayedHereBecause)
      .toBe("no other computer that's signed in has this folder");
    expect(resolveNewSessionPlacement(config({ workingDirectory: 'c:/users/shutu/documents/work/app' }), 'claude', undefined, registry).location)
      .toEqual({ type: 'remote', nodeId: 'pc' });
    expect(resolveNewSessionPlacement(config({ workingDirectory: `${PC_FOLDER}-other` }), 'claude', undefined, registry).location).toEqual({ type: 'local' });
  });

  it('stays here for a session with extra folders', () => {
    registry.registerNode(node('pc'));
    expect(resolveNewSessionPlacement(config({ additionalDirectories: ['C:\\x'] }), 'claude', undefined, registry).stayedHereBecause).toBe('it uses extra folders');
  });

  it("follows the Computers page's order between two computers that can run it", () => {
    registry.registerNode(node('pc'));
    registry.registerNode(node('other'));
    registry.setComputerChoices([{ id: 'other', paused: false, sessions: true }, { id: 'pc', paused: false, sessions: true }]);
    expect(resolveNewSessionPlacement(config(), 'claude', undefined, registry).location).toEqual({ type: 'remote', nodeId: 'other' });
  });

  it('says why in one plain sentence', () => {
    expect(stayedHereMessage('no other computer is connected')).toBe('Running on this Mac: no other computer is connected.');
  });

  describe('with a rule from "Use this Mac" being off', () => {
    const ONLY_MAC = { onlyNodeIds: ['mac'] };
    const macFolder = '/Users/suas/work';
    const mac = (caps: Partial<WorkerNodeCapabilities> = {}, info: Partial<WorkerNodeInfo> = {}) => node('mac', { platform: 'darwin', workingDirectories: [macFolder], ...caps }, info);
    const macConfig = (rule = ONLY_MAC) => config({ workingDirectory: `${macFolder}/notes`, computerRule: rule });

    it('chooses only a computer the rule names, even when another is better placed', () => {
      registry.registerNode(node('pc', { workingDirectories: [macFolder] }));
      registry.registerNode(mac());
      registry.setComputerChoices([{ id: 'pc', paused: false, sessions: true }, { id: 'mac', paused: false, sessions: true }]);
      expect(resolveNewSessionPlacement(macConfig(), 'claude', undefined, registry).location).toEqual({ type: 'remote', nodeId: 'mac' });
    });

    it('never falls to another connected computer when the named one is full, and says a wait could work', () => {
      registry.registerNode(node('pc', { workingDirectories: [macFolder] }));
      registry.registerNode(mac({ maxConcurrentInstances: 1 }, { activeInstances: 1 }));
      expect(resolveNewSessionPlacement(macConfig(), 'claude', undefined, registry)).toEqual({
        location: { type: 'local' }, stayedHereBecause: 'every other computer that takes sessions is full', mightWaitForComputer: true });
    });

    it('says a wait could work when the named computer is away or paused', () => {
      registry.registerNode(node('pc', { workingDirectories: [macFolder] }));
      expect(resolveNewSessionPlacement(macConfig(), 'claude', undefined, registry)).toMatchObject({ stayedHereBecause: 'no other computer is connected', mightWaitForComputer: true });
      registry.registerNode(mac());
      registry.setComputerChoices([{ id: 'mac', paused: true, sessions: true }]);
      expect(resolveNewSessionPlacement(macConfig(), 'claude', undefined, registry)).toMatchObject({ mightWaitForComputer: true });
    });

    it('refuses to start a rule-bound session here while the named computer is only busy, but not when waiting would not help', () => {
      registry.registerNode(mac({ maxConcurrentInstances: 1 }, { activeInstances: 1 }));
      const full = macConfig();
      expect(() => refuseToRunHereWhileWaiting(full, resolveNewSessionPlacement(full, 'claude', undefined, registry))).toThrow(ComputerBusyError);
      registry.registerNode(mac({ supportedClis: ['codex'] }));
      expect(() => refuseToRunHereWhileWaiting(full, resolveNewSessionPlacement(full, 'claude', undefined, registry))).not.toThrow();
      // No rule: a session that asked for a computer and found them busy still starts here, as before.
      registry.registerNode(mac({ maxConcurrentInstances: 1 }, { activeInstances: 1 }));
      const plain = config({ workingDirectory: `${macFolder}/notes` });
      expect(() => refuseToRunHereWhileWaiting(plain, resolveNewSessionPlacement(plain, 'claude', undefined, registry))).not.toThrow();
    });

    it.each([
      ['its sessions switch is off', () => registry.setComputerChoices([{ id: 'mac', paused: false, sessions: false }])],
      ['the tool is missing there', () => registry.registerNode(mac({ supportedClis: ['codex'] }))],
      ['the tool is signed out there', () => registry.registerNode(mac({ signIns: [{ provider: 'claude', profileId: 'legacy', state: 'signed-out' }] }))],
      ['the folder is not there', () => registry.registerNode(mac({ workingDirectories: ['/elsewhere'] }))],
    ])('says waiting would not help when %s', (_name, arrange) => {
      registry.registerNode(mac());
      arrange();
      const placement = resolveNewSessionPlacement(macConfig(), 'claude', undefined, registry);
      expect(placement.location).toEqual({ type: 'local' });
      expect(placement.mightWaitForComputer).toBeUndefined();
    });

    it('stays here with the rule\'s own reason, without asking the pool or the computers', () => {
      registry.registerNode(mac());
      expect(resolveNewSessionPlacement(macConfig({ onlyNodeIds: [], stayHere: 'it works in a Git repository' } as never), 'claude', undefined, registry)).toEqual({
        location: { type: 'local' }, stayedHereBecause: 'it works in a Git repository' });
    });

    it('changes nothing for a session without a rule', () => {
      registry.registerNode(node('pc'));
      expect(resolveNewSessionPlacement(config(), 'claude', undefined, registry).mightWaitForComputer).toBeUndefined();
    });
  });
});
