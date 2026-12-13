import { describe, it, expect, beforeEach, vi } from 'vitest';

// Mock the logger to avoid electron / filesystem dependencies
vi.mock('../../logging/logger', () => ({
  getLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
  }),
}));

import {
  WorkerNodeRegistry,
  resolveWorkerNodeTarget,
  matchNodeByCapabilityTag,
} from '../worker-node-registry';
import type { WorkerNodeInfo, WorkerNodeCapabilities, NodePlacementPrefs } from '../../../shared/types/worker-node.types';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const iosBlock = (ready: boolean) => ({
  xcodePath: '/Applications/Xcode.app/Contents/Developer', xcodeVersion: '27.2', licenceAccepted: true,
  runtimes: [{ name: 'iOS 27.2', version: '27.2', isAvailable: true }], devices: [],
  signing: {}, problems: [], checkedAt: 1, ready,
});

function makeCapabilities(overrides: Partial<WorkerNodeCapabilities> = {}): WorkerNodeCapabilities {
  return {
    platform: 'linux',
    arch: 'x64',
    cpuCores: 4,
    totalMemoryMB: 8192,
    availableMemoryMB: 4096,
    supportedClis: ['claude'],
    hasBrowserRuntime: false,
    hasBrowserMcp: false,
    hasAndroidMcp: false,
    hasDocker: false,
    maxConcurrentInstances: 4,
    workingDirectories: ['/workspace'],
    browsableRoots: ['/workspace'],
    discoveredProjects: [],
    ...overrides,
  };
}

function makeNode(id: string, overrides: Partial<WorkerNodeInfo> = {}): WorkerNodeInfo {
  return {
    id,
    name: `node-${id}`,
    address: `192.168.1.${id}`,
    capabilities: makeCapabilities(),
    status: 'connected',
    activeInstances: 0,
    latencyMs: 20,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('WorkerNodeRegistry', () => {
  let registry: WorkerNodeRegistry;

  beforeEach(() => {
    WorkerNodeRegistry._resetForTesting();
    registry = WorkerNodeRegistry.getInstance();
  });

  // -------------------------------------------------------------------------
  // Registration
  // -------------------------------------------------------------------------

  describe('registerNode', () => {
    it('stores the node and makes it retrievable via getNode', () => {
      const node = makeNode('1');
      registry.registerNode(node);
      expect(registry.getNode('1')).toEqual(node);
    });

    it('emits node:connected when a node is registered', () => {
      const node = makeNode('2');
      const handler = vi.fn();
      registry.on('node:connected', handler);
      registry.registerNode(node);
      expect(handler).toHaveBeenCalledOnce();
      expect(handler).toHaveBeenCalledWith(node);
    });

    it('overwrites an existing node when re-registered with the same id', () => {
      const node1 = makeNode('3', { name: 'first' });
      const node2 = makeNode('3', { name: 'second' });
      registry.registerNode(node1);
      registry.registerNode(node2);
      expect(registry.getNode('3')?.name).toBe('second');
    });
  });

  describe('deregisterNode', () => {
    it('removes the node so getNode returns undefined', () => {
      registry.registerNode(makeNode('4'));
      registry.deregisterNode('4');
      expect(registry.getNode('4')).toBeUndefined();
    });

    it('emits node:disconnected when a registered node is removed', () => {
      const node = makeNode('5');
      registry.registerNode(node);
      const handler = vi.fn();
      registry.on('node:disconnected', handler);
      registry.deregisterNode('5');
      expect(handler).toHaveBeenCalledOnce();
      expect(handler).toHaveBeenCalledWith(node);
    });

    it('does nothing for an unknown nodeId', () => {
      const handler = vi.fn();
      registry.on('node:disconnected', handler);
      registry.deregisterNode('nonexistent');
      expect(handler).not.toHaveBeenCalled();
    });
  });

  describe('getAllNodes', () => {
    it('returns all registered nodes', () => {
      registry.registerNode(makeNode('a'));
      registry.registerNode(makeNode('b'));
      registry.registerNode(makeNode('c'));
      expect(registry.getAllNodes()).toHaveLength(3);
    });

    it('returns an empty array when no nodes are registered', () => {
      expect(registry.getAllNodes()).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // getHealthyNodes
  // -------------------------------------------------------------------------

  describe('getHealthyNodes', () => {
    it('returns only nodes with status === connected', () => {
      registry.registerNode(makeNode('h1', { status: 'connected' }));
      registry.registerNode(makeNode('h2', { status: 'degraded' }));
      registry.registerNode(makeNode('h3', { status: 'disconnected' }));
      registry.registerNode(makeNode('h4', { status: 'connecting' }));

      const healthy = registry.getHealthyNodes();
      expect(healthy).toHaveLength(1);
      expect(healthy[0].id).toBe('h1');
    });

    it('returns an empty array when no nodes are healthy', () => {
      registry.registerNode(makeNode('h5', { status: 'degraded' }));
      expect(registry.getHealthyNodes()).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // updateNodeMetrics
  // -------------------------------------------------------------------------

  describe('updateNodeMetrics', () => {
    it('applies partial updates to an existing node', () => {
      registry.registerNode(makeNode('m1', { activeInstances: 0 }));
      registry.updateNodeMetrics('m1', { activeInstances: 3, latencyMs: 55 });
      const updated = registry.getNode('m1');
      expect(updated?.activeInstances).toBe(3);
      expect(updated?.latencyMs).toBe(55);
    });

    it('emits node:updated after a successful update', () => {
      registry.registerNode(makeNode('m2'));
      const handler = vi.fn();
      registry.on('node:updated', handler);
      registry.updateNodeMetrics('m2', { activeInstances: 1 });
      expect(handler).toHaveBeenCalledOnce();
    });

    it('preserves the registered node id even if an update payload contains id', () => {
      registry.registerNode(makeNode('m3'));
      registry.updateNodeMetrics('m3', { id: 'wrong-node-id', activeInstances: 2 });
      const updated = registry.getNode('m3');
      expect(updated?.id).toBe('m3');
      expect(updated?.activeInstances).toBe(2);
    });

    it('is a no-op for an unknown nodeId', () => {
      // Should not throw, and should not emit
      const handler = vi.fn();
      registry.on('node:updated', handler);
      registry.updateNodeMetrics('no-such-node', { activeInstances: 1 });
      expect(handler).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // updateHeartbeat
  // -------------------------------------------------------------------------

  describe('updateHeartbeat', () => {
    it('updates capabilities and lastHeartbeat timestamp', () => {
      const before = Date.now();
      registry.registerNode(makeNode('hb1'));
      const newCaps = makeCapabilities({ cpuCores: 8, availableMemoryMB: 6000 });
      registry.updateHeartbeat('hb1', newCaps);
      const node = registry.getNode('hb1')!;
      expect(node.capabilities.cpuCores).toBe(8);
      expect(node.capabilities.availableMemoryMB).toBe(6000);
      expect(node.lastHeartbeat).toBeGreaterThanOrEqual(before);
    });

    it('restores a degraded node to connected status', () => {
      registry.registerNode(makeNode('hb2', { status: 'degraded' }));
      registry.updateHeartbeat('hb2', makeCapabilities());
      expect(registry.getNode('hb2')?.status).toBe('connected');
    });

    it('does not change status when node is already connected', () => {
      registry.registerNode(makeNode('hb3', { status: 'connected' }));
      registry.updateHeartbeat('hb3', makeCapabilities());
      expect(registry.getNode('hb3')?.status).toBe('connected');
    });

    it('restores a disconnected node to connected status', () => {
      registry.registerNode(makeNode('hb4', { status: 'disconnected' }));
      registry.updateHeartbeat('hb4', makeCapabilities());
      // A heartbeat from any non-connected node indicates it is reachable again
      expect(registry.getNode('hb4')?.status).toBe('connected');
    });

    it('emits a local-model change only when heartbeat capabilities change', () => {
      const initialEndpoints = [{
        provider: 'ollama' as const,
        endpointId: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        models: ['qwen'],
        healthy: true,
      }];
      registry.registerNode(makeNode('hb-local', {
        capabilities: makeCapabilities({ localModelEndpoints: initialEndpoints }),
      }));
      const handler = vi.fn();
      registry.on('node:local-models-changed', handler);

      registry.updateHeartbeat('hb-local', makeCapabilities({
        availableMemoryMB: 3000,
        localModelEndpoints: structuredClone(initialEndpoints),
      }));
      expect(handler).not.toHaveBeenCalled();

      registry.updateHeartbeat('hb-local', makeCapabilities({
        availableMemoryMB: 2000,
        localModelEndpoints: [{ ...initialEndpoints[0], models: ['qwen', 'llama3.2'] }],
      }));
      expect(handler).toHaveBeenCalledOnce();
    });
  });

  // -------------------------------------------------------------------------
  // selectNode
  // -------------------------------------------------------------------------

  describe('selectNode', () => {
    const noPrefs: NodePlacementPrefs = {};

    it('returns null when no nodes are registered', () => {
      expect(registry.selectNode(noPrefs)).toBeNull();
    });

    it('returns null when no nodes are healthy (connected)', () => {
      registry.registerNode(makeNode('s1', { status: 'degraded' }));
      registry.registerNode(makeNode('s2', { status: 'disconnected' }));
      expect(registry.selectNode(noPrefs)).toBeNull();
    });

    describe('with the Computers page\'s choices', () => {
      const choice = (id: string, change: { paused?: boolean; sessions?: boolean } = {}) => ({ id, paused: false, sessions: true, ...change });

      it('never chooses a paused computer, or one with agent sessions turned off', () => {
        registry.registerNode(makeNode('paused'));
        registry.registerNode(makeNode('no-sessions'));
        registry.setComputerChoices([choice('paused', { paused: true }), choice('no-sessions', { sessions: false })]);
        expect(registry.selectNode(noPrefs)).toBeNull();
        registry.registerNode(makeNode('unlisted'));
        expect(registry.selectNode(noPrefs)?.id).toBe('unlisted');
      });

      it('prefers a computer earlier in the order over one with more memory and spare slots', () => {
        registry.registerNode(makeNode('roomy', {
          capabilities: makeCapabilities({ availableMemoryMB: 8000, totalMemoryMB: 8192 }),
        }));
        registry.registerNode(makeNode('first', {
          activeInstances: 2,
          capabilities: makeCapabilities({ availableMemoryMB: 1024, totalMemoryMB: 8192 }),
        }));
        registry.setComputerChoices([choice('first'), choice('roomy')]);
        expect(registry.selectNode(noPrefs)?.id).toBe('first');
        registry.setComputerChoices([choice('roomy'), choice('first')]);
        expect(registry.selectNode(noPrefs)?.id).toBe('roomy');
      });

      it('takes a copy, so a later change to the list given has no effect until set again', () => {
        registry.registerNode(makeNode('one'));
        const choices = [choice('one')];
        registry.setComputerChoices(choices);
        choices[0]!.paused = true;
        expect(registry.selectNode(noPrefs)?.id).toBe('one');
      });
    });

    describe('with a computer kept for a phone-app member', () => {
      it('never chooses it for anyone else, whatever the placement asks', () => {
        registry.registerNode(makeNode('hers', { capabilities: makeCapabilities({ supportedClis: ['claude', 'codex'] }) }));
        registry.setReservedNodeIds(['hers']);
        expect(registry.selectNode({})).toBeNull();
        expect(registry.selectNode({ requiresCli: 'codex' })).toBeNull();
        registry.registerNode(makeNode('shared'));
        expect(registry.selectNode({})?.id).toBe('shared');
      });

      it('leaves it out of the computers Harness may choose for its own work, such as browser work', () => {
        registry.registerNode(makeNode('hers'));
        registry.registerNode(makeNode('shared'));
        registry.setReservedNodeIds(['hers']);
        expect(registry.getSharedNodes().map(node => node.id)).toEqual(['shared']);
        expect(registry.getHealthyNodes().map(node => node.id)).toEqual(['hers', 'shared']);
      });

      it('chooses it again once the person no longer has it', () => {
        registry.registerNode(makeNode('hers'));
        registry.setReservedNodeIds(['hers']);
        registry.setReservedNodeIds([]);
        expect(registry.selectNode({})?.id).toBe('hers');
      });

      it('still answers for it by name, as the member\'s own sessions are placed', () => {
        registry.registerNode(makeNode('hers'));
        registry.setReservedNodeIds(['hers']);
        expect(registry.getNode('hers')?.status).toBe('connected');
      });
    });

    it('prefers the less busy computer when workers say how busy they are', () => {
      registry.registerNode(makeNode('busy', { capabilities: makeCapabilities({ cpuCores: 16, busyCores: 15 }) }));
      registry.registerNode(makeNode('idle', { capabilities: makeCapabilities({ cpuCores: 16, busyCores: 1 }) }));
      expect(registry.selectNode(noPrefs)?.id).toBe('idle');
    });

    it('selects the single available healthy node', () => {
      registry.registerNode(makeNode('s3'));
      expect(registry.selectNode(noPrefs)?.id).toBe('s3');
    });

    it('prefers node with more available memory', () => {
      registry.registerNode(makeNode('low-mem', {
        capabilities: makeCapabilities({ availableMemoryMB: 1024, totalMemoryMB: 8192 }),
      }));
      registry.registerNode(makeNode('high-mem', {
        capabilities: makeCapabilities({ availableMemoryMB: 7000, totalMemoryMB: 8192 }),
      }));
      expect(registry.selectNode(noPrefs)?.id).toBe('high-mem');
    });

    it('excludes nodes at max capacity', () => {
      registry.registerNode(makeNode('full', {
        activeInstances: 4,
        capabilities: makeCapabilities({ maxConcurrentInstances: 4 }),
      }));
      registry.registerNode(makeNode('available', {
        activeInstances: 0,
        capabilities: makeCapabilities({ maxConcurrentInstances: 4 }),
      }));
      expect(registry.selectNode(noPrefs)?.id).toBe('available');
    });

    it('returns null when all healthy nodes are at max capacity', () => {
      registry.registerNode(makeNode('full', {
        activeInstances: 4,
        capabilities: makeCapabilities({ maxConcurrentInstances: 4 }),
      }));
      expect(registry.selectNode(noPrefs)).toBeNull();
    });

    it('filters out nodes lacking browser automation when requiresBrowser is true', () => {
      registry.registerNode(makeNode('no-browser', {
        capabilities: makeCapabilities({ hasBrowserRuntime: false }),
      }));
      registry.registerNode(makeNode('chrome-only', {
        capabilities: makeCapabilities({ hasBrowserRuntime: true, hasBrowserMcp: false }),
      }));
      registry.registerNode(makeNode('automation-ready', {
        capabilities: makeCapabilities({ hasBrowserRuntime: true, hasBrowserMcp: true }),
      }));
      const prefs: NodePlacementPrefs = { requiresBrowser: true };
      expect(registry.selectNode(prefs)?.id).toBe('automation-ready');
    });

    it('returns null when requiresBrowser=true but no node has browser automation', () => {
      registry.registerNode(makeNode('no-browser', {
        capabilities: makeCapabilities({ hasBrowserRuntime: false }),
      }));
      registry.registerNode(makeNode('chrome-only', {
        capabilities: makeCapabilities({ hasBrowserRuntime: true, hasBrowserMcp: false }),
      }));
      expect(registry.selectNode({ requiresBrowser: true })).toBeNull();
    });

    it('requires an automation-ready node even when Chrome-only nodes score higher otherwise', () => {
      registry.registerNode(makeNode('chrome-only', {
        capabilities: makeCapabilities({
          hasBrowserRuntime: true,
          hasBrowserMcp: false,
          availableMemoryMB: 8000,
          totalMemoryMB: 8192,
        }),
      }));
      registry.registerNode(makeNode('automation-ready', {
        capabilities: makeCapabilities({
          hasBrowserRuntime: true,
          hasBrowserMcp: true,
          availableMemoryMB: 1024,
          totalMemoryMB: 8192,
        }),
      }));
      expect(registry.selectNode({ requiresBrowser: true })?.id).toBe('automation-ready');
    });

    it('filters out nodes lacking Android automation when requiresAndroid is true', () => {
      registry.registerNode(makeNode('no-android', {
        capabilities: makeCapabilities({ hasAndroidMcp: false }),
      }));
      registry.registerNode(makeNode('android-ready', {
        capabilities: makeCapabilities({ hasAndroidMcp: true }),
      }));
      expect(registry.selectNode({ requiresAndroid: true })?.id).toBe('android-ready');
    });

    it('only picks nodes that report iOS readiness when requiresIos is true', () => {
      registry.registerNode(makeNode('no-ios', { capabilities: makeCapabilities() }));
      registry.registerNode(makeNode('ios-not-ready', {
        capabilities: makeCapabilities({ iosAutomation: iosBlock(false) }),
      }));
      expect(registry.selectNode({ requiresIos: true })).toBeNull();
      registry.registerNode(makeNode('ios-ready', {
        capabilities: makeCapabilities({ iosAutomation: iosBlock(true) }),
      }));
      expect(registry.selectNode({ requiresIos: true })?.id).toBe('ios-ready');
      expect(registry.selectNode({})).not.toBeNull();
    });

    it('filters out ADB-only Android nodes with no usable device or AVD', () => {
      registry.registerNode(makeNode('adb-only', {
        capabilities: makeCapabilities({
          hasAndroidMcp: true,
          androidAutomation: {
            enabled: true,
            sdkPath: '/android/sdk',
            adbVersion: 'adb',
            avds: [],
            connectedDevices: [],
            emulatorRunning: false,
            hasMaestro: false,
          },
        }),
      }));

      expect(registry.selectNode({ requiresAndroid: true })).toBeNull();
    });

    it('requires an online physical device when androidDeviceKind is physical', () => {
      registry.registerNode(makeNode('emulator-only', {
        capabilities: makeCapabilities({
          hasAndroidMcp: true,
          androidAutomation: {
            enabled: true,
            sdkPath: '/android/sdk',
            adbVersion: 'adb',
            avds: ['Pixel_8'],
            connectedDevices: [{ serial: 'emulator-5554', kind: 'emulator', state: 'device' }],
            emulatorRunning: true,
            hasMaestro: false,
          },
        }),
      }));
      registry.registerNode(makeNode('usb-ready', {
        capabilities: makeCapabilities({
          hasAndroidMcp: true,
          androidAutomation: {
            enabled: true,
            sdkPath: '/android/sdk',
            adbVersion: 'adb',
            avds: [],
            connectedDevices: [{ serial: 'ABC123', kind: 'usb', state: 'device' }],
            emulatorRunning: false,
            hasMaestro: true,
          },
        }),
      }));
      expect(
        registry.selectNode({ requiresAndroid: true, androidDeviceKind: 'physical' })?.id,
      ).toBe('usb-ready');
    });

    it('gives a small warm-emulator bonus for Android-required work', () => {
      registry.registerNode(makeNode('cold', {
        capabilities: makeCapabilities({
          hasAndroidMcp: true,
          androidAutomation: {
            enabled: true,
            sdkPath: '/android/sdk',
            adbVersion: 'adb',
            avds: ['Pixel_8'],
            connectedDevices: [],
            emulatorRunning: false,
            hasMaestro: false,
          },
        }),
      }));
      registry.registerNode(makeNode('warm', {
        capabilities: makeCapabilities({
          hasAndroidMcp: true,
          androidAutomation: {
            enabled: true,
            sdkPath: '/android/sdk',
            adbVersion: 'adb',
            avds: ['Pixel_8'],
            connectedDevices: [{ serial: 'emulator-5554', kind: 'emulator', state: 'device' }],
            emulatorRunning: true,
            hasMaestro: false,
          },
        }),
      }));
      expect(registry.selectNode({ requiresAndroid: true })?.id).toBe('warm');
    });

    it('filters out nodes lacking GPU when requiresGpu is true', () => {
      registry.registerNode(makeNode('no-gpu', {
        capabilities: makeCapabilities({ gpuName: undefined }),
      }));
      registry.registerNode(makeNode('has-gpu', {
        capabilities: makeCapabilities({ gpuName: 'NVIDIA RTX 4090' }),
      }));
      const prefs: NodePlacementPrefs = { requiresGpu: true };
      expect(registry.selectNode(prefs)?.id).toBe('has-gpu');
    });

    it('filters out nodes not supporting the required CLI', () => {
      registry.registerNode(makeNode('no-antigravity', {
        capabilities: makeCapabilities({ supportedClis: ['claude'] }),
      }));
      registry.registerNode(makeNode('has-antigravity', {
        capabilities: makeCapabilities({ supportedClis: ['claude', 'antigravity'] }),
      }));
      const prefs: NodePlacementPrefs = { requiresCli: 'antigravity' };
      expect(registry.selectNode(prefs)?.id).toBe('has-antigravity');
    });

    it('hard-penalizes missing working directory (score drops below zero)', () => {
      // Both nodes are healthy but neither has the required working directory
      registry.registerNode(makeNode('no-dir', {
        capabilities: makeCapabilities({ workingDirectories: ['/other'] }),
      }));
      // Should return null because the penalty drops the score below zero
      const prefs: NodePlacementPrefs = { requiresWorkingDirectory: '/special' };
      expect(registry.selectNode(prefs)).toBeNull();
    });

    it('hard-filters a missing required working directory even when the node scores highly otherwise', () => {
      registry.registerNode(makeNode('high-score-missing-dir', {
        capabilities: makeCapabilities({
          availableMemoryMB: 8192,
          totalMemoryMB: 8192,
          platform: 'linux',
          workingDirectories: ['/other'],
        }),
        latencyMs: 0,
      }));
      const prefs: NodePlacementPrefs = {
        requiresWorkingDirectory: '/special',
        preferNodeId: 'high-score-missing-dir',
        preferPlatform: 'linux',
      };
      expect(registry.selectNode(prefs)).toBeNull();
    });

    it('selects node that has the required working directory', () => {
      registry.registerNode(makeNode('no-dir', {
        capabilities: makeCapabilities({ workingDirectories: ['/other'] }),
      }));
      registry.registerNode(makeNode('has-dir', {
        capabilities: makeCapabilities({ workingDirectories: ['/special', '/workspace'] }),
      }));
      const prefs: NodePlacementPrefs = { requiresWorkingDirectory: '/special' };
      expect(registry.selectNode(prefs)?.id).toBe('has-dir');
    });

    it('gives a large boost to the preferred node ID', () => {
      // Two otherwise equal nodes; prefer-node boost should win
      registry.registerNode(makeNode('node-a'));
      registry.registerNode(makeNode('node-b'));
      const prefs: NodePlacementPrefs = { preferNodeId: 'node-b' };
      expect(registry.selectNode(prefs)?.id).toBe('node-b');
    });

    it('boosts nodes matching the preferred platform', () => {
      registry.registerNode(makeNode('darwin-node', {
        capabilities: makeCapabilities({ platform: 'darwin' }),
      }));
      registry.registerNode(makeNode('linux-node', {
        capabilities: makeCapabilities({ platform: 'linux' }),
      }));
      const prefs: NodePlacementPrefs = { preferPlatform: 'darwin' };
      expect(registry.selectNode(prefs)?.id).toBe('darwin-node');
    });

    it('prefers node with fewer active instances when otherwise equal', () => {
      registry.registerNode(makeNode('busy', {
        activeInstances: 3,
        capabilities: makeCapabilities({ maxConcurrentInstances: 4 }),
      }));
      registry.registerNode(makeNode('idle', {
        activeInstances: 0,
        capabilities: makeCapabilities({ maxConcurrentInstances: 4 }),
      }));
      expect(registry.selectNode(noPrefs)?.id).toBe('idle');
    });

    it('returns null when no candidate has a positive score', () => {
      // Node with requiresWorkingDirectory penalty will have a negative score
      registry.registerNode(makeNode('bad', {
        capabilities: makeCapabilities({ workingDirectories: [] }),
      }));
      const prefs: NodePlacementPrefs = { requiresWorkingDirectory: '/required' };
      expect(registry.selectNode(prefs)).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // resolveWorkerNodeTarget — used by spawn_child { node }
  // -------------------------------------------------------------------------

  describe('resolveWorkerNodeTarget', () => {
    it('resolves an exact node id', () => {
      const nodes = [makeNode('windows-pc'), makeNode('mac-mini')];
      expect(resolveWorkerNodeTarget('windows-pc', nodes)).toEqual({ nodeId: 'windows-pc' });
    });

    it('resolves an exact node name case-insensitively', () => {
      const nodes = [makeNode('n1', { name: 'Windows-PC' })];
      expect(resolveWorkerNodeTarget('windows-pc', nodes)).toEqual({ nodeId: 'n1' });
    });

    it('resolves possessive human machine phrases to compact node names', () => {
      const nodes = [makeNode('n1', { name: 'noahlaptop' })];

      expect(resolveWorkerNodeTarget("Noah's laptop", nodes)).toEqual({ nodeId: 'n1' });
      expect(resolveWorkerNodeTarget('Noah laptop', nodes)).toEqual({ nodeId: 'n1' });
    });

    it('trims whitespace around the requested value', () => {
      const nodes = [makeNode('n1', { name: 'windows-pc' })];
      expect(resolveWorkerNodeTarget('  windows-pc  ', nodes)).toEqual({ nodeId: 'n1' });
    });

    it('prefers an exact id/name over a capability match', () => {
      // "linux" is also a platform alias, but an exact name match must win.
      const nodes = [
        makeNode('gpu-box', { name: 'linux', capabilities: makeCapabilities({ platform: 'win32' }) }),
        makeNode('other', { capabilities: makeCapabilities({ platform: 'linux' }) }),
      ];
      expect(resolveWorkerNodeTarget('linux', nodes)).toEqual({ nodeId: 'gpu-box' });
    });

    it('falls back to a gpu capability tag', () => {
      const nodes = [
        makeNode('cpu-box', { capabilities: makeCapabilities({ gpuName: undefined }) }),
        makeNode('gpu-box', { capabilities: makeCapabilities({ gpuName: 'RTX 5090' }) }),
      ];
      expect(resolveWorkerNodeTarget('gpu', nodes)).toEqual({ nodeId: 'gpu-box' });
    });

    it('falls back to a platform alias (windows -> win32)', () => {
      const nodes = [
        makeNode('mac', { capabilities: makeCapabilities({ platform: 'darwin' }) }),
        makeNode('pc', { capabilities: makeCapabilities({ platform: 'win32' }) }),
      ];
      expect(resolveWorkerNodeTarget('windows', nodes)).toEqual({ nodeId: 'pc' });
    });

    it('falls back to a CLI capability tag', () => {
      const nodes = [
        makeNode('claude-only', { capabilities: makeCapabilities({ supportedClis: ['claude'] }) }),
        makeNode('has-antigravity', { capabilities: makeCapabilities({ supportedClis: ['claude', 'antigravity'] }) }),
      ];
      expect(resolveWorkerNodeTarget('antigravity', nodes)).toEqual({ nodeId: 'has-antigravity' });
    });

    it('returns an error listing available workers when nothing matches', () => {
      const nodes = [makeNode('a', { name: 'alpha' }), makeNode('b', { name: 'bravo' })];
      const result = resolveWorkerNodeTarget('does-not-exist', nodes);
      expect('error' in result).toBe(true);
      if ('error' in result) {
        expect(result.error).toContain('alpha');
        expect(result.error).toContain('bravo');
        expect(result.error).toContain('does-not-exist');
      }
    });

    it('returns a no-workers-connected error when the list is empty', () => {
      const result = resolveWorkerNodeTarget('windows-pc', []);
      expect('error' in result).toBe(true);
      if ('error' in result) {
        expect(result.error).toContain('no worker nodes are currently connected');
      }
    });
  });

  describe('matchNodeByCapabilityTag', () => {
    it('returns undefined for an empty node list', () => {
      expect(matchNodeByCapabilityTag('gpu', [])).toBeUndefined();
    });

    it('prefers the node with the most spare instance slots', () => {
      const nodes = [
        makeNode('busy', { activeInstances: 3, capabilities: makeCapabilities({ platform: 'win32', maxConcurrentInstances: 4 }) }),
        makeNode('idle', { activeInstances: 0, capabilities: makeCapabilities({ platform: 'win32', maxConcurrentInstances: 4 }) }),
      ];
      expect(matchNodeByCapabilityTag('windows', nodes)?.id).toBe('idle');
    });

    it('matches docker capability', () => {
      const nodes = [
        makeNode('no-docker', { capabilities: makeCapabilities({ hasDocker: false }) }),
        makeNode('docker', { capabilities: makeCapabilities({ hasDocker: true }) }),
      ];
      expect(matchNodeByCapabilityTag('docker', nodes)?.id).toBe('docker');
    });

    it('returns undefined when no node advertises the capability', () => {
      const nodes = [makeNode('no-gpu', { capabilities: makeCapabilities({ gpuName: undefined }) })];
      expect(matchNodeByCapabilityTag('gpu', nodes)).toBeUndefined();
    });

    it('browser tag prefers an automation-ready node over Chrome-only', () => {
      const nodes = [
        makeNode('chrome-only', { capabilities: makeCapabilities({ hasBrowserRuntime: true, hasBrowserMcp: false }) }),
        makeNode('automation', { capabilities: makeCapabilities({ hasBrowserRuntime: true, hasBrowserMcp: true }) }),
      ];
      expect(matchNodeByCapabilityTag('browser', nodes)?.id).toBe('automation');
    });

    it('browser tag falls back to Chrome-installed when none is automation-ready', () => {
      const nodes = [
        makeNode('plain', { capabilities: makeCapabilities({ hasBrowserRuntime: false }) }),
        makeNode('chrome-only', { capabilities: makeCapabilities({ hasBrowserRuntime: true, hasBrowserMcp: false }) }),
      ];
      expect(matchNodeByCapabilityTag('browser', nodes)?.id).toBe('chrome-only');
    });

    it('browser-mcp tag matches only automation-ready nodes', () => {
      const chromeOnly = [makeNode('chrome-only', { capabilities: makeCapabilities({ hasBrowserRuntime: true, hasBrowserMcp: false }) })];
      expect(matchNodeByCapabilityTag('browser-mcp', chromeOnly)).toBeUndefined();
      const ready = [makeNode('automation', { capabilities: makeCapabilities({ hasBrowserMcp: true }) })];
      expect(matchNodeByCapabilityTag('browser-mcp', ready)?.id).toBe('automation');
    });

    it('android tag matches only Android automation-ready nodes', () => {
      const nodes = [
        makeNode('plain', { capabilities: makeCapabilities({ hasAndroidMcp: false }) }),
        makeNode('android', { capabilities: makeCapabilities({ hasAndroidMcp: true }) }),
      ];
      expect(matchNodeByCapabilityTag('android', nodes)?.id).toBe('android');
    });

    it('android tag skips ADB-only nodes with no usable device or AVD', () => {
      const nodes = [
        makeNode('adb-only', {
          capabilities: makeCapabilities({
            hasAndroidMcp: true,
            androidAutomation: {
              enabled: true,
              sdkPath: '/android/sdk',
              adbVersion: 'adb',
              avds: [],
              connectedDevices: [],
              emulatorRunning: false,
              hasMaestro: false,
            },
          }),
        }),
        makeNode('avd-ready', {
          capabilities: makeCapabilities({
            hasAndroidMcp: true,
            androidAutomation: {
              enabled: true,
              sdkPath: '/android/sdk',
              adbVersion: 'adb',
              avds: ['Pixel_8'],
              connectedDevices: [],
              emulatorRunning: false,
              hasMaestro: false,
            },
          }),
        }),
      ];
      expect(matchNodeByCapabilityTag('android', nodes)?.id).toBe('avd-ready');
    });

    it('android-physical tag requires an online USB or Wi-Fi device', () => {
      const nodes = [
        makeNode('emulator', {
          capabilities: makeCapabilities({
            hasAndroidMcp: true,
            androidAutomation: {
              enabled: true,
              sdkPath: '/android/sdk',
              adbVersion: 'adb',
              avds: ['Pixel_8'],
              connectedDevices: [{ serial: 'emulator-5554', kind: 'emulator', state: 'device' }],
              emulatorRunning: true,
              hasMaestro: false,
            },
          }),
        }),
        makeNode('phone', {
          capabilities: makeCapabilities({
            hasAndroidMcp: true,
            androidAutomation: {
              enabled: true,
              sdkPath: '/android/sdk',
              adbVersion: 'adb',
              avds: [],
              connectedDevices: [{ serial: '192.168.0.20:5555', kind: 'wifi', state: 'device' }],
              emulatorRunning: false,
              hasMaestro: false,
            },
          }),
        }),
      ];
      expect(matchNodeByCapabilityTag('android-physical', nodes)?.id).toBe('phone');
    });
  });
});
