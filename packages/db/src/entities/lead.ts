import { Check, Column, Entity, ForeignKey, PrimaryColumn, Unique } from 'typeorm';
import { Tenant } from './tenant.js';
import { Contact } from './contact.js';
import { Call } from './call.js';

@Entity('lead')
@Unique('lead_tenantid_id_key', ['tenantId', 'id'])
@Unique('lead_tenantid_callid_key', ['tenantId', 'callId'])
@Check('lead_decision_check', `"decision" IN ('fit', 'low_budget', 'blocked', 'unknown_budget')`)
@Check('lead_status_check', `"status" IN ('new', 'discovery_booked', 'won', 'lost')`)
@ForeignKey(() => Tenant, ['tenantId'], ['id'], { name: 'lead_tenant_fkey' })
@ForeignKey(() => Contact, ['tenantId', 'contactId'], ['tenantId', 'id'], {
  name: 'lead_contactid_fkey',
})
@ForeignKey(() => Call, ['tenantId', 'callId'], ['tenantId', 'id'], { name: 'lead_callid_fkey' })
export class Lead {
  @PrimaryColumn('uuid', { primaryKeyConstraintName: 'lead_pkey' }) id!: string;
  @Column('uuid') tenantId!: string;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('uuid') contactId!: string;
  @Column('uuid') callId!: string;
  @Column('text') brand!: string;
  @Column('text') callerRole!: string;
  @Column('text') category!: string;
  @Column('text', { array: true }) deliverables!: string[];
  @Column('integer', { nullable: true }) budgetMinInr!: number | null;
  @Column('integer', { nullable: true }) budgetMaxInr!: number | null;
  @Column('text') timeline!: string;
  @Column('boolean') hasBrief!: boolean;
  @Column('text', { nullable: true }) briefUrl!: string | null;
  @Column('text') decision!: string;
  @Column('text', { default: 'new' }) status!: string;
  @Column('text', { nullable: true }) summary!: string | null;
}
