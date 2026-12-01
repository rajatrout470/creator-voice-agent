import { SlotConflictError, type TenantRepositories } from '@cva/core';
import { DomainError, isUuid, newId } from '@cva/shared';
import {
  QueryFailedError,
  type EntityManager,
  type ObjectLiteral,
  type EntityTarget,
} from 'typeorm';
import {
  AuditEvent,
  Booking,
  Call,
  CallbackRequest,
  CollabRule,
  Contact,
  FaqEntry,
  Host,
  Lead,
  Notification,
  SlotOffer,
  Tenant,
} from '../entities/index.js';
import {
  toBooking,
  toCall,
  toContact,
  toHost,
  toLead,
  toNotification,
  toOffer,
} from './mappers.js';

/** Guards every id that reaches a query, so a missing value can never widen a filter. */
function id(value: string): string {
  if (!isUuid(value)) throw new DomainError('invalid_input', 'id is invalid');
  return value;
}

const isOverlap = (error: unknown) => {
  if (!(error instanceof QueryFailedError)) return false;
  const { code, constraint } = error.driverError as { code?: string; constraint?: string };
  return code === '23P01' && constraint === 'booking_no_overlap';
};

/** Filters by tenant explicitly. Row-level security enforces the same rule underneath. */
export function tenantRepositories(db: EntityManager, tenantId: string): TenantRepositories {
  const select = <T extends ObjectLiteral>(entity: EntityTarget<T>) =>
    db.createQueryBuilder(entity, 'e').where('e.tenantId = :tenantId', { tenantId });
  const update = <T extends ObjectLiteral>(entity: EntityTarget<T>, set: object) =>
    db.createQueryBuilder().update(entity).set(set).where('"tenantId" = :tenantId', { tenantId });
  const insert = <T extends ObjectLiteral>(entity: EntityTarget<T>, values: object) =>
    db
      .createQueryBuilder()
      .insert()
      .into(entity)
      .values({ id: newId(), tenantId, ...values } as never)
      .updateEntity(false);
  const one = <T extends ObjectLiteral>(entity: EntityTarget<T>, rowId: string) =>
    select(entity).andWhere('e.id = :id', { id: id(rowId) });

  const bookingById = async (callId: string, bookingId: string) =>
    one(Booking, bookingId)
      .andWhere('e.callId = :callId', { callId: id(callId) })
      .getOneOrFail();
  const leadByCall = (callId: string) =>
    select(Lead).andWhere('e.callId = :callId', { callId: id(callId) });

  return {
    tenants: {
      async timezone() {
        const tenant = await db
          .createQueryBuilder(Tenant, 'e')
          .where('e.id = :tenantId', { tenantId })
          .getOneOrFail();
        return tenant.timezone;
      },
    },

    hosts: {
      async get(hostId) {
        const row = await one(Host, hostId).getOne();
        return row && toHost(row);
      },
      async lock(hostId) {
        await one(Host, hostId).setLock('for_no_key_update').getOneOrFail();
      },
    },

    rules: {
      collab: () => select(CollabRule).getOne(),
    },

    faqs: {
      active: () => select(FaqEntry).andWhere('e.active').orderBy('e.createdAt').getMany(),
    },

    calls: {
      async get(callId) {
        const row = await one(Call, callId).getOne();
        return row && toCall(row);
      },
      async lock(callId) {
        const row = await one(Call, callId).setLock('for_no_key_update').getOne();
        return row && toCall(row);
      },
      async start({ phoneNumberId, livekitRoom, contactId, at }) {
        await insert(Call, {
          phoneNumberId: id(phoneNumberId),
          livekitRoom,
          contactId: id(contactId),
          startedAt: at,
        })
          .orIgnore()
          .execute();
        return toCall(
          await select(Call)
            .andWhere('e.livekitRoom = :livekitRoom', { livekitRoom })
            .getOneOrFail(),
        );
      },
    },

    contacts: {
      async get(contactId) {
        const row = await one(Contact, contactId).getOne();
        return row && toContact(row);
      },
      async findOrCreateByPhone(phoneE164) {
        await insert(Contact, { phoneE164 }).orIgnore().execute();
        return toContact(
          await select(Contact).andWhere('e.phoneE164 = :phoneE164', { phoneE164 }).getOneOrFail(),
        );
      },
      async createAnonymous() {
        const contactId = newId();
        await insert(Contact, { id: contactId }).execute();
        return toContact(await one(Contact, contactId).getOneOrFail());
      },
      async recordConsent(contactId, at) {
        await update(Contact, { whatsappConsentAt: at })
          .andWhere('id = :id', { id: id(contactId) })
          .execute();
      },
    },

    offers: {
      async create(callId, offer) {
        const offerId = newId();
        const { hostId, kind, during, expiresAt } = offer;
        await insert(SlotOffer, {
          id: offerId,
          callId: id(callId),
          hostId: id(hostId),
          kind,
          during,
          expiresAt,
        }).execute();
        return { id: offerId, hostId, kind, during, expiresAt };
      },
      async get(callId, offerId) {
        const row = await one(SlotOffer, offerId)
          .andWhere('e.callId = :callId', { callId: id(callId) })
          .getOne();
        return row && toOffer(row);
      },
    },

    bookings: {
      async get(callId, bookingId) {
        const row = await one(Booking, bookingId)
          .andWhere('e.callId = :callId', { callId: id(callId) })
          .getOne();
        return row && toBooking(row);
      },
      async activeForOffer(callId, offerId) {
        const row = await select(Booking)
          .andWhere('e.callId = :callId AND e.slotOfferId = :offerId', {
            callId: id(callId),
            offerId: id(offerId),
          })
          .andWhere("e.status IN ('held', 'confirmed')")
          .getOne();
        return row && toBooking(row);
      },
      async confirmedForCall(callId) {
        const row = await select(Booking)
          .andWhere("e.callId = :callId AND e.status = 'confirmed'", { callId: id(callId) })
          .getOne();
        return row && toBooking(row);
      },
      async busy(hostId, window, now, exceptCallId) {
        const rows = await select(Booking)
          .andWhere('e.hostId = :hostId', { hostId: id(hostId) })
          .andWhere("e.blocked && tstzrange(:start, :end, '[)')", window)
          .andWhere(
            "(e.status = 'confirmed' OR (e.status = 'held' AND e.holdExpiresAt > :now AND e.callId <> :exceptCallId))",
            { now, exceptCallId: id(exceptCallId) },
          )
          .getMany();
        return rows.map((row) => row.during);
      },
      async expireOverlapping(hostId, blocked, now) {
        await update(Booking, { status: 'expired' })
          .andWhere('"hostId" = :hostId', { hostId: id(hostId) })
          .andWhere(`status = 'held' AND "holdExpiresAt" <= :now`, { now })
          .andWhere(`blocked && tstzrange(:start, :end, '[)')`, blocked)
          .execute();
      },
      async expireOverdue(now) {
        const result = await update(Booking, { status: 'expired' })
          .andWhere(`status = 'held' AND "holdExpiresAt" <= :now`, { now })
          .execute();
        return result.affected ?? 0;
      },
      async releaseHolds(callId, bookingId) {
        const query = update(Booking, { status: 'cancelled' }).andWhere(
          `status = 'held' AND "callId" = :callId`,
          {
            callId: id(callId),
          },
        );
        if (bookingId !== undefined)
          query.andWhere('id = :bookingId', { bookingId: id(bookingId) });
        return (await query.execute()).affected ?? 0;
      },
      async insertHold({ callId, contactId, offer, blocked, holdExpiresAt }) {
        const bookingId = newId();
        try {
          await insert(Booking, {
            id: bookingId,
            callId: id(callId),
            contactId: id(contactId),
            hostId: id(offer.hostId),
            slotOfferId: id(offer.id),
            kind: offer.kind,
            during: offer.during,
            blocked,
            status: 'held',
            holdExpiresAt,
            idempotencyKey: `hold:${callId}:${offer.id}`,
          }).execute();
        } catch (error) {
          if (isOverlap(error)) throw new SlotConflictError('slot is taken', { cause: error });
          throw error;
        }
        return toBooking(await bookingById(callId, bookingId));
      },
      async confirm(callId, bookingId, leadId, now) {
        const result = await update(Booking, {
          status: 'confirmed',
          leadId: id(leadId),
          calendarSyncStatus: 'pending',
        })
          .andWhere('id = :id AND "callId" = :callId', { id: id(bookingId), callId: id(callId) })
          .andWhere(`status = 'held' AND "holdExpiresAt" > :now`, { now })
          .execute();
        return result.affected === 1;
      },
    },

    leads: {
      async lock(callId, leadId) {
        const row = await leadByCall(callId)
          .andWhere('e.id = :id', { id: id(leadId) })
          .setLock('for_no_key_update')
          .getOne();
        return row && toLead(row);
      },
      async upsert(callId, contactId, intake, decision) {
        // Named fields only, so extra properties can never reach the row.
        const {
          brand,
          callerRole,
          category,
          deliverables,
          budgetMinInr,
          budgetMaxInr,
          timeline,
          hasBrief,
        } = intake;
        const fields = {
          brand,
          callerRole,
          category,
          deliverables,
          budgetMinInr,
          budgetMaxInr,
          timeline,
          hasBrief,
          decision,
        };
        await insert(Lead, { callId: id(callId), contactId: id(contactId), ...fields })
          .orUpdate(Object.keys(fields), ['tenantId', 'callId'])
          .execute();
        return toLead(await leadByCall(callId).getOneOrFail());
      },
      async markDiscoveryBooked(leadId) {
        await update(Lead, { status: 'discovery_booked' })
          .andWhere("id = :id AND status = 'new'", { id: id(leadId) })
          .execute();
      },
    },

    callbacks: {
      async upsert(callId, contactId, reason, summary) {
        await insert(CallbackRequest, {
          callId: id(callId),
          contactId: id(contactId),
          reason,
          summary,
        })
          .orUpdate(['reason', 'summary'], ['tenantId', 'callId'])
          .execute();
        const row = await select(CallbackRequest)
          .andWhere('e.callId = :callId', { callId })
          .getOneOrFail();
        return row.id;
      },
    },

    notifications: {
      async enqueue({ contactId, template, payload, idempotencyKey }) {
        await insert(Notification, { contactId: id(contactId), template, payload, idempotencyKey })
          .orIgnore()
          .execute();
        return toNotification(
          await select(Notification)
            .andWhere('e.idempotencyKey = :idempotencyKey', { idempotencyKey })
            .getOneOrFail(),
        );
      },
      async claim(notificationId) {
        const result = await update(Notification, {
          status: 'sending',
          attempts: () => 'attempts + 1',
        })
          .andWhere("id = :id AND status = 'queued'", { id: id(notificationId) })
          .execute();
        return result.affected === 1
          ? toNotification(await one(Notification, notificationId).getOneOrFail())
          : null;
      },
      async markSent(notificationId, providerMessageId, at) {
        await update(Notification, { status: 'sent', providerMessageId, sentAt: at })
          .andWhere("id = :id AND status = 'sending'", { id: id(notificationId) })
          .execute();
      },
      async markFailedAttempt(notificationId, retry) {
        await update(Notification, { status: retry ? 'queued' : 'failed' })
          .andWhere("id = :id AND status = 'sending'", { id: id(notificationId) })
          .execute();
      },
    },

    audit: {
      async append({ callId, actor, action, input, result, at }) {
        await insert(AuditEvent, {
          callId: callId === null ? null : id(callId),
          actor,
          action,
          input,
          result,
          at,
        }).execute();
      },
    },
  };
}
