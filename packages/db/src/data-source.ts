import 'reflect-metadata';
import { DataSource, type DataSourceOptions } from 'typeorm';
import { ENTITIES } from './entities/index.js';
import { Initial1764576000000 } from './migrations/1764576000000-initial.js';
import { Security1764576000001 } from './migrations/1764576000001-security.js';

const common = {
  type: 'postgres',
  entities: ENTITIES,
  synchronize: false,
  migrationsRun: false,
  dropSchema: false,
  installExtensions: false,
  logging: false,
  invalidWhereValuesBehavior: { null: 'throw', undefined: 'throw' },
} satisfies Partial<DataSourceOptions>;

/** Application connection. Must use app_runtime, never the owner. */
export function runtimeDataSource(url: string, poolSize = 10): DataSource {
  return new DataSource({
    ...common,
    url,
    poolSize,
    extra: {
      options: '-c timezone=UTC -c datestyle=ISO -c search_path=public',
      statement_timeout: 5_000,
      lock_timeout: 3_000,
      idle_in_transaction_session_timeout: 10_000,
      connectionTimeoutMillis: 5_000,
    },
  });
}

/** Migration connection, as app_owner. All migrations run in one transaction. */
export function migrationDataSource(url: string): DataSource {
  return new DataSource({
    ...common,
    url,
    poolSize: 1,
    migrations: [Initial1764576000000, Security1764576000001],
    migrationsTableName: 'schema_migration',
    migrationsTransactionMode: 'all',
  });
}
