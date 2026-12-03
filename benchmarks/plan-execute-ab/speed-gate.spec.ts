import { execFile } from 'child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { createServer } from 'http';
import { tmpdir } from 'os';
import { join } from 'path';
import { fileURLToPath } from 'url';
import { describe, expect, it } from 'vitest';
import {
  appendSpeedGateRecord,
  applySpeedGate,
  buildProbePrompt,
  latestSpeedGateByModel,
  loadSpeedGateLog,
  measureSpeed,
  probeLocalSpeed,
  speedGateDecisionFromEntries,
  speedGateLogPath,
} from './speed-gate';
import type { BenchmarkReport, LocalArmEndpoint, SpeedGateLog, SpeedGateRecord, SpeedGateSample } from './types';

const realPromptEvidence: NonNullable<SpeedGateSample['promptEvidence']> = {
  kind: 'real-agent-prompt', probePromptTokens: [30_000, 30_000],
};

const endpoint: LocalArmEndpoint = {
  modelKey: 'qwen3.8-flash-next',
  servedModelName: 'qwen3.8-flash-next',
  baseUrl: 'http://pc:1234',
  apiKeyEnv: 'PLAN_EX_AB_LOCAL_KEY',
  configDir: '/tmp/cfg',
  apiStyle: 'openai',
};

describe('speed gate', () => {
  it('includes response-body generation time when a server sends headers early', async () => {
    let clock = 0;
    let call = 0;
    const fetchImpl = (async () => {
      clock += 1_000;
      const response = new Response(JSON.stringify({ usage: { prompt_tokens: 30_000, completion_tokens: 200 } }));
      const readText = response.text.bind(response);
      const bodyDelay = call++ === 0 ? 9_000 : 19_000;
      response.text = async () => { clock += bodyDelay; return readText(); };
      return response;
    }) as typeof fetch;
    const sample = await measureSpeed({ endpoint, apiKey: 'key', fetchImpl, now: () => clock });
    expect(sample.durationMs).toBe(30_000);
    expect(sample.promptTokensPerSec).toBe(3_000);
    expect(sample.writeTokensPerSec).toBe(20);
  });

  it('builds a probe prompt around the 30k-token mark', () => {
    const prompt = buildProbePrompt(30_000);
    expect(prompt.length).toBeGreaterThanOrEqual(30_000 * 3);
    expect(prompt).toContain('speed measurement');
  });

  it('sends a supplied real prompt verbatim instead of the synthetic filler', async () => {
    const bodies: string[] = [];
    const fetchImpl = (async (_url: unknown, init?: { body?: string }) => {
      bodies.push(String(init?.body ?? ''));
      return new Response(JSON.stringify({ usage: { prompt_tokens: 10, completion_tokens: 1 } }), { status: 200 });
    }) as typeof fetch;
    await measureSpeed({
      endpoint,
      apiKey: 'key',
      fetchImpl,
      promptText: 'REAL_PROMPT_MARKER from a benchmark run transcript',
    });
    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      expect(body).toContain('REAL_PROMPT_MARKER from a benchmark run transcript');
      expect(body).not.toContain('reconcileLedger');
    }
  });

  it('passes when the server reports both speeds above the floor', () => {
    const decision = applySpeedGate({
      promptTokensPerSec: 770,
      writeTokensPerSec: 32,
      promptTokens: 30_000,
      writeTokens: 256,
      durationMs: 39_000,
      measuredPromptSpeed: true,
      promptEvidence: realPromptEvidence,
    });
    expect(decision?.keepC2).toBe(true);
  });

  it('withholds the verdict on a short prompt — it is not proof of the 30k workload', () => {
    // Regression (verifier round): a 10-token prompt with fast speeds returned
    // keepC2=true, banking a gate verdict that never measured the plan's real
    // 30k-token workload. The decision is withheld (null) until one is measured.
    expect(applySpeedGate({
      promptTokensPerSec: 400,
      writeTokensPerSec: 20,
      promptTokens: 10,
      writeTokens: 20,
      durationMs: 1_000,
      measuredPromptSpeed: true,
      promptEvidence: realPromptEvidence,
    })).toBeNull();
    expect(applySpeedGate({
      promptTokensPerSec: 400,
      writeTokensPerSec: 20,
      promptTokens: 29_999,
      writeTokens: 20,
      durationMs: 1_000,
      measuredPromptSpeed: true,
      promptEvidence: realPromptEvidence,
    })).toBeNull();
    // The protocol size is the boundary that decides.
    expect(applySpeedGate({
      promptTokensPerSec: 400,
      writeTokensPerSec: 20,
      promptTokens: 30_000,
      writeTokens: 20,
      durationMs: 1_000,
      measuredPromptSpeed: true,
      promptEvidence: realPromptEvidence,
    })?.keepC2).toBe(true);
  });

  it('fails when prompt speed is below 300 tok/s', () => {
    const decision = applySpeedGate({
      promptTokensPerSec: 220,
      writeTokensPerSec: 30,
      promptTokens: 30_000,
      writeTokens: 256,
      durationMs: 39_000,
      measuredPromptSpeed: true,
      promptEvidence: realPromptEvidence,
    });
    expect(decision?.keepC2).toBe(false);
    expect(decision?.reasons.join(' ')).toContain('below the 300 tok/s gate');
  });

  it('fails when write speed is below 15 tok/s', () => {
    const decision = applySpeedGate({
      promptTokensPerSec: 500,
      writeTokensPerSec: 12,
      promptTokens: 30_000,
      writeTokens: 256,
      durationMs: 39_000,
      measuredPromptSpeed: true,
      promptEvidence: realPromptEvidence,
    });
    expect(decision?.keepC2).toBe(false);
    expect(decision?.reasons.join(' ')).toContain('below the 15 tok/s gate');
  });

  it('fails honestly when prompt speed could not be measured', () => {
    const decision = applySpeedGate({
      promptTokensPerSec: 0,
      writeTokensPerSec: 20,
      promptTokens: 30_000,
      writeTokens: 256,
      durationMs: 39_000,
      measuredPromptSpeed: false,
      promptEvidence: realPromptEvidence,
    });
    expect(decision?.keepC2).toBe(false);
    expect(decision?.reasons.join(' ')).toContain('prompt speed unmeasured');
  });

  it('reads server timings when the endpoint reports them', async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({
      timings: { prompt_n: 30_000, prompt_per_second: 640, predicted_n: 200, predicted_per_second: 18 },
      usage: { prompt_tokens: 30_000, completion_tokens: 200 },
    }), { status: 200 })) as typeof fetch;
    const sample = await measureSpeed({ endpoint, apiKey: 'key', fetchImpl });
    expect(sample.promptTokensPerSec).toBe(640);
    expect(sample.writeTokensPerSec).toBe(18);
    expect(sample.measuredPromptSpeed).toBe(true);
    expect(sample.source).toBe('server-timings');
  });

  it.each([[30_000, 10], [10, 30_000], [30_000, 0]])(
    'withholds when the two measured prompt counts are %i and %i', async (promptA, promptB) => {
      const counts = [promptA, promptB];
      const fetchImpl = (async () => new Response(JSON.stringify({
        usage: { prompt_tokens: counts.shift(), completion_tokens: 256 },
        timings: { prompt_per_second: 500, predicted_per_second: 20 },
      }))) as typeof fetch;
      const sample = await measureSpeed({ endpoint, apiKey: 'key', promptText: 'real transcript fixture', fetchImpl });
      expect(sample.promptTokens).toBe(Math.min(promptA, promptB));
      expect(applySpeedGate(sample)).toBeNull();
    },
  );

  it('derives both speeds from wall clock when timings are absent', async () => {
    // Fake clock: prompt probe takes 10s, write probe takes 20s (10s prompt + 10s write of 200 tokens).
    const times = [0, 10_000, 10_000, 30_000];
    let call = 0;
    const nowImpl = (): number => times[Math.min(call, times.length - 1)] ?? 0;
    const now = (): number => {
      const value = nowImpl();
      call += 1;
      return value;
    };
    const fetchImpl = (async () => new Response(JSON.stringify({
      usage: { prompt_tokens: 30_000, completion_tokens: 200 },
    }), { status: 200 })) as typeof fetch;
    const sample = await measureSpeed({ endpoint, apiKey: 'key', fetchImpl, now });
    expect(sample.measuredPromptSpeed).toBe(true);
    expect(sample.source).toBe('wall-clock');
    expect(sample.promptTokensPerSec).toBeCloseTo(3_000, 0);
    expect(sample.writeTokensPerSec).toBeCloseTo(20, 0);
  });

  it('fails closed when the write phase cannot be separated from prompt time', async () => {
    const nowImpl = (): number => 1; // both probes "take" 1ms
    const fetchImpl = (async () => new Response(JSON.stringify({
      usage: { prompt_tokens: 30_000, completion_tokens: 200 },
    }), { status: 200 })) as typeof fetch;
    const sample = await measureSpeed({ endpoint, apiKey: 'key', fetchImpl, now: nowImpl });
    expect(sample.writeTokensPerSec).toBe(0);
  });

  it('gives each probe a unique prompt prefix so no cache can help', async () => {
    const prompts: string[] = [];
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { messages: { content: string }[] };
      prompts.push(body.messages[0]?.content.slice(0, 40) ?? '');
      return new Response(JSON.stringify({
        usage: { prompt_tokens: 30_000, completion_tokens: 200 },
      }), { status: 200 });
    }) as typeof fetch;
    let n = 0;
    await measureSpeed({ endpoint, apiKey: 'key', fetchImpl, now: () => 1, nonce: () => `n${n++}` });
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).not.toBe(prompts[1]);
    expect(prompts[0]).toContain('probe nonce n0');
    expect(prompts[1]).toContain('probe nonce n1');
  });

  it('throws loudly when the server rejects the probe', async () => {
    const fetchImpl = (async () => new Response('model not loaded', { status: 503 })) as typeof fetch;
    await expect(measureSpeed({ endpoint, apiKey: 'key', fetchImpl })).rejects.toThrow(/HTTP 503/);
  });
});

/** Real CLI and HTTP boundary; only the model endpoint is a local fixture. */
function runFixtureCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [
      '--import', 'tsx', fileURLToPath(new URL('./runner.ts', import.meta.url)), ...args,
    ], {
      cwd: fileURLToPath(new URL('../../', import.meta.url)), timeout: 10_000,
    }, (error, stdout, stderr) => {
      const code = error?.code ?? 0;
      if (typeof code !== 'number') { reject(error); return; }
      resolve({ code, stdout, stderr });
    });
  });
}

async function fixtureGateCli(
  promptTokens: [number, number],
  realPrompt: boolean,
  writeSpeed = 20,
): Promise<{ code: number; stdout: string; stderr: string; log: SpeedGateLog; bodies: string[] }> {
  const dir = mkdtempSync(join(tmpdir(), 'plan-ex-ab-speed-cli-'));
  const bodies: string[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += String(chunk); });
    req.on('end', () => {
      bodies.push(body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        usage: { prompt_tokens: promptTokens[bodies.length - 1], completion_tokens: 256 },
        timings: { prompt_per_second: 500, predicted_per_second: writeSpeed },
      }));
    });
  });
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('fixture server did not bind TCP');
    const configPath = join(dir, 'config.json');
    writeFileSync(configPath, JSON.stringify({
      resultsRoot: dir,
      localArms: [{ ...endpoint, baseUrl: `http://127.0.0.1:${address.port}`, apiKeyEnv: 'UNSET_FIXTURE_KEY' }],
    }));
    const args = ['speed-gate', '--config', configPath];
    if (realPrompt) {
      const promptPath = join(dir, 'prompt.txt');
      // Fixture token counts come from the HTTP response, never file length.
      writeFileSync(promptPath, 'REAL_TRANSCRIPT_FIXTURE');
      args.push('--prompt-file', promptPath);
    }
    const result = await runFixtureCli(args);
    return { ...result, log: loadSpeedGateLog(speedGateLogPath(dir)), bodies };
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('speed gate fixture-server CLI', () => {
  it.each([[10, 10], [29_999, 29_999], [30_000, 10], [10, 30_000]] as [number, number][])(
    'withholds a real-prompt decision for measured probe counts %i and %i', async (promptA, promptB) => {
      const result = await fixtureGateCli([promptA, promptB], true);
      expect(result.code).toBe(1);
      expect(result.stderr).toBe('');
      expect(result.stdout).toContain('SPEED GATE WITHHELD');
      expect(result.stdout).not.toContain('SPEED GATE PASS');
      expect(result.log.entries).toHaveLength(1);
      expect(result.log.entries[0]?.sample.promptTokens).toBe(Math.min(promptA, promptB));
      expect(result.log.entries[0]?.decision).toBeNull();
      expect(result.log.entries[0]?.note).toContain('below the real 30000-token protocol size');
      expect(result.bodies).toHaveLength(2);
      for (const body of result.bodies) expect(body).toContain('REAL_TRANSCRIPT_FIXTURE');
    },
  );

  it('keeps C2 at the measured real-prompt boundary when both speeds clear the floors', async () => {
    const result = await fixtureGateCli([30_000, 30_000], true);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('SPEED GATE PASS');
    expect(result.log.entries[0]?.decision?.keepC2).toBe(true);
  });

  it('drops C2 at the measured real-prompt boundary when write speed misses its floor', async () => {
    const result = await fixtureGateCli([30_000, 30_000], true, 14);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain('SPEED GATE FAIL');
    expect(result.log.entries[0]?.decision?.keepC2).toBe(false);
  });

  it('retains a synthetic setup reading without approving the real gate', async () => {
    const result = await fixtureGateCli([30_000, 30_000], false);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('probe used the synthetic prompt');
    expect(result.log.entries).toHaveLength(1);
    expect(result.log.entries[0]?.decision).toBeNull();
    expect(result.log.entries[0]?.note).toContain('synthetic probe prompt');
    expect(result.bodies).toHaveLength(2);
    for (const body of result.bodies) expect(body).toContain('reconcileLedger');
  });
});

const sample: SpeedGateSample = {
  promptTokensPerSec: 400,
  writeTokensPerSec: 20,
  promptTokens: 30_000,
  writeTokens: 256,
  durationMs: 10_000,
  measuredPromptSpeed: true,
  source: 'wall-clock',
  promptEvidence: realPromptEvidence,
};

describe('speed gate persistence', () => {
  function retainedRecord(canonical: SpeedGateSample, embedded = canonical): SpeedGateRecord {
    return {
      modelKey: 'qwen3.8-flash-next', measuredAt: '2026-10-28T00:00:00Z', sample: canonical,
      decision: { keepC2: true, sample: embedded, reasons: ['stored keep verdict'] },
      note: 'real-prompt probe (retained fixture)',
    };
  }

  it.each([
    ['short retained reading', { ...sample, promptTokens: 10 }],
    ['legacy aggregate only', { ...sample, promptEvidence: undefined }],
    ['synthetic setup', { ...sample, promptEvidence: { kind: 'synthetic', probePromptTokens: [30_000, 30_000] } }],
    ['short write probe', { ...sample, promptEvidence: { kind: 'real-agent-prompt', probePromptTokens: [30_000, 10] } }],
    ['non-finite speed', { ...sample, promptTokensPerSec: Number.NaN }],
  ] as [string, SpeedGateSample][])(
    'withholds stored keep verdicts with %s', (_label, retained) => {
      const record = retainedRecord(retained);
      expect(speedGateDecisionFromEntries([record])).toBeNull();
      expect(record.decision?.keepC2).toBe(true); // History is preserved, never rewritten.
    },
  );

  it('rejects contradictory canonical and embedded samples in either direction', () => {
    const short = { ...sample, promptTokens: 10 };
    expect(speedGateDecisionFromEntries([retainedRecord(short, sample)])).toBeNull();
    expect(speedGateDecisionFromEntries([retainedRecord(sample, short)])).toBeNull();
  });

  it('recomputes the decision from retained measurements rather than trusting stored keep', () => {
    const retained = { ...sample, writeTokensPerSec: 14 };
    expect(speedGateDecisionFromEntries([retainedRecord(retained)])?.keepC2).toBe(false);
  });

  it('keeps missing historical evidence unknown rather than falling back to an older valid reading', () => {
    const valid = retainedRecord(sample);
    const legacy = retainedRecord({ ...sample, promptEvidence: undefined });
    expect(speedGateDecisionFromEntries([valid, legacy])).toBeNull();
  });

  it('persists actual per-probe counts and provenance from a real fixture CLI measurement', async () => {
    const result = await fixtureGateCli([30_001, 30_000], true);
    expect(result.log.entries[0]?.sample.promptEvidence).toEqual({
      kind: 'real-agent-prompt', probePromptTokens: [30_001, 30_000],
    });
    expect(speedGateDecisionFromEntries(result.log.entries)?.keepC2).toBe(true);
  });

  it('withholds a retained ten-token keep through the actual report CLI without rewriting history', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'plan-ex-ab-retained-gate-'));
    try {
      const configPath = join(dir, 'config.json');
      writeFileSync(configPath, JSON.stringify({ resultsRoot: dir, bankPath: join(dir, 'absent-bank.json') }));
      const path = speedGateLogPath(dir);
      appendSpeedGateRecord(path, retainedRecord({ ...sample, promptTokens: 10, promptEvidence: undefined }));
      const before = readFileSync(path, 'utf8');
      mkdirSync(join(dir, 'retained', 'judge'), { recursive: true });
      const result = await runFixtureCli(['report', '--config', configPath, '--session', 'retained']);
      expect(result.code).toBe(0);
      const report = JSON.parse(readFileSync(join(dir, 'retained', 'report.json'), 'utf8')) as BenchmarkReport;
      expect(report.speedGate).toBeNull();
      expect(report.speedSamples[0]?.decision?.keepC2).toBe(true);
      const markdown = readFileSync(join(dir, 'retained', 'report.md'), 'utf8');
      expect(markdown).toContain('| withheld |');
      expect(markdown).not.toContain('PASS (keep C2)');
      expect(readFileSync(path, 'utf8')).toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('records every measurement with history and picks the newest C2 decision for reports', () => {
    const dir = mkdtempSync(join(tmpdir(), 'plan-ex-ab-gate-'));
    const path = speedGateLogPath(dir);
    expect(loadSpeedGateLog(path).entries).toEqual([]);
    appendSpeedGateRecord(path, { modelKey: 'qwen3.8-27b', measuredAt: '2026-10-16T00:00:00Z', sample, decision: null });
    appendSpeedGateRecord(path, {
      modelKey: 'qwen3.8-flash-next',
      measuredAt: '2026-10-16T00:01:00Z',
      sample,
      decision: { keepC2: false, sample, reasons: ['below gate'] },
    });
    appendSpeedGateRecord(path, {
      modelKey: 'qwen3.8-flash-next',
      measuredAt: '2026-10-16T00:02:00Z',
      sample,
      decision: { keepC2: true, sample, reasons: ['clears gate'] },
    });
    const log = loadSpeedGateLog(path);
    expect(log.entries).toHaveLength(3);
    expect(speedGateDecisionFromEntries(log.entries)?.keepC2).toBe(true);
    expect(latestSpeedGateByModel(log.entries).map((entry) => entry.modelKey).sort()).toEqual([
      'qwen3.8-27b',
      'qwen3.8-flash-next',
    ]);
    rmSync(dir, { recursive: true, force: true });
  });

  it('has no gate decision until a Flash-Next measurement exists', () => {
    expect(speedGateDecisionFromEntries([])).toBeNull();
    expect(
      speedGateDecisionFromEntries([
        { modelKey: 'qwen3.8-27b', measuredAt: '2026-10-16T00:00:00Z', sample, decision: null },
      ]),
    ).toBeNull();
  });
});

describe('per-run local speed probe', () => {
  it('captures prompt and write speeds from the server when it answers', async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({
      timings: { prompt_per_second: 500, predicted_per_second: 25 },
      usage: { prompt_tokens: 30_000, completion_tokens: 200 },
    }), { status: 200 })) as typeof fetch;
    const measured = await probeLocalSpeed(endpoint, 'key', { fetchImpl });
    expect(measured.source).toBe('server-timings');
    expect(measured.promptTokensPerSec).toBe(500);
    expect(measured.writeTokensPerSec).toBe(25);
    expect(measured.note).toBeUndefined();
  });

  it('records a failed probe as unmeasured with the reason, and never throws', async () => {
    const fetchImpl = (async () => new Response('model not loaded', { status: 503 })) as typeof fetch;
    const measured = await probeLocalSpeed(endpoint, 'key', { fetchImpl });
    expect(measured.source).toBe('unmeasured');
    expect(measured.promptTokensPerSec).toBeNull();
    expect(measured.writeTokensPerSec).toBeNull();
    expect(measured.note).toContain('run probe failed');
    expect(measured.note).toContain('HTTP 503');
  });
});
