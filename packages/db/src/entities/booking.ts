import {
  Check,
  Column,
  Entity,
  Exclusion,
  ForeignKey,
  Index,
  PrimaryColumn,
  Unique,
} from 'typeorm';
import type { TimeRange } from '@cva/shared';
import { Tenant } from './tenant.js';
import { Host } from './host.js';
import { Contact } from './contact.js';
import { Service } from './service.js';
import { Lead } from './lead.js';
import { Call } from './call.js';
import { SlotOffer } from './slot_offer.js';
import { rangeTransformer } from '../range.js';

@Entity('booking')
@Unique('booking_tenantid_id_key', ['tenantId', 'id'])
@Check('booking_kind_check', `"kind" IN ('discovery', 'consult')`)
@Check('booking_status_check', `"status" IN ('held', 'confirmed', 'cancelled', 'expired')`)
@Check('booking_sync_check', `"calendarSyncStatus" IN ('pending', 'synced', 'failed')`)
@Check(
  'booking_range_check',
  `NOT isempty("during") AND lower("during") = lower("blocked") AND "blocked" @> "during" AND lower_inc("blocked") AND NOT upper_inc("blocked") AND NOT lower_inf("blocked") AND NOT upper_inf("blocked")`,
)
@ForeignKey(() => Tenant, ['tenantId'], ['id'], { name: 'booking_tenant_fkey' })
@ForeignKey(() => Host, ['tenantId', 'hostId'], ['tenantId', 'id'], { name: 'booking_hostid_fkey' })
@ForeignKey(() => Contact, ['tenantId', 'contactId'], ['tenantId', 'id'], {
  name: 'booking_contactid_fkey',
})
@ForeignKey(() => Service, ['tenantId', 'serviceId'], ['tenantId', 'id'], {
  name: 'booking_serviceid_fkey',
})
@ForeignKey(() => Lead, ['tenantId', 'leadId'], ['tenantId', 'id'], { name: 'booking_leadid_fkey' })
@ForeignKey(() => Call, ['tenantId', 'callId'], ['tenantId', 'id'], { name: 'booking_callid_fkey' })
@ForeignKey(() => SlotOffer, ['tenantId', 'slotOfferId'], ['tenantId', 'id'], {
  name: 'booking_slotofferid_fkey',
})
@Exclusion(
  'booking_no_overlap',
  `USING gist ("hostId" WITH =, "blocked" WITH &&) WHERE (status IN ('held', 'confirmed'))`,
)
@Index('booking_idempotency_idx', ['tenantId', 'idempotencyKey'], {
  unique: true,
  where: `status IN ('held', 'confirmed')`,
})
@Index('booking_one_hold_idx', ['tenantId', 'callId'], { unique: true, where: `status = 'held'` })
export class Booking {
  @PrimaryColumn('uuid', { primaryKeyConstraintName: 'booking_pkey' }) id!: string;
  @Column('uuid') tenantId!: string;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('uuid') hostId!: string;
  @Column('uuid') contactId!: string;
  @Column('uuid', { nullable: true }) serviceId!: string | null;
  @Column('uuid', { nullable: true }) leadId!: string | null;
  @Column('uuid') callId!: string;
  @Column('uuid') slotOfferId!: string;
  @Column('text') kind!: string;
  @Column('tstzrange', { transformer: rangeTransformer }) during!: TimeRange;
  @Column('tstzrange', { transformer: rangeTransformer }) blocked!: TimeRange;
  @Column('text') status!: string;
  @Column('timestamptz') holdExpiresAt!: Date;
  @Column('text', { nullable: true }) calendarSyncStatus!: string | null;
  @Column('text', { nullable: true }) calendarEventId!: string | null;
  @Column('text', { nullable: true }) meetUrl!: string | null;
  @Column('text') idempotencyKey!: string;
}
