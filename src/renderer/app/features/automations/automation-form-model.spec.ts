/**
 * Fable WS5 Task 6 — form → persisted trigger/loop-action mapping.
 */

import { describe, expect, it } from 'vitest';
import { CLAUDE_MODELS } from '../../../../shared/types/provider.types';
import {
  checkKindPatch,
  formToPreCheck,
  preCheckTargetMissing,
  preCheckToFormFields,
  emptyForm,
  formToLoopAction,
  formToTrigger,
  patchAutomationForm,
  showsCheckModelSuggestion,
  type AutomationFormModel,
} from './automation-form-model';

describe('emptyForm', () => {
  it('pins new automations to standard Claude Opus latest', () => {
    expect(emptyForm()).toMatchObject({
      provider: 'claude',
      model: CLAUDE_MODELS.OPUS,
    });
  });
});

describe('emptyForm missed runs', () => {
  it('starts new automations on "run once when back"', () => {
    expect(emptyForm().missedRunPolicy).toBe('runOnce');
  });
});

describe('formToTrigger', () => {
  it('defaults to schedule', () => {
    expect(formToTrigger(emptyForm())).toEqual({ kind: 'schedule' });
  });

  it('maps a webhook trigger with trimmed filters and drops empty filter rows', () => {
    const model = {
      ...emptyForm(),
      triggerKind: 'webhook' as const,
      webhookRouteId: ' route-1 ',
      webhookFilters: [
        { path: ' issue.state ', operator: 'equals' as const, value: 'open' },
        { path: '', operator: 'contains' as const, value: 'ignored' },
      ],
    };
    expect(formToTrigger(model)).toEqual({
      kind: 'webhook',
      routeId: 'route-1',
      filters: [{ path: 'issue.state', operator: 'equals', value: 'open' }],
    });
  });

  it('falls back to schedule when webhook is selected without a route', () => {
    const model = { ...emptyForm(), triggerKind: 'webhook' as const, webhookRouteId: '  ' };
    expect(formToTrigger(model)).toEqual({ kind: 'schedule' });
  });
});

describe('formToLoopAction', () => {
  it('returns undefined only when the loop is off', () => {
    expect(formToLoopAction(emptyForm())).toBeUndefined();
  });

  it('keeps the loop action when the verify command is blank (auto-detected at dispatch)', () => {
    // A blank command used to make this return undefined, silently downgrading
    // the automation to a one-shot turn with the loop toggle still switched on.
    expect(formToLoopAction({ ...emptyForm(), loopEnabled: true, loopVerifyCommand: '  ' })).toEqual({
      verifyCommand: '',
      isolateWorkspace: true,
    });
  });

  it('maps verify command, isolation, and numeric caps (ignoring blanks/garbage)', () => {
    const model = {
      ...emptyForm(),
      loopEnabled: true,
      loopVerifyCommand: ' npm test ',
      loopIsolateWorkspace: false,
      loopMaxIterations: '12',
      loopMaxCostCents: 'not-a-number',
    };
    expect(formToLoopAction(model)).toEqual({
      verifyCommand: 'npm test',
      isolateWorkspace: false,
      maxIterations: 12,
    });
  });
});

describe('check jobs suggest a cheaper model (8e)', () => {
  /** What the page does when the test select changes: patch the form, keep the rest. */
  function choose(form: AutomationFormModel, kind: AutomationFormModel['preCheckKind'], modelChosenByUser = false): AutomationFormModel {
    return { ...form, ...checkKindPatch(form, kind, modelChosenByUser) };
  }

  it('a new job with a check and no chosen model preselects Sonnet and shows the note', () => {
    for (const kind of ['folder', 'page', 'command'] as const) {
      const form = choose(emptyForm(), kind);
      expect(form).toMatchObject({ provider: 'claude', model: CLAUDE_MODELS.SONNET, preCheckKind: kind });
      expect(showsCheckModelSuggestion(form)).toBe(true);
    }
  });

  it('a new job with no check keeps the Opus default and shows no note', () => {
    expect(showsCheckModelSuggestion(emptyForm())).toBe(false);
    expect(choose(emptyForm(), 'never')).toMatchObject({ provider: 'claude', model: CLAUDE_MODELS.OPUS });
  });

  it('an existing job is untouched when a check is added', () => {
    const existing: AutomationFormModel = { ...emptyForm(), id: 'automation-1' };
    const form = choose(existing, 'command');
    expect(form.model).toBe(CLAUDE_MODELS.OPUS);
    expect(form.provider).toBe('claude');
    expect(showsCheckModelSuggestion(form)).toBe(false);
  });

  it('a model the user chose is never replaced', () => {
    const form = choose(emptyForm(), 'command', true);
    expect(form.model).toBe(CLAUDE_MODELS.OPUS);
    expect(showsCheckModelSuggestion(form, true)).toBe(false);
  });

  it('a non-Claude choice is left alone', () => {
    const codex: AutomationFormModel = { ...emptyForm(), provider: 'codex', model: 'gpt-5' };
    expect(choose(codex, 'command')).toMatchObject({ provider: 'codex', model: 'gpt-5' });
  });

  it('keeps Sonnet while the test kind changes, and reverts to the automatic Opus choice when it is set back to never', () => {
    let form = choose(emptyForm(), 'folder');
    form = choose(form, 'page');
    expect(form.model).toBe(CLAUDE_MODELS.SONNET);

    form = choose(form, 'never');
    expect(form).toMatchObject({ provider: 'claude', model: CLAUDE_MODELS.OPUS, preCheckKind: 'never', preCheckTarget: '' });
    expect(showsCheckModelSuggestion(form)).toBe(false);
  });

  it('choosing a test again after never suggests Sonnet again', () => {
    let form = choose(emptyForm(), 'command');
    form = choose(form, 'never');
    expect(form.model).toBe(CLAUDE_MODELS.OPUS);
    form = choose(form, 'command');
    expect(form.model).toBe(CLAUDE_MODELS.SONNET);
  });

  it('reverts to an unset automatic model rather than forcing Opus', () => {
    let form = choose({ ...emptyForm(), provider: 'auto', model: '' }, 'command');
    expect(form).toMatchObject({ provider: 'claude', model: CLAUDE_MODELS.SONNET });
    form = choose(form, 'never');
    expect(form).toMatchObject({ provider: 'auto', model: '' });
  });

  it('does not revert a model the user chose after the suggestion', () => {
    let form = choose(emptyForm(), 'command');
    // The user opens the picker and picks Sonnet themselves; the page flags it as chosen.
    form = choose(form, 'never', true);
    expect(form.model).toBe(CLAUDE_MODELS.SONNET);
  });

  it('does not revert a Sonnet that was never suggested (already Sonnet before the check)', () => {
    const sonnet: AutomationFormModel = { ...emptyForm(), model: CLAUDE_MODELS.SONNET };
    let form = choose(sonnet, 'command');
    form = choose(form, 'never');
    expect(form.model).toBe(CLAUDE_MODELS.SONNET);
  });

  it('does not revert an existing job on clear', () => {
    const existing: AutomationFormModel = { ...emptyForm(), id: 'automation-1', model: CLAUDE_MODELS.SONNET };
    expect(choose(existing, 'never').model).toBe(CLAUDE_MODELS.SONNET);
  });

  it('keeps the check suggestion when the name or prompt is edited afterwards', () => {
    const withCheck = choose(emptyForm(), 'command');
    const edited = patchAutomationForm(withCheck, { prompt: 'Summarise the new mail' });
    expect(edited).toMatchObject({ provider: 'claude', model: CLAUDE_MODELS.SONNET });
    expect(showsCheckModelSuggestion(edited)).toBe(true);
  });

  it('still picks the default by wording while no check is set', () => {
    expect(patchAutomationForm(emptyForm(), { prompt: 'Monitor the build' })).toMatchObject({ model: CLAUDE_MODELS.SONNET, reasoningEffort: 'low' });
    expect(patchAutomationForm(emptyForm(), { prompt: 'Write the release notes' })).toMatchObject({ model: CLAUDE_MODELS.OPUS });
  });
});

describe('the test chosen on the form becomes a check', () => {
  const form = (patch: Partial<AutomationFormModel>): AutomationFormModel => ({ ...emptyForm(), ...patch });

  it('never, or nothing to look at, is no check', () => {
    expect(formToPreCheck(form({ preCheckKind: 'never', preCheckTarget: '/tmp/in' }))).toBeUndefined();
    expect(formToPreCheck(form({ preCheckKind: 'folder', preCheckTarget: '   ' }))).toBeUndefined();
  });

  it('builds the built-in forms and the shell form', () => {
    expect(formToPreCheck(form({ preCheckKind: 'folder', preCheckTarget: ' /tmp/in ', preCheckOnError: 'stop' })))
      .toEqual({ kind: 'folder', target: '/tmp/in', onError: 'stop' });
    expect(formToPreCheck(form({ preCheckKind: 'page', preCheckTarget: 'https://example.com/a' })))
      .toEqual({ kind: 'page', target: 'https://example.com/a', onError: 'run-anyway' });
    expect(formToPreCheck(form({ preCheckKind: 'command', preCheckTarget: 'ls -t | head -1' })))
      .toEqual({ command: 'ls -t | head -1', onError: 'run-anyway' });
  });

  it('a webhook job has no check, and a chosen test with nothing to look at is flagged', () => {
    expect(formToPreCheck(form({ triggerKind: 'webhook', preCheckKind: 'folder', preCheckTarget: '/tmp/in' }))).toBeUndefined();
    expect(preCheckTargetMissing(form({ preCheckKind: 'page', preCheckTarget: ' ' }))).toBe(true);
    expect(preCheckTargetMissing(form({ preCheckKind: 'page', preCheckTarget: 'https://example.com' }))).toBe(false);
    expect(preCheckTargetMissing(form({ preCheckKind: 'never' }))).toBe(false);
  });

  it('a saved check reads back into the form, for each kind', () => {
    expect(preCheckToFormFields(undefined)).toEqual({ preCheckKind: 'never', preCheckTarget: '', preCheckOnError: 'run-anyway' });
    expect(preCheckToFormFields({ command: 'ls', onError: 'stop' })).toEqual({ preCheckKind: 'command', preCheckTarget: 'ls', preCheckOnError: 'stop' });
    expect(preCheckToFormFields({ kind: 'folder', target: '/tmp/in' })).toEqual({ preCheckKind: 'folder', preCheckTarget: '/tmp/in', preCheckOnError: 'run-anyway' });
    expect(preCheckToFormFields({ kind: 'page', target: 'https://example.com' })).toEqual({ preCheckKind: 'page', preCheckTarget: 'https://example.com', preCheckOnError: 'run-anyway' });
  });

  it('changing the kind clears the text, keeping the same kind keeps it', () => {
    const current = form({ preCheckKind: 'folder', preCheckTarget: '/tmp/in' });
    expect(checkKindPatch(current, 'page')).toMatchObject({ preCheckKind: 'page', preCheckTarget: '' });
    expect(checkKindPatch(current, 'folder')).toMatchObject({ preCheckKind: 'folder', preCheckTarget: '/tmp/in' });
  });
});
