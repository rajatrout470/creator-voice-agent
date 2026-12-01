import type { MigrationInterface, QueryRunner } from 'typeorm';

const TENANT_TABLES = [
  'host',
  'agent_config',
  'phone_number',
  'faq_entry',
  'service',
  'collab_rule',
  'contact',
  'call',
  'slot_offer',
  'lead',
  'booking',
  'callback_request',
  'payment',
  'notification',
  'form_token',
  'audit_event',
];

// Unset or blank yields NULL, which matches no row.
const CURRENT_TENANT = `nullif(current_setting('app.tenant_id', true), '')::uuid`;

// Lookups that run before a tenant is known. They return ids only.
const RESOLVERS = [
  {
    signature: 'resolve_phone_number(text)',
    sql: `CREATE FUNCTION resolve_phone_number(dialed text)
      RETURNS TABLE ("tenantId" uuid, "phoneNumberId" uuid)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
        SELECT p."tenantId", p."id" FROM public.phone_number p WHERE p."e164" = dialed
      $$`,
  },
  {
    signature: 'resolve_form_token(text)',
    sql: `CREATE FUNCTION resolve_form_token(hash text)
      RETURNS TABLE ("tenantId" uuid, "formTokenId" uuid)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
        SELECT f."tenantId", f."id" FROM public.form_token f WHERE f."tokenHash" = hash
      $$`,
  },
  {
    signature: 'resolve_provider_message(text)',
    sql: `CREATE FUNCTION resolve_provider_message(message_id text)
      RETURNS TABLE ("tenantId" uuid, "notificationId" uuid)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
        SELECT n."tenantId", n."id" FROM public.notification n WHERE n."providerMessageId" = message_id
      $$`,
  },
  {
    signature: 'tenants_with_overdue_holds(timestamptz)',
    sql: `CREATE FUNCTION tenants_with_overdue_holds(as_of timestamptz)
      RETURNS TABLE ("tenantId" uuid)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
        SELECT DISTINCT b."tenantId" FROM public.booking b
        WHERE b.status = 'held' AND b."holdExpiresAt" <= as_of
      $$`,
  },
];

// The resolver can read only these columns, and only through the functions above.
const RESOLVER_READS: Record<string, string> = {
  phone_number: '"id", "tenantId", "e164"',
  form_token: '"id", "tenantId", "tokenHash"',
  notification: '"id", "tenantId", "providerMessageId"',
  booking: '"tenantId", "status", "holdExpiresAt"',
};

export class Security1764576000001 implements MigrationInterface {
  name = 'Security1764576000001';

  async up(db: QueryRunner): Promise<void> {
    for (const table of ['tenant', ...TENANT_TABLES]) {
      const column = table === 'tenant' ? 'id' : 'tenantId';
      const match = `"${column}" = ${CURRENT_TENANT}`;
      await db.query(`ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY`);
      await db.query(`ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY`);
      await db.query(
        `CREATE POLICY "${table}_tenant" ON "${table}" TO app_runtime USING (${match}) WITH CHECK (${match})`,
      );
      // Nothing is deleted by the app, and the audit log cannot be changed.
      const writes = table === 'audit_event' ? 'INSERT' : 'INSERT, UPDATE';
      await db.query(`GRANT SELECT, ${writes} ON "${table}" TO app_runtime`);
    }
    for (const [table, columns] of Object.entries(RESOLVER_READS)) {
      await db.query(`GRANT SELECT (${columns}) ON "${table}" TO app_resolver`);
      await db.query(
        `CREATE POLICY "${table}_resolver" ON "${table}" FOR SELECT TO app_resolver USING (true)`,
      );
    }
    // Owning a function requires CREATE on its schema, but only at the moment of transfer.
    await db.query('GRANT CREATE ON SCHEMA public TO app_resolver');
    for (const { signature, sql } of RESOLVERS) {
      await db.query(sql);
      await db.query(`REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC`);
      await db.query(`GRANT EXECUTE ON FUNCTION ${signature} TO app_runtime`);
      await db.query(`ALTER FUNCTION ${signature} OWNER TO app_resolver`);
    }
    await db.query('REVOKE CREATE ON SCHEMA public FROM app_resolver');
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query('SET LOCAL ROLE app_resolver');
    for (const { signature } of RESOLVERS) await db.query(`DROP FUNCTION public.${signature}`);
    await db.query('RESET ROLE');
    for (const [table, columns] of Object.entries(RESOLVER_READS)) {
      await db.query(`DROP POLICY "${table}_resolver" ON "${table}"`);
      await db.query(`REVOKE SELECT (${columns}) ON "${table}" FROM app_resolver`);
    }
    for (const table of [...TENANT_TABLES, 'tenant']) {
      await db.query(`DROP POLICY "${table}_tenant" ON "${table}"`);
      await db.query(`REVOKE ALL ON "${table}" FROM app_runtime`);
      await db.query(`ALTER TABLE "${table}" NO FORCE ROW LEVEL SECURITY`);
      await db.query(`ALTER TABLE "${table}" DISABLE ROW LEVEL SECURITY`);
    }
  }
}
