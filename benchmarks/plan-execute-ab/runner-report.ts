import { readdirSync, readFileSync } from 'fs';
import { join, resolve } from 'path';
import { readConfig, type CliOptions } from './config';
import { loadRunRecords, loadSessionLifecycle, type Session } from './session';
import { buildReport, writeReport } from './report';
import { loadSpeedGateLog, speedGateDecisionFromEntries, speedGateLogPath } from './speed-gate';
import { readCostEvidence } from './cost';
import { loadTaskBank } from './task-bank';
import { log } from './cli-util';
import type { BenchmarkReport, JudgePairResult } from './types';

export function buildSessionReport(
  session: Session,
  resultsRoot: string,
  phase: 'pilot' | 'full',
  notes: string[],
  expectedTaskIds?: readonly string[],
): BenchmarkReport {
  const runs = loadRunRecords(session);
  const lifecycle = loadSessionLifecycle(session);
  const lifecycleNotes = [...Object.values(lifecycle.unloadErrors),
    ...runs.flatMap((run) => run.lifecycleError ? [run.lifecycleError] : []),
    ...(lifecycle.helperRestoration ? [lifecycle.helperRestoration.note] : [])];
  const pairs: JudgePairResult[] = [];
  for (const file of readdirSync(session.judgeDir)) {
    if (!file.endsWith('.json')) continue;
    const parsed = JSON.parse(readFileSync(join(session.judgeDir, file), 'utf8')) as JudgePairResult[];
    pairs.push(...parsed);
  }
  // Gate measurements live in the results root (written by `speed-gate`), so run
  // and report both retain them and the decision rules see the gate decision.
  const gateLog = loadSpeedGateLog(speedGateLogPath(resultsRoot));
  const speedGate = speedGateDecisionFromEntries(gateLog.entries);
  // Metered cost comes from the session's own agent logs (CLI-reported
  // total_cost_usd), so "cost per solved task" is measured, not estimated.
  const costEvidence = readCostEvidence(session.dir);
  const report = buildReport(session.dir, runs, pairs, speedGate, phase, [...new Set([...notes, ...lifecycleNotes])], gateLog.entries, costEvidence, expectedTaskIds);
  writeReport(session.dir, report);
  return report;
}

export function cmdReport(options: CliOptions): number {
  const config = readConfig(options.configPath);
  if (!options.session) {
    log('usage: report --session <session-dir-name>');
    return 1;
  }
  const session: Session = {
    dir: join(resolve(config.resultsRoot), options.session),
    runsPath: join(resolve(config.resultsRoot), options.session, 'runs.jsonl'),
    patchesDir: join(resolve(config.resultsRoot), options.session, 'patches'),
    plansDir: join(resolve(config.resultsRoot), options.session, 'plans'),
    judgeDir: join(resolve(config.resultsRoot), options.session, 'judge'),
  };
  // Same expected-matrix source as `run` (the bank), so `report` cannot
  // recommend on a partial matrix that `run` would have withheld.
  let expectedTaskIds: readonly string[] | undefined;
  try {
    const bank = loadTaskBank(options.bankPath ?? config.bankPath);
    expectedTaskIds = bank.tasks.map((task) => task.id);
  } catch (error) {
    log(`note: task bank unavailable (${error instanceof Error ? error.message : String(error)}) — decision rules need complete coverage to trigger`);
  }
  const report = buildSessionReport(session, config.resultsRoot, options.phase, [], expectedTaskIds);
  log(`report: ${join(session.dir, 'report.md')}`);
  log(`arms summarised: ${report.arms.map((arm) => arm.armId).join(', ') || '(none)'}`);
  return 0;
}

