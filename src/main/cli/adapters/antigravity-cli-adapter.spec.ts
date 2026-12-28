import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearKnownModelCatalogSnapshotForTesting,
  replaceKnownModelCatalogSnapshot,
} from '../../../shared/types/provider-model-catalog-snapshot';
import { AntigravityCliAdapter } from './antigravity-cli-adapter';
import type { CliMessage } from './base-cli-adapter';

/** Expose the protected buildArgs for assertion. */
interface BuildArgsAccess {
  buildArgs(message: CliMessage): string[];
}

function buildArgs(adapter: AntigravityCliAdapter, content = 'hello'): string[] {
  return (adapter as unknown as BuildArgsAccess).buildArgs({ role: 'user', content });
}

function forwardedModel(adapter: AntigravityCliAdapter): string | undefined {
  const args = buildArgs(adapter);
  const modelIdx = args.indexOf('--model');
  return modelIdx >= 0 ? args[modelIdx + 1] : undefined;
}

describe('AntigravityCliAdapter buildArgs model forwarding', () => {
  afterEach(() => {
    clearKnownModelCatalogSnapshotForTesting();
  });

  it('forwards a known agy label as --model <label>', () => {
    const adapter = new AntigravityCliAdapter({ model: 'Gemini 4 Argon (High)' });
    expect(forwardedModel(adapter)).toBe('Gemini 4 Argon (High)');
  });

  it('moves a retired label from a saved session to its successor', () => {
    // agy 1.4 exits 1 on "Gemini 3.5 Flash (Medium)"; wake/restart rebuild the
    // config from the persisted model, so the spawn boundary must repair it.
    const adapter = new AntigravityCliAdapter({ model: 'Gemini 3.5 Flash (Medium)' });
    expect(forwardedModel(adapter)).toBe('Gemini 3.8 Flash (Medium)');
  });

  it('keeps a replaced label while it is still on the known list', () => {
    replaceKnownModelCatalogSnapshot([
      { provider: 'antigravity', id: 'Gemini 3.5 Flash (Medium)' },
    ]);

    expect(forwardedModel(new AntigravityCliAdapter({ model: 'Gemini 3.5 Flash (Medium)' })))
      .toBe('Gemini 3.5 Flash (Medium)');
  });

  it('forwards a label only the live agy list has, and drops one it no longer lists', () => {
    replaceKnownModelCatalogSnapshot([
      { provider: 'antigravity', id: 'Gemini 5 Boron (Medium)', pinned: true },
    ]);

    expect(forwardedModel(new AntigravityCliAdapter({ model: 'Gemini 5 Boron (Medium)' })))
      .toBe('Gemini 5 Boron (Medium)');
    expect(buildArgs(new AntigravityCliAdapter({ model: 'Gemini 4 Argon (High)' })))
      .not.toContain('--model');
  });

  it('omits --model for a stale cross-provider id so agy uses its default', () => {
    const adapter = new AntigravityCliAdapter({ model: 'gemini-3-pro-preview' });
    expect(buildArgs(adapter)).not.toContain('--model');
  });

  it('omits --model when no model is configured', () => {
    const adapter = new AntigravityCliAdapter({});
    expect(buildArgs(adapter)).not.toContain('--model');
  });

  it('always ends with --print and the prompt as the final arg', () => {
    const adapter = new AntigravityCliAdapter({ model: 'GPT-OSS 120B (Medium)' });
    const args = buildArgs(adapter, 'do the thing');
    expect(args[args.length - 2]).toBe('--print');
    expect(args[args.length - 1]).toBe('do the thing');
  });

  it('T48: wraps every print prompt with RTK while resume stays unavailable', () => {
    const adapter = new AntigravityCliAdapter({ rtkEnabled: true });
    expect(adapter.getRuntimeCapabilities().supportsResume).toBe(false);
    const first = buildArgs(adapter, 'turn one');
    const second = buildArgs(adapter, 'turn two');
    expect(first[first.length - 1]).toContain('[RTK AWARENESS]');
    expect(second[second.length - 1]).toContain('[RTK AWARENESS]');
  });

  it('asks agy for its stream-json step events', () => {
    const args = buildArgs(new AntigravityCliAdapter({}));
    const formatIdx = args.indexOf('--output-format');
    expect(args[formatIdx + 1]).toBe('stream-json');
    expect(formatIdx).toBeLessThan(args.indexOf('--print'));
  });

  it('adds --dangerously-skip-permissions when yolo is enabled', () => {
    const adapter = new AntigravityCliAdapter({ yolo: true });
    expect(buildArgs(adapter)).toContain('--dangerously-skip-permissions');
  });

  it('LT-146: scopes agy to the configured working directory via --add-dir', () => {
    const adapter = new AntigravityCliAdapter({ workingDir: '/tmp/aio-lt-evidence-batchC' });
    const args = buildArgs(adapter);
    const addDirIdx = args.indexOf('--add-dir');
    expect(addDirIdx).toBeGreaterThanOrEqual(0);
    expect(args[addDirIdx + 1]).toBe('/tmp/aio-lt-evidence-batchC');
  });

  describe('files in .git, for a session that asks for approval', () => {
    const workingDir = path.resolve('repo');
    const gitRules = ['HEAD', 'packed-refs', 'refs', 'logs'].map(entry => `read_file(${path.join(workingDir, '.git', entry)})`);
    let home: string;

    beforeEach(() => {
      home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-home-'));
      vi.stubEnv('HOME', home);
      vi.stubEnv('USERPROFILE', home);
    });
    afterEach(() => {
      vi.unstubAllEnvs();
      fs.rmSync(home, { recursive: true, force: true });
    });

    const saveSettings = (text: string): void => {
      fs.mkdirSync(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true });
      fs.writeFileSync(path.join(home, '.gemini', 'antigravity-cli', 'settings.json'), text);
    };
    const sessionSettings = (yoloMode = false): unknown => {
      const args = buildArgs(new AntigravityCliAdapter({ workingDir, yoloMode }));
      return args.includes('--settings') ? JSON.parse(args[args.indexOf('--settings') + 1]) : undefined;
    };

    // agy refuses to read inside `.git` and then ends its turn with a blank reply, so a reviewer that looked there said nothing.
    it('allows the branch and history files, and not the config', () => {
      expect(sessionSettings()).toEqual({ permissions: { allow: gitRules } });
      expect(sessionSettings(true)).toBeUndefined();
      expect(buildArgs(new AntigravityCliAdapter({ yoloMode: false }))).not.toContain('--settings');
    });

    // agy uses the session's allow list instead of the saved one, not as well as it.
    it('keeps the allow rules the user has saved', () => {
      saveSettings(JSON.stringify({ permissions: { allow: ['command(npm test)'], deny: ['command(rm)'] } }));
      expect(sessionSettings()).toEqual({ permissions: { allow: ['command(npm test)', ...gitRules] } });
      saveSettings(JSON.stringify({ trustedWorkspaces: ['/x'] }));
      expect(sessionSettings()).toEqual({ permissions: { allow: gitRules } });
    });

    it.each(['{ not json', '{"permissions":{"allow":"command(ls)"}}', 'null'])('leaves agy to its own settings when the saved ones cannot be understood: %s', (text) => {
      saveSettings(text);
      expect(sessionSettings()).toBeUndefined();
    });
  });

  it('LT-146: omits --add-dir when no working directory is configured', () => {
    const adapter = new AntigravityCliAdapter({});
    expect(buildArgs(adapter)).not.toContain('--add-dir');
  });
});
