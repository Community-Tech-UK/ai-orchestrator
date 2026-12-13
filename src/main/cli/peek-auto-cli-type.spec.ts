import { beforeEach, describe, expect, it, vi } from 'vitest';

const detection = vi.hoisted(() => ({ cached: null as { available: { name: string }[] } | null }));
vi.mock('./cli-detection', () => ({
  CliDetectionService: { getInstance: () => ({ peekCachedResult: () => detection.cached }) },
}));
vi.mock('./adapters/adapter-factory', () => ({
  mapSettingsToDetectionType: (type: string) => (type === 'openai' ? 'codex' : type),
}));
const excluded = vi.hoisted(() => ({ claude: false }));
vi.mock('../providers/automation-provider-exclusions', () => ({
  filterProvidersForAutomation: <T>(providers: T[]) => providers,
  isProviderExcludedFromAutomation: (provider: string) => provider === 'claude' && excluded.claude,
}));

import { peekDefaultCliType } from './peek-auto-cli-type';

const installed = (...names: string[]) => { detection.cached = { available: names.map(name => ({ name })) }; };

describe('peekDefaultCliType', () => {
  beforeEach(() => { detection.cached = null; excluded.claude = false; });

  it('uses the saved default tool when it is installed here', () => {
    installed('claude', 'codex');
    expect(peekDefaultCliType('codex')).toBe('codex');
    expect(peekDefaultCliType('openai')).toBe('codex');
  });

  it('falls back to the first installed tool when the saved default is not installed here', () => {
    installed('claude');
    expect(peekDefaultCliType('codex')).toBe('claude');
    installed('copilot');
    expect(peekDefaultCliType('codex')).toBe('copilot');
  });

  it('picks the first installed tool for "auto" or no default', () => {
    installed('codex', 'antigravity');
    expect(peekDefaultCliType('auto')).toBe('codex');
    expect(peekDefaultCliType()).toBe('codex');
  });

  it('trusts the saved default while nothing has been detected yet', () => {
    expect(peekDefaultCliType('codex')).toBe('codex');
    expect(peekDefaultCliType('auto')).toBe('claude');
  });

  it('is null when Claude, the last resort, is barred and nothing else is installed', () => {
    excluded.claude = true;
    installed();
    expect(peekDefaultCliType('auto')).toBeNull();
  });
});
