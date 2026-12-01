import { Check, Column, Entity, ForeignKey, PrimaryColumn, Unique } from 'typeorm';
import { Tenant } from './tenant.js';
import { Contact } from './contact.js';

@Entity('notification')
@Unique('notification_tenantid_id_key', ['tenantId', 'id'])
@Unique('notification_tenantid_idempotencykey_key', ['tenantId', 'idempotencyKey'])
@Check('notification_status_check', `"status" IN ('queued', 'sending', 'sent', 'failed')`)
@ForeignKey(() => Tenant, ['tenantId'], ['id'], { name: 'notification_tenant_fkey' })
@ForeignKey(() => Contact, ['tenantId', 'contactId'], ['tenantId', 'id'], {
  name: 'notification_contactid_fkey',
})
export class Notification {
  @PrimaryColumn('uuid', { primaryKeyConstraintName: 'notification_pkey' }) id!: string;
  @Column('uuid') tenantId!: string;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('uuid') contactId!: string;
  @Column('text', { default: 'whatsapp' }) channel!: string;
  @Column('text') template!: string;
  @Column('jsonb') payload!: Record<string, string>;
  @Column('text', { default: 'queued' }) status!: string;
  @Column('integer', { default: 0 }) attempts!: number;
  @Column('text', { nullable: true }) providerMessageId!: string | null;
  @Column('text') idempotencyKey!: string;
  @Column('timestamptz', { nullable: true }) sentAt!: Date | null;
}
