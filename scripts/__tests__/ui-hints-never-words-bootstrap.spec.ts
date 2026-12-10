import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCheck } from '../ui-hints/cli';
import { emptyBaseline } from '../ui-hints/baseline';
import { fixtureTree } from './ui-hints-fixtures';

// A base whose rule list has no H15 (the rule did not exist), and one that has it.
const typesWithout = "export const RULE_CODES = ['H1a', 'H14'] as const;";
const typesWith = "export const RULE_CODES = ['H1a', 'H14', 'H15'] as const;";

function history(html: string, types: string) {
  const tree = fixtureTree(html);
  const baseline = join(tree.root, 'baseline');
  const args = ['--root', tree.root, '--baseline', baseline, '--ledger', join(tree.root, 'ledger.json')];
  const git = (...values: string[]): string => execFileSync('git', values, { cwd: tree.root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const record = (): void => { expect(runCheck([...args, '--init', '--force', '--record-wording']).exitCode).toBe(0); };
  tree.file('scripts/ui-hints/types.ts', types);
  record();
  // The base always carries a record, even an empty one (a folder record writes no shard when empty).
  // A base from before the rule has no H15 counts, whatever the text contained.
  const shard = join(baseline, 'app.json');
  const old = existsSync(shard) ? JSON.parse(readFileSync(shard, 'utf8')) : emptyBaseline();
  if (types === typesWithout) delete old.rules.H15;
  tree.file('baseline/app.json', JSON.stringify(old));
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=UI Hints Test', '-c', 'user.email=fixture@example.invalid', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'fixture base');
  return { ...tree, record, check: () => runCheck([...args, '--against', 'HEAD']) };
}

describe('rule H15 first record against Git source', () => {
  it('lets the first record of H15 counts through when the base has no such rule', () => {
    const tree = history('<option>Idle</option>', typesWithout);
    try {
      tree.write('<option>Idle</option><option>Busy</option>');
      tree.record();
      expect(tree.check()).toEqual(expect.objectContaining({ exitCode: 0 }));
    } finally { tree.cleanup(); }
  });

  it('still rejects a rise in another rule while the first H15 record passes', () => {
    const tree = history('Visible', typesWithout);
    try {
      tree.write('<option>Idle</option><button title="Open">Open</button>');
      tree.record();
      const result = tree.check();
      expect(result.exitCode).toBe(1);
      expect(result.output).toContain('against: H2a new');
      expect(result.output).not.toContain('against: H15');
    } finally { tree.cleanup(); }
  });

  it('rejects a count above the base once the base has the rule', () => {
    const tree = history('<option>Idle</option>', typesWith);
    try {
      tree.write('<option>Idle</option><option>Busy</option>');
      tree.record();
      const result = tree.check();
      expect(result.exitCode).toBe(1);
      expect(result.output).toContain(`against: H15 new ${tree.owner} 1 -> 2`);
    } finally { tree.cleanup(); }
  });

  it('accepts a count that stays or falls once the base has the rule', () => {
    const tree = history('<option>Idle</option><option>Busy</option>', typesWith);
    try {
      tree.write('<option>Idle</option>');
      tree.record();
      expect(tree.check()).toEqual(expect.objectContaining({ exitCode: 0 }));
    } finally { tree.cleanup(); }
  });
});
