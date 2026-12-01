import { Check, Column, Entity, ForeignKey, PrimaryColumn, Unique } from 'typeorm';
import type { TimeRange } from '@cva/shared';
import { Tenant } from './tenant.js';
import { Call } from './call.js';
import { Host } from './host.js';
import { rangeTransformer } from '../range.js';

@Entity('slot_offer')
@Unique('slot_offer_tenantid_id_key', ['tenantId', 'id'])
@Check('slot_offer_kind_check', `"kind" IN ('discovery', 'consult')`)
@ForeignKey(() => Tenant, ['tenantId'], ['id'], { name: 'slot_offer_tenant_fkey' })
@ForeignKey(() => Call, ['tenantId', 'callId'], ['tenantId', 'id'], {
  name: 'slot_offer_callid_fkey',
})
@ForeignKey(() => Host, ['tenantId', 'hostId'], ['tenantId', 'id'], {
  name: 'slot_offer_hostid_fkey',
})
export class SlotOffer {
  @PrimaryColumn('uuid', { primaryKeyConstraintName: 'slot_offer_pkey' }) id!: string;
  @Column('uuid') tenantId!: string;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('uuid') callId!: string;
  @Column('uuid') hostId!: string;
  @Column('text') kind!: string;
  @Column('tstzrange', { transformer: rangeTransformer }) during!: TimeRange;
  @Column('timestamptz') expiresAt!: Date;
}
