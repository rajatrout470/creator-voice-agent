import { Check, Column, Entity, ForeignKey, PrimaryColumn, Unique } from 'typeorm';
import { Tenant } from './tenant.js';
import { Call } from './call.js';
import { Contact } from './contact.js';

@Entity('callback_request')
@Unique('callback_request_tenantid_id_key', ['tenantId', 'id'])
@Unique('callback_request_tenantid_callid_key', ['tenantId', 'callId'])
@Check('callback_request_status_check', `"status" IN ('open', 'done')`)
@ForeignKey(() => Tenant, ['tenantId'], ['id'], { name: 'callback_request_tenant_fkey' })
@ForeignKey(() => Call, ['tenantId', 'callId'], ['tenantId', 'id'], {
  name: 'callback_request_callid_fkey',
})
@ForeignKey(() => Contact, ['tenantId', 'contactId'], ['tenantId', 'id'], {
  name: 'callback_request_contactid_fkey',
})
export class CallbackRequest {
  @PrimaryColumn('uuid', { primaryKeyConstraintName: 'callback_request_pkey' }) id!: string;
  @Column('uuid') tenantId!: string;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('uuid') callId!: string;
  @Column('uuid') contactId!: string;
  @Column('text') reason!: string;
  @Column('text') summary!: string;
  @Column('text', { default: 'open' }) status!: string;
}
