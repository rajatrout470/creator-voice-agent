import type { WorkingHours } from '@cva/core';
import { newId } from '@cva/shared';
import type { DataSource } from 'typeorm';
import { CollabRule, FaqEntry, Host, PhoneNumber, Service, Tenant } from './entities/index.js';
import { workingHoursSchema } from './repositories/mappers.js';

export interface NewTenant {
  name: string;
  slug: string;
  timezone: string;
  phoneE164: string;
  /** The first host receives discovery calls. */
  hosts: {
    name: string;
    email: string;
    role: 'creator' | 'manager';
    bufferMin: number;
    workingHours: WorkingHours;
  }[];
  rule: {
    minBudgetInr: number;
    blockedCategories: string[];
    allowedDeliverables: string[];
    rateCardUrl?: string;
  };
  services: { name: string; description: string; durationMin: number; priceInr: number }[];
  faqs: { question: string; answer: string }[];
}

/** Runs as app_runtime, under row-level security like everything else. */
export async function createTenant(db: DataSource, input: NewTenant, tenantId = newId()) {
  const hosts = input.hosts.map((host) => ({
    ...host,
    id: newId(),
    tenantId,
    workingHours: workingHoursSchema.parse(host.workingHours) as WorkingHours,
  }));
  const [first] = hosts;
  if (!first) throw new Error('a tenant needs at least one host');
  const owned = <T extends object>(rows: T[]) =>
    rows.map((row) => ({ ...row, id: newId(), tenantId }));

  await db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    await tx.insert(Tenant, {
      id: tenantId,
      name: input.name,
      slug: input.slug,
      timezone: input.timezone,
    });
    await tx.insert(Host, hosts);
    await tx.insert(PhoneNumber, owned([{ e164: input.phoneE164, provider: 'fake' }]));
    await tx.insert(CollabRule, owned([{ ...input.rule, routeToHostId: first.id }]));
    if (input.services.length > 0) await tx.insert(Service, owned(input.services));
    if (input.faqs.length > 0) await tx.insert(FaqEntry, owned(input.faqs));
  });
  return { tenantId, hostIds: hosts.map((host) => host.id) };
}

// Fixed, so that seeding again is recognized as already done.
const DEMO_TENANT_ID = '01930000-0000-7000-8000-000000000001';

/** Returns false if the demo tenant already exists. */
export async function seedDemo(db: DataSource): Promise<boolean> {
  const exists = await db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.tenant_id', $1, true)", [DEMO_TENANT_ID]);
    return tx.existsBy(Tenant, { id: DEMO_TENANT_ID });
  });
  if (exists) return false;
  const weekday: [string, string][] = [
    ['10:00', '13:00'],
    ['14:00', '20:00'],
  ];
  await createTenant(
    db,
    {
      name: 'Ananya',
      slug: 'creator-ananya',
      timezone: 'Asia/Kolkata',
      phoneE164: '+910000000001',
      hosts: [
        {
          name: 'Ananya',
          email: 'ananya@example.com',
          role: 'creator',
          bufferMin: 15,
          workingHours: {
            1: weekday,
            2: weekday,
            3: weekday,
            4: weekday,
            5: weekday,
            6: [['10:00', '13:00']],
          },
        },
      ],
      rule: {
        minBudgetInr: 50_000,
        rateCardUrl: 'https://example.com/rate-card.pdf',
        blockedCategories: ['betting', 'gambling', 'alcohol', 'tobacco', 'crypto trading'],
        allowedDeliverables: [
          'instagram reel',
          'instagram story',
          'youtube video',
          'youtube short',
        ],
      },
      services: [
        {
          name: 'Content review',
          description: 'Review of your profile and content',
          durationMin: 30,
          priceInr: 2_000,
        },
        {
          name: 'Strategy session',
          description: 'Growth and brand strategy',
          durationMin: 60,
          priceInr: 5_000,
        },
      ],
      faqs: [
        { question: 'Do you travel for shoots?', answer: 'Yes, within India.' },
        {
          question: 'Which platforms do you create content for?',
          answer: 'Instagram and YouTube.',
        },
      ],
    },
    DEMO_TENANT_ID,
  );
  return true;
}
