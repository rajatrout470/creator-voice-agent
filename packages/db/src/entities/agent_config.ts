import { Column, Entity, ForeignKey, PrimaryColumn, Unique } from 'typeorm';
import { Tenant } from './tenant.js';

@Entity('agent_config')
@Unique('agent_config_tenantid_id_key', ['tenantId', 'id'])
@Unique('agent_config_tenantid_key_version_key', ['tenantId', 'key', 'version'])
@ForeignKey(() => Tenant, ['tenantId'], ['id'], { name: 'agent_config_tenant_fkey' })
export class AgentConfig {
  @PrimaryColumn('uuid', { primaryKeyConstraintName: 'agent_config_pkey' }) id!: string;
  @Column('uuid') tenantId!: string;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('text') key!: string;
  @Column('integer') version!: number;
  @Column('jsonb') json!: unknown;
  @Column('boolean', { default: false }) active!: boolean;
}
