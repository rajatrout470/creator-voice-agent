// Entities, migrations, repositories and the DataSource are private to this package.
import type { TenantResolver, UnitOfWork } from '@cva/core';
import { runtimeDataSource } from './data-source.js';
import { createTenant, type NewTenant } from './seed.js';
import { TypeOrmTenantResolver, TypeOrmUnitOfWork } from './unit-of-work.js';

export interface Database {
  readonly uow: UnitOfWork;
  readonly resolver: TenantResolver;
  createTenant(input: NewTenant): Promise<{ tenantId: string; hostIds: string[] }>;
  /** Rejects if the database cannot be reached. */
  ping(): Promise<void>;
  close(): Promise<void>;
}

/** Connects as app_runtime. */
export async function openDatabase(url: string, poolSize?: number): Promise<Database> {
  const source = await runtimeDataSource(url, poolSize).initialize();
  return {
    uow: new TypeOrmUnitOfWork(source),
    resolver: new TypeOrmTenantResolver(source),
    createTenant: (input) => createTenant(source, input),
    ping: async () => {
      await source.query('SELECT 1');
    },
    close: () => source.destroy(),
  };
}

export type { NewTenant };
