import { describe, expect, it } from 'vitest';
import { assertSessionKeepsProvider, LINEAR_SESSION_PROVIDER_FIXED, MEMBER_SESSION_PROVIDER_FIXED } from './linear-session-provider-guard';

describe('assertSessionKeepsProvider', () => {
  it('refuses, in fixed words, a queue session that the queue marked as working on a Linear ticket', () => {
    expect(() => assertSessionKeepsProvider({ metadata: { planQueueRunId: 'run', planQueueRole: 'verifier', planQueueRunKind: 'tickets', linearRunSession: true } })).toThrow(LINEAR_SESSION_PROVIDER_FIXED);
    expect(LINEAR_SESSION_PROVIDER_FIXED).not.toMatch(/[A-Z]{2,5}-\d/);
  });

  it('refuses a session a Linear run session started, which carries the same mark', () => {
    expect(() => assertSessionKeepsProvider({ metadata: { linearRunSession: true } })).toThrow(LINEAR_SESSION_PROVIDER_FIXED);
  });

  // Their account ticks are per provider, and a swap would carry the old provider's account ids to the new one.
  it("refuses a phone-app member's session", () => {
    expect(() => assertSessionKeepsProvider({ metadata: { mobileProfileId: 'member-1' } })).toThrow(MEMBER_SESSION_PROVIDER_FIXED);
  });

  it('leaves every other session alone', () => {
    expect(() => assertSessionKeepsProvider({ metadata: { planQueueRunId: 'run', planQueueRole: 'worker' } })).not.toThrow();
    expect(() => assertSessionKeepsProvider({ metadata: { planQueueRole: 'worker', planQueueRunKind: 'plans' } })).not.toThrow();
    expect(() => assertSessionKeepsProvider({ metadata: { linearRunSession: 'yes' } })).not.toThrow();
    expect(() => assertSessionKeepsProvider({ metadata: undefined })).not.toThrow();
  });
});
