import { Check, Column, Entity, ForeignKey, PrimaryColumn, Unique } from 'typeorm';
import type { WorkingHours } from '@cva/core';
import { Tenant } from './tenant.js';

@Entity('host')
@Unique('host_tenantid_id_key', ['tenantId', 'id'])
@Check('host_role_check', `"role" IN ('creator', 'manager')`)
@Check('host_buffer_check', `"bufferMin" BETWEEN 0 AND 240`)
@ForeignKey(() => Tenant, ['tenantId'], ['id'], { name: 'host_tenant_fkey' })
export class Host {
  @PrimaryColumn('uuid', { primaryKeyConstraintName: 'host_pkey' }) id!: string;
  @Column('uuid') tenantId!: string;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('text') name!: string;
  @Column('text') email!: string;
  @Column('text') role!: string;
  @Column('text', { nullable: true }) googleCalendarId!: string | null;
  @Column('text', { nullable: true }) googleTokenRef!: string | null;
  @Column('jsonb') workingHours!: WorkingHours;
  @Column('integer', { default: 0 }) bufferMin!: number;
}
