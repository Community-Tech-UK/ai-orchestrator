import { describe, expect, it } from 'vitest';
import * as browserSchemas from '../browser.schemas';
import { MAX_REMEMBER_CREDENTIAL_ACCESS_MS } from '../browser-credential-access.schemas';
import type { ZodType } from 'zod';

const schemas = browserSchemas as unknown as Record<string, ZodType>;
const request = { profileId: 'profile-placeholder', targetId: 'target-placeholder', item: 'Saved test login', reason: 'Sign in for this task' };

describe('credential access contracts', () => {
  it('offers a strict task request without caller-authored identity or permission', () => {
    const schema = schemas['BrowserRequestCredentialAccessSchema'];
    expect(schema).toBeDefined();
    expect(schema.safeParse(request).success).toBe(true);
    for (const extra of [{ instanceId: 'someone-else' }, { taskScope: 'other-task' }, { permission: 'remember' }, { origin: 'https://different.example' }, { moveIntoFolder: true }]) {
      expect(schema.safeParse({ ...request, ...extra }).success).toBe(false);
    }
    expect(schema.safeParse({ ...request, purposes: ['secret_fill'] }).success).toBe(false);
  });

  it('takes one named field and one selector for secret_fill, and nothing else', () => {
    const schema = schemas['BrowserRequestCredentialAccessSchema'];
    const named = { ...request, purposes: ['secret_fill'], fieldName: 'Portal recovery phrase', selector: '#answer' };
    expect(schema.safeParse(named).success).toBe(true);
    for (const missing of ['item', 'fieldName', 'selector'] as const) {
      expect(schema.safeParse({ ...named, [missing]: undefined }).success).toBe(false);
    }
    for (const extra of [
      { purposes: ['secret_fill', 'login'] }, { purposes: ['login'] }, { purposes: undefined }, { fieldName: '' }, { selector: '' },
      { senderDomains: ['example.test'] }, { origin: 'https://different.example' }, { value: 'x' }, { secretType: 'iban' },
    ]) {
      expect(schema.safeParse({ ...named, ...extra }).success).toBe(false);
    }
  });

  it('keeps an approval to one named field for one task', () => {
    const schema = schemas['BrowserCredentialAccessMetadataSchema'];
    expect(schema).toBeDefined();
    const metadata = {
      taskScope: 'task', sessionName: 'Session', reason: 'Reason', origin: 'https://portal.example.test', computerName: 'PC', computerId: 'pc', scope: 'pc',
      vaultItemRef: 'item-1', itemTitle: 'Item', vaultFolder: 'AIO-Agent', moveIntoFolder: false,
      purposes: ['secret_fill'], secretField: { name: 'Portal recovery phrase', selector: '#answer' }, permission: 'task',
    };
    expect(schema.safeParse(metadata).success).toBe(true);
    for (const change of [
      { secretField: undefined }, { purposes: ['login'] }, { purposes: ['secret_fill', 'login'] }, { vaultItemRef: undefined },
      { permission: 'remember' }, { secretField: { name: 'Portal recovery phrase', selector: '#answer', value: 'x' } },
    ]) {
      expect(schema.safeParse({ ...metadata, ...change }).success).toBe(false);
    }
  });

  it('requires an explicit bounded duration for remembered access', () => {
    const schema = schemas['BrowserCredentialAccessChoiceSchema'];
    expect(schema).toBeDefined();
    expect(schema.safeParse({ permission: 'task' }).success).toBe(true);
    expect(schema.safeParse({ permission: 'remember' }).success).toBe(false);
    expect(schema.safeParse({ permission: 'remember', rememberForMs: 86_400_000 }).success).toBe(true);
    expect(schema.safeParse({ permission: 'remember', rememberForMs: 8 * 86_400_000 }).success).toBe(true);
    expect(schema.safeParse({ permission: 'remember', rememberForMs: MAX_REMEMBER_CREDENTIAL_ACCESS_MS }).success).toBe(true);
    expect(schema.safeParse({ permission: 'remember', rememberForMs: MAX_REMEMBER_CREDENTIAL_ACCESS_MS + 1 }).success).toBe(false);
    expect(schema.safeParse({ permission: 'task', rememberForMs: 86_400_000 }).success).toBe(false);
  });
});
