import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { DataSource } from 'typeorm';
import { bootstrap } from '../admin.js';
import { migrationDataSource } from '../data-source.js';
import { asAdmin } from './harness.js';

const name = `migrations_${Date.now()}`;
const onDatabase = (url: string) => {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.href;
};
let db: DataSource;

beforeAll(async () => {
  await asAdmin((c) => c.query(`CREATE DATABASE ${name}`));
  await bootstrap(onDatabase(inject('adminUrl')));
  db = await migrationDataSource(onDatabase(inject('ownerUrl'))).initialize();
});
afterAll(async () => {
  await db.destroy();
  await asAdmin((c) => c.query(`DROP DATABASE ${name}`));
});

const snapshot = async () =>
  (await db.query(
    `SELECT 'table ' || relname || ' ' || relrowsecurity || relforcerowsecurity || coalesce(relacl::text, '') AS item
       FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
     UNION SELECT 'constraint ' || conname || ' ' || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conrelid <> to_regclass('schema_migration')
     UNION SELECT 'index ' || indexdef FROM pg_indexes WHERE schemaname = 'public'
     UNION SELECT 'policy ' || tablename || policyname || coalesce(qual, '') || coalesce(with_check, '') || roles::text FROM pg_policies
     UNION SELECT 'function ' || p.oid::regprocedure || pg_get_userbyid(proowner) || prosecdef || coalesce(proconfig::text, '') || coalesce(proacl::text, '')
       FROM pg_proc p WHERE pronamespace = 'public'::regnamespace AND pg_get_userbyid(proowner) LIKE 'app_%'
     UNION SELECT 'schema ' || nspacl::text FROM pg_namespace WHERE nspname = 'public'
     ORDER BY 1`,
  )) as { item: string }[];

const drift = async () =>
  (await db.driver.createSchemaBuilder().log()).upQueries.map((q) => q.query);

describe('migrations', () => {
  it('apply to an empty database, revert to nothing, and re-apply identically', async () => {
    await db.runMigrations();
    const first = await snapshot();
    expect(first.length).toBeGreaterThan(80);

    for (let i = 0; i < db.migrations.length; i++) await db.undoLastMigration();
    const left = (await snapshot()).filter(
      ({ item }) => !/^(schema|.*schema_migration)/.test(item),
    );
    expect(left).toEqual([]);

    await db.runMigrations();
    expect(await snapshot()).toEqual(first);
    expect(await db.showMigrations()).toBe(false);
  });

  it('leave no difference between the entities and the database', async () => {
    expect(await drift()).toEqual([]);
  });

  it('have a drift check that notices a missing constraint and a changed column', async () => {
    await db.query('ALTER TABLE booking DROP CONSTRAINT booking_no_overlap');
    expect((await drift()).join()).toContain('booking_no_overlap');
    await db.query('ALTER TABLE host ALTER COLUMN email DROP NOT NULL');
    expect((await drift()).join()).toContain('email');
  });

  it('can bootstrap a database again safely', async () => {
    await bootstrap(onDatabase(inject('adminUrl')));
  });
});
