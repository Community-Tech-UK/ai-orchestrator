import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CodexCliConfig } from '../codex-adapter-config';
import type { CodexEphemeralUsage } from '../../../../shared/types/codex-ephemeral-usage.types';
import { CodexEphemeralUsageSchema } from '../../../../shared/validation/codex-ephemeral-usage.schemas';
import type { AppServerNotification } from './app-server-types';
import { CodexEphemeralUsageTracker } from './ephemeral-usage';
import { CodexUsageAccounting } from './usage-accounting';

const directories: string[] = [];
afterEach(() => { for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const usage = (threadId: string, lastInput: number | undefined): AppServerNotification => ({
  method: 'thread/tokenUsage/updated',
  params: { threadId, tokenUsage: { total: { inputTokens: 1 }, ...(lastInput === undefined ? {} : { last: { inputTokens: lastInput } }) } },
}) as AppServerNotification;

function run(config: CodexCliConfig, notifications: AppServerNotification[], exec = false): CodexEphemeralUsage {
  const dir = mkdtempSync(resolve('_scratch/requests-'));
  directories.push(dir);
  const file = join(dir, 'usage.jsonl');
  const accounting = new CodexUsageAccounting();
  const tracker = new CodexEphemeralUsageTracker({ ephemeral: true, usageLogFile: file, sessionKind: 'plan-queue', ...config }, accounting);
  tracker.bind('thread-root', exec);
  accounting.trackThread('thread-helper');
  for (const notification of notifications) tracker.observe(notification);
  tracker.finish('stopped');
  return JSON.parse(readFileSync(file, 'utf8')) as CodexEphemeralUsage;
}

describe('Codex receipt request sizes', () => {
  it('records how many requests the root thread reported and the largest one, next to the window Harness asked for', () => {
    const row = run({ effectiveContextWindow: 272_000 }, [usage('thread-root', 120_000), usage('thread-root', 300_000), usage('thread-root', 90_000)]);
    expect(row).toMatchObject({ requests: 3, requestsAvailable: true, maxRequestInput: 300_000, windowCap: 272_000 });
    expect(CodexEphemeralUsageSchema.safeParse(row).success).toBe(true);
  });

  it('leaves helper threads out of the root thread\'s request sizes', () => {
    const row = run({ effectiveContextWindow: 272_000 }, [usage('thread-root', 100_000), usage('thread-helper', 450_000)]);
    expect(row).toMatchObject({ requests: 1, maxRequestInput: 100_000 });
  });

  it('says no window was asked for when Harness set none (an own chat, or an exempt large plan)', () => {
    expect(run({}, [usage('thread-root', 10)])).toMatchObject({ windowCap: null, maxRequestInput: 10 });
  });

  it.each([
    ['no update carried a request sample', [usage('thread-root', undefined)], false],
    ['an exec fallback, which only reports turn totals', [usage('thread-root', 500_000)], true],
  ])('reports request sizes as unavailable, never zero, when %s', (_name, notifications, exec) => {
    expect(run({ effectiveContextWindow: 272_000 }, notifications, exec))
      .toMatchObject({ requests: null, requestsAvailable: false, maxRequestInput: null });
  });

  it('still reads a receipt an older build wrote, which has neither new field', () => {
    const row = run({}, []);
    const { maxRequestInput: _max, windowCap: _cap, ...older } = row;
    expect(CodexEphemeralUsageSchema.safeParse(older).success).toBe(true);
  });
});
