import {
  addMinutes,
  DAY,
  DomainError,
  localDate,
  nextDate,
  overlaps,
  weekday,
  zonedInstant,
  type Clock,
  type TimeRange,
} from '@cva/shared';
import type { BookingKind, CallContext, Host, SlotOffer, WorkingHours } from './model.js';
import type { CalendarPort, UnitOfWork } from './ports.js';

export type PartOfDay = 'morning' | 'afternoon' | 'evening';

export interface SchedulingSettings {
  discoveryDurationMin: number;
  discoveryHoldMin: number;
  slotStepMin: number;
  minNoticeMin: number;
  offerTtlMin: number;
  maxWindowDays: number;
  partOfDay: Record<PartOfDay, [string, string]>;
}

export const DEFAULT_SCHEDULING: SchedulingSettings = {
  discoveryDurationMin: 30,
  discoveryHoldMin: 10,
  slotStepMin: 30,
  minNoticeMin: 60,
  offerTtlMin: 15,
  maxWindowDays: 31,
  partOfDay: {
    morning: ['09:00', '12:00'],
    afternoon: ['12:00', '16:00'],
    evening: ['16:00', '20:00'],
  },
};

const MAX_OFFERS = 3;

export interface SlotQuery {
  kind: BookingKind;
  from: Date;
  to: Date;
  partOfDay?: PartOfDay;
}

/** A meeting occupies its own time plus the buffer after it. */
export const withBuffer = (range: TimeRange, bufferMin: number): TimeRange => ({
  start: range.start,
  end: addMinutes(range.end, bufferMin),
});

/** True when neither meeting intrudes on the other's buffer. */
export const isClear = (slot: TimeRange, busy: readonly TimeRange[], bufferMin: number) =>
  busy.every((other) => !overlaps(withBuffer(slot, bufferMin), withBuffer(other, bufferMin)));

/** All possible slots inside working hours, earliest first, ignoring existing meetings. */
export function* candidateSlots(
  hours: WorkingHours,
  timeZone: string,
  window: TimeRange,
  durationMin: number,
  stepMin: number,
  part?: readonly [string, string],
): Generator<TimeRange> {
  const last = localDate(window.end, timeZone);
  for (let date = localDate(window.start, timeZone); date <= last; date = nextDate(date)) {
    const periods = hours[String(weekday(date)) as keyof WorkingHours] ?? [];
    for (const [open, close] of [...periods].sort(([a], [b]) => a.localeCompare(b))) {
      const start = zonedInstant(date, open, timeZone);
      const end = zonedInstant(date, close, timeZone);
      if (!start || !end) continue;
      const partStart = part && zonedInstant(date, part[0], timeZone);
      const partEnd = part && zonedInstant(date, part[1], timeZone);
      for (let at = start; addMinutes(at, durationMin) <= end; at = addMinutes(at, stepMin)) {
        const slot = { start: at, end: addMinutes(at, durationMin) };
        if (slot.start < window.start || slot.end > window.end) continue;
        if (partStart && slot.start < partStart) continue;
        if (partEnd && slot.start >= partEnd) continue;
        yield slot;
      }
    }
  }
}

export class AvailabilityService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly calendar: CalendarPort,
    private readonly clock: Clock,
    readonly settings: SchedulingSettings = DEFAULT_SCHEDULING,
  ) {}

  /** Finds up to three free slots and stores them as offers for this call. */
  async findSlots(ctx: CallContext, query: SlotQuery): Promise<SlotOffer[]> {
    const { settings } = this;
    if (query.kind !== 'discovery')
      throw new DomainError('invalid_input', 'only discovery calls can be booked');
    const span = query.to.getTime() - query.from.getTime();
    if (!(span > 0) || span > settings.maxWindowDays * DAY) {
      throw new DomainError('invalid_input', 'date window is invalid');
    }
    const now = this.clock.now();
    const earliest = addMinutes(now, settings.minNoticeMin);
    const window = { start: query.from > earliest ? query.from : earliest, end: query.to };
    if (window.start >= window.end) return [];

    const { host, timezone } = await this.uow.withTenant(ctx.tenantId, async (repos) => {
      const rule = await repos.rules.collab();
      const host = rule && (await repos.hosts.get(rule.routeToHostId));
      if (!host)
        throw new DomainError('not_configured', 'no host is configured for discovery calls');
      return { host, timezone: await repos.tenants.timezone() };
    });

    const external = await this.externalBusy(host, window);

    return this.uow.withTenant(ctx.tenantId, async (repos) => {
      if (!(await repos.calls.get(ctx.callId)))
        throw new DomainError('not_found', 'call not found');
      const around = this.padded(window, host.bufferMin);
      const busy = [...external, ...(await repos.bookings.busy(host.id, around, now, ctx.callId))];
      const part = query.partOfDay && settings.partOfDay[query.partOfDay];
      const offers: SlotOffer[] = [];
      for (const during of candidateSlots(
        host.workingHours,
        timezone,
        window,
        settings.discoveryDurationMin,
        settings.slotStepMin,
        part,
      )) {
        if (!isClear(during, busy, host.bufferMin)) continue;
        const expiresAt = addMinutes(now, settings.offerTtlMin);
        offers.push(
          await repos.offers.create(ctx.callId, {
            hostId: host.id,
            kind: query.kind,
            during,
            expiresAt,
          }),
        );
        if (offers.length === MAX_OFFERS) break;
      }
      return offers;
    });
  }

  /** External events that could affect the window, including through buffers. */
  async externalBusy(host: Host, window: TimeRange): Promise<TimeRange[]> {
    try {
      return await this.calendar.freeBusy(host, this.padded(window, host.bufferMin));
    } catch (cause) {
      throw new DomainError('provider_unavailable', 'calendar could not be checked', { cause });
    }
  }

  private padded(window: TimeRange, bufferMin: number): TimeRange {
    return { start: addMinutes(window.start, -bufferMin), end: addMinutes(window.end, bufferMin) };
  }
}
