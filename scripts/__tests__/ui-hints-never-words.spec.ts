import { describe, expect, it } from 'vitest';
import { analyze } from '../ui-hints/analyze';
import { measure } from '../ui-hints/baseline';
import { neverWordViolations } from '../ui-hints/glossary-report';
import { RULE_CATALOGUE } from '../ui-hints/rules';
import { RULE_CODES, TEXT_GAP } from '../ui-hints/types';
import { UI_TERMS } from '../../src/shared/copy/ui-vocabulary';
import { fixtureTree } from './ui-hints-fixtures';

const ready = { id: 'ready', never: [/\bIdle\b/], enforcement: 'ratchet' } as const;

describe('rule H15, never-use words counted per file', () => {
  it('is a counted rule in the catalogue', () => {
    expect(RULE_CODES).toContain('H15');
    expect(RULE_CATALOGUE.H15).toEqual(expect.objectContaining({ title: 'A word the word list says never to use', status: 'ratchet' }));
    expect(RULE_CATALOGUE.H15.fix).toContain('Use the name the word list gives, or lower the count.');
  });

  it('flags Idle under the ready entry, in the file that owns the text', () => {
    const found = neverWordViolations({ 'src/renderer/app/a.component.ts': [`${TEXT_GAP}Idle${TEXT_GAP}`] }, [ready]);
    expect(found).toEqual([{ code: 'H15', ownerFile: 'src/renderer/app/a.component.ts', file: 'src/renderer/app/a.component.ts', line: 1, message: 'never-use word ready: "Idle"' }]);
  });

  it('counts two pieces of text in one file as 2, and cuts the quoted text to 80 characters', () => {
    const long = 'Idle ' + 'x'.repeat(200);
    const found = neverWordViolations({ 'a.ts': [`${TEXT_GAP}Idle${TEXT_GAP}${long}${TEXT_GAP}`] }, [ready]);
    expect(found).toHaveLength(2);
    expect(found[1]!.message).toBe(`never-use word ready: "${long.slice(0, 80)}"`);
  });

  it('counts the same text once, because the stream repeats it for each branch of a condition', () => {
    expect(neverWordViolations({ 'a.ts': [`${TEXT_GAP}Idle${TEXT_GAP}Idle${TEXT_GAP}`] }, [ready])).toHaveLength(1);
  });

  it('judges each piece of text alone, so an anchored pattern matches a lone label only', () => {
    const problem = { id: 'problem', never: [/^Error$/], enforcement: 'ratchet' } as const;
    expect(neverWordViolations({ 'a.ts': [`${TEXT_GAP}\n  Error \n${TEXT_GAP}`] }, [problem])).toHaveLength(1);
    expect(neverWordViolations({ 'a.ts': [`${TEXT_GAP}Error while saving${TEXT_GAP}`] }, [problem])).toEqual([]);
  });

  it('skips an entry that is still planned, and an entry with an avoid list', () => {
    const streams = { 'a.ts': [`${TEXT_GAP}Idle${TEXT_GAP}`] };
    expect(neverWordViolations(streams, [{ ...ready, enforcement: 'planned' }])).toEqual([]);
    expect(neverWordViolations(streams, [{ ...ready, avoid: ['Idle'] }])).toEqual([]);
  });

  it('reads the real word list: every entry with never words is counted, none left planned', () => {
    expect(UI_TERMS.filter(term => term.enforcement === 'planned')).toEqual([]);
    expect(UI_TERMS.find(term => term.id === 'reviewer')?.never.some(pattern => pattern.test('checker'))).toBe(true);
    expect(UI_TERMS.find(term => term.id === 'steer')?.never.some(pattern => pattern.test('Steering'))).toBe(true);
    expect(UI_TERMS.find(term => term.id === 'round')?.never.some(pattern => pattern.test('iterations'))).toBe(true);
  });

  it('puts H15 in the per-file measurement of a template', () => {
    const tree = fixtureTree('<select><option>Idle</option><option>Busy</option></select><p>Ready</p>');
    try {
      const measured = measure(analyze(tree.root, {}));
      expect(measured.rules['H15']).toEqual({ [tree.owner]: 2 });
    } finally { tree.cleanup(); }
  });

  it('does not read the id of a glossary mark as visible text', () => {
    const tree = fixtureTree('<app-term term="steer">Send now</app-term>');
    try {
      expect(analyze(tree.root, {}).violations.filter(violation => violation.code === 'H15')).toEqual([]);
    } finally { tree.cleanup(); }
  });
});
