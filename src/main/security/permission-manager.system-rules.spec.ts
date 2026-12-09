import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deferredPermissionResource } from '../instance/deferred-permission-resource';
import { PermissionManager } from './permission-manager';

describe('built-in permission rules', () => {
  let directory: string;
  let manager: PermissionManager;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'system-rules-'));
    vi.spyOn(PermissionManager.prototype as unknown as { getHomeDir(): string }, 'getHomeDir').mockReturnValue(directory);
    PermissionManager._resetForTesting();
    manager = PermissionManager.getInstance();
  });

  afterEach(() => {
    manager.destroy();
    vi.restoreAllMocks();
    rmSync(directory, { recursive: true, force: true });
  });

  it('has no system rule with the bash_dangerous scope', () => {
    const systemRules = manager.getRuleSet('system')?.rules ?? [];
    expect(systemRules.length).toBeGreaterThan(0);
    expect(systemRules.filter((rule) => rule.scope === 'bash_dangerous')).toEqual([]);
  });

  it('gives every Bash request the bash_execute scope, so no request ever carries bash_dangerous', () => {
    expect(deferredPermissionResource('Bash', { command: 'ls' }).scope).toBe('bash_execute');
    expect(deferredPermissionResource('Bash', { command: 'rm -rf /' }).scope).toBe('bash_execute');
  });

  it('still loads a saved user rule that names the bash_dangerous scope', () => {
    mkdirSync(join(directory, '.orchestrator'), { recursive: true });
    writeFileSync(join(directory, '.orchestrator/permissions.json'), JSON.stringify({
      version: 1,
      updatedAt: 1,
      ruleSet: {
        id: 'user', name: 'User Rules', source: 'user', enabled: true,
        rules: [{ id: 'saved-1', name: 'Saved', scope: 'bash_dangerous', pattern: 'mkfs', action: 'deny', priority: 10, source: 'user', enabled: true }],
      },
    }));
    manager.destroy();
    manager = PermissionManager.getInstance();

    const saved = manager.listUserRules();
    expect(saved).toHaveLength(1);
    expect(saved[0].scope).toBe('bash_dangerous');
    expect(manager.checkPermission({ id: 'r', instanceId: 'i', scope: 'bash_dangerous', resource: 'mkfs /dev/x', timestamp: 1 }).action).toBe('deny');
  });
});
