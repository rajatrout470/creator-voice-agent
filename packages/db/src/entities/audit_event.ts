import { Check, Column, Entity, ForeignKey, PrimaryColumn, Unique } from 'typeorm';
import { Tenant } from './tenant.js';
import { Call } from './call.js';

@Entity('audit_event')
@Unique('audit_event_tenantid_id_key', ['tenantId', 'id'])
@Check('audit_event_actor_check', `"actor" IN ('agent', 'system', 'user')`)
@ForeignKey(() => Tenant, ['tenantId'], ['id'], { name: 'audit_event_tenant_fkey' })
@ForeignKey(() => Call, ['tenantId', 'callId'], ['tenantId', 'id'], {
  name: 'audit_event_callid_fkey',
})
export class AuditEvent {
  @PrimaryColumn('uuid', { primaryKeyConstraintName: 'audit_event_pkey' }) id!: string;
  @Column('uuid') tenantId!: string;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('uuid', { nullable: true }) callId!: string | null;
  @Column('text') actor!: string;
  @Column('text') action!: string;
  @Column('jsonb', { nullable: true }) input!: unknown;
  @Column('text') result!: string;
  @Column('timestamptz') at!: Date;
}
