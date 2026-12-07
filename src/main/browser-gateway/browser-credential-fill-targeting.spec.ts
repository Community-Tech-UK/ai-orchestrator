import { describe, expect, it } from 'vitest';
import { readFieldOriginProbe, resolveFillOrigin } from './browser-credential-fill-targeting';

describe('readFieldOriginProbe', () => {
  it('returns the one canonical origin the extension reports', () => {
    expect(readFieldOriginProbe({ origin: 'https://login.example.test' })).toBe('https://login.example.test');
    expect(readFieldOriginProbe({ origin: 'http://127.0.0.1:8080' })).toBe('http://127.0.0.1:8080');
  });

  it.each(['not_found', 'invalid_selector'])('treats %s as no frame origin, so the write reports it', (code) => {
    expect(readFieldOriginProbe({ code })).toBeUndefined();
  });

  it('refuses a control found in frames of different origins', () => {
    expect(() => readFieldOriginProbe({ code: 'ambiguous' })).toThrow('field_origin_ambiguous');
  });

  it.each([
    ['the protected-tab placeholder', { completed: true, observationBlocked: 'browser_secret_observation_blocked_for_tainted_origin' }],
    ['a read_control reply', { __found: true, __frameOrigin: 'https://login.example.test' }],
    ['a path, not an origin', { origin: 'https://login.example.test/login' }],
    ['an opaque origin', { origin: 'null' }],
    ['a non-web origin', { origin: 'chrome-extension://abcdef' }],
    ['an unknown code', { code: 'something_else' }],
    ['nothing', undefined],
    ['an array', ['https://login.example.test']],
    ['an inherited origin', Object.create({ origin: 'https://login.example.test' })],
  ])('refuses %s, which must not steer where a secret is typed', (_case, value) => {
    expect(() => readFieldOriginProbe(value)).toThrow('field_origin_probe_unavailable');
  });
});

describe('resolveFillOrigin with the probe refusals', () => {
  const base = {
    toolName: 'browser.fill_credential', profileId: 'p', targetId: 't', fields: [{ selector: '#a' }],
    pageOrigin: 'https://page.example.test',
  };

  it.each(['field_origin_ambiguous', 'field_origin_probe_unavailable'])('denies the fill on %s rather than guessing the page origin', async (code) => {
    const result = await resolveFillOrigin({
      ...base,
      resolveFieldFrameOrigin: async () => { throw new Error(code); },
    });

    expect(result.denial?.reason).toBe(`resolve_field_origin:${code}`);
  });
});
