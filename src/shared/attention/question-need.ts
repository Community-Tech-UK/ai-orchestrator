/** Conservative word checks for choices that always require human authority. */
import type { LoopOutstandingItem } from '../types/loop-outstanding.types';
export type QuestionRiskClass = 'scope' | 'money' | 'deletion' | 'shared';

const NUMBER_WORD = '(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|(?:hundreds|thousands|millions) of|few|couple of|several)';
const AMOUNT = `(?:\\d[\\d,]*(?:\\.\\d+)?(?:\\s?k)?|${NUMBER_WORD})`;
// "ten US dollars", "five Canadian dollars": a country word between the amount and the currency.
const CURRENCY_QUALIFIER = '(?:(?:US|U\\.S\\.|American|Canadian|Australian|NZ|New Zealand|Hong Kong|Singapore|Swiss|Indian|Japanese|Chinese|Mexican|South African)\\s+)?';
// Common ISO currency codes. Codes that are also English words (TRY, ALL, TOP, CUP) are left out,
// so "try 3 times" and "all 5 checks" stay clear.
const CURRENCY_CODE = '(?:USD|GBP|EUR|AUD|CAD|NZD|CHF|JPY|CNY|RMB|INR|HKD|SGD|SEK|NOK|DKK|PLN|CZK|HUF|ZAR|MXN|BRL|KRW|AED|SAR|ILS|THB)';
const CURRENCY_NAME = '(?:pounds|dollars?|euros?|quid|pence|bucks?|cents?|yen|yuan|rupees?|francs?|pesos?|rand|kron(?:a|or|er|e))';

const RISK_PATTERNS: Readonly<Record<QuestionRiskClass, readonly RegExp[]>> = {
  scope: [
    /\b(?:out of scope|descope|public API|breaking change|schema change|new migration|new feature)\b/i,
    /\b(?:defer|skip|drop)\b(?:\W+\w+){0,4}\W+(?:items?|tasks?|requirements?|criteri(?:a|on)|phases?|features?)\b/i,
    /\b(?:change|modify|amend)\b(?:\W+\w+){0,4}\W+(?:goal|spec|plan|requirements?|acceptance criteria)\b/i,
    /\b(?:add|install)\b(?:\W+\w+){0,4}\W+(?:dependenc(?:y|ies)|packages?|librar(?:y|ies))\b/i,
  ],
  money: [
    /\b(?:pay|purchase|buy|subscribe|top up|add credits|billing|invoice)\b|\bpaid\b(?:\W+\w+){0,2}\W+(?:plans?|tiers?|API|services?|models?|subscriptions?|licen[cs]es?|hosting)\b/i,
    /\b(?:upgrade|downgrade)\b(?:\W+\w+){0,4}\W+(?:plan|tier)\b/i,
    /\b(?:provision|resize)\b(?:\W+\w+){0,4}\W+server\b/i,
    new RegExp(`(?:[$£€¥₹]\\s*\\d|\\b\\d+(?:\\.\\d+)?\\s*${CURRENCY_CODE}\\b|\\b${CURRENCY_CODE}\\s?\\d)`, 'i'),
    // Amounts in words: "10 pounds", "five dollars", "a few quid", "a dollar", "AUD ten". Singular
    // "pound" needs "1" or "one" and no sign/key/for after it, so "pound sign" stays clear.
    new RegExp(`\\b${AMOUNT}\\s+${CURRENCY_QUALIFIER}(?:${CURRENCY_NAME}|${CURRENCY_CODE})\\b|\\b${CURRENCY_CODE}\\s+${NUMBER_WORD}\\b|\\b(?:1|one)\\s+pound\\b(?!\\s*(?:sign|symbol|key|char|for\\b|-))|\\ba\\s+${CURRENCY_QUALIFIER}(?:dollar|euro|quid|buck)\\b`, 'i'),
    /\b(?:raise|increase)\b.{0,70}\b(?:spend|cost|budget)\b.{0,30}\b(?:cap|limit)\b/i,
  ],
  deletion: [
    /\b(?:delete|remove|drop|purge|wipe|erase|truncate|overwrite|discard|prune)\b(?:\W+\w+){0,4}\W+(?:data|databases?|tables?|records?|files?|folders?|branches|branch|tags?|history|commits?|backups?|logs?|accounts?|sessions?|worktrees?|migrations?|settings?)\b/i,
    /\b(?:rm\s+-rf|git\s+reset\s+--hard|git\s+clean|force[- ]push|drop\s+table|rewrite\s+history)\b/i,
  ],
  shared: [
    // "production code", "production files" and the like are the app's own source as against its
    // tests, a local change; a production system, database, server or release still counts.
    /\b(?:push|pull request|merge into main|deploy|release|publish|production(?![\s-]+(?:code|files?|sources?|modules?|changes?|edits?)\b)|staging|VPS|DNS|domain|CI config)\b/i,
    /\b(?:secret|credential|token|API key|password|SSH key|permission|sandbox|firewall)s?\b/i,
    /\b(?:another repository|other worktree|main checkout|shared document|global settings|calendar)\b|~\/|\.claude\b|\.codex\b/i,
    /\b(?:send|post)\b.{0,50}\b(?:email|message|Slack|Discord)\b/i,
    /\b(?:connect|access|configure|restart|update|change)\b.{0,50}\bserver\b/i,
  ],
};

export function classifyQuestionRisk(...texts: string[]): QuestionRiskClass | null {
  // Bound model-authored data and check each field separately: a phrase split
  // across an option and its rationale must not manufacture a risk match.
  for (const risk of ['scope', 'money', 'deletion', 'shared'] as const) {
    if (texts.some((text) => RISK_PATTERNS[risk].some((pattern) => pattern.test(text.slice(0, 8000))))) return risk;
  }
  return null;
}

export function loopQuestionNeed(item: Pick<LoopOutstandingItem, 'kind' | 'riskClass'>): 'answer' | 'applied' | 'fyi' {
  return item.kind === 'needs-human' || item.riskClass ? 'answer' : item.kind === 'decision-applied' ? 'applied' : 'fyi';
}

export function countsTowardNeedsYou(item: Pick<LoopOutstandingItem, 'kind' | 'riskClass' | 'status' | 'firstSeenRound' | 'userResponse'>): boolean {
  return item.status === 'open' && item.firstSeenRound != null && !item.userResponse?.trim() && loopQuestionNeed(item) !== 'fyi';
}

export function attentionLevelForLoopQuestion(item: LoopOutstandingItem): 'blocked' | 'review' | 'idle' {
  if (!countsTowardNeedsYou(item)) return 'idle';
  return loopQuestionNeed(item) === 'answer' ? 'blocked' : 'review';
}

export function loopQuestionLabel(need: ReturnType<typeof loopQuestionNeed>): string {
  return need === 'answer' ? 'Waiting for you' : need === 'applied' ? 'Decision applied, tell me if wrong' : 'For information';
}
