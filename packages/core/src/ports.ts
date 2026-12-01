import type { TimeRange } from '@cva/shared';
import type {
  Booking,
  Call,
  CollabRule,
  Contact,
  Faq,
  Host,
  Lead,
  LeadDecision,
  LeadIntake,
  Notification,
  NotificationTemplate,
  SlotOffer,
} from './model.js';

/** Every method is already limited to one tenant by the unit of work that created it. */
export interface TenantRepositories {
  tenants: {
    timezone(): Promise<string>;
  };
  hosts: {
    get(id: string): Promise<Host | null>;
    /** Serializes holds on one host for the rest of the transaction. */
    lock(id: string): Promise<void>;
  };
  rules: { collab(): Promise<CollabRule | null> };
  faqs: { active(): Promise<Faq[]> };
  calls: {
    get(id: string): Promise<Call | null>;
    /** Serializes work on one call for the rest of the transaction. */
    lock(id: string): Promise<Call | null>;
    /** Returns the existing call for a room if there is one. */
    start(input: {
      phoneNumberId: string;
      livekitRoom: string;
      contactId: string;
      at: Date;
    }): Promise<Call>;
  };
  contacts: {
    get(id: string): Promise<Contact | null>;
    findOrCreateByPhone(phoneE164: string): Promise<Contact>;
    createAnonymous(): Promise<Contact>;
    recordConsent(id: string, at: Date): Promise<void>;
  };
  offers: {
    create(callId: string, offer: Omit<SlotOffer, 'id'>): Promise<SlotOffer>;
    get(callId: string, id: string): Promise<SlotOffer | null>;
  };
  bookings: {
    get(callId: string, id: string): Promise<Booking | null>;
    activeForOffer(callId: string, offerId: string): Promise<Booking | null>;
    confirmedForCall(callId: string): Promise<Booking | null>;
    /** Confirmed bookings and live holds, except holds belonging to `exceptCallId`. */
    busy(hostId: string, window: TimeRange, now: Date, exceptCallId: string): Promise<TimeRange[]>;
    expireOverlapping(hostId: string, blocked: TimeRange, now: Date): Promise<void>;
    expireOverdue(now: Date): Promise<number>;
    /** Returns the number of holds released. */
    releaseHolds(callId: string, bookingId?: string): Promise<number>;
    /** Throws SlotConflictError when the database rejects an overlap. */
    insertHold(input: {
      callId: string;
      contactId: string;
      offer: SlotOffer;
      blocked: TimeRange;
      holdExpiresAt: Date;
    }): Promise<Booking>;
    /** Confirms only a live hold. Returns false if nothing changed. */
    confirm(callId: string, id: string, leadId: string, now: Date): Promise<boolean>;
  };
  leads: {
    lock(callId: string, id: string): Promise<Lead | null>;
    /** One lead per call. An existing lead keeps its status. */
    upsert(
      callId: string,
      contactId: string,
      intake: LeadIntake,
      decision: LeadDecision,
    ): Promise<Lead>;
    markDiscoveryBooked(id: string): Promise<void>;
  };
  callbacks: {
    /** One per call; repeated requests update it. */
    upsert(callId: string, contactId: string, reason: string, summary: string): Promise<string>;
  };
  notifications: {
    /** Returns the existing row when the key was already used. */
    enqueue(input: {
      contactId: string;
      template: NotificationTemplate;
      payload: Record<string, string>;
      idempotencyKey: string;
    }): Promise<Notification>;
    /** Moves queued to sending and counts the attempt. Null if it is not queued. */
    claim(id: string): Promise<Notification | null>;
    markSent(id: string, providerMessageId: string, at: Date): Promise<void>;
    markFailedAttempt(id: string, retry: boolean): Promise<void>;
  };
  audit: {
    append(event: {
      callId: string | null;
      actor: 'agent' | 'system' | 'user';
      action: string;
      input: unknown;
      result: string;
      at: Date;
    }): Promise<void>;
  };
}

/** `work` may run more than once after a deadlock, so it must only touch the database. */
export interface UnitOfWork {
  withTenant<T>(tenantId: string, work: (repos: TenantRepositories) => Promise<T>): Promise<T>;
}

/** Lookups that happen before the tenant is known. They return ids only. */
export interface TenantResolver {
  byDialedNumber(e164: string): Promise<{ tenantId: string; phoneNumberId: string } | null>;
  withOverdueHolds(now: Date): Promise<string[]>;
}

export class SlotConflictError extends Error {
  override readonly name = 'SlotConflictError';
}

export interface CalendarPort {
  freeBusy(
    host: { id: string; googleCalendarId: string | null },
    window: TimeRange,
  ): Promise<TimeRange[]>;
}

export interface MessagingPort {
  sendTemplate(
    toE164: string,
    template: NotificationTemplate,
    vars: Record<string, string>,
  ): Promise<{ messageId: string }>;
}
