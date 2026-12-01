import { Column, Entity, ForeignKey, PrimaryColumn, Unique } from 'typeorm';
import { Tenant } from './tenant.js';
import { Contact } from './contact.js';
import { PhoneNumber } from './phone_number.js';

@Entity('call')
@Unique('call_tenantid_id_key', ['tenantId', 'id'])
@Unique('call_tenantid_livekitroom_key', ['tenantId', 'livekitRoom'])
@ForeignKey(() => Tenant, ['tenantId'], ['id'], { name: 'call_tenant_fkey' })
@ForeignKey(() => Contact, ['tenantId', 'contactId'], ['tenantId', 'id'], {
  name: 'call_contactid_fkey',
})
@ForeignKey(() => PhoneNumber, ['tenantId', 'phoneNumberId'], ['tenantId', 'id'], {
  name: 'call_phonenumberid_fkey',
})
export class Call {
  @PrimaryColumn('uuid', { primaryKeyConstraintName: 'call_pkey' }) id!: string;
  @Column('uuid') tenantId!: string;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('uuid', { nullable: true }) contactId!: string | null;
  @Column('uuid') phoneNumberId!: string;
  @Column('text') livekitRoom!: string;
  @Column('timestamptz') startedAt!: Date;
  @Column('timestamptz', { nullable: true }) endedAt!: Date | null;
  @Column('text', { nullable: true }) recordingS3Key!: string | null;
  @Column('jsonb', { nullable: true }) transcript!: unknown;
  @Column('text', { nullable: true }) summary!: string | null;
  @Column('text', { nullable: true }) outcome!: string | null;
  @Column('numeric', { precision: 12, scale: 4, nullable: true }) costInr!: string | null;
  @Column('text', { nullable: true }) traceId!: string | null;
}
