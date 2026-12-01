import { describe, expect, it } from 'vitest';
import { formatRange, parseRange } from './range.js';

const range = { start: new Date('2026-12-02T12:45:00Z'), end: new Date('2026-12-02T13:15:00Z') };

describe('range codec', () => {
  it('formats half-open UTC ranges', () => {
    expect(formatRange(range)).toBe('[2026-12-02T12:45:00.000Z,2026-12-02T13:15:00.000Z)');
  });

  it.each([
    '["2026-12-02 12:45:00+00","2026-12-02 13:15:00+00")',
    '["2026-12-02 18:15:00+05:30","2026-12-02 18:45:00+05:30")',
    '["2026-12-02 12:45:00.000+00","2026-12-02 13:15:00.000+00")',
  ])('parses %s', (text) => {
    expect(parseRange(text)).toEqual(range);
  });

  it.each([
    'empty',
    '(,)',
    '["2026-12-02 12:45:00+00",)',
    '("2026-12-02 12:45:00+00","2026-12-02 13:15:00+00"]',
    '',
  ])('rejects %j', (text) => expect(() => parseRange(text)).toThrow(RangeError));

  it('rejects reversed and empty ranges', () => {
    expect(() => formatRange({ start: range.end, end: range.start })).toThrow(RangeError);
    expect(() => formatRange({ start: range.start, end: range.start })).toThrow(RangeError);
    expect(() => formatRange({ start: new Date(NaN), end: range.end })).toThrow(RangeError);
  });
});
