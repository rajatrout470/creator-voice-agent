import { Column, Entity, ForeignKey, PrimaryColumn, Unique } from 'typeorm';
import { Tenant } from './tenant.js';
import { AgentConfig } from './agent_config.js';

@Entity('phone_number')
@Unique('phone_number_tenantid_id_key', ['tenantId', 'id'])
@Unique('phone_number_e164_key', ['e164'])
@ForeignKey(() => Tenant, ['tenantId'], ['id'], { name: 'phone_number_tenant_fkey' })
@ForeignKey(() => AgentConfig, ['tenantId', 'agentConfigId'], ['tenantId', 'id'], {
  name: 'phone_number_agentconfigid_fkey',
})
export class PhoneNumber {
  @PrimaryColumn('uuid', { primaryKeyConstraintName: 'phone_number_pkey' }) id!: string;
  @Column('uuid') tenantId!: string;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('text') e164!: string;
  @Column('uuid', { nullable: true }) agentConfigId!: string | null;
  @Column('text') provider!: string;
}
