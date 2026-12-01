import { Column, Entity, ForeignKey, PrimaryColumn, Unique } from 'typeorm';
import { Tenant } from './tenant.js';

@Entity('faq_entry')
@Unique('faq_entry_tenantid_id_key', ['tenantId', 'id'])
@ForeignKey(() => Tenant, ['tenantId'], ['id'], { name: 'faq_entry_tenant_fkey' })
export class FaqEntry {
  @PrimaryColumn('uuid', { primaryKeyConstraintName: 'faq_entry_pkey' }) id!: string;
  @Column('uuid') tenantId!: string;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('text') question!: string;
  @Column('text') answer!: string;
  @Column('boolean', { default: true }) active!: boolean;
}
