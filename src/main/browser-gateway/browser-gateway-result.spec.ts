import { describe, expect, it, vi } from 'vitest';
import { BrowserGatewayResultRecorder, type BrowserGatewayResultInput } from './browser-gateway-result';

function baseParams(overrides: Partial<BrowserGatewayResultInput<null>> = {}): BrowserGatewayResultInput<null> {
  return {
    context: { instanceId: 'instance-1', provider: 'claude' },
    action: 'attach_existing_tab',
    toolName: 'browser.extension_attach_tab',
    actionClass: 'read',
    decision: 'allowed',
    outcome: 'succeeded',
    summary: 'Attached tab',
    data: null,
    ...overrides,
  };
}

describe('BrowserGatewayResultRecorder', () => {
  it('LT-217: writes to the audit store by default', () => {
    const record = vi.fn().mockReturnValue({ id: 'persisted-id' });
    const recorder = new BrowserGatewayResultRecorder({ record });

    const result = recorder.record(baseParams());

    expect(record).toHaveBeenCalledTimes(1);
    expect(result.auditId).toBe('persisted-id');
  });

  it('LT-217: recordAudit: false skips the audit-store write entirely', () => {
    const record = vi.fn().mockReturnValue({ id: 'persisted-id' });
    const recorder = new BrowserGatewayResultRecorder({ record });

    const result = recorder.record(baseParams({ recordAudit: false }));

    expect(record).not.toHaveBeenCalled();
    expect(result.auditId).toBeTruthy();
    expect(result.auditId).not.toBe('persisted-id');
  });

  it('LT-703: writes the safe reason code to both the tool result and the audit row', () => {
    const record = vi.fn().mockReturnValue({ id: 'persisted-id' });
    const recorder = new BrowserGatewayResultRecorder({ record });

    const result = recorder.record(baseParams({
      decision: 'denied',
      outcome: 'failed',
      reason: 'dispatch:credential_selector_outside_authorized_origin',
    }));

    expect(result.reason).toBe('dispatch:credential_selector_outside_authorized_origin');
    expect(record).toHaveBeenCalledWith(expect.objectContaining({
      reason: 'dispatch:credential_selector_outside_authorized_origin',
    }));
  });

  it('LT-703: omits the reason column entirely when there is no reason', () => {
    const record = vi.fn().mockReturnValue({ id: 'persisted-id' });
    const recorder = new BrowserGatewayResultRecorder({ record });

    recorder.record(baseParams());

    expect(record.mock.calls[0][0]).not.toHaveProperty('reason');
  });

  it('keeps a connector sign-in callback query out of the audit row and the result', () => {
    const record = vi.fn().mockReturnValue({ id: 'persisted-id' });
    const recorder = new BrowserGatewayResultRecorder({ record });
    const callback = 'http://127.0.0.1:53117/callback?code=PLACEHOLDER_CODE&state=PLACEHOLDER_STATE';

    const result = recorder.record(baseParams({
      action: 'close_tab',
      toolName: 'browser.close_tab',
      url: callback,
      summary: `Closed tab ${callback}`,
    }));

    const row = JSON.stringify(record.mock.calls[0][0]);
    expect(row).not.toContain('PLACEHOLDER_CODE');
    expect(row).not.toContain('PLACEHOLDER_STATE');
    expect(record.mock.calls[0][0].url).toBe('http://127.0.0.1:53117/callback?[REDACTED]');
    expect(JSON.stringify(result)).not.toContain('PLACEHOLDER_CODE');
  });
});
