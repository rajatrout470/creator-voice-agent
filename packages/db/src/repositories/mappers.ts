import type * as core from '@cva/core';
import { z } from 'zod';
import type {
  Booking,
  Call,
  Contact,
  Host,
  Lead,
  Notification,
  SlotOffer,
} from '../entities/index.js';

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const period = z
  .tuple([time, time])
  .refine(([from, to]) => from < to, 'period must end after it starts');
export const workingHoursSchema = z.partialRecord(
  z.enum(['0', '1', '2', '3', '4', '5', '6']),
  z.array(period),
);
const kind = z.enum(['discovery', 'consult']);
const payload = z.record(z.string(), z.string());

// Text columns are parsed rather than cast, so an unexpected value fails loudly.
export const toHost = ({ id, googleCalendarId, workingHours, bufferMin }: Host): core.Host => ({
  id,
  googleCalendarId,
  workingHours: workingHoursSchema.parse(workingHours) as core.WorkingHours,
  bufferMin,
});

export const toCall = ({ id, contactId }: Call): core.Call => ({ id, contactId });

export const toContact = ({ id, phoneE164, kind, whatsappConsentAt }: Contact): core.Contact => ({
  id,
  phoneE164,
  kind: z.enum(['brand', 'client', 'unknown']).parse(kind),
  whatsappConsentAt,
});

export const toOffer = (row: SlotOffer): core.SlotOffer => ({
  id: row.id,
  hostId: row.hostId,
  kind: kind.parse(row.kind),
  during: row.during,
  expiresAt: row.expiresAt,
});

export const toBooking = (row: Booking): core.Booking => ({
  id: row.id,
  hostId: row.hostId,
  callId: row.callId,
  contactId: row.contactId,
  leadId: row.leadId,
  kind: kind.parse(row.kind),
  during: row.during,
  status: z.enum(['held', 'confirmed', 'cancelled', 'expired']).parse(row.status),
  holdExpiresAt: row.holdExpiresAt,
});

export const toLead = (row: Lead): core.Lead => ({
  id: row.id,
  brand: row.brand,
  callerRole: row.callerRole,
  category: row.category,
  deliverables: row.deliverables,
  budgetMinInr: row.budgetMinInr,
  budgetMaxInr: row.budgetMaxInr,
  timeline: row.timeline,
  hasBrief: row.hasBrief,
  decision: z.enum(['fit', 'low_budget', 'blocked', 'unknown_budget']).parse(row.decision),
  status: z.enum(['new', 'discovery_booked', 'won', 'lost']).parse(row.status),
});

export const toNotification = (row: Notification): core.Notification => ({
  id: row.id,
  contactId: row.contactId,
  template: z
    .enum(['form_link', 'confirmation', 'rate_card', 'reminder', 'payment_link'])
    .parse(row.template),
  payload: payload.parse(row.payload),
  status: z.enum(['queued', 'sending', 'sent', 'failed']).parse(row.status),
  attempts: row.attempts,
});
