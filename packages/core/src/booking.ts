import { addMinutes, DAY, DomainError, type Clock } from '@cva/shared';
import { isClear, withBuffer, type AvailabilityService } from './availability.js';
import type { Booking, CallContext, SlotOffer } from './model.js';
import { SlotConflictError, type TenantResolver, type UnitOfWork } from './ports.js';

const ALTERNATIVE_DAYS = 7;

export type HoldResult =
  { status: 'held'; booking: Booking } | { status: 'conflict'; alternatives: SlotOffer[] };

export class BookingService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly availability: AvailabilityService,
    private readonly clock: Clock,
  ) {}

  /** Holds an offered slot, replacing this call's previous hold only if that succeeds. */
  async hold(ctx: CallContext, slotId: string): Promise<HoldResult> {
    const found = await this.uow.withTenant(ctx.tenantId, async (repos) => {
      const offer = await repos.offers.get(ctx.callId, slotId);
      const host = offer && (await repos.hosts.get(offer.hostId));
      if (!offer || !host) throw new DomainError('not_found', 'slot not found');
      return { offer, host, existing: await repos.bookings.activeForOffer(ctx.callId, slotId) };
    });
    const { offer, host } = found;
    if (found.existing && this.isLive(found.existing))
      return { status: 'held', booking: found.existing };
    if (offer.expiresAt <= this.clock.now())
      throw new DomainError('offer_expired', 'slot offer has expired');

    const external = await this.availability.externalBusy(host, offer.during);
    if (!isClear(offer.during, external, host.bufferMin)) return this.conflict(ctx, offer);

    try {
      const booking = await this.uow.withTenant(ctx.tenantId, async (repos) => {
        // Fixed lock order: host, then call.
        await repos.hosts.lock(host.id);
        const call = await repos.calls.lock(ctx.callId);
        if (!call?.contactId) throw new DomainError('not_found', 'call has no contact');

        const now = this.clock.now();
        const existing = await repos.bookings.activeForOffer(ctx.callId, slotId);
        if (existing && this.isLive(existing)) return existing;
        if (await repos.bookings.confirmedForCall(ctx.callId)) {
          throw new DomainError('already_confirmed', 'this call already has a confirmed booking');
        }
        const blocked = withBuffer(offer.during, host.bufferMin);
        await repos.bookings.expireOverlapping(host.id, blocked, now);
        await repos.bookings.releaseHolds(ctx.callId);
        return repos.bookings.insertHold({
          callId: ctx.callId,
          contactId: call.contactId,
          offer,
          blocked,
          holdExpiresAt: addMinutes(now, this.availability.settings.discoveryHoldMin),
        });
      });
      return { status: 'held', booking };
    } catch (error) {
      if (error instanceof SlotConflictError) return this.conflict(ctx, offer);
      throw error;
    }
  }

  async release(ctx: CallContext, holdId: string): Promise<{ released: boolean }> {
    return this.uow.withTenant(ctx.tenantId, async (repos) => ({
      released: (await repos.bookings.releaseHolds(ctx.callId, holdId)) > 0,
    }));
  }

  /** Marks the calendar event as pending; a job creates it outside this transaction. */
  async confirm(ctx: CallContext, input: { holdId: string; leadId: string }): Promise<Booking> {
    return this.uow.withTenant(ctx.tenantId, async (repos) => {
      // Locked so that a concurrent intake change cannot alter the decision underneath us.
      const lead = await repos.leads.lock(ctx.callId, input.leadId);
      if (!lead) throw new DomainError('not_found', 'lead not found');

      const before = await repos.bookings.get(ctx.callId, input.holdId);
      if (!before) throw new DomainError('not_found', 'hold not found');
      if (before.status === 'confirmed' && before.leadId === lead.id) return before;
      if (lead.decision !== 'fit')
        throw new DomainError('lead_not_eligible', 'lead cannot book a call');

      const changed = await repos.bookings.confirm(
        ctx.callId,
        input.holdId,
        lead.id,
        this.clock.now(),
      );
      const after = await repos.bookings.get(ctx.callId, input.holdId);
      // A concurrent retry may have confirmed it first, which is also success.
      if (!after || after.status !== 'confirmed' || after.leadId !== lead.id) {
        throw new DomainError('hold_expired', 'hold is no longer active');
      }
      if (changed) await repos.leads.markDiscoveryBooked(lead.id);
      return after;
    });
  }

  /** Housekeeping only: holds are treated as expired by time, whether or not this has run. */
  async expireOverdue(resolver: TenantResolver): Promise<number> {
    const now = this.clock.now();
    let count = 0;
    for (const tenantId of await resolver.withOverdueHolds(now)) {
      count += await this.uow.withTenant(tenantId, (repos) => repos.bookings.expireOverdue(now));
    }
    return count;
  }

  private isLive(booking: Booking): boolean {
    return (
      booking.status === 'confirmed' ||
      (booking.status === 'held' && booking.holdExpiresAt > this.clock.now())
    );
  }

  private async conflict(ctx: CallContext, offer: SlotOffer): Promise<HoldResult> {
    const from = offer.during.start;
    const to = new Date(from.getTime() + ALTERNATIVE_DAYS * DAY);
    return {
      status: 'conflict',
      alternatives: await this.availability.findSlots(ctx, { kind: offer.kind, from, to }),
    };
  }
}
