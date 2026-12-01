import type { TimeRange } from '@cva/shared';

/** Comes only from a verified service token or call metadata. */
export interface CallContext {
  readonly tenantId: string;
  readonly callId: string;
}

export type BookingKind = 'discovery' | 'consult';
export type BookingStatus = 'held' | 'confirmed' | 'cancelled' | 'expired';
export type LeadDecision = 'fit' | 'low_budget' | 'blocked' | 'unknown_budget';
export type NotificationTemplate =
  'form_link' | 'confirmation' | 'rate_card' | 'reminder' | 'payment_link';
export type NotificationStatus = 'queued' | 'sending' | 'sent' | 'failed';

/** Local [from, to] wall times keyed by weekday, 0 being Sunday. */
export type WorkingHours = Readonly<
  Partial<Record<'0' | '1' | '2' | '3' | '4' | '5' | '6', [string, string][]>>
>;

export interface Host {
  id: string;
  googleCalendarId: string | null;
  workingHours: WorkingHours;
  bufferMin: number;
}
export interface CollabRule {
  minBudgetInr: number;
  blockedCategories: string[];
  allowedDeliverables: string[];
  routeToHostId: string;
  rateCardUrl: string | null;
}
export interface Contact {
  id: string;
  phoneE164: string | null;
  kind: 'brand' | 'client' | 'unknown';
  whatsappConsentAt: Date | null;
}
export interface Call {
  id: string;
  contactId: string | null;
}
export interface SlotOffer {
  id: string;
  hostId: string;
  kind: BookingKind;
  during: TimeRange;
  expiresAt: Date;
}
export interface Booking {
  id: string;
  hostId: string;
  callId: string;
  contactId: string;
  leadId: string | null;
  kind: BookingKind;
  during: TimeRange;
  status: BookingStatus;
  holdExpiresAt: Date;
}
export interface LeadIntake {
  brand: string;
  callerRole: string;
  category: string;
  deliverables: string[];
  budgetMinInr: number | null;
  budgetMaxInr: number | null;
  timeline: string;
  hasBrief: boolean;
}
export interface Lead extends LeadIntake {
  id: string;
  decision: LeadDecision;
  status: 'new' | 'discovery_booked' | 'won' | 'lost';
}
export interface Faq {
  question: string;
  answer: string;
}
export interface Notification {
  id: string;
  contactId: string;
  template: NotificationTemplate;
  payload: Record<string, string>;
  status: NotificationStatus;
  attempts: number;
}
