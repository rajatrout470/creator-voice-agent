import { DomainError } from '@cva/shared';
import type { CollabRule, LeadDecision, LeadIntake } from './model.js';

export type ScreeningInput = Pick<
  LeadIntake,
  'category' | 'deliverables' | 'budgetMinInr' | 'budgetMaxInr'
>;
export interface ScreeningResult {
  decision: LeadDecision;
  reason: 'ok' | 'category' | 'deliverables' | 'budget_below_minimum' | 'budget_not_given';
}

const normalize = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{Nd}]+/gu, ' ')
    .trim();

/** "online betting app" matches "betting", but "abetting" does not. */
const containsPhrase = (text: string, phrase: string) => {
  const wanted = normalize(phrase);
  return wanted !== '' && ` ${normalize(text)} `.includes(` ${wanted} `);
};

const validBudget = (value: number | null) =>
  value === null || (Number.isSafeInteger(value) && value >= 0);

export function screenCollab(rule: CollabRule, input: ScreeningInput): ScreeningResult {
  const { budgetMinInr: min, budgetMaxInr: max } = input;
  if (!validBudget(min) || !validBudget(max) || (min !== null && max !== null && min > max)) {
    throw new DomainError('invalid_input', 'budget range is invalid');
  }
  if (!normalize(input.category) || !input.deliverables.some((d) => normalize(d))) {
    throw new DomainError('invalid_input', 'category and deliverables are required');
  }

  if (rule.blockedCategories.some((blocked) => containsPhrase(input.category, blocked))) {
    return { decision: 'blocked', reason: 'category' };
  }
  const allowed = new Set(rule.allowedDeliverables.map(normalize));
  if (allowed.size > 0 && !input.deliverables.some((d) => allowed.has(normalize(d)))) {
    return { decision: 'blocked', reason: 'deliverables' };
  }
  // The most the brand said it would pay decides whether a call is worthwhile.
  const ceiling = max ?? min;
  if (ceiling === null) return { decision: 'unknown_budget', reason: 'budget_not_given' };
  if (ceiling < rule.minBudgetInr)
    return { decision: 'low_budget', reason: 'budget_below_minimum' };
  return { decision: 'fit', reason: 'ok' };
}
