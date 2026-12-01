import { Check, Column, Entity, ForeignKey, PrimaryColumn, Unique } from 'typeorm';
import { Tenant } from './tenant.js';
import { Booking } from './booking.js';

@Entity('payment')
@Unique('payment_tenantid_id_key', ['tenantId', 'id'])
@Check('payment_amount_check', `"amountInr" > 0`)
@ForeignKey(() => Tenant, ['tenantId'], ['id'], { name: 'payment_tenant_fkey' })
@ForeignKey(() => Booking, ['tenantId', 'bookingId'], ['tenantId', 'id'], {
  name: 'payment_bookingid_fkey',
})
export class Payment {
  @PrimaryColumn('uuid', { primaryKeyConstraintName: 'payment_pkey' }) id!: string;
  @Column('uuid') tenantId!: string;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('uuid') bookingId!: string;
  @Column('text') provider!: string;
  @Column('text') providerLinkId!: string;
  @Column('integer') amountInr!: number;
  @Column('text') status!: string;
  @Column('jsonb', { nullable: true }) rawWebhook!: unknown;
}
