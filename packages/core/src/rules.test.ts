import { describe, expect, it } from 'vitest';
import { candidateSlots, isClear } from './availability.js';
import { screenCollab } from './screening.js';

const rule = {
  minBudgetInr: 50_000,
  blockedCategories: ['betting', 'crypto trading'],
  allowedDeliverables: ['Instagram Reel', 'YouTube video'],
  routeToHostId: 'h',
  rateCardUrl: null,
};
const ok = {
  category: 'skincare',
  deliverables: ['instagram reel'],
  budgetMinInr: 60_000,
  budgetMaxInr: 80_000,
};

describe('screenCollab', () => {
  it.each([
    ['fit', {}],
    ['fit', { budgetMinInr: 30_000, budgetMaxInr: 50_000 }],
    ['fit', { budgetMinInr: 50_000, budgetMaxInr: null }],
    ['low_budget', { budgetMinInr: 10_000, budgetMaxInr: 49_999 }],
    ['low_budget', { budgetMinInr: 0, budgetMaxInr: 0 }],
    ['unknown_budget', { budgetMinInr: null, budgetMaxInr: null }],
    ['blocked', { category: 'Online BETTING app' }],
    ['blocked', { category: 'crypto-trading' }],
    ['blocked', { category: 'betting', budgetMinInr: null, budgetMaxInr: null }],
    ['blocked', { deliverables: ['billboard'] }],
    ['fit', { deliverables: ['billboard', 'YouTube  video'] }],
    ['fit', { category: 'abetting tools' }],
    ['fit', { category: 'crypto news' }],
  ])('decides %s for %o', (decision, change) => {
    expect(screenCollab(rule, { ...ok, ...change }).decision).toBe(decision);
  });

  it.each([
    { budgetMinInr: -1 },
    { budgetMinInr: 1.5 },
    { budgetMinInr: Number.NaN },
    { budgetMinInr: 9, budgetMaxInr: 8 },
    { category: ' ' },
    { deliverables: [] },
  ])('rejects %o', (change) => {
    expect(() => screenCollab(rule, { ...ok, ...change })).toThrow(
      expect.objectContaining({ code: 'invalid_input' }),
    );
  });

  it('ignores blank rules and allows anything when no deliverables are listed', () => {
    const open = { ...rule, blockedCategories: [' '], allowedDeliverables: [] };
    expect(screenCollab(open, { ...ok, deliverables: ['billboard'] }).decision).toBe('fit');
  });
});

describe('candidateSlots', () => {
  const tz = 'Asia/Kolkata';
  const hours = { '3': [['10:00', '11:30']] as [string, string][] }; // Wednesday
  const window = { start: new Date('2026-12-01T00:00:00Z'), end: new Date('2026-12-08T00:00:00Z') };
  const starts = (...a: Parameters<typeof candidateSlots>) =>
    [...candidateSlots(...a)].map((s) => s.start.toISOString());

  it('stays inside local working hours', () => {
    expect(starts(hours, tz, window, 30, 30)).toEqual([
      '2026-12-02T04:30:00.000Z',
      '2026-12-02T05:00:00.000Z',
      '2026-12-02T05:30:00.000Z',
    ]);
  });

  it('respects the window and the part of day', () => {
    const from = { ...window, start: new Date('2026-12-02T04:31:00Z') };
    expect(starts(hours, tz, from, 30, 30)).toHaveLength(2);
    expect(starts(hours, tz, window, 30, 30, ['11:00', '12:00'])).toEqual([
      '2026-12-02T05:30:00.000Z',
    ]);
  });
});

describe('isClear', () => {
  const r = (a: number, b: number) => ({ start: new Date(a * 60_000), end: new Date(b * 60_000) });
  it('keeps the buffer on both sides', () => {
    expect(isClear(r(60, 90), [r(0, 45)], 15)).toBe(true);
    expect(isClear(r(60, 90), [r(0, 46)], 15)).toBe(false);
    expect(isClear(r(60, 90), [r(105, 120)], 15)).toBe(true);
    expect(isClear(r(60, 90), [r(104, 120)], 15)).toBe(false);
  });
});
