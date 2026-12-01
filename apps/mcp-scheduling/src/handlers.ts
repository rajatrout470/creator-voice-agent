import type {
  AvailabilityService,
  BookingService,
  CallbackService,
  CallContext,
  ContactService,
  FaqService,
  LeadService,
  NotificationService,
  SlotOffer,
} from '@cva/core';
import type { ToolInput, ToolName, ToolOutput } from '@cva/scheduling-intake';

export interface Services {
  contacts: ContactService;
  leads: LeadService;
  availability: AvailabilityService;
  bookings: BookingService;
  notifications: NotificationService;
  callbacks: CallbackService;
  faqs: FaqService;
}

export type Handlers = {
  [N in ToolName]: (ctx: CallContext, input: ToolInput<N>) => Promise<ToolOutput<N>>;
};

const toSlot = ({ id, during }: SlotOffer) => ({
  slotId: id,
  start: during.start.toISOString(),
  end: during.end.toISOString(),
});

/** Translation only. Every rule lives in the services. */
export function createHandlers(s: Services): Handlers {
  return {
    lookup_caller: async (ctx) => ({ caller: await s.contacts.lookupCaller(ctx) }),

    screen_collab: (ctx, input) => s.leads.screen(ctx, input),

    create_lead: async (ctx, input) => {
      const lead = await s.leads.save(ctx, input);
      return { leadId: lead.id, decision: lead.decision };
    },

    find_slots: async (ctx, { kind, dateFrom, dateTo, partOfDay }) => {
      const slots = await s.availability.findSlots(ctx, {
        kind,
        from: new Date(dateFrom),
        to: new Date(dateTo),
        ...(partOfDay ? { partOfDay } : {}),
      });
      return { slots: slots.map(toSlot) };
    },

    hold_slot: async (ctx, { slotId }) => {
      const result = await s.bookings.hold(ctx, slotId);
      if (result.status === 'conflict') {
        return { hold: null, conflict: true, nextSlots: result.alternatives.map(toSlot) };
      }
      const { id, during, holdExpiresAt } = result.booking;
      const hold = {
        holdId: id,
        start: during.start.toISOString(),
        end: during.end.toISOString(),
        expiresAt: holdExpiresAt.toISOString(),
      };
      return { hold, conflict: false, nextSlots: [] };
    },

    release_hold: (ctx, { holdId }) => s.bookings.release(ctx, holdId),

    book_discovery_call: async (ctx, input) => {
      const booking = await s.bookings.confirm(ctx, input);
      return { bookingId: booking.id, start: booking.during.start.toISOString() };
    },

    record_consent: async (ctx) => {
      await s.contacts.recordWhatsappConsent(ctx);
      return { recorded: true };
    },

    send_whatsapp: async (ctx, { template }) => {
      const result = await s.notifications.queue(ctx, template);
      return result.queued
        ? { queued: true, reason: null }
        : { queued: false, reason: result.reason };
    },

    // Live transfer needs the phone call itself, so it arrives with the voice worker.
    transfer_to_human: async (ctx, input) => {
      const { callbackId } = await s.callbacks.request(ctx, input);
      return { transferred: false, callbackId };
    },

    answer_faq: async (ctx, { query }) => ({
      entries: (await s.faqs.search(ctx, query)).map(({ question, answer }) => ({
        question,
        answer,
      })),
    }),
  };
}
