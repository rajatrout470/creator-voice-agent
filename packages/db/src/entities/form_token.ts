import { Column, Entity, ForeignKey, PrimaryColumn, Unique } from 'typeorm';
import { Tenant } from './tenant.js';
import { Contact } from './contact.js';
import { Lead } from './lead.js';
import { Booking } from './booking.js';

@Entity('form_token')
@Unique('form_token_tenantid_id_key', ['tenantId', 'id'])
@Unique('form_token_tokenhash_key', ['tokenHash'])
@ForeignKey(() => Tenant, ['tenantId'], ['id'], { name: 'form_token_tenant_fkey' })
@ForeignKey(() => Contact, ['tenantId', 'contactId'], ['tenantId', 'id'], {
  name: 'form_token_contactid_fkey',
})
@ForeignKey(() => Lead, ['tenantId', 'leadId'], ['tenantId', 'id'], {
  name: 'form_token_leadid_fkey',
})
@ForeignKey(() => Booking, ['tenantId', 'bookingId'], ['tenantId', 'id'], {
  name: 'form_token_bookingid_fkey',
})
export class FormToken {
  @PrimaryColumn('uuid', { primaryKeyConstraintName: 'form_token_pkey' }) id!: string;
  @Column('uuid') tenantId!: string;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('uuid') contactId!: string;
  @Column('uuid', { nullable: true }) leadId!: string | null;
  @Column('uuid', { nullable: true }) bookingId!: string | null;
  @Column('text') tokenHash!: string;
  @Column('timestamptz') expiresAt!: Date;
  @Column('timestamptz', { nullable: true }) usedAt!: Date | null;
}
