import { Check, Column, Entity, ForeignKey, Index, PrimaryColumn, Unique } from 'typeorm';
import { Tenant } from './tenant.js';

@Entity('contact')
@Unique('contact_tenantid_id_key', ['tenantId', 'id'])
@Check('contact_kind_check', `"kind" IN ('brand', 'client', 'unknown')`)
@ForeignKey(() => Tenant, ['tenantId'], ['id'], { name: 'contact_tenant_fkey' })
@Index('contact_phone_idx', ['tenantId', 'phoneE164'], {
  unique: true,
  where: `"phoneE164" IS NOT NULL`,
})
export class Contact {
  @PrimaryColumn('uuid', { primaryKeyConstraintName: 'contact_pkey' }) id!: string;
  @Column('uuid') tenantId!: string;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('text', { nullable: true }) phoneE164!: string | null;
  @Column('text', { nullable: true }) name!: string | null;
  @Column('text', { nullable: true }) email!: string | null;
  @Column('text', { nullable: true }) company!: string | null;
  @Column('text', { default: 'unknown' }) kind!: string;
  @Column('timestamptz', { nullable: true }) whatsappConsentAt!: Date | null;
}
