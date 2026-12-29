import { describe, expect, it } from 'vitest';
import { validateExtensionCommandResultPayload } from './browser-extension-rpc-payloads';

describe('validateExtensionCommandResultPayload', () => {
  it('keeps the extension\'s yes or no on its tab claim, and refuses anything else in its place', () => {
    expect(validateExtensionCommandResultPayload({ commandId: 'c1', ok: false, error: 'refused', sessionClaimed: true }))
      .toEqual({ commandId: 'c1', ok: false, error: 'refused', sessionClaimed: true });
    expect(validateExtensionCommandResultPayload({ commandId: 'c2', ok: false, error: 'refused', sessionClaimed: false }))
      .toEqual({ commandId: 'c2', ok: false, error: 'refused', sessionClaimed: false });
    // An older extension says nothing: the claim is unknown.
    expect(validateExtensionCommandResultPayload({ commandId: 'c3', ok: false, error: 'refused' }))
      .toEqual({ commandId: 'c3', ok: false, error: 'refused' });
    expect(() => validateExtensionCommandResultPayload({ commandId: 'c4', ok: false, sessionClaimed: 'yes' }))
      .toThrow('Invalid browser gateway extension command payload');
  });
});
