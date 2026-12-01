import { Check, Column, Entity, ForeignKey, PrimaryColumn, Unique } from 'typeorm';
import { Tenant } from './tenant.js';

@Entity('service')
@Unique('service_tenantid_id_key', ['tenantId', 'id'])
@Check('service_duration_check', `"durationMin" > 0`)
@Check('service_price_check', `"priceInr" >= 0`)
@ForeignKey(() => Tenant, ['tenantId'], ['id'], { name: 'service_tenant_fkey' })
export class Service {
  @PrimaryColumn('uuid', { primaryKeyConstraintName: 'service_pkey' }) id!: string;
  @Column('uuid') tenantId!: string;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('text') name!: string;
  @Column('text') description!: string;
  @Column('integer') durationMin!: number;
  @Column('integer') priceInr!: number;
  @Column('boolean', { default: true }) payBeforeConfirm!: boolean;
  @Column('boolean', { default: true }) active!: boolean;
}
