import { describe, expect, it } from 'vitest';
import { isUuid, newId } from './ids.js';
import { localDate, nextDate, overlaps, weekday, zonedInstant } from './time.js';

describe('newId', () => {
  it('creates version 7 ids that sort by time', () => {
    const id = newId(1764576000000);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(isUuid(id)).toBe(true);
    expect(newId(1764576000001) > id).toBe(true);
    expect(isUuid("x'; drop table booking; --")).toBe(false);
  });
});

describe('time', () => {
  it('converts local wall time to an instant', () => {
    expect(zonedInstant('2026-12-02', '18:15', 'Asia/Kolkata')?.toISOString()).toBe(
      '2026-12-02T12:45:00.000Z',
    );
    expect(zonedInstant('2026-12-02', '00:00', 'Asia/Kolkata')?.toISOString()).toBe(
      '2026-12-01T18:30:00.000Z',
    );
    expect(zonedInstant('2026-07-01', '09:00', 'America/New_York')?.toISOString()).toBe(
      '2026-07-01T13:00:00.000Z',
    );
  });

  it('rejects wall times skipped by daylight saving', () => {
    expect(zonedInstant('2026-03-08', '02:30', 'America/New_York')).toBeUndefined();
  });

  it('works out local dates and weekdays', () => {
    expect(localDate(new Date('2026-12-01T18:30:00Z'), 'Asia/Kolkata')).toBe('2026-12-02');
    expect(nextDate('2026-12-31')).toBe('2027-01-01');
    expect(weekday('2026-12-02')).toBe(3);
  });

  it('treats ranges as half-open', () => {
    const r = (a: number, b: number) => ({ start: new Date(a), end: new Date(b) });
    expect(overlaps(r(0, 10), r(10, 20))).toBe(false);
    expect(overlaps(r(0, 11), r(10, 20))).toBe(true);
  });
});
