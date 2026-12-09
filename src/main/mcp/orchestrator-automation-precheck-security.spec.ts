import { describe, expect, it } from 'vitest';
import { CreateAutomationArgsSchema, UpdateAutomationArgsSchema } from './orchestrator-automation-tools';

describe('agent automation tools reject scheduled shell checks', () => {
  it('rejects a create carrying a hidden preCheck field', () => {
    expect(CreateAutomationArgsSchema.safeParse({
      name: 'Job', prompt: 'Do it', cron: '0 * * * *', preCheck: { command: 'printf state' },
    }).success).toBe(false);
  });

  it('rejects an update carrying a preCheck field', () => {
    expect(UpdateAutomationArgsSchema.safeParse({
      id: 'job-1', preCheck: { command: 'printf state' },
    }).success).toBe(false);
  });

  it('takes a built-in folder or page test, and rejects a shell command sent through the same argument', () => {
    const create = { name: 'Job', prompt: 'Do it', cron: '0 * * * *' };
    expect(CreateAutomationArgsSchema.safeParse({ ...create, skipWhenUnchanged: { kind: 'folder', target: 'inbox' } }).success).toBe(true);
    expect(CreateAutomationArgsSchema.safeParse({ ...create, skipWhenUnchanged: { kind: 'page', target: 'https://example.com' } }).success).toBe(true);
    expect(CreateAutomationArgsSchema.safeParse({ ...create, skipWhenUnchanged: { command: 'printf state' } }).success).toBe(false);
    expect(CreateAutomationArgsSchema.safeParse({ ...create, skipWhenUnchanged: { kind: 'command', target: 'printf state' } }).success).toBe(false);
    expect(CreateAutomationArgsSchema.safeParse({ ...create, skipWhenUnchanged: { kind: 'folder', target: 'a', command: 'x' } }).success).toBe(false);
    expect(CreateAutomationArgsSchema.safeParse({ ...create, skipWhenUnchanged: null }).success).toBe(false);
  });

  it('lets an update set, clear (null) or leave alone the test', () => {
    expect(UpdateAutomationArgsSchema.safeParse({ id: 'job-1', skipWhenUnchanged: { kind: 'page', target: 'https://example.com' } }).success).toBe(true);
    expect(UpdateAutomationArgsSchema.safeParse({ id: 'job-1', skipWhenUnchanged: null }).success).toBe(true);
    expect(UpdateAutomationArgsSchema.safeParse({ id: 'job-1' }).success).toBe(true);
    expect(UpdateAutomationArgsSchema.safeParse({ id: 'job-1', skipWhenUnchanged: { command: 'printf state' } }).success).toBe(false);
  });
});
