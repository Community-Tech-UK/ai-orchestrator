import { ɵresolveComponentResources as resolveComponentResources } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanQueueAnswerChoice, PlanQueueQuestion } from '@contracts/schemas/plan-queue';
import { PlanQueueQuestionCardComponent } from './plan-queue-question-card.component';

const specDirectory = dirname(fileURLToPath(import.meta.url));
const template = readFileSync(resolve(specDirectory, './plan-queue-question-card.component.html'), 'utf8');
const styles = readFileSync(resolve(specDirectory, './plan-queue-question-card.component.scss'), 'utf8');

await resolveComponentResources((url) => {
  if (url.endsWith('plan-queue-question-card.component.html')) return Promise.resolve(template);
  if (url.endsWith('plan-queue-question-card.component.scss')) return Promise.resolve(styles);
  if (url.endsWith('.html') || url.endsWith('.scss')) return Promise.resolve('');
  return Promise.reject(new Error(`Unexpected resource: ${url}`));
});

const question: PlanQueueQuestion = {
  question: 'Which migration path should the worker take?',
  options: [
    { id: 'a', label: 'In-place migration' },
    { id: 'b', label: 'Blue-green cutover' },
  ],
};

describe('PlanQueueQuestionCardComponent', () => {
  let fixture: ComponentFixture<PlanQueueQuestionCardComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [PlanQueueQuestionCardComponent],
    }).compileComponents();
    fixture = TestBed.createComponent(PlanQueueQuestionCardComponent);
    fixture.componentRef.setInput('question', question);
    fixture.detectChanges();
  });

  function radios(): HTMLInputElement[] {
    return Array.from(fixture.nativeElement.querySelectorAll('input[type="radio"]'));
  }

  function submitButton(): HTMLButtonElement {
    return fixture.nativeElement.querySelector('.pq-question-submit') as HTMLButtonElement;
  }

  it('keeps Submit focusable with an explanation and rejects activation until an answer is picked', () => {
    const button = submitButton();
    const emitted: PlanQueueAnswerChoice[] = []; fixture.componentInstance.submitAnswer.subscribe(value => emitted.push(value));
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(fixture.nativeElement.textContent).toContain('Pick an answer first.');
    button.click(); expect(emitted).toEqual([]);
    expect(button.tabIndex).toBe(0);
    const matches = button.matches.bind(button);
    vi.spyOn(button, 'matches').mockImplementation(selector => selector === ':focus-visible' || matches(selector));
    button.focus(); fixture.detectChanges();
    expect(document.activeElement).toBe(button);
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('Pick an answer first.');
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });

  it('renders the question text, one radio per option and a last radio for an answer in his own words', () => {
    expect(fixture.nativeElement.textContent).toContain(question.question);
    expect(radios()).toHaveLength(3);
    expect(radios()[2].parentElement?.textContent?.trim()).toBe('Write my own answer');
  });

  it('disables the submit button until an option is selected', () => {
    const emitted: PlanQueueAnswerChoice[] = [];
    fixture.componentInstance.submitAnswer.subscribe(value => emitted.push(value));
    expect(submitButton().disabled).toBe(false);
    expect(submitButton().getAttribute('aria-disabled')).toBe('true');
    submitButton().focus();
    expect(document.activeElement).toBe(submitButton());
    submitButton().click();
    expect(emitted).toEqual([]);

    radios()[0].dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(submitButton().disabled).toBe(false);
    expect(submitButton().hasAttribute('aria-disabled')).toBe(false);
    submitButton().click();
    expect(emitted).toEqual([{ optionId: 'a' }]);
  });

  it('never lets James type an option id — only radio inputs are rendered', () => {
    expect(fixture.nativeElement.querySelectorAll('input[type="text"]')).toHaveLength(0);
    expect(fixture.nativeElement.querySelector('textarea')).toBeNull();
  });

  it('sends James\'s own words, trimmed, when he picks Write my own answer and types one', () => {
    const emitted: PlanQueueAnswerChoice[] = [];
    fixture.componentInstance.submitAnswer.subscribe(value => emitted.push(value));
    radios()[2].dispatchEvent(new Event('change'));
    fixture.detectChanges();

    const box = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    expect(box).not.toBeNull();
    expect((fixture.nativeElement.querySelector(`label[for="${box.id}"]`) as HTMLLabelElement).textContent?.trim()).toBe('Your answer');
    submitButton().click();
    expect(emitted).toEqual([]);
    expect(submitButton().getAttribute('aria-disabled')).toBe('true');

    box.value = '  MiMo is retired: delete those checks  ';
    box.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(submitButton().hasAttribute('aria-disabled')).toBe(false);
    submitButton().click();
    expect(emitted).toEqual([{ ownAnswer: 'MiMo is retired: delete those checks' }]);
  });

  it('keeps blank words from being sent and hides the box again when an option is picked', () => {
    const emitted: PlanQueueAnswerChoice[] = [];
    fixture.componentInstance.submitAnswer.subscribe(value => emitted.push(value));
    radios()[2].dispatchEvent(new Event('change'));
    fixture.detectChanges();
    const box = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    box.value = '   ';
    box.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    submitButton().click();
    expect(emitted).toEqual([]);

    radios()[1].dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('textarea')).toBeNull();
    submitButton().click();
    expect(emitted).toEqual([{ optionId: 'b' }]);
  });

  it('offers no typed answer on the set-aside question, which only a choice can settle', () => {
    fixture.componentRef.setInput('question', { question: 'An earlier attempt is set aside. What should happen to it?', options: [
      { id: 'resume-set-aside', label: 'Resume the set-aside job' }, { id: 'fresh', label: 'Start a fresh attempt' },
    ] });
    fixture.detectChanges();
    expect(radios()).toHaveLength(2);
    expect(fixture.nativeElement.textContent).not.toContain('Write my own answer');
  });

  it('treats an option whose id happens to be own-answer as an ordinary option', () => {
    fixture.componentRef.setInput('question', { ...question, options: [{ id: 'own-answer', label: 'Clashing id' }, question.options[1]] });
    fixture.detectChanges();
    const emitted: PlanQueueAnswerChoice[] = [];
    fixture.componentInstance.submitAnswer.subscribe(value => emitted.push(value));
    radios()[0].dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('textarea')).toBeNull();
    submitButton().click();
    expect(emitted).toEqual([{ optionId: 'own-answer' }]);
  });

  it('emits the selected option id on submit', () => {
    const emitted: PlanQueueAnswerChoice[] = [];
    fixture.componentInstance.submitAnswer.subscribe(value => emitted.push(value));

    radios()[1].dispatchEvent(new Event('change'));
    fixture.detectChanges();
    submitButton().click();

    expect(emitted).toEqual([{ optionId: 'b' }]);
  });

  it('gives each rendered card its own radio group name', () => {
    const other = TestBed.createComponent(PlanQueueQuestionCardComponent);
    other.componentRef.setInput('question', question);
    other.detectChanges();

    const firstName = radios()[0].name;
    const secondName = (other.nativeElement.querySelector('input[type="radio"]') as HTMLInputElement).name;
    expect(firstName).not.toBe(secondName);
  });
});
