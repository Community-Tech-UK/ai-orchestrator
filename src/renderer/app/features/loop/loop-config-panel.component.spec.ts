import { ɵresolveComponentResources as resolveComponentResources, signal, type WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import type { InferredVerifyPayload } from '../../core/services/ipc/loop-ipc.service';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { LoopConfigPanelComponent } from './loop-config-panel.component';
import { defaultLoopContextConfig } from '../../../../shared/types/loop.types';
import { HelpDrawerService } from '../../shared/help/help-drawer.service';
import { CliUpdatePillStore } from '../../core/state/cli-update-pill.store';

const specDirectory = dirname(fileURLToPath(import.meta.url));
const template = readFileSync(resolve(specDirectory, './loop-config-panel.component.html'), 'utf8');
const styles = readFileSync(resolve(specDirectory, './loop-config-panel.component.scss'), 'utf8');

await resolveComponentResources((url) => {
  if (url.endsWith('loop-config-panel.component.html')) {
    return Promise.resolve(template);
  }
  if (url.endsWith('loop-config-panel.component.scss')) {
    return Promise.resolve(styles);
  }
  // resolveComponentResources is global: it resolves pending templateUrl/styleUrl
  // resources for *every* component left in the shared registry by other specs in
  // the same vitest worker, not just this one. Resolve unrelated component
  // resources to empty so a leaked component (e.g. output-stream.component) cannot
  // make this spec fail. Matches the tolerant pattern in checkpoint-timeline.spec.
  if (url.endsWith('.html') || url.endsWith('.scss')) {
    return Promise.resolve('');
  }
  return Promise.reject(new Error(`Unexpected resource: ${url}`));
});

describe('LoopConfigPanelComponent', () => {
  let fixture: ComponentFixture<LoopConfigPanelComponent>;
  let component: LoopConfigPanelComponent;
  const cliState = signal({ entries: [{ cli: 'copilot', currentVersion: '1.0.99' }] });

  /** `inferredVerify`/`inferLoading` are protected (template-only) state; the
   *  IPC bridge that fills them doesn't exist outside Electron. */
  function setInferredVerify(inferred: InferredVerifyPayload | null): void {
    const internals = component as unknown as {
      inferredVerify: WritableSignal<InferredVerifyPayload | null>;
      inferLoading: WritableSignal<boolean>;
    };
    internals.inferLoading.set(false);
    internals.inferredVerify.set(inferred);
  }

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [LoopConfigPanelComponent],
      providers: [{ provide: CliUpdatePillStore, useValue: { state: cliState } }],
    }).compileComponents();

    fixture = TestBed.createComponent(LoopConfigPanelComponent);
    component = fixture.componentInstance;
    (component as unknown as { workspaceCwd: () => string }).workspaceCwd = () => '/tmp/project';
    // WS6: the default prompt is an implementation goal, which now requires a
    // verification authority to submit. Give the shared baseline a verify
    // command so tests whose subject is NOT the authority gate stay focused.
    component.verifyCommand.set('npm test');
    fixture.detectChanges();
  });

  it('warns in Copilot preflight, including a selected preset, and removes the warning after an upgrade', () => {
    component.onProviderChange('copilot');
    component.applyPreset('safe-implementation');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Copilot below 1.0.100 may stall for minutes on a hung tool server.');
    cliState.set({ entries: [{ cli: 'copilot', currentVersion: '1.0.100' }] }); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('Copilot below 1.0.100');
    cliState.set({ entries: [{ cli: 'copilot', currentVersion: '1.0.99' }] });
    component.onProviderChange('claude'); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('Copilot below 1.0.100');
  });

  it('explains a required rename on its focusable checkbox and keeps the effective setting on', () => {
    component.onCompletionModeChange('gated'); component.showAdvanced.set(true); component.planFile.set('PLAN.md');
    fixture.detectChanges();
    const input = fixture.nativeElement.querySelector('#loop-cfg-require-rename') as HTMLInputElement;
    expect(input.disabled).toBe(false);
    expect(input.getAttribute('aria-disabled')).toBe('true');
    input.click(); fixture.detectChanges();
    expect(component.buildConfig()?.completion?.requireCompletedFileRename).toBe(true);
    component.planFile.set(''); fixture.detectChanges();
    expect(input.getAttribute('aria-disabled')).toBeNull();
  });

  it('shows the selected recipe description visibly and removes all native hints', () => {
    component.onCompletionModeChange('gated'); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#loop-cfg-recipe-description')?.textContent).toContain('Default software-implementation stages.');
    expect(fixture.nativeElement.querySelector('#loop-cfg-recipe')?.getAttribute('aria-describedby')).toBe('loop-cfg-recipe-description');
    expect(fixture.nativeElement.querySelector('[title]')).toBeNull();
  });

  it('sends the chosen check time limit in milliseconds and shows its timeout consequence', async () => {
    component.showAdvanced.set(true); fixture.detectChanges(); await fixture.whenStable();
    const input = fixture.nativeElement.querySelector('#loop-cfg-verify-timeout') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(fixture.nativeElement.textContent).toContain('A check that runs out of time counts as failed.');
    input.value = '15'; input.dispatchEvent(new Event('input')); fixture.detectChanges(); await fixture.whenStable();
    expect(component.buildConfig()?.completion?.verifyTimeoutMs).toBe(900_000);
  });

  it('allows twenty minutes for the full check by default', () => {
    expect(component.buildConfig()?.completion?.verifyTimeoutMs).toBe(1_200_000);
  });

  it.each([0, 61, NaN, Infinity, 1.5])('refuses an invalid check time limit %s', value => {
    component.verifyTimeoutMinutes.set(value);
    expect(component.buildConfig()).toBeNull();
    expect(component.validationError()).toBe('Check time limit must be a whole number between 1 and 60 minutes.');
  });

  it('requires completed-plan renames whenever a plan file is configured on a gated loop', () => {
    component.onCompletionModeChange('gated');
    component.planFile.set('PLAN.md');
    fixture.detectChanges();

    const config = component.buildConfig();

    expect(config?.planFile).toBe('PLAN.md');
    expect(config?.completion?.requireCompletedFileRename).toBe(true);
  });

  it('opens Loop Mode help beside the close action', () => {
    const button = fixture.nativeElement.querySelector('header app-help-link button') as HTMLButtonElement;
    expect(button.getAttribute('aria-label')).toBe('Help: Loop Mode');
    button.click();
    expect(TestBed.inject(HelpDrawerService).target()).toEqual({ topic: 'loop' });
  });

  it('does not require completed-plan renames for no-plan loops by default', () => {
    const config = component.buildConfig();

    expect(config?.planFile).toBeUndefined();
    expect(config?.completion?.requireCompletedFileRename).toBe(false);
  });

  it('defaults to verifier-backed completion', () => {
    const config = component.buildConfig();

    expect(config?.completion?.allowOperatorReviewedCompletion).toBe(false);
  });

  it('defaults to review-driven completion with 2 clean passes', () => {
    const config = component.buildConfig();

    expect(config?.completion?.mode).toBe('review-driven');
    expect(config?.completion?.requiredCleanReviewPasses).toBe(2);
    expect(config).not.toHaveProperty('reviewStyle');
  });

  it('defaults interactive loops to AIO-managed isolation and promotion', () => {
    component.showAdvanced.set(true);
    fixture.detectChanges();

    const checkbox = fixture.nativeElement.querySelector(
      '#loop-cfg-managed-isolation',
    ) as HTMLInputElement | null;
    const config = component.buildConfig();

    expect(checkbox?.checked).toBe(true);
    expect(config?.isolateLoopWorkspaces).toBe(true);
    expect(config?.autoIntegrateWorktree).toBe(true);
  });

  it('allows an explicit compatibility opt-out from managed isolation', () => {
    component.managedIsolation.set(false);

    const config = component.buildConfig();

    expect(config?.isolateLoopWorkspaces).toBe(false);
    expect(config?.autoIntegrateWorktree).toBe(false);
  });

  it('WS7: provider failover is OFF by default and emits only when enabled with providers', () => {
    expect(component.buildConfig()?.failover).toBeUndefined();

    component.failoverEnabled.set(true);
    // Enabled but no providers picked → still not emitted.
    expect(component.buildConfig()?.failover).toBeUndefined();

    component.toggleFailoverProvider('codex', true);
    component.toggleFailoverProvider('antigravity', true);
    expect(component.buildConfig()?.failover).toEqual({
      enabled: true,
      providers: ['codex', 'antigravity'],
      maxSwitches: 1,
    });

    component.toggleFailoverProvider('codex', false);
    expect(component.buildConfig()?.failover?.providers).toEqual(['antigravity']);
  });

  it('defaults ping-pong review to off and does not emit ping-pong completion config', () => {
    const checkbox = fixture.nativeElement.querySelector('.pingpong-toggle input') as HTMLInputElement | null;
    const config = component.buildConfig();

    expect(component.pingPongEnabled()).toBe(false);
    expect(checkbox?.checked).toBe(false);
    expect(config?.completion?.crossModelReview?.pingPong).toBeUndefined();
    expect(config?.completion?.crossModelReview?.enabled).toBe(false);
  });

  it('offers Antigravity, not legacy Gemini, as an explicit ping-pong reviewer', () => {
    component.pingPongEnabled.set(true);
    fixture.detectChanges();
    const options = Array.from(
      fixture.nativeElement.querySelectorAll('#loop-cfg-pp-reviewer option'),
      (option: Element) => ({
        label: (option as HTMLOptionElement).textContent?.trim(),
        value: (option as HTMLOptionElement).value,
      }),
    );

    expect(options).toContainEqual({ label: 'Antigravity', value: 'antigravity' });
    expect(options).not.toContainEqual({ label: 'Gemini', value: 'gemini' });
  });

  it('offers Grok Build and persists it as the ping-pong reviewer', () => {
    component.pingPongEnabled.set(true);
    fixture.detectChanges();
    const options = Array.from(
      fixture.nativeElement.querySelectorAll('#loop-cfg-pp-reviewer option'),
      (option: Element) => ({
        label: (option as HTMLOptionElement).textContent?.trim(),
        value: (option as HTMLOptionElement).value,
      }),
    );

    expect(options).toContainEqual({ label: 'Grok Build', value: 'grok' });
    component.pingPongEnabled.set(true);
    component.pingPongReviewerProvider.set('grok');
    expect(component.buildConfig()?.completion?.crossModelReview?.pingPong?.reviewerProvider)
      .toBe('grok');
  });

  it('emits the canonical Antigravity provider for ping-pong review', () => {
    component.pingPongEnabled.set(true);
    component.pingPongReviewerProvider.set('antigravity');

    const config = component.buildConfig();

    expect(config?.completion?.crossModelReview?.pingPong?.reviewerProvider).toBe('antigravity');
  });

  it('turns ping-pong off when the operator picks gated completion', () => {
    component.pingPongEnabled.set(true);
    component.onCompletionModeChange('gated');
    fixture.detectChanges();
    expect(component.pingPongEnabled()).toBe(false);
    expect(component.buildConfig()?.completion?.mode).toBe('gated');
  });

  it('can opt out of ping-pong review', () => {
    component.pingPongEnabled.set(false);
    fixture.detectChanges();

    const checkbox = fixture.nativeElement.querySelector('.pingpong-toggle input') as HTMLInputElement | null;
    const config = component.buildConfig();

    expect(checkbox?.checked).toBe(false);
    expect(config?.completion?.crossModelReview?.enabled).toBe(false);
  });

  it('defaults the loop provider from the current chat provider', () => {
    fixture.componentRef.setInput('defaultProvider', 'codex');
    fixture.detectChanges();

    const config = component.buildConfig();

    expect(config?.provider).toBe('codex');
  });

  it('keeps a provider picked in the select over the chat default', async () => {
    const emitted: (string | undefined)[] = [];
    component.configChange.subscribe((config) => emitted.push(config?.provider));
    fixture.componentRef.setInput('defaultProvider', 'claude');
    component.showAdvanced.set(true);
    fixture.detectChanges();
    await fixture.whenStable();

    const select = fixture.nativeElement.querySelector('#loop-cfg-provider') as HTMLSelectElement;
    select.value = 'codex';
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.provider()).toBe('codex');
    expect(component.buildConfig()?.provider).toBe('codex');
    expect(emitted.at(-1)).toBe('codex');
  });

  it('offers the available chat providers as loop provider overrides', () => {
    fixture.componentRef.setInput('availableProviders', ['antigravity', 'copilot', 'cursor']);
    component.showAdvanced.set(true);
    fixture.detectChanges();

    const options = Array.from(
      fixture.nativeElement.querySelectorAll('#loop-cfg-provider option'),
      (option: Element) => (option as HTMLOptionElement).value,
    );

    expect(options).toEqual(['antigravity', 'copilot', 'cursor']);
  });

  it('emits the chosen completion mode and clean-pass count', () => {
    component.pingPongEnabled.set(false);
    component.completionMode.set('gated');
    component.requiredCleanPasses.set(4);
    const config = component.buildConfig();

    expect(config?.completion?.mode).toBe('gated');
    expect(config?.completion?.requiredCleanReviewPasses).toBe(4);
  });

  it('defaults to no estimated spend cap (blank emits explicit null)', () => {
    const config = component.buildConfig();

    expect(component.maxDollars()).toBeNull();
    expect(component.canSubmit()).toBe(true);
    expect(config?.caps?.maxCostCents).toBeNull();
  });

  it('rejects a sub-$1 spend cap but accepts blank', () => {
    component.maxDollars.set(0.5);
    expect(component.validationError()).toContain('or blank for no cap');

    component.onMaxDollarsChange('');
    expect(component.maxDollars()).toBeNull();
    expect(component.validationError()).toBeNull();
  });

  it('Fable WS6: defaults the loop recipe to coding and emits it in the config', () => {
    component.onCompletionModeChange('gated');
    const config = component.buildConfig();

    expect(component.loopRecipe()).toBe('coding');
    expect(config?.loopRecipe).toBe('coding');
  });

  it('Fable WS6: a selected recipe is emitted in the config', () => {
    component.onCompletionModeChange('gated');
    component.recipeOptions.set([
      { name: 'coding', description: 'd', source: 'built-in' },
      { name: 'doc-work', description: 'd', source: 'built-in' },
    ]);
    component.loopRecipe.set('doc-work');

    expect(component.buildConfig()?.loopRecipe).toBe('doc-work');
  });

  it('WS6: defaults max turns per iteration to 30 and emits it', () => {
    const config = component.buildConfig();

    expect(component.maxTurns()).toBe(30);
    expect(config?.maxTurnsPerIteration).toBe(30);
  });

  it('WS6: submit is blocked with an inline reason when an implementation goal has no verification authority', () => {
    component.verifyCommand.set('');

    expect(component.canSubmit()).toBe(false);
    expect(component.validationError()).toContain('verification authority');
    expect(component.buildConfig()).toBeNull();

    // Operator-reviewed completion is a valid authority once a finite cap is set
    // (the default is no cap, and LF-3a requires one for operator-reviewed runs).
    component.maxDollars.set(500);
    component.operatorReviewedCompletion.set(true);

    expect(component.canSubmit()).toBe(true);
  });

  it('WS6: a verifier detected for the workspace is authority enough to submit', () => {
    // The reported bug: the panel showed "auto-detected: npm run verify" and
    // still refused to start. Main adopts the detected command at start, so the
    // panel must not demand the user retype it.
    component.verifyCommand.set('');
    setInferredVerify({ command: 'npm run verify', source: 'package.json script "verify"', scope: 'workspace' });

    expect(component.validationError()).toBeNull();
    expect(component.canSubmit()).toBe(true);
    expect(component.verifyHint()).toContain('will be used: npm run verify');
    // Resolution stays in the main process — the panel sends the typed field only.
    expect(component.buildConfig()?.completion?.verifyCommand).toBe('');
  });

  it('WS6: no verifier anywhere reads as an honest refusal, not a silent pass', () => {
    // L2. The hint has to say what is wrong AND what the two ways out are,
    // because the start button is about to refuse.
    component.verifyCommand.set('');
    setInferredVerify(null);

    expect(component.verifyHint()).toBe('(no verifier detected — set one or enable operator review)');
    expect(component.canSubmit()).toBe(false);
  });

  it('WS6: a descendant verifier is adopted with its workspace-relative prefix', () => {
    // L4. Unlike an ancestor, a verifier inside the workspace covers code this
    // loop is actually aimed at, so it is adopted rather than merely offered.
    component.verifyCommand.set('');
    setInferredVerify({
      command: 'npm --prefix "apps/mobile" run test',
      source: 'package.json scripts: test',
      scope: 'descendant',
    });

    expect(component.verifyHint()).toContain('will be used: npm --prefix "apps/mobile" run test');
    expect(component.canSubmit()).toBe(true);
  });

  it('WS6: a verifier that lives OUTSIDE the workspace is offered, not adopted', () => {
    // It belongs to an enclosing project this loop was not aimed at, and its
    // suite covers code outside the loop's scope. Suggest it; let the user pick.
    component.verifyCommand.set('');
    setInferredVerify({
      command: 'npm --prefix "/repo" run verify',
      source: 'package.json script "verify"',
      scope: 'ancestor',
    });

    expect(component.canSubmit()).toBe(false);
    expect(component.verifyHint()).toContain('paste it here');
  });

  it('WS6: an investigation goal may submit without a verify command', () => {
    component.prompt.set('investigate why startup is slow and report the root cause');
    component.verifyCommand.set('');

    expect(component.canSubmit()).toBe(true);
  });

  it('defaults to no token cap (iteration/wall-time caps govern)', () => {
    const config = component.buildConfig();

    expect(config?.caps?.maxTokens).toBeNull();
  });

  it('emits an explicit token cap when one is set', () => {
    component.maxTokens.set(5_000_000);
    const config = component.buildConfig();

    expect(config?.caps?.maxTokens).toBe(5_000_000);
  });

  it('rejects a token cap below the minimum', () => {
    component.maxTokens.set(5_000);

    expect(component.canSubmit()).toBe(false);
    expect(component.buildConfig()).toBeNull();
  });

  it('sets a default iteration cap', () => {
    const config = component.buildConfig();

    expect(config?.caps?.maxIterations).toBe(50);
  });

  it('defaults to a 50-hour wall-time cap', () => {
    const config = component.buildConfig();

    expect(config?.caps?.maxWallTimeMs).toBe(50 * 60 * 60 * 1000);
  });

  it('defaults each loop iteration to same-session context reuse', () => {
    const config = component.buildConfig();

    expect(config?.contextStrategy).toBe('same-session');
  });

  /**
   * The panel sends `context.compaction` unconditionally, so a literal here
   * silently overrides the shipped default for every UI-started loop. Assert
   * against the shared default rather than a number, or the two drift apart —
   * which is exactly what happened when the default moved off 0.6 and every
   * loop created from the UI kept recycling its session every few iterations.
   */
  it('defaults the context recycle threshold to the shared loop default', () => {
    const config = component.buildConfig();

    expect(config?.context?.compaction.resetAtUtilization)
      .toBe(defaultLoopContextConfig().compaction.resetAtUtilization);
  });

  it('emits an explicit estimated usage cap when provided', () => {
    component.maxDollars.set(500);

    const config = component.buildConfig();

    expect(config?.caps?.maxCostCents).toBe(50000);
  });

  it('labels Advanced with an inventory tooltip rather than a native title', () => {
    expect(template).toContain("copy('loop.advancedToggle')");
    expect(template).not.toContain('reviewStyle');
    expect(template).not.toContain('review style');
  });

  it('migrates recall chips off native title (UX21)', () => {
    expect(template).toContain("[appTooltip]=\"entry\"");
    expect(template).toContain('appTooltipVariant="overflow"');
    expect(template).toContain("copy('loop.forgetRecent')");
    expect(template).toContain("copy('loop.useDefaultPrompt')");
    expect(template).not.toContain('title="Remove from recent"');
    expect(template).not.toContain('title="Use canonical default prompt"');
    expect(template).not.toContain('[title]="entry"');
  });

  it('keeps the verify command control visible without opening advanced settings', () => {
    fixture.detectChanges();

    const verifyInput = fixture.nativeElement.querySelector('#loop-cfg-verify') as HTMLInputElement | null;
    const advanced = fixture.nativeElement.querySelector('.advanced-toggle') as HTMLButtonElement | null;

    expect(component.showAdvanced()).toBe(false);
    expect(verifyInput).not.toBeNull();
    expect(advanced).not.toBeNull();
  });

  it('uses human iteration wording when the first message becomes the loop goal', () => {
    fixture.componentRef.setInput('firstMessageHint', 'Implement the requested change');
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('First iteration — your goal');
    expect(text).toContain('then later iterations use the directive below');
    expect(text).toContain('Loop continuation directive (later iterations)');
    expect(text).not.toContain('Iteration 0');
    expect(text).not.toContain('iter 1+');
  });

  it('can opt into operator-reviewed completion for loops without a verifier', () => {
    component.maxDollars.set(500);
    component.operatorReviewedCompletion.set(true);
    fixture.detectChanges();

    const config = component.buildConfig();

    expect(config?.completion?.allowOperatorReviewedCompletion).toBe(true);
  });

  it('sends quick verify command config when provided', () => {
    component.quickVerifyCommand.set('npx tsc --noEmit');
    fixture.detectChanges();

    const config = component.buildConfig();

    expect(config?.completion?.quickVerifyCommand).toBe('npx tsc --noEmit');
    expect(config?.completion?.quickVerifyTimeoutMs).toBe(120_000);
  });

  it('emits default audit config', () => {
    const config = component.buildConfig();

    expect(config?.audit).toEqual({
      finalAuditMode: 'observe',
      preflightMode: 'record',
      planPacketMode: 'off',
      cleanlinessScan: true,
    });
  });

  it('defaults plan packets off for short low-iteration loops without a plan file', () => {
    component.prompt.set('fix the small bug');
    component.maxIterations.set(3);
    fixture.detectChanges();

    const config = component.buildConfig();

    expect(config?.audit?.planPacketMode).toBe('off');
  });

  it('preserves an explicit plan-packet override for short low-iteration loops', () => {
    component.prompt.set('fix the small bug');
    component.maxIterations.set(3);
    component.showAdvanced.set(true);
    fixture.detectChanges();

    const planPacket = fixture.nativeElement.querySelector('#loop-cfg-plan-packet') as HTMLSelectElement;
    planPacket.value = 'prompted';
    planPacket.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    const config = component.buildConfig();

    expect(config?.audit?.planPacketMode).toBe('prompted');
  });

  it('emits custom audit controls from advanced settings', () => {
    component.showAdvanced.set(true);
    fixture.detectChanges();

    const preflight = fixture.nativeElement.querySelector('#loop-cfg-preflight') as HTMLSelectElement;
    const finalAudit = fixture.nativeElement.querySelector('#loop-cfg-final-audit') as HTMLSelectElement;
    const planPacket = fixture.nativeElement.querySelector('#loop-cfg-plan-packet') as HTMLSelectElement;
    const cleanliness = fixture.nativeElement.querySelector('#loop-cfg-cleanliness-scan') as HTMLInputElement;

    preflight.value = 'block';
    preflight.dispatchEvent(new Event('change'));
    finalAudit.value = 'observe';
    finalAudit.dispatchEvent(new Event('change'));
    planPacket.value = 'off';
    planPacket.dispatchEvent(new Event('change'));
    cleanliness.checked = false;
    cleanliness.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    const config = component.buildConfig();

    expect(config?.audit).toEqual({
      finalAuditMode: 'observe',
      preflightMode: 'block',
      planPacketMode: 'off',
      cleanlinessScan: false,
    });
  });

  it('sends fresh-eyes review config only when explicitly enabled', () => {
    component.pingPongEnabled.set(false);
    expect(component.buildConfig()?.completion?.crossModelReview?.enabled).toBe(false);

    component.freshEyesReview.set(true);
    fixture.detectChanges();

    const config = component.buildConfig();

    expect(config?.completion?.crossModelReview).toEqual({
      enabled: true,
      blockingSeverities: ['critical', 'high'],
      timeoutSeconds: 90,
      reviewDepth: 'structured',
    });
  });

  it('emits semantic-progress config only when explicitly enabled', () => {
    expect(component.buildConfig()?.semanticProgress).toBeUndefined();

    component.semanticProgress.set(true);
    fixture.detectChanges();

    const config = component.buildConfig();

    expect(config?.semanticProgress).toEqual({
      enabled: true,
      cadence: 5,
      confidenceFloor: 0.6,
    });
  });

  it('emits branch-select config only when explicitly enabled', () => {
    expect(component.buildConfig()?.exploration).toBeUndefined();

    component.maxDollars.set(500);
    component.branchSelect.set(true);
    component.branchFanout.set(4);
    fixture.detectChanges();

    const config = component.buildConfig();

    expect(config?.exploration).toEqual({
      enabled: true,
      fanout: 4,
      crossModel: false,
      selector: 'verify+listwise',
    });
  });

  it('does not emit next-objective planning by default', () => {
    expect(component.buildConfig()?.nextObjectivePlanning).toBeUndefined();
  });

  it('emits next-objective planning config only when explicitly enabled', () => {
    component.nextObjectivePlanning.set(true);
    component.onNextObjectiveCadenceChange(3);
    fixture.detectChanges();

    expect(component.buildConfig()?.nextObjectivePlanning).toEqual({
      enabled: true,
      cadence: 3,
    });
  });

  it('validates next-objective planner cadence', () => {
    component.nextObjectivePlanning.set(true);
    component.onNextObjectiveCadenceChange(0);
    fixture.detectChanges();

    expect(component.validationError()).toBe('Next-objective cadence must be between 1 and 50.');
    expect(component.buildConfig()).toBeNull();
  });

  it('requires an estimated usage cap before enabling branch-select on stuck', () => {
    component.branchSelect.set(true);
    component.maxDollars.set(null);
    // Branch-select demands its own cap even though blank is the default
    // (it multiplies spend by the fanout).
    fixture.detectChanges();

    expect(component.validationError()).toBe('Branch-select on stuck requires an estimated usage cap ($). Set Estimated usage cap.');
    expect(component.buildConfig()).toBeNull();
  });

  it('updates the compaction threshold in the emitted config', () => {
    component.onCompactionThresholdPctChange(75);
    fixture.detectChanges();

    const config = component.buildConfig();

    expect(config?.context?.compaction.resetAtUtilization).toBe(0.75);
  });

  it('describes the short recycle note and mounts the recycle tooltip', () => {
    component.showAdvanced.set(true);
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('1,200 characters');
    expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('50KB');
    expect(template).toContain("copy('loop.recycleToggle')");
  });

  describe('B4 loop presets', () => {
    /** Real DOM clicks through the rendered picker, not direct applyPreset calls. */
    function presetButton(id: string): HTMLButtonElement {
      const el = fixture.nativeElement.querySelector(`[data-preset-id="${id}"]`) as HTMLButtonElement | null;
      expect(el, `expected the ${id} preset to render`).toBeTruthy();
      return el as HTMLButtonElement;
    }
    function contractText(): string {
      return (fixture.nativeElement.querySelector('.loop-presets__contract') as HTMLElement)
        ?.textContent?.trim() ?? '';
    }

    it('applies the preset’s values when its button is clicked', () => {
      presetButton('plan-only').click();
      fixture.detectChanges();

      expect(component.initialStage()).toBe('PLAN');
      expect(component.operatorReviewedCompletion()).toBe(true);
      expect(component.maxDollars()).toBe(5);
      expect(component.selectedPresetId()).toBe('plan-only');
    });

    it('switching presets replaces the previous values', () => {
      presetButton('plan-only').click();
      fixture.detectChanges();
      presetButton('review-until-clean').click();
      fixture.detectChanges();

      expect(component.operatorReviewedCompletion()).toBe(false);
      expect(component.requiredCleanPasses()).toBe(3);
      expect(component.selectedPresetId()).toBe('review-until-clean');
    });

    it('shows the preset’s own contract while nothing is overridden', () => {
      presetButton('safe-implementation').click();
      fixture.detectChanges();
      expect(contractText()).toContain('never runs a destructive command');
      expect(component.presetOverrides()).toEqual([]);
    });

    /**
     * The bug this feature shipped with the first time: overriding a field left
     * the canned prose on screen, so a run with destructive commands enabled
     * still advertised that it never runs one.
     */
    it('stops showing the canned prose once a field is overridden', () => {
      presetButton('safe-implementation').click();
      fixture.detectChanges();
      component.allowDestructive.set(true);
      fixture.detectChanges();

      expect(contractText()).not.toContain('never runs a destructive command');
      expect(contractText()).toContain('allowed to run destructive commands');
      expect(component.presetOverrides().map((o) => o.field)).toEqual(['allowDestructive']);
    });

    it('resetting puts the preset’s values back', () => {
      presetButton('safe-implementation').click();
      fixture.detectChanges();
      component.allowDestructive.set(true);
      fixture.detectChanges();

      component.resetToPreset();
      fixture.detectChanges();

      expect(component.allowDestructive()).toBe(false);
      expect(component.presetOverrides()).toEqual([]);
    });

    /**
     * The case a preset can never cover: an operator who hand-tuned everything
     * and picked no preset at all. Previously they got no summary whatsoever.
     */
    it('summarises a hand-tuned config with no preset selected', () => {
      expect(component.selectedPresetId()).toBeNull();
      expect(contractText().length).toBeGreaterThan(40);
      expect(contractText()).toContain('cannot run destructive commands');
    });

    it('the always-on summary follows the live values', () => {
      component.managedIsolation.set(false);
      fixture.detectChanges();
      expect(contractText()).toContain('no isolation');
    });
  });
});
