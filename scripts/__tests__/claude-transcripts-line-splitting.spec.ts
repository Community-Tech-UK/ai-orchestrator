import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseTranscript } from '../lib/claude-transcripts.mjs';
import { countPlanReads } from '../plan-read-count.mjs';
import { readFilePaths } from '../repo-map-trial-report.mjs';
import { readBashCalls } from '../rtk-trial-report.mjs';
import { readTranscriptEvents } from '../token-leak-count.mjs';

/**
 * U+2028 and U+2029 are legal unescaped inside a JSON string and Claude writes
 * them that way. A reader that treats them as line ends breaks the entry apart.
 */
const SEPARATORS = `one\u2028two\u2029three`;
const AT = '2026-12-01T10:00:00.000Z';

let dir = '';
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'transcript-lines-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

function transcript(entries: unknown[]): string {
  const path = join(dir, 'session.jsonl');
  writeFileSync(path, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
  return path;
}

const assistant = (content: unknown[]) => ({
  type: 'assistant', timestamp: AT, version: '2.1.320',
  message: {
    id: 'msg-1', role: 'assistant', model: 'claude-sonnet-5', content,
    usage: { input_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 1 },
  },
});
const toolResult = (id: string) => ({
  type: 'user', timestamp: AT,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: SEPARATORS }] },
});
const bash = { type: 'tool_use', id: 'bash-1', name: 'Bash', input: { command: `echo ${SEPARATORS}` } };
const read = { type: 'tool_use', id: 'read-1', name: 'Read', input: { file_path: '/work/a_plan.md' } };

describe('Claude transcript readers keep an entry holding U+2028 or U+2029 whole', () => {
  it('the shared parser counts the request', async () => {
    const parsed = await parseTranscript(transcript([assistant([{ type: 'text', text: SEPARATORS }])]));
    expect(parsed.unknownUsageRecords).toBe(0);
    expect(parsed.requests).toHaveLength(1);
  });

  it('the output-compression report sees the call and its result', async () => {
    const parsed = await readBashCalls(transcript([assistant([bash]), toolResult('bash-1')]));
    expect(parsed.unparsableLines).toBe(0);
    expect(parsed.calls).toMatchObject([{ resultObserved: true, resultChars: SEPARATORS.length }]);
  });

  it('the token-leak counter sees the call and its result', async () => {
    const { events, coverage } = await readTranscriptEvents(
      transcript([assistant([bash]), toolResult('bash-1')]),
      { sinceMs: 0, untilMs: Number.POSITIVE_INFINITY },
    );
    expect(coverage.unparsable).toBe(0);
    expect(events.map((event) => event.k)).toEqual(['req', 'use', 'res']);
  });

  it('the plan read count sees the result', async () => {
    const count = await countPlanReads(transcript([assistant([read]), toolResult('read-1')]));
    expect(count).toMatchObject({ whole: 1, chars: SEPARATORS.length });
  });

  it('the repo map report sees the read', async () => {
    const paths = await readFilePaths(transcript([assistant([{ type: 'text', text: SEPARATORS }, read])]));
    expect(paths).toEqual(['/work/a_plan.md']);
  });
});
