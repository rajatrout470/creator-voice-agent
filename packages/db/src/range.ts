import type { TimeRange } from '@cva/shared';
import type { ValueTransformer } from 'typeorm';

const TIMESTAMP = String.raw`"?(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?)([+-]\d{2})(?::?(\d{2}))?"?`;
const RANGE = new RegExp(`^\\[${TIMESTAMP},${TIMESTAMP}\\)$`);

/** The only place ranges are converted. Ranges are always half-open and finite. */
export function formatRange({ start, end }: TimeRange): string {
  if (!(start < end)) throw new RangeError('range must have a start before its end');
  return `[${start.toISOString()},${end.toISOString()})`;
}

export function parseRange(text: string): TimeRange {
  const m = RANGE.exec(text);
  if (!m) throw new RangeError('unsupported range format');
  const instant = (i: number) => new Date(`${m[i]}T${m[i + 1]}${m[i + 2]}:${m[i + 3] ?? '00'}`);
  const range = { start: instant(1), end: instant(5) };
  if (!(range.start < range.end)) throw new RangeError('unsupported range value');
  return range;
}

// TypeORM also passes raw SQL expressions and undefined through transformers.
export const rangeTransformer: ValueTransformer = {
  to: (value: unknown) =>
    typeof value === 'object' && value !== null && 'start' in value
      ? formatRange(value as TimeRange)
      : value,
  from: (value: unknown) => (typeof value === 'string' ? parseRange(value) : value),
};
