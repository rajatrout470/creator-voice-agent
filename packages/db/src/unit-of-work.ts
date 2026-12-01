import { AsyncLocalStorage } from 'node:async_hooks';
import type { TenantRepositories, TenantResolver, UnitOfWork } from '@cva/core';
import { DomainError, isUuid } from '@cva/shared';
import { QueryFailedError, type DataSource } from 'typeorm';
import { z } from 'zod';
import { tenantRepositories } from './repositories/index.js';

const MAX_ATTEMPTS = 4;
const RETRYABLE = new Set(['40P01', '40001']); // deadlock, serialization failure

export const errorCode = (error: unknown): string | undefined =>
  error instanceof QueryFailedError ? (error.driverError as { code?: string }).code : undefined;

export class TypeOrmUnitOfWork implements UnitOfWork {
  private readonly active = new AsyncLocalStorage<true>();

  constructor(private readonly db: DataSource) {}

  /** Lets callers assert that they are not doing network work inside a transaction. */
  inTransaction(): boolean {
    return this.active.getStore() === true;
  }

  async withTenant<T>(
    tenantId: string,
    work: (repos: TenantRepositories) => Promise<T>,
  ): Promise<T> {
    if (!isUuid(tenantId)) throw new DomainError('invalid_input', 'tenant id is invalid');
    // A nested unit would take a second connection and could deadlock against the first.
    if (this.inTransaction()) throw new Error('nested units of work are not allowed');
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.run(tenantId, work);
      } catch (error) {
        if (attempt >= MAX_ATTEMPTS || !RETRYABLE.has(errorCode(error) ?? '')) throw error;
      }
    }
  }

  private async run<T>(
    tenantId: string,
    work: (repos: TenantRepositories) => Promise<T>,
  ): Promise<T> {
    const runner = this.db.createQueryRunner();
    try {
      await runner.startTransaction('READ COMMITTED');
      // Local to this transaction, so a pooled connection never carries it further.
      await runner.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      const result = await this.active.run(true, () =>
        work(tenantRepositories(runner.manager, tenantId)),
      );
      await runner.commitTransaction();
      return result;
    } catch (error) {
      if (runner.isTransactionActive) await runner.rollbackTransaction().catch(() => undefined);
      throw error;
    } finally {
      await runner.release();
    }
  }
}

const dialedRows = z.array(z.object({ tenantId: z.uuid(), phoneNumberId: z.uuid() })).max(1);
const tenantRows = z.array(z.object({ tenantId: z.uuid() }));

export class TypeOrmTenantResolver implements TenantResolver {
  constructor(private readonly db: DataSource) {}

  async byDialedNumber(e164: string) {
    const rows = dialedRows.parse(
      await this.db.query('SELECT * FROM resolve_phone_number($1)', [e164]),
    );
    return rows[0] ?? null;
  }

  async withOverdueHolds(now: Date) {
    const rows = tenantRows.parse(
      await this.db.query('SELECT * FROM tenants_with_overdue_holds($1)', [now]),
    );
    return rows.map((row) => row.tenantId);
  }
}
