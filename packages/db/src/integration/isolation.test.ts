import { beforeEach, describe, expect, it } from 'vitest';
import { CallbackService, AuditService, FaqService } from '@cva/core';
import { newId } from '@cva/shared';
import { ENTITIES } from '../entities/index.js';
import { runtimeDataSource } from '../data-source.js';
import { TypeOrmUnitOfWork } from '../unit-of-work.js';
import {
  asAdmin,
  FIRST_SLOT,
  INTAKE,
  uniquePhone,
  useDatabase,
  world,
  type World,
} from './harness.js';
import { inject } from 'vitest';

const h = useDatabase();
let a: World;
let b: World;
beforeEach(async () => {
  a = await world(h);
  b = await world(h);
});

/** Runs SQL as app_runtime with a chosen tenant, bypassing all application code. */
async function raw(tenantId: string | null, sql: string, params: unknown[] = []) {
  const runner = h.db.createQueryRunner();
  await runner.startTransaction();
  try {
    if (tenantId !== null)
      await runner.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    const result: unknown = await runner
      .query(sql, params, true)
      .then((r) => ({ rows: r.raw, affected: r.affected }));
    await runner.commitTransaction();
    return result as { rows: Record<string, unknown>[]; affected: number };
  } catch (error) {
    await runner.rollbackTransaction();
    throw error;
  } finally {
    await runner.release();
  }
}
const tables = () => ENTITIES.map((e) => h.db.getMetadata(e).tableName);

describe('database roles', () => {
  it('runs as a restricted role that owns nothing', async () => {
    const { rows } = await raw(
      null,
      `SELECT current_user AS name, rolsuper, rolbypassrls, rolcreaterole,
        (SELECT count(*)::int FROM pg_class WHERE relowner = r.oid) AS owned
       FROM pg_roles r WHERE rolname = current_user`,
    );
    expect(rows).toEqual([
      { name: 'app_runtime', rolsuper: false, rolbypassrls: false, rolcreaterole: false, owned: 0 },
    ]);
  });

  it('forces row-level security on every table, including any added later', async () => {
    const { rows } = await asAdmin((c) =>
      c.query(
        `SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p')
         AND relname <> 'schema_migration' AND NOT (relrowsecurity AND relforcerowsecurity)`,
      ),
    );
    expect(rows).toEqual([]);
  });

  it('includes the tenant in every foreign key between tenant tables', async () => {
    const { rows } = await asAdmin((c) =>
      c.query(
        `SELECT conname FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace
         AND confrelid <> 'tenant'::regclass AND NOT EXISTS (
           SELECT FROM unnest(conkey, confkey) AS k(own, other)
           JOIN pg_attribute x ON x.attrelid = conrelid AND x.attnum = k.own AND x.attname = 'tenantId'
           JOIN pg_attribute y ON y.attrelid = confrelid AND y.attnum = k.other AND y.attname = 'tenantId')`,
      ),
    );
    expect(rows).toEqual([]);
  });

  it.each([
    'SELECT * FROM schema_migration',
    'DELETE FROM contact',
    'TRUNCATE booking',
    "UPDATE audit_event SET action = 'x'",
    'ALTER TABLE booking DISABLE ROW LEVEL SECURITY',
    'DROP POLICY booking_tenant ON booking',
    'CREATE TABLE x (id int)',
    'SET ROLE app_owner',
    'SET ROLE app_resolver',
  ])('may not run: %s', async (sql) => {
    await expect(raw(a.tenantId, sql)).rejects.toThrow(/permission denied|must be owner/);
  });

  it('gives lookups no access beyond their own columns', async () => {
    await asAdmin(async (c) => {
      await c.query('SET ROLE app_resolver');
      await expect(c.query('SELECT name FROM contact')).rejects.toThrow('permission denied');
      await expect(c.query('SELECT during FROM booking')).rejects.toThrow('permission denied');
      await expect(c.query('UPDATE booking SET status = status')).rejects.toThrow(
        'permission denied',
      );
    });
  });
});

describe('tenant isolation', () => {
  it('returns nothing from any table without a tenant', async () => {
    for (const table of tables()) {
      expect((await raw(null, `SELECT * FROM "${table}"`)).rows, table).toEqual([]);
      expect((await raw('', `SELECT * FROM "${table}"`)).rows, table).toEqual([]);
    }
  });

  it("never shows one tenant another's rows, in any table", async () => {
    for (const table of tables()) {
      const column = table === 'tenant' ? 'id' : 'tenantId';
      const { rows } = await raw(a.tenantId, `SELECT "${column}" AS t FROM "${table}"`);
      expect(
        rows.every((r) => r.t === a.tenantId),
        table,
      ).toBe(true);
    }
    expect((await raw(a.tenantId, 'SELECT * FROM host')).rows).toHaveLength(2);
  });

  it('blocks writing to, moving to, or referencing another tenant', async () => {
    const insert = `INSERT INTO contact (id, "tenantId") VALUES ($1, $2)`;
    await expect(raw(a.tenantId, insert, [newId(), b.tenantId])).rejects.toMatchObject({
      code: '42501',
    });
    await expect(
      raw(a.tenantId, 'UPDATE host SET "tenantId" = $1', [b.tenantId]),
    ).rejects.toMatchObject({
      code: '42501',
    });
    const hit = await raw(a.tenantId, 'UPDATE host SET name = $1 WHERE id = $2', [
      'x',
      b.hostIds[0],
    ]);
    expect(hit.affected).toBe(0);
    await expect(
      raw(a.tenantId, 'UPDATE collab_rule SET "routeToHostId" = $1', [b.hostIds[0]]),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it("treats another tenant's ids as not found in services", async () => {
    const callB = await b.newCall();
    const offerB = await b.offerAt(callB, FIRST_SLOT);
    const leadB = await b.leads.save(callB, INTAKE);
    const forged = { tenantId: a.tenantId, callId: callB.callId };
    const missing = expect.objectContaining({ code: 'not_found' });
    await expect(a.bookings.hold(forged, offerB.id)).rejects.toEqual(missing);
    await expect(a.leads.save(forged, INTAKE)).rejects.toEqual(missing);
    await expect(a.contacts.recordWhatsappConsent(forged)).rejects.toEqual(missing);
    await expect(
      a.bookings.confirm(await a.newCall(), { holdId: newId(), leadId: leadB.id }),
    ).rejects.toEqual(missing);
    expect(await a.notifications.queue(forged, 'form_link')).toMatchObject({ queued: false });
  });

  it('does not leak the tenant through a pooled connection', async () => {
    const db = await runtimeDataSource(inject('runtimeUrl'), 1).initialize();
    try {
      const uow = new TypeOrmUnitOfWork(db);
      const leftover = async () => {
        const [row] = (await db.query(
          `SELECT nullif(current_setting('app.tenant_id', true), '') AS t, (SELECT count(*)::int FROM host) AS n`,
        )) as unknown[];
        return row;
      };
      await uow.withTenant(a.tenantId, (r) => r.tenants.timezone());
      expect(await leftover()).toEqual({ t: null, n: 0 });
      await expect(
        uow.withTenant(a.tenantId, () => Promise.reject(new Error('boom'))),
      ).rejects.toThrow('boom');
      expect(await leftover()).toEqual({ t: null, n: 0 });
    } finally {
      await db.destroy();
    }
  });

  it('rolls back on failure', async () => {
    const phone = uniquePhone();
    await expect(
      h.uow.withTenant(a.tenantId, async (r) => {
        await r.contacts.findOrCreateByPhone(phone);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(
      (await raw(a.tenantId, 'SELECT * FROM contact WHERE "phoneE164" = $1', [phone])).rows,
    ).toEqual([]);
  });

  it.each([undefined, null, '', 'x', "' OR true --"])('rejects %j as a tenant', async (bad) => {
    await expect(h.uow.withTenant(bad as string, () => Promise.resolve())).rejects.toMatchObject({
      code: 'invalid_input',
    });
  });

  it('rejects nested units of work and undefined ids', async () => {
    await expect(
      h.uow.withTenant(a.tenantId, () => h.uow.withTenant(b.tenantId, () => Promise.resolve())),
    ).rejects.toThrow('nested');
    await expect(
      h.uow.withTenant(a.tenantId, (r) => r.hosts.get(undefined as unknown as string)),
    ).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('cannot be used after its transaction has ended', async () => {
    let escaped: { timezone(): Promise<string> } | undefined;
    await h.uow.withTenant(a.tenantId, (r) => {
      escaped = r.tenants;
      return Promise.resolve();
    });
    await expect(escaped?.timezone()).rejects.toThrow();
  });
});

describe('calls, contacts and messages', () => {
  it('finds the tenant from the dialed number', async () => {
    expect((await a.newCall()).tenantId).toBe(a.tenantId);
    expect((await b.newCall()).tenantId).toBe(b.tenantId);
    const unknown = { dialedE164: uniquePhone(), callerE164: null, livekitRoom: newId() };
    await expect(a.contacts.beginCall(unknown)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('creates one call per room and one contact per phone under simultaneous requests', async () => {
    const input = { dialedE164: a.dialed, callerE164: uniquePhone(), livekitRoom: newId() };
    const calls = await Promise.all(Array.from({ length: 6 }, () => a.contacts.beginCall(input)));
    expect(new Set(calls.map((c) => c.callId)).size).toBe(1);
    const { rows } = await raw(a.tenantId, 'SELECT id FROM contact WHERE "phoneE164" = $1', [
      input.callerE164,
    ]);
    expect(rows).toHaveLength(1);
  });

  it.each([null, 'anonymous', '12'])(
    'accepts a caller with no usable number: %j',
    async (caller) => {
      const ctx = await a.newCall(caller);
      expect(await a.contacts.lookupCaller(ctx)).toBeNull();
      expect(await a.notifications.queue(ctx, 'form_link')).toEqual({
        queued: false,
        reason: 'no_phone',
      });
    },
  );

  it('reveals no stored details about a caller', async () => {
    expect(await a.contacts.lookupCaller(await a.newCall())).toEqual({
      known: false,
      kind: 'unknown',
    });
  });

  it('messages only with consent, once, outside any transaction', async () => {
    const ctx = await a.newCall();
    expect(await a.notifications.queue(ctx, 'form_link')).toEqual({
      queued: false,
      reason: 'no_consent',
    });
    await a.contacts.recordWhatsappConsent(ctx);
    const first = await a.notifications.queue(ctx, 'form_link', { url: 'u' });
    expect(await a.notifications.queue(ctx, 'form_link', { url: 'u' })).toEqual(first);
    if (!first.queued) throw new Error('expected queued');
    a.messaging.onRequest = () => expect(h.uow.inTransaction()).toBe(false);
    const results = await Promise.all(
      Array.from({ length: 5 }, () => a.notifications.deliver(a.tenantId, first.notificationId)),
    );
    expect(results.sort()).toEqual(['sent', 'skipped', 'skipped', 'skipped', 'skipped']);
    expect(a.messaging.sent).toMatchObject([{ template: 'form_link', vars: { url: 'u' } }]);
  });

  it('stops retrying a message after five attempts', async () => {
    const ctx = await a.newCall();
    await a.contacts.recordWhatsappConsent(ctx);
    const q = await a.notifications.queue(ctx, 'form_link');
    if (!q.queued) throw new Error('expected queued');
    a.messaging.failing = true;
    const results = [];
    for (let i = 0; i < 6; i++)
      results.push(await a.notifications.deliver(a.tenantId, q.notificationId));
    expect(results).toEqual(['retry', 'retry', 'retry', 'retry', 'failed', 'skipped']);
  });

  it('saves a lead for every decision, recomputed, one per call', async () => {
    const ctx = await a.newCall();
    const first = await a.leads.save(ctx, { ...INTAKE, category: 'betting' });
    expect(first.decision).toBe('blocked');
    const second = await a.leads.save(ctx, { ...INTAKE, budgetMinInr: null, budgetMaxInr: null });
    expect(second).toMatchObject({ id: first.id, decision: 'unknown_budget' });
    const injected = {
      ...INTAKE,
      budgetMinInr: 1,
      budgetMaxInr: 1,
      decision: 'fit',
      status: 'won',
    };
    expect(await a.leads.save(ctx, injected)).toMatchObject({
      decision: 'low_budget',
      status: 'new',
    });
  });

  it('keeps one callback per call and answers FAQs from this tenant only', async () => {
    const ctx = await a.newCall();
    const callbacks = new CallbackService(h.uow);
    const first = await callbacks.request(ctx, { reason: 'price', summary: 's' });
    expect(await callbacks.request(ctx, { reason: 'price', summary: 't' })).toEqual(first);
    const faqs = new FaqService(h.uow);
    expect(await faqs.search(ctx, 'do you travel?')).toHaveLength(1);
    expect(await faqs.search(ctx, 'what are you?')).toEqual([]);
  });

  it('redacts audit input before storing it', async () => {
    const ctx = await a.newCall();
    const event = {
      actor: 'agent' as const,
      action: 'x',
      input: { note: 'call 9800000001', email: 'a@b.com' },
      result: 'ok',
    };
    await new AuditService(h.uow, a.clock).record(a.tenantId, { ...event, callId: ctx.callId });
    const { rows } = await raw(a.tenantId, 'SELECT input FROM audit_event');
    expect(rows).toEqual([{ input: { note: 'call [phone]', email: '[redacted]' } }]);
  });
});
