import { beforeEach, describe, expect, it } from 'vitest';
import type { CallContext, HoldResult } from '@cva/core';
import { newId } from '@cva/shared';
import {
  asAdmin,
  FIRST_SLOT,
  INTAKE,
  minutes,
  only,
  useDatabase,
  world,
  type World,
} from './harness.js';

const h = useDatabase();
let w: World;
beforeEach(async () => {
  w = await world(h);
});

const at = (min: number) => new Date(FIRST_SLOT.getTime() + minutes(min));
const held = (r: HoldResult) => {
  if (r.status !== 'held') throw new Error('expected a hold');
  return r.booking;
};
const holdAt = async (ctx: CallContext, start: Date, hostId?: string) =>
  w.bookings.hold(ctx, (await w.offerAt(ctx, start, hostId)).id);
const active = async () =>
  (await w.rows()).filter((r) => r.status === 'held' || r.status === 'confirmed');
const code = (c: string) => expect.objectContaining({ code: c });

describe('holding a slot', () => {
  it('gives a slot to exactly one of many simultaneous callers', async () => {
    const calls = await Promise.all(Array.from({ length: 12 }, () => w.newCall()));
    const offers = await Promise.all(calls.map((c) => w.offerAt(c, FIRST_SLOT)));
    const results = await Promise.all(calls.map((c, i) => w.bookings.hold(c, offers[i]!.id)));
    expect(results.filter((r) => r.status === 'held')).toHaveLength(1);
    expect(await active()).toHaveLength(1);
    const loser = results.find((r) => r.status === 'conflict');
    expect(loser?.status === 'conflict' && loser.alternatives).toHaveLength(3);
  });

  it('lets different hosts hold the same time', async () => {
    const [a, b] = [await w.newCall(), await w.newCall()];
    held(await holdAt(a, FIRST_SLOT, w.hostIds[0]));
    held(await holdAt(b, FIRST_SLOT, w.hostIds[1]));
  });

  it.each([
    [44, 'conflict'],
    [45, 'held'],
    [-44, 'conflict'],
    [-45, 'held'],
  ])('enforces the buffer for a meeting starting %i minutes away', async (offset, expected) => {
    held(await holdAt(await w.newCall(), FIRST_SLOT));
    expect((await holdAt(await w.newCall(), at(offset))).status).toBe(expected);
  });

  it('is rejected by the database itself, not only by service code', async () => {
    const first = held(await holdAt(await w.newCall(), FIRST_SLOT));
    const other = await w.newCall();
    const offer = await w.offerAt(other, FIRST_SLOT);
    const copy = asAdmin((c) =>
      c.query(
        `INSERT INTO booking (id, "tenantId", "hostId", "contactId", "callId", "slotOfferId", kind, during, blocked, status, "holdExpiresAt", "idempotencyKey")
         SELECT $1, "tenantId", "hostId", "contactId", $2, $3, kind, during, blocked, 'held', "holdExpiresAt", $4 FROM booking WHERE id = $5`,
        [newId(), other.callId, offer.id, newId(), first.id],
      ),
    );
    await expect(copy).rejects.toMatchObject({ code: '23P01', constraint: 'booking_no_overlap' });
  });

  it('frees an expired hold without the cleanup job', async () => {
    const first = held(await holdAt(await w.newCall(), FIRST_SLOT));
    w.clock.advance(minutes(10));
    held(await holdAt(await w.newCall(), FIRST_SLOT));
    expect((await w.rows()).find((r) => r.id === first.id)?.status).toBe('expired');
  });

  it('keeps a hold until the moment it expires', async () => {
    held(await holdAt(await w.newCall(), FIRST_SLOT));
    w.clock.advance(minutes(10) - 1);
    expect((await holdAt(await w.newCall(), FIRST_SLOT)).status).toBe('conflict');
  });

  it('returns the same hold to simultaneous retries', async () => {
    const ctx = await w.newCall();
    const offer = await w.offerAt(ctx, FIRST_SLOT);
    const results = await Promise.all(
      Array.from({ length: 8 }, () => w.bookings.hold(ctx, offer.id)),
    );
    expect(new Set(results.map((r) => held(r).id)).size).toBe(1);
    expect(await w.rows()).toHaveLength(1);
  });

  it('never leaves one call with two holds, even when it races itself', async () => {
    const ctx = await w.newCall();
    await Promise.all([holdAt(ctx, FIRST_SLOT), holdAt(ctx, at(60)), holdAt(ctx, at(120))]);
    expect(await active()).toHaveLength(1);
  });

  it('refuses expired offers and offers belonging to another call', async () => {
    const [a, b] = [await w.newCall(), await w.newCall()];
    const offer = await w.offerAt(a, FIRST_SLOT);
    await expect(w.bookings.hold(b, offer.id)).rejects.toEqual(code('not_found'));
    await expect(w.bookings.hold(a, 'not-a-uuid')).rejects.toEqual(code('invalid_input'));
    w.clock.advance(minutes(60));
    await expect(w.bookings.hold(a, offer.id)).rejects.toEqual(code('offer_expired'));
  });

  it('rechecks the calendar, including buffers, and never inside a transaction', async () => {
    const ctx = await w.newCall();
    const offer = await w.offerAt(ctx, FIRST_SLOT);
    let checked = 0;
    w.calendar.onRequest = () => {
      checked++;
      expect(h.uow.inTransaction()).toBe(false);
    };
    w.calendar.busy.set(w.hostIds[0]!, [{ start: at(44), end: at(60) }]);
    expect((await w.bookings.hold(ctx, offer.id)).status).toBe('conflict');
    expect(checked).toBeGreaterThan(0);
    w.calendar.failing = true;
    await expect(w.bookings.hold(ctx, offer.id)).rejects.toEqual(code('provider_unavailable'));
  });
});

describe('changing the slot', () => {
  it('moves the hold, including to an overlapping time and back', async () => {
    const ctx = await w.newCall();
    const first = await w.offerAt(ctx, FIRST_SLOT);
    held(await w.bookings.hold(ctx, first.id));
    held(await holdAt(ctx, at(15)));
    held(await w.bookings.hold(ctx, first.id));
    expect((await active()).map((r) => r.start)).toEqual([FIRST_SLOT]);
  });

  it('keeps the old hold when the new time is taken', async () => {
    const ctx = await w.newCall();
    const mine = held(await holdAt(ctx, FIRST_SLOT));
    held(await holdAt(await w.newCall(), at(60)));
    expect((await holdAt(ctx, at(60))).status).toBe('conflict');
    expect((await w.rows()).find((r) => r.id === mine.id)?.status).toBe('held');
  });

  it('survives two calls swapping slots at the same moment', async () => {
    const [a, b] = [await w.newCall(), await w.newCall()];
    held(await holdAt(a, FIRST_SLOT));
    held(await holdAt(b, at(60)));
    await Promise.all([holdAt(a, at(60)), holdAt(b, FIRST_SLOT)]);
    const rows = await active();
    expect(new Set(rows.map((r) => r.callId)).size).toBe(2);
    expect(new Set(rows.map((r) => r.start.getTime())).size).toBe(2);
  });

  it('releases only its own hold', async () => {
    const [a, b] = [await w.newCall(), await w.newCall()];
    const hold = held(await holdAt(a, FIRST_SLOT));
    expect(await w.bookings.release(b, hold.id)).toEqual({ released: false });
    expect(await w.bookings.release(a, hold.id)).toEqual({ released: true });
    expect(await w.bookings.release(a, hold.id)).toEqual({ released: false });
    held(await holdAt(b, FIRST_SLOT));
  });
});

describe('confirming', () => {
  const ready = async () => {
    const ctx = await w.newCall();
    const hold = held(await holdAt(ctx, FIRST_SLOT));
    const lead = await w.leads.save(ctx, INTAKE);
    return { ctx, hold, lead, input: { holdId: hold.id, leadId: lead.id } };
  };

  it('confirms once under simultaneous retries and leaves the calendar pending', async () => {
    const { ctx, input } = await ready();
    const results = await Promise.all(
      Array.from({ length: 8 }, () => w.bookings.confirm(ctx, input)),
    );
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect(await w.rows()).toMatchObject([{ status: 'confirmed', calendarSyncStatus: 'pending' }]);
    expect((await w.leads.save(ctx, INTAKE)).status).toBe('discovery_booked');
  });

  it('succeeds on a late retry after the hold time has passed', async () => {
    const { ctx, input } = await ready();
    await w.bookings.confirm(ctx, input);
    w.clock.advance(minutes(60));
    expect((await w.bookings.confirm(ctx, input)).status).toBe('confirmed');
  });

  it('refuses expired and released holds', async () => {
    const { ctx, hold, input } = await ready();
    w.clock.advance(minutes(10));
    await expect(w.bookings.confirm(ctx, input)).rejects.toEqual(code('hold_expired'));
    await w.bookings.release(ctx, hold.id);
    await expect(w.bookings.confirm(ctx, input)).rejects.toEqual(code('hold_expired'));
  });

  it.each([
    { category: 'betting' },
    { budgetMinInr: 1, budgetMaxInr: 2 },
    { budgetMinInr: null, budgetMaxInr: null },
  ])('refuses a lead that does not qualify: %o', async (change) => {
    const { ctx, input } = await ready();
    await w.leads.save(ctx, { ...INTAKE, ...change });
    await expect(w.bookings.confirm(ctx, input)).rejects.toEqual(code('lead_not_eligible'));
  });

  it("refuses another call's hold or lead", async () => {
    const a = await ready();
    const other = await w.newCall();
    const otherLead = await w.leads.save(other, INTAKE);
    await expect(w.bookings.confirm(other, a.input)).rejects.toEqual(code('not_found'));
    await expect(w.bookings.confirm(other, { ...a.input, leadId: otherLead.id })).rejects.toEqual(
      code('not_found'),
    );
    await expect(w.bookings.confirm(a.ctx, { ...a.input, leadId: otherLead.id })).rejects.toEqual(
      code('not_found'),
    );
  });

  it('does not let a confirmed call hold another slot, and expiry never touches it', async () => {
    const { ctx, input } = await ready();
    await w.bookings.confirm(ctx, input);
    await expect(holdAt(ctx, at(60))).rejects.toEqual(code('already_confirmed'));
    w.clock.advance(minutes(120));
    await w.bookings.expireOverdue(only(h, w));
    expect((await holdAt(await w.newCall(), FIRST_SLOT)).status).toBe('conflict');
  });

  it('expires overdue holds across tenants, and only those', async () => {
    const other = await world(h);
    const ctx = await other.newCall();
    await other.bookings.hold(ctx, (await other.offerAt(ctx, FIRST_SLOT)).id);
    held(await holdAt(await w.newCall(), FIRST_SLOT));
    w.clock.advance(minutes(5));
    held(await holdAt(await w.newCall(), at(60)));
    w.clock.advance(minutes(5));
    await w.bookings.expireOverdue(only(h, w, other));
    expect((await w.rows()).map((r) => r.status)).toEqual(['expired', 'held']);
    expect((await other.rows()).map((r) => r.status)).toEqual(['expired']);
  });
});

describe('finding slots', () => {
  const find = async (extra = {}) => {
    const ctx = await w.newCall();
    const query = { kind: 'discovery' as const, from: FIRST_SLOT, to: at(24 * 60 * 3), ...extra };
    return { ctx, offers: await w.availability.findSlots(ctx, query) };
  };
  const starts = (o: { during: { start: Date } }[]) => o.map((x) => x.during.start);

  it('offers three free slots in working hours that can then be held', async () => {
    const { ctx, offers } = await find();
    expect(starts(offers)).toEqual([at(0), at(30), at(60)]);
    held(await w.bookings.hold(ctx, offers[0]!.id));
  });

  it('skips calendar events, confirmed bookings and other live holds', async () => {
    held(await holdAt(await w.newCall(), FIRST_SLOT));
    w.calendar.busy.set(w.hostIds[0]!, [{ start: at(60), end: at(90) }]);
    expect(starts((await find()).offers)[0]).toEqual(at(120));
  });

  it("still offers times under the caller's own hold and under expired holds", async () => {
    const ctx = await w.newCall();
    held(await holdAt(ctx, FIRST_SLOT));
    const query = { kind: 'discovery' as const, from: FIRST_SLOT, to: at(180) };
    expect(starts(await w.availability.findSlots(ctx, query))[0]).toEqual(FIRST_SLOT);
    w.clock.advance(minutes(10));
    expect(starts((await find()).offers)[0]).toEqual(FIRST_SLOT);
  });

  it('applies notice, part of day and window limits', async () => {
    const early = await find({ from: new Date(0 + w.clock.now().getTime()), to: at(0) });
    expect(starts(early.offers)[0]).toEqual(new Date(w.clock.now().getTime() + minutes(60)));
    expect((await find({ partOfDay: 'evening' })).offers).toEqual([]);
    await expect(find({ to: at(-1) })).rejects.toEqual(code('invalid_input'));
    await expect(find({ to: at(60 * 24 * 60) })).rejects.toEqual(code('invalid_input'));
  });
});
