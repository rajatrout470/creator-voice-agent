import { beforeEach, describe, expect, inject, it } from 'vitest';
import type { CallContext } from '@cva/core';
import { runtimeDataSource } from '../data-source.js';
import { TypeOrmUnitOfWork } from '../unit-of-work.js';
import {
  asAdmin,
  FIRST_SLOT,
  INTAKE,
  minutes,
  NOW,
  useDatabase,
  world,
  type World,
} from './harness.js';

// Each layer must hold on its own, even where another layer would normally catch the mistake.
const h = useDatabase();
let w: World;
let ctx: CallContext;
beforeEach(async () => {
  w = await world(h);
  ctx = await w.newCall();
});

const holdFirst = async (c: CallContext) => {
  const result = await w.bookings.hold(c, (await w.offerAt(c, FIRST_SLOT)).id);
  if (result.status !== 'held') throw new Error('expected a hold');
  return result.booking;
};
const settled = async (p: Promise<unknown>) => {
  const waiting = Symbol('waiting');
  const after = new Promise((resolve) => setTimeout(() => resolve(waiting), 300));
  return (await Promise.race([p.then(String, String), after])) !== waiting;
};

describe('row locks', () => {
  it('waits for other work on the same host before holding', async () => {
    const offer = await w.offerAt(ctx, FIRST_SLOT);
    await asAdmin(async (c) => {
      await c.query('BEGIN');
      await c.query('SELECT id FROM host WHERE id = $1 FOR NO KEY UPDATE', [offer.hostId]);
      const hold = w.bookings.hold(ctx, offer.id);
      expect(await settled(hold)).toBe(false);
      await c.query('COMMIT');
      expect((await hold).status).toBe('held');
    });
  });

  it('never confirms using a decision that is being changed', async () => {
    const hold = await holdFirst(ctx);
    const lead = await w.leads.save(ctx, INTAKE);
    await asAdmin(async (c) => {
      await c.query('BEGIN');
      await c.query("UPDATE lead SET decision = 'blocked' WHERE id = $1", [lead.id]);
      const confirm = w.bookings.confirm(ctx, { holdId: hold.id, leadId: lead.id });
      const outcome = expect(confirm).rejects.toMatchObject({ code: 'lead_not_eligible' });
      expect(await settled(confirm)).toBe(false);
      await c.query('COMMIT');
      await outcome;
    });
  });

  it('retries after a deadlock', async () => {
    const [first, second] = w.hostIds as [string, string];
    let attempts = 0;
    const lockBoth = (order: string[]) =>
      h.uow.withTenant(w.tenantId, async (r) => {
        attempts++;
        await r.hosts.lock(order[0]!);
        await new Promise((resolve) => setTimeout(resolve, 100));
        await r.hosts.lock(order[1]!);
      });
    await Promise.all([lockBoth([first, second]), lockBoth([second, first])]);
    expect(attempts).toBeGreaterThan(2);
  });
});

describe('repositories without help from services', () => {
  it('limit booking changes to the owning call', async () => {
    const other = await w.newCall();
    const hold = await holdFirst(ctx);
    const lead = await w.leads.save(ctx, INTAKE);
    await h.uow.withTenant(w.tenantId, async (r) => {
      expect(await r.bookings.get(other.callId, hold.id)).toBeNull();
      expect(await r.bookings.confirm(other.callId, hold.id, lead.id, NOW)).toBe(false);
      expect(await r.bookings.releaseHolds(other.callId, hold.id)).toBe(0);
      expect(await r.bookings.releaseHolds(other.callId)).toBe(0);
      expect(await r.leads.lock(other.callId, lead.id)).toBeNull();
    });
    expect((await w.rows()).map((r) => r.status)).toEqual(['held']);
  });

  it('limit everything to the tenant even when row-level security is bypassed', async () => {
    const b = await world(h);
    const hold = await holdFirst(ctx);
    const lead = await w.leads.save(ctx, INTAKE);
    const call = await h.uow.withTenant(w.tenantId, (r) => r.calls.get(ctx.callId));
    // An administrator connection ignores RLS, leaving only the repositories' own filters.
    const admin = await runtimeDataSource(inject('adminUrl'), 2).initialize();
    try {
      await new TypeOrmUnitOfWork(admin).withTenant(b.tenantId, async (r) => {
        const day = { start: FIRST_SLOT, end: new Date(FIRST_SLOT.getTime() + minutes(600)) };
        const later = new Date(NOW.getTime() + minutes(600));
        expect(await r.hosts.get(w.hostIds[0]!)).toBeNull();
        expect(await r.calls.get(ctx.callId)).toBeNull();
        expect(await r.contacts.get(call!.contactId!)).toBeNull();
        expect(await r.bookings.get(ctx.callId, hold.id)).toBeNull();
        expect(await r.bookings.busy(w.hostIds[0]!, day, NOW, b.tenantId)).toEqual([]);
        expect(await r.bookings.confirm(ctx.callId, hold.id, lead.id, NOW)).toBe(false);
        expect(await r.bookings.releaseHolds(ctx.callId)).toBe(0);
        expect(await r.bookings.expireOverdue(later)).toBe(0);
        expect(await r.leads.lock(ctx.callId, lead.id)).toBeNull();
        expect((await r.rules.collab())?.routeToHostId).toBe(b.hostIds[0]);
        expect(await r.faqs.active()).toHaveLength(1);
      });
    } finally {
      await admin.destroy();
    }
  });
});

describe('lookup functions', () => {
  it('can be executed only by the application, and their owner can create nothing', async () => {
    const { rows } = await asAdmin((c) =>
      c.query(
        `SELECT proname, proowner::regrole::text AS owner, prosecdef AS definer, proconfig::text AS config,
           has_function_privilege('app_runtime', p.oid, 'EXECUTE') AS app,
           EXISTS (SELECT FROM aclexplode(coalesce(proacl, acldefault('f', proowner))) WHERE grantee = 0) AS everyone
         FROM pg_proc p WHERE pronamespace = 'public'::regnamespace AND prosecdef`,
      ),
    );
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      expect(row).toMatchObject({ owner: 'app_resolver', app: true, everyone: false });
      expect(row.config).toContain('search_path=pg_catalog, pg_temp');
    }
    const privileges = await asAdmin((c) =>
      c.query(
        `SELECT r AS role, has_schema_privilege(r, 'public', 'CREATE') AS creates
         FROM unnest(ARRAY['app_runtime', 'app_resolver']) AS r`,
      ),
    );
    expect(privileges.rows.map((r) => r.creates)).toEqual([false, false]);
  });
});
