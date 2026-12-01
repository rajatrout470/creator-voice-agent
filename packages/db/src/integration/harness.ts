import { randomInt } from 'node:crypto';
import {
  AvailabilityService,
  BookingService,
  ContactService,
  LeadService,
  NotificationService,
  type CallContext,
  type LeadIntake,
  type SlotOffer,
  type TenantResolver,
} from '@cva/core';
import { FakeCalendar, FakeMessaging } from '@cva/integrations';
import { newId, type Clock } from '@cva/shared';
import { Client } from 'pg';
import { afterAll, beforeAll, inject } from 'vitest';
import type { DataSource } from 'typeorm';
import { runtimeDataSource } from '../data-source.js';
import { createTenant } from '../seed.js';
import { TypeOrmTenantResolver, TypeOrmUnitOfWork } from '../unit-of-work.js';

// A Tuesday, 10:00 in Kolkata. Tomorrow is Wednesday.
export const NOW = new Date('2026-12-01T04:30:00Z');
export const FIRST_SLOT = new Date('2026-12-02T04:30:00Z');
export const minutes = (n: number) => n * 60_000;

export class TestClock implements Clock {
  private at = NOW;
  now = () => this.at;
  advance(ms: number) {
    this.at = new Date(this.at.getTime() + ms);
  }
}

export interface Harness {
  db: DataSource;
  uow: TypeOrmUnitOfWork;
  resolver: TypeOrmTenantResolver;
}

/** Connects as app_runtime, so every test runs under row-level security. */
export function useDatabase(): Harness {
  const h = {} as Harness;
  beforeAll(async () => {
    h.db = await runtimeDataSource(inject('runtimeUrl'), 20).initialize();
    h.uow = new TypeOrmUnitOfWork(h.db);
    h.resolver = new TypeOrmTenantResolver(h.db);
  });
  afterAll(() => h.db.destroy());
  return h;
}

export async function asAdmin<T>(work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: inject('adminUrl') });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

// Random, because test files run in parallel processes against one database.
export const uniquePhone = () => `+9198${String(randomInt(1e11)).padStart(11, '0')}`;

export const INTAKE: LeadIntake = {
  brand: 'Test Brand',
  callerRole: 'manager',
  category: 'skincare',
  deliverables: ['instagram reel'],
  budgetMinInr: 60_000,
  budgetMaxInr: 80_000,
  timeline: 'January',
  hasBrief: false,
};

/** A fresh tenant with one host who works 10:00-13:00 every day with a 15 minute buffer. */
export async function world(h: Harness) {
  const clock = new TestClock();
  const calendar = new FakeCalendar();
  const messaging = new FakeMessaging();
  const dialed = uniquePhone();
  const day: [string, string][] = [['10:00', '13:00']];
  const { tenantId, hostIds } = await createTenant(h.db, {
    name: 'Test',
    slug: newId(),
    timezone: 'Asia/Kolkata',
    phoneE164: dialed,
    hosts: [
      { name: 'A', email: 'a@example.com', role: 'creator' as const, bufferMin: 15 },
      { name: 'B', email: 'b@example.com', role: 'manager' as const, bufferMin: 15 },
    ].map((x) => ({
      ...x,
      workingHours: { 0: day, 1: day, 2: day, 3: day, 4: day, 5: day, 6: day },
    })),
    rule: {
      minBudgetInr: 50_000,
      blockedCategories: ['betting'],
      allowedDeliverables: ['instagram reel'],
    },
    services: [],
    faqs: [{ question: 'Do you travel for shoots?', answer: 'Yes, within India.' }],
  });
  const availability = new AvailabilityService(h.uow, calendar, clock);
  const bookings = new BookingService(h.uow, availability, clock);
  const contacts = new ContactService(h.uow, h.resolver, clock);
  const leads = new LeadService(h.uow);
  const notifications = new NotificationService(h.uow, messaging, clock);

  const newCall = (callerE164: string | null = uniquePhone()) =>
    contacts.beginCall({ dialedE164: dialed, callerE164, livekitRoom: newId() });

  /** Stores an offer at an exact time, without going through availability. */
  const offerAt = (ctx: CallContext, start: Date, hostId = hostIds[0]!): Promise<SlotOffer> =>
    h.uow.withTenant(ctx.tenantId, (r) =>
      r.offers.create(ctx.callId, {
        hostId,
        kind: 'discovery',
        during: { start, end: new Date(start.getTime() + minutes(30)) },
        expiresAt: new Date(clock.now().getTime() + minutes(60)),
      }),
    );

  /** Every booking row for this tenant, whatever its status. */
  const rows = () =>
    asAdmin(async (c) => {
      const { rows } = await c.query(
        'SELECT id, "callId", "hostId", status, "calendarSyncStatus", lower(during) AS start FROM booking WHERE "tenantId" = $1 ORDER BY "createdAt", id',
        [tenantId],
      );
      return rows as {
        id: string;
        callId: string;
        hostId: string;
        status: string;
        calendarSyncStatus: string | null;
        start: Date;
      }[];
    });

  return {
    tenantId,
    hostIds,
    dialed,
    clock,
    calendar,
    messaging,
    availability,
    bookings,
    contacts,
    leads,
    notifications,
    newCall,
    offerAt,
    rows,
  };
}
export type World = Awaited<ReturnType<typeof world>>;

/**
 * The real lookup, limited to these tenants. Test files share one database, and this job spans
 * tenants, so without the limit a test with an advanced clock expires other files' holds.
 */
export function only(h: Harness, ...worlds: World[]): TenantResolver {
  const ids = new Set(worlds.map((w) => w.tenantId));
  return {
    byDialedNumber: (e164) => h.resolver.byDialedNumber(e164),
    withOverdueHolds: async (now) =>
      (await h.resolver.withOverdueHolds(now)).filter((id) => ids.has(id)),
  };
}
